import { all, fail, get, type Row } from "@/lib/core/db";
import { pick } from "./academic";
import { call, cancelled, classOf, confirm, managedCourse, managementTool as tool } from "./management";
import { A, B, I, O, S } from "./schema";

export function catalogCourse(value: string): Row {
  const list = all("SELECT * FROM courses WHERE archived=0");
  const exact = list.find((c) => c.id === value || c.name === value);
  if (exact) return exact;
  const partial = list.filter((c) => String(c.name).includes(value));
  if (partial.length === 1) return partial[0];
  return fail(`找不到唯一匹配的课程：${value}`, 404);
}

function linkedClass(courseId: string, value: string): Row {
  const list = all(
    "SELECT c.* FROM classes c JOIN class_courses cc ON cc.class_id=c.id WHERE cc.course_id=? AND c.archived=0",
    [courseId],
  );
  return list.find((c) => c.id === value || c.name === value) || fail("所选班级未开设该课程", 404);
}

const page = I("页码，从 1 开始", 1, 10000);
const applicationKeys = [
  "course_id", "course_name", "user_id", "real_name", "student_no", "department", "major", "grade",
  "title", "role", "status", "class_id", "class_name", "reason", "reject_reason", "reviewer_name", "updated_at",
];

export const enrollmentTools = [
  tool("browse_course_catalog", "浏览可选课程", "浏览平台课程目录及各课程的教学班，包括当前用户尚未加入的课程。", {
    query: S("课程名称、代码、教师或关键词"),
    department: S("开课院系"),
    status: S("筛选：all 全部，available 可申请，pending 待审核，approved 已加入，rejected 已拒绝", ["all", "available", "pending", "approved", "rejected"]),
    page,
  }, [], async (ctx, a) => {
    const r = await call(ctx, "enrollment.catalog", { ...a, page_size: 15 });
    return {
      ...r,
      items: r.items.map((c: Row) => pick(c, [
        "id", "name", "code", "description", "department", "term", "course_type", "credits",
        "hours", "schedule", "teacher_name", "teachers", "classes", "membership_status", "reject_reason", "enrollment_open",
      ])),
      link: "/?view=enrollment",
    };
  }),

  tool("list_my_enrollments", "查看我的选课申请", "查看当前用户的选课、授课申请、审核结果和拒绝原因。", {
    status: S("申请状态", ["all", "pending", "approved", "rejected", "cancelled", "withdrawn"]),
    page,
  }, [], async (ctx, a) => {
    const r = await call(ctx, "enrollment.mine", { ...a, page_size: 20 });
    return { ...r, items: r.items.map((x: Row) => pick(x, applicationKeys)), link: "/?view=enrollment&tab=mine" };
  }),

  tool("apply_for_courses", "申请课程", "学生申请学习课程，教师申请教授课程。学生申请由任课教师审核，教师申请由管理员审核。执行前需要确认。", {
    courses: A(O({
      course_id: S("课程 ID 或名称"),
      class_id: S("可选的教学班 ID 或名称"),
    }, "申请课程", ["course_id"]), "申请的课程", 20),
    reason: S("申请说明"),
  }, ["courses"], async (ctx, a) => {
    if (ctx.user.role === "admin") return fail("请使用学生或教师账号提交申请", 403);
    if (!a.courses.length) return fail("请选择课程");
    const items = a.courses.map((x: Row) => {
      const c = catalogCourse(x.course_id);
      const cl = x.class_id ? linkedClass(c.id, x.class_id) : null;
      return { c, cl };
    });
    const teacher = ctx.user.role === "teacher";
    if (!await confirm(ctx, teacher ? "确认申请授课" : "确认申请选课", teacher ? "申请将提交给管理员审核。" : "申请将提交给任课教师审核。", {
      课程: items.map((x: Row) => ({ 课程: x.c.name, 班级: x.cl?.name || "由审核人分配" })),
      说明: a.reason || "",
    })) return cancelled;
    const results = [];
    for (const { c, cl } of items) {
      try {
        const r = await call(ctx, "enrollment.apply", { course_id: c.id, class_id: cl?.id, reason: a.reason });
        results.push({ course: c.name, status: r.status });
      } catch (e) {
        results.push({ course: c.name, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return { results, link: "/?view=enrollment&tab=mine" };
  }, { write: true }),

  tool("cancel_or_withdraw_course", "取消申请或退出课程", "取消待审核的课程申请，或退出已经加入的课程。执行前需要确认。", {
    course_id: S("课程 ID 或名称"),
    action: S("cancel 取消待审核申请；withdraw 退出课程", ["cancel", "withdraw"]),
    reason: S("原因"),
  }, ["course_id", "action"], async (ctx, a) => {
    const c = catalogCourse(a.course_id);
    const verb = a.action === "cancel" ? "取消申请" : "退出课程";
    if (!await confirm(ctx, `确认${verb}`, `${verb}：《${c.name}》。`, { 课程: c.name, 原因: a.reason || "" })) return cancelled;
    const r = await call(ctx, a.action === "cancel" ? "enrollment.cancel" : "enrollment.withdraw", { course_id: c.id, reason: a.reason });
    return { ...r, course: c.name, link: "/?view=enrollment&tab=mine" };
  }, { write: true }),

  tool("list_course_applications", "查看待审核课程申请", "教师查看所授课程的学生选课申请；管理员还可查看教师授课申请。", {
    course_id: S("课程 ID 或名称"),
    status: S("状态，默认 pending", ["all", "pending", "approved", "rejected", "cancelled", "withdrawn"]),
    role: S("申请类型", ["student", "teacher", "all"]),
    query: S("申请人姓名、学号或课程"),
    page,
  }, [], async (ctx, a) => {
    const r = await call(ctx, "enrollment.reviewList", {
      course_id: a.course_id ? catalogCourse(a.course_id).id : undefined,
      status: a.status || "pending", role: a.role, query: a.query, page: a.page || 1, page_size: 20,
    });
    return {
      ...r,
      courses: undefined,
      items: r.items.map((x: Row) => ({ ...pick(x, applicationKeys), available_classes: (x.classes || []).map((c: Row) => pick(c, ["id", "name", "full"])) })),
      link: "/?view=enrollment&tab=review",
    };
  }, { staff: true }),

  tool("review_course_applications", "审核课程申请", "批量通过或拒绝课程申请。教师只能审核学生选课申请；教师授课申请由管理员审核。拒绝时必须填写原因。执行前需要确认。", {
    applications: A(O({
      course_id: S("课程 ID 或名称"),
      user_id: S("申请人用户 ID"),
    }, "申请", ["course_id", "user_id"]), "要审核的申请", 100),
    decision: S("审核决定", ["approve", "reject"]),
    reason: S("审核说明；拒绝时必填"),
    class_id: S("通过时统一分配的班级 ID 或名称；省略则使用申请中的班级或自动分配"),
    direct: B("通过学生申请时不分配班级，直接加入课程"),
  }, ["applications", "decision"], async (ctx, a) => {
    if (!a.applications.length) return fail("请选择要审核的申请");
    if (a.decision === "reject" && !String(a.reason || "").trim()) return fail("拒绝申请时请填写原因");
    const items = a.applications.map((x: Row) => {
      const c = catalogCourse(x.course_id);
      const u = get("SELECT id,real_name,role,student_no FROM users WHERE id=?", [x.user_id]) || fail("申请人不存在", 404);
      const m = get("SELECT * FROM course_members WHERE course_id=? AND user_id=? AND role=?", [c.id, u.id, u.role]);
      if (!m || m.status !== "pending") return fail(`${u.real_name} 对《${c.name}》没有待审核申请`, 404);
      if (u.role === "teacher" && ctx.user.role !== "admin") return fail("教师授课申请只能由管理员审核", 403);
      if (u.role === "student") managedCourse(ctx, c.id);
      return { c, u };
    });
    let classId: string | undefined;
    if (a.class_id) {
      const ids = [...new Set(items.map((x: Row) => x.c.id))] as string[];
      if (ids.length !== 1) return fail("统一指定班级时，只能审核同一门课程的申请");
      classId = linkedClass(ids[0], a.class_id).id;
    }
    if (!await confirm(ctx, a.decision === "approve" ? "确认通过课程申请" : "确认拒绝课程申请", `将处理 ${items.length} 条课程申请。`, {
      申请: items.map((x: Row) => ({ 申请人: x.u.real_name, 身份: x.u.role === "teacher" ? "教师" : "学生", 课程: x.c.name })),
      决定: a.decision === "approve" ? "通过" : "拒绝",
      原因: a.reason || "",
      ...(classId ? { 班级: get("SELECT name FROM classes WHERE id=?", [classId])?.name } : {}),
      ...(a.direct ? { 分配方式: "直接加入课程" } : {}),
    })) return cancelled;
    const r = await call(ctx, "enrollment.batchReview", {
      items: items.map((x: Row) => ({ course_id: x.c.id, user_id: x.u.id, role: x.u.role })),
      decision: a.decision, reason: a.reason, class_id: classId, direct: a.direct,
    });
    return { ...r, link: "/?view=enrollment&tab=review" };
  }, { staff: true, write: true }),

  tool("list_course_members", "查看课程成员", "查看课程的授课教师和已加入的学生。", {
    course_id: S("课程 ID 或名称"), query: S("学生姓名或学号"), page,
  }, ["course_id"], async (ctx, a) => {
    const c = managedCourse(ctx, a.course_id);
    return call(ctx, "enrollment.members", { course_id: c.id, query: a.query, page: a.page || 1, page_size: 30 });
  }, { staff: true }),

  tool("manage_course_members", "管理课程成员", "将课程学生分配到教学班、移出课程成员，或在两个班级之间转移学生。执行前需要确认。", {
    action: S("操作", ["assign_class", "remove", "transfer"]),
    course_id: S("课程 ID 或名称；分配和移除时必填"),
    user_ids: A(S("用户 ID"), "要操作的用户", 100),
    class_id: S("分配时为目标班级；转班时为原班级"),
    target_class_id: S("转班时的目标班级"),
    role: S("移除对象的身份，默认 student", ["student", "teacher"]),
    reason: S("移除原因；移除时必填"),
  }, ["action", "user_ids"], async (ctx, a) => {
    if (!a.user_ids.length) return fail("请指定用户");
    const users = a.user_ids.map((id: string) => get("SELECT id,real_name FROM users WHERE id=?", [id]) || fail(`用户不存在：${id}`, 404));
    const names = users.map((u: Row) => u.real_name);
    if (a.action === "transfer") {
      if (!a.class_id || !a.target_class_id) return fail("请指定原班级和目标班级");
      const from = classOf(ctx, a.class_id), to = classOf(ctx, a.target_class_id);
      if (!await confirm(ctx, "确认转移学生", `将学生从「${from.name}」转移到「${to.name}」。`, { 学生: names, 原班级: from.name, 目标班级: to.name })) return cancelled;
      return call(ctx, "enrollment.transfer", { class_id: from.id, target_class_id: to.id, user_ids: a.user_ids });
    }
    if (!a.course_id) return fail("请指定课程");
    const c = managedCourse(ctx, a.course_id);
    if (a.action === "assign_class") {
      if (!a.class_id) return fail("请指定班级");
      const cl = linkedClass(c.id, a.class_id);
      if (!await confirm(ctx, "确认分配教学班", `将学生分配到「${cl.name}」。`, { 课程: c.name, 班级: cl.name, 学生: names })) return cancelled;
      return call(ctx, "enrollment.assignClass", { course_id: c.id, class_id: cl.id, user_ids: a.user_ids });
    }
    if (!String(a.reason || "").trim()) return fail("请填写移除原因");
    if (!await confirm(ctx, "确认移出课程", `将所选成员移出《${c.name}》。`, { 课程: c.name, 成员: names, 原因: a.reason })) return cancelled;
    const results = [];
    for (const u of users) {
      try {
        await call(ctx, "enrollment.remove", { course_id: c.id, user_id: u.id, role: a.role || "student", reason: a.reason });
        results.push({ user: u.real_name, ok: true });
      } catch (e) {
        results.push({ user: u.real_name, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return { results };
  }, { staff: true, write: true }),
];
