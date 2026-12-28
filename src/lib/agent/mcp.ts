import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { all, fail, get, insert, now, run, uid } from "@/lib/core/db";
import { userById, type User } from "@/lib/core/access";
import { executeTool, getTool, isServerName, serverInfo, toolCatalog } from "./registry";
import { abortable } from "./network";
import { errorMessage, initAgentStore } from "./store";
import { InteractionCancelled, type FormField, type ServerName, type ToolContext } from "./types";

type Invocation = {
  server: ServerName;
  name?: string;
  args?: any;
  ctx: ToolContext;
  expires: number;
  execution?: Promise<any>;
  revoked?: boolean;
};

type Connection = {
  client: Client;
  transport: StdioClientTransport;
  closed: boolean;
};

type Entry = {
  promise: Promise<Connection>;
  connection?: Connection;
};

type State = {
  tokens: Map<string, Invocation>;
  connections: Map<string, Entry>;
  failures: Map<string, number>;
  active: number;
  idle?: ReturnType<typeof setTimeout>;
  cleanupRegistered?: boolean;
  externalInteractions: Map<string, ExternalInteraction>;
};

type ExternalInteraction = {
  userId: string;
  kind: "form" | "approval";
  fields?: FormField[];
  resolve: (v: any) => void;
  reject: (e: any) => void;
};

const g = globalThis as typeof globalThis & { __studyMcp?: State };
const state: State = (g.__studyMcp ||= {
  tokens: new Map(),
  connections: new Map(),
  failures: new Map(),
  active: 0,
  externalInteractions: new Map(),
});

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export function internalBase(req: Request): string {
  const configured = process.env.AGENT_INTERNAL_URL;
  if (configured) {
    const u = new URL(configured);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) || u.protocol !== "http:") {
      return fail("AGENT_INTERNAL_URL 必须是本机 HTTP 地址", 500);
    }
    return u.origin;
  }
  const args = process.argv;
  let port = "";
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === "-p" || args[i] === "--port") && args[i + 1]) port = args[i + 1];
    else if (args[i].startsWith("--port=")) port = args[i].slice(7);
  }
  if (!port) {
    const host = req.headers.get("host") || "";
    try {
      const h = new URL(`http://${host}`);
      port = h.port || "";
    } catch {}
  }
  if (!port) {
    try {
      port = new URL(req.url).port;
    } catch {}
  }
  if (!port) port = process.env.PORT || "3000";
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) port = "3000";
  return `http://127.0.0.1:${port}`;
}

function createInvocation(inv: Omit<Invocation, "expires">): string {
  const token = randomBytes(32).toString("base64url");
  state.tokens.set(token, { ...inv, expires: Date.now() + 30 * 60_000 });
  return token;
}

function executeOnce(inv: Invocation): Promise<any> {
  if (!inv.execution) {
    inv.execution = executeTool(inv.ctx, inv.name!, inv.args, inv.server);
    // Prevent unhandled rejections if the transport fails before awaiting.
    inv.execution.catch(() => {});
  }
  return inv.execution;
}

export function createExternalToken(user: User, name: string, days = 7) {
  initAgentStore();
  const token = `study_${randomBytes(32).toString("base64url")}`;
  const id = uid("mcp");
  const created = now();
  const expires = new Date(Date.now() + Math.min(30, Math.max(1, days)) * 86400_000).toISOString();
  insert("agent_mcp_tokens", {
    id, user_id: user.id, token_hash: hash(token),
    name: (name || "外部 MCP 客户端").slice(0, 100), created_at: created, expires_at: expires,
  });
  return { id, token, name: name || "外部 MCP 客户端", created_at: created, expires_at: expires };
}

export function listExternalTokens(user: User) {
  initAgentStore();
  return all("SELECT id,name,created_at,expires_at FROM agent_mcp_tokens WHERE user_id=? ORDER BY created_at DESC", [user.id]);
}

export function revokeExternalToken(user: User, id: string) {
  initAgentStore();
  const r = run("DELETE FROM agent_mcp_tokens WHERE id=? AND user_id=?", [id, user.id]);
  if (!Number(r.changes)) return fail("令牌不存在", 404);
  return { ok: true };
}

export function externalUser(token: string): User | null {
  if (!token || !token.startsWith("study_")) return null;
  initAgentStore();
  const row = get("SELECT user_id,expires_at FROM agent_mcp_tokens WHERE token_hash=?", [hash(token)]);
  if (!row || Date.parse(row.expires_at) <= Date.now()) return null;
  const user = userById(row.user_id);
  if (!user || (user.status && user.status !== "active")) return null;
  return user;
}

