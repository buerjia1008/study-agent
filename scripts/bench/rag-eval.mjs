// Retrieval benchmark with ablations. Defaults to the held-out test split.
//   npm run bench:rag -- [--split=dev|test|all] [--scope=course|global] [--llm] [--ablate]
//   # Graded multi-relevance set with confidence intervals and paired tests against one variant:
//   npm run bench:rag -- --set=holdout --ci --vs=baseline [--origin=bank] [--sources]
import fs from "node:fs";
import path from "node:path";
import { args, isolate, load, mean, pct, pool, report, round, sourceData, writeJson } from "../lib/harness.mjs";
import { bootstrapCI, gradedNdcg, paired } from "../lib/stats.mjs";

const file = path.resolve(args.set === "holdout" ? path.join(sourceData, "eval", "rag-holdout.json") : args.set || path.join(sourceData, "eval", "rag-eval.json"));
if (!fs.existsSync(file)) { console.error("未找到评测集，请先运行 npm run " + (args.set === "holdout" ? "bench:rag:holdout" : "bench:rag:build")); process.exit(1); }
const split = args.split || (args.ablate ? "dev" : "test");
const global_ = args.scope === "global";
let items = JSON.parse(fs.readFileSync(file, "utf8")).items.filter(i => (split === "all" || i.split === split) && (!args.origin || String(args.origin).split(",").includes(i.source)));
if (args.limit) items = items.filter((_, i) => i % Math.ceil(items.length / Number(args.limit)) === 0);

isolate();
load("lib/platform/init.ts").ensureInit();
const db = load("lib/core/db.ts"), access = load("lib/core/access.ts"), rag = load("lib/platform/rag.ts");
const user = access.userById(db.get("SELECT id FROM users WHERE role='admin' AND status='active' ORDER BY created_at LIMIT 1").id);
const pos = new Map(db.all("SELECT id,file_id,seq FROM chunks").map(c => [c.id, c]));
items = items.filter(i => pos.has(i.gold[0]));

const modern = Boolean(rag.RAG_VARIANTS);
let variants = modern ? Object.fromEntries(Object.entries(rag.RAG_VARIANTS).filter(([k]) => (!/llm|cascade/.test(k) || args.llm) && (k !== "cross_rerank" || process.env.RERANK_API_BASE))) : { baseline: undefined, baseline_bm25: "off" };
if (args.variants && modern) variants = Object.fromEntries(String(args.variants).split(",").map(v => [v, rag.RAG_VARIANTS[v] ?? {}]));
if (modern && !args.variants) variants = { baseline_bm25: { legacy: true, off: true }, ...variants };
if (args.ablate && modern) {
  const on = { rerank: "feature" };
  variants = { full: on, ...Object.fromEntries(Object.entries({ clean: false, title: 0, coverage: 0, proximity: 0, neighbor: 0, quality: 0, diversify: false }).map(([k, v]) => [`without_${k}`, { ...on, [k]: v }])) };
}
if (args.tune) variants = Object.fromEntries(JSON.parse(fs.readFileSync(args.tune, "utf8")).map((v, i) => [v.name || String(i), v]));

