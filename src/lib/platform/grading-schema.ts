import { getDb } from "../core/db";

const initialized = new WeakSet<object>();

export function ensureGradingSchema() {
  const db = getDb();
  if (initialized.has(db)) return;
  const existing = new Set((db.prepare('PRAGMA table_info("questions")').all() as { name: string }[]).map((c) => c.name));
  const columns: Record<string, string> = {
    accepted_answers_json: "TEXT DEFAULT '[]'",
    source: "TEXT DEFAULT 'manual'",
    manual_only: "INTEGER NOT NULL DEFAULT 0",
  };
  for (const [name, def] of Object.entries(columns)) {
    if (!existing.has(name)) db.exec(`ALTER TABLE questions ADD COLUMN "${name}" ${def}`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS wrong_question_links (
      record_id TEXT NOT NULL,
      question_key TEXT NOT NULL,
      task_type TEXT NOT NULL,
      user_id TEXT NOT NULL,
      course_id TEXT NOT NULL,
      wrong INTEGER NOT NULL,
      question_json TEXT NOT NULL,
      user_answer TEXT DEFAULT '',
      previous_json TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY(record_id, question_key)
    );
    CREATE INDEX IF NOT EXISTS idx_wrong_links_user ON wrong_question_links(user_id, question_key);
    CREATE INDEX IF NOT EXISTS idx_grading_history_task ON grading_history(task_type, task_id, record_id);
  `);
  initialized.add(db);
}
