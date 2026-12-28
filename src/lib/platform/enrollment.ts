import { all, fail, get, insert, now, parse, run, tx, uid, type Row } from "../core/db";
import {
  accessibleClasses, accessibleCourses, canTeachClass, classManage, hashPassword, isActiveUser,
  notify, requireStaff, userById, type User,
} from "../core/access";
import {
  activateUser, addToClass, audit, checkEmail, checkIdentity, checkPassword, checkUsername,
  classCount, courseInfo, hasSeat, history, isStudentEnrolled, isTeacherAssigned, matches,
  paginate, profileFields, publicClasses, publicCourse, reconcileCourse, reviewers, safeUser, setCourseMember,
  studentClassesForCourse, suggestClass, withdrawCourse,
} from "./membership";
import { bool, canManageCourse, ids, must, text, teachingClasses, uniq, userName, type Handlers } from "./util";

function applicantRole(u: User): "student" | "teacher" {
  if (u.role !== "student" && u.role !== "teacher") return fail("请使用学生或教师账号提交申请", 403);
  return u.role;
}

export function submitApplication(u: User, p: Row): Row {
  const role = applicantRole(u);
  const account = safeUser(u.id);
  if (account.status === "disabled") fail("账号已停用", 403);
  const c = must("courses", p.course_id, "课程");
  if (c.archived) fail(`课程《${c.name}》已归档`);
  if (role === "student" && !Number(c.enrollment_open ?? 1)) fail(`课程《${c.name}》当前未开放选课`);
  if (role === "student" && isStudentEnrolled(u.id, c.id)) fail(`你已加入课程《${c.name}》`, 409);
  if (role === "teacher" && isTeacherAssigned(u.id, c.id)) fail(`你已是课程《${c.name}》的授课教师`, 409);
  const existing = get("SELECT * FROM course_members WHERE course_id=? AND user_id=? AND role=?", [c.id, u.id, role]);
  if (existing?.status === "pending") fail(`你已提交课程《${c.name}》的申请，请等待审核`, 409);
  const classId = p.class_id ? String(p.class_id) : null;
  if (classId) {
    const cl = get(
      "SELECT c.* FROM classes c JOIN class_courses cc ON cc.class_id=c.id WHERE c.id=? AND cc.course_id=?",
      [classId, c.id],
    );
    if (!cl || cl.archived) fail("所选班级未开设该课程或已归档");
    if (role === "student" && !hasSeat(classId, u.id)) fail(`班级「${cl!.name}」人数已满`, 409);
  }
  const reason = text(p.reason, "申请说明", 500, true);
  const record = setCourseMember(c.id, u.id, role, "pending", {
    class_id: classId, reason, reviewed_by: null, reset: true,
  });
  history(u, u.id, c.id, "pending", reason || (existing ? "重新提交申请" : "提交申请"));
  notify(
    reviewers(c.id, role),
    role === "teacher" ? "新的授课申请" : "新的选课申请",
    `${u.real_name} 申请${role === "teacher" ? "教授" : "学习"}《${c.name}》`,
    `/?view=enrollment&course=${c.id}&tab=review`,
  );
  return record;
}

function reviewPermission(u: User, m: Row) {
  if (m.role === "teacher") {
    if (u.role !== "admin" || !isActiveUser(u)) fail("教师授课申请只能由管理员审核", 403);
  } else {
    requireStaff(u);
    if (!canManageCourse(u, m.course_id)) fail("无权审核该课程的申请", 403);
  }
  if (m.user_id === u.id) fail("不能审核自己的申请", 403);
}

