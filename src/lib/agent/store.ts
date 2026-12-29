import { all, fail, get, getDb, now, parse, run, tx, type Row } from "@/lib/core/db";
import type { User } from "@/lib/core/access";
import { fileAccess, fileMeta } from "@/lib/platform/files";
import type { AgentEvent } from "./types";

const g = globalThis as typeof globalThis & { __agentSchemaDb?: unknown };

export function initAgentStore() {
  const db = getDb();
  if (g.__agentSchemaDb === db) return;
  db.exec(`
CREATE TABLE IF NOT EXISTS agent_runs (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, user_id TEXT NOT NULL,
 message_id TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_conv ON agent_runs(conversation_id);
CREATE TABLE IF NOT EXISTS agent_browser_frames (
 page_id TEXT PRIMARY KEY, html TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_mcp_tokens (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL,
 name TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
`);
  g.__agentSchemaDb = db;
}

export function ownedConversation(user: User, id: string | null | undefined): Row {
  if (!id) return fail("请指定会话");
  const c = get("SELECT * FROM conversations WHERE id=? AND user_id=?", [id, user.id]);
  if (!c) return fail("会话不存在或无权访问", 404);
  if (c.course_id != null) {
    run("UPDATE conversations SET course_id=NULL WHERE id=? AND user_id=?", [id, user.id]);
    return { ...c, course_id: null };
  }
  return c;
}

export function attachmentsFor(user: User, ids: string[]): Row[] {
  const out: Row[] = [];
  for (const id of ids) {
    try {
      out.push(fileMeta(user, fileAccess(user, id)));
    } catch {
      // Deleted or no longer accessible attachments are omitted.
    }
  }
  return out;
}

export function readMessages(user: User, conversationId: string) {
  return all("SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at, rowid", [conversationId]).map((m) => ({
    id: m.id as string,
    role: m.role as string,
    content: m.content as string,
    events: parse<AgentEvent[]>(m.events_json, []),
    attachments: attachmentsFor(user, parse<string[]>(m.attachments_json, [])),
    created_at: m.created_at as string,
  }));
}

export function deleteConversation(user: User, id: string) {
  ownedConversation(user, id);
  tx(() => {
    run("DELETE FROM messages WHERE conversation_id=?", [id]);
    run("DELETE FROM agent_runs WHERE conversation_id=?", [id]);
    run("DELETE FROM conversations WHERE id=? AND user_id=?", [id, user.id]);
  });
}

export function saveMessage(id: string, conversationId: string, content: string, events: AgentEvent[]) {
  const t = now();
  run("UPDATE messages SET content=?, events_json=? WHERE id=? AND conversation_id=?", [
    content,
    JSON.stringify(events),
    id,
    conversationId,
  ]);
  run("UPDATE conversations SET updated_at=? WHERE id=?", [t, conversationId]);
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message || e.name;
  return String(e ?? "未知错误");
}

export function isAbort(e: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (e instanceof Error && e.name === "AbortError");
}

export function clip(s: unknown, n: number): string {
  const text = typeof s === "string" ? s : s == null ? "" : String(s);
  return text.length > n ? text.slice(0, n) + "…" : text;
}

const hiddenKeys = new Set([
  "password_hash", "embedding", "units_json", "questions_json", "answers_json",
  "results_json", "attachments_json", "invite_code",
]);

export function compact(value: any, opts: { maxString?: number; maxArray?: number; depth?: number; trusted?: boolean } = {}, depth = 0): any {
  const maxString = opts.maxString ?? 1800;
  const maxArray = opts.maxArray ?? 30;
  const maxDepth = opts.depth ?? 8;
  if (value == null) return value ?? null;
  if (typeof value === "string") {
    if (value.startsWith("data:image/")) return "[图片]";
    return value.length > maxString ? value.slice(0, maxString) + `…[已截断，共 ${value.length} 字符]` : value;
  }
  if (typeof value !== "object") return value;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return "[二进制数据]";
  if (depth >= maxDepth) return "[内容过深，已省略]";
  if (Array.isArray(value)) {
    const out = value.slice(0, maxArray).map((v) => compact(v, opts, depth + 1));
    if (value.length > maxArray) out.push({ omitted: value.length - maxArray, note: "其余条目已省略，请缩小范围或分页查询" });
    return out;
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    // `trusted` is set only for management tools that deliberately return a class invite code to staff.
    if (hiddenKeys.has(k) && !(opts.trusted && k === "invite_code")) continue;
    if (k === "path") continue;
    out[k] = compact(v, opts, depth + 1);
  }
  return out;
}

export function bounded(value: any, limit = 12000): any {
  let c = compact(value);
  if (JSON.stringify(c ?? null).length <= limit) return c;
  for (const [maxString, maxArray] of [[900, 20], [500, 12], [300, 8], [180, 5]]) {
    c = compact(value, { maxString, maxArray, depth: 6 });
    if (JSON.stringify(c ?? null).length <= limit) return c;
  }
  const s = JSON.stringify(c ?? null);
  return { truncated: true, content: s.slice(0, limit), note: "结果过长，请缩小查询范围" };
}
