import { dbAll } from "./db";

export type MaterialHit = {
  id: string;
  course_id: string;
  course_name: string;
  chapter: string;
  title: string;
  source: string;
  text: string;
  score: number;
};

type MaterialRow = {
  id: string;
  course_id: string;
  course_name: string;
  chapter: string;
  title: string;
  source: string;
  text: string;
};

const STOP = new Set(["的", "了", "吗", "呢", "什么", "怎么", "如何", "一下", "请问", "我", "课程"]);

export function tokenize(text: string): string[] {
  const lower = text.toLowerCase();
  const latin = lower.match(/[a-z0-9_]+/g) || [];
  const hans = lower.match(/[\u4e00-\u9fff]/g) || [];
  const grams: string[] = [];
  for (let i = 0; i < hans.length; i++) {
    grams.push(hans[i]!);
    if (i + 1 < hans.length) grams.push(hans[i]! + hans[i + 1]!);
  }
  return [...latin, ...grams].filter((t) => t && !STOP.has(t));
}

function bm25(queryTokens: string[], docs: { tokens: string[]; tf: Map<string, number> }[], k1 = 1.4, b = 0.75) {
  const N = docs.length || 1;
  const avgdl = docs.reduce((s, d) => s + d.tokens.length, 0) / N;
  const df = new Map<string, number>();
  for (const doc of docs) {
    for (const term of new Set(doc.tokens)) df.set(term, (df.get(term) || 0) + 1);
  }
  return docs.map((doc) => {
    let score = 0;
    for (const term of queryTokens) {
      const f = doc.tf.get(term) || 0;
      if (!f) continue;
      const n = df.get(term) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      const denom = f + k1 * (1 - b + b * (doc.tokens.length / (avgdl || 1)));
      score += idf * ((f * (k1 + 1)) / denom);
    }
    return score;
  });
}

export function searchMaterials(query: string, courseIds: string[], limit = 5): MaterialHit[] {
  if (!courseIds.length) return [];
  const placeholders = courseIds.map(() => "?").join(",");
  const rows = dbAll<MaterialRow>(
    `SELECT m.id, m.course_id, c.name AS course_name, m.chapter, m.title, m.source, m.text
     FROM materials m JOIN courses c ON c.id = m.course_id
     WHERE m.course_id IN (${placeholders})`,
    courseIds,
  );
  const docs = rows.map((row) => {
    const tokens = tokenize(`${row.title} ${row.chapter} ${row.text}`);
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
    return { row, tokens, tf };
  });
  const qTokens = tokenize(query);
  const scores = bm25(qTokens, docs);
  return docs
    .map((doc, i) => ({ ...doc.row, score: scores[i] || 0 }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

export function keywordFallback(query: string, courseIds: string[], limit = 5): MaterialHit[] {
  const hits = searchMaterials(query, courseIds, limit);
  if (hits.length) return hits;
  const simplified = query.replace(/[？?。.!！]/g, " ").trim();
  if (simplified !== query) return searchMaterials(simplified, courseIds, limit);
  return [];
}
