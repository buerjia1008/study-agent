import { all, fail, get, insert, now, parse, run, uid, type Row } from "../core/db";
import { notify, type User } from "../core/access";
import { int, text, uniq, userName } from "./util";

export const USER_FIELDS =
  "id,username,real_name,role,student_no,department,email,phone,grade,major,student_category,title,class_name,status,created_at,updated_at,last_login_at";
export const CATEGORIES = ["本科生", "硕士研究生", "博士研究生"];

export function audit(actor: User | string | null, action: string, targetType: string, targetId: string, detail: Row | string = {}) {
  const actorId = typeof actor === "string" || actor === null ? actor : actor.id;
  const data: Row = typeof detail === "string" ? { message: detail } : { ...detail };
  if (actorId) data.actor_name = userName(actorId);
  insert("audit_logs", {
    id: uid("au"), actor_id: actorId, action, target_type: targetType, target_id: targetId,
    detail: JSON.stringify(data), created_at: now(),
  });
}

export function paginate<T>(list: T[], p: Row, defaultSize = 12) {
  const pageSize = int(p.page_size ?? p.limit, defaultSize, 1, 200, "每页数量");
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(int(p.page, 1, 1, 1000000, "页码"), pages);
  return { items: list.slice((page - 1) * pageSize, page * pageSize), total, page, page_size: pageSize, pages };
}

export function matches(row: Row, query: unknown, fields: string[]): boolean {
  const q = query == null ? "" : String(query).trim().toLowerCase();
  if (!q) return true;
  return fields.some((f) => String(row[f] ?? "").toLowerCase().includes(q));
}

export function safeUser(id: string): Row {
  return get(`SELECT ${USER_FIELDS} FROM users WHERE id=?`, [id]) || fail("用户不存在", 404);
}

export function requireAdmin(u: User) {
  const row = get("SELECT role,status FROM users WHERE id=?", [u.id]);
  if (!row || row.role !== "admin" || row.status !== "active") fail("需要管理员权限", 403);
}

export function checkUsername(username: string) {
  if (!/^[\p{L}\p{N}_.@-]{2,64}$/u.test(username))
    fail("用户名需为 2 至 64 个字符，可使用文字、字母、数字、下划线、点、@ 或短横线");
}

export function checkPassword(password: unknown): string {
  if (typeof password !== "string" || password.length < 6) return fail("密码至少需要 6 个字符");
  if (password.length > 128) return fail("密码不能超过 128 个字符");
  return password;
}

export function checkIdentity(username: string, studentNo: string, excludeId = "") {
  if (get("SELECT id FROM users WHERE lower(username)=lower(?) AND id<>?", [username, excludeId]))
    fail("用户名已存在", 409);
  if (get("SELECT id FROM users WHERE student_no<>'' AND student_no=? AND id<>?", [username, excludeId]))
    fail("用户名与其他用户的学号或工号重复", 409);
  if (studentNo) {
    if (!/^[\p{L}\p{N}_-]{2,64}$/u.test(studentNo)) fail("学号或工号需为 2 至 64 位文字、字母、数字、下划线或短横线");
    if (
      get(
        "SELECT id FROM users WHERE (student_no=? OR lower(username)=lower(?)) AND id<>?",
        [studentNo, studentNo, excludeId],
      )
    )
      fail("该学号或工号已被注册", 409);
  }
}

export function profileFields(p: Row): Row {
  const out: Row = {};
  const fields = [
    ["real_name", "姓名", 80],
    ["student_no", "学号或工号", 64],
    ["department", "院系", 200],
    ["major", "专业", 120],
    ["grade", "年级", 64],
    ["student_category", "学生类别", 40],
    ["title", "职称", 64],
    ["class_name", "行政班级", 120],
    ["phone", "手机号", 32],
    ["email", "邮箱", 200],
  ] as const;
  for (const [key, label, max] of fields) {
    if (p[key] !== undefined) out[key] = text(p[key], label, max, key !== "real_name");
  }
  if (out.email) {
    out.email = out.email.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) fail("邮箱格式不正确");
  }
  if (out.phone && !/^(?:\+?86[- ]?)?1[3-9]\d{9}$|^\+?[\d][\d -]{5,18}\d$/.test(out.phone))
    fail("联系电话格式不正确");
  if (out.student_category && !CATEGORIES.includes(out.student_category)) fail("学生类别不正确");
  if (out.grade && /^\d{4}$/.test(out.grade)) {
    const y = Number(out.grade);
    if (y < 1950 || y > new Date().getFullYear() + 1) fail("年级年份不正确");
  }
  return out;
}

