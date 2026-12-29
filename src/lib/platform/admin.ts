import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { all, fail, get, insert, now, parse, run, tx, uid, update, type Row } from "../core/db";
import { hashPassword, hashPasswordAsync, notify, userById, verifyPassword, type User } from "../core/access";
import { absolutePath } from "./files";
import { classHandlers, courseHandlers, setCourseStaff } from "./courses";
import {
  activateUser, addToClass, audit, checkEmail, checkIdentity, checkPassword, checkUsername,
  classCount, courseInfo, history, isStudentEnrolled, matches, paginate, profileFields, removeFromClass,
  requireAdmin, safeUser, setCourseMember, USER_FIELDS, withdrawCourse,
} from "./membership";
import { bool, classView, ids, must, text, type Handlers } from "./util";

const ROLES = ["student", "teacher", "admin"];
const ROLE_NAMES: Record<string, string> = { 学生: "student", 教师: "teacher", 管理员: "admin", student: "student", teacher: "teacher", admin: "admin" };

function targetId(p: Row): string {
  return text(p.user_id ?? p.id, "用户");
}

function tableExists(name: string): boolean {
  return Boolean(get("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", [name]));
}
const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;

function invalidateSessions(id: string) {
  run("UPDATE users SET session_version=session_version+1,updated_at=? WHERE id=?", [now(), id]);
  if (tableExists("agent_mcp_tokens")) run("DELETE FROM agent_mcp_tokens WHERE user_id=?", [id]);
}

function protect(u: User, target: Row, operation: "delete" | "disable" | "demote") {
  const verb = operation === "delete" ? "删除" : operation === "disable" ? "停用" : "更改";
  if (target.id === u.id) fail(`不能${verb}当前登录的管理员账号${operation === "demote" ? "的角色" : ""}`);
  if (target.role === "admin" && target.status === "active") {
    const others = get("SELECT COUNT(*) n FROM users WHERE role='admin' AND status='active' AND id<>?", [target.id])!.n;
    if (!Number(others)) fail("必须保留至少一个启用的管理员账号");
  }
}

function createUser(u: User, p: Row): Row {
  const username = text(p.username || p.student_no, "用户名", 64);
  checkUsername(username);
  const role = ROLE_NAMES[String(p.role || "student")];
  if (!role) return fail("用户角色不正确");
  const password = checkPassword(p.password);
  if (p.confirm_password !== undefined && p.confirm_password !== password) fail("两次输入的密码不一致");
  const profile = profileFields({ ...p, real_name: text(p.real_name, "姓名", 80) });
  checkIdentity(username, profile.student_no || "");
  checkEmail(profile.email);
  const status = p.status === undefined ? "active" : String(p.status);
  if (!["active", "pending", "disabled"].includes(status)) fail("账号状态不正确");
  const id = uid("u");
  const at = now();
  insert("users", {
    id, username, password_hash: typeof p.password_hash === "string" && p.password_hash.includes(":") ? p.password_hash : hashPassword(password), role,
    student_no: "", department: "", ...profile,
    status, created_at: at, updated_at: at,
  });
  if (status === "disabled")
    run("INSERT OR REPLACE INTO platform_meta(key,value) VALUES (?,?)", [`disabled_previous:${id}`, "active"]);
  if (status === "active") {
    for (const classId of ids(p.class_ids, "班级列表")) addToClass(classId, id, u.id);
    for (const courseId of ids(p.course_ids, "课程列表")) addCourseMembership(u, id, courseId, null);
  } else if (ids(p.class_ids).length || ids(p.course_ids).length) {
    fail("只有启用的账号可以直接分配课程或班级");
  }
  audit(u, "admin.createUser", "user", id, { username, real_name: profile.real_name, role });
  return safeUser(id);
}

function addCourseMembership(u: User, userId: string, courseId: string, classId: string | null) {
  const user = safeUser(userId);
  const c = must("courses", courseId, "课程");
  if (c.archived) fail(`课程《${c.name}》已归档`);
  if (user.status === "disabled") fail("该用户已停用");
  if (user.role === "admin") fail("管理员无需加入课程");
  if (classId && !get("SELECT 1 FROM class_courses WHERE class_id=? AND course_id=?", [classId, courseId]))
    fail("所选班级未开设该课程");
  activateUser(userId);
  if (user.role === "student") {
    setCourseMember(courseId, userId, "student", "approved", { class_id: classId, reviewed_by: u.id });
    if (classId) addToClass(classId, userId, u.id);
  } else {
    setCourseMember(courseId, userId, "teacher", "approved", { class_id: classId, reviewed_by: u.id });
  }
  history(u, userId, courseId, "approved", "管理员直接添加");
  notify([userId], "课程成员变更", `管理员已将你加入《${c.name}》`, `/?view=course&id=${courseId}`);
}

function successor(u: User, target: Row, requested?: unknown): Row {
  const id = requested ? String(requested) : u.id;
  const s = safeUser(id);
  if (s.id === target.id) fail("不能将数据交接给被操作用户本人");
  if (!["teacher", "admin"].includes(s.role) || s.status !== "active") fail("交接对象必须是启用的教师或管理员");
  return s;
}

