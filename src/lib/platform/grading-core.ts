import { AsyncLocalStorage } from "node:async_hooks";
import { all, fail, get, insert, now, parse, run, tx, uid, update, type Row } from "../core/db";
import { marks } from "./util";
import { courseManage, notify, type User } from "../core/access";
import { ensureGradingSchema } from "./grading-schema";
import {
  defaultPoints, gradeQuestion, isObjective, isSelfAssessment, questionKey, resultVisible,
  type Question, type Result,
} from "./questions";
import { bool, J, must, round, taskStudents, type TaskKind } from "./util";

export type GradeItem = {
  question_id: string;
  user_answer: string;
  score: number | null;
  max_score: number;
  correct: boolean | null;
  feedback: string;
  source: "auto" | "manual" | "ai" | "pending" | "legacy";
  ai?: { score: number; analysis: string; created_at: string } | null;
};

export type Grading = {
  version: 1;
  items: GradeItem[];
  feedback: string;
  total_override: number | null;
  return_reason?: string;
  revision: number;
  wrong_tracked?: boolean;
  auto_graded?: boolean;
};

export const CONTENT_ID = "__content__";

export function kindOf(v: unknown): TaskKind {
  if (v === "homework" || v === "assessment") return v;
  return fail("任务类型应为 homework 或 assessment");
}
export const recordTable = (kind: TaskKind) => kind === "homework" ? "submissions" : "attempts";
export const taskTable = (kind: TaskKind) => kind === "homework" ? "homework" : "assessments";
export const taskColumn = (kind: TaskKind) => kind === "homework" ? "homework_id" : "assessment_id";
export const taskMax = (kind: TaskKind, task: Row) => kind === "homework" ? Number(task.max_score || 100) : 100;

export function autoEnabled(kind: TaskKind, task: Row): boolean {
  if (kind === "homework") return task.auto_grade == null ? true : bool(task.auto_grade);
  const c = parse<Row>(task.config_json, {});
  return c.auto_grade == null ? true : bool(c.auto_grade);
}
export function startTime(kind: TaskKind, task: Row): string | null {
  return kind === "homework" ? task.start_at || null : parse<Row>(task.config_json, {}).start_at || null;
}
export function notStarted(kind: TaskKind, task: Row): boolean {
  const s = startTime(kind, task);
  return Boolean(s && Date.now() < Date.parse(s));
}
export function taskLink(kind: TaskKind, task: Row): string {
  return kind === "homework"
    ? `/?view=homework&id=${task.id}`
    : `/?view=assessment&kind=${task.kind}&id=${task.id}`;
}

export function gradingQuestions(kind: TaskKind, task: Row): Question[] {
  const qs = parse<Question[]>(task.questions_json, []);
  if (qs.length || kind === "assessment") return qs;
  return [{
    id: CONTENT_ID, type: "essay", stem: task.description || task.title, options: {},
    answer: "", explanation: "", chapter: "", kp: "", difficulty: 2,
    points: taskMax(kind, task),
  }];
}

export function answerFor(q: Question, record: Row): string {
  if (q.id === CONTENT_ID) return String(record.content || "");
  const answers = parse<Record<string, string>>(record.answers_json, {});
  return answers[q.id] == null ? "" : String(answers[q.id]);
}

export function automaticItem(q: Question, record: Row, enabled = true): GradeItem {
  const user_answer = answerFor(q, record);
  const max_score = Number(q.points) > 0 ? Number(q.points) : defaultPoints(q.type);
  if (enabled && isObjective(q)) {
    const r = gradeQuestion(q, user_answer);
    if (r.correct !== null)
      return { question_id: q.id, user_answer, score: r.score, max_score, correct: r.correct, feedback: r.feedback, source: "auto" };
  }
  return { question_id: q.id, user_answer, score: null, max_score, correct: null, feedback: "", source: "pending" };
}

