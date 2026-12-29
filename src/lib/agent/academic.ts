import { all, fail, get, insert, now, run, tx, uid, type Row } from "@/lib/core/db";
import { gradingActionHandlers } from "@/lib/platform/grading-actions";
import { CONTENT_ID } from "@/lib/platform/grading-core";
import { accessibleCourses, courseAccess, courseManage, isStaff, resolveCourse } from "@/lib/core/access";
import { dispatch } from "@/lib/platform/rpc";
import { directCourseStudents } from "@/lib/platform/util";
import { fileAccess, fileMeta, readUnits } from "@/lib/platform/files";
import { searchKnowledge, pageOf } from "@/lib/platform/rag";
import { A, B, I, MAP, N, O, S } from "./schema";
import { clip } from "./store";
import { prefixWithin } from "./tool-output";
import type { FormField, QuizParams, ToolContext, ToolDef } from "./types";

const course = S("课程 ID 或课程名称。仅在用户消息涉及特定课程时填写；查询类工具省略此参数即查询全部可访问课程");
const id = (what: string) => S(`${what} ID`);
const page = I("页码，从 1 开始", 1, 10000);
const qtypes = A(S("题型", ["single", "multi", "judge", "fill", "essay"]), "题型：single 单选、multi 多选、judge 判断、fill 填空、essay 简答", 5);

export const questionSchema = O({
  id: S("题目 ID，可省略"),
  type: S("题型", ["single", "multi", "judge", "fill", "essay"]),
  stem: S("题干"),
  options: MAP("选项，例如 {A:'...',B:'...'}"),
  answer: S("标准答案；多选用 A,B；判断题用 正确 或 错误"),
  explanation: S("解析"),
  chapter: S("章节"),
  kp: S("知识点"),
  difficulty: I("难度 1-3", 1, 5),
  points: N("分值", 0, 100),
  accepted_answers: A(S("可接受答案"), "填空题的其他可接受答案", 30),
  manual_only: B("开放题是否仅由教师人工评分"),
}, "题目", ["type", "stem", "answer"]);

function tool(
  name: string, title: string, description: string,
  properties: ToolDef["properties"], required: string[],
  execute: ToolDef["execute"], extra: Partial<ToolDef> = {},
): ToolDef {
  return { name, title, description, server: "academic", properties, required, execute, ...extra };
}

export function pick(row: any, keys: string[]): any {
  if (!row || typeof row !== "object") return row ?? null;
  const out: Row = {};
  for (const k of keys) if (row[k] !== undefined) out[k] = row[k];
  return out;
}

export function listOf(v: any, ...keys: string[]): any[] {
  if (Array.isArray(v)) return v;
  for (const k of keys) if (Array.isArray(v?.[k])) return v[k];
  return [];
}

function paginate(items: any[], p = 1, size = 20) {
  const start = (p - 1) * size;
  return {
    items: items.slice(start, start + size),
    total: items.length,
    page: p,
    has_more: start + size < items.length,
  };
}

export function courseOf(ctx: ToolContext, value?: string, mandatory = false): string | undefined {
  if (value) return resolveCourse(ctx.user, value).id;
  if (mandatory) {
    if (ctx.courseId) return courseAccess(ctx.user, ctx.courseId).id;
    return resolveCourse(ctx.user).id;
  }
  return undefined;
}

function cleanParams(p: Row): Row {
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined));
}
function rpc(ctx: ToolContext, action: string, p: Row = {}) {
  ctx.signal.throwIfAborted();
  return dispatch(ctx.user, action, cleanParams(p));
}

export function fileSummary(f: any) {
  return pick(f, ["id", "title", "file_name", "ext", "course_id", "course_name", "folder", "chapter", "kind", "size", "completed", "last_page"]);
}

export function fileLink(fileId: string, p?: number) {
  return `/?view=library&file=${encodeURIComponent(fileId)}${p ? `&page=${p}` : ""}`;
}
export function downloadLink(fileId: string) {
  return `/api/files/${encodeURIComponent(fileId)}?download=1`;
}

export function artifact(ctx: ToolContext, data: Row) {
  ctx.emit({ type: "artifact", status: "done", title: data.title, data });
}

export async function denied(ctx: ToolContext, title: string, description: string, details?: any) {
  const ok = await ctx.approve(title, description, details);
  ctx.signal.throwIfAborted();
  return !ok;
}
const rejected = { cancelled: true, message: "用户未批准此操作，未做任何更改。请勿重复提交同一请求，除非用户再次要求。" };

function homeworkSummary(h: any) {
  const out = pick(h, ["id", "course_id", "course_name", "title", "status", "start_at", "due_at", "max_score", "allow_late", "auto_grade", "classes", "question_count", "stats"]);
  if (h.description) out.description = clip(h.description, 300);
  if (h.submission) out.submission = pick(h.submission, ["id", "status", "grading_status", "score", "feedback", "late", "submitted_at", "released_at"]);
  else if ("submission" in h) out.submission = null;
  return out;
}

function submissionSummary(s: any) {
  if (!s) return null;
  return {
    ...pick(s, ["id", "user_id", "real_name", "student_no", "class_name", "content", "answers", "status", "grading_status", "score", "feedback", "late", "submitted_at", "graded_at", "released_at"]),
    attachments: (s.attachments || []).map(fileSummary),
  };
}

function normalizeQuestions(qs: any[] | undefined) {
  return qs?.map((q) => ({
    options: {}, explanation: "", chapter: "", kp: "", difficulty: 2, ...q,
  }));
}

