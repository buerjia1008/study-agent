import { DatabaseSync, type StatementSync } from "node:sqlite";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { migrateBusiness } from "./migrations";

export type Row = Record<string, any>;

export function dataDir(): string {
  const dir = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), "data"));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function storageDir(...parts: string[]): string {
  const dir = path.join(dataDir(), "private", ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const schema = `
CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
 real_name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('student','teacher','admin')),
 student_no TEXT DEFAULT '', department TEXT DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS classes (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, grade TEXT DEFAULT '', major TEXT DEFAULT '',
 term TEXT DEFAULT '', invite_code TEXT UNIQUE NOT NULL, owner_id TEXT NOT NULL,
 description TEXT DEFAULT '', require_approval INTEGER DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS class_members (
 class_id TEXT NOT NULL, user_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
 joined_at TEXT NOT NULL, PRIMARY KEY(class_id,user_id)
);
CREATE TABLE IF NOT EXISTS courses (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT DEFAULT '', description TEXT DEFAULT '',
 color TEXT DEFAULT '#2563eb', owner_id TEXT NOT NULL, textbook TEXT DEFAULT '',
 credits REAL DEFAULT 2, department TEXT DEFAULT '', archived INTEGER DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS class_courses (
 class_id TEXT NOT NULL, course_id TEXT NOT NULL, teacher_id TEXT NOT NULL,
 PRIMARY KEY(class_id,course_id)
);
CREATE TABLE IF NOT EXISTS chapters (
 id TEXT PRIMARY KEY, course_id TEXT NOT NULL, title TEXT NOT NULL, sort_order INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS knowledge_points (
 id TEXT PRIMARY KEY, course_id TEXT NOT NULL, chapter_id TEXT, title TEXT NOT NULL,
 description TEXT DEFAULT '', sort_order INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS files (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, course_id TEXT, title TEXT NOT NULL,
 file_name TEXT NOT NULL, ext TEXT NOT NULL, size INTEGER DEFAULT 0, path TEXT NOT NULL,
 folder TEXT DEFAULT '课程资料', chapter TEXT DEFAULT '', kind TEXT NOT NULL DEFAULT 'course',
 visibility TEXT NOT NULL DEFAULT 'course', ref_id TEXT, units_json TEXT DEFAULT '[]',
 created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chunks (
 id TEXT PRIMARY KEY, file_id TEXT NOT NULL, course_id TEXT, seq INTEGER NOT NULL,
 loc TEXT DEFAULT '', page INTEGER DEFAULT 1, text TEXT NOT NULL, embedding BLOB
);
CREATE INDEX IF NOT EXISTS idx_chunks_course ON chunks(course_id);
CREATE INDEX IF NOT EXISTS idx_chunks_file ON chunks(file_id);
CREATE INDEX IF NOT EXISTS idx_files_course ON files(course_id);
CREATE TABLE IF NOT EXISTS questions (
 id TEXT PRIMARY KEY, course_id TEXT NOT NULL, chapter TEXT DEFAULT '', kp TEXT DEFAULT '',
 type TEXT NOT NULL, difficulty INTEGER DEFAULT 2, stem TEXT NOT NULL,
 options_json TEXT DEFAULT '{}', answer TEXT DEFAULT '', explanation TEXT DEFAULT '',
 status TEXT NOT NULL DEFAULT 'public', created_by TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_questions_course ON questions(course_id);
CREATE TABLE IF NOT EXISTS homework (
 id TEXT PRIMARY KEY, course_id TEXT NOT NULL, teacher_id TEXT NOT NULL, title TEXT NOT NULL,
 description TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'draft', due_at TEXT,
 max_score REAL DEFAULT 100, allow_late INTEGER DEFAULT 1, attachments_json TEXT DEFAULT '[]',
 questions_json TEXT DEFAULT '[]', rubric TEXT DEFAULT '', created_at TEXT NOT NULL, published_at TEXT
);
CREATE TABLE IF NOT EXISTS homework_classes (
 homework_id TEXT NOT NULL, class_id TEXT NOT NULL, PRIMARY KEY(homework_id,class_id)
);
CREATE TABLE IF NOT EXISTS submissions (
 id TEXT PRIMARY KEY, homework_id TEXT NOT NULL, user_id TEXT NOT NULL,
 content TEXT DEFAULT '', answers_json TEXT DEFAULT '{}', attachments_json TEXT DEFAULT '[]',
 status TEXT NOT NULL DEFAULT 'draft', score REAL, feedback TEXT DEFAULT '', late INTEGER DEFAULT 0,
 submitted_at TEXT, graded_at TEXT, graded_by TEXT, updated_at TEXT NOT NULL,
 UNIQUE(homework_id,user_id)
);
CREATE TABLE IF NOT EXISTS assessments (
 id TEXT PRIMARY KEY, course_id TEXT NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'draft', created_by TEXT NOT NULL, questions_json TEXT NOT NULL,
 config_json TEXT DEFAULT '{}', due_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assessment_classes (
 assessment_id TEXT NOT NULL, class_id TEXT NOT NULL, PRIMARY KEY(assessment_id,class_id)
);
CREATE TABLE IF NOT EXISTS attempts (
 id TEXT PRIMARY KEY, assessment_id TEXT NOT NULL, user_id TEXT NOT NULL,
 answers_json TEXT DEFAULT '{}', results_json TEXT DEFAULT '[]', score REAL,
 status TEXT NOT NULL DEFAULT 'in_progress', started_at TEXT NOT NULL, submitted_at TEXT
);
CREATE TABLE IF NOT EXISTS wrong_questions (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, course_id TEXT NOT NULL, question_key TEXT NOT NULL,
 question_json TEXT NOT NULL, user_answer TEXT DEFAULT '', wrong_count INTEGER DEFAULT 1,
 mastered INTEGER DEFAULT 0, updated_at TEXT NOT NULL, UNIQUE(user_id,question_key)
);
CREATE TABLE IF NOT EXISTS notes (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, course_id TEXT, file_id TEXT,
 title TEXT NOT NULL, content TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reading (
 user_id TEXT NOT NULL, file_id TEXT NOT NULL, page INTEGER DEFAULT 1,
 favorite INTEGER DEFAULT 0, completed INTEGER DEFAULT 0, updated_at TEXT NOT NULL,
 PRIMARY KEY(user_id,file_id)
);
CREATE TABLE IF NOT EXISTS announcements (
 id TEXT PRIMARY KEY, course_id TEXT, class_id TEXT, author_id TEXT NOT NULL,
 title TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL, content TEXT DEFAULT '',
 link TEXT DEFAULT '', is_read INTEGER DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS discussions (
 id TEXT PRIMARY KEY, course_id TEXT NOT NULL, user_id TEXT NOT NULL, parent_id TEXT,
 title TEXT DEFAULT '', content TEXT NOT NULL, resolved INTEGER DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, course_id TEXT, title TEXT NOT NULL,
 description TEXT DEFAULT '', start_at TEXT NOT NULL, done INTEGER DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, course_id TEXT, title TEXT NOT NULL,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT DEFAULT '',
 events_json TEXT DEFAULT '[]', attachments_json TEXT DEFAULT '[]', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id);
CREATE TABLE IF NOT EXISTS memories (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS flashcards (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, course_id TEXT, deck TEXT DEFAULT '默认卡片',
 front TEXT NOT NULL, back TEXT NOT NULL, level INTEGER DEFAULT 0, due_at TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS activity (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, course_id TEXT, type TEXT NOT NULL,
 detail TEXT DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS web_pages (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, url TEXT NOT NULL, title TEXT DEFAULT '',
 content TEXT DEFAULT '', links_json TEXT DEFAULT '[]', created_at TEXT NOT NULL
);
`;

const g = globalThis as unknown as { __studyDb?: DatabaseSync; __businessMigration?: number };

export function getDb(): DatabaseSync {
  if (g.__studyDb) {
    if (g.__businessMigration !== 1) {
      migrateBusiness(g.__studyDb);
      g.__businessMigration = 1;
    }
    return g.__studyDb;
  }
  const configured = process.env.PLATFORM_DB_PATH;
  const file = configured ? path.resolve(configured) : path.join(dataDir(), "platform.db");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  // WAL + NORMAL keeps commits durable across application crashes without an fsync per commit.
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16000; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
  db.exec(schema);
  migrateBusiness(db);
  g.__businessMigration = 1;
  g.__studyDb = db;
  return db;
}

function clean(params: unknown[]): any[] {
  return params.map((p) => (p === undefined ? null : typeof p === "boolean" ? Number(p) : p));
}

// Reuse compiled statements; business code repeats a small set of SQL shapes.
const statements = new Map<string, StatementSync>();
function stmt(sql: string): StatementSync {
  let s = statements.get(sql);
  if (s) return s;
  s = getDb().prepare(sql);
  if (statements.size >= 1000) statements.delete(statements.keys().next().value!);
  statements.set(sql, s);
  return s;
}

// Read memoization lives for one request, including across await. AsyncLocalStorage
// keeps concurrent requests from sharing or clearing each other's cache. Any write
// on this connection (detected through total_changes) or rollback discards it.
type ReadScope = { cache: Map<string, any>; memo: Map<string, any>; changes: number };
const scopes = new AsyncLocalStorage<ReadScope>();
let changeStmt: StatementSync | undefined;
function totalChanges(): number {
  changeStmt ||= getDb().prepare("SELECT total_changes() AS n");
  return Number((changeStmt.get() as Row).n);
}
function currentScope(): ReadScope | undefined {
  return process.env.DB_READ_CACHE === "0" ? undefined : scopes.getStore();
}
function clearScope(scope: ReadScope | undefined) {
  scope?.cache.clear();
  scope?.memo.clear();
}
export function readScope<T>(fn: () => T): T {
  if (currentScope() || process.env.DB_READ_CACHE === "0") return fn();
  return scopes.run({ cache: new Map(), memo: new Map(), changes: -1 }, fn);
}
/** Reuse a computed value for the rest of this request. Writes discard it with the read cache. */
export function requestMemo<T>(key: string, fn: () => T): T {
  const scope = currentScope();
  if (!scope) return fn();
  const n = totalChanges();
  if (n !== scope.changes) {
    clearScope(scope);
    scope.changes = n;
  }
  if (scope.memo.has(key)) return scope.memo.get(key) as T;
  const value = fn();
  scope.memo.set(key, value);
  return value;
}
function cacheKey(kind: string, sql: string, params: any[]): string | null {
  const scope = currentScope();
  if (!scope || params.length > 40 || !/^\s*SELECT/i.test(sql)) return null;
  for (const p of params) if (p !== null && typeof p === "object") return null;
  const n = totalChanges();
  if (n !== scope.changes) {
    clearScope(scope);
    scope.changes = n;
  }
  return kind + sql + "\0" + JSON.stringify(params);
}

export function all<T = Row>(sql: string, params: unknown[] = []): T[] {
  const args = clean(params);
  const key = cacheKey("a", sql, args);
  const scope = currentScope();
  if (key && scope) {
    let rows = scope.cache.get(key) as Row[] | undefined;
    if (!rows) {
      rows = stmt(sql).all(...args) as Row[];
      if (rows.length <= 2000) scope.cache.set(key, rows);
    }
    return rows.map((r) => ({ ...r })) as T[];
  }
  return stmt(sql).all(...args).map((r) => ({ ...r })) as T[];
}
export function get<T = Row>(sql: string, params: unknown[] = []): T | undefined {
  const args = clean(params);
  const key = cacheKey("g", sql, args);
  const scope = currentScope();
  let r: Row | undefined;
  if (key && scope?.cache.has(key)) r = scope.cache.get(key);
  else {
    r = stmt(sql).get(...args) as Row | undefined;
    if (key && scope) scope.cache.set(key, r);
  }
  return r ? ({ ...r } as T) : undefined;
}
export function run(sql: string, params: unknown[] = []) {
  clearScope(currentScope());
  return stmt(sql).run(...clean(params));
}
export function insert(table: string, values: Row): Row {
  const keys = Object.keys(values);
  run(
    `INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`,
    keys.map((k) => values[k]),
  );
  return values;
}
export function update(table: string, id: string, values: Row): void {
  const keys = Object.keys(values);
  if (!keys.length) return;
  run(`UPDATE ${table} SET ${keys.map((k) => `${k}=?`).join(",")} WHERE id=?`, [
    ...keys.map((k) => values[k]),
    id,
  ]);
}
let depth = 0;
export function tx<T>(fn: () => T): T {
  const db = getDb();
  const outer = depth === 0;
  const sp = `sp_${depth}`;
  db.exec(outer ? "BEGIN IMMEDIATE" : `SAVEPOINT ${sp}`);
  depth++;
  try {
    const result = fn();
    db.exec(outer ? "COMMIT" : `RELEASE ${sp}`);
    depth--;
    return result;
  } catch (e) {
    db.exec(outer ? "ROLLBACK" : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    clearScope(currentScope());
    depth--;
    throw e;
  }
}
export const uid = (prefix = "id") => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
export const now = () => new Date().toISOString();
export function parse<T = any>(value: unknown, fallback: T): T {
  if (value == null || value === "") return fallback;
  if (typeof value !== "string") return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export class AppError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}
export function fail(message: string, status = 400): never {
  throw new AppError(message, status);
}
export function required(value: unknown, label = "内容"): string {
  const s = typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
  if (!s) fail(`请填写${label}`);
  return s;
}