export function checkEmail(email: string | undefined, excludeId = "") {
  if (email && get("SELECT id FROM users WHERE lower(email)=lower(?) AND id<>?", [email, excludeId]))
    fail("该邮箱已被其他账号使用", 409);
}

export function admins(): string[] {
  return all("SELECT id FROM users WHERE role='admin' AND status='active'").map((r) => r.id);
}

export function courseTeachers(courseId: string): string[] {
  return all(
    `SELECT DISTINCT u.id FROM users u WHERE u.status='active' AND u.role IN ('teacher','admin') AND (
       EXISTS(SELECT 1 FROM courses c WHERE c.id=? AND c.owner_id=u.id)
       OR EXISTS(SELECT 1 FROM class_courses cc WHERE cc.course_id=? AND cc.teacher_id=u.id)
       OR EXISTS(SELECT 1 FROM course_members cm WHERE cm.course_id=? AND cm.user_id=u.id AND cm.role='teacher' AND cm.status='approved'))`,
    [courseId, courseId, courseId],
  ).map((r) => r.id);
}

export function reviewers(courseId: string, role: string): string[] {
  if (role === "teacher") return admins();
  const teachers = courseTeachers(courseId).filter((id) => get("SELECT role FROM users WHERE id=?", [id])?.role === "teacher");
  return teachers.length ? teachers : admins();
}

export function courseInfo(c: Row): Row {
  const extra = parse<Row>(get("SELECT value FROM platform_meta WHERE key=?", [`course_info:${c.id}`])?.value, {});
  return {
    hours: extra.hours !== undefined ? extra.hours : c.hours || null,
    enrollment: extra.enrollment !== undefined ? extra.enrollment : c.course_type || "",
    schedule: extra.schedule !== undefined ? extra.schedule : c.schedule || "",
  };
}

export function publicCourse(c: Row): Row {
  const info = courseInfo(c);
  const teachers = courseTeachers(c.id).map((id) => userName(id)).filter(Boolean);
  return {
    id: c.id,
    name: c.name,
    code: c.code || "",
    description: c.description || "",
    color: c.color || "#2563eb",
    department: c.department || "",
    credits: c.credits,
    term: c.term || "",
    course_type: info.enrollment,
    enrollment: info.enrollment,
    hours: info.hours,
    schedule: info.schedule,
    objectives: c.objectives || "",
    textbook: c.textbook || "",
    enrollment_open: Number(c.enrollment_open ?? 1),
    teacher_name: userName(c.owner_id),
    teachers: uniq(teachers),
  };
}

export function classCount(classId: string): number {
  return Number(
    get(
      "SELECT COUNT(*) n FROM class_members m JOIN users u ON u.id=m.user_id WHERE m.class_id=? AND m.status='active' AND u.role='student'",
      [classId],
    )!.n,
  );
}

export function hasSeat(classId: string, userId?: string): boolean {
  const c = get("SELECT * FROM classes WHERE id=?", [classId]);
  if (!c || c.archived) return false;
  if (userId && get("SELECT 1 FROM class_members WHERE class_id=? AND user_id=? AND status='active'", [classId, userId]))
    return true;
  return !Number(c.capacity) || classCount(classId) < Number(c.capacity);
}

