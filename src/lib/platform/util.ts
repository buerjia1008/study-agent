import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { all, dataDir, fail, get, getDb, parse, requestMemo, type Row } from "../core/db";
import {
  accessibleClasses,
  accessibleCourses,
  canTeachClass,
  classStudents,
  isActiveUser,
  courseAccess,
  courseManage,
  isStaff,
  type User,
} from "../core/access";

export type Handler = (u: User, p: Row) => any;
export type Handlers = Record<string, Handler>;

export const J = (v: unknown) => JSON.stringify(v ?? null);
export const uniq = <T,>(a: T[]): T[] => [...new Set(a)];
export const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
export const avg = (a: number[]): number | null => (a.length ? round(a.reduce((x, y) => x + y, 0) / a.length) : null);
export const marks = (a: unknown[]) => (a.length ? a.map(() => "?").join(",") : "NULL");
export const str = (v: unknown, fallback = ""): string => (v == null ? fallback : String(v));

export function text(v: unknown, label: string, max = 20000, allowEmpty = false): string {
  if (v == null && allowEmpty) return "";
  if (v != null && typeof v !== "string" && typeof v !== "number") fail(`${label}格式不正确`);
  const s = v == null ? "" : String(v).trim();
  if (!s && !allowEmpty) fail(`请填写${label}`);
  if (s.length > max) fail(`${label}过长，最多 ${max} 个字符`);
  return s;
}
export function num(v: unknown, fallback: number, min = -Infinity, max = Infinity, label = "数值"): number {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) fail(`${label}超出允许范围`);
  return n;
}
export function int(v: unknown, fallback: number, min = 1, max = 1000, label = "数值"): number {
  return Math.floor(num(v, fallback, min, max, label));
}
export function bool(v: unknown): boolean {
  if (typeof v === "string") return !["", "0", "false", "no", "off"].includes(v.toLowerCase());
  return Boolean(v);
}
export function ids(v: unknown, label = "列表"): string[] {
  if (v == null) return [];
  if (!Array.isArray(v)) return fail(`${label}格式不正确`);
  return uniq(
    v.map((x) => {
      const id = x && typeof x === "object" ? x.id : x;
      if (typeof id !== "string" && typeof id !== "number") return fail(`${label}格式不正确`);
      return String(id);
    }),
  );
}
export function must(table: string, id: unknown, label = "记录"): Row {
  if (id == null || id === "") return fail(`缺少${label}标识`);
  return get(`SELECT * FROM ${table} WHERE id=?`, [String(id)]) || fail(`${label}不存在`, 404);
}
export function date(v: unknown, label = "时间"): string | null {
  if (v == null || v === "") return null;
  let s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += "T23:59:59+08:00";
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return fail(`${label}格式不正确`);
  return new Date(t).toISOString();
}
export function overdue(v: unknown, graceMs = 0): boolean {
  return Boolean(v) && Date.now() > Date.parse(String(v)) + graceMs;
}
export function days(n: number): string {
  return new Date(Date.now() + n * 86400_000).toISOString();
}
export function omit(row: Row, ...keys: string[]): Row {
  const out = { ...row };
  for (const k of keys) delete out[k];
  return out;
}
export function escapeHtml(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
export function hash(s: string | Buffer): string {
  return createHash("sha256").update(s).digest("hex");
}
export function inside(root: string, target: string): boolean {
  const r = path.resolve(root);
  const t = path.resolve(target);
  const a = process.platform === "win32" ? r.toLowerCase() : r;
  const b = process.platform === "win32" ? t.toLowerCase() : t;
  return b === a || b.startsWith(a.endsWith(path.sep) ? a : a + path.sep);
}
export function safeDataPath(rel: string): string {
  if (!rel || rel.includes("\0") || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) return fail("文件路径无效", 400);
  const root = dataDir();
  const abs = path.resolve(root, rel);
  if (!inside(root, abs) || abs === root) return fail("文件路径无效", 400);
  if (fs.existsSync(abs)) {
    const real = fs.realpathSync(abs);
    if (!inside(fs.realpathSync(root), real)) return fail("文件路径无效", 400);
  }
  return abs;
}
export function relativeData(abs: string): string {
  return path.relative(dataDir(), abs).split(path.sep).join("/");
}

export function courseIds(u: User, courseId?: unknown): string[] {
  if (courseId) return [courseAccess(u, String(courseId)).id];
  return accessibleCourses(u).map((c) => c.id);
}
export function courseName(id?: string | null): string {
  if (!id) return "";
  return get<{ name: string }>("SELECT name FROM courses WHERE id=?", [id])?.name || "";
}
export function userName(id?: string | null): string {
  if (!id) return "";
  return get<{ real_name: string }>("SELECT real_name FROM users WHERE id=?", [id])?.real_name || "";
}
export function canManageCourse(u: User, id?: string | null): boolean {
  if (!id || !isStaff(u)) return false;
  if (u.role === "admin") return Boolean(get("SELECT id FROM courses WHERE id=? AND archived=0", [id]));
  return Boolean(
    get(
      `SELECT c.id FROM courses c WHERE c.id=? AND c.archived=0 AND
       (c.owner_id=? OR EXISTS(SELECT 1 FROM class_courses cc WHERE cc.course_id=c.id AND cc.teacher_id=?)
        OR EXISTS(SELECT 1 FROM course_members cm WHERE cm.course_id=c.id AND cm.user_id=? AND cm.role='teacher' AND cm.status='approved'))`,
      [id, u.id, u.id, u.id],
    ),
  );
}
export function canReadCourse(u: User, id?: string | null): boolean {
  if (!id || !isActiveUser(u)) return false;
  if (isStaff(u)) return canManageCourse(u, id);
  return Boolean(
    get(
      `SELECT c.id FROM courses c JOIN class_courses cc ON cc.course_id=c.id
       JOIN class_members m ON m.class_id=cc.class_id
       WHERE c.id=? AND c.archived=0 AND m.user_id=? AND m.status='active'
       AND NOT EXISTS(SELECT 1 FROM course_members x WHERE x.course_id=c.id AND x.user_id=m.user_id
                      AND x.role='student' AND x.status<>'approved') LIMIT 1`,
      [id, u.id],
    ) ||
    get(
      `SELECT c.id FROM courses c JOIN course_members cm ON cm.course_id=c.id
       WHERE c.id=? AND c.archived=0 AND cm.user_id=? AND cm.role='student' AND cm.status='approved' LIMIT 1`,
      [id, u.id],
    ),
  );
}

/** Classes of a course that the user is allowed to teach. */
export function teachingClasses(u: User, courseId: string): Row[] {
  return requestMemo(`teaching:${u.role}:${u.id}:${courseId}`, () => {
    if (u.role === "admin")
      return all(
        "SELECT c.* FROM classes c JOIN class_courses cc ON cc.class_id=c.id WHERE cc.course_id=? ORDER BY c.created_at,c.name",
        [courseId],
      );
    if (u.role !== "teacher" || !isActiveUser(u)) return [];
    return all(
      `SELECT c.* FROM classes c JOIN class_courses cc ON cc.class_id=c.id
       WHERE cc.course_id=? AND (cc.teacher_id=? OR EXISTS(SELECT 1 FROM courses co WHERE co.id=cc.course_id AND co.owner_id=?)
         OR EXISTS(SELECT 1 FROM course_members cm WHERE cm.course_id=cc.course_id AND cm.user_id=? AND cm.role='teacher'
                   AND cm.status='approved' AND (cm.class_id IS NULL OR cm.class_id='' OR cm.class_id=cc.class_id)))
       ORDER BY c.created_at,c.name`,
      [courseId, u.id, u.id, u.id],
    );
  });
}
export function directCourseStudents(courseId: string): Row[] {
  return requestMemo(`direct:${courseId}`, () => all(
    `SELECT u.id,u.username,u.real_name,u.student_no,u.department,cm.class_id,
            COALESCE(c.name,'课程直属学生') AS class_name,1 AS direct
     FROM course_members cm JOIN users u ON u.id=cm.user_id
     LEFT JOIN classes c ON c.id=cm.class_id
     WHERE cm.course_id=? AND cm.role='student' AND cm.status='approved' AND u.role='student'
     ORDER BY u.student_no,u.real_name`,
    [courseId],
  ));
}


function directTaskStudents(u: User, kind: TaskKind, task: Row): Row[] {
  const classes = taskClassIds(kind, task.id);
  let list = directCourseStudents(task.course_id).filter((s) => !s.class_id || classes.includes(s.class_id));
  if (u.role === "student") return list.filter((s) => s.id === u.id);
  if (u.role === "teacher") {
    const c = get("SELECT owner_id FROM courses WHERE id=?", [task.course_id]);
    const coTeacher = get(
      `SELECT 1 AS ok FROM course_members WHERE course_id=? AND user_id=? AND role='teacher' AND status='approved'
       AND (class_id IS NULL OR class_id='')`,
      [task.course_id, u.id],
    );
    const creator = kind === "homework" ? task.teacher_id : task.created_by;
    if (c?.owner_id !== u.id && !coTeacher && creator !== u.id) {
      const allowed = new Set(teachingClasses(u, task.course_id).map((x) => x.id));
      list = list.filter((s) => s.class_id && allowed.has(s.class_id));
    }
  }
  return list;
}

export function targets(u: User, courseId: string, value: unknown): string[] {
  courseManage(u, courseId);
  const list = ids(value, "班级列表");
  const allowed = new Set(teachingClasses(u, courseId).filter((c) => !c.archived).map((c) => c.id));
  for (const id of list) {
    if (!allowed.has(id)) fail("所选班级未开设该课程或无权向该班级发布", 403);
  }
  return list;
}

export type TaskKind = "homework" | "assessment";
function taskTables(kind: TaskKind) {
  return kind === "homework"
    ? { table: "homework_classes", col: "homework_id" }
    : { table: "assessment_classes", col: "assessment_id" };
}
export function taskClassIds(kind: TaskKind, id: string): string[] {
  return requestMemo(`taskClass:${kind}:${id}`, () => {
    const t = taskTables(kind);
    return all(`SELECT class_id FROM ${t.table} WHERE ${t.col}=?`, [id]).map((r) => r.class_id);
  });
}
export function setTaskClasses(kind: TaskKind, id: string, classIds: string[]) {
  const t = taskTables(kind);
  const db = getDb();
  db.prepare(`DELETE FROM ${t.table} WHERE ${t.col}=?`).run(id);
  for (const c of classIds) db.prepare(`INSERT INTO ${t.table} (${t.col},class_id) VALUES (?,?)`).run(id, c);
}
export function studentTaskClasses(u: User, kind: TaskKind, task: Row): string[] {
  const t = taskTables(kind);
  return all(
    `SELECT tc.class_id FROM ${t.table} tc
     JOIN class_members m ON m.class_id=tc.class_id AND m.user_id=? AND m.status='active'
     JOIN class_courses cc ON cc.class_id=tc.class_id AND cc.course_id=?
     WHERE tc.${t.col}=?
     AND NOT EXISTS(SELECT 1 FROM course_members x WHERE x.course_id=cc.course_id AND x.user_id=m.user_id
                    AND x.role='student' AND x.status<>'approved')`,
    [u.id, task.course_id, task.id],
  ).map((r) => r.class_id);
}
export function visibleTaskClasses(u: User, kind: TaskKind, task: Row): Row[] {
  let list = taskClassIds(kind, task.id);
  if (u.role === "student") list = studentTaskClasses(u, kind, task);
  else if (u.role === "teacher") {
    const allowed = new Set(teachingClasses(u, task.course_id).map((c) => c.id));
    list = list.filter((id) => allowed.has(id));
  }
  if (!list.length) return [];
  return all(`SELECT id,name FROM classes WHERE id IN (${marks(list)}) ORDER BY created_at,name`, list);
}
export function taskStudents(u: User, kind: TaskKind, task: Row): Row[] {
  return requestMemo(`taskStudents:${u.role}:${u.id}:${kind}:${task.id}`, () => {
    const list = [
      ...classStudents(visibleTaskClasses(u, kind, task).map((c) => c.id)),
      ...directTaskStudents(u, kind, task),
    ];
    const excluded = new Set(
      requestMemo(`excluded:${task.course_id}`, () => all(
        `SELECT cm.user_id FROM course_members cm WHERE cm.course_id=? AND cm.role='student' AND cm.status<>'approved'
         UNION SELECT id FROM users WHERE status='disabled'`,
        [task.course_id],
      )).map((r) => r.user_id),
    );
    const seen = new Set<string>();
    return list.filter((s) => !excluded.has(s.id) && (seen.has(s.id) ? false : (seen.add(s.id), true)));
  });
}
/** Latest attempt per student for one assessment, loaded in a single query. */
export function latestAttempts(assessmentId: string, columns = "*", userId?: string): Map<string, Row> {
  const rows = userId
    ? all(`SELECT ${columns} FROM attempts WHERE assessment_id=? AND user_id=? ORDER BY started_at ASC,rowid ASC`, [assessmentId, userId])
    : all(`SELECT ${columns} FROM attempts WHERE assessment_id=? ORDER BY started_at ASC,rowid ASC`, [assessmentId]);
  return new Map(rows.map((r) => [r.user_id as string, r]));
}
export function groupBy<T>(list: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of list) {
    const k = key(x);
    const g = m.get(k);
    if (g) g.push(x);
    else m.set(k, [x]);
  }
  return m;
}