const graded = items.some(i => i.grades);
const per = {
  recall_1: r => +(r.rank === 1), recall_5: r => +(r.rank > 0 && r.rank <= 5), mrr_10: r => (r.rank ? 1 / r.rank : 0), ndcg_10: r => r.ndcg,
};
const metrics = rows => ({
  n: rows.length,
  recall_1: round(mean(rows.map(r => +(r.rank === 1)))),
  recall_3: round(mean(rows.map(r => +(r.rank > 0 && r.rank <= 3)))),
  recall_5: round(mean(rows.map(r => +(r.rank > 0 && r.rank <= 5)))),
  mrr_10: round(mean(rows.map(r => (r.rank ? 1 / r.rank : 0)))),
  ndcg_10: round(mean(rows.map(r => r.ndcg))),
  ...(graded ? {
    // Share of all fully relevant passages found in the top 10 (capped by 10), and coverage of the judged pool.
    graded_recall_10: round(mean(rows.map(r => r.recall10))),
    judged_10: round(mean(rows.map(r => r.judged))),
    ...(rows.some(r => r.strict !== undefined) ? { strict_recall_1: round(mean(rows.filter(r => r.strict !== undefined).map(r => +(r.strict === 1)))) } : {}),
  } : {}),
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
    const golds = (it.grades ? it.gold : [it.gold[0]]).map(id => pos.get(id)).filter(Boolean);
    const ctx = hits.slice(0, 5).some(h => { const p = pos.get(h.chunk_id); return it.gold.includes(h.chunk_id) || golds.some(g => p.file_id === g.file_id && Math.abs(p.seq - g.seq) <= 1); });
    const ids = hits.map(h => h.chunk_id);
    const extra = it.grades ? {
      source: it.source, ndcg: gradedNdcg(ids, it.grades),
      recall10: ids.filter(id => it.gold.includes(id)).length / Math.min(10, it.gold.length),
      judged: ids.length ? ids.filter(id => id in it.grades).length / ids.length : 1,
      ...(it.strict ? { strict: ids.findIndex(id => it.strict.includes(id)) + 1 } : {}),
    } : { ndcg: rank ? 1 / Math.log2(rank + 1) : 0 };
    return { ...extra, id: it.id, style: it.style, course: `course_${courseNo.get(it.course_id)}`, rank, ctx, ms, deep: mode.includes("+rerank") };
  });
  if (embBase === undefined) delete process.env.EMBEDDING_API_BASE; else process.env.EMBEDDING_API_BASE = embBase;
  const by = k => Object.fromEntries([...new Set(rows.map(r => r[k]))].map(v => [v, metrics(rows.filter(r => r[k] === v))]));
  results[name] = { ...metrics(rows), model_rerank_rate: round(mean(rows.map(r => +r.deep))), avg_ms: round(mean(rows.map(r => r.ms)), 1), p50_ms: pct(rows.map(r => r.ms), 50), p95_ms: pct(rows.map(r => r.ms), 95), ...(args.ci ? { ci95: Object.fromEntries(Object.entries(per).map(([k, f]) => [k, bootstrapCI(rows.map(f))])) } : {}),
    by_style: by("style"), ...(graded ? { by_source: by("source") } : {}), by_course: by("course") };
  detail[name] = rows;
}
console.table(Object.fromEntries(Object.entries(results).map(([k, { by_style, by_source, by_course, ci95, ...m }]) => [k, m])));
for (const [k, r] of Object.entries(results)) if (r.ci95) console.log(k, "95% CI", JSON.stringify(r.ci95));
let significance;
if (args.vs && detail[args.vs]) {
  significance = { against: args.vs, test: "paired sign-flip randomisation, 5000 permutations; 95% paired bootstrap CI" };
  for (const [k, rows] of Object.entries(detail)) if (k !== args.vs)
    significance[k] = Object.fromEntries(Object.entries(per).map(([m, f]) => [m, paired(detail[args.vs].map(f), rows.map(f))]));
  console.log(JSON.stringify(significance));
}
if (args.sources && graded) console.table(Object.fromEntries(Object.entries(results).flatMap(([k, r]) => Object.entries(r.by_source).map(([s, m]) => [`${k}/${s}`, m]))));
if (args.styles) console.table(Object.fromEntries(Object.entries(results).flatMap(([k, r]) => Object.entries(r.by_style).map(([s, m]) => [`${k}/${s}`, m]))));
if (args.detail) writeJson(args.detail, detail);
const { items: all, stats } = JSON.parse(fs.readFileSync(file, "utf8"));
const countBy = k => all.reduce((o, i) => ({ ...o, [i[k]]: (o[i[k]] || 0) + 1 }), {});
if (!args.tune) report(args.section || ((args.ablate ? "rag_ablation" : global_ ? "rag_global" : "rag") + (graded ? "_graded" : "")), {
  split, scope: global_ ? "global" : "course", corpus_chunks: pos.size,
  ...(graded ? { labels: "graded 0/1/2, pooled; recall@k = at least one grade-2 passage in top k; nDCG uses exponential gains" } : {}),
  dataset: { total: all.length, by_split: countBy("split"), by_style: countBy("style"), ...(stats ? { by_source: countBy("source"), labelling: stats } : {}) }, variants: results,
  ...(significance ? { significance } : {}),
});
db.getDb().close();
process.exit(0);