function transferTeaching(target: Row, to: Row) {
  run("UPDATE courses SET owner_id=? WHERE owner_id=?", [to.id, target.id]);
  run("UPDATE classes SET owner_id=? WHERE owner_id=?", [to.id, target.id]);
  run("UPDATE class_courses SET teacher_id=? WHERE teacher_id=?", [to.id, target.id]);
  run("UPDATE homework SET teacher_id=? WHERE teacher_id=?", [to.id, target.id]);
  if (target.role !== "student") {
    run("UPDATE assessments SET created_by=? WHERE created_by=?", [to.id, target.id]);
    run("UPDATE questions SET created_by=? WHERE created_by=?", [to.id, target.id]);
    run("UPDATE files SET owner_id=? WHERE owner_id=? AND kind='course'", [to.id, target.id]);
  }
}

function changeRole(u: User, target: Row, role: string, transferTo?: unknown) {
  if (!ROLES.includes(role)) fail("用户角色不正确");
  if (target.role === role) return;
  if (target.role === "admin") protect(u, target, "demote");
  else if (target.id === u.id) fail("不能更改当前登录账号的角色");

  if (target.role === "student") {
    run("DELETE FROM class_members WHERE user_id=?", [target.id]);
    run("DELETE FROM course_members WHERE user_id=?", [target.id]);
  } else if (role === "student") {
    const to = successor(u, target, transferTo);
    transferTeaching(target, to);
    run("DELETE FROM course_members WHERE user_id=?", [target.id]);
  } else if (target.role === "teacher" && role === "admin") {
    // Administrators already have access to every course and class.
    run("DELETE FROM course_members WHERE user_id=? AND status<>'approved'", [target.id]);
  }
  run("UPDATE users SET role=?,status=CASE WHEN status IN ('pending','rejected') THEN 'active' ELSE status END,updated_at=? WHERE id=?", [
    role, now(), target.id,
  ]);
  invalidateSessions(target.id);
  audit(u, "admin.changeRole", "user", target.id, { username: target.username, from: target.role, to: role });
  notify([target.id], "账号角色已变更", `你的账号角色已变更为${({ student: "学生", teacher: "教师", admin: "管理员" } as Row)[role]}，请重新登录。`);
}

function setStatus(u: User, target: Row, status: string) {
  if (!["active", "disabled", "pending"].includes(status)) fail("账号状态不正确");
  if (target.status === status) return;
  if (status === "disabled") {
    protect(u, target, "disable");
    run("INSERT OR REPLACE INTO platform_meta(key,value) VALUES (?,?)", [`disabled_previous:${target.id}`, target.status]);
    update("users", target.id, { status: "disabled", updated_at: now() });
    invalidateSessions(target.id);
  } else {
    if (target.id === u.id) fail("不能更改当前登录账号的状态");
    if (target.role === "admin" && status !== "active") protect(u, target, "disable");
    let next = status;
    if (target.status === "disabled" && status === "active") {
      const previous = get("SELECT value FROM platform_meta WHERE key=?", [`disabled_previous:${target.id}`])?.value;
      if (previous === "pending" || previous === "rejected") next = previous;
    }
    update("users", target.id, { status: next, updated_at: now() });
    run("DELETE FROM platform_meta WHERE key=?", [`disabled_previous:${target.id}`]);
    if (target.status === "disabled" || status === "pending") invalidateSessions(target.id);
    if (next === "active" && ["pending", "rejected"].includes(target.status))
      notify([target.id], "账号已启用", "管理员已审核通过你的账号。", "/?view=enrollment");
  }
  audit(u, status === "disabled" ? "admin.disableUser" : "admin.setUserStatus", "user", target.id, {
    username: target.username, from: target.status, to: safeUser(target.id).status,
  });
}

