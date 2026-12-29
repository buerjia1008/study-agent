import { all, fail, get, insert, now, readScope, run, uid, type Row } from "../core/db";
import { hashPassword, userById, verifyPassword, type User } from "../core/access";
import { withLLMScope } from "../core/llm";
import { ensureInit } from "./init";
import { classHandlers, courseHandlers, courseCard, validatePassword, validateUsername } from "./courses";
import { fileHandlers } from "./files";
import { homeworkHandlers } from "./homework";
import { assessmentHandlers } from "./assessments";
import { learningHandlers } from "./learning";
import { communityHandlers } from "./community";
import { analyticsHandlers } from "./analytics";
import { lifecycleHandlers } from "./lifecycle";
import { enrollmentHandlers } from "./enrollment";
import { adminHandlers } from "./admin";
import { gradingHandlers } from "./grading";
import { withAttemptFeedback } from "./grading-core";
import { searchKnowledge } from "./rag";
import { questionHandlers } from "./questions";
import { accessibleCourses } from "../core/access";
import { text, userClasses, type Handlers } from "./util";

const sessionHandlers: Handlers = {
  "session.me": (u) => ({
    user: userById(u.id),
    courses: accessibleCourses(u).map((c) => courseCard(u, c)),
    classes: userClasses(u),
    unread: get("SELECT COUNT(*) n FROM notifications WHERE user_id=? AND is_read=0", [u.id])!.n,
  }),
  "session.profile": (u, p) => {
    const current = userById(u.id)!;
    const realName = p.real_name !== undefined ? text(p.real_name, "姓名", 80) : current.real_name;
    const department = p.department !== undefined ? text(p.department, "院系", 200, true) : current.department;
    run("UPDATE users SET real_name=?,department=? WHERE id=?", [realName, department, u.id]);
    return { user: userById(u.id) };
  },
  "session.password": (u, p) => {
    const row = get("SELECT password_hash FROM users WHERE id=?", [u.id]);
    if (!row || typeof p.old_password !== "string" || !verifyPassword(p.old_password, row.password_hash))
      return fail("原密码不正确");
    const password = validatePassword(p.new_password);
    run("UPDATE users SET password_hash=? WHERE id=?", [hashPassword(password), u.id]);
    return { ok: true };
  },
  "search.query": (u, p) =>
    searchKnowledge(u, {
      query: text(p.query, "检索内容", 2000),
      courseId: p.course_id ? String(p.course_id) : null,
      fileIds: Array.isArray(p.file_ids) ? p.file_ids.map(String) : undefined,
      limit: p.limit ? Number(p.limit) : 8,
    }),
  "admin.users": (u) => {
    if (u.role !== "admin") return fail("需要管理员权限", 403);
    return all("SELECT id,username,real_name,role,student_no,department,created_at FROM users ORDER BY created_at,username");
  },
  "admin.createUser": (u, p) => {
    if (u.role !== "admin") return fail("需要管理员权限", 403);
    const username = text(p.username, "用户名", 64);
    validateUsername(username);
    const role = String(p.role || "student");
    if (!["student", "teacher", "admin"].includes(role)) return fail("用户角色不正确");
    if (get("SELECT id FROM users WHERE username=?", [username])) return fail("用户名已存在", 409);
    const id = uid("u");
    insert("users", {
      id, username,
      password_hash: hashPassword(validatePassword(p.password)),
      real_name: text(p.real_name, "姓名", 80),
      role,
      student_no: text(p.student_no, "学号", 80, true),
      department: text(p.department, "院系", 200, true),
      created_at: now(),
    });
    return userById(id);
  },
};

const handlers: Handlers = {
  ...sessionHandlers,
  ...courseHandlers,
  ...classHandlers,
  ...fileHandlers,
  ...homeworkHandlers,
  ...questionHandlers,
  ...assessmentHandlers,
  ...analyticsHandlers,
  ...learningHandlers,
  ...communityHandlers,
  ...lifecycleHandlers,
  ...enrollmentHandlers,
  ...adminHandlers,
  ...gradingHandlers,
};

export async function dispatch(user: User, action: string, params: Record<string, any> = {}): Promise<any> {
  ensureInit();
  if (!user?.id) return fail("请先登录", 401);
  const current = userById(user.id);
  if (!current) return fail("请先登录", 401);
  const status = current.status || "active";
  if (status !== "active") {
    if (status !== "pending" && status !== "rejected") return fail("账号已停用，请联系管理员", 401);
    const allowed = [
      "session.me", "session.profile", "session.password",
      "enrollment.catalog", "enrollment.apply", "enrollment.cancel", "enrollment.mine", "enrollment.history",
      "classes.join", "classes.leave", "classes.list", "courses.list",
      "notifications.list", "notifications.read",
    ];
    if (!allowed.includes(action)) return fail("账号尚未通过审核，审核通过后才能使用此功能", 403);
  }
  if (!Object.prototype.hasOwnProperty.call(handlers, action)) return fail(`未知操作：${action}`, 404);
  if (params == null) params = {};
  if (typeof params !== "object" || Array.isArray(params)) return fail("请求参数格式不正确");
  const result = await withLLMScope({ userId: current.id }, () => readScope(() => withAttemptFeedback(() => handlers[action](current, params as Row))));
  return result === undefined ? { ok: true } : result;
}