export function publicClasses(courseId: string, userId?: string): Row[] {
  return all(
    `SELECT c.id,c.name,c.grade,c.major,c.term,c.capacity,c.require_approval,us.real_name AS teacher_name
     FROM classes c JOIN class_courses cc ON cc.class_id=c.id LEFT JOIN users us ON us.id=cc.teacher_id
     WHERE cc.course_id=? AND c.archived=0 ORDER BY c.created_at,c.name`,
    [courseId],
  ).map((c) => {
    const count = classCount(c.id);
    return {
      ...c,
      student_count: count,
      remaining: Number(c.capacity) ? Math.max(0, Number(c.capacity) - count) : null,
      full: !hasSeat(c.id, userId),
    };
  });
}

export function activateUser(userId: string) {
  run("UPDATE users SET status='active',updated_at=? WHERE id=? AND status IN ('pending','rejected')", [now(), userId]);
}

export function setCourseMember(
  courseId: string,
  userId: string,
  role: "student" | "teacher",
  status: string,
  options: Row = {},
): Row {
  const at = now();
  const existing = get("SELECT * FROM course_members WHERE course_id=? AND user_id=? AND role=?", [courseId, userId, role]);
  const classId = options.class_id !== undefined ? options.class_id || null : existing?.class_id || null;
  const reason = options.reason !== undefined ? options.reason : existing?.reason || "";
  const reject = status === "rejected" ? options.reject_reason || "" : "";
  const reviewer = options.reviewed_by !== undefined ? options.reviewed_by : existing?.reviewed_by || null;
  const reviewedAt = options.reviewed_by !== undefined ? (options.reviewed_by ? at : null) : existing?.reviewed_at || null;
  run(
    `INSERT INTO course_members(course_id,user_id,role,status,class_id,reason,reject_reason,reviewed_by,reviewed_at,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(course_id,user_id,role) DO UPDATE SET
       status=excluded.status,class_id=excluded.class_id,reason=excluded.reason,reject_reason=excluded.reject_reason,
       reviewed_by=excluded.reviewed_by,reviewed_at=excluded.reviewed_at,created_at=excluded.created_at,updated_at=excluded.updated_at`,
    [courseId, userId, role, status, classId, reason, reject, reviewer, reviewedAt, options.reset || !existing ? at : existing.created_at, at],
  );
  return get("SELECT * FROM course_members WHERE course_id=? AND user_id=? AND role=?", [courseId, userId, role])!;
}

export function history(actor: User | string, userId: string, courseId: string, status: string, detail = "") {
  audit(actor, `enrollment.${status}`, "enrollment", `${courseId}:${userId}`, {
    user_id: userId,
    course_id: courseId,
    course_name: get("SELECT name FROM courses WHERE id=?", [courseId])?.name || "",
    status,
    detail,
  });
}

export function studentClassesForCourse(userId: string, courseId: string): Row[] {
  return all(
    `SELECT c.* FROM class_members m JOIN classes c ON c.id=m.class_id
     JOIN class_courses cc ON cc.class_id=c.id
     WHERE m.user_id=? AND m.status='active' AND cc.course_id=?
     ORDER BY c.archived,m.joined_at`,
    [userId, courseId],
  );
}

export function isStudentEnrolled(userId: string, courseId: string): boolean {
  const m = get("SELECT status FROM course_members WHERE course_id=? AND user_id=? AND role='student'", [courseId, userId]);
  if (m) return m.status === "approved";
  return studentClassesForCourse(userId, courseId).length > 0;
}

export function isTeacherAssigned(userId: string, courseId: string): boolean {
  return Boolean(
    get(
      `SELECT 1 FROM courses c WHERE c.id=? AND (
         c.owner_id=? OR EXISTS(SELECT 1 FROM class_courses cc WHERE cc.course_id=c.id AND cc.teacher_id=?)
         OR EXISTS(SELECT 1 FROM course_members cm WHERE cm.course_id=c.id AND cm.user_id=? AND cm.role='teacher' AND cm.status='approved'))`,
      [courseId, userId, userId, userId],
    ),
  );
}