export function readFilePage(ctx: ToolContext, fileId: string, start = 1, count = 3, offset = 0) {
  const row = fileAccess(ctx.user, fileId);
  const meta = fileMeta(ctx.user, row);
  const units = readUnits(row);
  if (!units.length) {
    return { file: fileSummary(meta), total_units: 0, units: [], message: "该文件没有可读取的文本内容" };
  }
  if (start > units.length) return fail(`起始位置超出范围，该文件共有 ${units.length} 个内容单元`);
  const out: any[] = [];
  let budget = 7500;
  let next: { start: number; offset: number } | null = null;
  for (let i = start - 1; i < units.length; i++) {
    if (out.length >= count || budget <= 200) {
      next = { start: i + 1, offset: 0 };
      break;
    }
    const u = units[i];
    const from = i === start - 1 ? Math.min(offset, u.text.length) : 0;
    // Count encoded characters so the returned cursor matches what the model actually receives.
    const text = prefixWithin(u.text, from, budget);
    const pg = pageOf(u.loc, i + 1);
    const citation = text.trim()
      ? ctx.cite({
          chunk_id: `${fileId}:${i + 1}:${from}`,
          file_id: fileId,
          title: meta.title,
          loc: u.loc || `第 ${i + 1} 部分`,
          page: pg,
          text: clip(text, 1200),
          course_name: meta.course_name || undefined,
        })
      : undefined;
    out.push({ unit: i + 1, loc: u.loc, page: pg, offset: from, text, citation });
    budget -= JSON.stringify(text).length + 100;
    if (from + text.length < u.text.length) {
      next = { start: i + 1, offset: from + text.length };
      break;
    }
    if (i + 1 < units.length) next = { start: i + 2, offset: 0 };
    else next = null;
  }
  return { file: fileSummary(meta), total_units: units.length, units: out, next };
}

function classNames(ctx: ToolContext, ids: string[] = []) {
  return ids.map((cid) => {
    const c = get("SELECT name FROM classes WHERE id=?", [cid]);
    return c ? { id: cid, name: c.name } : { id: cid, name: cid };
  });
}

async function findSubmission(ctx: ToolContext, submissionId: string) {
  const s = get("SELECT homework_id FROM submissions WHERE id=?", [submissionId]);
  if (!s) return fail("提交记录不存在", 404);
  const detail = await rpc(ctx, "homework.get", { id: s.homework_id, submission_id: submissionId });
  const sub = (detail.submissions || []).find((x: any) => x.id === submissionId);
  if (!sub) return fail("无权查看该提交记录", 403);
  return { detail, sub };
}

