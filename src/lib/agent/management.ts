import { all, fail, get, type Row } from "@/lib/core/db";
import { accessibleClasses, accessibleCourses, courseManage, isStaff, resolveCourse } from "@/lib/core/access";
import { dispatch } from "@/lib/platform/rpc";
import { isValidKnowledge, normalizeKnowledge } from "@/lib/platform/knowledge";
import { artifact, denied, pick } from "./academic";
import { A, B, I, N, O, S } from "./schema";
import type { FormField, ToolContext, ToolDef } from "./types";

export const cancelled = { cancelled: true, message: "用户未批准此操作，未做任何更改。请勿重复提交同一请求，除非用户再次要求。" };

export function managementTool(
  name: string, title: string, description: string,
  properties: ToolDef["properties"], required: string[],
  execute: ToolDef["execute"], extra: Partial<ToolDef> = {},
): ToolDef {
  return { name, title, description, server: "management", properties, required, execute, ...extra };
}

export function clean(p: Row): Row {
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined));
}

export async function call(ctx: ToolContext, action: string, p: Row = {}): Promise<any> {
  ctx.signal.throwIfAborted();
  return dispatch(ctx.user, action, clean(p));
}

export async function confirm(ctx: ToolContext, title: string, description: string, details?: any): Promise<boolean> {
  return !(await denied(ctx, title, description, details));
}

export function classOf(ctx: ToolContext, value: string, includeArchived = false): Row {
  const list = accessibleClasses(ctx.user, includeArchived);
  const exact = list.find((c) => c.id === value || c.name === value);
  if (exact) return exact;
  const partial = list.filter((c) => String(c.name).includes(value));
  if (partial.length === 1) return partial[0];
  return fail(`找不到可访问的班级：${value}`, 404);
}

export function managedCourse(ctx: ToolContext, value?: string): Row {
  const c = value ? resolveCourse(ctx.user, value) : ctx.courseId ? resolveCourse(ctx.user, ctx.courseId) : resolveCourse(ctx.user);
  return courseManage(ctx.user, c.id);
}

const courseFields: ToolDef["properties"] = {
  name: S("课程名称"),
  code: S("课程代码"),
  description: S("课程简介"),
  department: S("开课院系"),
  term: S("开课学期，例如 2026—2027 学年第一学期"),
  course_type: S("课程性质：required 必修，elective 选修", ["required", "elective"]),
  credits: N("学分", 0, 30),
  hours: I("学时", 0, 2000),
  textbook: S("教材"),
  schedule: S("上课时间与地点"),
  objectives: S("课程目标"),
  enrollment_open: B("是否开放选课申请"),
};
const courseKeys = Object.keys(courseFields);

const classFields: ToolDef["properties"] = {
  name: S("班级名称"),
  grade: S("年级，例如 2026"),
  major: S("专业"),
  term: S("学期，例如 2026—2027 学年第一学期"),
  description: S("班级说明"),
  capacity: I("班级容量，0 表示不限", 0, 10000),
  require_approval: B("学生通过邀请码加入时是否需要教师审核"),
};
const classKeys = Object.keys(classFields);

const courseSummary = (c: any) => pick(c, [
  "id", "name", "code", "description", "department", "term", "course_type", "credits",
  "hours", "textbook", "schedule", "objectives", "enrollment_open", "owner_id", "teacher_name",
]);
const classSummary = (c: any) => pick(c, [
  "id", "name", "grade", "major", "term", "description", "capacity", "require_approval",
  "invite_code", "student_count", "courses",
]);

function chapterOf(courseId: string, value: string): Row {
  return get("SELECT * FROM chapters WHERE course_id=? AND (id=? OR title=?)", [courseId, value, value]) ||
    fail(`找不到章节：${value}`, 404);
}

function knowledgeInput(title: string): string {
  const normalized = normalizeKnowledge(title);
  if (!isValidKnowledge(normalized))
    return fail(`知识点“${title}”不规范，请使用表达学科概念的名称，不要使用代码、函数名或“本章小结”等标题`);
  return normalized;
}