function deleteUser(u: User, target: Row, transferTo?: unknown): Row[] {
  protect(u, target, "delete");
  const id = target.id as string;
  const to = successor(u, target, transferTo);
  transferTeaching(target, to);

  // Preserve shared announcements by transferring authorship.
  run("UPDATE announcements SET author_id=? WHERE author_id=?", [to.id, id]);

  // Remove student-created practice assessments.
  if (target.role === "student") {
    for (const a of all("SELECT id FROM assessments WHERE created_by=?", [id])) {
      run("DELETE FROM attempts WHERE assessment_id=?", [a.id]);
      run("DELETE FROM assessment_classes WHERE assessment_id=?", [a.id]);
      run("DELETE FROM assessments WHERE id=?", [a.id]);
    }
  }

  // Delete discussions and their replies.
  const discussions = all("SELECT id FROM discussions WHERE user_id=?", [id]);
  for (const d of discussions) run("DELETE FROM discussions WHERE parent_id=?", [d.id]);
  run("DELETE FROM discussions WHERE user_id=?", [id]);

  const files = all("SELECT * FROM files WHERE owner_id=?", [id]);
  for (const f of files) {
    run("DELETE FROM chunks WHERE file_id=?", [f.id]);
    run("DELETE FROM reading WHERE file_id=?", [f.id]);
    run("UPDATE notes SET file_id=NULL WHERE file_id=?", [f.id]);
    run("DELETE FROM files WHERE id=?", [f.id]);
  }

  run("DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE user_id=?)", [id]);
  if (tableExists("agent_runs")) {
    if (tableExists("agent_browser_frames"))
      run("DELETE FROM agent_browser_frames WHERE page_id IN (SELECT id FROM web_pages WHERE user_id=?)", [id]);
    run("DELETE FROM agent_runs WHERE user_id=? OR conversation_id IN (SELECT id FROM conversations WHERE user_id=?)", [id, id]);
  }
  run("DELETE FROM grade_appeals WHERE user_id=?", [id]);
  run(
    `DELETE FROM grading_history WHERE record_id IN (
       SELECT id FROM submissions WHERE user_id=? UNION SELECT id FROM attempts WHERE user_id=?)`,
    [id, id],
  );

  const personal = [
    "class_members", "course_members", "submissions", "attempts", "wrong_questions", "notes", "reading",
    "notifications", "events", "conversations", "memories", "flashcards", "activity", "web_pages", "agent_mcp_tokens",
  ];
  for (const table of personal) if (tableExists(table)) run(`DELETE FROM ${quote(table)} WHERE user_id=?`, [id]);

  // Clean additional tables introduced by other modules.
  const tables = all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
  for (const { name } of tables) {
    if (name === "users" || name === "audit_logs") continue;
    const cols = all(`PRAGMA table_info(${quote(name)})`);
    for (const col of cols) {
      const c = String(col.name);
      if (["user_id", "student_id"].includes(c)) {
        run(`DELETE FROM ${quote(name)} WHERE ${quote(c)}=?`, [id]);
      } else if (["graded_by", "reviewed_by", "released_by", "handled_by", "created_by", "actor_id"].includes(c)) {
        if (col.notnull) run(`UPDATE ${quote(name)} SET ${quote(c)}=? WHERE ${quote(c)}=?`, [to.id, id]);
        else run(`UPDATE ${quote(name)} SET ${quote(c)}=NULL WHERE ${quote(c)}=?`, [id]);
      } else if (["owner_id", "teacher_id", "author_id"].includes(c)) {
        run(`UPDATE ${quote(name)} SET ${quote(c)}=? WHERE ${quote(c)}=?`, [to.id, id]);
      }
    }
  }

  if (tableExists("wrong_question_links")) {
    const cols = all("PRAGMA table_info(wrong_question_links)").map((c) => c.name);
    if (cols.includes("record_id"))
      run("DELETE FROM wrong_question_links WHERE record_id NOT IN (SELECT id FROM submissions UNION SELECT id FROM attempts)");
  }

  for (const m of all("SELECT key FROM platform_meta WHERE instr(key,?)>0", [id])) {
    const parts = String(m.key).split(":");
    if (parts.includes(id)) run("DELETE FROM platform_meta WHERE key=?", [m.key]);
  }

  run("DELETE FROM users WHERE id=?", [id]);
  audit(u, "admin.deleteUser", "user", id, {
    username: target.username, real_name: target.real_name, role: target.role, transferred_to: to.id,
  });
  return files;
}

