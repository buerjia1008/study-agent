import { createHmac, randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { tx, all, fail, get, insert, now, requestMemo, storageDir, uid, type Row } from "./db";

export type User = {
  id: string;
  username: string;
  real_name: string;
  role: "student" | "teacher" | "admin";
  student_no: string;
  department: string;
  email?: string;
  phone?: string;
  grade?: string;
  major?: string;
  student_category?: string;
  title?: string;
  class_name?: string;
  status?: string;
};

export const COOKIE = "study_agent_session";

export function hashPassword(password: string, salt = randomBytes(16).toString("hex")): string {
  return `${salt}:${scryptSync(password, salt, 32).toString("hex")}`;
}
export function hashPasswordAsync(password: string, salt = randomBytes(16).toString("hex")): Promise<string> {
  return new Promise((resolve, reject) =>
    scrypt(password, salt, 32, (err, key) => {
      if (err) return reject(err);
      resolve(`${salt}:${key.toString("hex")}`);
    }),
  );
}
export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = (stored || "").split(":");
  if (!salt || !hash) return false;
  const a = scryptSync(password, salt, 32);
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
// Login verification runs on libuv's thread pool so bursts of logins do not block other requests.
export function verifyPasswordAsync(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = (stored || "").split(":");
  if (!salt || !hash) return Promise.resolve(false);
  return new Promise((resolve, reject) =>
    scrypt(password, salt, 32, (err, key) => {
      if (err) return reject(err);
      const b = Buffer.from(hash, "hex");
      resolve(key.length === b.length && timingSafeEqual(key, b));
    }),
  );
}
let cachedSecret: { file: string; value: string } | undefined;
function secret(): string {
  if (process.env.AUTH_SECRET && process.env.AUTH_SECRET !== "change-me-in-local-env") return process.env.AUTH_SECRET;
  const dir = process.env.DATA_DIR || "";
  if (cachedSecret?.file === dir) return cachedSecret.value;
  const p = path.join(storageDir(), ".session-secret");
  if (!fs.existsSync(p)) fs.writeFileSync(p, randomBytes(32).toString("hex"));
  cachedSecret = { file: dir, value: fs.readFileSync(p, "utf8") };
  return cachedSecret.value;
}
export function signSession(userId: string): string {
  const version = Number(get("SELECT session_version FROM users WHERE id=?", [userId])?.session_version || 0);
  const payload = version ? `${userId}.${Date.now()}.${version}` : `${userId}.${Date.now()}`;
  return `${payload}.${createHmac("sha256", secret()).update(payload).digest("hex")}`;
}
export function userById(id: string): User | undefined {
  return get<User>(
    "SELECT id,username,real_name,role,student_no,department,email,phone,grade,major,student_category,title,class_name,status,created_at,updated_at,last_login_at FROM users WHERE id=?",
    [id],
  );
}
export function accountStatus(u: User): string {
  const row = get("SELECT status FROM users WHERE id=?", [u.id]);
  return row ? String(row.status || "active") : "deleted";
}
export function isActiveUser(u: User): boolean {
  return accountStatus(u) === "active";
}
export function userFromRequest(req: Request): User | null {
  const cookie = req.headers.get("cookie") || "";
  const item = cookie.split(";").map((s) => s.trim()).find((s) => s.startsWith(`${COOKIE}=`));
  if (!item) return null;
  let token: string;
  try {
    token = decodeURIComponent(item.slice(COOKIE.length + 1));
  } catch {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 3 && parts.length !== 4) return null;
  const sig = parts.pop()!;
  const [id, ts] = parts;
  if (!id || !ts || !sig) return null;
  const expected = createHmac("sha256", secret()).update(parts.join(".")).digest("hex");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const age = Date.now() - Number(ts);
  if (!Number.isFinite(age) || age > 7 * 86400_000 || age < -60_000) return null;
  const row = get("SELECT status,session_version FROM users WHERE id=?", [id]);
  if (!row || !["active", "pending", "rejected"].includes(String(row.status || "active"))) return null;
  const version = parts.length === 3 ? parts[2] : "0";
  if (version !== String(Number(row.session_version || 0))) return null;
  return userById(id) || null;
}
export function requireUser(req: Request): User {
  const u = userFromRequest(req);
  if (!u) return fail("请先登录", 401);
  return u;
}
export const isStaff = (u: User) => (u.role === "teacher" || u.role === "admin") && isActiveUser(u);
export function requireStaff(u: User) {
  if (!isStaff(u)) fail(u.role === "teacher" && !isActiveUser(u) ? "教师账号尚未通过审核，暂不能使用教学功能" : "需要教师权限", 403);
}

export function accessibleCourses(u: User): Row[] {
  if (!isActiveUser(u)) return [];
  if (u.role === "admin") return all("SELECT * FROM courses WHERE archived=0 ORDER BY created_at,name");
  if (u.role === "teacher")
    return all(
      `SELECT DISTINCT c.* FROM courses c WHERE c.archived=0 AND
       (c.owner_id=? OR EXISTS(SELECT 1 FROM class_courses cc WHERE cc.course_id=c.id AND cc.teacher_id=?)
        OR EXISTS(SELECT 1 FROM course_members cm WHERE cm.course_id=c.id AND cm.user_id=? AND cm.role='teacher' AND cm.status='approved'))
       ORDER BY c.created_at,c.name`,
      [u.id, u.id, u.id],
    );
  return all(
    `SELECT DISTINCT c.* FROM courses c
     WHERE c.archived=0 AND (
       EXISTS(SELECT 1 FROM class_courses cc JOIN class_members cm ON cm.class_id=cc.class_id
              WHERE cc.course_id=c.id AND cm.user_id=? AND cm.status='active'
              AND NOT EXISTS(SELECT 1 FROM course_members x WHERE x.course_id=c.id AND x.user_id=cm.user_id
                             AND x.role='student' AND x.status<>'approved'))
       OR EXISTS(SELECT 1 FROM course_members cm WHERE cm.course_id=c.id AND cm.user_id=?
                 AND cm.role='student' AND cm.status='approved'))
     ORDER BY c.created_at,c.name`,
    [u.id, u.id],
  );
}
export function courseAccess(u: User, courseId: string): Row {
  const c = accessibleCourses(u).find((x) => x.id === courseId);
  if (!c) return fail("课程不存在或无权访问", 403);
  return c;
}
export function courseManage(u: User, courseId: string): Row {
  requireStaff(u);
  return courseAccess(u, courseId);
}
export function resolveCourse(u: User, value?: string | null): Row {
  const list = accessibleCourses(u);
  if (!value) {
    if (list.length === 1) return list[0];
    return fail("请指定课程");
  }
  const exact = list.find((c) => c.id === value || c.name === value);
  if (exact) return exact;
  const partial = list.filter((c) => c.name.includes(value) || value.includes(c.name));
  if (partial.length === 1) return partial[0];
  return fail(`找不到可访问的课程：${value}`, 404);
}

export function accessibleClasses(u: User, includeArchived = false): Row[] {
  if (!isActiveUser(u)) return [];
  let list: Row[];
  if (u.role === "admin") list = all("SELECT * FROM classes ORDER BY created_at,name");
  else if (u.role === "teacher")
    list = all(
      `SELECT DISTINCT c.* FROM classes c WHERE c.owner_id=? OR
       EXISTS(SELECT 1 FROM class_courses cc WHERE cc.class_id=c.id AND cc.teacher_id=?) OR
       EXISTS(SELECT 1 FROM class_courses cc JOIN courses co ON co.id=cc.course_id
              WHERE cc.class_id=c.id AND co.owner_id=?) OR
       EXISTS(SELECT 1 FROM class_courses cc JOIN course_members cm ON cm.course_id=cc.course_id
              WHERE cc.class_id=c.id AND cm.user_id=? AND cm.role='teacher' AND cm.status='approved'
              AND (cm.class_id IS NULL OR cm.class_id='' OR cm.class_id=c.id))
       ORDER BY c.created_at,c.name`,
      [u.id, u.id, u.id, u.id],
    );
  else
    list = all(
      `SELECT c.* FROM classes c JOIN class_members m ON m.class_id=c.id
       WHERE m.user_id=? AND m.status='active' ORDER BY c.created_at,c.name`,
      [u.id],
    );
  return includeArchived ? list : list.filter((c) => !c.archived);
}
export function classAccess(u: User, classId: string): Row {
  const c = accessibleClasses(u, u.role !== "student").find((x) => x.id === classId);
  if (!c) return fail("班级不存在或无权访问", 403);
  return c;
}
export function classManage(u: User, classId: string, allowArchived = false): Row {
  requireStaff(u);
  const c = allowArchived
    ? accessibleClasses(u, true).find((x) => x.id === classId) || fail("班级不存在或无权访问", 403)
    : classAccess(u, classId);
  if (u.role !== "admin" && c.owner_id !== u.id) fail("只有班级创建者可以管理班级成员", 403);
  if (c.archived && !allowArchived) fail("班级已归档，请先恢复班级");
  return c;
}

/** SQL condition for a teacher who can teach a linked class. Aliases: cc, c (class). */
export function canTeachClass(u: User, courseId: string, classId: string): boolean {
  if (!isStaff(u)) return false;
  const cc = get("SELECT * FROM class_courses WHERE class_id=? AND course_id=?", [classId, courseId]);
  if (!cc) return false;
  if (u.role === "admin" || cc.teacher_id === u.id) return true;
  const course = get("SELECT owner_id FROM courses WHERE id=?", [courseId]);
  if (course?.owner_id === u.id) return true;
  return Boolean(
    get(
      `SELECT 1 FROM course_members WHERE course_id=? AND user_id=? AND role='teacher' AND status='approved'
       AND (class_id IS NULL OR class_id='' OR class_id=?)`,
      [courseId, u.id, classId],
    ),
  );
}

export function checkTargets(u: User, courseId: string, classIds: string[]): string[] {
  courseManage(u, courseId);
  const ids = [...new Set(classIds || [])];
  for (const id of ids) {
    const cc = get("SELECT * FROM class_courses WHERE class_id=? AND course_id=?", [id, courseId]);
    if (!cc) fail("所选班级未开设该课程");
    if (!canTeachClass(u, courseId, id)) fail("无权向所选班级发布", 403);
    if (get("SELECT archived FROM classes WHERE id=?", [id])?.archived) fail("所选班级已归档", 400);
  }
  return ids;
}
export function classStudents(classIds: string[]): Row[] {
  if (!classIds.length) return [];
  return requestMemo(`classStudents:${classIds.join(",")}`, () => {
    const marks = classIds.map(() => "?").join(",");
    return all(
      `SELECT DISTINCT u.id,u.username,u.real_name,u.student_no,u.department,m.class_id,c.name AS class_name
       FROM class_members m JOIN users u ON u.id=m.user_id JOIN classes c ON c.id=m.class_id
       WHERE m.status='active' AND u.role='student' AND u.status<>'disabled' AND m.class_id IN (${marks})
       ORDER BY u.student_no,u.real_name`,
      classIds,
    );
  });
}
export function notify(userIds: string[], title: string, content = "", link = "") {
  if (!userIds.length) return;
  // One transaction per broadcast instead of one commit per recipient.
  tx(() => {
    for (const id of new Set(userIds))
      insert("notifications", { id: uid("nt"), user_id: id, title, content, link, is_read: 0, created_at: now() });
  });
}
export function logActivity(u: User, type: string, detail = "", courseId: string | null = null) {
  insert("activity", { id: uid("ac"), user_id: u.id, course_id: courseId, type, detail, created_at: now() });
}
