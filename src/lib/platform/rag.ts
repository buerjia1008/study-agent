import { all, fail, get, getDb, run, tx, type Row } from "../core/db";
import { courseAccess, type User } from "../core/access";
import { embed, embeddingsAvailable } from "../core/llm";
import { fileAccess, searchableFiles } from "./file-access";
import { hash, tokenize } from "./util";

export type Unit = { loc: string; text: string };
export type SearchHit = {
  chunk_id: string;
  file_id: string;
  course_id: string | null;
  course_name: string;
  title: string;
  loc: string;
  page: number;
  text: string;
  score: number;
  methods: string[];
};

type Chunk = {
  id: string;
  file_id: string;
  seq: number;
  loc: string;
  page: number;
  text: string;
  tf: Map<string, number>;
  len: number;
  vector?: Float32Array;
};
type Index = {
  version: string;
  chunks: Chunk[];
  byId: Map<string, Chunk>;
  byFile: Map<string, Chunk[]>;
  postings: Map<string, number[]>;
};

const g = globalThis as unknown as {
  __platformRag?: {
    index?: Index;
    timer?: NodeJS.Timeout;
    running?: boolean;
    retryAfter?: number;
    queries: Map<string, Float32Array>;
  };
};
const state: NonNullable<typeof g.__platformRag> = (g.__platformRag ||= { queries: new Map() });

