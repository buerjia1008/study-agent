import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export async function startBridge(defaultServer) {
  const serverName = process.env.STUDY_MCP_SERVER || defaultServer;
  const base = new URL(process.env.STUDY_MCP_URL || "http://127.0.0.1:3000");
  if (!["http:", "https:"].includes(base.protocol)) throw new Error("STUDY_MCP_URL 必须是 HTTP 或 HTTPS 地址");
  if (base.protocol === "http:" && !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)) {
    throw new Error("远程 STUDY_MCP_URL 必须使用 HTTPS");
  }
  const externalToken = process.env.STUDY_MCP_TOKEN || "";

  const server = new Server(
    { name: `study-agent-${serverName}`, version: "1.0.0" },
    { capabilities: { tools: {} } },
  );

  async function post(token, body, signal) {
    if (!token) throw new Error("缺少 MCP 身份令牌，请设置 STUDY_MCP_TOKEN");
    const res = await fetch(new URL("/api/mcp/internal", base), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...body, server: serverName }),
      signal,
      redirect: "error",
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `MCP 回调失败（HTTP ${res.status}）`);
    }
    return res;
  }

  server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
    const token = request.params?._meta?.studyToken || externalToken;
    const res = await post(token, { action: "list" }, extra.signal);
    const data = await res.json();
    return { tools: data.tools || [] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const token = request.params?._meta?.studyToken || externalToken;
    try {
      const elicitation = Boolean(server.getClientCapabilities()?.elicitation);
      const res = await post(token, {
        action: "call",
        name: request.params.name,
        arguments: request.params.arguments || {},
        elicitation,
      }, extra.signal);

      let result;
      if ((res.headers.get("content-type") || "").includes("application/x-ndjson")) {
        const decoder = new TextDecoder();
        let buffer = "";
        for await (const chunk of res.body) {
          buffer += decoder.decode(chunk, { stream: true });
          let idx;
          while ((idx = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 1);
            if (!line.trim()) continue;
            const event = JSON.parse(line);
            if (event.type === "interaction") {
              let response;
              try {
                response = await elicit(server, event);
              } catch {
                response = { cancelled: true };
              }
              await post(token, { action: "respond", id: event.id, response }, extra.signal);
            } else if (event.type === "result") {
              result = event;
            }
          }
        }
      } else {
        result = await res.json();
      }
      if (!result) throw new Error("MCP 回调未返回结果");
      if (!result.ok) throw new Error(result.error || "工具执行失败");
      return { content: [{ type: "text", text: JSON.stringify(result.result ?? null) }] };
    } catch (e) {
      return {
        isError: true,
        content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }],
      };
    }
  });

  await server.connect(new StdioServerTransport());

  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    try { await server.close(); } catch {}
    process.exit(0);
  };
  process.stdin.on("end", close);
  process.stdin.on("close", close);
  process.on("SIGTERM", close);
  process.on("SIGINT", close);

  const parent = Number(process.env.STUDY_MCP_PARENT_PID || 0);
  if (parent > 0) {
    const timer = setInterval(() => {
      try {
        process.kill(parent, 0);
      } catch {
        close();
      }
    }, 5000);
    timer.unref();
  }
}

async function elicit(server, event) {
  const properties = {};
  const required = [];
  if (event.kind === "approval") {
    properties.approved = { type: "boolean", title: "批准此操作", default: false };
    required.push("approved");
  } else {
    for (const f of event.fields || []) {
      let p;
      if (f.type === "number") {
        p = { type: "number", title: f.label };
        if (f.min !== undefined) p.minimum = f.min;
        if (f.max !== undefined) p.maximum = f.max;
      } else if (f.type === "select") {
        p = {
          type: "string",
          title: f.label,
          enum: (f.options || []).map((o) => String(o.value)),
          description: (f.options || []).map((o) => `${o.value} = ${o.label}`).join("；"),
        };
      } else if (f.type === "multiselect") {
        p = {
          type: "string",
          title: f.label,
          description: "多个值用英文逗号分隔。" + (f.options || []).map((o) => `${o.value} = ${o.label}`).join("；"),
        };
      } else {
        p = { type: "string", title: f.label };
      }
      if (f.default !== undefined && f.type !== "multiselect") p.default = f.default;
      properties[f.name] = p;
      if (f.required) required.push(f.name);
    }
  }
  const details = event.details === undefined ? "" : `\n${JSON.stringify(event.details, null, 2)}`;
  const r = await server.elicitInput({
    mode: "form",
    message: `${event.title}\n${event.description || ""}${details}`,
    requestedSchema: { type: "object", properties, required },
  }, { timeout: 10 * 60_000 });
  if (r.action !== "accept") return { cancelled: true };
  if (event.kind === "approval") return { approved: r.content?.approved === true };
  return { values: r.content || {} };
}