export function canSeeTask(u: User, kind: TaskKind, task: Row): boolean {
  return requestMemo(`canSee:${u.role}:${u.id}:${kind}:${task.id}:${task.status}:${task.course_id}`, () => canSeeTaskNow(u, kind, task));
}
function canSeeTaskNow(u: User, kind: TaskKind, task: Row): boolean {
  if (!canReadCourse(u, task.course_id)) return false;
  if (u.role === "admin") return true;
  if (kind === "assessment" && (task.kind === "practice" || parse<Row>(task.config_json, {}).self_chapter)) {
    const creator = get("SELECT role FROM users WHERE id=?", [task.created_by]);
    if (creator?.role === "student") return task.created_by === u.id;
  }
  const creatorId = kind === "homework" ? task.teacher_id : task.created_by;
  if (u.role === "teacher") {
    if (creatorId === u.id) return true;
    const classes = taskClassIds(kind, task.id);
    if (!classes.length) {
      const c = get("SELECT owner_id FROM courses WHERE id=?", [task.course_id]);
      if (c?.owner_id === u.id) return true;
      return Boolean(get(
        `SELECT 1 AS ok FROM course_members WHERE course_id=? AND user_id=? AND role='teacher' AND status='approved'
         AND (class_id IS NULL OR class_id='')`,
        [task.course_id, u.id],
      ));
    }
    return visibleTaskClasses(u, kind, task).length > 0;
  }
  if (task.status === "draft") return false;
  return studentTaskClasses(u, kind, task).length > 0 || directTaskStudents(u, kind, task).length > 0;
}
export function requireTask(u: User, kind: TaskKind, id: unknown, manage = false): Row {
  const task = must(kind === "homework" ? "homework" : "assessments", id, kind === "homework" ? "作业" : "测评");
  if (!canSeeTask(u, kind, task)) fail("无权访问该内容", 403);
  if (manage) {
    courseManage(u, task.course_id);
    if (u.role === "teacher") {
      const allowed = new Set(teachingClasses(u, task.course_id).map((c) => c.id));
      const existing = taskClassIds(kind, task.id);
      if (existing.some((c) => !allowed.has(c))) fail("该内容还发布给了其他教师的班级，无权修改", 403);
    }
  }
  return task;
}