function removePhysicalFiles(files: Row[]) {
  for (const f of files) {
    if (get("SELECT id FROM files WHERE path=?", [f.path])) continue;
    if (!/^private\/(uploads|exports|generated)\//.test(String(f.path))) continue;
    try {
      const abs = absolutePath(f);
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
    } catch {}
  }
}

function filteredUsers(p: Row): Row[] {
  let list = all(
    `SELECT ${USER_FIELDS.split(",").map((f) => `u.${f}`).join(",")},
       (SELECT COUNT(*) FROM class_members m WHERE m.user_id=u.id AND m.status='active') AS class_count,
       (SELECT COUNT(*) FROM course_members cm WHERE cm.user_id=u.id AND cm.status='approved') AS membership_count
     FROM users u`,
  );
  list = list.filter((r) => {
    if (p.role && p.role !== "all" && r.role !== p.role) return false;
    if (p.status && p.status !== "all" && r.status !== p.status) return false;
    if (p.department && r.department !== p.department) return false;
    if (p.grade && r.grade !== p.grade) return false;
    if (p.major && r.major !== p.major) return false;
    if (p.student_category && r.student_category !== p.student_category) return false;
    if (p.class_id && !get("SELECT 1 FROM class_members WHERE class_id=? AND user_id=? AND status='active'", [String(p.class_id), r.id]))
      return false;
    if (p.course_id) {
      const cid = String(p.course_id);
      const found = get(
        `SELECT 1 FROM courses c WHERE c.id=? AND (
           c.owner_id=?
           OR EXISTS(SELECT 1 FROM class_courses cc WHERE cc.course_id=c.id AND cc.teacher_id=?)
           OR EXISTS(SELECT 1 FROM course_members cm WHERE cm.course_id=c.id AND cm.user_id=? AND cm.status='approved')
           OR (?='student' AND EXISTS(SELECT 1 FROM class_members m JOIN class_courses cc ON cc.class_id=m.class_id
                WHERE cc.course_id=c.id AND m.user_id=? AND m.status='active')
               AND NOT EXISTS(SELECT 1 FROM course_members x WHERE x.course_id=c.id AND x.user_id=? AND x.role='student')))`,
        [cid, r.id, r.id, r.id, r.role, r.id, r.id],
      );
      if (!found) return false;
    }
    return matches(r, p.query, ["username", "real_name", "student_no", "department", "major", "email", "phone", "class_name", "title"]);
  });
  const sortable = ["created_at", "updated_at", "last_login_at", "username", "real_name", "student_no", "role", "status", "department", "grade"];
  const sort = p.sort ? String(p.sort) : "created_at";
  if (!sortable.includes(sort)) fail("排序字段不正确");
  const direction = p.order === "desc" ? -1 : 1;
  list.sort((a, b) => {
    const cmp = String(a[sort] ?? "").localeCompare(String(b[sort] ?? ""), "zh-CN", { numeric: true });
    return cmp ? cmp * direction : String(a.username).localeCompare(String(b.username));
  });
  return list;
}

const EXPORT_COLUMNS: [string, string][] = [
  ["username", "用户名"], ["real_name", "姓名"], ["role", "角色"], ["student_no", "学号或工号"],
  ["department", "院系"], ["major", "专业"], ["grade", "年级"], ["student_category", "学生类别"],
  ["class_name", "行政班级"], ["title", "职称"], ["phone", "手机号"], ["email", "邮箱"], ["status", "状态"],
];

function csvCell(value: unknown): string {
  let s = value == null ? "" : String(value);
  if (/^[\s]*[=+@-]/.test(s) && !/^\+?\d+$/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}

export function parseCSV(input: string): string[][] {
  const s = input.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((x) => x !== "")) rows.push(row);
      row = []; cell = "";
    } else cell += c;
  }
  if (quoted) fail("CSV 文件中的引号未闭合");
  row.push(cell);
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}

function importRows(p: Row): Row[] {
  if (p.users !== undefined) {
    if (!Array.isArray(p.users)) return fail("用户列表格式不正确");
    return p.users;
  }
  if (typeof p.csv !== "string") return fail("请提供 CSV 内容或用户列表");
  const rows = parseCSV(p.csv);
  if (rows.length < 2) return fail("CSV 中没有用户数据");
  const aliases: Record<string, string> = {
    密码: "password", 初始密码: "password", 学号: "student_no", 工号: "student_no",
    真实姓名: "real_name", 电话: "phone", 联系电话: "phone", 班级: "class_name", 班级邀请码: "invite_code",
  };
  for (const [key, label] of EXPORT_COLUMNS) {
    aliases[key] = key;
    aliases[label] = key;
  }
  aliases.password = "password";
  aliases.invite_code = "invite_code";
  const headers = rows[0].map((h) => aliases[h.trim()] || "");
  if (!headers.includes("real_name") || (!headers.includes("username") && !headers.includes("student_no")))
    fail("CSV 表头需要包含用户名（或学号）和姓名");
  return rows.slice(1).map((r) => {
    const out: Row = {};
    headers.forEach((h, i) => {
      if (h && r[i] !== undefined && r[i] !== "") out[h] = h === "password" ? r[i] : r[i].trim();
    });
    return out;
  });
}