function reviewOne(u: User, p: Row): Row {
  const courseId = text(p.course_id, "课程");
  const userId = text(p.user_id, "申请人");
  const applicant = safeUser(userId);
  const role = String(p.role || applicant.role);
  if (role !== "student" && role !== "teacher") return fail("申请类型不正确");
  const m = get("SELECT * FROM course_members WHERE course_id=? AND user_id=? AND role=?", [courseId, userId, role]);
  if (!m) return fail("申请记录不存在", 404);
  reviewPermission(u, m);
  if (m.status !== "pending") return fail("该申请已处理或已取消", 409);
  const decision = p.decision !== undefined
    ? String(p.decision)
    : p.approve !== undefined ? (bool(p.approve) ? "approve" : "reject") : "";
  if (decision !== "approve" && decision !== "reject") return fail("请选择通过或拒绝");
  const c = must("courses", courseId, "课程");
  if (decision === "reject") {
    const reason = text(p.reason ?? p.reject_reason, "拒绝原因", 500);
    setCourseMember(courseId, userId, role, "rejected", { reject_reason: reason, reviewed_by: u.id });
    history(u, userId, courseId, "rejected", reason);
    notify([userId], "课程申请未通过", `你对《${c.name}》的${role === "teacher" ? "授课" : "选课"}申请未通过。原因：${reason}`, "/?view=enrollment&tab=mine");
    if (applicant.status === "pending") {
      const pending = get("SELECT 1 FROM course_members WHERE user_id=? AND status='pending'", [userId]);
      const classPending = get("SELECT 1 FROM class_members WHERE user_id=? AND status='pending'", [userId]);
      if (!pending && !classPending) run("UPDATE users SET status='rejected',updated_at=? WHERE id=?", [now(), userId]);
    }
    return { ok: true, course_id: courseId, user_id: userId, status: "rejected" };
  }
  if (c.archived) fail(`课程《${c.name}》已归档`);
  if (applicant.status === "disabled") fail(`用户 ${applicant.real_name} 已停用`);
  if (applicant.role !== role) fail("申请人的角色已变更，无法通过该申请");

  let classId: string | null = null;
  if (role === "student") {
    const requested = p.class_id !== undefined ? (p.class_id ? String(p.class_id) : null) : m.class_id || null;
    if (bool(p.direct)) classId = null;
    else if (requested) {
      const cl = get(
        "SELECT cl.* FROM classes cl JOIN class_courses cc ON cc.class_id=cl.id WHERE cl.id=? AND cc.course_id=?",
        [requested, courseId],
      );
      if (!cl || cl.archived) fail("所选班级未开设该课程或已归档，请重新选择班级");
      if (u.role !== "admin" && !canTeachClass(u, courseId, requested) && cl!.owner_id !== u.id)
        fail(`无权将学生分配到班级「${cl!.name}」`, 403);
      classId = requested;
    } else {
      const allowed = new Set(teachingClasses(u, courseId).filter((cl) => !cl.archived).map((cl) => cl.id as string));
      classId = suggestClass(userId, courseId, allowed);
    }
    activateUser(userId);
    setCourseMember(courseId, userId, "student", "approved", { class_id: classId, reviewed_by: u.id });
    if (classId) {
      addToClass(classId, userId, u.id);
      run("UPDATE course_members SET class_id=? WHERE course_id=? AND user_id=? AND role='student'", [classId, courseId, userId]);
    }
  } else {
    classId = p.class_id !== undefined ? (p.class_id ? String(p.class_id) : null) : m.class_id || null;
    if (classId && !get("SELECT 1 FROM class_courses WHERE class_id=? AND course_id=?", [classId, courseId]))
      fail("所选班级未开设该课程");
    activateUser(userId);
    setCourseMember(courseId, userId, "teacher", "approved", { class_id: classId, reviewed_by: u.id });
  }
  const className = classId ? get("SELECT name FROM classes WHERE id=?", [classId])?.name || "" : "";
  history(u, userId, courseId, "approved", className ? `已分配至${className}` : "审核通过");
  notify(
    [userId],
    "课程申请已通过",
    `你已${role === "teacher" ? "获得授课权限" : "加入课程"}：《${c.name}》${className ? `，班级：${className}` : ""}`,
    `/?view=course&id=${courseId}`,
  );
  return { ok: true, course_id: courseId, user_id: userId, status: "approved", class_id: classId };
}

function applicationRows(): Row[] {
  return all(
    `SELECT cm.*, c.name AS course_name,c.code AS course_code,c.color,c.archived AS course_archived,
            us.username,us.real_name,us.student_no,us.department,us.major,us.grade,us.student_category,
            us.title,us.phone,us.email,us.class_name AS administrative_class,us.status AS account_status,
            cl.name AS class_name,rv.real_name AS reviewer_name
     FROM course_members cm
     JOIN courses c ON c.id=cm.course_id
     JOIN users us ON us.id=cm.user_id
     LEFT JOIN classes cl ON cl.id=cm.class_id
     LEFT JOIN users rv ON rv.id=cm.reviewed_by
     ORDER BY CASE cm.status WHEN 'pending' THEN 0 ELSE 1 END, cm.updated_at DESC`,
  ).map((r) => ({ ...r, id: `${r.course_id}:${r.user_id}:${r.role}` }));
}

