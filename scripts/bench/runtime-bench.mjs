// Deterministic checks of runtime plumbing: tool output, index updates, model-call governance and login throttling.
// Works against an older checkout too (`--root=<dir>`), which makes before/after comparisons possible.
//   npm run bench:runtime
import fs from "node:fs";
import path from "node:path";
import { args, codeRoot, isolate, load, pct, report, round } from "../lib/harness.mjs";
import { populate } from "../lib/population.mjs";

isolate();
Object.assign(process.env, { EMBEDDING_API_BASE: "", LLM_API_BASE: "", RERANK_API_BASE: "", LLM_RETRY_MS: "50" });
load("lib/platform/init.ts").ensureInit();
const db = load("lib/core/db.ts"), access = load("lib/core/access.ts"), rag = load("lib/platform/rag.ts");
const store = load("lib/agent/store.ts"), { executeTool } = load("lib/agent/registry.ts"), llm = load("lib/core/llm.ts");
const login = load("app/api/auth/login/route.ts");
store.initAgentStore();
const modern = fs.existsSync(path.join(codeRoot, "src/lib/agent/tool-output.ts")) ? load("lib/agent/tool-output.ts") : null;
const view = (name, raw, role, a = {}) => modern ? modern.prepareOutput(name, raw, role, a) : { output: store.bounded(raw, 12000) };
const ctx = (user, signal = new AbortController().signal) => ({ user, courseId: null, signal, emit: () => "", cite: () => 1, form: async () => ({}), approve: async () => false });
const S = access.userById("u_student"), T = access.userById("u_teacher");
const at = new Date().toISOString();
const size = v => JSON.stringify(v ?? null).length;
const isCut = o => o.full !== undefined || /…\[已截断|其余条目已省略|结果过长/.test(JSON.stringify(o.output));
const realFetch = globalThis.fetch;

// ---- index updates
const emb = { e: db.get("SELECT embedding FROM chunks WHERE embedding IS NOT NULL LIMIT 1")?.embedding || new Uint8Array(new Float32Array([1, 0, 0, 0]).buffer) };
const dim = emb.e.byteLength / 4;
const vec = Array.from(new Float32Array(Uint8Array.from(emb.e).buffer));
const timed = async q => { const t = performance.now(); await rag.searchKnowledge(T, { query: q }); return performance.now() - t; };
const cold = await timed("课程");
const file = db.get("SELECT * FROM files WHERE kind='course' AND visibility='course' ORDER BY id LIMIT 1");
const { id, ...cols } = file;
db.insert("files", { ...cols, id: "bench_f" });
const rebuild = [], backfill = [];
for (let i = 0; i < 8; i++) {
  rag.indexFile("bench_f", Array.from({ length: 24 }, (_, k) => ({ loc: `第${k + 1}页`, text: `第 ${i} 轮新增资料第 ${k} 页，介绍索引更新方法。` })));
  rebuild.push(await timed("索引更新"));
  const items = db.all("SELECT id,text FROM chunks WHERE file_id='bench_f'").map(c => ({ ...c, vector: vec }));
  if (rag.storeVectors) rag.storeVectors(items);
  else db.tx(() => { for (const c of items) db.run("UPDATE chunks SET embedding=? WHERE id=? AND text=?", [emb.e, c.id, c.text]); });
  backfill.push(await timed("索引更新"));
}
db.run("DELETE FROM chunks WHERE file_id='bench_f'");
db.run("DELETE FROM files WHERE id='bench_f'");
const index = { chunks: db.get("SELECT COUNT(*) n FROM chunks").n, vector_dim: dim, cold_ms: round(cold, 0), after_insert_p50_ms: pct(rebuild, 50), after_backfill_p50_ms: pct(backfill, 50) };

// ---- tool output
const courses = access.accessibleCourses(S);
const assess = (await executeTool(ctx(S), "list_assessments", {})).items;
const hw = (await executeTool(ctx(T), "list_homework", {})).items;
const tAssess = (await executeTool(ctx(T), "list_assessments", {})).items;
const classes = await executeTool(ctx(T), "list_classes", {});
let kpAll = 0, kpSeen = 0;
for (const c of courses) {
  const g = await executeTool(ctx(S), "get_knowledge_graph", { course_id: c.id });
  const shown = JSON.stringify(view("get_knowledge_graph", g, "student").output);
  const labels = new Set(g.nodes.map(n => n.label));
  for (const l of labels) { kpAll++; if (shown.includes(JSON.stringify(l).slice(0, -1))) kpSeen++; }
}
const samples = [
  ...[S, T].flatMap(u => ["list_courses", "get_dashboard", "list_files", "list_homework", "list_assessments", "get_analytics", "search_questions"].map(n => [u, n, {}])),
  [S, "list_wrong_questions", {}],
  ...courses.flatMap(c => [[S, "get_course", { course_id: c.id }], [T, "get_course", { course_id: c.id }], [S, "get_knowledge_graph", { course_id: c.id }], [T, "get_analytics", { course_id: c.id }], [T, "search_questions", { course_id: c.id }]]),
  ...assess.slice(0, 8).map(a => [S, "get_assessment", { assessment_id: a.id }]),
  ...tAssess.slice(0, 8).map(a => [T, "get_assessment", { assessment_id: a.id }]),
  ...hw.slice(0, 8).map(h => [T, "get_homework", { homework_id: h.id }]),
  ...classes.map(c => [T, "get_class", { class_id: c.id }]),
  ...db.all("SELECT id FROM attempts WHERE status='graded' ORDER BY id LIMIT 6").map(r => [T, "get_grading_detail", { record_id: r.id }]),
];
let chars = 0, n = 0, truncated = 0, recoverable = 0;
for (const [u, name, a] of samples) {
  let raw;
  try { raw = await executeTool(ctx(u), name, a); } catch { continue; }
  const o = view(name, raw, u.role, a);
  n++; chars += size(o.output);
  if (isCut(o)) { truncated++; if (o.full !== undefined) recoverable++; }
}
const body = Array.from({ length: 700 }, (_, i) => `第${i}行：这是一段用于检查分页的"示例"文本。`).join("\n");
db.insert("web_pages", { id: "bench_w", user_id: S.id, url: "https://example.com/", title: "bench", content: body, links_json: "[]", created_at: at });
const shownLen = s => s.replace(/…\[已截断，共 \d+ 字符\]$/, "").length;
let got = 0, pages = 0, off = 0;
while (off != null) {
  const r = view("open_web_page", await executeTool(ctx(S), "open_web_page", { page_id: "bench_w", offset: off }), "student").output;
  got += shownLen(r.content); off = r.next_offset; pages++;
}
const files = load("lib/platform/files.ts");
const f = await files.saveFile(S, { buffer: Buffer.from(body), fileName: "bench.txt", title: "bench", courseId: null, kind: "artifact", folder: "b", units: [{ loc: "第1部分", text: body }] });
let gotF = 0, next = { start: 1, offset: 0 };
while (next) {
  const r = view("read_file", await executeTool(ctx(S), "read_file", { file_id: f.id, ...next }), "student").output;
  gotF += r.units.reduce((s, u) => s + shownLen(u.text), 0); next = r.next;
}
const prof = JSON.stringify(view("get_my_profile", await executeTool(ctx(T), "get_my_profile", {}), "teacher").output);

// ---- model calls
Object.assign(process.env, { LLM_API_BASE: "http://mock", LLM_MODEL: "mock" });
const scoped = fn => (llm.withLLMScope ? llm.withLLMScope({ userId: T.id }, fn) : fn());
const ok = c => Response.json({ choices: [{ message: { content: c } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
const msgs = [{ role: "user", content: "x" }];
let active = 0, peak = 0;
globalThis.fetch = async () => { peak = Math.max(peak, ++active); await new Promise(r => setTimeout(r, 30)); active--; return ok("y"); };
await Promise.all(Array.from({ length: 60 }, () => llm.complete(msgs)));
const peakAll = peak; peak = 0;
await scoped(() => Promise.all(Array.from({ length: 12 }, () => llm.complete(msgs))));
const peakUser = peak;
let tries = 0;
globalThis.fetch = async () => { tries++; return new Response("", { status: 401 }); };
await llm.complete(msgs).catch(() => {});
let timeouts = 0;
globalThis.fetch = async () => { timeouts++; throw new DOMException("timeout", "TimeoutError"); };
await llm.complete(msgs).catch(() => {});
const ac = new AbortController();
globalThis.fetch = (_, init) => new Promise((res, rej) => { const t = setTimeout(() => res(ok('{"items":[]}')), 300); init.signal.addEventListener("abort", () => { clearTimeout(t); rej(init.signal.reason); }); setTimeout(() => ac.abort(new Error("stop")), 50); });
const countA = () => db.get("SELECT COUNT(*) n FROM assessments").n;
const a0 = countA();
await executeTool(ctx(S, ac.signal), "generate_assessment", { course_id: courses[0].id, count: 3, difficulty: 2, source: "mixed" }).catch(() => {});
const leaked = countA() - a0;
const fence = "```";
const A1 = JSON.stringify({ text: `示例：\n${fence}python\nprint(1)\n${fence}`, n: 2 }), A2 = JSON.stringify({ text: "普通文本}", n: 2 });
const cases = [
  [A2, A2], [`${fence}json\n${A2}\n${fence}`, A2], [`结果如下：${A2}`, A2], [`依据[1]整理如下：${A2}`, A2],
  [`${A2}\n（注：[以上]仅供参考）`, A2], [`${fence}JSON\n${A2}\n${fence}\n如有疑问请看{帮助}`, A2],
  [A1, A1], [`${fence}json\n${A1}\n${fence}`, A1], [A2.replace(":2}", ":2,}"), A2],
  ['{"text":"第一行\n第二行"}', JSON.stringify({ text: "第一行\n第二行" })],
];
const parsed = cases.filter(([c, want]) => { try { return JSON.stringify(llm.extractJSON(c)) === want; } catch { return false; } }).length;
globalThis.fetch = realFetch;
process.env.LLM_API_BASE = "";
const model = { peak_concurrency_60_calls: peakAll, peak_concurrency_one_user_12_calls: peakUser, attempts_on_401: tries, attempts_on_timeout: timeouts, assessments_created_after_stop: leaked, json_cases_parsed: `${parsed}/${cases.length}` };

// ---- login
const post = (username, password = "definitely-wrong") => login.POST(new Request("http://localhost/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password }) }));
db.insert("users", { id: "u_b1", username: "benchlock", password_hash: access.hashPassword("pw-123456"), real_name: "b", role: "student", student_no: "BL001", created_at: at });
const burst = await Promise.all(Array.from({ length: 40 }, (_, i) => post(i % 2 ? "BL001" : "benchlock")));
const auth = { guesses_checked_in_burst_of_40: burst.filter(r => r.status === 401).length, limit: 10 };

// ---- oversized roster at synthetic scale
populate(db, access, 600);
const big = db.get("SELECT assessment_id id FROM attempts GROUP BY assessment_id ORDER BY COUNT(*) DESC LIMIT 1").id;
const raw = await executeTool(ctx(T), "get_assessment", { assessment_id: big });
const o = view("get_assessment", raw, "teacher", { assessment_id: big });
let reach = 0;
if (modern) {
  if (o.full === undefined) reach = o.output.attempts.length;
  else { const st = new modern.ResultStash(); const handle = st.put(o.full); let k = 0; do { const r = st.read({ handle, path: "attempts", offset: k }); reach += r.items.length; k = r.next_offset; } while (k != null); }
} else reach = (o.output.attempts || []).filter(x => x.id).length;

const result = {
  tools: {
    samples: n, avg_chars: Math.round(chars / n), truncated, truncated_recoverable: recoverable,
    graph_labels_kept: round(kpSeen / kpAll), web_text_kept: round(got / body.length), web_pages_read: pages, file_text_kept: round(gotF / body.length),
    teacher_sees_invite_code: prof.includes(classes.length ? db.get("SELECT invite_code c FROM classes WHERE id=?", [classes[0].id]).c : "\u0000"),
    roster: { attempts: raw.attempts.length, raw_chars: size(raw), shown_chars: size(o.output), reachable: reach },
  },
  index, model, auth,
};
console.log(JSON.stringify(result, null, 2));
report(args.section || "runtime", result);
db.getDb().close();
process.exit(0);
