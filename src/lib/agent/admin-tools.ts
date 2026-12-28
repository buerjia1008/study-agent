import { randomBytes } from "node:crypto";
import { all, fail, get, type Row } from "@/lib/core/db";
import { pick } from "./academic";
import { catalogCourse } from "./enrollment-tools";
import { call, cancelled, classOf, confirm, managementTool as tool } from "./management";
import { A, B, I, S } from "./schema";

const userKeys = [
  "id", "username", "real_name", "role", "student_no", "department", "major", "grade",
  "student_category", "title", "class_name", "email", "phone", "status", "last_login_at",
];
const profile = {
  username: S("登录用户名"),
  real_name: S("真实姓名"),
  student_no: S("学号或工号"),
  department: S("院系"),
  major: S("专业"),
  grade: S("入学年份，例如 2026"),
  student_category: S("学生类别", ["本科生", "硕士研究生", "博士研究生"]),
  title: S("职称"),
  class_name: S("行政班级"),
  email: S("电子邮箱"),
  phone: S("联系电话"),
};
const roleNames: Record<string, string> = { student: "学生", teacher: "教师", admin: "管理员" };

function findUser(value: string): Row {
  const exact = get("SELECT id,username,real_name,role,student_no,status FROM users WHERE id=? OR username=?", [value, value]);
  if (exact) return exact;
  const rows = all("SELECT id,username,real_name,role,student_no,status FROM users WHERE student_no=? OR real_name=?", [value, value]);
  if (rows.length === 1) return rows[0];
  if (rows.length > 1) return fail(`有多个用户匹配“${value}”，请使用用户 ID 或用户名`);
  return fail(`找不到用户：${value}`, 404);
}

const userRef = S("用户 ID、用户名、学号、工号或姓名");

