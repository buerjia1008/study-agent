import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { all, fail, get, insert, now, storageDir, uid, type Row } from "./db";

export type User = {
  id: string;
  username: string;
  real_name: string;
  role: "student" | "teacher" | "admin";
  student_no: string;
  department: string;
};

export const COOKIE = "study_agent_session";

export function hashPassword(password: string, salt = randomBytes(16).toString("hex")): string {
  return `${salt}:${scryptSync(password, salt, 32).toString("hex")}`;
}
export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = (stored || "").split(":");
  if (!salt || !hash) return false;
  const a = scryptSync(password, salt, 32);
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
function secret(): string {
  if (process.env.AUTH_SECRET && process.env.AUTH_SECRET !== "change-me-in-local-env") return process.env.AUTH_SECRET;
  const p = path.join(storageDir(), ".session-secret");
  if (!fs.existsSync(p)) fs.writeFileSync(p, randomBytes(32).toString("hex"));
  return fs.readFileSync(p, "utf8");
}
export function signSession(userId: string): string {
  const payload = `${userId}.${Date.now()}`;
  return `${payload}.${createHmac("sha256", secret()).update(payload).digest("hex")}`;
}
export function userById(id: string): User | undefined {
  return get<User>("SELECT id,username,real_name,role,student_no,department FROM users WHERE id=?", [id]);
}
export function userFromRequest(req: Request): User | null {
  const cookie = req.headers.get("cookie") || "";
  const item = cookie.split(";").map((s) => s.trim()).find((s) => s.startsWith(`${COOKIE}=`));
  if (!item) return null;
  const token = decodeURIComponent(item.slice(COOKIE.length + 1));
  const [id, ts, sig] = token.split(".");
  if (!id || !ts || !sig) return null;
  const expected = createHmac("sha256", secret()).update(`${id}.${ts}`).digest("hex");
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  if (Date.now() - Number(ts) > 7 * 86400_000) return null;
  return userById(id) || null;
}
export function requireUser(req: Request): User {
  const u = userFromRequest(req);
  if (!u) return fail("请先登录", 401);
  return u;
}
export const isStaff = (u: User) => u.role === "teacher" || u.role === "admin";
export function requireStaff(u: User) {
  if (!isStaff(u)) fail("需要教师权限", 403);
}

export function accessibleCourses(u: User): Row[] {
  if (u.role === "admin") return all("SELECT * FROM courses WHERE archived=0 ORDER BY created_at,name");
  if (u.role === "teacher")
    return all(
      `SELECT DISTINCT c.* FROM courses c WHERE c.archived=0 AND
       (c.owner_id=? OR EXISTS(SELECT 1 FROM class_courses cc WHERE cc.course_id=c.id AND cc.teacher_id=?))
       ORDER BY c.created_at,c.name`,
      [u.id, u.id],
    );
  return all(
    `SELECT DISTINCT c.* FROM courses c
     JOIN class_courses cc ON cc.course_id=c.id
     JOIN class_members cm ON cm.class_id=cc.class_id
     WHERE c.archived=0 AND cm.user_id=? AND cm.status='active'
     ORDER BY c.created_at,c.name`,
    [u.id],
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

export function accessibleClasses(u: User): Row[] {
  if (u.role === "admin") return all("SELECT * FROM classes ORDER BY created_at,name");
  if (u.role === "teacher")
    return all(
      `SELECT DISTINCT c.* FROM classes c WHERE c.owner_id=? OR
       EXISTS(SELECT 1 FROM class_courses cc WHERE cc.class_id=c.id AND cc.teacher_id=?)
       ORDER BY c.created_at,c.name`,
      [u.id, u.id],
    );
  return all(
    `SELECT c.* FROM classes c JOIN class_members m ON m.class_id=c.id
     WHERE m.user_id=? AND m.status='active' ORDER BY c.created_at,c.name`,
    [u.id],
  );
}
export function classAccess(u: User, classId: string): Row {
  const c = accessibleClasses(u).find((x) => x.id === classId);
  if (!c) return fail("班级不存在或无权访问", 403);
  return c;
}
export function classManage(u: User, classId: string): Row {
  requireStaff(u);
  const c = classAccess(u, classId);
  if (u.role !== "admin" && c.owner_id !== u.id) fail("只有班级创建者可以管理班级成员", 403);
  return c;
}
export function checkTargets(u: User, courseId: string, classIds: string[]): string[] {
  courseManage(u, courseId);
  const ids = [...new Set(classIds || [])];
  for (const id of ids) {
    const cc = get("SELECT * FROM class_courses WHERE class_id=? AND course_id=?", [id, courseId]);
    if (!cc) fail("所选班级未开设该课程");
    if (u.role !== "admin" && cc!.teacher_id !== u.id) fail("无权向所选班级发布", 403);
  }
  return ids;
}
export function classStudents(classIds: string[]): Row[] {
  if (!classIds.length) return [];
  const marks = classIds.map(() => "?").join(",");
  return all(
    `SELECT DISTINCT u.id,u.username,u.real_name,u.student_no,u.department,m.class_id,c.name AS class_name
     FROM class_members m JOIN users u ON u.id=m.user_id JOIN classes c ON c.id=m.class_id
     WHERE m.status='active' AND u.role='student' AND m.class_id IN (${marks})
     ORDER BY u.student_no,u.real_name`,
    classIds,
  );
}
export function notify(userIds: string[], title: string, content = "", link = "") {
  for (const id of new Set(userIds))
    insert("notifications", { id: uid("nt"), user_id: id, title, content, link, is_read: 0, created_at: now() });
}
export function logActivity(u: User, type: string, detail = "", courseId: string | null = null) {
  insert("activity", { id: uid("ac"), user_id: u.id, course_id: courseId, type, detail, created_at: now() });
}