export function initialGrading(kind: TaskKind, task: Row, record: Row): Grading {
  const enabled = autoEnabled(kind, task);
  return {
    version: 1,
    items: gradingQuestions(kind, task).map((q) => automaticItem(q, record, enabled)),
    feedback: "",
    total_override: null,
    revision: 1,
    wrong_tracked: true,
    auto_graded: enabled,
  };
}

const feedbackScopes = new AsyncLocalStorage<Map<string, string>>();

/** Keep attempt feedback lookups inside one request so a later write can refresh them. */
export function withAttemptFeedback<T>(fn: () => T): T {
  if (feedbackScopes.getStore()) return fn();
  return feedbackScopes.run(new Map(), fn);
}

export function rememberAttemptFeedback(recordId: string, value: string | null) {
  const map = feedbackScopes.getStore();
  if (!map) return;
  if (value == null) map.delete(recordId);
  else map.set(recordId, value);
}

export function prefetchAttemptFeedback(recordIds: string[]) {
  const map = feedbackScopes.getStore();
  if (!map || !recordIds.length) return;
  const missing = [...new Set(recordIds)].filter((id) => id && !map.has(id));
  for (let i = 0; i < missing.length; i += 400) {
    const chunk = missing.slice(i, i + 400);
    const keys = chunk.map((id) => `attempt_feedback:${id}`);
    const rows = all(`SELECT key,value FROM platform_meta WHERE key IN (${marks(keys)})`, keys);
    const found = new Map(rows.map((row) => [String(row.key).slice("attempt_feedback:".length), String(row.value ?? "")]));
    for (const id of chunk) map.set(id, found.get(id) || "");
  }
}

export function attemptFeedback(recordId: string): string {
  const map = feedbackScopes.getStore();
  if (map?.has(recordId)) return map.get(recordId) || "";
  const value = get("SELECT value FROM platform_meta WHERE key=?", [`attempt_feedback:${recordId}`])?.value || "";
  map?.set(recordId, value);
  return value;
}

const EMPTY_GRADING = "length(COALESCE(grading_json,''))<3";

/** Columns needed to reconstruct or read grading. Answer bodies are loaded only when grading_json is still empty. */
export function gradingSelect(kind: TaskKind): string {
  if (kind === "homework") {
    return `id,homework_id,user_id,status,score,late,submitted_at,graded_at,feedback,grading_json,reviewed_at,released_at,
      CASE WHEN ${EMPTY_GRADING} THEN answers_json END AS answers_json,
      CASE WHEN ${EMPTY_GRADING} THEN content END AS content`;
  }
  return `id,assessment_id,user_id,status,score,submitted_at,started_at,grading_json,reviewed_at,released_at,
    CASE WHEN ${EMPTY_GRADING} THEN answers_json END AS answers_json,
    CASE WHEN ${EMPTY_GRADING} THEN results_json END AS results_json`;
}

function hasStoredGrading(record: Row): boolean {
  const stored = parse<Row>(record.grading_json, {});
  return Boolean(stored && Array.isArray(stored.items));
}

/** Older databases added grading_json with a default of {}. Persist the same reconstruction the read path already uses. */
export function backfillGradingJson(): number {
  ensureGradingSchema();
  let changed = 0;
  const fill = (kind: TaskKind) => {
    const table = recordTable(kind);
    const taskCol = taskColumn(kind);
    const rows = all(
      `SELECT * FROM ${table} WHERE status NOT IN ('draft','in_progress') AND ${EMPTY_GRADING}`,
    );
    for (const record of rows) {
      if (hasStoredGrading(record)) continue;
      const task = get(`SELECT * FROM ${taskTable(kind)} WHERE id=?`, [record[taskCol]]);
      if (!task) continue;
      const grading = readGrading(kind, task, record);
      const values: Row = { grading_json: J(grading) };
      if (kind === "assessment") values.results_json = J(resultsOf(grading));
      update(table, record.id, values);
      changed++;
    }
  };
  tx(() => {
    fill("homework");
    fill("assessment");
  });
  return changed;
}