export function ensureRagSchema() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS platform_meta (key TEXT PRIMARY KEY, value TEXT);
    INSERT OR IGNORE INTO platform_meta(key,value) VALUES ('rag_version','0');
    CREATE TRIGGER IF NOT EXISTS platform_chunks_insert AFTER INSERT ON chunks BEGIN
      UPDATE platform_meta SET value=CAST(value AS INTEGER)+1 WHERE key='rag_version';
    END;
    CREATE TRIGGER IF NOT EXISTS platform_chunks_delete AFTER DELETE ON chunks BEGIN
      UPDATE platform_meta SET value=CAST(value AS INTEGER)+1 WHERE key='rag_version';
    END;
    CREATE TRIGGER IF NOT EXISTS platform_chunks_update AFTER UPDATE ON chunks BEGIN
      UPDATE platform_meta SET value=CAST(value AS INTEGER)+1 WHERE key='rag_version';
    END;
  `);
}

export function pageOf(loc: string, fallback = 1): number {
  const m = String(loc || "").match(/(?:第\s*)?(\d+)\s*(?:页|张|节|部分)?/);
  const n = m ? Number(m[1]) : fallback;
  return n > 0 ? n : fallback;
}

export function splitText(text: string, size = 850, overlap = 100): string[] {
  const s = String(text || "").replace(/\r\n/g, "\n").replace(/\u0000/g, "").trim();
  if (!s) return [];
  if (s.length <= size) return [s];
  const out: string[] = [];
  let start = 0;
  while (start < s.length) {
    let end = Math.min(s.length, start + size);
    if (end < s.length) {
      const window = s.slice(start + Math.floor(size * 0.6), end);
      let cut = -1;
      for (const sep of ["\n\n", "\n", "。", "！", "？", ". ", "；"]) {
        const i = window.lastIndexOf(sep);
        if (i >= 0) cut = Math.max(cut, i + sep.length);
      }
      if (cut > 0) end = start + Math.floor(size * 0.6) + cut;
    }
    const part = s.slice(start, end).trim();
    if (part) out.push(part);
    if (end >= s.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return out;
}

export function indexFile(fileId: string, units: Unit[]): void {
  ensureRagSchema();
  tx(() => {
    const f = get("SELECT id,course_id FROM files WHERE id=?", [fileId]);
    run("DELETE FROM chunks WHERE file_id=?", [fileId]);
    if (!f) return;
    const stmt = getDb().prepare("INSERT INTO chunks(id,file_id,course_id,seq,loc,page,text) VALUES (?,?,?,?,?,?,?)");
    let seq = 0;
    (units || []).forEach((u, i) => {
      const loc = String(u?.loc || `第${i + 1}页`);
      const page = pageOf(loc, i + 1);
      for (const part of splitText(String(u?.text || ""))) {
        stmt.run(`${fileId}_${seq}`, fileId, f.course_id ?? null, seq, loc, page, part);
        seq++;
      }
    });
  });
  scheduleEmbedding();
}

function normalizeVector(v: ArrayLike<number>): Float32Array {
  const out = new Float32Array(v.length);
  let sum = 0;
  for (let i = 0; i < v.length; i++) {
    out[i] = Number(v[i]) || 0;
    sum += out[i] * out[i];
  }
  const norm = Math.sqrt(sum) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}
function encodeVector(v: number[]): Uint8Array {
  const f = normalizeVector(v);
  return new Uint8Array(f.buffer, f.byteOffset, f.byteLength);
}
function decodeVector(v: any): Float32Array | undefined {
  if (!v) return undefined;
  const b: Uint8Array = v instanceof Uint8Array ? v : new Uint8Array(v);
  if (!b.byteLength || b.byteLength % 4) return undefined;
  const copy = new Uint8Array(b.byteLength);
  copy.set(b);
  return new Float32Array(copy.buffer);
}
function dot(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return -1;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

let schemaReady = false;
function loadIndex(): Index {
  if (!schemaReady) {
    ensureRagSchema();
    schemaReady = true;
  }
  const version = get("SELECT value FROM platform_meta WHERE key='rag_version'")?.value || "0";
  if (state.index && state.index.version === version) return state.index;

  const old = state.index;
  const index: Index = { version, chunks: [], byId: new Map(), byFile: new Map(), postings: new Map() };
  const rows = all("SELECT id,file_id,seq,loc,page,text,embedding FROM chunks ORDER BY file_id,seq");
  for (const r of rows) {
    const prev = old?.byId.get(r.id);
    let tf: Map<string, number>;
    let len: number;
    if (prev && prev.text === r.text) {
      tf = prev.tf;
      len = prev.len;
    } else {
      const tokens = tokenize(r.text);
      tf = new Map();
      for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
      len = tokens.length;
    }
    const c: Chunk = {
      id: r.id,
      file_id: r.file_id,
      seq: r.seq,
      loc: r.loc,
      page: r.page,
      text: r.text,
      tf,
      len,
      vector: decodeVector(r.embedding),
    };
    const idx = index.chunks.length;
    index.chunks.push(c);
    index.byId.set(c.id, c);
    const list = index.byFile.get(c.file_id);
    if (list) list.push(c);
    else index.byFile.set(c.file_id, [c]);
    for (const t of tf.keys()) {
      const p = index.postings.get(t);
      if (p) p.push(idx);
      else index.postings.set(t, [idx]);
    }
  }
  state.index = index;
  return index;
}

export function scheduleEmbedding(): void {
  if (!embeddingsAvailable() || process.env.DISABLE_BACKGROUND_EMBEDDINGS === "1") return;
  if (state.timer || state.running) return;
  const delay = Math.max(1500, (state.retryAfter || 0) - Date.now());
  state.timer = setTimeout(() => {
    state.timer = undefined;
    void embedPending();
  }, delay);
  state.timer.unref?.();
}

async function embedPending(): Promise<void> {
  if (state.running || !embeddingsAvailable()) return;
  state.running = true;
  try {
    while (true) {
      const batch = all(
        `SELECT ch.id,ch.text,f.title FROM chunks ch JOIN files f ON f.id=ch.file_id
         WHERE ch.embedding IS NULL LIMIT 24`,
      );
      if (!batch.length) break;
      const vectors = await embed(batch.map((b) => `${b.title}\n${b.text}`.slice(0, 3000)));
      if (vectors.length !== batch.length || vectors.some((v) => !Array.isArray(v) || !v.length))
        throw new Error("向量模型返回数量不正确");
      tx(() => {
        batch.forEach((b, i) => {
          run("UPDATE chunks SET embedding=? WHERE id=? AND text=?", [encodeVector(vectors[i]), b.id, b.text]);
        });
      });
      state.retryAfter = 0;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 100);
        t.unref?.();
      });
    }
  } catch (e: any) {
    state.retryAfter = Date.now() + 60000;
    console.warn("[rag] 向量索引暂时不可用：", e?.message || "未知错误");
  } finally {
    state.running = false;
  }
  if (state.retryAfter && state.retryAfter > Date.now()) scheduleEmbedding();
}

async function queryVector(query: string, signal?: AbortSignal): Promise<Float32Array> {
  const key = hash(`${process.env.EMBEDDING_MODEL || ""}:${query}`);
  const cached = state.queries.get(key);
  if (cached) return cached;
  const timeout = AbortSignal.timeout(8000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const [v] = await embed([query], combined);
  if (!v?.length) throw new Error("向量模型返回空结果");
  const out = normalizeVector(v);
  if (state.queries.size > 200) {
    const first = state.queries.keys().next().value;
    if (first) state.queries.delete(first);
  }
  state.queries.set(key, out);
  return out;
}

export async function searchKnowledge(
  user: User,
  opts: { query: string; courseId?: string | null; fileIds?: string[]; limit?: number; signal?: AbortSignal },
): Promise<{ hits: SearchHit[]; mode: string; warnings: string[] }> {
  const query = String(opts?.query || "").trim().slice(0, 2000);
  if (!query) return fail("请输入检索内容");
  if (opts.courseId) courseAccess(user, opts.courseId);
  const limit = Math.max(1, Math.min(30, Math.floor(Number(opts.limit) || 8)));
  let files = searchableFiles(user, opts.courseId || null);
  if (opts.fileIds?.length) {
    const wanted = new Set(opts.fileIds);
    for (const id of wanted) fileAccess(user, id);
    files = files.filter((f) => wanted.has(f.id));
  }
  const warnings: string[] = [];
  if (!files.length) return { hits: [], mode: "bm25", warnings };
  const fileMap = new Map(files.map((f) => [f.id, f]));
  const index = loadIndex();
  const allowed = new Set<number>();
  const allowedChunks: Chunk[] = [];
  index.chunks.forEach((c, i) => {
    if (fileMap.has(c.file_id)) {
      allowed.add(i);
      allowedChunks.push(c);
    }
  });
  if (!allowedChunks.length) return { hits: [], mode: "bm25", warnings };

  const terms = [...new Set(tokenize(query))];
  const N = allowedChunks.length;
  const avgLen = allowedChunks.reduce((n, c) => n + c.len, 0) / N || 1;
  const lexical = new Map<number, number>();
  for (const term of terms) {
    const posting = index.postings.get(term);
    if (!posting) continue;
    const docs = posting.filter((i) => allowed.has(i));
    if (!docs.length) continue;
    const idf = Math.log(1 + (N - docs.length + 0.5) / (docs.length + 0.5));
    for (const i of docs) {
      const c = index.chunks[i];
      const tf = c.tf.get(term) || 0;
      const score = idf * ((tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * c.len) / avgLen)));
      lexical.set(i, (lexical.get(i) || 0) + score);
    }
  }
  // A small title boost helps when the user names a lecture or document.
  for (const [i, score] of lexical) {
    const f = fileMap.get(index.chunks[i].file_id)!;
    const title = String(f.title).toLowerCase();
    const matches = terms.reduce((n, t) => n + (title.includes(t) ? 1 : 0), 0);
    if (matches) lexical.set(i, score * (1 + Math.min(0.35, (matches / Math.max(1, terms.length)) * 0.35)));
  }
  const bm25 = [...lexical.entries()].sort((a, b) => b[1] - a[1]).slice(0, 100);

  let vector: [number, number][] = [];
  let mode = "bm25";
  if (embeddingsAvailable()) {
    const embedded = allowedChunks.reduce((n, c) => n + (c.vector ? 1 : 0), 0);
    if (embedded < N) scheduleEmbedding();
    if (embedded > 0) {
      try {
        const q = await queryVector(query, opts.signal);
        const scored: [number, number][] = [];
        for (const i of allowed) {
          const v = index.chunks[i].vector;
          if (!v) continue;
          const s = dot(q, v);
          if (s > 0.15) scored.push([i, s]);
        }
        vector = scored.sort((a, b) => b[1] - a[1]).slice(0, 100);
        mode = "hybrid";
        if (embedded < N) warnings.push("部分资料仍在建立语义索引，当前检索同时使用关键词匹配。");
      } catch (e) {
        if (opts.signal?.aborted) throw e;
        warnings.push("语义检索暂时不可用，已使用关键词检索。");
      }
    } else {
      warnings.push("语义索引正在后台建立，当前使用关键词检索。");
    }
  }

  const fused = new Map<number, { score: number; methods: string[] }>();
  const add = (list: [number, number][], method: string) => {
    list.forEach(([i], rank) => {
      const cur = fused.get(i) || { score: 0, methods: [] };
      cur.score += 1 / (60 + rank + 1);
      cur.methods.push(method);
      fused.set(i, cur);
    });
  };
  add(bm25, "bm25");
  add(vector, "vector");
  // Downrank indexes and glossaries unless the user is explicitly looking for them.
  const wantsIndex = /索引|术语|目录|对照表/.test(query);
  if (!wantsIndex) {
    for (const [i, info] of fused) {
      const text = index.chunks[i].text;
      const latin = (text.match(/[A-Za-z]{4,}/g) || []).length;
      if (/中英文对照|重要术语|名词索引|主题索引/.test(text) || (latin > 25 && /[\u4e00-\u9fff]/.test(text) && latin > text.length / 30)) {
        info.score *= 0.65;
      }
    }
  }
  const ranked = [...fused.entries()].sort((a, b) => b[1].score - a[1].score);

  const selected: [number, { score: number; methods: string[] }][] = [];
  const perFile = new Map<string, number>();
  const seenText = new Set<string>();
  const cap = limit <= 3 ? 2 : Math.max(2, Math.ceil(limit / 3));
  const take = (entry: (typeof ranked)[number], enforce: boolean) => {
    const c = index.chunks[entry[0]];
    if (selected.some((s) => s[0] === entry[0])) return;
    const fingerprint = c.text.replace(/\s+/g, "");
    if (seenText.has(fingerprint)) return;
    if (enforce && (perFile.get(c.file_id) || 0) >= cap) return;
    // Avoid returning immediate neighbors as separate primary hits during the first pass.
    if (enforce && selected.some(([j]) => {
      const o = index.chunks[j];
      return o.file_id === c.file_id && Math.abs(o.seq - c.seq) <= 1;
    })) return;
    selected.push(entry);
    seenText.add(fingerprint);
    perFile.set(c.file_id, (perFile.get(c.file_id) || 0) + 1);
  };
  const best = ranked[0]?.[1].score || 0;
  // Prefer relevant passages over forcing diversity with weakly related documents.
  for (const e of ranked) {
    if (selected.length >= limit) break;
    if (e[1].score < best * 0.72) break;
    take(e, true);
  }
  for (const e of ranked) {
    if (selected.length >= limit) break;
    if (selected.length >= Math.min(3, limit) && e[1].score < best * 0.68) break;
    take(e, false);
  }

  const courseNames = new Map<string, string>(all("SELECT id,name FROM courses").map((c: Row) => [c.id, c.name]));
  const hits = selected.map(([i, info]) => {
    const c = index.chunks[i];
    const f = fileMap.get(c.file_id)!;
    const siblings = index.byFile.get(c.file_id) || [];
    const pos = siblings.findIndex((x) => x.id === c.id);
    const prev = pos > 0 ? siblings[pos - 1] : undefined;
    const next = pos >= 0 ? siblings[pos + 1] : undefined;
    const parts: string[] = [];
    if (prev) parts.push(`【${prev.loc}】${prev.text.length > 350 ? prev.text.slice(-350) : prev.text}`);
    parts.push(c.text);
    if (next) parts.push(`【${next.loc}】${next.text.length > 350 ? next.text.slice(0, 350) : next.text}`);
    return {
      chunk_id: c.id,
      file_id: c.file_id,
      course_id: f.course_id || null,
      course_name: f.course_id ? courseNames.get(f.course_id) || "" : "",
      title: f.title,
      loc: c.loc,
      page: c.page,
      text: parts.join("\n"),
      score: Number(info.score.toFixed(6)),
      methods: info.methods,
    };
  });
  return { hits, mode, warnings };
}