function legacyStudentRows(userId: string): Row[] {
  return all(
    `SELECT DISTINCT c.id AS course_id,c.name AS course_name,c.code AS course_code,c.color,c.archived AS course_archived,
            cl.id AS class_id,cl.name AS class_name,m.joined_at AS created_at,m.joined_at AS updated_at
     FROM class_members m JOIN classes cl ON cl.id=m.class_id
     JOIN class_courses cc ON cc.class_id=cl.id JOIN courses c ON c.id=cc.course_id
     WHERE m.user_id=? AND m.status='active'
       AND NOT EXISTS(SELECT 1 FROM course_members cm WHERE cm.course_id=c.id AND cm.user_id=m.user_id AND cm.role='student')`,
    [userId],
  ).reduce<Row[]>((out, r) => {
    if (!out.some((x) => x.course_id === r.course_id))
      out.push({ ...r, id: `${r.course_id}:${userId}:student`, user_id: userId, role: "student", status: "approved", reason: "通过班级加入", reject_reason: "" });
    return out;
  }, []);
}

function filterApplications(list: Row[], p: Row): Row[] {
  return list.filter((r) => {
    if (p.course_id && r.course_id !== p.course_id) return false;
    if (p.role && p.role !== "all" && r.role !== p.role) return false;
    if (p.department && r.department !== p.department) return false;
    if (p.student_category && r.student_category !== p.student_category) return false;
    return matches(r, p.query, ["course_name", "course_code", "real_name", "username", "student_no", "department", "class_name", "administrative_class", "reason"]);
  });
}

function withCounts(list: Row[], p: Row) {
  const counts: Record<string, number> = { all: list.length, pending: 0, approved: 0, rejected: 0, cancelled: 0, withdrawn: 0 };
  for (const r of list) counts[r.status] = (counts[r.status] || 0) + 1;
  const filtered = p.status && p.status !== "all" ? list.filter((r) => r.status === p.status) : list;
  return { ...paginate(filtered, p), counts };
}

export function courseRoster(courseId: string): Row[] {
  const students = all(
    `SELECT DISTINCT u.id,u.username,u.real_name,u.student_no,u.department,u.major,u.grade,u.status AS account_status
     FROM users u WHERE u.role='student' AND (
       EXISTS(SELECT 1 FROM course_members cm WHERE cm.course_id=? AND cm.user_id=u.id AND cm.role='student' AND cm.status='approved')
       OR (
         EXISTS(SELECT 1 FROM class_members m JOIN class_courses cc ON cc.class_id=m.class_id
                WHERE cc.course_id=? AND m.user_id=u.id AND m.status='active')
         AND NOT EXISTS(SELECT 1 FROM course_members cm WHERE cm.course_id=? AND cm.user_id=u.id AND cm.role='student')
       ))
     ORDER BY u.student_no,u.real_name`,
    [courseId, courseId, courseId],
  );
  return students.map((s) => {
    const classes = studentClassesForCourse(s.id, courseId).map((c) => ({ id: c.id, name: c.name }));
    return { ...s, classes, direct: classes.length === 0 };
  });
}

export function courseStaff(courseId: string): Row[] {
  const c = must("courses", courseId, "课程");
  const rows = all(
    `SELECT DISTINCT u.id,u.username,u.real_name,u.role,u.department,u.title,u.status
     FROM users u WHERE u.id=?
       OR EXISTS(SELECT 1 FROM class_courses cc WHERE cc.course_id=? AND cc.teacher_id=u.id)
       OR EXISTS(SELECT 1 FROM course_members cm WHERE cm.course_id=? AND cm.user_id=u.id AND cm.role='teacher' AND cm.status='approved')`,
    [c.owner_id, courseId, courseId],
  );
  return rows.map((r) => ({ ...r, is_owner: r.id === c.owner_id }));
}

function removeTeacher(u: User, courseId: string, teacherId: string, detail: string) {
  const c = must("courses", courseId, "课程");
  if (c.owner_id === teacherId) fail("课程负责人不能直接退出课程，请先由管理员更换负责人");
  if (!isTeacherAssigned(teacherId, courseId)) fail("该教师未教授此课程", 404);
  run("UPDATE class_courses SET teacher_id=? WHERE course_id=? AND teacher_id=?", [c.owner_id, courseId, teacherId]);
  setCourseMember(courseId, teacherId, "teacher", "withdrawn", { class_id: null, reviewed_by: u.id });
  history(u, teacherId, courseId, "withdrawn", detail);
}

