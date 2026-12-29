// Build a retrieval evaluation set from the indexed course materials.
//   llm  : the model writes a student-style question for a sampled passage
//   bank : independent question-bank items aligned to a passage by their answer and explanation
// Output stays in data/eval (gitignored) because it is derived from course content.
//   npm run bench:rag:build -- [--per=60] [--bank=25] [--extend --seed=7 --per=80 --bank=0]
import fs from "node:fs";
import path from "node:path";
import { args, isolate, load, pool, rng, shuffle, sourceData, writeJson } from "../lib/harness.mjs";

isolate();
const db = load("lib/core/db.ts");
const { completeJSON, llmAvailable } = load("lib/core/llm.ts");
load("lib/platform/init.ts").ensureInit();
if (!llmAvailable()) { console.error("需要配置大模型才能生成评测问题"); process.exit(1); }

const perCourse = Number(args.per || 60);
const bankPer = Number(args.bank ?? 25);
const rand = rng(Number(args.seed || 20261229));
const out = path.resolve(args.out || path.join(sourceData, "eval", "rag-eval.json"));
const norm = s => String(s || "").normalize("NFKC").toLowerCase().replace(/[^\u3400-\u9fffa-z0-9]/g, "");
const grams = s => { const t = norm(s), g = new Set(); for (let i = 0; i < t.length - 1; i++) g.add(t.slice(i, i + 2)); return g; };
const info = s => (String(s).match(/[\u3400-\u9fff]/g) || []).length + (String(s).match(/[a-zA-Z]{3,}/g) || []).length * 2;

const courses = db.all("SELECT course_id, COUNT(*) n FROM chunks GROUP BY course_id ORDER BY course_id");
const jobs = [];
const corpus = {};
for (const { course_id } of courses) {
  const chunks = db.all(`SELECT ch.id, ch.file_id, ch.page, ch.seq, ch.text, f.title FROM chunks ch JOIN files f ON f.id=ch.file_id
    WHERE ch.course_id=? AND f.kind='course' ORDER BY ch.rowid`, [course_id]).map(c => ({ ...c, g: grams(c.text), nrm: norm(c.text) }));
  corpus[course_id] = chunks;
  const good = shuffle(chunks.filter(c => info(c.text) >= 60 && !/(\.{5,}|\d+\s*\n){6}/.test(c.text) && !/(目录|CONTENTS|contents)/.test(c.text.slice(0, 40))), rand);
  // Round-robin over files so that one long textbook does not dominate.
  const byFile = new Map();
  for (const c of good) (byFile.get(c.file_id) || byFile.set(c.file_id, []).get(c.file_id)).push(c);
  const picked = [], cap = Math.ceil(perCourse * 1.3);
  while (picked.length < cap && [...byFile.values()].some(l => l.length))
    for (const l of byFile.values()) if (l.length && picked.length < cap) picked.push(l.shift());
  for (const c of picked) jobs.push({ course_id, c });
}

const nearDup = (c, chunks) => chunks.filter(o => o.id !== c.id && [...c.g].filter(x => o.g.has(x)).length / Math.max(1, Math.min(c.g.size, o.g.size)) > 0.7 && o.g.size > c.g.size * 0.6).map(o => o.id);
const overlap = (q, text) => { const g = grams(q), t = norm(text); return [...g].filter(x => t.includes(x)).length / Math.max(1, g.size); };

let done = 0;
const generated = (await pool(jobs, Number(args.concurrency || 12), async ({ course_id, c }, i) => {
  const style = i % 3 === 2 ? "keyword" : "natural";
  for (let t = 0; t < 2; t++) {
    try {
      const r = await completeJSON(
        `你在为课程检索系统构造评测集。根据给出的课程片段，写一个真实学生会提出的检索问题。
要求：1. 答案必须能在片段中找到，问题要具体、可独立理解，不要出现“这段”“本文”“如图”“课件中”；
2. ${style === "keyword" ? "写成搜索框里的简短关键词式查询，8-20 字" : "写成学生口语化的完整问句，尽量用自己的话转述，除必要专有名词外不要照抄原句"}；
3. 若片段是目录、致谢、纯标题、残缺公式、乱码或题目选项堆砌，无法提出有意义的问题，ok 返回 false；
4. evidence 摘录片段中回答该问题的一句原文。
输出 {"ok":true,"query":"...","evidence":"..."}`, `资料：${c.title}\n${c.text}`, { timeoutMs: 40000 });
      process.stdout.write(`\r生成检索问题 ${++done}/${jobs.length}`);
      const query = String(r.query || "").trim();
      if (!r.ok || query.length < 4) return null;
      return { source: "llm", style, course_id, query, gold: [c.id, ...nearDup(c, corpus[course_id])], file_id: c.file_id, page: c.page, evidence: String(r.evidence || "").slice(0, 200), overlap: Number(overlap(query, c.text).toFixed(3)) };
    } catch {}
  }
  done++;
  return null;
})).filter(Boolean);
console.log();