export function classView(u: User, c: Row): Row {
  const courses = all(
    `SELECT co.id,co.name,us.real_name AS teacher_name FROM class_courses cc
     JOIN courses co ON co.id=cc.course_id LEFT JOIN users us ON us.id=cc.teacher_id
     WHERE cc.class_id=? AND co.archived=0`,
    [c.id],
  );
  const out: Row = {
    ...c,
    student_count: get(
      "SELECT COUNT(*) AS n FROM class_members m JOIN users us ON us.id=m.user_id WHERE m.class_id=? AND m.status='active' AND us.role='student'",
      [c.id],
    )!.n,
    pending_count: isStaff(u)
      ? get(
          "SELECT COUNT(*) AS n FROM class_members m JOIN users us ON us.id=m.user_id WHERE m.class_id=? AND m.status='pending' AND us.role='student'",
          [c.id],
        )!.n
      : 0,
    courses,
    owner_name: userName(c.owner_id),
  };
  if (!isStaff(u)) delete out.invite_code;
  return out;
}

export function userClasses(u: User): Row[] {
  return accessibleClasses(u).map((c) => classView(u, c));
}

export function chineseNumber(s: string): number {
  if (/^\d+$/.test(s)) return Number(s);
  const d: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (s.includes("十")) {
    const [a, b] = s.split("十");
    return (a ? d[a] || 0 : 1) * 10 + (b ? d[b] || 0 : 0);
  }
  let n = 0;
  for (const ch of s) {
    if (d[ch] === undefined) return NaN;
    n = n * 10 + d[ch];
  }
  return s ? n : NaN;
}
export function chapterNumber(s: string): number | null {
  const m = String(s || "").match(/第\s*([0-9]+|[一二两三四五六七八九十零]+)\s*[章单元]/);
  if (!m) return null;
  const n = chineseNumber(m[1]);
  return Number.isFinite(n) ? n : null;
}
export function chapterTopic(s: string): string {
  return String(s || "")
    .replace(/第\s*(?:[0-9]+|[一二两三四五六七八九十零]+)\s*[章讲单元]/g, "")
    .replace(/^\s*\d+(?:[-.]\d+)*[\s._、-]*/, "")
    .trim();
}
const STOP = new Set(["的是", "什么", "如何", "以及", "一个", "我们", "可以", "这个", "进行", "请问", "哪些", "是否", "the", "is", "of", "and", "to", "a", "in", "what", "how"]);
export function tokenize(input: string): string[] {
  const s = String(input || "").normalize("NFKC").toLowerCase();
  const out: string[] = [];
  const re = /[\u3400-\u9fff\uf900-\ufaff]+|[a-z0-9]+(?:[_.+#-][a-z0-9+#]+)*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const w = m[0];
    if (/^[\u3400-\u9fff\uf900-\ufaff]/.test(w)) {
      if (w.length === 1) out.push(w);
      else
        for (let i = 0; i < w.length - 1; i++) {
          const b = w.slice(i, i + 2);
          if (!STOP.has(b)) out.push(b);
        }
    } else if (!STOP.has(w)) {
      out.push(w);
      if (/[_.-]/.test(w)) {
        for (const part of w.split(/[_.-]+/)) if (part && part !== w && !STOP.has(part)) out.push(part);
      }
    }
  }
  return out;
}
export function similarity(a: string, b: string): number {
  const x = new Set(tokenize(a));
  const y = new Set(tokenize(b));
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const t of x) if (y.has(t)) n++;
  return n / Math.sqrt(x.size * y.size);
}

