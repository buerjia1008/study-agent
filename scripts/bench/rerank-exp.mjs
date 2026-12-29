// Cross-encoder experiment: tune fusion on development queries, then confirm once on held-out ones.
//   python scripts/bench/rerank-server.py --model BAAI/bge-reranker-v2-m3
//   npm run bench:rerank -- --model=bge-reranker-v2-m3 [--url=http://127.0.0.1:8765] [--llm]
// --latency=12 only times the default number of candidates, e.g. for a CPU deployment.
// Dev: original dev split (single label) + graded dev split. Test: graded test split and original test split.
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { args, isolate, load, mean, pct, pool, report, round, sourceData, writeJson } from "../lib/harness.mjs";
import { gradedNdcg, paired } from "../lib/stats.mjs";

const dir = path.join(sourceData, "eval");
const model = String(args.model || process.env.RERANK_MODEL || "reranker");
const url = String(args.url || process.env.RERANK_API_BASE || "http://127.0.0.1:8765").replace(/\/$/, "");
const read = f => (fs.existsSync(path.join(dir, f)) ? JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")).items : []);

isolate();
load("lib/platform/init.ts").ensureInit();
const db = load("lib/core/db.ts"), access = load("lib/core/access.ts"), rag = load("lib/platform/rag.ts");
const user = access.userById(db.get("SELECT id FROM users WHERE role='admin' AND status='active' ORDER BY created_at LIMIT 1").id);
const ids = new Set(db.all("SELECT id FROM chunks").map(c => c.id));
const live = l => l.filter(i => ids.has(i.gold[0]));
const orig = live(read("rag-eval.json")), graded = live(read("rag-holdout.json"));
const dev = [...orig, ...graded].filter(i => i.split === "dev");
const tests = { graded_test: graded.filter(i => i.split === "test"), original_test: orig.filter(i => i.split === "test") };

// A caching proxy lets many fusion settings reuse the same model scores while going through production code.
const cacheFile = path.join(dir, `rerank-cache-${model.replace(/\W+/g, "_")}.json`);
const cache = new Map(fs.existsSync(cacheFile) ? Object.entries(JSON.parse(fs.readFileSync(cacheFile, "utf8"))) : []);
const key = (q, d) => createHash("sha1").update(q + "\0" + d).digest("base64").slice(0, 16);
const call = async (query, documents) => {
  const r = await fetch(`${url}/rerank`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, query, documents, top_n: documents.length }) });
  if (!r.ok) throw new Error(`rerank HTTP ${r.status}`);
  const s = [];
  for (const x of (await r.json()).results) s[x.index] = x.relevance_score;
  return s;
};
let bypass = false;
const proxy = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req.setEncoding("utf8")) body += c;
  const { query, documents } = JSON.parse(body);
  try {
    let s;
    if (bypass) s = await call(query, documents);
    else {
      const keys = documents.map(d => key(query, d));
      const miss = keys.map((k, i) => i).filter(i => !cache.has(keys[i]));
      if (miss.length) (await call(query, miss.map(i => documents[i]))).forEach((v, j) => cache.set(keys[miss[j]], Math.round(v * 1000) / 1000));
      s = keys.map(k => cache.get(k));
    }
    res.end(JSON.stringify({ results: s.map((v, index) => ({ index, relevance_score: v })) }));
  } catch (e) { console.error(e); process.exit(1); }
});
await new Promise(r => proxy.listen(0, "127.0.0.1", r));
Object.assign(process.env, { RERANK_API_BASE: `http://127.0.0.1:${proxy.address().port}`, RERANK_MODEL: model, RERANK_TIMEOUT_MS: "120000", RERANK_MODE: "feature" });

const score = (it, got) => {
  const rank = got.findIndex(id => it.gold.includes(id)) + 1;
  return { r1: +(rank === 1), r5: +(rank > 0 && rank <= 5), mrr: rank ? 1 / rank : 0, ndcg: it.grades ? gradedNdcg(got, it.grades) : rank ? 1 / Math.log2(rank + 1) : 0 };
};
const avg = rows => Object.fromEntries(["r1", "r5", "mrr", "ndcg"].map(k => [k, round(mean(rows.map(r => r[k])))]));
async function run(items, config, conc = 1) {
  return pool(items, conc, async it => {
    const t = performance.now();
    const { hits, mode } = await rag.searchKnowledge(user, { query: it.query, courseId: it.course_id, limit: 10, config });
    const s = { ...score(it, hits.map(h => h.chunk_id)), deep: +mode.includes("+rerank"), ms: performance.now() - t };
    if (config.rerank === "cross" && !s.deep) throw new Error("cross encoder did not run");
    return s;
  });
}
const warm = l => pool(l, 16, it => rag.searchKnowledge(user, { query: it.query, courseId: it.course_id, limit: 1 }));
if (args.latency) {
  bypass = true;
  const n = Number(args.latency), cfg = { rerank: "cross", crossTop: Number(args.top || rag.RAG_DEFAULT.crossTop), crossDoc: args.doc || rag.RAG_DEFAULT.crossDoc };
  const items = [...dev.slice(0, 1), ...tests.original_test.slice(0, n)];
  const timed = await warm(items).then(() => run(items, cfg));
  const ms = timed.slice(1).map(r => r.ms);
  const o = { model, n: ms.length, candidates: cfg.crossTop, p50: pct(ms, 50), p95: pct(ms, 95) };
  console.log(o);
  report(args.section || "rerank_latency", o);
  process.exit(0);
}
await warm([...dev, ...tests.graded_test, ...tests.original_test]);
const save = () => fs.writeFileSync(cacheFile, JSON.stringify(Object.fromEntries(cache)));