export function readGrading(kind: TaskKind, task: Row, record: Row): Grading {
  const stored = parse<Row>(record.grading_json, {});
  if (stored && Array.isArray(stored.items)) {
    return {
      ...stored,
      version: 1,
      items: stored.items,
      feedback: stored.feedback ?? (kind === "homework" ? record.feedback || "" : ""),
      total_override: stored.total_override ?? null,
      revision: Number(stored.revision || 1),
    } as Grading;
  }
  const qs = gradingQuestions(kind, task);
  const legacyReviewed = Boolean(record.released_at || record.reviewed_at || record.status === "graded");
  let items: GradeItem[];
  if (kind === "assessment") {
    const results = parse<Result[]>(record.results_json, []);
    items = qs.map((q) => {
      const r = results.find((x) => x.question_id === q.id);
      if (!r) return automaticItem(q, record, autoEnabled(kind, task));
      return {
        question_id: q.id,
        user_answer: r.user_answer ?? answerFor(q, record),
        score: r.correct == null ? null : Number(r.score || 0),
        max_score: Number(r.max_score) || Number(q.points) || defaultPoints(q.type),
        correct: r.correct ?? null,
        feedback: r.feedback || "",
        source: r.correct == null ? "pending" : isObjective(q) && r.feedback !== "教师已批阅" ? "auto" : "manual",
      };
    });
  } else {
    items = qs.map((q) => {
      const item = automaticItem(q, record, autoEnabled(kind, task));
      if (legacyReviewed && item.score == null && record.score != null) {
        const max = taskMax(kind, task);
        const score = round((Number(record.score) / max) * item.max_score, 2);
        return { ...item, score, correct: score >= item.max_score, source: "legacy" as const };
      }
      return item;
    });
  }
  const feedback = kind === "homework"
    ? record.feedback || ""
    : attemptFeedback(record.id);
  return {
    version: 1,
    items,
    feedback: record.status === "returned" ? "" : feedback,
    total_override: kind === "homework" && legacyReviewed && record.score != null ? Number(record.score) : null,
    return_reason: record.status === "returned" ? record.feedback || "" : undefined,
    revision: 1,
    wrong_tracked: false,
    auto_graded: autoEnabled(kind, task),
  };
}

export function completeGrading(g: Grading): boolean {
  if (g.total_override != null) return true;
  return g.items.length > 0 && g.items.every((i) => i.score != null);
}

export function calculatedScore(kind: TaskKind, task: Row, g: Grading): number {
  const max = g.items.reduce((n, i) => n + Number(i.max_score || 0), 0);
  const got = g.items.reduce((n, i) => n + Number(i.score || 0), 0);
  return max ? round((got / max) * taskMax(kind, task), 1) : 0;
}

export function finalScore(kind: TaskKind, task: Row, g: Grading): number | null {
  if (g.total_override != null) return Number(g.total_override);
  return completeGrading(g) ? calculatedScore(kind, task, g) : null;
}

export function resultsOf(g: Grading): Result[] {
  return g.items.filter((i) => i.question_id !== CONTENT_ID).map((i) => ({
    question_id: i.question_id,
    correct: i.score == null ? null : i.correct,
    score: Number(i.score || 0),
    max_score: i.max_score,
    feedback: i.feedback || "",
    user_answer: i.user_answer || "",
  }));
}

export function gradeState(kind: TaskKind, task: Row, record: Row | null | undefined): string {
  if (!record) return "missing";
  if (record.status === "draft") return "draft";
  if (record.status === "in_progress") return "in_progress";
  if (record.status === "returned") return "returned";
  if (kind === "assessment" && isSelfAssessment(task)) return record.status === "graded" ? "released" : "pending_review";
  if (record.released_at) return "released";
  if (record.reviewed_at) return "reviewed";
  return "pending_review";
}