const handlers: Handlers = {
  "admin.users": (u) => {
    requireAdmin(u);
    return all(`SELECT ${USER_FIELDS} FROM users ORDER BY created_at,username`);
  },
  "admin.createUser": (u, p) => tx(() => {
    const user = createUser(u, p);
    return userById(user.id);
  }),
  "admin.listUsers": (u, p) => {
    const users = filteredUsers(p);
    const counts = all("SELECT role,status,COUNT(*) n FROM users GROUP BY role,status");
    const summary: Row = { total: 0, student: 0, teacher: 0, admin: 0, active: 0, pending: 0, rejected: 0, disabled: 0 };
    for (const c of counts) {
      summary.total += Number(c.n);
      summary[c.role] = (summary[c.role] || 0) + Number(c.n);
      summary[c.status] = (summary[c.status] || 0) + Number(c.n);
    }
    return {
      ...paginate(users, p, 20),
      summary,
      filters: {
        departments: all("SELECT DISTINCT department FROM users WHERE department<>'' ORDER BY department").map((r) => r.department),
        grades: all("SELECT DISTINCT grade FROM users WHERE grade<>'' ORDER BY grade").map((r) => r.grade),
        majors: all("SELECT DISTINCT major FROM users WHERE major<>'' ORDER BY major").map((r) => r.major),
      },
    };
  },
  "admin.getUser": (u, p) => {
    const id = targetId(p);
    const user = safeUser(id);
    const classes = all(
      `SELECT c.id,c.name,c.term,c.archived,c.owner_id,m.status,m.joined_at
       FROM classes c LEFT JOIN class_members m ON m.class_id=c.id AND m.user_id=?
       WHERE m.user_id IS NOT NULL OR c.owner_id=?
       ORDER BY c.created_at`,
      [id, id],
    ).map((c) => ({ ...c, status: c.owner_id === id ? "owner" : c.status }));
    const courses = all(
      `SELECT c.id,c.name,c.code,c.term,c.archived,c.owner_id FROM courses c ORDER BY c.created_at`,
    ).flatMap<Row>((c) => {
      if (c.owner_id === id) return [{ ...c, membership_role: "owner", status: "approved", class_id: null }];
      const members = all(
        `SELECT cm.*,cl.name AS class_name FROM course_members cm LEFT JOIN classes cl ON cl.id=cm.class_id
         WHERE cm.course_id=? AND cm.user_id=?`,
        [c.id, id],
      );
      if (members.length) return members.map((m) => ({
        ...c, membership_role: m.role, status: m.status, class_id: m.class_id, class_name: m.class_name,
        reason: m.reason, reject_reason: m.reject_reason,
      }));
      if (user.role === "teacher" && get("SELECT 1 FROM class_courses WHERE course_id=? AND teacher_id=?", [c.id, id]))
        return [{ ...c, membership_role: "teacher", status: "approved", class_id: null }];
      if (user.role === "student" && isStudentEnrolled(id, c.id))
        return [{ ...c, membership_role: "student", status: "approved", class_id: null }];
      return [];
    });
    const count = (sql: string) => Number(get(sql, [id])!.n);
    return {
      user,
      courses,
      classes,
      stats: {
        submissions: count("SELECT COUNT(*) n FROM submissions WHERE user_id=?"),
        attempts: count("SELECT COUNT(*) n FROM attempts WHERE user_id=?"),
        notes: count("SELECT COUNT(*) n FROM notes WHERE user_id=?"),
        files: count("SELECT COUNT(*) n FROM files WHERE owner_id=?"),
        discussions: count("SELECT COUNT(*) n FROM discussions WHERE user_id=?"),
      },
      activity: all("SELECT id,type,detail,course_id,created_at FROM activity WHERE user_id=? ORDER BY created_at DESC LIMIT 20", [id]),
    };
  },
  "admin.updateUser": (u, p) => tx(() => {
    const id = targetId(p);
    const target = safeUser(id);
    const fields = profileFields(p);
    if (p.username !== undefined) {
      fields.username = text(p.username, "用户名", 64);
      checkUsername(fields.username);
    }
    const username = fields.username ?? target.username;
    const studentNo = fields.student_no ?? target.student_no ?? "";
    if (username !== target.username || studentNo !== (target.student_no || ""))
      checkIdentity(username, studentNo, id);
    if (fields.email !== undefined && fields.email !== (target.email || "")) checkEmail(fields.email, id);
    fields.updated_at = now();
    update("users", id, fields);
    if (p.role !== undefined && p.role !== target.role) changeRole(u, safeUser(id), String(p.role), p.transfer_to);
    if (p.status !== undefined && p.status !== target.status) setStatus(u, safeUser(id), String(p.status));
    audit(u, "admin.updateUser", "user", id, {
      username, fields: Object.keys(fields).filter((k) => k !== "updated_at"),
    });
    return { ok: true, user: safeUser(id) };
  }),
  "admin.changeRole": (u, p) => tx(() => {
    const target = safeUser(targetId(p));
    changeRole(u, target, String(p.role || ""), p.transfer_to);
    return { ok: true, user: safeUser(target.id) };
  }),
  "admin.setUserStatus": (u, p) => tx(() => {
    const list = p.user_ids !== undefined ? ids(p.user_ids, "用户列表") : [targetId(p)];
    if (!list.length) return fail("请选择用户");
    const status = String(p.status || "");
    for (const id of list) setStatus(u, safeUser(id), status);
    return { ok: true, count: list.length, users: list.map(safeUser) };
  }),
  "admin.resetPassword": (u, p) => tx(() => {
    const target = safeUser(targetId(p));
    const generated = p.password === undefined || p.password === "";
    const password = generated ? `Zx${randomBytes(6).toString("hex")}` : checkPassword(p.password);
    if (p.confirm_password !== undefined && p.confirm_password !== password) fail("两次输入的密码不一致");
    run("UPDATE users SET password_hash=? WHERE id=?", [hashPassword(password), target.id]);
    invalidateSessions(target.id);
    audit(u, "admin.resetPassword", "user", target.id, { username: target.username });
    return { ok: true, ...(generated ? { password } : {}), relogin: target.id === u.id };
  }),
  "admin.deleteUser": (u, p) => {
    const list = p.user_ids !== undefined ? ids(p.user_ids, "用户列表") : [targetId(p)];
    if (!list.length) return fail("请选择用户");
    if (list.length > 300) return fail("单次最多删除 300 个用户");
    const files = tx(() => list.flatMap((id) => {
      const target = safeUser(id);
      if (p.confirm_username !== undefined && p.confirm_username !== target.username) fail("确认的用户名不一致");
      return deleteUser(u, target, p.transfer_to);
    }));
    removePhysicalFiles(files);
    return { ok: true, count: list.length };
  },
  "admin.setMembership": (u, p) => tx(() => {
    const target = safeUser(targetId(p));
    const operation = String(p.operation || "add");
    if (!["add", "remove"].includes(operation)) fail("成员操作不正确");
    if (p.class_id && !p.course_id) {
      const c = must("classes", p.class_id, "班级");
      if (operation === "add") {
        if (addToClass(c.id, target.id, u.id))
          notify([target.id], "已加入班级", `管理员已将你加入「${c.name}」`, `/?view=classes&id=${c.id}`);
      } else {
        if (!get("SELECT 1 FROM class_members WHERE class_id=? AND user_id=?", [c.id, target.id])) fail("该用户不在此班级中", 404);
        removeFromClass(c.id, target.id, u.id, `管理员将用户移出「${c.name}」`);
        notify([target.id], "已移出班级", `管理员已将你移出「${c.name}」`, "/?view=classes");
      }
    } else if (p.course_id) {
      const c = must("courses", p.course_id, "课程");
      if (operation === "add") {
        if (target.role === "student" && isStudentEnrolled(target.id, c.id) && !p.class_id)
          fail("该学生已加入此课程", 409);
        addCourseMembership(u, target.id, c.id, p.class_id ? String(p.class_id) : null);
      } else if (target.role === "student") {
        if (isStudentEnrolled(target.id, c.id)) withdrawCourse(target.id, c.id, u, "管理员移出课程");
        else if (get("SELECT 1 FROM course_members WHERE course_id=? AND user_id=?", [c.id, target.id]))
          run("DELETE FROM course_members WHERE course_id=? AND user_id=?", [c.id, target.id]);
        else fail("该用户没有此课程的成员记录", 404);
        notify([target.id], "课程成员变更", `管理员已将你移出《${c.name}》`, "/?view=enrollment");
      } else {
        if (c.owner_id === target.id) fail("请先更换课程负责人");
        run("UPDATE class_courses SET teacher_id=? WHERE course_id=? AND teacher_id=?", [c.owner_id, c.id, target.id]);
        run("DELETE FROM course_members WHERE course_id=? AND user_id=?", [c.id, target.id]);
        history(u, target.id, c.id, "withdrawn", "管理员移除授课权限");
        notify([target.id], "授课权限已移除", `你已不再担任《${c.name}》的授课教师`, "/?view=enrollment");
      }
    } else fail("请指定课程或班级");
    audit(u, "admin.setMembership", "user", target.id, {
      username: target.username, operation, course_id: p.course_id || null, class_id: p.class_id || null,
    });
    return { ok: true };
  }),
  "admin.importUsers": async (u, p) => {
    const rows = importRows(p);
    if (!rows.length) return fail("没有可导入的用户");
    if (rows.length > 500) return fail("单次最多导入 500 个用户");
    const skip = p.on_error === "skip";
    const dryRun = bool(p.dry_run);
    const created: Row[] = [];
    const errors: Row[] = [];
    const defaultClass = p.class_id ? String(p.class_id) : "";
    const hashes = new Map<string, string>();
    if (!dryRun) {
      const passwords = new Set<string>();
      for (const raw of rows) {
        const password = raw && typeof raw === "object" ? (raw.password || p.default_password) : "";
        if (typeof password === "string" && password.length >= 6 && password.length <= 128) passwords.add(password);
      }
      for (const password of passwords) hashes.set(password, await hashPasswordAsync(password));
    }
    return tx(() => {
    // Dry runs use a nested transaction and roll it back after collecting results.
    class DryRun extends Error {}
    try {
      tx(() => {
        rows.forEach((raw, index) => {
          try {
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("用户信息格式不正确");
            tx(() => {
              const item: Row = { ...raw };
              if (!item.password) {
                if (!p.default_password) fail("缺少密码，请填写密码或设置统一初始密码");
                item.password = p.default_password;
              }
              item.password_hash = dryRun ? "dry:run" : hashes.get(String(item.password));
              const classIds = ids(item.class_ids, "班级列表");
              if (defaultClass) classIds.push(defaultClass);
              if (item.invite_code) {
                const c = get("SELECT id FROM classes WHERE upper(invite_code)=?", [String(item.invite_code).trim().toUpperCase()]);
                if (!c) fail("班级邀请码无效");
                classIds.push(c!.id);
              }
              item.class_ids = [...new Set(classIds)];
              const user = createUser(u, item);
              created.push({ row: index + 1, id: user.id, username: user.username, real_name: user.real_name, role: user.role });
            });
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            errors.push({ row: index + 1, username: raw && typeof raw === "object" ? String(raw.username || raw.student_no || "") : "", error: message });
          }
        });
        if (errors.length && !skip && !dryRun)
          fail(`导入失败：第 ${errors[0].row} 条，${errors[0].error}${errors.length > 1 ? `（共 ${errors.length} 条错误）` : ""}`);
        if (dryRun) throw new DryRun();
        audit(u, "admin.importUsers", "user", "", { created: created.length, skipped: errors.length });
      });
    } catch (e) {
      if (!(e instanceof DryRun)) throw e;
    }
    return {
      ok: true, dry_run: dryRun, created: dryRun ? 0 : created.length,
      valid: created.length, skipped: errors.length,
      items: dryRun ? created.map(({ id: _id, ...rest }) => rest) : created,
      errors,
    };
    });
  },
  "admin.exportUsers": (u, p) => {
    let users = filteredUsers(p);
    if (p.user_ids !== undefined) {
      const selected = new Set(ids(p.user_ids, "用户列表"));
      users = users.filter((r) => selected.has(r.id));
    }
    const rows = users.map((r) => Object.fromEntries(EXPORT_COLUMNS.map(([key]) => [key, r[key] ?? ""])));
    const csv = "\uFEFF" + [
      EXPORT_COLUMNS.map(([, label]) => csvCell(label)).join(","),
      ...rows.map((r) => EXPORT_COLUMNS.map(([key]) => csvCell(r[key])).join(",")),
    ].join("\r\n");
    audit(u, "admin.exportUsers", "user", "", { count: rows.length });
    return { csv, filename: `用户列表-${now().slice(0, 10)}.csv`, count: rows.length, ...(p.format === "json" ? { users: rows } : {}) };
  },
  "admin.auditLogs": (u, p) => {
    const where: string[] = [];
    const args: unknown[] = [];
    if (p.query) {
      const extra = ids(p.action_list, "操作列表");
      where.push(`(a.action LIKE ? OR a.detail LIKE ? OR a.target_id LIKE ? OR a.target_type LIKE ? OR us.real_name LIKE ? OR us.username LIKE ?${extra.length ? ` OR a.action IN (${extra.map(() => "?").join(",")})` : ""})`);
      const q = `%${String(p.query).trim()}%`;
      args.push(q, q, q, q, q, q, ...extra);
    }
    if (p.actor_id) { where.push("a.actor_id=?"); args.push(String(p.actor_id)); }
    if (p.target_type) { where.push("a.target_type=?"); args.push(String(p.target_type)); }
    if (p.action_filter) { where.push("a.action LIKE ?"); args.push(`${String(p.action_filter)}%`); }
    if (p.from) { where.push("a.created_at>=?"); args.push(String(p.from)); }
    if (p.to) { where.push("a.created_at<=?"); args.push(String(p.to)); }
    const from = `FROM audit_logs a LEFT JOIN users us ON us.id=a.actor_id ${where.length ? "WHERE " + where.join(" AND ") : ""}`;
    const total = Number(get(`SELECT COUNT(*) n ${from}`, args)!.n);
    const pageSize = Math.min(200, Math.max(1, Math.floor(Number(p.page_size) || 20)));
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(pages, Math.max(1, Math.floor(Number(p.page) || 1)));
    const items = all(
      `SELECT a.*,us.real_name AS actor_name,us.username AS actor_username ${from}
       ORDER BY a.created_at DESC,a.rowid DESC LIMIT ? OFFSET ?`,
      [...args, pageSize, (page - 1) * pageSize],
    ).map((r) => {
      const data = parse<Row>(r.detail, {});
      return { ...r, actor_name: r.actor_name || data?.actor_name || (r.actor_id ? "已删除用户" : "系统"), data };
    });
    return {
      items, total, page, page_size: pageSize, pages,
      target_types: all("SELECT DISTINCT target_type FROM audit_logs WHERE target_type<>'' ORDER BY target_type").map((r) => r.target_type),
    };
  },
  "admin.options": () => ({
    courses: all("SELECT id,name,code,archived,owner_id FROM courses ORDER BY archived,name"),
    classes: all("SELECT id,name,term,archived,capacity FROM classes ORDER BY archived,name").map((c) => ({
      ...c, student_count: classCount(c.id),
      course_ids: all("SELECT course_id FROM class_courses WHERE class_id=?", [c.id]).map((r) => r.course_id),
    })),
    staff: all("SELECT id,username,real_name,role,department FROM users WHERE role IN ('teacher','admin') AND status='active' ORDER BY role,real_name"),
  }),
  "admin.listCourses": (u, p) => {
    const list = all("SELECT * FROM courses ORDER BY created_at DESC")
      .filter((c) => {
        if (p.archived === "archived" || p.archived === true || p.archived === 1 || p.archived === "1") {
          if (!c.archived) return false;
        } else if (p.archived === "active" || p.archived === 0 || p.archived === "0") {
          if (c.archived) return false;
        }
        if (p.department && c.department !== p.department) return false;
        return true;
      })
      .map((c) => {
        const teachers = all(
          `SELECT DISTINCT u.id,u.real_name FROM users u WHERE u.id<>? AND (
             EXISTS(SELECT 1 FROM class_courses cc WHERE cc.course_id=? AND cc.teacher_id=u.id)
             OR EXISTS(SELECT 1 FROM course_members cm WHERE cm.course_id=? AND cm.user_id=u.id AND cm.role='teacher' AND cm.status='approved'))`,
          [c.owner_id, c.id, c.id],
        );
        const classes = all("SELECT cl.id,cl.name,cl.archived FROM classes cl JOIN class_courses cc ON cc.class_id=cl.id WHERE cc.course_id=?", [c.id]);
        const studentCount = get(
          `SELECT COUNT(*) n FROM users us WHERE us.role='student' AND (
             EXISTS(SELECT 1 FROM course_members cm WHERE cm.course_id=? AND cm.user_id=us.id AND cm.role='student' AND cm.status='approved')
             OR (EXISTS(SELECT 1 FROM class_members m JOIN class_courses cc ON cc.class_id=m.class_id WHERE cc.course_id=? AND m.user_id=us.id AND m.status='active')
                 AND NOT EXISTS(SELECT 1 FROM course_members x WHERE x.course_id=? AND x.user_id=us.id AND x.role='student')))`,
          [c.id, c.id, c.id],
        )!.n;
        return {
          ...c,
          ...courseInfo(c),
          owner_name: get("SELECT real_name FROM users WHERE id=?", [c.owner_id])?.real_name || "",
          teachers,
          classes,
          student_count: studentCount,
        };
      })
      .filter((c) => matches({ ...c, teacher_names: c.teachers.map((t) => t.real_name).join(" ") }, p.query, ["name", "code", "department", "owner_name", "teacher_names", "term"]));
    return paginate(list, p, 20);
  },
  "admin.listClasses": (u, p) => {
    const list = all("SELECT * FROM classes ORDER BY created_at DESC")
      .filter((c) => {
        if (p.archived === "archived") return Boolean(c.archived);
        if (p.archived === "active") return !c.archived;
        return true;
      })
      .map((c) => classView(u, c))
      .filter((c) => matches(c, p.query, ["name", "major", "grade", "term", "owner_name"]));
    return paginate(list, p, 20);
  },
  "admin.setCourseTeachers": (u, p) => tx(() => {
    const c = must("courses", p.course_id, "课程");
    setCourseStaff(u, c.id, { owner_id: p.owner_id, teacher_ids: p.teacher_ids });
    return { ok: true };
  }),
  "admin.archiveCourse": (u, p) =>
    bool(p.archived ?? true) ? courseHandlers["courses.archive"](u, p) : courseHandlers["courses.restore"](u, p),
  "admin.archiveClass": (u, p) =>
    bool(p.archived ?? true) ? classHandlers["classes.archive"](u, p) : classHandlers["classes.restore"](u, p),

  "session.profile": (u, p) => tx(() => {
    const current = safeUser(u.id);
    for (const key of ["role", "student_no", "employee_no", "username", "status", "id", "user_id", "session_version"]) {
      if (p[key] !== undefined) {
        const actual = key === "employee_no" ? current.student_no : current[key];
        if (String(p[key] ?? "") !== String(actual ?? "")) fail("不能修改自己的角色、登录账号、学号或工号及账号状态", 403);
      }
    }
    const allowed: Row = {};
    for (const key of ["real_name", "department", "email", "phone", "major", "grade"]) {
      if (p[key] !== undefined) allowed[key] = p[key];
    }
    if (current.role === "student") {
      for (const key of ["class_name", "student_category"]) if (p[key] !== undefined) allowed[key] = p[key];
      if (p.title !== undefined && String(p.title || "") !== String(current.title || "")) fail("学生不能修改职称", 403);
    } else if (p.title !== undefined) allowed.title = p.title;

    const fields = profileFields(allowed);
    if (fields.email !== undefined && fields.email !== (current.email || "")) checkEmail(fields.email, u.id);
    fields.updated_at = now();
    update("users", u.id, fields);
    audit(u, "session.profile", "user", u.id, { fields: Object.keys(fields).filter((k) => k !== "updated_at") });
    return { user: userById(u.id) };
  }),
  "session.password": (u, p) => tx(() => {
    const row = get("SELECT password_hash FROM users WHERE id=?", [u.id]);
    if (!row || typeof p.old_password !== "string" || !verifyPassword(p.old_password, row.password_hash))
      return fail("原密码不正确");
    const password = checkPassword(p.new_password);
    if (p.confirm_password !== undefined && p.confirm_password !== password) fail("两次输入的新密码不一致");
    if (password === p.old_password) fail("新密码不能与原密码相同");
    run("UPDATE users SET password_hash=? WHERE id=?", [hashPassword(password), u.id]);
    invalidateSessions(u.id);
    audit(u, "session.password", "user", u.id, {});
    return { ok: true, relogin: true };
  }),
};

export const adminHandlers: Handlers = Object.fromEntries(
  Object.entries(handlers).map(([name, handler]) => [
    name,
    (u: User, p: Row) => {
      if (name.startsWith("admin.")) requireAdmin(u);
      return handler(u, p);
    },
  ]),
);