export function bearer(req: Request): string {
  const h = req.headers.get("authorization") || "";
  return /^Bearer\s+/i.test(h) ? h.replace(/^Bearer\s+/i, "").trim() : "";
}

function registerCleanup() {
  if (state.cleanupRegistered) return;
  state.cleanupRegistered = true;
  process.once("exit", () => {
    for (const entry of state.connections.values()) {
      const pid = entry.connection?.transport.pid;
      if (pid) {
        try { process.kill(pid); } catch {}
      }
    }
  });
}

function scheduleIdle() {
  if (state.idle) clearTimeout(state.idle);
  state.idle = setTimeout(() => {
    if (state.active === 0) void closeAllMcp();
    else scheduleIdle();
  }, 120_000);
  state.idle.unref?.();
}

async function closeConnection(c: Connection) {
  c.closed = true;
  try {
    await Promise.race([
      c.client.close(),
      new Promise((r) => setTimeout(r, 1500).unref?.()),
    ]);
  } catch {}
  const pid = c.transport.pid;
  if (pid) {
    try { process.kill(pid); } catch {}
  }
}

export async function closeAllMcp() {
  const entries = [...state.connections.values()];
  state.connections.clear();
  await Promise.all(entries.map(async (e) => {
    try {
      const c = e.connection || await e.promise;
      await closeConnection(c);
    } catch {}
  }));
}

async function connect(server: ServerName, base: string): Promise<Connection> {
  registerCleanup();
  const key = `${server}|${base}`;
  const existing = state.connections.get(key);
  if (existing) {
    if (!existing.connection?.closed) return existing.promise;
    state.connections.delete(key);
  }
  const file = path.join(process.cwd(), "mcp", serverInfo[server].file);
  if (!fs.existsSync(file)) throw new Error("找不到 MCP 服务程序");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [file],
    cwd: process.cwd(),
    env: {
      ...getDefaultEnvironment(),
      STUDY_MCP_URL: base,
      STUDY_MCP_SERVER: server,
      STUDY_MCP_PARENT_PID: String(process.pid),
      ELECTRON_RUN_AS_NODE: "1",
    },
    stderr: "pipe",
  });
  transport.stderr?.on("data", () => {});
  const client = new Client({ name: "study-agent", version: "1.0.0" }, { capabilities: {} });
  const connection: Connection = { client, transport, closed: false };
  client.onclose = () => {
    connection.closed = true;
    if (state.connections.get(key) === entry) state.connections.delete(key);
  };
  client.onerror = () => {};
  const entry: Entry = { promise: Promise.resolve(connection), connection };
  entry.promise = (async () => {
    try {
      await client.connect(transport, { timeout: 10000 });
      return connection;
    } catch (e) {
      await closeConnection(connection);
      if (state.connections.get(key) === entry) state.connections.delete(key);
      throw e;
    }
  })();
  state.connections.set(key, entry);
  return entry.promise;
}

async function reset(server: ServerName, base: string, c?: Connection) {
  const key = `${server}|${base}`;
  const e = state.connections.get(key);
  if (e && (!c || e.connection === c)) {
    state.connections.delete(key);
    if (e.connection) await closeConnection(e.connection);
  }
}

function baseContext(user: User, signal: AbortSignal): ToolContext {
  return {
    user, courseId: null, signal,
    emit: () => "",
    cite: () => 0,
    form: async () => fail("此连接不支持交互表单"),
    approve: async () => false,
  };
}

export type DiscoveredTool = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: any;
  server: ServerName;
};

export async function discoverTools(user: User, base: string, signal?: AbortSignal) {
  const servers: ServerName[] = ["academic", "smart-tools", "management"];
  state.active++;
  try {
    return await Promise.all(servers.map(async (server) => {
      const ctx = baseContext(user, signal || new AbortController().signal);
      const token = createInvocation({ server, ctx });
      try {
        const key = `${server}|${base}`;
        if ((state.failures.get(key) || 0) > Date.now()) throw new Error("MCP 服务暂时不可用");
        let last: unknown;
        for (let attempt = 0; attempt < 2; attempt++) {
          let c: Connection | undefined;
          try {
            c = await connect(server, base);
            const result = await c.client.listTools(
              { _meta: { studyToken: token } },
              { timeout: 10000, signal },
            );
            const tools: DiscoveredTool[] = result.tools
              .filter((t) => getTool(t.name)?.server === server)
              .map((t) => ({ ...t, server }));
            return { server, status: "connected", tools, fallback: false };
          } catch (e) {
            last = e;
            if (signal?.aborted) throw e;
            await reset(server, base, c);
          }
        }
        state.failures.set(key, Date.now() + 15000);
        throw last;
      } catch (e) {
        if (signal?.aborted) throw e;
        return {
          server,
          status: "fallback",
          tools: toolCatalog(server, user.role).map((t) => ({ ...t, server })),
          fallback: true,
        };
      } finally {
        state.tokens.delete(token);
      }
    }));
  } finally {
    state.active--;
    scheduleIdle();
  }
}

