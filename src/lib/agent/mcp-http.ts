import { randomUUID } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { ensureInit } from "@/lib/platform/init";
import { userById, userFromRequest } from "@/lib/core/access";
import { bearer, executeExternal, externalUser, type Elicitor } from "./mcp";
import { isServerName, toolCatalog } from "./registry";
import { checkOrigin, errorResponse } from "./http";
import { errorMessage, initAgentStore } from "./store";
import type { ServerName } from "./types";

type Session = {
  userId: string;
  name: ServerName;
  server: Server;
  transport: WebStandardStreamableHTTPServerTransport;
  last: number;
};

const g = globalThis as typeof globalThis & { __studyMcpHttp?: Map<string, Session> };
const sessions = (g.__studyMcpHttp ||= new Map<string, Session>());

function cleanup() {
  for (const [id, s] of sessions) {
    if (Date.now() - s.last > 30 * 60_000) {
      sessions.delete(id);
      void s.server.close().catch(() => {});
    }
  }
}

function createSession(userId: string, name: ServerName): Session {
  const server = new Server({ name: `study-agent-${name}`, version: "1.0.0" }, { capabilities: { tools: {} } });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (id) => { sessions.set(id, session); },
    onsessionclosed: (id) => { sessions.delete(id); },
  });
  const session: Session = { userId, name, server, transport, last: Date.now() };

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const user = userById(userId);
    if (!user) throw new Error("用户不存在");
    return { tools: toolCatalog(name, user.role) } as any;
  });

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    try {
      const user = userById(userId);
      if (!user) throw new Error("用户不存在");
      const elicit: Elicitor | undefined = server.getClientCapabilities()?.elicitation
        ? async (event) => {
            const properties: Record<string, any> = {};
            const required: string[] = [];
            if (event.kind === "approval") {
              properties.approved = { type: "boolean", title: "批准此操作", default: false };
              required.push("approved");
            } else {
              for (const f of event.fields || []) {
                if (f.type === "number") {
                  properties[f.name] = {
                    type: "number", title: f.label,
                    ...(f.min !== undefined ? { minimum: f.min } : {}),
                    ...(f.max !== undefined ? { maximum: f.max } : {}),
                  };
                } else if (f.type === "select") {
                  properties[f.name] = {
                    type: "string", title: f.label,
                    enum: (f.options || []).map((o) => String(o.value)),
                    description: (f.options || []).map((o) => `${o.value} = ${o.label}`).join("；"),
                  };
                } else {
                  properties[f.name] = {
                    type: "string", title: f.label,
                    ...(f.type === "multiselect" ? {
                      description: "多个值用英文逗号分隔。" + (f.options || []).map((o) => `${o.value} = ${o.label}`).join("；"),
                    } : {}),
                  };
                }
                if (f.default !== undefined && f.type !== "multiselect") properties[f.name].default = f.default;
                if (f.required) required.push(f.name);
              }
            }
            const details = event.details === undefined ? "" : `\n${JSON.stringify(event.details, null, 2)}`;
            const r = await server.elicitInput({
              mode: "form",
              message: `${event.title}\n${event.description || ""}${details}`,
              requestedSchema: { type: "object", properties, required },
            }, { timeout: 10 * 60_000, relatedRequestId: extra.requestId } as any);
            if (r.action !== "accept") return { cancelled: true };
            if (event.kind === "approval") return { approved: r.content?.approved === true };
            return { values: r.content || {} };
          }
        : undefined;
      const result = await executeExternal(user, name, request.params.name, request.params.arguments || {}, extra.signal, elicit);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: errorMessage(e) }] };
    }
  });
  return session;
}

export async function handleMcpHttp(req: Request, name: string): Promise<Response> {
  try {
    ensureInit();
    initAgentStore();
    if (!isServerName(name)) return Response.json({ error: "未知 MCP 服务" }, { status: 404 });
    const token = bearer(req);
    const user = token ? externalUser(token) : userFromRequest(req);
    if (!user) {
      return Response.json({ error: "请提供有效的 MCP 访问令牌" }, {
        status: 401, headers: { "WWW-Authenticate": "Bearer" },
      });
    }
    if (!token) checkOrigin(req);
    else if (req.headers.get("origin")) checkOrigin(req);
    cleanup();

    const sid = req.headers.get("mcp-session-id");
    if (sid) {
      const s = sessions.get(sid);
      if (!s || s.userId !== user.id || s.name !== name) {
        return Response.json({ error: "MCP 会话不存在或已过期" }, { status: 404 });
      }
      s.last = Date.now();
      return await s.transport.handleRequest(req);
    }
    if (req.method !== "POST") {
      return Response.json({ error: "缺少 MCP 会话" }, { status: 400, headers: { Allow: "POST" } });
    }
    const parsed: any = await req.json().catch(() => null);
    if (!parsed) return Response.json({ error: "请求格式错误" }, { status: 400 });
    const requests = Array.isArray(parsed) ? parsed : [parsed];
    if (!requests.some((r) => r?.method === "initialize")) {
      return Response.json({ error: "请先初始化 MCP 会话" }, { status: 400 });
    }
    const own = [...sessions.values()].filter((s) => s.userId === user.id);
    if (own.length >= 10) {
      own.sort((a, b) => a.last - b.last);
      const old = own[0];
      for (const [id, s] of sessions) if (s === old) sessions.delete(id);
      void old.server.close().catch(() => {});
    }
    const s = createSession(user.id, name);
    await s.server.connect(s.transport);
    return await s.transport.handleRequest(req, { parsedBody: parsed });
  } catch (e) {
    return errorResponse(e);
  }
}