export function resolveChapter(courseId: string | null | undefined, value: unknown): string {
  if (value == null || value === "") return "";
  const v = String(value).trim();
  if (!courseId) return v;
  const ch = get("SELECT * FROM chapters WHERE course_id=? AND (id=? OR title=?)", [courseId, v, v]);
  return ch ? ch.title : v;
}

export function cleanLabel(s: unknown): string {
  return String(s ?? "")
    .replace(/本地课程资料副本（不入库公开仓库）/g, "")
    .replace(/本地资料副本/g, "")
    .trim();
}

export function isRestrictedMaterial(name: string, folder = ""): boolean {
  const s = `${name} ${folder}`.replace(/\s+/g, "");
  if (/管理学学习辅导/.test(s)) return false;
  return /试卷|试题|考题|考试题|期末考试|期中考试|测验卷|样卷|答案|题库|评分标准|评分细则|仅教师|教师用|教师专用|answer.?key|exam.?paper/i.test(s);
}

export function readJsonl(file: string): Row[] {
  if (!fs.existsSync(file)) return [];
  const out: Row[] = [];
  const content = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  for (const raw of content.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
      continue;
    } catch {}
    try {
      const decoded = line.replace(/\\([\\tnr])/g, (_, c: string) =>
        c === "\\" ? "\\" : c === "t" ? "\t" : c === "n" ? "\n" : "\r",
      );
      out.push(JSON.parse(decoded));
      continue;
    } catch {}
    try {
      const decoded = line
        .replace(/\\\\/g, "\\")
        .replace(/\\t/g, "\t")
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "\r");
      out.push(JSON.parse(decoded));
    } catch {}
  }
  return out;
}

export function shuffle<T>(a: T[]): T[] {
  const out = [...a];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function normalizeAnswers(v: unknown): Record<string, string> {
  if (v == null) return {};
  const obj = typeof v === "string" ? parse<any>(v, null) : v;
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return fail("答案格式不正确");
  const out: Record<string, string> = Object.create(null);
  for (const [k, val] of Object.entries(obj)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (val == null) out[k] = "";
    else if (Array.isArray(val)) out[k] = val.map(String).join(",").slice(0, 20000);
    else if (typeof val === "object") fail("答案格式不正确");
    else out[k] = String(val).slice(0, 20000);
  }
  return { ...out };
}

export function ok(extra: Row = {}) {
  return { ok: true, ...extra };
}