// Objective: half MRR, half nDCG; the graded dev queries count double because they are closer to the target setting.
const objective = rows => { let s = 0, w = 0; rows.forEach((r, i) => { const k = dev[i].grades ? 2 : 1; s += k * (r.mrr + r.ndcg) / 2; w += k; }); return s / w; };
const base = { rerank: "feature" };
const devBase = await run(dev, base);
console.log("dev base", avg(devBase));

const tried = [];
const attempt = async cfg => { const c = { rerank: "cross", ...cfg }; const rows = await run(dev, c); const o = { cfg: c, obj: objective(rows), ...avg(rows) }; tried.push(o); return o; };
let best = { obj: -1 };
const consider = o => { if (o.obj > best.obj) best = o; };
for (const crossDoc of ["title", "text", "clean", "context"]) {
  for (const crossWeight of [0.4, 0.6, 0.8]) consider(await attempt({ crossDoc, crossTop: 20, crossNorm: "zscore", crossWeight }));
  save();
  console.log(crossDoc, best.cfg, round(best.obj));
}
const { crossDoc } = best.cfg;
for (const crossTop of [10, 20, 30]) for (const crossNorm of ["ratio", "minmax", "zscore"]) for (const crossWeight of [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 1])
  consider(await attempt({ crossDoc, crossTop, crossNorm, crossWeight }));
save();
console.log("best", best);

// Smaller candidate list when it costs under 0.003 on dev; prefer the centre of a plateau over a spike.
const smoothed = o => mean(tried.filter(x => x.cfg.crossDoc === o.cfg.crossDoc && x.cfg.crossTop === o.cfg.crossTop && x.cfg.crossNorm === o.cfg.crossNorm && Math.abs(x.cfg.crossWeight - o.cfg.crossWeight) < 0.11).map(x => x.obj));
const grid = tried.slice(12).map(o => ({ ...o, sm: smoothed(o) })).sort((a, b) => b.sm - a.sm);
const pick = grid.filter(o => o.sm >= grid[0].sm - 0.003).sort((a, b) => a.cfg.crossTop - b.cfg.crossTop || b.sm - a.sm)[0];
const chosen = pick.cfg;
console.log("chosen", pick);

const legacyCross = { rerank: "cross", crossTop: 20, crossNorm: "ratio", crossWeight: 0.7, crossDoc: "title" };
// Cascade threshold: the smallest margin that keeps 80% of the dev gain.
const fullGain = objective(await run(dev, chosen)) - objective(devBase);
const sweep = [];
let margin = 0.1;
for (const m of [0.05, 0.1, 0.15, 0.2, 0.3]) {
  const rows = await run(dev, { ...chosen, rerank: "cross_cascade", margin: m });
  sweep.push({ margin: m, rate: round(mean(rows.map(r => r.deep))), gain: round(objective(rows) - objective(devBase)), ...avg(rows) });
}
margin = (sweep.find(s => fullGain > 0 && s.gain >= 0.8 * fullGain) || sweep.at(-1)).margin;
console.table(sweep);

const variants = { feature: base, cross_untuned: legacyCross, cross_only: { ...chosen, crossWeight: 1 }, cross_fused: chosen, cross_cascade: { ...chosen, rerank: "cross_cascade", margin } };
const out = { model, dev_queries: dev.length, dev: { feature: avg(devBase), chosen: avg(await run(dev, chosen)), cascade_sweep: sweep }, chosen, cascade_margin: margin };

for (const [name, items] of Object.entries(tests)) {
  if (!items.length) continue;
  const res = {};
  for (const [v, cfg] of Object.entries(variants)) res[v] = await run(items, cfg);
  if (args.llm && name === "graded_test") res.llm_cascade = await run(items, { rerank: "cascade" }, 10);
  save();
  const summary = subset => Object.fromEntries(Object.entries(res).map(([v, rows]) => {
    const a = rows.filter((_, i) => subset(items[i])), b = res.feature.filter((_, i) => subset(items[i]));
    return [v, { n: a.length, ...avg(a), trigger_rate: round(mean(a.map(r => r.deep))), ...(v === "feature" ? {} : { vs_feature: Object.fromEntries(["r1", "mrr", "ndcg"].map(k => [k, paired(b.map(r => r[k]), a.map(r => r[k]))])) }) }];
  }));
  out[name] = summary(() => true);
  if (name === "graded_test") { out.graded_test_bank = summary(i => i.style === "bank"); out.graded_test_synthetic = summary(i => i.style !== "bank"); }
  console.log(name);
  console.table(Object.fromEntries(Object.entries(out[name]).map(([v, { vs_feature: d, ...m }]) => [v, { ...m, d_mrr: d?.mrr.delta, p_mrr: d?.mrr.p, d_ndcg: d?.ndcg.delta, p_ndcg: d?.ndcg.p }])));
}

// Latency without the cache, one query at a time.
bypass = true;
const sample = dev.slice(0, 5).concat(tests.original_test.slice(0, 40));
out.latency_ms = {};
for (const k of [...new Set([10, 20, chosen.crossTop])]) {
  const ms = (await run(sample, { ...chosen, crossTop: k })).slice(5).map(r => r.ms);
  out.latency_ms[`top_${k}`] = { p50: pct(ms, 50), p95: pct(ms, 95) };
}
console.log(out.latency_ms);
writeJson(path.join(dir, `rerank-grid-${model.replace(/\W+/g, "_")}.json`), tried);
report(args.section || "rerank_exp", out);
db.getDb().close();
process.exit(0);