export const courseManagementTools: ToolDef[] = [
  managementTool("create_course", "创建课程", "教师或管理员创建新课程，可同时创建章节、知识点和关联班级。缺少课程名称时会弹出表单。执行前需要确认。", {
    ...courseFields,
    class_ids: A(S("班级 ID 或名称"), "开设该课程的班级", 50),
    owner_id: S("仅管理员可指定课程负责人用户 ID"),
    chapters: A(O({
      title: S("章节标题"),
      knowledge_points: A(S("知识点名称"), "该章节的知识点", 30),
    }, "章节", ["title"]), "课程章节", 50),
  }, [], async (ctx, a) => {
    const p = { ...a };
    if (!p.name) {
      const fields: FormField[] = [
        { name: "name", label: "课程名称", type: "text", required: true },
        { name: "description", label: "课程简介", type: "text", default: p.description || "" },
        { name: "term", label: "开课学期", type: "text", default: p.term || "" },
        { name: "credits", label: "学分", type: "number", min: 0, max: 30, default: p.credits ?? 2 },
      ];
      const v = await ctx.form("新建课程", fields, "请填写新课程的基本信息。");
      Object.assign(p, clean(v));
    }
    const classes = (p.class_ids || []).map((c: string) => classOf(ctx, c));
    for (const ch of p.chapters || []) {
      ch.knowledge_points = (ch.knowledge_points || []).map(knowledgeInput);
    }
    const duplicate = accessibleCourses(ctx.user).find((c) => c.name === String(p.name).trim() && (!p.term || c.term === p.term));
    if (duplicate) return fail(`已存在同名课程《${duplicate.name}》，如需修改请使用编辑课程功能`, 409);
    const payload: Row = { ...pick(p, courseKeys), class_ids: classes.map((c: Row) => c.id) };
    if (p.owner_id) {
      if (ctx.user.role !== "admin") return fail("只有管理员可以指定课程负责人", 403);
      payload.owner_id = p.owner_id;
    }
    if (!await confirm(ctx, "确认创建课程", `将创建课程《${p.name}》。`, {
      课程: pick(p, courseKeys),
      班级: classes.map((c: Row) => c.name),
      章节: (p.chapters || []).map((c: Row) => c.title),
    })) return cancelled;
    const created = await call(ctx, "courses.create", payload);
    const course = created.course || created;
    const errors: string[] = [];
    for (const ch of p.chapters || []) {
      try {
        const saved = await call(ctx, "chapters.save", { course_id: course.id, title: ch.title });
        for (const kp of ch.knowledge_points || [])
          await call(ctx, "knowledge.save", { course_id: course.id, chapter_id: saved.id, title: kp });
      } catch (e) {
        errors.push(`${ch.title}：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const link = `/?view=course&id=${encodeURIComponent(course.id)}`;
    artifact(ctx, { kind: "course", id: course.id, title: course.name, link });
    return { created: true, course: courseSummary(get("SELECT * FROM courses WHERE id=?", [course.id])), link, ...(errors.length ? { errors } : {}) };
  }, { staff: true, write: true }),

  managementTool("update_course", "编辑课程", "修改课程信息或调整授课班级。未提供的字段保持不变。执行前需要确认。", {
    course_id: S("课程 ID 或名称"),
    ...courseFields,
    class_ids: A(S("班级 ID 或名称"), "完整的授课班级列表，将替换原有列表", 50),
  }, ["course_id"], async (ctx, a) => {
    const c = managedCourse(ctx, a.course_id);
    const payload: Row = { course_id: c.id, ...pick(a, courseKeys) };
    if (a.class_ids) payload.class_ids = a.class_ids.map((x: string) => classOf(ctx, x).id);
    if (Object.keys(payload).length === 1) return fail("请提供需要修改的课程信息");
    if (!await confirm(ctx, "确认修改课程", `修改课程《${c.name}》。`, {
      课程: c.name,
      修改内容: {
        ...pick(a, courseKeys),
        ...(payload.class_ids ? { 授课班级: payload.class_ids.map((id: string) => get("SELECT name FROM classes WHERE id=?", [id])?.name) } : {}),
      },
    })) return cancelled;
    await call(ctx, "courses.update", payload);
    const link = `/?view=course&id=${encodeURIComponent(c.id)}`;
    artifact(ctx, { kind: "course", id: c.id, title: a.name || c.name, link });
    return { updated: true, course: courseSummary(get("SELECT * FROM courses WHERE id=?", [c.id])), link };
  }, { staff: true, write: true }),

  managementTool("archive_course", "归档或恢复课程", "归档课程会使其对学生和教师暂时不可访问，历史数据会保留；也可以恢复已归档课程。执行前需要确认。", {
    course_id: S("课程 ID 或名称"),
    action: S("操作", ["archive", "restore", "list_archived"]),
  }, ["action"], async (ctx, a) => {
    const archived = all("SELECT * FROM courses WHERE archived=1").filter((c) => ctx.user.role === "admin" || c.owner_id === ctx.user.id);
    if (a.action === "list_archived") return archived.map(courseSummary);
    if (!a.course_id) return fail("请指定课程");
    const c = a.action === "restore"
      ? archived.find((x) => x.id === a.course_id || x.name === a.course_id) || fail("找不到已归档课程", 404)
      : managedCourse(ctx, a.course_id);
    const verb = a.action === "restore" ? "恢复" : "归档";
    if (!await confirm(ctx, `确认${verb}课程`, `${verb}课程《${c.name}》。`, { 课程: c.name })) return cancelled;
    await call(ctx, a.action === "restore" ? "courses.restore" : "courses.archive", { course_id: c.id });
    return { ok: true, course: c.name, action: a.action };
  }, { staff: true, write: true }),

  managementTool("save_course_chapter", "维护课程章节", "创建或修改课程章节，并可添加或修改该章节的知识点。执行前需要确认。", {
    course_id: S("课程 ID 或名称"),
    chapter_id: S("已有章节 ID 或标题；创建章节时省略"),
    title: S("章节标题"),
    sort_order: I("排序，从 0 开始", 0, 10000),
    knowledge_points: A(O({
      id: S("已有知识点 ID；新增时省略"),
      title: S("知识点名称，使用学科概念"),
      description: S("知识点说明"),
    }, "知识点", ["title"]), "要新增或修改的知识点", 50),
  }, ["course_id"], async (ctx, a) => {
    const c = managedCourse(ctx, a.course_id);
    const existing = a.chapter_id ? chapterOf(c.id, a.chapter_id) : null;
    const title = a.title || existing?.title;
    if (!title) return fail("请提供章节标题");
    const kps = (a.knowledge_points || []).map((k: Row) => ({ ...k, title: knowledgeInput(k.title) }));
    if (!await confirm(ctx, "确认保存课程章节", `保存《${c.name}》的章节《${title}》。`, {
      课程: c.name, 章节: title, 知识点: kps.map((k: Row) => k.title),
    })) return cancelled;
    const ch = await call(ctx, "chapters.save", { id: existing?.id, course_id: c.id, title, sort_order: a.sort_order });
    for (const k of kps)
      await call(ctx, "knowledge.save", { id: k.id, course_id: c.id, chapter_id: ch.id, title: k.title, description: k.description });
    return {
      chapter: ch,
      knowledge_points: all("SELECT id,title,description FROM knowledge_points WHERE chapter_id=? ORDER BY sort_order", [ch.id]),
      link: `/?view=course&id=${encodeURIComponent(c.id)}&tab=knowledge`,
    };
  }, { staff: true, write: true }),

  managementTool("create_class", "创建班级", "教师或管理员创建班级并关联课程。缺少班级名称时会弹出表单。执行前需要确认。", {
    ...classFields,
    course_ids: A(S("课程 ID 或名称"), "班级开设的课程", 30),
  }, [], async (ctx, a) => {
    const p = { ...a };
    if (!p.name) {
      const courses = accessibleCourses(ctx.user);
      const fields: FormField[] = [
        { name: "name", label: "班级名称", type: "text", required: true },
        { name: "grade", label: "年级", type: "text", default: p.grade || "" },
        { name: "major", label: "专业", type: "text", default: p.major || "" },
        { name: "term", label: "学期", type: "text", default: p.term || "" },
      ];
      if (courses.length && !p.course_ids)
        fields.push({ name: "course_ids", label: "开设课程", type: "multiselect", options: courses.map((c) => ({ label: c.name, value: c.id })) });
      Object.assign(p, clean(await ctx.form("新建班级", fields, "请填写新班级的基本信息。")));
    }
    const courses = (p.course_ids || []).map((c: string) => managedCourse(ctx, c));
    const duplicate = accessibleClasses(ctx.user).find((c) => c.name === String(p.name).trim() && (!p.term || c.term === p.term));
    if (duplicate) return fail(`已存在同名班级「${duplicate.name}」`, 409);
    if (!await confirm(ctx, "确认创建班级", `将创建班级「${p.name}」。`, {
      班级: pick(p, classKeys), 课程: courses.map((c: Row) => c.name),
    })) return cancelled;
    const result = await call(ctx, "classes.create", { ...pick(p, classKeys), course_ids: courses.map((c: Row) => c.id) });
    const cls = result.class || result;
    const link = `/?view=classes&id=${encodeURIComponent(cls.id)}`;
    artifact(ctx, { kind: "class", id: cls.id, title: cls.name, link });
    return { created: true, class: classSummary(cls), link };
  }, { staff: true, write: true }),

  managementTool("update_class", "编辑班级", "修改班级信息或调整班级开设的课程。未提供的字段保持不变。执行前需要确认。", {
    class_id: S("班级 ID 或名称"),
    ...classFields,
    course_ids: A(S("课程 ID 或名称"), "完整的课程列表，将替换原有列表", 30),
  }, ["class_id"], async (ctx, a) => {
    const c = classOf(ctx, a.class_id);
    const payload: Row = { class_id: c.id, ...pick(a, classKeys) };
    if (a.course_ids) payload.course_ids = a.course_ids.map((x: string) => resolveCourse(ctx.user, x).id);
    if (Object.keys(payload).length === 1) return fail("请提供需要修改的班级信息");
    if (!await confirm(ctx, "确认修改班级", `修改班级「${c.name}」。`, {
      班级: c.name,
      修改内容: {
        ...pick(a, classKeys),
        ...(payload.course_ids ? { 课程: payload.course_ids.map((id: string) => get("SELECT name FROM courses WHERE id=?", [id])?.name) } : {}),
      },
    })) return cancelled;
    const result = await call(ctx, "classes.update", payload);
    const link = `/?view=classes&id=${encodeURIComponent(c.id)}`;
    return { updated: true, class: classSummary(result.class || result), link };
  }, { staff: true, write: true }),

  managementTool("manage_class_members", "管理班级成员", "教师添加已有学生、移除学生、审核入班申请或重新生成邀请码。执行前需要确认。", {
    class_id: S("班级 ID 或名称"),
    action: S("操作", ["add", "remove", "approve", "reject", "regenerate_invite_code"]),
    students: A(S("学生用户名、学号或用户 ID"), "学生列表；重新生成邀请码时省略", 100),
  }, ["class_id", "action"], async (ctx, a) => {
    const c = classOf(ctx, a.class_id);
    if (ctx.user.role !== "admin" && c.owner_id !== ctx.user.id) return fail("只有班级创建者或管理员可以管理班级成员", 403);
    if (a.action === "regenerate_invite_code") {
      if (!await confirm(ctx, "确认更新邀请码", `更新「${c.name}」的邀请码，原邀请码将失效。`, { 班级: c.name })) return cancelled;
      return classSummary(await call(ctx, "classes.regenerateCode", { class_id: c.id }));
    }
    if (!a.students?.length) return fail("请指定学生");
    const students: Row[] = a.students.map((s: string) => {
      const rows = all("SELECT id,username,real_name,student_no FROM users WHERE role='student' AND (id=? OR username=? OR student_no=?)", [s, s, s]);
      if (rows.length !== 1) return fail(`找不到唯一匹配的学生：${s}`, 404);
      return rows[0];
    });
    const labels: Record<string, string> = { add: "添加学生", remove: "移除学生", approve: "通过入班申请", reject: "拒绝入班申请" };
    if (!await confirm(ctx, `确认${labels[a.action]}`, `在班级「${c.name}」中${labels[a.action]}。`, {
      班级: c.name, 学生: students.map((s) => `${s.real_name}（${s.student_no || s.username}）`),
    })) return cancelled;
    if (a.action === "add") {
      const r = await call(ctx, "classes.addStudents", { class_id: c.id, students: students.map((s) => s.username) });
      return { ok: true, added: r.added, results: (r.results || []).map((x: Row) => pick(x, ["id", "real_name", "status"])) };
    }
    const results = [];
    for (const s of students) {
      try {
        if (a.action === "remove") await call(ctx, "classes.removeStudent", { class_id: c.id, user_id: s.id });
        else await call(ctx, "classes.approve", { class_id: c.id, user_id: s.id, approve: a.action === "approve" });
        results.push({ student: s.real_name, ok: true });
      } catch (e) {
        results.push({ student: s.real_name, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return { results };
  }, { staff: true, write: true }),

  managementTool("join_or_leave_class", "加入或退出班级", "学生使用邀请码加入班级，或退出已加入的班级。执行前需要确认。", {
    action: S("操作", ["join", "leave"]),
    invite_code: S("加入班级时使用的邀请码"),
    class_id: S("退出时指定班级 ID 或名称"),
  }, ["action"], async (ctx, a) => {
    if (a.action === "join") {
      let code = a.invite_code;
      if (!code) {
        const v = await ctx.form("加入班级", [{ name: "invite_code", label: "班级邀请码", type: "text", required: true }]);
        code = v.invite_code;
      }
      const c = get("SELECT * FROM classes WHERE upper(invite_code)=?", [String(code).trim().toUpperCase()]);
      if (!c || c.archived) return fail("邀请码无效或班级已归档", 404);
      const courses = all("SELECT co.name FROM courses co JOIN class_courses cc ON cc.course_id=co.id WHERE cc.class_id=? AND co.archived=0", [c.id]);
      if (!await confirm(ctx, "确认加入班级", `加入班级「${c.name}」。`, {
        班级: c.name, 课程: courses.map((x) => x.name), 需要审核: Boolean(c.require_approval),
      })) return cancelled;
      const r = await call(ctx, "classes.join", { invite_code: code });
      return { status: r.status, class: c.name, link: "/?view=classes" };
    }
    if (!a.class_id) return fail("请指定要退出的班级");
    const c = classOf(ctx, a.class_id);
    if (!await confirm(ctx, "确认退出班级", `退出班级「${c.name}」后，可能无法继续访问该班级开设的课程。`, { 班级: c.name })) return cancelled;
    await call(ctx, "classes.leave", { class_id: c.id });
    return { left: true, class: c.name };
  }, { student: true, write: true }),

  managementTool("get_my_profile", "查看或更新个人资料", "查看当前用户的个人资料；提供修改内容时，经用户确认后更新。", {
    email: S("电子邮箱"),
    phone: S("联系电话"),
    major: S("专业"),
  }, [], async (ctx, a) => {
    const fields = ["id", "username", "real_name", "role", "student_no", "department", "email", "phone", "grade", "major", "student_category", "title", "class_name", "status"];
    const changes = pick(a, ["email", "phone", "major"]);
    if (Object.keys(changes).length) {
      if (!await confirm(ctx, "确认更新个人资料", "保存对个人资料的修改。", changes)) return cancelled;
      await call(ctx, "session.profile", changes);
    }
    return {
      user: pick(get("SELECT * FROM users WHERE id=?", [ctx.user.id]), fields),
      courses: accessibleCourses(ctx.user).map((c) => pick(c, ["id", "name"])),
      classes: accessibleClasses(ctx.user).map((c) => pick(c, ["id", "name", ...(isStaff(ctx.user) ? ["invite_code"] : [])])),
      link: "/?view=settings",
    };
  }, { write: true }),
];
