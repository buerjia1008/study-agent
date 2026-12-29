// Retrieval benchmark with ablations. Defaults to the held-out test split.
//   npm run bench:rag -- [--split=dev|test|all] [--scope=course|global] [--llm] [--ablate]
import fs from "node:fs";
import path from "node:path";
import { args, isolate, load, mean, pct, pool, report, round, sourceData, writeJson } from "../lib/harness.mjs";

const file = path.resolve(args.set || path.join(sourceData, "eval", "rag-eval.json"));
if (!fs.existsSync(file)) { console.error("未找到评测集，请先运行 npm run bench:rag:build"); process.exit(1); }
const split = args.split || (args.ablate ? "dev" : "test");
const global_ = args.scope === "global";
let items = JSON.parse(fs.readFileSync(file, "utf8")).items.filter(i => split === "all" || i.split === split);
if (args.limit) items = items.filter((_, i) => i % Math.ceil(items.length / Number(args.limit)) === 0);

isolate();
load("lib/platform/init.ts").ensureInit();
const db = load("lib/core/db.ts"), access = load("lib/core/access.ts"), rag = load("lib/platform/rag.ts");
const user = access.userById(db.get("SELECT id FROM users WHERE role='admin' AND status='active' ORDER BY created_at LIMIT 1").id);
const pos = new Map(db.all("SELECT id,file_id,seq FROM chunks").map(c => [c.id, c]));
items = items.filter(i => pos.has(i.gold[0]));

const modern = Boolean(rag.RAG_VARIANTS);
let variants = modern ? Object.fromEntries(Object.entries(rag.RAG_VARIANTS).filter(([k]) => !/llm|cascade/.test(k) || args.llm)) : { baseline: undefined, baseline_bm25: "off" };
if (args.variants && modern) variants = Object.fromEntries(String(args.variants).split(",").map(v => [v, rag.RAG_VARIANTS[v] ?? {}]));
if (modern && !args.variants) variants = { baseline_bm25: { legacy: true, off: true }, ...variants };
if (args.ablate && modern) {
  const on = { rerank: "feature" };
  variants = { full: on, ...Object.fromEntries(Object.entries({ clean: false, title: 0, coverage: 0, proximity: 0, neighbor: 0, quality: 0, diversify: false }).map(([k, v]) => [`without_${k}`, { ...on, [k]: v }])) };
}
if (args.tune) variants = Object.fromEntries(JSON.parse(fs.readFileSync(args.tune, "utf8")).map((v, i) => [v.name || String(i), v]));

const metrics = rows => ({
  n: rows.length,
  recall_1: round(mean(rows.map(r => +(r.rank === 1)))),
  recall_3: round(mean(rows.map(r => +(r.rank > 0 && r.rank <= 3)))),
  recall_5: round(mean(rows.map(r => +(r.rank > 0 && r.rank <= 5)))),
  mrr_10: round(mean(rows.map(r => (r.rank ? 1 / r.rank : 0)))),
  ndcg_10: round(mean(rows.map(r => (r.rank ? 1 / Math.log2(r.rank + 1) : 0)))),
  // Evidence actually delivered to the model: an exact hit or a hit whose neighbour window contains it.
  context_recall_5: round(mean(rows.map(r => +r.ctx))),
});

const embBase = process.env.EMBEDDING_API_BASE;
// Warm the query-embedding cache so latencies compare retrieval work fairly.
if (embBase) await pool(items, 16, it => rag.searchKnowledge(user, { query: it.query, courseId: it.course_id, limit: 1 }));
// Published aggregates use anonymous course labels.
const courseNo = new Map([...new Set(items.map(i => i.course_id))].sort().map((c, i) => [c, i + 1]));
const results = {}, detail = {};
for (const [name, cfg] of Object.entries(variants)) {
  if (cfg === "off" || cfg?.off) process.env.EMBEDDING_API_BASE = "";
  const rows = await pool(items, /llm|cascade/.test(cfg?.rerank || "") ? 10 : 1, async it => {
    const t = performance.now();
    const { hits, mode } = await rag.searchKnowledge(user, { query: it.query, courseId: global_ ? null : it.course_id, limit: 10, ...(cfg && cfg !== "off" ? { config: cfg } : {}) });
    const ms = performance.now() - t;
    const rank = hits.findIndex(h => it.gold.includes(h.chunk_id)) + 1;
    const g = pos.get(it.gold[0]);
    const ctx = hits.slice(0, 5).some(h => { const p = pos.get(h.chunk_id); return it.gold.includes(h.chunk_id) || (p.file_id === g.file_id && Math.abs(p.seq - g.seq) <= 1); });
    return { id: it.id, style: it.style, course: `course_${courseNo.get(it.course_id)}`, rank, ctx, ms, deep: mode.includes("+rerank") };
  });
  process.env.EMBEDDING_API_BASE = embBase;
  const by = k => Object.fromEntries([...new Set(rows.map(r => r[k]))].map(v => [v, metrics(rows.filter(r => r[k] === v))]));
  results[name] = { ...metrics(rows), model_rerank_rate: round(mean(rows.map(r => +r.deep))), avg_ms: round(mean(rows.map(r => r.ms)), 1), p50_ms: pct(rows.map(r => r.ms), 50), p95_ms: pct(rows.map(r => r.ms), 95), by_style: by("style"), by_course: by("course") };
  detail[name] = rows;
}
console.table(Object.fromEntries(Object.entries(results).map(([k, { by_style, by_course, ...m }]) => [k, m])));
if (args.styles) console.table(Object.fromEntries(Object.entries(results).flatMap(([k, r]) => Object.entries(r.by_style).map(([s, m]) => [`${k}/${s}`, m]))));
if (args.detail) writeJson(args.detail, detail);
const all = JSON.parse(fs.readFileSync(file, "utf8")).items;
const countBy = k => all.reduce((o, i) => ({ ...o, [i[k]]: (o[i[k]] || 0) + 1 }), {});
if (!args.tune) report(args.section || (args.ablate ? "rag_ablation" : global_ ? "rag_global" : "rag"), {
  split, scope: global_ ? "global" : "course", corpus_chunks: pos.size,
  dataset: { total: all.length, by_split: countBy("split"), by_style: countBy("style") }, variants: results,
});
db.getDb().close();
process.exit(0);