// Align bank questions using only answer + explanation, with IDF weighting.
const bankJobs = [];
for (const { course_id } of courses) {
  const chunks = corpus[course_id];
  const df = new Map();
  for (const c of chunks) for (const g of c.g) df.set(g, (df.get(g) || 0) + 1);
  const idf = g => Math.log(1 + chunks.length / (1 + (df.get(g) || 0)));
  const qs = shuffle(db.all("SELECT id, stem, answer, options_json, explanation FROM questions WHERE course_id=? ORDER BY id", [course_id]), rand).slice(0, 400);
  let n = 0;
  for (const q of qs) {
    if (n >= bankPer * 2) break;
    const opts = db.parse(q.options_json, {});
    const ans = String(q.answer).split(",").map(a => opts[a.trim()] || a).join(" ");
    const g = [...grams(`${ans} ${q.explanation}`)];
    if (g.length < 15 || q.stem.length < 8 || q.stem.length > 150) continue;
    const total = g.reduce((a, x) => a + idf(x), 0);
    const scored = chunks.map(c => [c, g.reduce((a, x) => a + (c.g.has(x) ? idf(x) : 0), 0) / total]).sort((a, b) => b[1] - a[1]);
    if (!scored[0] || scored[0][1] < 0.55) continue;
    bankJobs.push({ course_id, q, ans, c: scored[0][0] });
    n++;
  }
}
const aligned = (await pool(bankJobs, 12, async ({ course_id, q, ans, c }) => {
  try {
    const r = await completeJSON(`判断课程片段是否包含解答这道题所需的关键知识。只输出 {"ok":true} 或 {"ok":false}`, `题目：${q.stem}\n答案：${ans}\n解析：${q.explanation}\n\n片段：${c.text}`, { timeoutMs: 40000 });
    return r.ok ? { source: "bank", style: "bank", course_id, query: q.stem, gold: [c.id, ...nearDup(c, corpus[course_id])], file_id: c.file_id, page: c.page, overlap: Number(overlap(q.stem, c.text).toFixed(3)) } : null;
  } catch { return null; }
})).filter(Boolean);

const items = [];
for (const { course_id } of courses) {
  const take = (list, n) => list.filter(x => x.course_id === course_id).slice(0, n).forEach((x, i) => items.push({ id: `${course_id}-${x.source}-${i}`, split: i % 3 === 0 ? "dev" : "test", ...x }));
  take(generated, perCourse);
  take(aligned, bankPer);
}
let saved = items, meta = { created_at: new Date().toISOString() };
if (args.extend) {
  // Extend only the development split, keeping held-out passages out of it.
  if (!fs.existsSync(out)) { console.error(`未找到 ${out}`); process.exit(1); }
  const prev = JSON.parse(fs.readFileSync(out, "utf8"));
  const held = new Set(prev.items.filter(i => i.split === "test").flatMap(i => i.gold));
  const used = new Set([...prev.items.map(i => i.gold[0]), ...held]);
  saved = items.filter(i => !i.gold.some(g => used.has(g))).map(i => ({ ...i, id: `x${args.seed || 0}-${i.id}`, split: "dev" }));
  meta = { ...prev, extended: true };
  writeJson(out, { ...meta, items: [...prev.items, ...saved] });
} else writeJson(out, { ...meta, items });
console.log(`已生成 ${saved.length} 条（模型生成 ${saved.filter(i => i.source === "llm").length}，题库对齐 ${saved.filter(i => i.source === "bank").length}）：${out}`);
db.getDb().close();
process.exit(0);
