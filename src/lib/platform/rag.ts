import { all, fail, get, getDb, run, tx, type Row } from "../core/db";
import { courseAccess, type User } from "../core/access";
import { embed, embeddingsAvailable } from "../core/llm";
import { fileAccess, searchableFiles } from "./file-access";
import { hash, tokenize } from "./util";
import {
  cleanPassage, cleanQuery, cleanTokens, crossEncode, crossEncoderAvailable, describePassage, fuseCross, listwiseRank, proximity,
  type PassageInfo, type RagConfig,
} from "./rag-rank";

/** Defaults chosen on the development split of the retrieval benchmark. */
export const RAG_DEFAULT: Required<RagConfig> = {
  legacy: false, lexical: true, dense: true, clean: true, title: 0.35, b: 0.75,
  denseWeight: 0.35, rankWeight: 0.3, rerank: "auto", margin: 0.05, rerankTop: 40,
  // Cross-encoder fusion chosen on development queries with bge-reranker-v2-m3.
  crossTop: 10, crossWeight: 0.4, crossNorm: "ratio", crossDoc: "title",
  coverage: 0.2, proximity: 0.1, neighbor: 0.1, quality: 0.05, diversify: true,
};
export const RAG_VARIANTS: Record<string, RagConfig> = {
  baseline: { legacy: true },
  bm25: { dense: false, rerank: "none" },
  bm25_rerank: { dense: false, rerank: "feature" },
  dense: { lexical: false, rerank: "none" },
  hybrid: { rerank: "none" },
  hybrid_rerank: { rerank: "feature" },
  cross_rerank: { rerank: "cross" },
  cascade_rerank: { rerank: "cascade" },
  llm_rerank: { rerank: "llm" },
};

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
  // Term statistics are computed lazily and carried over between index versions.
  tf?: Map<string, number>;
  len?: number;
  vector?: Float32Array;
  idx: number;
  pos: number;
  ctf?: Map<string, number>;
  clen?: number;
  info?: PassageInfo;
  glossary?: boolean;
};
const isGlossary = (text: string) => {
  const latin = (text.match(/[A-Za-z]{4,}/g) || []).length;
  return /中英文对照|重要术语|名词索引|主题索引/.test(text) || (latin > 25 && /[\u4e00-\u9fff]/.test(text) && latin > text.length / 30);
};
function counts(tokens: string[]) {
  const into = new Map<string, number>();
  for (const t of tokens) into.set(t, (into.get(t) || 0) + 1);
  return into;
}
type Index = {
  version: string;
  chunks: Chunk[];
  byId: Map<string, Chunk>;
  byFile: Map<string, Chunk[]>;
  postings?: Map<string, number[]>;
  cpostings?: Map<string, number[]>;
};

