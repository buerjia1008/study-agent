// Hosts the real agent runtime and MCP callback in-process for isolated evaluations.
import http from "node:http";
import { Readable } from "node:stream";
import { load } from "./harness.mjs";

export async function startHost() {
  load("lib/platform/init.ts").ensureInit();
  const mcp = load("lib/agent/mcp.ts"), rt = load("lib/agent/runtime.ts"), { errorResponse } = load("lib/agent/http.ts");
  load("lib/agent/store.ts").initAgentStore();
  const server = http.createServer(async (req, res) => {
    let out;
    try {
      out = await mcp.handleInternalMcp(new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers, body: Readable.toWeb(req), duplex: "half" }));
    } catch (e) { out = errorResponse(e); }
    res.writeHead(out.status, Object.fromEntries(out.headers));
    if (out.body) { try { for await (const c of out.body) res.write(c); } catch {} }
    res.end();
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function chat(user, input, { approve = false, form = {}, timeoutMs = 150000, strategy } = {}) {
    const t0 = performance.now();
    const events = new Map();
    let conversationId, error = "", first = 0, timer, timedOut = false;
    const textAt = new Map();
    const respond = body => setImmediate(() => { try { rt.respond(user, body); } catch { try { rt.respond(user, { id: body.id, cancelled: true }); } catch {} } });
    try {
      const start = () => rt.startChat(user, typeof input === "string" ? { message: input } : input, base);
      const stream = strategy === undefined ? start() : load("lib/agent/strategy.ts").withStrategy(strategy, start);
      for await (const chunk of stream) {
        const line = Buffer.from(chunk).toString().trim();
        if (!line) continue;
        const e = JSON.parse(line), prev = events.get(e.id) || {};
        events.set(e.id, { ...prev, ...e, content: typeof e.delta === "string" ? (prev.content || "") + e.delta : e.content ?? prev.content, data: { ...(prev.data || {}), ...(e.data || {}) } });
        if (!first && (e.type === "text" || e.type === "reasoning" || e.type === "tool")) first = performance.now() - t0;
        if (e.type === "text" && !e.parent_id && !textAt.has(e.id)) textAt.set(e.id, performance.now() - t0);
        if (e.type === "start" && !conversationId) {
          conversationId = e.data.conversation_id;
          timer = setTimeout(() => { timedOut = true; rt.stopRun(user, conversationId).catch(() => {}); }, timeoutMs);
        }
        if (e.type === "error") error = e.content || "error";
        if (e.type === "approval" && e.status === "waiting") respond({ id: e.data.approval_id, approved: approve });
        if (e.type === "form" && e.status === "waiting") {
          const values = {};
          for (const f of e.data.fields || []) {
            if (f.name in form) values[f.name] = form[f.name];
            else if (f.default !== undefined) values[f.name] = f.default;
            else if (f.options?.length) values[f.name] = f.type === "multiselect" ? [f.options[0].value] : f.options[0].value;
            else if (f.type === "number") values[f.name] = Math.max(f.min ?? 1, Math.min(f.max ?? 3, 3));
            else values[f.name] = f.type === "date" ? "2027-03-01" : "评测填写内容";
          }
          respond({ id: e.data.form_id, values });
        }
      }
    } catch (e) { error = e.message; }
    clearTimeout(timer);
    const list = [...events.values()];
    const texts = list.filter(e => e.type === "text" && !e.parent_id);
    const done = list.find(e => e.type === "done");
    return {
      conversationId, events: list, error: timedOut ? "timeout" : error,
      ok: !error && done?.status === "done",
      answer: (texts.filter(e => !e.data?.intermediate).at(-1) || texts.at(-1))?.content || "",
      tools: list.filter(e => e.type === "tool").map(e => e.data.name),
      toolErrors: list.filter(e => e.type === "tool" && e.status === "error").length,
      citations: list.find(e => e.type === "citation")?.data.citations || [],
      cards: list.find(e => e.type === "cards")?.data.cards || [],
      kinds: list.filter(e => e.type === "artifact").map(e => e.data.kind),
      approval: list.some(e => e.type === "approval"), form: list.some(e => e.type === "form"),
      // `answerAt` ignores synthetic first steps such as prefetched retrieval.
      usage: done?.data.usage || {}, ms: performance.now() - t0, ttft: first,
      answerAt: textAt.get((texts.filter(e => !e.data?.intermediate).at(-1) || texts.at(-1))?.id) || 0,
    };
  }
  return {
    chat, rt, base,
    async close() { await mcp.closeAllMcp().catch(() => {}); server.closeAllConnections(); server.close(); },
  };
}