export function history(u: User | null, kind: TaskKind, task: Row, recordId: string | null, action: string, detail: Row = {}) {
  insert("grading_history", {
    id: uid("gh"), task_type: kind, task_id: task.id, record_id: recordId,
    actor_id: u?.id || null, action, detail_json: J(detail), created_at: now(),
  });
}

export function loadRecord(kind: TaskKind, id: unknown): { task: Row; record: Row } {
  const record = must(recordTable(kind), id, kind === "homework" ? "作业提交" : "测评记录");
  const task = must(taskTable(kind), record[taskColumn(kind)], kind === "homework" ? "作业" : "测评");
  return { task, record };
}

export function manageRecord(u: User, kind: TaskKind, id: unknown, allowReturned = false): { task: Row; record: Row } {
  const { task, record } = loadRecord(kind, id);
  courseManage(u, task.course_id);
  if (kind === "assessment" && isSelfAssessment(task)) fail("学生自主练习无需教师批阅", 403);
  if (!taskStudents(u, kind, task).some((s) => s.id === record.user_id))
    fail("无权批阅该学生的提交", 403);
  if (["draft", "in_progress"].includes(record.status)) fail("学生尚未提交", 409);
  if (record.status === "returned" && !allowReturned) fail("该提交已退回，等待学生重新提交", 409);
  return { task, record };
}