export function syncClassCourse(classId: string, courseId: string, userId: string, actor?: string | null) {
  const user = get("SELECT id,role,status FROM users WHERE id=?", [userId]);
  if (!user || user.role !== "student") return;
  const existing = get("SELECT * FROM course_members WHERE course_id=? AND user_id=? AND role='student'", [courseId, userId]);
  if (existing?.status === "approved") {
    // Preserve an independent direct enrollment; otherwise keep the recorded class current.
    if (existing.class_id && !get(
      `SELECT 1 FROM class_members m JOIN class_courses cc ON cc.class_id=m.class_id
       WHERE m.user_id=? AND m.class_id=? AND cc.course_id=? AND m.status='active'`,
      [userId, existing.class_id, courseId],
    )) {
      run("UPDATE course_members SET class_id=?,updated_at=? WHERE course_id=? AND user_id=? AND role='student'", [
        classId, now(), courseId, userId,
      ]);
    }
    return;
  }
  setCourseMember(courseId, userId, "student", "approved", { class_id: classId, reviewed_by: actor || null });
  history(actor || userId, userId, courseId, "approved", `通过${get("SELECT name FROM classes WHERE id=?", [classId])?.name || "班级"}加入课程`);
}

/** Reconcile a student's course record after a class link or class membership is removed. */
export function reconcileCourse(userId: string, courseId: string, removedClassId: string, actor?: string | null, detail = "") {
  const m = get("SELECT * FROM course_members WHERE course_id=? AND user_id=? AND role='student'", [courseId, userId]);
  const remaining = studentClassesForCourse(userId, courseId);
  if (m && m.status !== "approved") {
    if (m.class_id === removedClassId) {
      run("UPDATE course_members SET class_id=? WHERE course_id=? AND user_id=? AND role='student'", [
        remaining[0]?.id || null, courseId, userId,
      ]);
    }
    return;
  }
  if (m && !m.class_id) return; // Independent direct enrollment.
  if (remaining.length) {
    if (m && (m.class_id === removedClassId || !remaining.some((c) => c.id === m.class_id)))
      run("UPDATE course_members SET class_id=?,updated_at=? WHERE course_id=? AND user_id=? AND role='student'", [
        remaining[0].id, now(), courseId, userId,
      ]);
    return;
  }
  setCourseMember(courseId, userId, "student", "withdrawn", { class_id: null });
  history(actor || userId, userId, courseId, "withdrawn", detail || "已退出对应班级");
}

export function addToClass(classId: string, userId: string, actor?: string | null): boolean {
  const c = get("SELECT * FROM classes WHERE id=?", [classId]) || fail("班级不存在", 404);
  if (c.archived) fail(`班级「${c.name}」已归档`);
  const user = get("SELECT id,role,status,real_name FROM users WHERE id=?", [userId]) || fail("学生不存在", 404);
  if (user.role !== "student") fail("只能将学生加入班级");
  if (user.status === "disabled") fail(`学生 ${user.real_name} 的账号已停用`);
  const existing = get("SELECT * FROM class_members WHERE class_id=? AND user_id=?", [classId, userId]);
  if (!hasSeat(classId, userId)) fail(`班级「${c.name}」人数已满（上限 ${c.capacity} 人）`, 409);
  run(
    `INSERT INTO class_members(class_id,user_id,status,joined_at) VALUES (?,?, 'active',?)
     ON CONFLICT(class_id,user_id) DO UPDATE SET status='active'`,
    [classId, userId, now()],
  );
  for (const cc of all("SELECT course_id FROM class_courses WHERE class_id=?", [classId]))
    syncClassCourse(classId, cc.course_id, userId, actor);
  activateUser(userId);
  return existing?.status !== "active";
}

export function removeFromClass(classId: string, userId: string, actor?: string | null, detail = "") {
  const existing = get("SELECT * FROM class_members WHERE class_id=? AND user_id=?", [classId, userId]);
  run("DELETE FROM class_members WHERE class_id=? AND user_id=?", [classId, userId]);
  if (!existing) return;
  if (existing.status === "active") {
    for (const cc of all("SELECT course_id FROM class_courses WHERE class_id=?", [classId]))
      reconcileCourse(userId, cc.course_id, classId, actor, detail);
  } else {
    run(
      "UPDATE course_members SET class_id=NULL WHERE user_id=? AND class_id=? AND role='student' AND status<>'approved'",
      [userId, classId],
    );
  }
}