export async function callMcpTool(
  ctx: ToolContext,
  base: string,
  name: string,
  args: any,
  onFallback?: () => void,
): Promise<{ result: any; fallback: boolean }> {
  const t = getTool(name);
  if (!t) return fail(`未知工具：${name}`, 404);
  const server = t.server;
  const inv: Omit<Invocation, "expires"> = { server, name, args, ctx };
  const token = createInvocation(inv);
  const stored = state.tokens.get(token)!;
  state.active++;
  try {
    const key = `${server}|${base}`;
    const cooling = (state.failures.get(key) || 0) > Date.now();
    if (!cooling) {
      for (let attempt = 0; attempt < 2; attempt++) {
        let c: Connection | undefined;
        try {
          c = await connect(server, base);
          ctx.signal.throwIfAborted();
          const response: any = await c.client.callTool(
            { name, arguments: args, _meta: { studyToken: token } },
            undefined,
            { timeout: 30 * 60_000, signal: ctx.signal },
          );
          if (stored.execution) {
            // Return the authoritative result, preserving original error types.
            return { result: await stored.execution, fallback: false };
          }
          if (response?.isError) {
            const msg = response.content?.find((x: any) => x.type === "text")?.text;
            throw new Error(msg || "MCP 调用失败");
          }
          throw new Error("MCP 服务未执行工具");
        } catch (e) {
          if (ctx.signal.aborted) throw ctx.signal.reason || e;
          if (stored.execution) {
            return { result: await stored.execution, fallback: false };
          }
          await reset(server, base, c);
        }
      }
      state.failures.set(key, Date.now() + 15000);
    }
    ctx.signal.throwIfAborted();
    onFallback?.();
    return { result: await executeOnce(stored), fallback: true };
  } finally {
    stored.revoked = true;
    state.tokens.delete(token);
    state.active--;
    scheduleIdle();
  }
}

function json(data: any, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export function validateFormValues(fields: FormField[], values: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const f of fields) {
    let v = values?.[f.name];
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0)) {
      if (f.required) return fail(`请填写${f.label}`);
      continue;
    }
    if (f.type === "number") {
      v = Number(v);
      if (!Number.isFinite(v)) return fail(`${f.label}必须是数字`);
      if (f.min !== undefined && v < f.min) return fail(`${f.label}不能小于 ${f.min}`);
      if (f.max !== undefined && v > f.max) return fail(`${f.label}不能大于 ${f.max}`);
    } else if (f.type === "select") {
      v = String(v);
      if (f.options && !f.options.some((o) => String(o.value) === v)) return fail(`${f.label}选项无效`);
    } else if (f.type === "multiselect") {
      if (typeof v === "string") {
        try {
          const p = JSON.parse(v);
          v = Array.isArray(p) ? p : v.split(",").map((s: string) => s.trim()).filter(Boolean);
        } catch {
          v = v.split(",").map((s: string) => s.trim()).filter(Boolean);
        }
      }
      if (!Array.isArray(v)) return fail(`${f.label}必须是多选列表`);
      v = v.map(String);
      if (f.options && v.some((x: string) => !f.options!.some((o) => String(o.value) === x))) return fail(`${f.label}选项无效`);
    } else {
      if (typeof v !== "string") v = String(v);
      if (v.length > 5000) return fail(`${f.label}内容过长`);
    }
    out[f.name] = v;
  }
  return out;
}

export type Elicitor = (request: {
  kind: "form" | "approval";
  title: string;
  description?: string;
  details?: any;
  fields?: FormField[];
}) => Promise<{ cancelled?: boolean; approved?: boolean; values?: Record<string, any> }>;