const g = globalThis as unknown as {
  __platformRag?: {
    index?: Index;
    timer?: NodeJS.Timeout;
    running?: boolean;
    retryAfter?: number;
    queries: Map<string, Float32Array>;
    inflight?: Map<string, Promise<Float32Array>>;
    downUntil?: number;
    stats?: { rebuilds: number; tokenized: number; patched: number };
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
const indexVersion = () => get("SELECT value FROM platform_meta WHERE key='rag_version'")?.value || "0";
export const indexStats = () => ({ ...(state.stats ||= { rebuilds: 0, tokenized: 0, patched: 0 }) });

function loadIndex(): Index {
  if (!schemaReady) {
    ensureRagSchema();
    schemaReady = true;
  }
  const version = indexVersion();
  if (state.index && state.index.version === version) return state.index;

  const old = state.index;
  (state.stats ||= { rebuilds: 0, tokenized: 0, patched: 0 }).rebuilds++;
  const index: Index = { version, chunks: [], byId: new Map(), byFile: new Map() };
  const rows = all("SELECT id,file_id,seq,loc,page,text,embedding FROM chunks ORDER BY file_id,seq");
  for (const r of rows) {
    const prev = old?.byId.get(r.id);
    const same = prev && prev.text === r.text ? prev : undefined;
    const c: Chunk = {
      id: r.id,
      file_id: r.file_id,
      seq: r.seq,
      loc: r.loc,
      page: r.page,
      text: r.text,
      // A new object per version: searches in flight keep the old positions.
      tf: same?.tf, len: same?.len, ctf: same?.ctf, clen: same?.clen, info: same?.info, glossary: same?.glossary,
      vector: decodeVector(r.embedding),
      idx: index.chunks.length,
      pos: index.byFile.get(r.file_id)?.length || 0,
    };
    index.chunks.push(c);
    index.byId.set(c.id, c);
    const list = index.byFile.get(c.file_id);
    if (list) list.push(c);
    else index.byFile.set(c.file_id, [c]);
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
      storeVectors(batch.map((b, i) => ({ id: b.id, text: b.text, vector: vectors[i] })));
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

/** Write backfilled vectors and patch the in-memory index instead of invalidating it. */
export function storeVectors(items: { id: string; text: string; vector: number[] }[]) {
  const index = state.index;
  const current = index && index.version === indexVersion();
  const written: [string, Uint8Array][] = [];
  tx(() => {
    for (const it of items) {
      const blob = encodeVector(it.vector);
      if (run("UPDATE chunks SET embedding=? WHERE id=? AND text=?", [blob, it.id, it.text]).changes) written.push([it.id, blob]);
    }
  });
  // If anything else changed since the index was built, leave it stale so the next search rebuilds.
  if (!current) return;
  for (const [id, blob] of written) {
    const c = index.byId.get(id);
    if (c) { c.vector = decodeVector(blob); state.stats!.patched++; }
  }
  index.version = indexVersion();
}

async function queryVector(query: string, signal?: AbortSignal): Promise<Float32Array> {
  signal?.throwIfAborted();
  const key = hash(`${process.env.EMBEDDING_MODEL || ""}:${query}`);
  const cached = state.queries.get(key);
  if (cached) {
    state.queries.delete(key); // refresh LRU order
    state.queries.set(key, cached);
    return cached;
  }
  // Short circuit breaker: fall back to BM25 immediately while the embedding service is down.
  if ((state.downUntil || 0) > Date.now()) throw new Error("向量服务冷却中");
  // Concurrent identical queries share one embedding request.
  const inflight = (state.inflight ||= new Map());
  let pending = inflight.get(key);
  if (!pending) {
    pending = embed([query], AbortSignal.timeout(8000)).then(([v]) => {
      if (!v?.length) throw new Error("向量模型返回空结果");
      const out = normalizeVector(v);
      if (state.queries.size >= 1000) state.queries.delete(state.queries.keys().next().value!);
      state.queries.set(key, out);
      state.downUntil = 0;
      return out;
    }, (e) => {
      state.downUntil = Date.now() + Number(process.env.EMBEDDING_COOLDOWN_MS ?? 10000);
      throw e;
    }).finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  if (!signal) return pending;
  let abort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  pending.catch(() => {});
  try {
    return await Promise.race([pending, aborted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function searchKnowledge(
  user: User,
  opts: { query: string; courseId?: string | null; fileIds?: string[]; limit?: number; signal?: AbortSignal; deep?: boolean; config?: RagConfig },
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
  let envMode = process.env.RERANK_MODE as RagConfig["rerank"] | undefined;
  // Slow LLM reranking is reserved for agent calls; interactive search stays on the fast path.
  if ((envMode === "llm" || envMode === "cascade") && !opts.deep) envMode = undefined;
  const envNum = (k: string, name: string) => (Number(process.env[name]) >= 0 && process.env[name] ? { [k]: Number(process.env[name]) } : {});
  const cfg = { ...RAG_DEFAULT, ...envNum("crossTop", "RERANK_TOP"), ...envNum("crossWeight", "RERANK_WEIGHT"), ...(envMode === "cross_cascade" ? { margin: 0.15 } : {}), ...(envMode ? { rerank: envMode } : {}), ...(process.env.RAG_PIPELINE === "legacy" ? { legacy: true } : {}), ...opts.config };
  if (!cfg.legacy) return searchModern(query, limit, fileMap, index, warnings, cfg, opts.signal);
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
  const postingsOf = ensureTerms(index, false);
  const avgLen = allowedChunks.reduce((n, c) => n + c.len!, 0) / N || 1;
  const lexical = new Map<number, number>();
  for (const term of terms) {
    const posting = postingsOf.get(term);
    if (!posting) continue;
    const docs = posting.filter((i) => allowed.has(i));
    if (!docs.length) continue;
    const idf = Math.log(1 + (N - docs.length + 0.5) / (docs.length + 0.5));
    for (const i of docs) {
      const c = index.chunks[i];
      const tf = c.tf!.get(term) || 0;
      const score = idf * ((tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * c.len!) / avgLen)));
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

  return { hits: toHits(selected, index, fileMap), mode, warnings };
}

type Ranked = [number, { score: number; methods: string[] }];

/** Build inverted lists for one index version, reusing the term counts of unchanged chunks. */
function ensureTerms(index: Index, clean: boolean): Map<string, number[]> {
  const existing = clean ? index.cpostings : index.postings;
  if (existing) return existing;
  const stats = (state.stats ||= { rebuilds: 0, tokenized: 0, patched: 0 });
  const postings = new Map<string, number[]>();
  for (const c of index.chunks) {
    if (clean ? !c.ctf : !c.tf) {
      const tokens = clean ? cleanTokens(c.text) : tokenize(c.text);
      stats.tokenized++;
      if (clean) { c.ctf = counts(tokens); c.clen = tokens.length; } else { c.tf = counts(tokens); c.len = tokens.length; }
    }
    for (const t of (clean ? c.ctf! : c.tf!).keys()) {
      const p = postings.get(t);
      if (p) p.push(c.idx);
      else postings.set(t, [c.idx]);
    }
  }
  if (clean) index.cpostings = postings;
  else index.postings = postings;
  return postings;
}

async function searchModern(
  query: string, limit: number, fileMap: Map<string, Row>, index: Index, warnings: string[],
  cfg: Required<RagConfig>, signal?: AbortSignal,
): Promise<{ hits: SearchHit[]; mode: string; warnings: string[] }> {
  const { chunks } = index;
  const total = chunks.length;
  const allowed = new Uint8Array(total);
  const postings = ensureTerms(index, cfg.clean);
  const tfOf = (c: Chunk) => (cfg.clean ? c.ctf! : c.tf!);
  const lenOf = (c: Chunk) => (cfg.clean ? c.clen! : c.len!);

  let N = 0, sumLen = 0, embedded = 0;
  const members: Chunk[] = [];
  const files: string[] = [];
  for (const id of fileMap.keys()) {
    const list = index.byFile.get(id);
    if (!list) continue;
    files.push(id);
    for (const c of list) { allowed[c.idx] = 1; members.push(c); N++; sumLen += lenOf(c); if (c.vector) embedded++; }
  }
  if (!N) return { hits: [], mode: "bm25", warnings };
  const avgLen = sumLen / N || 1;

  // Start the network-bound embedding before spending CPU on lexical scoring.
  let mode = "bm25";
  let vectorP: Promise<Float32Array | null> | null = null;
  if (cfg.dense && embeddingsAvailable()) {
    if (embedded < N) scheduleEmbedding();
    if (embedded > 0) vectorP = queryVector(query, signal).catch((e) => {
      if (signal?.aborted) throw e;
      warnings.push("语义检索暂时不可用，已使用关键词检索。");
      return null;
    });
    else warnings.push("语义索引正在后台建立，当前使用关键词检索。");
  }
  vectorP?.catch(() => {});

  const q2 = cfg.clean ? cleanQuery(query) : query;
  const terms = [...new Set(cfg.clean ? cleanTokens(q2) : tokenize(query))];
  const lex = new Float64Array(total);
  const idf = new Map<string, number>();
  let idfSum = 0;
  for (const term of terms) {
    const posting = postings.get(term);
    if (!posting) continue;
    let df = 0;
    for (const i of posting) df += allowed[i];
    if (!df) continue;
    const w = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    idf.set(term, w);
    idfSum += w;
    if (!cfg.lexical) continue;
    for (const i of posting) {
      if (!allowed[i]) continue;
      const c = chunks[i];
      const tf = tfOf(c).get(term) || 0;
      lex[i] += w * ((tf * 2.2) / (tf + 1.2 * (1 - cfg.b + (cfg.b * lenOf(c)) / avgLen)));
    }
  }
  let lexList: [number, number][] = [];
  let lexMax = 0;
  if (cfg.lexical) {
    for (const id of files) {
      const title = String(fileMap.get(id)!.title).toLowerCase();
      const matches = terms.reduce((n, t) => n + (title.includes(t) ? 1 : 0), 0);
      const boost = 1 + (cfg.title * matches) / Math.max(1, terms.length);
      for (const c of index.byFile.get(id)!) if (lex[c.idx] > 0) {
        lex[c.idx] *= boost;
        lexList.push([c.idx, lex[c.idx]]);
        if (lex[c.idx] > lexMax) lexMax = lex[c.idx];
      }
    }
    lexList = lexList.sort((a, b) => b[1] - a[1]).slice(0, 100);
  }

  let denList: [number, number][] = [];
  const den = new Float64Array(total);
  let dMax = 0, dFloor = 0;
  const qv = vectorP ? await vectorP : null;
  if (qv) {
    for (const c of members) if (c.vector) {
      const s = (den[c.idx] = dot(qv, c.vector));
      if (s > 0.15) denList.push([c.idx, s]);
    }
    denList = denList.sort((a, b) => b[1] - a[1]).slice(0, 100);
    dMax = denList[0]?.[1] || 0;
    // Anchor on the tail so that absolute cosine offsets of the embedding model cancel out.
    dFloor = Math.min(dMax - 0.05, (denList[denList.length - 1]?.[1] || 0) - (denList.length < 100 ? 0.1 : 0));
    mode = "hybrid";
    if (embedded < N) warnings.push("部分资料仍在建立语义索引，当前检索同时使用关键词匹配。");
  }

  // Score-aware fusion: every candidate gets both normalised scores, even if only one retriever found it.
  const rankL = new Map(lexList.map(([i], r) => [i, r]));
  const rankD = new Map(denList.map(([i], r) => [i, r]));
  const cand = new Set([...rankL.keys(), ...rankD.keys()]);
  const dw = !denList.length ? 0 : !cfg.lexical ? 1 : cfg.denseWeight;
  const nl = (i: number) => (lexMax ? lex[i] / lexMax : 0);
  const nd = (i: number) => (denList.length && chunks[i].vector ? Math.max(0, (den[i] - dFloor) / (dMax - dFloor)) : 0);
  const rr = (m: Map<number, number>, i: number) => (m.has(i) ? 61 / (61 + m.get(i)!) : 0);
  const fused = new Map<number, number>();
  for (const i of cand) {
    if (denList.length && !chunks[i].vector) den[i] = dFloor + (dMax - dFloor) * nl(i) * 0.8;
    const score = (1 - dw) * nl(i) + dw * nd(i);
    const rank = (1 - dw) * rr(rankL, i) + dw * rr(rankD, i);
    fused.set(i, (1 - cfg.rankWeight) * score + cfg.rankWeight * rank);
  }
  let order = [...fused.entries()].sort((a, b) => b[1] - a[1]);
  const methods = new Map<number, string[]>();
  for (const [i] of order) methods.set(i, [...(rankL.has(i) ? ["bm25"] : []), ...(rankD.has(i) ? ["vector"] : [])]);

  const stage = cfg.rerank === "auto" ? (crossEncoderAvailable() ? "cross" : "feature") : cfg.rerank;
  if (stage === "none" && !/索引|术语|目录|对照表/.test(query)) {
    for (const o of order) if ((chunks[o[0]].glossary ??= isGlossary(chunks[o[0]].text))) o[1] *= 0.65;
    order.sort((a, b) => b[1] - a[1]);
  }
  if (stage !== "none" && order.length) {
    const top = order.slice(0, cfg.rerankTop);
    const wantsIndex = /索引|术语|目录|对照|第几章|章节/.test(query);
    const reranked = top.map(([i, base]) => {
      const c = chunks[i];
      const info = (c.info ||= describePassage(c.text, (c.glossary ??= isGlossary(c.text))));
      const tf = tfOf(c);
      let cov = 0;
      for (const [t, w] of idf) if (tf.has(t)) cov += w;
      cov = idfSum ? cov / idfSum : 0;
      const sib = index.byFile.get(c.file_id)!;
      const nb = [sib[c.pos - 1], sib[c.pos + 1]].filter(Boolean).map((x) => fused.get(x.idx) || 0);
      // Short slides carry little context of their own, so neighbouring support counts for more.
      const support = nb.length ? Math.max(...nb) * (info.info < 200 ? 1 : 0.5) : 0;
      let quality = 0;
      if (!wantsIndex) {
        if (info.glossary) quality -= 1;
        if (info.toc) quality -= 1;
      }
      const s = base + cfg.coverage * cov + cfg.proximity * proximity(q2, info.compact) +
        cfg.neighbor * support + cfg.quality * quality;
      methods.get(i)!.push("rerank");
      return [i, s] as [number, number];
    }).sort((a, b) => b[1] - a[1]);
    const rest = order.slice(cfg.rerankTop);
    const low = reranked[reranked.length - 1][1];
    if (rest.length && rest[0][1] > low) { const shift = rest[0][1] - low + 0.001; for (const r of rest) r[1] -= shift; }
    order = [...reranked, ...rest];

    // Cascade: spend an LLM call only on ambiguous queries.
    const cross = stage === "cross" || stage === "cross_cascade";
    const ambiguous = (stage === "cascade" || stage === "cross_cascade") && order.length > 1 && order[0][1] - order[1][1] < cfg.margin;
    if (stage === "cross" || stage === "llm" || ambiguous) {
      const k = Math.min(order.length, cross ? Math.max(2, Math.min(50, Math.floor(cfg.crossTop))) : 10);
      const head = order.slice(0, k);
      const docs = head.map(([i]) => {
        const c = chunks[i], title = fileMap.get(c.file_id)!.title;
        if (!cross || cfg.crossDoc === "title") return `${title}：${c.text}`;
        if (cfg.crossDoc === "text") return c.text;
        const body = cleanPassage(c.text);
        if (cfg.crossDoc === "clean") return `${title}\n${body}`;
        // Short slides get a little of their neighbours.
        const sib = index.byFile.get(c.file_id)!, room = Math.max(0, Math.floor((360 - body.length) / 2));
        const before = room && sib[c.pos - 1] ? cleanPassage(sib[c.pos - 1].text.slice(-room)) + "\n" : "";
        const after = room && sib[c.pos + 1] ? "\n" + cleanPassage(sib[c.pos + 1].text.slice(0, room)) : "";
        return `${title}\n${before}${body}${after}`;
      });
      try {
        let idx: number[];
        if (cross) {
          if (!crossEncoderAvailable()) throw new Error("尚未配置重排模型");
          const sc = fuseCross(await crossEncode(query, docs, signal), head.map((h) => h[1]), cfg.crossWeight, cfg.crossNorm);
          idx = head.map((_, j) => j).sort((a, b) => sc[b] - sc[a]);
        } else {
          const r = await listwiseRank(query, docs, signal);
          const mix = (j: number) => { const p = r.indexOf(j); return 0.7 * (p < 0 ? k + j / k : p) + 0.3 * j; };
          idx = head.map((_, j) => j).sort((a, b) => mix(a) - mix(b));
        }
        // Keep the score profile so that the diversity thresholds stay calibrated.
        order = [...idx.map((j, p) => [head[j][0], head[p][1]] as [number, number]), ...order.slice(k)];
        mode += "+rerank";
      } catch (e) {
        if (signal?.aborted) throw e;
        warnings.push("重排模型暂时不可用，已使用本地特征重排。");
      }
    }
  }

  const minS = Math.min(0, ...order.map((o) => o[1]));
  const ranked: Ranked[] = order.map(([i, s]) => [i, { score: s - minS, methods: methods.get(i)! }]);
  const selected: Ranked[] = [];
  const perFile = new Map<string, number>();
  const seen = new Set<string>();
  const chosen = new Set<Ranked>();
  const cap = limit <= 3 ? 2 : Math.max(3, Math.ceil(limit / 2));
  const best = ranked[0]?.[1].score || 0;
  const take = (e: Ranked) => {
    const c = chunks[e[0]];
    const fp = c.text.replace(/\s+/g, "");
    if (seen.has(fp)) return;
    selected.push(e);
    seen.add(fp);
    perFile.set(c.file_id, (perFile.get(c.file_id) || 0) + 1);
  };
  // MMR-style reranking of the head: mild redundancy penalties keep the top results precise
  // while letting other documents in when scores are close.
  const pool = ranked.slice(0, Math.max(limit * 3, 30));
  while (selected.length < limit) {
    let pick: Ranked | undefined, top = -Infinity;
    for (const e of pool) {
      if (chosen.has(e)) continue;
      let v = e[1].score;
      if (v <= top) break;
      if (cfg.diversify && selected.length >= 2) {
        const c = chunks[e[0]];
        if ((perFile.get(c.file_id) || 0) >= cap) v -= best * 0.12;
        if (selected.some(([j]) => chunks[j].file_id === c.file_id && Math.abs(chunks[j].seq - c.seq) <= 1)) v -= best * 0.06;
      }
      if (v > top) { top = v; pick = e; }
    }
    if (!pick) break;
    if (cfg.diversify && selected.length >= 5 && pick[1].score < best * 0.3) break;
    chosen.add(pick);
    take(pick);
  }
  return { hits: toHits(selected, index, fileMap), mode, warnings };
}

function toHits(selected: Ranked[], index: Index, fileMap: Map<string, Row>): SearchHit[] {
  const courseNames = new Map<string, string>(all("SELECT id,name FROM courses").map((c: Row) => [c.id, c.name]));
  return selected.map(([i, info]) => {
    const c = index.chunks[i];
    const f = fileMap.get(c.file_id)!;
    const siblings = index.byFile.get(c.file_id) || [];
    const pos = c.pos;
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
}
