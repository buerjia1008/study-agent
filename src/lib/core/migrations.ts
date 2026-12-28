import type { DatabaseSync } from "node:sqlite";

export function migrateBusiness(db: DatabaseSync) {
  const add = (table: string, columns: Record<string, string>) => {
    const existing = new Set(
      (db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name),
    );
    for (const [name, definition] of Object.entries(columns)) {
      if (!existing.has(name)) db.exec(`ALTER TABLE "${table}" ADD COLUMN "${name}" ${definition}`);
    }
  };

  add("users", {
    email: "TEXT DEFAULT ''",
    phone: "TEXT DEFAULT ''",
    grade: "TEXT DEFAULT ''",
    major: "TEXT DEFAULT ''",
    student_category: "TEXT DEFAULT ''",
    title: "TEXT DEFAULT ''",
    class_name: "TEXT DEFAULT ''",
    status: "TEXT NOT NULL DEFAULT 'active'",
    updated_at: "TEXT",
    last_login_at: "TEXT",
    session_version: "INTEGER NOT NULL DEFAULT 0",
  });
  add("courses", {
    term: "TEXT DEFAULT ''",
    course_type: "TEXT DEFAULT ''",
    hours: "INTEGER DEFAULT 0",
    schedule: "TEXT DEFAULT ''",
    objectives: "TEXT DEFAULT ''",
    enrollment_open: "INTEGER NOT NULL DEFAULT 1",
  });
  add("classes", {
    capacity: "INTEGER DEFAULT 0",
    archived: "INTEGER NOT NULL DEFAULT 0",
  });
  add("homework", {
    auto_grade: "INTEGER NOT NULL DEFAULT 1",
    start_at: "TEXT",
  });
  add("submissions", {
    grading_json: "TEXT DEFAULT '{}'",
    reviewed_at: "TEXT",
    reviewed_by: "TEXT",
    released_at: "TEXT",
  });
  add("attempts", {
    grading_json: "TEXT DEFAULT '{}'",
    reviewed_at: "TEXT",
    reviewed_by: "TEXT",
    released_at: "TEXT",
  });
  add("questions", {
    points: "REAL",
    tags_json: "TEXT DEFAULT '[]'",
    updated_at: "TEXT",
  });

  db.exec(`
    CREATE TABLE IF NOT EXISTS course_members (
      course_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('student','teacher')),
      status TEXT NOT NULL DEFAULT 'pending',
      class_id TEXT,
      reason TEXT DEFAULT '',
      reject_reason TEXT DEFAULT '',
      reviewed_by TEXT,
      reviewed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(course_id,user_id,role)
    );
    CREATE INDEX IF NOT EXISTS idx_course_members_user ON course_members(user_id,status);
    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT,
      action TEXT NOT NULL,
      target_type TEXT DEFAULT '',
      target_id TEXT DEFAULT '',
      detail TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS grading_history (
      id TEXT PRIMARY KEY,
      task_type TEXT NOT NULL,
      task_id TEXT NOT NULL,
      record_id TEXT,
      actor_id TEXT,
      action TEXT NOT NULL,
      detail_json TEXT DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS grade_appeals (
      id TEXT PRIMARY KEY,
      task_type TEXT NOT NULL,
      task_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      question_id TEXT DEFAULT '',
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      response TEXT DEFAULT '',
      handled_by TEXT,
      created_at TEXT NOT NULL,
      handled_at TEXT
    );
    CREATE TABLE IF NOT EXISTS platform_meta (key TEXT PRIMARY KEY, value TEXT);
  `);

  const migrated = db.prepare("SELECT value FROM platform_meta WHERE key='grading_release_v1'").get();
  if (!migrated) {
    // Previously published grades remain visible to students.
    db.exec(`
      UPDATE submissions SET reviewed_at=graded_at, reviewed_by=graded_by, released_at=graded_at
        WHERE status='graded';
      UPDATE attempts SET reviewed_at=submitted_at, released_at=submitted_at
        WHERE status='graded';
      INSERT INTO platform_meta(key,value) VALUES ('grading_release_v1','1');
    `);
  }
}