export function registerAccount(p: Row): Row {
  if (process.env.REGISTRATION_OPEN?.trim() === "0") fail("系统暂不开放注册，如需账号请联系管理员", 503);
  const role = p.role === undefined ? "student" : p.role;
  if (role !== "student" && role !== "teacher") return fail("仅支持注册学生或教师账号", 403);
  const studentNo = text(p.student_no ?? p.employee_no ?? p.studentNo, role === "teacher" ? "工号" : "学号", 64);
  const username = text(p.username || studentNo, "用户名", 64);
  checkUsername(username);
  const password = checkPassword(p.password);
  const confirmation = p.confirm_password ?? p.confirm;
  if (typeof confirmation !== "string" || confirmation !== password) fail("两次输入的密码不一致");
  const profile = profileFields({
    real_name: text(p.real_name, "真实姓名", 80),
    student_no: studentNo,
    department: text(p.department, "院系", 200),
    phone: p.phone ?? "",
    email: p.email ?? "",
    ...(role === "student"
      ? {
          major: text(p.major, "专业", 120),
          grade: text(p.grade, "年级", 64),
          student_category: text(p.student_category, "学生类别", 40),
          class_name: text(p.class_name, "行政班级", 120),
        }
      : { title: text(p.title, "教师职称", 64), major: p.major ?? "" }),
  });
  if (profile.real_name.length < 2) fail("真实姓名至少需要 2 个字符");
  if (role === "student") {
    text(profile.phone, "手机号", 32);
    text(profile.email, "邮箱", 200);
    if (!/^\d{4}$/.test(profile.grade)) fail("年级请填写 4 位入学年份，例如 2026");
  } else if (!profile.phone && !profile.email) fail("请填写手机号或邮箱");

  const selections: Row[] = [];
  if (p.courses !== undefined) {
    if (!Array.isArray(p.courses)) fail("课程列表格式不正确");
    for (const item of p.courses) {
      if (typeof item === "string") selections.push({ course_id: item });
      else if (item && typeof item === "object") selections.push({ course_id: item.course_id || item.id, class_id: item.class_id || null });
      else fail("课程列表格式不正确");
    }
  }
  for (const id of ids(role === "teacher" ? p.teach_course_ids ?? p.course_ids : p.course_ids, "课程列表")) {
    if (!selections.some((s) => s.course_id === id)) selections.push({ course_id: id });
  }
  if (selections.length > 80) fail("一次最多选择 80 门课程");
  const invite = text(p.invite_code, "邀请码", 40, true);
  if (role === "teacher" && invite) fail("只有学生可以使用班级邀请码");
  if (!selections.length && !invite)
    fail(role === "teacher" ? "请至少选择 1 门授课课程" : "请至少选择 1 门课程或填写班级邀请码");

  const passwordHash = hashPassword(password);
  return tx(() => {
    checkIdentity(username, studentNo);
    checkEmail(profile.email);
    const id = uid("u");
    const at = now();
    insert("users", {
      id, username, password_hash: passwordHash, role, ...profile,
      status: "pending", created_at: at, updated_at: at, last_login_at: at,
    });
    const user = userById(id)!;
    const seen = new Set<string>();
    for (const s of selections) {
      if (seen.has(s.course_id)) continue;
      seen.add(s.course_id);
      submitApplication(user, { ...s, reason: p.reason || "注册时提交" });
    }
    let joined: Row | null = null;
    if (invite) {
      const c = get("SELECT * FROM classes WHERE upper(invite_code)=?", [invite.toUpperCase()]);
      if (!c || c.archived) return fail("邀请码无效或班级已归档", 404);
      if (!hasSeat(c.id, id)) return fail(`班级「${c.name}」人数已满`, 409);
      run("INSERT INTO class_members(class_id,user_id,status,joined_at) VALUES (?,?,'pending',?)", [c.id, id, at]);
      notify([c.owner_id], "新的入班申请", `${user.real_name} 申请加入${c.name}`, `/?view=classes&id=${c.id}&tab=pending`);
      joined = { status: "pending", class: { id: c.id, name: c.name } };
    }
    audit(user, "auth.register", "user", id, { username, role, courses: [...seen] });
    notify(
      [id],
      "注册成功，等待审核",
      role === "teacher" ? "管理员审核通过后即可开始授课。" : "任课教师或管理员审核通过后即可开始学习。",
      "/?view=enrollment&tab=mine",
    );
    return {
      user,
      ...(joined ? { joined } : {}),
      detail: role === "teacher" ? "注册成功，请等待管理员审核。" : "注册成功，请等待课程审核。",
    };
  });
}