function normalizeDifficulty(v: any): number | undefined {
  if (v == null || v === "") return undefined;
  if (typeof v === "number") return v;
  const m: Record<string, number> = { easy: 1, medium: 2, hard: 3, 简单: 1, 基础: 1, 中等: 2, 中等难度: 2, 困难: 3, 较难: 3 };
  if (m[String(v)]) return m[String(v)];
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

async function collectQuiz(ctx: ToolContext, a: Row): Promise<Required<Pick<QuizParams, "course_id" | "count">> & QuizParams> {
  let p: QuizParams = {
    course_id: a.course_id,
    count: a.count,
    difficulty: normalizeDifficulty(a.difficulty),
    types: a.types,
    chapter: a.chapter,
    topic: a.topic,
    kind: a.kind,
    source: a.source,
  };

  if (ctx.quizParams) {
    let known: QuizParams | null = null;
    try {
      known = await ctx.quizParams();
    } catch (e) {
      if (ctx.signal.aborted) throw e;
    }
    // Use only parameters grounded in the user's request, so invented defaults
    // from the model cannot suppress the interactive form.
    if (known) p = {
      course_id: known.course_id,
      count: known.count ?? (known.any_count ? a.count ?? 5 : undefined),
      difficulty: known.difficulty ?? (known.any_difficulty ? a.difficulty ?? 2 : undefined),
      types: known.types,
      chapter: known.chapter || a.chapter,
      topic: known.topic || a.topic,
      kind: known.kind || a.kind,
      source: known.source || a.source,
    };
    if (!p.course_id && ctx.courseId) p.course_id = ctx.courseId;
  }

  const courses = accessibleCourses(ctx.user);
  if (!courses.length) return fail("当前没有可访问的课程，无法生成练习");
  if (p.course_id) {
    try {
      p.course_id = resolveCourse(ctx.user, p.course_id).id;
    } catch {
      p.course_id = undefined;
    }
  }

  const fields: FormField[] = [];
  if (!p.course_id) {
    fields.push({
      name: "course_id", label: "课程", type: "select", required: true,
      options: courses.map((c) => ({ label: c.name, value: c.id })),
      ...(courses.length === 1 ? { default: courses[0].id } : {}),
    });
  }
  if (!p.count) fields.push({ name: "count", label: "题目数量", type: "number", required: true, default: 5, min: 1, max: 30 });
  if (!p.difficulty) {
    fields.push({
      name: "difficulty", label: "难度", type: "select", required: true, default: "2",
      options: [
        { label: "简单", value: "1" },
        { label: "中等", value: "2" },
        { label: "较难", value: "3" },
        { label: "混合难度", value: "mixed" },
      ],
    });
  }
  let mixed = false;
  if (fields.length) {
    const values = await ctx.form("设置练习参数", fields, "请补充以下信息，提交后将继续生成题目。");
    if (!p.course_id) p.course_id = resolveCourse(ctx.user, String(values.course_id)).id;
    if (!p.count) p.count = Number(values.count);
    if (!p.difficulty) {
      if (values.difficulty === "mixed") mixed = true;
      else p.difficulty = normalizeDifficulty(values.difficulty);
    }
  }
  if (!p.count || p.count < 1 || p.count > 30) return fail("题目数量应在 1 到 30 之间");
  ctx.rememberQuiz?.({ ...p, ...(mixed ? { any_difficulty: true } : {}) });
  return { ...p, course_id: p.course_id!, count: p.count };
}

export const academicTools: ToolDef[] = [
  tool("list_courses", "查看课程列表", "列出当前用户可访问的课程、教师、进度和资料数量。", {}, [], async (ctx) => {
    const list = listOf(await rpc(ctx, "courses.list"), "courses");
    return list.map((c) => pick(c, ["id", "name", "code", "description", "teacher_name", "textbook", "chapter_count", "file_count", "question_count", "progress", "classes", "student_count"]));
  }),

  tool("get_course", "查看课程详情", "读取课程介绍、章节、知识点、课程资料和班级。", { course_id: course }, ["course_id"], async (ctx, a) => {
    const d = await rpc(ctx, "courses.get", { course_id: courseOf(ctx, a.course_id, true) });
    return {
      course: pick(d.course, ["id", "name", "code", "description", "teacher_name", "textbook", "credits", "progress", "chapter_count", "file_count"]),
      chapters: (d.chapters || []).map((c: any) => ({
        id: c.id, title: c.title,
        knowledge_points: (c.knowledge_points || []).map((k: any) => typeof k === "string" ? k : pick(k, ["id", "title", "description"])),
        files: (c.files || []).map(fileSummary),
      })),
      classes: (d.classes || []).map((c: any) => pick(c, ["id", "name", "student_count"])),
      announcements: (d.announcements || []).slice(0, 5).map((x: any) => pick(x, ["id", "title", "content", "created_at"])),
      recent_files: (d.recent_files || []).slice(0, 10).map(fileSummary),
    };
  }),

  tool("get_knowledge_graph", "查看知识图谱", "获取课程章节与知识点之间的关系及掌握情况。", { course_id: course }, ["course_id"],
    async (ctx, a) => rpc(ctx, "knowledge.graph", { course_id: courseOf(ctx, a.course_id, true) })),

  tool("get_dashboard", "查看学习概览", "获取当前用户的待办作业、测评、公告、近期资料和统计概览。", {}, [], async (ctx) => {
    const d = await rpc(ctx, "dashboard.get");
    return {
      ...d,
      homework: (d.homework || []).slice(0, 15).map(homeworkSummary),
      recent_files: (d.recent_files || []).slice(0, 10).map(fileSummary),
    };
  }),

  tool("search_knowledge", "检索课程知识", "在用户有权访问的课程资料和个人资料中进行语义与关键词检索。回答课程问题时应优先使用。可指定文件范围。", {
    query: S("检索问题或关键词"),
    course_id: course,
    file_ids: A(S("文件 ID"), "限定检索的文件", 20),
    limit: I("返回条数，默认 6", 1, 12),
  }, ["query"], async (ctx, a) => {
    const result = await searchKnowledge(ctx.user, {
      deep: true,
      query: a.query,
      courseId: courseOf(ctx, a.course_id) || null,
      fileIds: a.file_ids,
      limit: a.limit || 6,
      signal: ctx.signal,
    });
    return {
      mode: result.mode,
      warnings: result.warnings,
      hits: result.hits.map((h) => ({
        citation: ctx.cite({
          chunk_id: h.chunk_id, file_id: h.file_id, title: h.title, loc: h.loc,
          page: h.page, text: clip(h.text, 1200), course_name: h.course_name,
        }),
        file_id: h.file_id, title: h.title, course_name: h.course_name, loc: h.loc, page: h.page,
        text: clip(h.text, 1600),
      })),
    };
  }),

  tool("list_files", "查找资料文件", "列出课程资料、个人文件或附件，可按关键词、文件夹和章节筛选。", {
    course_id: course, query: S("文件名或内容关键词"), folder: S("文件夹"),
    chapter: S("章节"), kind: S("文件类型", ["course", "personal", "attachment", "artifact"]), page,
  }, [], async (ctx, a) => {
    const files = listOf(await rpc(ctx, "files.list", {
      course_id: courseOf(ctx, a.course_id), query: a.query, folder: a.folder, chapter: a.chapter, kind: a.kind,
    }), "files", "items");
    return paginate(files.map(fileSummary), a.page || 1, 30);
  }),

  tool("read_file", "阅读文件", "分页读取文件文本。start 是内容单元序号（通常对应页码）。若返回 next，可继续读取；长单元使用 offset。", {
    file_id: id("文件"), start: I("起始内容单元，从 1 开始", 1), count: I("读取单元数，默认 3", 1, 10),
    offset: I("起始单元内的字符偏移", 0),
  }, ["file_id"], async (ctx, a) => readFilePage(ctx, a.file_id, a.start || 1, a.count || 3, a.offset || 0)),

  tool("list_homework", "查看作业列表", "列出作业、截止时间、提交状态和成绩。默认查询全部可访问课程。", {
    course_id: course, class_id: id("班级"),
    status: S("可选：pending 学生未完成的作业或教师待批改的作业；submitted 已提交；graded 已批改；returned 已退回；draft 草稿；published 已发布；closed 已关闭；all 全部"),
    page,
  }, [], async (ctx, a) => {
    const teacherPending = isStaff(ctx.user) && ["pending", "missing"].includes(String(a.status || ""));
    let list = listOf(await rpc(ctx, "homework.list", {
      course_id: courseOf(ctx, a.course_id), class_id: a.class_id,
      status: teacherPending ? undefined : a.status,
    }), "homework", "items");
    if (teacherPending) list = list.filter((h) => Number(h.stats?.pending || 0) > 0);
    return paginate(list.map(homeworkSummary), a.page || 1, 20);
  }),

  tool("get_homework", "阅读作业详情", "读取作业要求、题目、附件、自己的作答与反馈；教师还可查看学生提交记录。", {
    homework_id: id("作业"),
    submission_id: S("教师查看某位学生的提交记录 ID"),
  }, ["homework_id"], async (ctx, a) => {
    const d = await rpc(ctx, "homework.get", { id: a.homework_id, submission_id: a.submission_id });
    if (a.submission_id && d.submissions) {
      d.submissions = d.submissions.filter((s: any) => s.id === a.submission_id);
      if (!d.submissions.length) return fail("找不到该提交记录", 404);
    }
    return {
      homework: {
        ...homeworkSummary(d.homework),
        description: d.homework.description,
        rubric: d.homework.rubric,
        attachments: (d.homework.attachments || []).map(fileSummary),
      },
      questions: d.questions || [],
      submission: submissionSummary(d.submission),
      ...(d.submissions ? { submissions: d.submissions.map(submissionSummary) } : {}),
      link: `/?view=homework&id=${encodeURIComponent(a.homework_id)}`,
    };
  }),

  tool("save_homework_draft", "保存作业草稿", "保存学生自己的作业草稿，不会正式提交。未提供的字段保留原草稿内容。", {
    homework_id: id("作业"), content: S("作答内容"), answers: MAP("题目 ID 到答案的映射"),
    attachment_ids: A(S("文件 ID"), "附件文件 ID", 20),
  }, ["homework_id"], async (ctx, a) => {
    const d = await rpc(ctx, "homework.get", { id: a.homework_id });
    const prev = d.submission;
    if (prev && ["submitted", "graded"].includes(prev.status)) return fail("该作业已经提交，不能覆盖为草稿");
    const result = await rpc(ctx, "homework.submit", {
      id: a.homework_id,
      content: a.content ?? prev?.content ?? "",
      answers: { ...(prev?.answers || {}), ...(a.answers || {}) },
      attachment_ids: a.attachment_ids ?? (prev?.attachments || []).map((f: any) => f.id),
      draft: true,
    });
    const link = `/?view=homework&id=${encodeURIComponent(a.homework_id)}`;
    artifact(ctx, { kind: "homework", id: a.homework_id, title: `${d.homework.title}（草稿）`, link });
    return { saved: true, submission: submissionSummary(result), link };
  }, { student: true, write: true }),

  tool("submit_homework", "提交作业", "正式提交学生作业。必须先获得用户确认；工具会自动弹出确认界面。未提供的答案使用已保存草稿。", {
    homework_id: id("作业"), content: S("作答内容"), answers: MAP("题目 ID 到答案的映射"),
    attachment_ids: A(S("文件 ID"), "附件文件 ID", 20),
  }, ["homework_id"], async (ctx, a) => {
    const d = await rpc(ctx, "homework.get", { id: a.homework_id });
    const prev = d.submission;
    const content = a.content ?? prev?.content ?? "";
    const answers = { ...(prev?.answers || {}), ...(a.answers || {}) };
    const attachmentIds: string[] = a.attachment_ids ?? (prev?.attachments || []).map((f: any) => f.id);
    if (!content.trim() && !Object.values(answers).some((v) => String(v ?? "").trim()) && !attachmentIds.length)
      return fail("作业内容为空，无法提交");
    const attachments = attachmentIds.map((fid) => fileSummary(fileMeta(ctx.user, fileAccess(ctx.user, fid))));
    const details = {
      作业: d.homework.title,
      课程: d.homework.course_name,
      截止时间: d.homework.due_at || "无",
      作答内容: content,
      题目答案: (d.questions || []).map((q: any, i: number) => ({
        序号: i + 1, 题目: q.stem, 答案: answers[q.id] ?? "未作答",
      })),
      附件: attachments.map((f) => f.title),
    };
    if (await denied(ctx, "确认提交作业", `即将正式提交《${d.homework.title}》，请核对作答内容。`, details)) return rejected;
    const result = await rpc(ctx, "homework.submit", {
      id: a.homework_id, content, answers, attachment_ids: attachmentIds, draft: false,
    });
    const link = `/?view=homework&id=${encodeURIComponent(a.homework_id)}`;
    artifact(ctx, { kind: "homework", id: a.homework_id, title: d.homework.title, link });
    return { submitted: true, submission: submissionSummary(result), link };
  }, { student: true, write: true }),

  tool("save_teacher_homework", "创建或编辑作业", "教师创建作业或编辑已有作业。可保存为草稿，或在确认后发布。每次执行都需要教师确认。", {
    homework_id: S("已有作业 ID；创建时省略"),
    course_id: course, title: S("作业标题"), description: S("作业要求"),
    start_at: S("开始时间，ISO 8601，建议带时区"),
    due_at: S("截止时间，ISO 8601，建议带时区"),
    max_score: N("满分，默认 100", 1, 1000), allow_late: B("是否允许迟交"),
    auto_grade: B("是否自动批改选择题、判断题和有确定答案的填空题，默认开启；无论是否开启都需要教师复核"),
    class_ids: A(S("班级 ID"), "发布班级 ID", 50),
    attachment_ids: A(S("文件 ID"), "附件文件 ID", 20),
    questions: A(questionSchema, "作业题目", 50),
    question_ids: A(S("题库题目 ID"), "从题库选择的题目", 50),
    rubric: S("评分标准"), publish: B("是否立即发布，默认保存草稿"),
  }, [], async (ctx, a) => {
    let prev: any = null;
    if (a.homework_id) prev = await rpc(ctx, "homework.get", { id: a.homework_id });
    const h = prev?.homework;
    const courseId = courseOf(ctx, a.course_id || h?.course_id, true)!;
    const c = courseManage(ctx.user, courseId);
    const title = a.title || h?.title;
    if (!title) return fail("请提供作业标题");
    const classIds: string[] = a.class_ids ?? (h?.classes || []).map((x: any) => x.id);
    const publish = a.publish === true;
    const direct = directCourseStudents(courseId).some((s) => !s.class_id);
    if (publish && !classIds.length && !direct) return fail("发布作业需要指定至少一个班级");
    const payload: Row = {
      id: a.homework_id,
      course_id: courseId,
      title,
      description: a.description ?? h?.description ?? "",
      start_at: a.start_at ?? h?.start_at ?? undefined,
      auto_grade: a.auto_grade ?? (h ? h.auto_grade == null || Boolean(h.auto_grade) : true),
      due_at: a.due_at ?? h?.due_at ?? undefined,
      max_score: a.max_score ?? h?.max_score ?? 100,
      allow_late: a.allow_late ?? (h ? Boolean(h.allow_late) : true),
      class_ids: classIds,
      attachment_ids: a.attachment_ids ?? (h?.attachments || []).map((f: any) => f.id),
      questions: a.questions ? normalizeQuestions(a.questions) : undefined,
      question_ids: a.question_ids,
      rubric: a.rubric ?? h?.rubric ?? "",
      publish,
    };
    const details = {
      课程: c.name, 标题: title, 要求: payload.description, 截止时间: payload.due_at || "无",
      满分: payload.max_score, 班级: classNames(ctx, classIds), 自动批改客观题: payload.auto_grade,
      ...(payload.start_at ? { 开始时间: payload.start_at } : {}),
      题目: payload.questions || prev?.questions || [], 题库题目: payload.question_ids || [],
      评分标准: payload.rubric, 操作: publish ? "保存并发布" : h?.status === "published" ? "更新已发布作业" : "保存草稿",
    };
    const visible = publish || h?.status === "published";
    if (await denied(ctx, visible ? "确认发布作业" : "确认保存作业", `${visible ? "将向学生发布或更新" : "将保存"}《${title}》。`, details)) return rejected;
    const result = await rpc(ctx, "homework.save", payload);
    const hw = result?.homework || result;
    const hid = hw?.id || a.homework_id;
    const link = `/?view=homework&id=${encodeURIComponent(hid)}`;
    artifact(ctx, { kind: "homework", id: hid, title, link });
    return { homework: hw?.title ? homeworkSummary(hw) : result, link };
  }, { staff: true, write: true }),

  tool("publish_homework", "发布作业", "教师发布已有作业草稿到指定班级，需要确认。", {
    homework_id: id("作业"), class_ids: A(S("班级 ID"), "发布班级；省略则使用已有班级", 50),
    auto_grade: B("是否自动批改客观题；省略则使用作业已有设置"),
  }, ["homework_id"], async (ctx, a) => {
    const d = await rpc(ctx, "homework.get", { id: a.homework_id });
    courseManage(ctx.user, d.homework.course_id);
    const ids: string[] = a.class_ids ?? (d.homework.classes || []).map((c: any) => c.id);
    if (!ids.length && !directCourseStudents(d.homework.course_id).some((s) => !s.class_id)) return fail("请指定发布班级");
    const auto = a.auto_grade ?? (d.homework.auto_grade == null || Boolean(d.homework.auto_grade));
    if (await denied(ctx, "确认发布作业", `将《${d.homework.title}》发布给所选班级。`, {
      作业: d.homework.title, 课程: d.homework.course_name, 班级: classNames(ctx, ids),
      截止时间: d.homework.due_at || "无", 题目数量: (d.questions || []).length, 自动批改客观题: auto,
    })) return rejected;
    const result = await rpc(ctx, "homework.publish", { id: a.homework_id, class_ids: ids, auto_grade: auto });
    const link = `/?view=homework&id=${encodeURIComponent(a.homework_id)}`;
    artifact(ctx, { kind: "homework", id: a.homework_id, title: d.homework.title, link });
    return { published: true, result, link };
  }, { staff: true, write: true }),

  tool("suggest_homework_grade", "生成批改建议", "教师获取某份作业开放题的 AI 参考分和评分分析，不会改变或发布成绩。", {
    submission_id: id("提交记录"), question_id: id("题目"),
  }, ["submission_id"], async (ctx, a) => {
    await findSubmission(ctx, a.submission_id);
    return rpc(ctx, "grading.ai", { submission_id: a.submission_id, question_id: a.question_id });
  }, { staff: true }),

  tool("grade_homework", "批改作业", "教师为作业提交记录评分并确认复核，或退回作业。默认不公布成绩；只有教师明确要求时才设置 release。逐题批改可使用 review_submission。执行前需要确认。", {
    submission_id: id("提交记录"), score: N("总分", 0, 1000), feedback: S("评语与反馈"),
    return: B("是否退回学生修改"), release: B("复核后是否公布成绩，默认 false"),
  }, ["submission_id"], async (ctx, a) => {
    const { detail, sub } = await findSubmission(ctx, a.submission_id);
    const max = Number(detail.homework.max_score || 100);
    if (a.score > max) return fail(`分数不能超过满分 ${max}`);
    if (a.return && !String(a.feedback || "").trim()) return fail("请填写退回修改的意见");
    if (!a.return && a.score === undefined) return fail("请提供分数");
    const release = !a.return && a.release === true;
    if (await denied(ctx, a.return ? "确认退回作业" : release ? "确认复核并公布成绩" : "确认复核成绩", `批改 ${sub.real_name || "学生"} 的《${detail.homework.title}》。`, {
      学生: sub.real_name, 作业: detail.homework.title,
      ...(!a.return ? { 分数: `${a.score} / ${max}`, 公布成绩: release } : {}),
      反馈: a.feedback || "", 退回修改: Boolean(a.return), 学生作答: clip(sub.content || JSON.stringify(sub.answers || {}), 2000),
    })) return rejected;
    if (a.return) return { returned: true, result: await rpc(ctx, "grading.return", { submission_id: a.submission_id, feedback: a.feedback }) };
    const result = tx(() => {
      const contentOnly = !(detail.questions || []).length;
      gradingActionHandlers["grading.review"](ctx.user, cleanParams({
        submission_id: a.submission_id,
        ...(contentOnly ? { scores: { [CONTENT_ID]: a.score } } : { total_score: a.score }),
        feedback: a.feedback,
      }));
      if (release) gradingActionHandlers["grading.release"](ctx.user, { submission_id: a.submission_id });
      return get("SELECT id,status,score,reviewed_at,released_at FROM submissions WHERE id=?", [a.submission_id]);
    });
    return { graded: true, released: release, result };
  }, { staff: true, write: true }),

  tool("remind_homework", "提醒未交作业", "教师向尚未提交作业的学生发送提醒，需要确认。", {
    homework_id: id("作业"),
  }, ["homework_id"], async (ctx, a) => {
    const d = await rpc(ctx, "homework.get", { id: a.homework_id });
    courseManage(ctx.user, d.homework.course_id);
    if (await denied(ctx, "确认发送提醒", `向未提交《${d.homework.title}》的学生发送提醒。`, {
      作业: d.homework.title, 统计: d.homework.stats,
    })) return rejected;
    return rpc(ctx, "homework.remind", { id: a.homework_id });
  }, { staff: true, write: true }),

  tool("list_assessments", "查看测评与成绩", "列出测评、练习及成绩记录。", {
    course_id: course, kind: S("测评类型", ["pre", "post", "ability", "practice"]), page,
  }, [], async (ctx, a) => {
    const list = listOf(await rpc(ctx, "assessments.list", { course_id: courseOf(ctx, a.course_id), kind: a.kind }), "assessments", "items");
    return paginate(list.map((x) => pick(x, ["id", "course_id", "course_name", "title", "kind", "status", "due_at", "question_count", "classes", "attempt", "stats", "created_at"])), a.page || 1, 20);
  }),

  tool("get_assessment", "阅读测评详情", "读取测评题目、作答结果和成绩。未提交的测评不会返回答案。", {
    assessment_id: id("测评"), attempt_id: id("作答记录"),
  }, ["assessment_id"], async (ctx, a) => {
    const d = await rpc(ctx, "assessments.get", { id: a.assessment_id, attempt_id: a.attempt_id });
    return { ...d, link: `/?view=assessment&kind=${encodeURIComponent(d.assessment.kind)}&id=${encodeURIComponent(a.assessment_id)}` };
  }),

  tool("generate_assessment", "生成练习或测评", "生成练习或测评并保存。用户未明确课程、题量或难度时省略这些参数，直接调用本工具，系统会弹出表单收集缺失信息。不要自行猜测默认值。学生只能创建自主练习；教师创建的是草稿。", {
    course_id: course,
    count: I("题目数量，1-30", 1, 30),
    difficulty: I("难度：1 简单，2 中等，3 较难", 1, 5),
    kind: S("类型", ["practice", "pre", "post", "ability"]),
    title: S("标题"), chapter: S("章节"), topic: S("主题或知识点"),
    types: qtypes,
    source: S("题目来源：bank 题库、ai 生成、mixed 混合、wrong 错题", ["bank", "ai", "mixed", "wrong"]),
    time_limit: I("时间限制（分钟）", 0, 300),
    class_ids: A(S("班级 ID"), "教师可指定班级", 50),
    auto_grade: B("教师测评是否自动批改客观题，默认开启"),
  }, [], async (ctx, a) => {
    const p = await collectQuiz(ctx, a);
    const kind = p.kind || "practice";
    if (!isStaff(ctx.user) && kind !== "practice") return fail("学生只能创建自主练习", 403);
    const result = await rpc(ctx, "assessments.generate", {
      course_id: p.course_id, kind, title: a.title, chapter: p.chapter, topic: p.topic,
      count: p.count, types: p.types, difficulty: p.difficulty, source: p.source || "mixed",
      time_limit: a.time_limit, class_ids: a.class_ids,
      auto_grade: isStaff(ctx.user) ? a.auto_grade : undefined,
    });
    const aid = result?.id || result?.assessment?.id;
    if (!aid) return result;
    const d = await rpc(ctx, "assessments.get", { id: aid });
    const link = `/?view=assessment&kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(aid)}`;
    artifact(ctx, { kind: "assessment", id: aid, title: d.assessment.title, link });
    return {
      id: aid, title: d.assessment.title, kind, status: d.assessment.status,
      course: d.assessment.course_name, question_count: (d.questions || []).length,
      questions: (d.questions || []).map((q: any) => pick(q, isStaff(ctx.user)
        ? ["id", "type", "stem", "options", "answer", "explanation", "difficulty", "kp"]
        : ["id", "type", "stem", "options", "difficulty", "kp"])),
      link,
    };
  }, { write: true }),

  tool("publish_assessment", "发布测评", "教师发布测评到班级，需要确认。", {
    assessment_id: id("测评"), class_ids: A(S("班级 ID"), "班级 ID", 50), due_at: S("截止时间，ISO 8601"),
    auto_grade: B("是否自动批改客观题；省略则使用测评已有设置"),
  }, ["assessment_id", "class_ids"], async (ctx, a) => {
    const d = await rpc(ctx, "assessments.get", { id: a.assessment_id });
    courseManage(ctx.user, d.assessment.course_id);
    const auto = a.auto_grade ?? (d.assessment.auto_grade == null || Boolean(d.assessment.auto_grade));
    if (await denied(ctx, "确认发布测评", `发布测评《${d.assessment.title}》。`, {
      测评: d.assessment.title, 班级: classNames(ctx, a.class_ids), 截止时间: a.due_at || "无",
      题目数量: (d.questions || []).length, 自动批改客观题: auto,
    })) return rejected;
    const result = await rpc(ctx, "assessments.publish", { id: a.assessment_id, class_ids: a.class_ids, due_at: a.due_at, auto_grade: auto });
    const link = `/?view=assessment&kind=${encodeURIComponent(d.assessment.kind)}&id=${encodeURIComponent(a.assessment_id)}`;
    artifact(ctx, { kind: "assessment", id: a.assessment_id, title: d.assessment.title, link });
    return { published: true, result, link };
  }, { staff: true, write: true }),

  tool("grade_assessment", "批改测评", "教师批改或改判学生测评并确认复核。默认不公布成绩；只有教师明确要求时才设置 release。执行前需要确认。", {
    assessment_id: id("测评"), attempt_id: id("作答记录"),
    scores: { type: "object", description: "题目 ID 到分数的映射", additionalProperties: { type: "number" } },
    feedback: S("反馈"), release: B("复核后是否公布成绩，默认 false"),
  }, ["assessment_id", "attempt_id", "scores"], async (ctx, a) => {
    const d = await rpc(ctx, "assessments.get", { id: a.assessment_id, attempt_id: a.attempt_id });
    courseManage(ctx.user, d.assessment.course_id);
    const attempt = (d.attempts || []).find((x: any) => x.id === a.attempt_id) || (d.attempt?.id === a.attempt_id ? d.attempt : null);
    if (!attempt) return fail("找不到该作答记录", 404);
    if (await denied(ctx, a.release ? "确认复核并公布测评成绩" : "确认复核测评成绩", `批改 ${attempt.real_name || "学生"} 的《${d.assessment.title}》。`, {
      学生: attempt.real_name, 分数: a.scores, 反馈: a.feedback || "", 公布成绩: Boolean(a.release),
    })) return rejected;
    return tx(() => {
      const r = gradingActionHandlers["grading.review"](ctx.user, cleanParams({
        attempt_id: a.attempt_id, scores: a.scores, feedback: a.feedback,
      }));
      if (a.release) return gradingActionHandlers["grading.release"](ctx.user, { attempt_id: a.attempt_id });
      return r;
    });
  }, { staff: true, write: true }),

  tool("search_questions", "检索题库", "按课程、关键词、章节、知识点、标签、题型或难度检索题库。", {
    course_id: course, query: S("关键词"), chapter: S("章节"), kp: S("知识点"),
    tag: S("标签"),
    type: S("题型", ["single", "multi", "judge", "fill", "essay"]),
    types: qtypes,
    difficulty: I("难度", 1, 5),
    status: S("教师可筛选题目状态", ["all", "public", "private", "draft"]),
    usage: S("教师可筛选使用情况", ["all", "used", "unused", "homework", "assessment", "active"]),
    sort: S("排序", ["oldest", "newest", "updated", "difficulty_asc", "difficulty_desc", "points_asc", "points_desc", "chapter", "type", "usage_desc", "usage_asc"]),
    page, page_size: I("每页数量，默认 10", 1, 50),
  }, [], async (ctx, a) => rpc(ctx, "questions.list", {
    ...a, course_id: courseOf(ctx, a.course_id), page: a.page || 1, page_size: a.page_size || 10,
  })),

  tool("get_analytics", "分析学习情况", "获取学习分析：成绩趋势、章节和知识点掌握度、薄弱环节；教师可查看班级学生情况。", {
    course_id: course, class_id: id("班级"),
  }, [], async (ctx, a) => rpc(ctx, "analytics.get", { course_id: courseOf(ctx, a.course_id), class_id: a.class_id })),

  tool("list_wrong_questions", "查看错题", "查看错题、当时的答案和错误次数。", {
    course_id: course, mastered: B("是否已掌握；省略返回全部"), page,
  }, [], async (ctx, a) => {
    const list = listOf(await rpc(ctx, "wrong.list", { course_id: courseOf(ctx, a.course_id), mastered: a.mastered }), "items", "wrong");
    return paginate(list, a.page || 1, 15);
  }),

  tool("update_wrong_question", "更新错题状态", "将错题标记为已掌握或未掌握。", {
    wrong_id: id("错题"), mastered: B("是否已掌握"),
  }, ["wrong_id", "mastered"], async (ctx, a) => rpc(ctx, "wrong.update", { id: a.wrong_id, mastered: a.mastered }), { write: true }),

  tool("list_classes", "查看班级", "列出当前用户的班级。", {}, [], async (ctx) => {
    const list = listOf(await rpc(ctx, "classes.list"), "classes");
    return list.map((c) => pick(c, ["id", "name", "grade", "major", "term", "description", "student_count", "pending_count", "courses", "owner_name"]));
  }),

  tool("get_class", "查看班级详情", "读取班级详情；教师可查看学生列表，并可进一步查看指定学生的学习情况。", {
    class_id: id("班级"), student_id: id("学生"),
  }, ["class_id"], async (ctx, a) => {
    if (a.student_id) {
      if (!isStaff(ctx.user)) return fail("需要教师权限", 403);
      return rpc(ctx, "classes.student", { class_id: a.class_id, user_id: a.student_id });
    }
    const d = await rpc(ctx, "classes.get", { class_id: a.class_id });
    return {
      ...d,
      homework: (d.homework || []).map(homeworkSummary),
      assessments: (d.assessments || []).map((x: any) => pick(x, ["id", "title", "kind", "status", "due_at", "stats"])),
    };
  }),

  tool("list_announcements", "查看公告", "查看课程或班级公告。", { course_id: course, page }, [], async (ctx, a) => {
    return paginate(listOf(await rpc(ctx, "announcements.list", { course_id: courseOf(ctx, a.course_id) }), "announcements", "items"), a.page || 1, 15);
  }),

  tool("publish_announcement", "发布公告", "教师发布课程或班级公告，需要确认。", {
    course_id: course, class_id: id("班级"), title: S("公告标题"), content: S("公告内容"),
  }, ["title", "content"], async (ctx, a) => {
    const cid = a.course_id ? courseOf(ctx, a.course_id) : undefined;
    if (!cid && !a.class_id) return fail("请指定课程或班级");
    if (await denied(ctx, "确认发布公告", `发布公告《${a.title}》。`, {
      课程: cid ? courseAccess(ctx.user, cid).name : undefined,
      班级: a.class_id ? classNames(ctx, [a.class_id]) : undefined,
      标题: a.title, 内容: a.content,
    })) return rejected;
    return rpc(ctx, "announcements.save", { course_id: cid, class_id: a.class_id, title: a.title, content: a.content });
  }, { staff: true, write: true }),

  tool("list_discussions", "查看课程讨论", "查看课程讨论及回复。", {
    course_id: course, query: S("关键词"), page,
  }, [], async (ctx, a) => {
    return paginate(listOf(await rpc(ctx, "discussions.list", { course_id: courseOf(ctx, a.course_id), query: a.query }), "discussions", "items"), a.page || 1, 10);
  }),

  tool("post_discussion", "发布讨论或回复", "以当前用户身份发布课程讨论或回复，需要用户确认。", {
    course_id: course, parent_id: id("父讨论"), title: S("讨论标题"), content: S("内容"),
  }, ["course_id", "content"], async (ctx, a) => {
    const cid = courseOf(ctx, a.course_id, true)!;
    if (await denied(ctx, "确认发布讨论", "此内容将对课程成员可见。", {
      课程: courseAccess(ctx.user, cid).name, 标题: a.title || "", 内容: a.content, 回复讨论: a.parent_id || "无",
    })) return rejected;
    return rpc(ctx, "discussions.save", { course_id: cid, parent_id: a.parent_id, title: a.title, content: a.content });
  }, { write: true }),

  tool("list_notifications", "查看通知", "查看当前用户的通知。", {}, [], async (ctx) => {
    return listOf(await rpc(ctx, "notifications.list"), "notifications", "items").slice(0, 30);
  }),

  tool("list_notes", "查看笔记", "查看或搜索个人笔记；提供 note_id 时读取单条完整笔记。", {
    course_id: course, query: S("关键词"), note_id: id("笔记"), page,
  }, [], async (ctx, a) => {
    const list = listOf(await rpc(ctx, "notes.list", { course_id: courseOf(ctx, a.course_id), query: a.query }), "notes", "items");
    if (a.note_id) {
      const n = list.find((x) => x.id === a.note_id);
      if (!n) return fail("笔记不存在或无权访问", 404);
      return n;
    }
    return paginate(list.map((n) => ({ ...pick(n, ["id", "title", "course_id", "course_name", "file_id", "updated_at"]), content: clip(n.content, 600) })), a.page || 1, 15);
  }),

  tool("save_note", "保存笔记", "创建或更新个人学习笔记。更新时默认整体替换原内容；补充内容请用 append，局部修改请用 find 和 replace，无需重新提交全文。", {
    note_id: id("笔记"), course_id: course, file_id: id("关联文件"), title: S("标题；更新时可省略"), content: S("Markdown 内容；append 时为要追加的内容"),
    append: B("为 true 时把 content 追加到原笔记末尾"),
    find: S("局部修改：原笔记中只出现一次的文字"), replace: S("局部修改：替换成的文字"),
  }, [], async (ctx, a) => {
    if (!a.note_id) {
      if (!a.title || !a.content) return fail("创建笔记需要标题和内容");
    } else {
      const old = get("SELECT title,content FROM notes WHERE id=? AND user_id=?", [a.note_id, ctx.user.id]);
      if (!old) return fail("笔记不存在或无权访问", 404);
      let content: string = old.content || "";
      if (a.find) {
        const parts = content.split(a.find);
        if (parts.length !== 2) return fail(parts.length < 2 ? "原笔记中没有找到要替换的文字" : "要替换的文字在原笔记中出现多次，请提供更长的片段");
        content = parts.join(a.replace ?? "");
      } else if (a.append) content = [content, a.content].filter(Boolean).join("\n\n");
      else if (a.content !== undefined) content = a.content;
      a = { ...a, title: a.title || old.title, content };
    }
    const result = await rpc(ctx, "notes.save", {
      id: a.note_id, course_id: a.course_id ? courseOf(ctx, a.course_id) : a.note_id ? undefined : ctx.courseId || undefined,
      file_id: a.file_id, title: a.title, content: a.content,
    });
    const n = result?.note || result;
    artifact(ctx, { kind: "note", id: n?.id || a.note_id, title: a.title, content: a.content, link: "/?view=notes" });
    return { saved: true, note: n };
  }, { write: true }),

  tool("list_calendar", "查看学习日程", "查看个人学习日程，可按日期范围筛选。", {
    from: S("开始日期 YYYY-MM-DD"), to: S("结束日期 YYYY-MM-DD"),
  }, [], async (ctx, a) => {
    let list = listOf(await rpc(ctx, "events.list"), "events", "items");
    if (a.from) list = list.filter((e) => String(e.start_at).slice(0, 10) >= a.from);
    if (a.to) list = list.filter((e) => String(e.start_at).slice(0, 10) <= a.to);
    return list.sort((x, y) => String(x.start_at).localeCompare(String(y.start_at)));
  }),

  tool("save_calendar_event", "保存学习日程", "创建或更新学习计划、复习安排或日程。", {
    event_id: id("日程"), course_id: course, title: S("标题"), description: S("说明"),
    start_at: S("开始时间，ISO 8601，带时区"), done: B("是否完成"),
  }, ["title", "start_at"], async (ctx, a) => {
    return rpc(ctx, "events.save", {
      id: a.event_id, course_id: courseOf(ctx, a.course_id) ?? (a.event_id ? undefined : ctx.courseId || undefined),
      title: a.title, description: a.description, start_at: a.start_at, done: a.done,
    });
  }, { write: true }),

  tool("list_flashcards", "查看记忆卡片", "查看个人记忆卡片。", {
    course_id: course, deck: S("卡片组名称"), page,
  }, [], async (ctx, a) => {
    let list = listOf(await rpc(ctx, "cards.list", { course_id: courseOf(ctx, a.course_id) }), "cards", "items");
    if (a.deck) list = list.filter((c) => c.deck === a.deck);
    return paginate(list, a.page || 1, 30);
  }),

  tool("create_flashcards", "创建记忆卡片", "创建并保存一组记忆卡片，用于主动回忆和复习。", {
    course_id: course, deck: S("卡片组名称"),
    cards: A(O({ front: S("正面：问题或概念"), back: S("背面：答案或解释") }, "卡片", ["front", "back"]), "卡片列表", 50),
  }, ["cards"], async (ctx, a) => saveCards(ctx, a), { write: true }),

  tool("review_flashcard", "记录卡片复习", "记录用户对一张记忆卡片的复习结果。", {
    card_id: id("卡片"), remembered: B("是否记住"),
  }, ["card_id", "remembered"], async (ctx, a) => rpc(ctx, "cards.review", { id: a.card_id, remembered: a.remembered }), { write: true }),

  tool("manage_memory", "管理长期记忆", "读取、保存或删除用户的长期记忆。仅在用户明确要求记住，或用户表达了稳定的学习偏好时保存；不要保存密码等敏感信息。", {
    action: S("操作", ["list", "save", "delete"]),
    content: S("要记住的内容"), memory_id: id("记忆"),
  }, ["action"], async (ctx, a) => {
    if (a.action === "list") return { memories: all("SELECT id,content,created_at FROM memories WHERE user_id=? ORDER BY created_at DESC", [ctx.user.id]) };
    if (a.action === "save") return { memory: addMemory(ctx.user.id, a.content) };
    if (!a.memory_id) return fail("请提供记忆 ID");
    const m = get("SELECT * FROM memories WHERE id=? AND user_id=?", [a.memory_id, ctx.user.id]);
    if (!m) return fail("记忆不存在", 404);
    if (await denied(ctx, "确认删除记忆", "删除这条长期记忆？", { 内容: m.content })) return rejected;
    run("DELETE FROM memories WHERE id=? AND user_id=?", [a.memory_id, ctx.user.id]);
    return { deleted: true };
  }, { write: true }),

  tool("delete_personal_item", "删除个人学习记录", "删除用户自己的笔记、记忆卡片或日程，需要确认。", {
    kind: S("类型", ["note", "flashcard", "calendar"]), id: id("记录"),
  }, ["kind", "id"], async (ctx, a) => {
    const table = a.kind === "note" ? "notes" : a.kind === "flashcard" ? "flashcards" : "events";
    const row = get(`SELECT * FROM ${table} WHERE id=? AND user_id=?`, [a.id, ctx.user.id]);
    if (!row) return fail("记录不存在或无权访问", 404);
    if (await denied(ctx, "确认删除", "删除后无法恢复。", { 内容: row.title || row.front || a.id })) return rejected;
    const action = a.kind === "note" ? "notes.delete" : a.kind === "flashcard" ? "cards.delete" : "events.delete";
    return rpc(ctx, action, { id: a.id });
  }, { write: true }),
];

export function addMemory(userId: string, content: unknown) {
  const text = typeof content === "string" ? content.trim() : "";
  if (!text) return fail("请填写要记住的内容");
  if (text.length > 2000) return fail("单条记忆不能超过 2000 字");
  const existing = get("SELECT id,content,created_at FROM memories WHERE user_id=? AND content=?", [userId, text]);
  if (existing) return existing;
  const m = { id: uid("mem"), user_id: userId, content: text, created_at: now() };
  insert("memories", m);
  return { id: m.id, content: m.content, created_at: m.created_at };
}

export async function saveCards(ctx: ToolContext, a: Row) {
  if (!a.cards?.length) return fail("请至少提供一张卡片");
  const courseId = courseOf(ctx, a.course_id) ?? ctx.courseId ?? undefined;
  if (courseId) courseAccess(ctx.user, courseId);
  const deck = a.deck || "学习卡片";
  const result = await rpc(ctx, "cards.save", { course_id: courseId, deck, cards: a.cards });
  artifact(ctx, {
    kind: "cards", id: result?.id, title: deck,
    content: JSON.stringify(a.cards), cards: a.cards, deck,
    link: "/?view=tools",
  });
  return { saved: true, deck, count: a.cards.length, cards: a.cards };
}
