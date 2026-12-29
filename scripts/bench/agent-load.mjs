// Agent runtime benchmark against a scripted local model, isolating platform overhead from model variance.
// Each run: a plan plus 4 retrieval calls in one step, then a final answer.
//   npm run bench:agent-load
import http from "node:http";
import { args, isolate, load, mean, pct, pool, report, rng, round } from "../lib/harness.mjs";
import { populate } from "../lib/population.mjs";
import { startHost } from "../lib/agent-host.mjs";

const mock = { delay: 0, embedDelay: 0, failRate: 0, capacity: Infinity, inflight: 0, peak: 0, rejected: 0, seq: 0, embedCalls: 0, embedDown: false };
const rand = rng(42);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let queries = ["数据"];
const vec = Array.from({ length: 1024 }, (_, i) => Math.sin(i));

const srv = http.createServer(async (req, res) => {
  let raw = ""; for await (const c of req) raw += c;
  const body = JSON.parse(raw || "{}");
  if (req.url.endsWith("/embeddings")) {
    mock.embedCalls++;
    await sleep(mock.embedDelay);
    if (mock.embedDown) return void res.writeHead(503).end();
    res.setHeader("content-type", "application/json");
    return void res.end(JSON.stringify({ data: body.input.map((_, index) => ({ index, embedding: vec })) }));
  }
  if (mock.inflight >= mock.capacity) { mock.rejected++; return void res.writeHead(429).end("busy"); }
  if (mock.failRate && rand() < mock.failRate) return void res.writeHead(503).end("unavailable");
  mock.inflight++; mock.peak = Math.max(mock.peak, mock.inflight);
  await sleep(mock.delay);
  mock.inflight--;
  const n = ++mock.seq;
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = delta => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  send({ reasoning_content: "分析问题" });
  if (!body.messages.some(m => m.role === "tool")) {
    const calls = [["update_plan", { steps: [{ title: "检索资料", status: "running" }] }], ["list_courses", {}],
      ...[0, 1, 2].map(i => ["search_knowledge", { query: `${queries[(n + i) % queries.length]} n${n}x${i}` }])];
    calls.forEach(([name, a], index) => send({ tool_calls: [{ index, id: `c${n}_${index}`, function: { name, arguments: JSON.stringify(a) } }] }));
  } else for (const t of ["根据", "检索", "结果", "回答如下。"]) send({ content: t });
  res.end("data: [DONE]\n\n");
});
await new Promise(r => srv.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${srv.address().port}`;
Object.assign(process.env, { LLM_API_BASE: url, LLM_MODEL: "mock", EMBEDDING_API_BASE: url, EMBEDDING_MODEL: "mock", LLM_MAX_CONCURRENCY: "24", AGENT_MAX_RUNS: "500", RERANK_MODE: "", AGENT_STRATEGY: "none" });

isolate();
const host = await startHost();
const db = load("lib/core/db.ts"), access = load("lib/core/access.ts"), rag = load("lib/platform/rag.ts");
db.getDb().prepare("UPDATE chunks SET embedding=?").run(new Uint8Array(new Float32Array(vec.map(v => v / 22.6)).buffer));
const kps = db.all("SELECT title FROM knowledge_points ORDER BY id LIMIT 30").map(k => k.title);
if (kps.length) queries = kps;
const pop = populate(db, access, 200);
const users = pop.users.map(u => access.userById(u.id));
const raw = db.getDb();
raw.exec("CREATE TEMP TABLE w(n INTEGER); INSERT INTO w VALUES (0); CREATE TEMP TRIGGER cw AFTER UPDATE ON main.messages BEGIN UPDATE w SET n=n+1; END;");
const writes = () => raw.prepare("SELECT n FROM w").get().n;

const batch = async (count, conc = count) => {
  const t = performance.now(), w = writes();
  const rs = await pool(Array.from({ length: count }, (_, i) => i), conc, i => host.chat(users[(i * 1) % users.length], "请检索课程资料并解释相关概念"));
  const good = rs.filter(r => r.ok && r.answer && r.tools.length === 4 && !r.toolErrors);
  if (good.length < rs.length && rs.find(r => r.error)) console.log("  sample error:", rs.find(r => r.error).error);
  return { runs: count, concurrency: conc, success_rate: round(good.length / count), runs_per_s: round(count / ((performance.now() - t) / 1000), 1),
    p50_ms: Math.round(pct(rs.map(r => r.ms), 50)), p95_ms: Math.round(pct(rs.map(r => r.ms), 95)), avg_ms: Math.round(mean(rs.map(r => r.ms))), db_writes_per_run: round((writes() - w) / count, 1),
    via_fallback: rs.filter(r => r.events.some(e => e.data?.fallback)).length };
};
const show = (k, v) => { console.log(k.padEnd(28), JSON.stringify(v)); return v; };
const out = {};
await batch(24, 8);
// Interleave the arms so that warm-up and drift hit all of them equally.
async function ab(arms, count, conc = count, rounds = 3, env, probe = () => ({})) {
  const got = Object.fromEntries(Object.keys(arms).map(k => [k, []]));
  for (let i = 0; i < rounds; i++) for (const k of i % 2 ? Object.keys(arms).reverse() : Object.keys(arms)) {
    process.env[env] = arms[k];
    mock.peak = mock.rejected = 0;
    const r = await batch(count, conc);
    got[k].push({ ...r, ...probe() });
  }
  delete process.env[env];
  for (const [k, rs] of Object.entries(got))
    out[k] = show(k, { ...Object.fromEntries(Object.keys(rs[0]).map(f => [f, f === "upstream_429" ? rs.reduce((a, r) => a + r[f], 0) : round(mean(rs.map(r => r[f])), f === "success_rate" ? 4 : 1)])), runs: count * rounds });
}
await ab({ persist_eager: "eager", persist_coalesced: "" }, 24, 8, 3, "AGENT_PERSIST");

mock.embedDelay = 200;
process.env.AGENT_PARALLEL_TOOLS = "0"; out.tools_serial = show("serial tools (200ms io)", await batch(10, 2));
process.env.AGENT_PARALLEL_TOOLS = "1"; out.tools_parallel = show("parallel tools (200ms io)", await batch(10, 2));
mock.embedDelay = 0;

out.concurrency = [];
mock.delay = 300;
for (const c of String(args.levels || "10,25,50,100").split(",").map(Number)) out.concurrency.push(show(`concurrency ${c}`, await batch(c)));

// Upstream that admits only 16 simultaneous requests.
mock.delay = 150; mock.capacity = 16;
await ab({ gate_off: "1000", gate_on: "16" }, 60, 60, 2, "LLM_MAX_CONCURRENCY", () => ({ peak_upstream: mock.peak, upstream_429: mock.rejected }));
mock.capacity = Infinity; mock.delay = 20; process.env.LLM_MAX_CONCURRENCY = "24";

mock.failRate = 0.2;
out.retry_under_20pct_503 = show("20% upstream 503", await batch(50, 10));
mock.failRate = 0;

mock.embedDelay = 200; mock.embedCalls = 0;
await Promise.all(Array.from({ length: 50 }, (_, i) => rag.searchKnowledge(users[i], { query: "并发去重测试查询" })));
out.embedding_dedup = show("50 identical searches", { requests: 50, upstream_calls: mock.embedCalls });
mock.embedDown = true; mock.embedDelay = 500; mock.embedCalls = 0;
let t = performance.now();
const down = await pool(Array.from({ length: 20 }, (_, i) => i), 1, i => rag.searchKnowledge(users[0], { query: `${queries[0]} 故障${i}` }));
out.embedding_outage = show("embedding outage", { searches: 20, served_by_bm25: down.filter(d => d.mode === "bm25").length, upstream_calls: mock.embedCalls, total_ms: Math.round(performance.now() - t) });
mock.embedDown = false; mock.embedDelay = 0;

// MCP outage: run from a directory without the bridge so every call takes the fallback path.
await load("lib/agent/mcp.ts").closeAllMcp();
const cwd = process.cwd(); process.chdir(process.env.DATA_DIR);
out.mcp_outage = show("mcp outage", await batch(20, 10));
process.chdir(cwd);

report(args.section || "agent_runtime", { note: "scripted local model; measures orchestration overhead only", ...out });
await host.close();
raw.close();
process.exit(0);