export function applyWrong(kind: TaskKind, task: Row, record: Row, g: Grading) {
  ensureGradingSchema();
  const qs = parse<Question[]>(task.questions_json, []);
  const at = now();
  for (const r of resultsOf(g)) {
    const q = qs.find((x) => x.id === r.question_id);
    if (!q || r.correct == null) continue;
    const key = questionKey(task.course_id, q);
    const existing = get("SELECT * FROM wrong_questions WHERE user_id=? AND question_key=?", [record.user_id, key]);
    if (r.correct && (!existing || existing.mastered)) continue;
    run(
      `INSERT OR REPLACE INTO wrong_question_links
       (record_id,question_key,task_type,user_id,course_id,wrong,question_json,user_answer,previous_json,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [record.id, key, kind, record.user_id, task.course_id, r.correct ? 0 : 1, J(q), r.user_answer, existing ? J(existing) : null, at],
    );
    if (!r.correct) {
      if (existing) update("wrong_questions", existing.id, {
        question_json: J(q), user_answer: r.user_answer,
        wrong_count: Number(existing.wrong_count || 0) + 1, mastered: 0, updated_at: at,
      });
      else insert("wrong_questions", {
        id: uid("wr"), user_id: record.user_id, course_id: task.course_id, question_key: key,
        question_json: J(q), user_answer: r.user_answer, wrong_count: 1, mastered: 0, updated_at: at,
      });
    } else if (existing) update("wrong_questions", existing.id, { mastered: 1, updated_at: at });
  }
  g.wrong_tracked = true;
}

export function retractWrong(kind: TaskKind, task: Row, record: Row) {
  ensureGradingSchema();
  let links = all("SELECT * FROM wrong_question_links WHERE record_id=? AND task_type=?", [record.id, kind]);
  const stored = parse<Row>(record.grading_json, {});
  if (!links.length && record.released_at && !stored?.wrong_tracked) {
    const g = readGrading(kind, task, record);
    const qs = parse<Question[]>(task.questions_json, []);
    links = resultsOf(g).filter((r) => r.correct === false).flatMap((r) => {
      const q = qs.find((x) => x.id === r.question_id);
      if (!q) return [];
      return [{
        record_id: record.id, question_key: questionKey(task.course_id, q), user_id: record.user_id,
        wrong: 1, previous_json: null,
      }];
    });
  }
  for (const link of links) {
    run("DELETE FROM wrong_question_links WHERE record_id=? AND question_key=?", [record.id, link.question_key]);
    const existing = get("SELECT * FROM wrong_questions WHERE user_id=? AND question_key=?", [link.user_id, link.question_key]);
    if (!existing) continue;
    const previous = parse<Row | null>(link.previous_json, null);
    if (link.wrong) {
      const count = Number(existing.wrong_count || 0) - 1;
      if (count <= 0) {
        run("DELETE FROM wrong_questions WHERE id=?", [existing.id]);
        continue;
      }
      const other = get(
        "SELECT * FROM wrong_question_links WHERE user_id=? AND question_key=? AND wrong=1 ORDER BY created_at DESC,rowid DESC LIMIT 1",
        [link.user_id, link.question_key],
      );
      const replacement = other
        ? { question_json: other.question_json, user_answer: other.user_answer }
        : previous ? { question_json: previous.question_json, user_answer: previous.user_answer } : {};
      update("wrong_questions", existing.id, {
        ...replacement,
        wrong_count: count,
        mastered: previous ? Number(previous.mastered || 0) : Number(existing.mastered || 0),
        updated_at: now(),
      });
    } else if (previous) {
      update("wrong_questions", existing.id, { mastered: Number(previous.mastered || 0), updated_at: now() });
    }
  }
}

/** Remove previously released score notifications when a result is withdrawn. */
export function clearGradeNotifications(kind: TaskKind, task: Row, userId: string) {
  run(
    `DELETE FROM notifications WHERE user_id=? AND link=? AND title IN
     ('作业已批阅','测评已批阅','成绩已公布','作业成绩已公布','测评成绩已公布')`,
    [userId, taskLink(kind, task)],
  );
}

export function invalidateReview(kind: TaskKind, task: Row, record: Row) {
  if (record.released_at) {
    retractWrong(kind, task, record);
    clearGradeNotifications(kind, task, record.user_id);
  }
  const g = readGrading(kind, task, record);
  g.wrong_tracked = true;
  const values: Row = {
    status: "submitted", reviewed_at: null, reviewed_by: null, released_at: null,
    grading_json: J(g),
  };
  update(recordTable(kind), record.id, values);
}

export function saveGrading(kind: TaskKind, task: Row, record: Row, g: Grading, extra: Row = {}) {
  g.revision = Number(g.revision || 0) + 1;
  const values: Row = {
    grading_json: J(g),
    score: finalScore(kind, task, g),
    ...extra,
  };
  if (kind === "homework") {
    values.feedback = g.feedback || "";
    values.updated_at = now();
  } else {
    values.results_json = J(resultsOf(g));
    run("INSERT OR REPLACE INTO platform_meta(key,value) VALUES (?,?)", [`attempt_feedback:${record.id}`, g.feedback || ""]);
    rememberAttemptFeedback(record.id, g.feedback || "");
  }
  update(recordTable(kind), record.id, values);
  return must(recordTable(kind), record.id);
}

export function studentResults(kind: TaskKind, task: Row, record: Row): Result[] {
  return resultsOf(readGrading(kind, task, record));
}

export function visible(u: User, kind: TaskKind, task: Row, record: Row | null | undefined) {
  return resultVisible(u, kind, task, record);
}

export function cleanupTaskGrading(kind: TaskKind, task: Row) {
  ensureGradingSchema();
  const records = all(`SELECT * FROM ${recordTable(kind)} WHERE ${taskColumn(kind)}=?`, [task.id]);
  for (const r of records) {
    if (r.released_at && !(kind === "assessment" && isSelfAssessment(task))) {
      retractWrong(kind, task, r);
      clearGradeNotifications(kind, task, r.user_id);
    }
    if (kind === "assessment") {
      run("DELETE FROM platform_meta WHERE key=?", [`attempt_feedback:${r.id}`]);
      rememberAttemptFeedback(r.id, null);
    }
  }
  run("DELETE FROM grade_appeals WHERE task_type=? AND task_id=?", [kind, task.id]);
}