export const adminTools = [
  tool("admin_search_users", "查询平台用户", "管理员查询平台用户及用户详情、课程和班级关系。", {
    user: userRef,
    query: S("搜索关键词"),
    role: S("角色", ["student", "teacher", "admin", "all"]),
    status: S("账号状态", ["active", "pending", "rejected", "disabled", "all"]),
    department: S("院系"),
    grade: S("年级"),
    course_id: S("课程 ID 或名称"),
    class_id: S("班级 ID 或名称"),
    page: I("页码", 1, 10000),
  }, [], async (ctx, a) => {
    if (a.user) {
      const d = await call(ctx, "admin.getUser", { user_id: findUser(a.user).id });
      return { ...d, user: pick(d.user, userKeys), link: "/?view=admin" };
    }
    const r = await call(ctx, "admin.listUsers", {
      query: a.query, role: a.role, status: a.status, department: a.department, grade: a.grade,
      course_id: a.course_id ? catalogCourse(a.course_id).id : undefined,
      class_id: a.class_id ? classOf(ctx, a.class_id, true).id : undefined,
      page: a.page || 1, page_size: 20,
    });
    return {
      items: r.items.map((u: Row) => pick(u, ["id", "username", "real_name", "role", "student_no", "department", "status"])),
      total: r.total, page: r.page, pages: r.pages, summary: r.summary, link: "/?view=admin",
    };
  }, { admin: true }),

  tool("admin_create_user", "创建平台用户", "管理员创建学生、教师或管理员账号，系统生成初始密码。执行前需要确认。", {
    ...profile,
    role: S("角色", ["student", "teacher", "admin"]),
    course_ids: A(S("课程 ID 或名称"), "直接分配的课程", 30),
    class_ids: A(S("班级 ID 或名称"), "学生加入的班级", 30),
  }, ["real_name", "role"], async (ctx, a) => {
    if (!a.username && !a.student_no) return fail("请提供用户名、学号或工号");
    const courses = (a.course_ids || []).map((c: string) => catalogCourse(c));
    const classes = (a.class_ids || []).map((c: string) => classOf(ctx, c));
    const fields = pick(a, Object.keys(profile));
    if (!await confirm(ctx, "确认创建用户", `创建${roleNames[a.role]}账号「${a.real_name}」。`, {
      用户: fields, 角色: roleNames[a.role],
      课程: courses.map((c: Row) => c.name), 班级: classes.map((c: Row) => c.name),
    })) return cancelled;
    const password = `Zx${randomBytes(6).toString("hex")}`;
    const user = await call(ctx, "admin.createUser", {
      ...fields, role: a.role, password,
      course_ids: courses.map((c: Row) => c.id), class_ids: classes.map((c: Row) => c.id),
    });
    return { created: true, user: pick(user, userKeys), initial_password: password, note: "请将初始密码告知用户，并提醒用户登录后修改。", link: "/?view=admin" };
  }, { admin: true, write: true }),

  tool("admin_manage_user", "维护平台用户", "管理员编辑用户资料、变更角色、启用、停用或删除用户。执行前需要确认。重置密码请引导管理员到平台管理页面。", {
    user: userRef,
    action: S("操作", ["update", "change_role", "enable", "disable", "delete"]),
    changes: { type: "object", description: "要修改的用户资料", properties: profile },
    role: S("新角色；变更角色时必填", ["student", "teacher", "admin"]),
    transfer_to: S("删除用户或变更教师角色时，接收其课程和班级的教师或管理员"),
  }, ["user", "action"], async (ctx, a) => {
    const u = findUser(a.user);
    const transfer = a.transfer_to ? findUser(a.transfer_to) : null;
    const labels: Record<string, string> = { update: "修改用户资料", change_role: "变更用户角色", enable: "启用用户", disable: "停用用户", delete: "删除用户" };
    if (a.action === "update" && (!a.changes || !Object.keys(a.changes).length)) return fail("请提供要修改的资料");
    if (a.action === "change_role" && !a.role) return fail("请指定新角色");
    if (!await confirm(ctx, `确认${labels[a.action]}`, a.action === "delete" ? "删除用户后无法恢复，请核对用户信息。" : `${labels[a.action]}：${u.real_name}。`, {
      用户: `${u.real_name}（${u.username}）`,
      ...(a.changes ? { 修改内容: a.changes } : {}),
      ...(a.role ? { 新角色: roleNames[a.role] } : {}),
      ...(transfer ? { 交接给: transfer.real_name } : {}),
    })) return cancelled;
    let r: any;
    switch (a.action) {
      case "update": r = await call(ctx, "admin.updateUser", { user_id: u.id, ...a.changes }); break;
      case "change_role": r = await call(ctx, "admin.changeRole", { user_id: u.id, role: a.role, transfer_to: transfer?.id }); break;
      case "enable": r = await call(ctx, "admin.setUserStatus", { user_id: u.id, status: "active" }); break;
      case "disable": r = await call(ctx, "admin.setUserStatus", { user_id: u.id, status: "disabled" }); break;
      case "delete": r = await call(ctx, "admin.deleteUser", { user_id: u.id, transfer_to: transfer?.id, confirm_username: u.username }); break;
    }
    return { ok: true, action: a.action, user: r?.user ? pick(r.user, userKeys) : pick(get("SELECT * FROM users WHERE id=?", [u.id]) || u, userKeys), link: "/?view=admin" };
  }, { admin: true, write: true }),

  tool("admin_set_membership", "维护用户课程与班级", "管理员直接添加或移除用户的课程、班级关系。执行前需要确认。", {
    user: userRef,
    operation: S("操作", ["add", "remove"]),
    course_id: S("课程 ID 或名称"),
    class_id: S("班级 ID 或名称；只提供班级时操作班级成员关系"),
  }, ["user", "operation"], async (ctx, a) => {
    const u = findUser(a.user);
    if (!a.course_id && !a.class_id) return fail("请指定课程或班级");
    const c = a.course_id ? catalogCourse(a.course_id) : null;
    const cl = a.class_id ? classOf(ctx, a.class_id) : null;
    if (!await confirm(ctx, "确认修改成员关系", `${a.operation === "add" ? "添加" : "移除"}${u.real_name}的课程或班级关系。`, {
      用户: u.real_name, 课程: c?.name || "", 班级: cl?.name || "",
    })) return cancelled;
    return call(ctx, "admin.setMembership", { user_id: u.id, operation: a.operation, course_id: c?.id, class_id: cl?.id });
  }, { admin: true, write: true }),

  tool("admin_assign_course_teachers", "分配课程教师", "管理员更换课程负责人或设置协同授课教师。执行前需要确认。", {
    course_id: S("课程 ID 或名称"),
    owner: S("新的课程负责人"),
    teachers: A(userRef, "完整的协同授课教师列表，将替换原有列表", 30),
  }, ["course_id"], async (ctx, a) => {
    const c = catalogCourse(a.course_id);
    if (!a.owner && !a.teachers) return fail("请指定课程负责人或协同教师");
    const owner = a.owner ? findUser(a.owner) : null;
    const teachers = a.teachers?.map((x: string) => findUser(x));
    if (!await confirm(ctx, "确认分配课程教师", `调整《${c.name}》的授课教师。`, {
      课程: c.name,
      ...(owner ? { 课程负责人: owner.real_name } : {}),
      ...(teachers ? { 协同教师: teachers.map((t: Row) => t.real_name) } : {}),
    })) return cancelled;
    return call(ctx, "admin.setCourseTeachers", {
      course_id: c.id, owner_id: owner?.id, teacher_ids: teachers?.map((t: Row) => t.id),
    });
  }, { admin: true, write: true }),

  tool("archive_class", "归档或恢复班级", "归档班级或恢复已归档班级，保留历史数据。执行前需要确认。", {
    class_id: S("班级 ID 或名称"),
    archived: B("true 归档，false 恢复"),
  }, ["class_id", "archived"], async (ctx, a) => {
    const c = classOf(ctx, a.class_id, true);
    if (ctx.user.role !== "admin" && c.owner_id !== ctx.user.id) return fail("只有班级创建者或管理员可以归档或恢复班级", 403);
    const verb = a.archived ? "归档" : "恢复";
    if (!await confirm(ctx, `确认${verb}班级`, `${verb}班级「${c.name}」。`, { 班级: c.name })) return cancelled;
    return call(ctx, a.archived ? "classes.archive" : "classes.restore", { class_id: c.id });
  }, { staff: true, write: true }),

  tool("admin_audit_logs", "查询平台操作记录", "管理员查询平台操作记录。", {
    query: S("操作、操作人或对象关键词"),
    target_type: S("对象类型，例如 user、course、class、enrollment"),
    page: I("页码", 1, 10000),
  }, [], async (ctx, a) => {
    const r = await call(ctx, "admin.auditLogs", { ...a, page_size: 20 });
    return {
      items: r.items.map((x: Row) => pick(x, ["actor_name", "action", "target_type", "target_id", "detail", "created_at"])),
      total: r.total, page: r.page, pages: r.pages,
    };
  }, { admin: true }),
];