export function externalContext(user: User, signal: AbortSignal, elicit?: Elicitor): ToolContext {
  const citations: any[] = [];
  const artifacts: any[] = [];
  const ctx: ToolContext & { collected?: any } = {
    user,
    courseId: null,
    signal,
    external: true,
    emit: (e) => {
      if (e.type === "artifact") artifacts.push(e.data);
      return "";
    },
    cite: (c) => {
      citations.push({ index: citations.length + 1, ...c });
      return citations.length;
    },
    form: async (title, fields, description) => {
      if (!elicit) return fail(`缺少必要参数：${fields.map((f) => f.name).join("、")}。请补全参数后重试。`);
      const r = await elicit({ kind: "form", title, description, fields });
      if (r.cancelled) throw new InteractionCancelled();
      return validateFormValues(fields, r.values || {});
    },
    approve: async (title, description, details) => {
      if (!elicit) return fail("此操作需要用户确认。请使用支持确认交互的 MCP 客户端，或在智学网页中完成此操作。", 403);
      const r = await elicit({ kind: "approval", title, description, details });
      return !r.cancelled && r.approved === true;
    },
  };
  ctx.collected = { citations, artifacts };
  return ctx;
}

export async function executeExternal(user: User, server: ServerName, name: string, args: any, signal: AbortSignal, elicit?: Elicitor) {
  const ctx = externalContext(user, signal, elicit) as ToolContext & { collected: any };
  const result = await executeTool(ctx, name, args, server);
  return {
    result,
    ...(ctx.collected.citations.length ? { citations: ctx.collected.citations } : {}),
    ...(ctx.collected.artifacts.length ? { artifacts: ctx.collected.artifacts } : {}),
  };
}

export async function handleInternalMcp(req: Request): Promise<Response> {
  const token = bearer(req);
  const body: any = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "请求格式错误" }, 400);
  if (!isServerName(body.server)) return json({ error: "未知 MCP 服务" }, 400);
  const server: ServerName = body.server;

  const inv = state.tokens.get(token);
  if (inv) {
    if (inv.revoked || inv.expires < Date.now()) return json({ error: "MCP 令牌已失效" }, 401);
    if (inv.server !== server) return json({ error: "MCP 令牌无权访问此服务" }, 403);
    const user = userById(inv.ctx.user.id);
    if (!user) return json({ error: "用户不存在" }, 401);
    if (body.action === "list") return json({ tools: toolCatalog(server, user.role) });
    if (body.action !== "call") return json({ error: "未知操作" }, 400);
    if (!inv.name || body.name !== inv.name) return json({ error: "MCP 令牌无权调用此工具" }, 403);
    try {
      const result = await executeOnce(inv);
      return json({ ok: true, result: result ?? null });
    } catch (e) {
      return json({ ok: false, error: errorMessage(e) });
    }
  }

  const user = externalUser(token);
  if (!user) return json({ error: "MCP 身份验证失败" }, 401);
  if (body.action === "list") return json({ tools: toolCatalog(server, user.role) });

  if (body.action === "respond") {
    const pending = state.externalInteractions.get(String(body.id || ""));
    if (!pending || pending.userId !== user.id) return json({ error: "交互请求不存在或已结束" }, 404);
    state.externalInteractions.delete(String(body.id));
    pending.resolve(body.response || { cancelled: true });
    return json({ ok: true });
  }

  if (body.action !== "call") return json({ error: "未知操作" }, 400);
  const controller = new AbortController();
  const encoder = new TextEncoder();
  const pendingIds = new Set<string>();
  const stream = new ReadableStream({
    start(controllerStream) {
      const send = (data: any) => {
        try { controllerStream.enqueue(encoder.encode(JSON.stringify(data) + "\n")); } catch {}
      };
      const elicit: Elicitor | undefined = body.elicitation
        ? (request) => new Promise((resolve, reject) => {
            const id = uid("ext");
            pendingIds.add(id);
            const timer = setTimeout(() => {
              state.externalInteractions.delete(id);
              resolve({ cancelled: true });
            }, 10 * 60_000);
            timer.unref?.();
            state.externalInteractions.set(id, {
              userId: user.id,
              kind: request.kind,
              fields: request.fields,
              resolve: (v) => { clearTimeout(timer); resolve(v); },
              reject: (e) => { clearTimeout(timer); reject(e); },
            });
            send({ type: "interaction", id, ...request });
          })
        : undefined;
      (async () => {
        try {
          const result = await executeExternal(user, server, String(body.name || ""), body.arguments || {}, controller.signal, elicit);
          send({ type: "result", ok: true, result });
        } catch (e) {
          send({ type: "result", ok: false, error: errorMessage(e) });
        } finally {
          for (const id of pendingIds) state.externalInteractions.delete(id);
          try { controllerStream.close(); } catch {}
        }
      })();
    },
    cancel() {
      controller.abort();
      for (const id of pendingIds) {
        state.externalInteractions.get(id)?.resolve({ cancelled: true });
        state.externalInteractions.delete(id);
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } });
}

export async function waitWithSignal<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return abortable(p, signal);
}