export function registrationCatalog(): Row {
  const courses = all("SELECT * FROM courses WHERE archived=0 ORDER BY created_at,name").map((c) => ({
    ...publicCourse(c),
    classes: publicClasses(c.id),
  }));
  const departments = uniq([
    ...all("SELECT DISTINCT department FROM courses WHERE archived=0 AND department<>''").map((r) => r.department as string),
  ]);
  return { courses, departments, open: process.env.REGISTRATION_OPEN?.trim() !== "0" };
}

export const enrollmentHandlers: Handlers = {
  "enrollment.catalog": (u, p) => {
    const accessible = new Set(accessibleCourses(u).map((c) => c.id));
    const courses = all("SELECT * FROM courses WHERE archived=0 ORDER BY created_at,name");
    const mine = all("SELECT * FROM course_members WHERE user_id=? AND role=?", [u.id, u.role]);
    const list: Row[] = courses.map((c) => {
      const m = mine.find((x) => x.course_id === c.id);
      const enrolled = accessible.has(c.id);
      const classes = publicClasses(c.id, u.id);
      return {
        ...publicCourse(c),
        classes,
        enrolled,
        membership_status: enrolled && u.role !== "admin" ? "approved" : m?.status || "none",
        reject_reason: m?.status === "rejected" ? m.reject_reason : "",
        available_classes: classes.filter((cl) => !cl.full).length,
      };
    });
    const filtered = list.filter((c: Row) => {
      if (p.course_id && c.id !== p.course_id) return false;
      if (p.department && c.department !== p.department) return false;
      if (p.term && c.term !== p.term && !c.classes.some((cl: Row) => cl.term === p.term)) return false;
      const type = p.course_type || p.enrollment;
      if (type && c.course_type !== type) return false;
      if (p.status && p.status !== "all") {
        if (p.status === "available") {
          if (c.enrolled || c.membership_status === "pending") return false;
          if (u.role === "student" && !c.enrollment_open) return false;
        } else if (c.membership_status !== p.status) return false;
      }
      return matches({ ...c, teacher_names: c.teachers.join(" ") }, p.query, ["name", "code", "description", "department", "teacher_name", "teacher_names", "textbook"]);
    });
    if (p.sort === "name") filtered.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    if (p.sort === "credits") filtered.sort((a, b) => Number(b.credits) - Number(a.credits));
    if (p.sort === "recent") {
      const created = new Map(courses.map((c) => [c.id, c.created_at]));
      filtered.sort((a, b) => String(created.get(b.id)).localeCompare(String(created.get(a.id))));
    }
    return {
      ...paginate(filtered, p, 9),
      filters: {
        departments: uniq(list.map((c) => c.department).filter(Boolean)),
        terms: uniq(list.flatMap((c) => [c.term, ...c.classes.map((cl: Row) => cl.term)]).filter(Boolean)),
      },
    };
  },

  "enrollment.apply": (u, p) => tx(() => {
    const record = submitApplication(u, p);
    if (u.status === "rejected") run("UPDATE users SET status='pending',updated_at=? WHERE id=? AND status='rejected'", [now(), u.id]);
    return { ok: true, status: record.status, application: record };
  }),

  "enrollment.cancel": (u, p) => tx(() => {
    const role = applicantRole(u);
    const c = must("courses", p.course_id, "课程");
    const m = get("SELECT * FROM course_members WHERE course_id=? AND user_id=? AND role=?", [c.id, u.id, role]);
    if (!m || m.status !== "pending") return fail("没有可取消的待审核申请", 404);
    setCourseMember(c.id, u.id, role, "cancelled");
    history(u, u.id, c.id, "cancelled", "申请人取消了申请");
    return { ok: true, status: "cancelled" };
  }),

  "enrollment.withdraw": (u, p) => tx(() => {
    const role = applicantRole(u);
    const c = must("courses", p.course_id, "课程");
    const reason = text(p.reason, "退出原因", 500, true);
    if (role === "student") withdrawCourse(u.id, c.id, u, reason || "学生主动退课");
    else removeTeacher(u, c.id, u.id, reason || "教师主动退出授课");
    notify(
      role === "teacher" ? reviewers(c.id, "teacher") : reviewers(c.id, "student"),
      role === "teacher" ? "教师退出授课" : "学生退课",
      `${u.real_name} 已退出《${c.name}》${reason ? `。原因：${reason}` : ""}`,
      `/?view=enrollment&course=${c.id}&tab=members`,
    );
    return { ok: true, status: "withdrawn" };
  }),

  "enrollment.mine": (u, p) => {
    let list = applicationRows().filter((r) => r.user_id === u.id);
    if (u.role === "student") list = [...list, ...legacyStudentRows(u.id)];
    if (u.role === "teacher") {
      for (const c of all("SELECT * FROM courses WHERE owner_id=?", [u.id])) {
        if (!list.some((r) => r.course_id === c.id && r.role === "teacher"))
          list.push({
            id: `${c.id}:${u.id}:teacher`, course_id: c.id, user_id: u.id, role: "teacher", status: "approved",
            course_name: c.name, course_code: c.code, color: c.color, course_archived: c.archived,
            reason: "课程负责人", reject_reason: "", created_at: c.created_at, updated_at: c.created_at, is_owner: true,
          });
      }
      for (const r of list) {
        if (r.role === "teacher" && get("SELECT owner_id FROM courses WHERE id=?", [r.course_id])?.owner_id === u.id) r.is_owner = true;
      }
    }
    const classes = u.role === "student"
      ? all(
          `SELECT c.id,c.name,c.term,c.archived,m.status,m.joined_at,us.real_name AS owner_name
           FROM class_members m JOIN classes c ON c.id=m.class_id LEFT JOIN users us ON us.id=c.owner_id
           WHERE m.user_id=? ORDER BY m.joined_at DESC`,
          [u.id],
        ).map((c) => {
          if (c.status !== "rejected") return c;
          const logs = all(
            "SELECT detail FROM audit_logs WHERE action='classes.reject' AND target_id=? ORDER BY created_at DESC,rowid DESC",
            [c.id],
          );
          const found = logs.map((l) => parse<Row>(l.detail, {})).find((d) => d.user_id === u.id);
          return { ...c, reject_reason: found?.reason || "" };
        })
      : [];
    return { ...withCounts(filterApplications(list, p), p), classes, account_status: safeUser(u.id).status };
  },

  "enrollment.history": (u, p) => {
    const target = p.user_id ? String(p.user_id) : u.id;
    if (target !== u.id && u.role !== "admin") {
      requireStaff(u);
      if (!p.course_id || !canManageCourse(u, String(p.course_id))) fail("无权查看该用户的申请记录", 403);
    }
    const logs = all("SELECT * FROM audit_logs WHERE target_type='enrollment' ORDER BY created_at DESC,rowid DESC")
      .map((l): Row => ({ ...l, data: parse<Row>(l.detail, {}) }))
      .filter((l) => l.data.user_id === target && (!p.course_id || l.data.course_id === p.course_id));
    // Teachers reviewing a student should not see that student's teacher applications.
    const visible = target === u.id || u.role === "admin"
      ? logs
      : logs.filter(() => get("SELECT role FROM users WHERE id=?", [target])?.role === "student");
    return paginate(
      visible.map((l) => ({
        id: l.id, course_id: l.data.course_id, course_name: l.data.course_name,
        status: l.data.status, detail: l.data.detail, actor_name: l.data.actor_name || userName(l.actor_id),
        created_at: l.created_at,
      })),
      p,
      20,
    );
  },

  "enrollment.reviewList": (u, p) => {
    requireStaff(u);
    let list = applicationRows();
    if (u.role === "admin") {
      // By default administrators see both; callers may filter by role.
    } else {
      list = list.filter((r) => r.role === "student" && canManageCourse(u, r.course_id));
    }
    list = list.filter((r) => {
      const applicant = get("SELECT role FROM users WHERE id=?", [r.user_id]);
      return applicant?.role === r.role;
    });
    const result = withCounts(filterApplications(list, p), p);
    const courses = accessibleCourses(u).map((c) => ({ id: c.id, name: c.name }));
    return {
      ...result,
      items: result.items.map((r) => ({
        ...r,
        classes: publicClasses(r.course_id, r.user_id).filter(
          (cl) => u.role === "admin" || canTeachClass(u, r.course_id, cl.id) ||
            get("SELECT owner_id FROM classes WHERE id=?", [cl.id])?.owner_id === u.id,
        ),
      })),
      courses,
    };
  },

  "enrollment.review": (u, p) => tx(() => reviewOne(u, p)),

  "enrollment.batchReview": (u, p) => tx(() => {
    requireStaff(u);
    if (!Array.isArray(p.items) || !p.items.length) return fail("请选择要审核的申请");
    if (p.items.length > 300) return fail("单次最多审核 300 条申请");
    const initiallyPending = new Set<string>();
    for (const item of p.items) {
      if (item && typeof item === "object" && get(
        "SELECT 1 FROM course_members WHERE course_id=? AND user_id=? AND status='pending'",
        [String(item.course_id || ""), String(item.user_id || "")],
      )) initiallyPending.add(`${item.course_id}:${item.user_id}`);
    }
    const results = p.items.map((item: Row) => {
      if (!item || typeof item !== "object") return fail("审核列表格式不正确");
      const approving = p.decision === "approve" || (p.decision === undefined && p.approve !== undefined && bool(p.approve));
      if (approving) {
        const current = get(
          "SELECT status,role,reviewed_by FROM course_members WHERE course_id=? AND user_id=? AND role=?",
          [String(item.course_id || ""), String(item.user_id || ""), String(item.role || get("SELECT role FROM users WHERE id=?", [String(item.user_id || "")])?.role || "")],
        );
        const key = `${item.course_id}:${item.user_id}`;
        if (current?.status === "approved" && initiallyPending.has(key)) {
          reviewPermission(u, { course_id: item.course_id, user_id: item.user_id, role: current.role });
          return { ok: true, course_id: item.course_id, user_id: item.user_id, status: "approved" };
        }
      }
      return reviewOne(u, {
        course_id: item.course_id,
        user_id: item.user_id,
        role: item.role,
        decision: p.decision,
        approve: p.approve,
        reason: p.reason,
        ...(p.class_id !== undefined ? { class_id: p.class_id } : {}),
        ...(p.direct !== undefined ? { direct: p.direct } : {}),
      });
    });
    return { ok: true, count: results.length, results };
  }),

  "enrollment.members": (u, p) => {
    requireStaff(u);
    const c = must("courses", p.course_id, "课程");
    if (u.role !== "admin" && !canManageCourse(u, c.id)) fail("无权查看该课程成员", 403);
    let students = courseRoster(c.id);
    if (u.role !== "admin" && c.owner_id !== u.id) {
      const co = get("SELECT * FROM course_members WHERE course_id=? AND user_id=? AND role='teacher' AND status='approved'", [c.id, u.id]);
      if (!co || co.class_id) {
        const allowed = new Set(teachingClasses(u, c.id).map((cl) => cl.id));
        students = students.filter((s) => s.classes.some((cl: Row) => allowed.has(cl.id)));
      }
    }
    students = students.filter((s) => matches(s, p.query, ["real_name", "username", "student_no", "department", "major"]));
    return {
      ...paginate(students, p, 20),
      course: { id: c.id, name: c.name, owner_id: c.owner_id },
      teachers: courseStaff(c.id),
      classes: teachingClasses(u, c.id).filter((cl) => !cl.archived).map((cl) => ({
        id: cl.id, name: cl.name, capacity: cl.capacity, student_count: classCount(cl.id),
      })),
    };
  },

  "enrollment.assignClass": (u, p) => tx(() => {
    requireStaff(u);
    const c = must("courses", p.course_id, "课程");
    if (!canManageCourse(u, c.id)) fail("无权管理该课程", 403);
    const classId = text(p.class_id, "班级");
    if (!canTeachClass(u, c.id, classId)) fail("无权向所选班级分配学生", 403);
    const users = p.user_ids !== undefined ? ids(p.user_ids, "学生列表") : [text(p.user_id, "学生")];
    if (!users.length) return fail("请选择学生");
    for (const id of users) {
      if (!isStudentEnrolled(id, c.id)) fail("只能分配已加入课程的学生");
      addToClass(classId, id, u.id);
      run("UPDATE course_members SET class_id=?,updated_at=? WHERE course_id=? AND user_id=? AND role='student'", [classId, now(), c.id, id]);
      notify([id], "已分配教学班", `你在《${c.name}》中已被分配到${get("SELECT name FROM classes WHERE id=?", [classId])?.name}`, `/?view=classes&id=${classId}`);
      history(u, id, c.id, "approved", `分配至${get("SELECT name FROM classes WHERE id=?", [classId])?.name}`);
    }
    return { ok: true, count: users.length };
  }),

  "enrollment.remove": (u, p) => tx(() => {
    requireStaff(u);
    const c = must("courses", p.course_id, "课程");
    const userId = text(p.user_id, "用户");
    const role = p.role === "teacher" ? "teacher" : "student";
    const reason = text(p.reason, "移除原因", 500);
    if (role === "teacher") {
      if (u.role !== "admin") fail("只有管理员可以移除授课教师", 403);
      removeTeacher(u, c.id, userId, reason);
    } else {
      if (!canManageCourse(u, c.id)) fail("无权管理该课程", 403);
      if (u.role !== "admin" && c.owner_id !== u.id) {
        const co = get("SELECT 1 FROM course_members WHERE course_id=? AND user_id=? AND role='teacher' AND status='approved' AND (class_id IS NULL OR class_id='')", [c.id, u.id]);
        const allowed = new Set(teachingClasses(u, c.id).map((cl) => cl.id));
        if (!co && !studentClassesForCourse(userId, c.id).some((cl) => allowed.has(cl.id)))
          fail("无权移除该学生", 403);
      }
      withdrawCourse(userId, c.id, u, reason);
    }
    notify([userId], "课程成员变更", `你已被移出《${c.name}》。原因：${reason}`, "/?view=enrollment&tab=mine");
    return { ok: true, status: "withdrawn" };
  }),

  "enrollment.transfer": (u, p) => tx(() => {
    const from = classManage(u, text(p.class_id, "班级"));
    const to = classManage(u, text(p.target_class_id, "目标班级"));
    if (from.id === to.id) return fail("请选择不同的目标班级");
    const users = p.user_ids !== undefined ? ids(p.user_ids, "学生列表") : [text(p.user_id, "学生")];
    if (!users.length) return fail("请选择要转班的学生");
    if (users.length > 300) return fail("单次最多转移 300 名学生");
    for (const id of users) {
      const m = get("SELECT * FROM class_members WHERE class_id=? AND user_id=?", [from.id, id]);
      if (!m || m.status !== "active") fail("所选学生不在原班级中");
      // Add to the destination first so shared courses remain continuously enrolled.
      addToClass(to.id, id, u.id);
      run("DELETE FROM class_members WHERE class_id=? AND user_id=?", [from.id, id]);
      for (const cc of all("SELECT course_id FROM class_courses WHERE class_id=?", [from.id])) {
        reconcileCourse(id, cc.course_id, from.id, u.id, `从「${from.name}」转入「${to.name}」`);
      }
      notify([id], "班级已变更", `你已从「${from.name}」转入「${to.name}」`, `/?view=classes&id=${to.id}`);
    }
    audit(u, "classes.transfer", "class", from.id, { name: from.name, target_class_id: to.id, target_name: to.name, user_ids: users });
    return { ok: true, count: users.length };
  }),

  "enrollment.archived": (u) => {
    requireStaff(u);
    const courses = all("SELECT * FROM courses WHERE archived=1 ORDER BY created_at DESC")
      .filter((c) => u.role === "admin" || c.owner_id === u.id)
      .map((c) => ({ ...publicCourse(c), archived: 1, owner_id: c.owner_id, ...courseInfo(c) }));
    const classes = accessibleClasses(u, true).filter((c) => c.archived).map((c) => ({
      id: c.id, name: c.name, term: c.term, grade: c.grade, major: c.major,
      owner_id: c.owner_id, owner_name: userName(c.owner_id), student_count: classCount(c.id),
      can_manage: u.role === "admin" || c.owner_id === u.id,
    }));
    return { courses, classes };
  },

  "enrollment.findStudents": (u, p) => {
    requireStaff(u);
    if (p.class_id) classManage(u, String(p.class_id));
    const query = text(p.query, "搜索内容", 100, true);
    if (!query) return { items: [] };
    const rows = all(
      `SELECT id,username,real_name,student_no,department,major,grade,class_name FROM users
       WHERE role='student' AND status<>'disabled' ORDER BY student_no,real_name`,
    ).filter((s) => matches(s, query, ["username", "real_name", "student_no", "class_name"]));
    return {
      items: rows.slice(0, 30).map((s) => ({
        ...s,
        joined: p.class_id
          ? Boolean(get("SELECT 1 FROM class_members WHERE class_id=? AND user_id=? AND status='active'", [String(p.class_id), s.id]))
          : false,
      })),
    };
  },
};