export function linkClassCourse(classId: string, courseId: string, teacherId: string, actor?: string | null) {
  if (get("SELECT 1 FROM class_courses WHERE class_id=? AND course_id=?", [classId, courseId])) return;
  run("INSERT INTO class_courses(class_id,course_id,teacher_id) VALUES (?,?,?)", [classId, courseId, teacherId]);
  for (const m of all("SELECT user_id FROM class_members WHERE class_id=? AND status='active'", [classId]))
    syncClassCourse(classId, courseId, m.user_id, actor);
}

export function unlinkClassCourse(classId: string, courseId: string, actor?: string | null) {
  const members = all("SELECT user_id,status FROM class_members WHERE class_id=?", [classId]);
  run("DELETE FROM class_courses WHERE class_id=? AND course_id=?", [classId, courseId]);
  for (const m of members) {
    if (m.status === "active") reconcileCourse(m.user_id, courseId, classId, actor, "所在班级已取消关联该课程");
  }
  run(
    "UPDATE course_members SET class_id=NULL WHERE course_id=? AND class_id=? AND status<>'approved'",
    [courseId, classId],
  );
  // Published tasks must not retain a class that no longer teaches the course.
  run("DELETE FROM homework_classes WHERE class_id=? AND homework_id IN (SELECT id FROM homework WHERE course_id=?)", [classId, courseId]);
  run("DELETE FROM assessment_classes WHERE class_id=? AND assessment_id IN (SELECT id FROM assessments WHERE course_id=?)", [classId, courseId]);
}

export function withdrawCourse(userId: string, courseId: string, actor: User, detail = "") {
  if (!isStudentEnrolled(userId, courseId)) fail("该学生未加入此课程", 404);
  // Single-course classes are left entirely. Multi-course classes retain the other courses.
  for (const c of studentClassesForCourse(userId, courseId)) {
    const others = all(
      `SELECT cc.course_id FROM class_courses cc WHERE cc.class_id=? AND cc.course_id<>?`,
      [c.id, courseId],
    ).filter((r) => isStudentEnrolled(userId, r.course_id));
    if (!others.length) run("DELETE FROM class_members WHERE class_id=? AND user_id=?", [c.id, userId]);
  }
  setCourseMember(courseId, userId, "student", "withdrawn", { class_id: null });
  history(actor, userId, courseId, "withdrawn", detail || (actor.id === userId ? "学生主动退课" : "由教师或管理员移出课程"));
}

export function suggestClass(userId: string, courseId: string, allowed?: Set<string>): string | null {
  const user = get("SELECT * FROM users WHERE id=?", [userId]);
  if (!user) return null;
  const classes = all(
    `SELECT c.* FROM classes c JOIN class_courses cc ON cc.class_id=c.id
     WHERE cc.course_id=? AND c.archived=0 ORDER BY c.created_at,c.name`,
    [courseId],
  ).filter((c) => (!allowed || allowed.has(c.id)) && hasSeat(c.id, userId));
  const score = (c: Row) => {
    let n = 0;
    if (get("SELECT 1 FROM class_members WHERE class_id=? AND user_id=? AND status='active'", [c.id, userId])) n += 100;
    if (user.class_name && c.name === user.class_name) n += 50;
    if (user.major && c.major === user.major) n += 10;
    if (user.grade && String(c.grade || "").replace(/\D/g, "") === String(user.grade).replace(/\D/g, "")) n += 5;
    return n;
  };
  classes.sort((a, b) => score(b) - score(a) || classCount(a.id) - classCount(b.id));
  return classes[0]?.id || null;
}

export function notifyClass(classId: string, title: string, content: string) {
  notify(
    all("SELECT user_id FROM class_members WHERE class_id=? AND status='active'", [classId]).map((r) => r.user_id),
    title, content, `/?view=classes&id=${classId}`,
  );
}
