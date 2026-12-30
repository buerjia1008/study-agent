import { fail, get, parse, tx, type Row } from "@/lib/core/db";
import { courseManage } from "@/lib/core/access";
import { gradingActionHandlers, selection } from "@/lib/platform/grading-actions";
import { kindOf, loadRecord, manageRecord, taskLink } from "@/lib/platform/grading-core";
import { requireTask, type TaskKind } from "@/lib/platform/util";
import { courseOf, pick, questionSchema } from "./academic";
import { call, cancelled, classOf, clean, confirm, managedCourse, managementTool as tool } from "./management";
import { A, B, I, N, O, S } from "./schema";
import type { ToolContext, ToolDef } from "./types";

const labels: Record<string, string> = {
  missing: "未提交", draft: "草稿", in_progress: "作答中", returned: "已退回",
  pending_review: "待批阅", reviewed: "已批阅，待公布", released: "已公布",
};
const typeField = S("任务类型：homework 作业，assessment 测评；省略时根据 ID 自动识别", ["homework", "assessment"]);
const page = I("页码，从 1 开始", 1, 10000);

function recordKind(id: string, type?: string): TaskKind {
  if (type) return kindOf(type);
  if (get("SELECT id FROM submissions WHERE id=?", [id])) return "homework";
  if (get("SELECT id FROM attempts WHERE id=?", [id])) return "assessment";
  return fail(`找不到提交记录：${id}`, 404);
}

function findTask(ctx: ToolContext, value: string, type?: string): { kind: TaskKind; task: Row } {
  const kinds: TaskKind[] = type ? [kindOf(type)] : ["homework", "assessment"];
  const matches: { kind: TaskKind; task: Row }[] = [];
  for (const kind of kinds) {
    const table = kind === "homework" ? "homework" : "assessments";
    const row = get(`SELECT id FROM ${table} WHERE id=?`, [value]);
    if (row) matches.push({ kind, task: requireTask(ctx.user, kind, value) });
  }
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) return fail("请指定任务类型");
  return fail(`找不到作业或测评：${value}`, 404);
}

const short = (v: unknown, n = 1200) => {
  const s = String(v ?? "");
  return s.length > n ? s.slice(0, n) + "…" : s;
};

function compact(r: any) {
  if (!r || !Array.isArray(r.items)) return r;
  return { ...r, items: r.items.slice(0, 50), ...(r.items.length > 50 ? { truncated: true } : {}) };
}

export const gradingTools: ToolDef[] = [
  tool("list_grades", "查询成绩与批阅进度", "查询成绩册。学生只能看到已公布的成绩；教师可筛选待批阅、已复核和已公布的提交。", {
    course_id: S("课程 ID 或名称"), class_id: S("班级 ID 或名称"),
    task_type: S("任务类型", ["homework", "assessment", "all"]),
    task_id: S("作业或测评 ID"),
    state: S("状态", ["all", "missing", "draft", "in_progress", "returned", "pending_review", "reviewed", "released", "submitted"]),
    query: S("任务名称、学生姓名或学号"),
    late: B("是否迟交"),
    min_score: N("最低百分制成绩", 0, 100), max_score: N("最高百分制成绩", 0, 100),
    sort: S("排序", ["submitted_desc", "submitted_asc", "score_desc", "score_asc", "student", "title"]),
    include_practice: B("学生是否包含自主练习"),
    page,
  }, [], async (ctx, a) => {
    const r = await call(ctx, "grades.list", {
      ...a,
      course_id: courseOf(ctx, a.course_id),
      class_id: a.class_id ? classOf(ctx, a.class_id).id : undefined,
      page: a.page || 1, page_size: 20,
    });
    return {
      items: r.items.map((x: Row) => ({
        ...pick(x, ["task_type", "task_id", "record_id", "title", "course_name", "state", "score", "max_score", "late", "submitted_at", "released_at", "ready", "pending_items", "pending_appeals", "link"]),
        ...(ctx.user.role !== "student" ? pick(x, ["user_id", "real_name", "student_no", "class_name"]) : {}),
        status_label: labels[x.state] || x.state,
      })),
      total: r.total, page: r.page, total_pages: r.total_pages, counts: r.counts, stats: r.stats,
      link: "/?view=grades",
    };
  }),

  tool("get_grading_detail", "查看逐题批阅详情", "查看一份作业或测评的逐题作答与评分。教师可查看参考评分；学生在成绩公布前只能看到待批阅状态。", {
    record_id: S("作业提交记录 ID 或测评作答记录 ID"), task_type: typeField,
  }, ["record_id"], async (ctx, a) => {
    const kind = recordKind(a.record_id, a.task_type);
    const d = await call(ctx, "grading.get", { task_type: kind, record_id: a.record_id });
    const staff = ctx.user.role !== "student";
    return {
      task_type: kind,
      task: d.task,
      record: { ...d.record, content: String(d.record.content || ""), attachments: (d.record.attachments || []).map((f: Row) => pick(f, ["id", "title"])) },
      state: d.state, status_label: labels[d.state] || d.state,
      score: d.score, feedback: d.feedback,
      questions: (d.questions || []).map((q: Row, i: number) => {
        const item = staff ? d.grading?.items?.find((x: Row) => x.question_id === q.id) : d.results?.find((x: Row) => x.question_id === q.id);
        return {
          number: i + 1,
          ...pick(q, ["id", "type", "options", "answer", "accepted_answers", "explanation", "points", "manual_only", "kp"]),
          stem: q.stem,
          user_answer: String(d.record.answers?.[q.id] ?? item?.user_answer ?? ""),
          ...(item ? { result: item } : {}),
        };
      }),
      ...(staff ? { complete: d.complete, total_override: d.grading?.total_override ?? null, history: (d.history || []).slice(0, 10).map((h: Row) => pick(h, ["action", "actor_name", "created_at"])) } : {}),
      appeals: d.appeals,
      link: taskLink(kind, loadRecord(kind, a.record_id).task),
    };
  }),

  tool("review_submission", "逐题批改与复核", "教师保存评分草稿、修改自动评分或确认复核。可采纳开放题的 AI 参考分。默认不公布成绩，只有教师明确要求时才设置 release。执行前需要确认。", {
    record_id: S("提交记录 ID"), task_type: typeField,
    items: A(O({
      question_id: S("题目 ID"),
      score: N("该题得分，不能超过该题满分", 0, 1000),
      feedback: S("逐题评语"),
    }, "逐题评分", ["question_id"]), "要评分或改判的题目", 100),
    total_score: N("直接设置总分；仅在教师明确指定总分时使用", 0, 1000),
    feedback: S("总体评语"),
    adopt_ai: B("采纳尚未评分题目的 AI 参考分；仅人工评分的题目不会被采纳"),
    mode: S("draft 保存草稿；review 确认复核，默认 review", ["draft", "review"]),
    release: B("复核后是否公布给学生，默认 false"),
  }, ["record_id"], async (ctx, a) => {
    const kind = recordKind(a.record_id, a.task_type);
    const { task, record } = manageRecord(ctx.user, kind, a.record_id);
    const d = await call(ctx, "grading.get", { task_type: kind, record_id: record.id });
    const entries: Row[] = [];
    if (a.adopt_ai) {
      for (const item of d.grading?.items || []) {
        const q = d.questions.find((x: Row) => x.id === item.question_id);
        if (item.score == null && item.ai && !q?.manual_only)
          entries.push({ question_id: item.question_id, score: item.ai.score, feedback: item.feedback || item.ai.analysis, adopt_ai: true });
      }
    }
    for (const e of a.items || []) {
      const item = d.grading?.items?.find((x: Row) => x.question_id === e.question_id);
      if (!item) return fail(`题目不存在：${e.question_id}`);
      if (e.score !== undefined && e.score > item.max_score) return fail(`题目 ${e.question_id} 的得分不能超过 ${item.max_score}`);
      const i = entries.findIndex((x) => x.question_id === e.question_id);
      if (i >= 0) entries.splice(i, 1);
      entries.push({ ...e, ...(e.score !== undefined ? { override: true } : {}) });
    }
    const draft = a.mode === "draft";
    if (draft && a.release) return fail("保存草稿时不能公布成绩");
    if (a.total_score !== undefined && a.total_score > d.task.max_score) return fail(`总分不能超过 ${d.task.max_score}`);
    const payload = clean({
      task_type: kind, record_id: record.id,
      item_scores: entries.length ? entries : undefined,
      total_score: a.total_score, feedback: a.feedback,
    });
    if (draft && !entries.length && a.total_score === undefined && a.feedback === undefined) return fail("请提供要保存的评分或评语");
    const preview = (d.grading?.items || []).map((item: Row, i: number) => {
      const e = entries.find((x) => x.question_id === item.question_id);
      const q = d.questions.find((x: Row) => x.id === item.question_id);
      return {
        题号: i + 1, 题目: short(q?.stem, 100), 原得分: item.score ?? "未评分",
        得分: e?.score ?? item.score ?? "未评分", 满分: item.max_score,
        ...(e?.feedback !== undefined ? { 评语: e.feedback } : {}),
      };
    });
    if (!await confirm(ctx, draft ? "确认保存评分草稿" : a.release ? "确认复核并公布成绩" : "确认复核通过",
      record.released_at ? "该成绩已公布。修改后将撤回原成绩，需要重新复核。" : a.release ? "复核通过后将向学生公布成绩。" : "成绩暂不向学生公布。",
      {
        任务: task.title, 学生: d.record.real_name, 逐题评分: preview,
        ...(a.total_score !== undefined ? { 指定总分: a.total_score } : {}),
        总体评语: a.feedback ?? d.feedback ?? "",
        公布成绩: Boolean(a.release),
      })) return cancelled;
    const result = tx(() => {
      const reviewed: any = gradingActionHandlers[draft ? "grading.save" : "grading.review"](
        ctx.user, { ...payload, revision: d.grading?.revision },
      );
      if (a.release) return gradingActionHandlers["grading.release"](ctx.user, { task_type: kind, record_id: record.id });
      return reviewed;
    });
    return { result, link: taskLink(kind, task) };
  }, { staff: true, write: true }),

  tool("batch_grade_submissions", "批量批改与成绩公布", "教师批量自动批改、确认复核、公布成绩或撤回成绩。指定 record_ids，或指定 task_id 和 all 处理该任务。执行前需要确认。", {
    action: S("auto 自动批改；review 确认复核；release 公布已复核成绩；review_and_release 复核并公布；withdraw 撤回已公布成绩", ["auto", "review", "release", "review_and_release", "withdraw"]),
    task_type: typeField,
    task_id: S("作业或测评 ID"),
    record_ids: A(S("提交记录 ID"), "提交记录", 1000),
    all: B("处理 task_id 对应的全部提交"),
    preserve_manual: B("自动批改时是否保留教师人工评分，默认 true"),
    reason: S("撤回成绩的原因"),
  }, ["action"], async (ctx, a) => {
    let kind: TaskKind;
    let taskId = a.task_id as string | undefined;
    if (taskId) kind = findTask(ctx, taskId, a.task_type).kind;
    else if (a.record_ids?.length) kind = recordKind(a.record_ids[0], a.task_type);
    else return fail("请指定任务或提交记录");
    if (!a.record_ids?.length && !(taskId && a.all)) return fail("请指定提交记录，或设置 all 处理整个任务");
    const refs = selection(ctx.user, a.record_ids?.length
      ? { task_type: kind, record_ids: a.record_ids }
      : { task_type: kind, task_id: taskId, all: true });
    const rows = refs.map((ref) => {
      const { task, record } = manageRecord(ctx.user, ref.kind, ref.id);
      if (taskId && task.id !== taskId) return fail("提交记录不属于指定任务");
      return { task, record, ref };
    });
    const selected = rows.filter(({ record }) => {
      if (a.action === "review") return !record.reviewed_at;
      if (a.action === "release") return !record.released_at;
      if (a.action === "withdraw") return Boolean(record.released_at);
      if (a.action === "review_and_release") return !record.released_at;
      return true;
    });
    if (!selected.length) return { ok: true, count: 0, message: "没有需要处理的提交记录" };
    const names: Record<string, string> = {
      auto: "自动批改", review: "确认复核", release: "公布成绩",
      review_and_release: "复核并公布成绩", withdraw: "撤回成绩",
    };
    const items = selected.map(({ ref }) => ({ task_type: ref.kind, record_id: ref.id }));
    if (!await confirm(ctx, `确认${names[a.action]}`, `将对 ${selected.length} 份提交执行${names[a.action]}。`, {
      提交记录: selected.slice(0, 100).map(({ task, record }) => ({
        任务: task.title,
        学生: get("SELECT real_name FROM users WHERE id=?", [record.user_id])?.real_name || "",
        分数: record.score ?? "待评分",
      })),
      ...(a.action === "auto" ? { 保留人工评分: a.preserve_manual !== false } : {}),
      ...(a.reason ? { 原因: a.reason } : {}),
    })) return cancelled;
    if (a.action === "review_and_release") {
      const result = tx(() => {
        const reviewed: any = gradingActionHandlers["grading.review"](ctx.user, { items, skip_invalid: true });
        const ready = reviewed.items.map((x: Row) => ({ task_type: x.task_type, record_id: x.record_id }));
        const released: any = ready.length ? gradingActionHandlers["grading.release"](ctx.user, { items: ready }) : { count: 0, skipped: [], items: [] };
        return { ...released, skipped: [...reviewed.skipped, ...released.skipped] };
      });
      return compact(result);
    }
    return compact(await call(ctx, `grading.${a.action}`, {
      items, skip_invalid: true, preserve_manual: a.preserve_manual, reason: a.reason,
    }));
  }, { staff: true, write: true }),

  tool("suggest_assessment_grade", "生成测评参考评分", "教师为测评中的开放题生成 AI 参考分和评分分析，不改变正式成绩。", {
    attempt_id: S("测评作答记录 ID"), question_id: S("指定题目 ID，省略则处理全部可智能评分的开放题"),
  }, ["attempt_id"], async (ctx, a) => call(ctx, "grading.ai", { task_type: "assessment", record_id: a.attempt_id, question_id: a.question_id }), { staff: true }),

  tool("correct_task_answer", "更正标准答案并重新批改", "更正已发布作业或测评中的标准答案，并重新批改已有提交。重新批改后需要教师复核。执行前需要确认。", {
    task_id: S("作业或测评 ID"), task_type: typeField, question_id: S("题目 ID"),
    answer: S("更正后的标准答案；多选用 A,B；判断题用 正确 或 错误"),
    accepted_answers: A(S("可接受答案"), "其他可接受的答案，将替换原有列表", 30),
    explanation: S("解析"),
    preserve_manual: B("是否保留教师人工改判，默认 true"),
    update_bank: B("是否同步更新题库，默认 false"),
  }, ["task_id", "question_id", "answer"], async (ctx, a) => {
    const { kind } = findTask(ctx, a.task_id, a.task_type);
    const task = requireTask(ctx.user, kind, a.task_id, true);
    const q = parse<Row[]>(task.questions_json, []).find((x) => x.id === a.question_id);
    if (!q) return fail("题目不存在", 404);
    if (!await confirm(ctx, "确认更正答案并重新批改", "更正后将重新批改该任务的已有提交。已公布成绩会撤回，等待教师重新复核。", {
      任务: task.title, 题目: q.stem, 原答案: q.answer, 新答案: a.answer,
      ...(a.accepted_answers ? { 其他可接受答案: a.accepted_answers } : {}),
      保留人工评分: a.preserve_manual !== false, 同步题库: Boolean(a.update_bank),
    })) return cancelled;
    const r = await call(ctx, "grading.correct", { ...a, task_type: kind, task_id: task.id });
    return { ok: r.ok, count: r.count, question: pick(r.question, ["id", "stem", "answer", "accepted_answers", "explanation"]), changes: r.changes.slice(0, 50), link: taskLink(kind, task) };
  }, { staff: true, write: true }),

  tool("return_submission", "退回提交", "教师退回学生的作业或测评，并说明修改意见。执行前需要确认。", {
    record_id: S("提交记录 ID"), task_type: typeField, feedback: S("退回修改的意见"),
  }, ["record_id", "feedback"], async (ctx, a) => {
    const kind = recordKind(a.record_id, a.task_type);
    const { task, record } = manageRecord(ctx.user, kind, a.record_id);
    if (!await confirm(ctx, "确认退回提交", "退回后学生可以修改并重新提交。", {
      任务: task.title, 学生: get("SELECT real_name FROM users WHERE id=?", [record.user_id])?.real_name || "", 修改意见: a.feedback,
    })) return cancelled;
    return call(ctx, "grading.return", { task_type: kind, record_id: record.id, feedback: a.feedback });
  }, { staff: true, write: true }),

  tool("list_grade_appeals", "查询成绩申诉", "查询成绩申诉及处理结果。学生只能查看自己的申诉。", {
    course_id: S("课程 ID 或名称"), task_id: S("作业或测评 ID"),
    status: S("申诉状态", ["all", "pending", "accepted", "rejected", "cancelled"]),
    query: S("关键词"), page,
  }, [], async (ctx, a) => ({
    ...await call(ctx, "appeals.list", { ...a, course_id: courseOf(ctx, a.course_id) }),
    link: "/?view=grades&tab=appeals",
  })),

  tool("submit_grade_appeal", "提交或撤销成绩申诉", "学生对已公布成绩提出申诉，或撤销待处理的申诉。执行前需要确认。", {
    action: S("create 提交申诉，cancel 撤销申诉", ["create", "cancel"]),
    record_id: S("提交申诉时的提交记录 ID"), task_type: typeField,
    question_id: S("有疑问的题目 ID，省略表示针对整份成绩"),
    content: S("申诉理由。保留用户原话中的关键事实和用词，不要改写成不含原词的摘要"), appeal_id: S("撤销时的申诉 ID"),
  }, ["action"], async (ctx, a) => {
    if (a.action === "cancel") {
      if (!a.appeal_id) return fail("请指定申诉 ID");
      const ap = get("SELECT * FROM grade_appeals WHERE id=? AND user_id=?", [a.appeal_id, ctx.user.id]);
      if (!ap) return fail("找不到该申诉", 404);
      if (!await confirm(ctx, "确认撤销申诉", "撤销后该申诉将不再处理。", { 申诉理由: ap.content })) return cancelled;
      return call(ctx, "appeals.cancel", { id: ap.id });
    }
    if (!a.record_id || !a.content) return fail("请提供提交记录和申诉理由");
    const kind = recordKind(a.record_id, a.task_type);
    const d = await call(ctx, "grading.get", { task_type: kind, record_id: a.record_id });
    if (d.state !== "released") return fail("只能对已公布的正式成绩提出申诉", 409);
    const q = a.question_id ? d.questions.find((x: Row) => x.id === a.question_id) : null;
    if (a.question_id && !q) return fail("申诉题目不存在");
    if (!await confirm(ctx, "确认提交成绩申诉", "申诉将发送给任课教师。", {
      任务: d.task.title, 当前成绩: d.score, ...(q ? { 题目: q.stem } : {}), 申诉理由: a.content,
    })) return cancelled;
    return call(ctx, "appeals.create", { task_type: kind, record_id: a.record_id, question_id: a.question_id, content: a.content });
  }, { student: true, write: true }),

  tool("resolve_grade_appeal", "处理成绩申诉", "教师接受或驳回成绩申诉并回复学生。执行前需要确认。", {
    appeal_id: S("申诉 ID"), status: S("处理结果", ["accepted", "rejected"]),
    response: S("给学生的回复"),
    reopen: B("接受申诉后是否撤回成绩并重新批阅"),
  }, ["appeal_id", "status", "response"], async (ctx, a) => {
    const ap = get("SELECT * FROM grade_appeals WHERE id=?", [a.appeal_id]);
    if (!ap) return fail("申诉不存在", 404);
    const { task, record } = manageRecord(ctx.user, kindOf(ap.task_type), ap.record_id, true);
    if (!await confirm(ctx, "确认处理成绩申诉", "处理结果将通知学生。", {
      任务: task.title, 学生: get("SELECT real_name FROM users WHERE id=?", [record.user_id])?.real_name || "",
      申诉理由: ap.content, 处理结果: a.status === "accepted" ? "接受" : "驳回",
      回复: a.response, 重新批阅: a.status === "accepted" && Boolean(a.reopen),
    })) return cancelled;
    return call(ctx, "appeals.resolve", { id: ap.id, status: a.status, response: a.response, reopen: a.reopen });
  }, { staff: true, write: true }),

  tool("manage_teaching_task", "管理作业与测评", "教师延长截止时间、关闭、重新开放或复制作业与测评，或提醒未提交的学生。执行前需要确认。", {
    task_id: S("作业或测评 ID"), task_type: typeField,
    action: S("操作", ["extend", "close", "reopen", "duplicate", "remind"]),
    due_at: S("新的截止时间，ISO 8601，建议带时区"),
    reopen: B("延长截止时间时是否重新开放已关闭任务"),
    title: S("复制后的新标题"),
  }, ["task_id", "action"], async (ctx, a) => {
    const { kind, task } = findTask(ctx, a.task_id, a.task_type);
    courseManage(ctx.user, task.course_id);
    if (a.action === "extend" && !a.due_at) return fail("请提供新的截止时间");
    const names: Record<string, string> = { extend: "延长截止时间", close: "关闭任务", reopen: "重新开放", duplicate: "复制为新草稿", remind: "提醒未提交学生" };
    if (!await confirm(ctx, `确认${names[a.action]}`, `${names[a.action]}：《${task.title}》。`, {
      任务: task.title, 原截止时间: task.due_at || "无",
      ...(a.due_at ? { 新截止时间: a.due_at } : {}),
      ...(a.title ? { 新标题: a.title } : {}),
    })) return cancelled;
    let r: any;
    if (a.action === "extend") r = await call(ctx, "tasks.extend", { task_type: kind, id: task.id, due_at: a.due_at, reopen: a.reopen });
    else if (a.action === "reopen") r = await call(ctx, "tasks.reopen", { task_type: kind, id: task.id, due_at: a.due_at });
    else if (a.action === "duplicate") r = await call(ctx, "tasks.duplicate", { task_type: kind, id: task.id, title: a.title });
    else if (a.action === "close") r = await call(ctx, kind === "homework" ? "homework.close" : "assessments.close", { id: task.id });
    else r = await call(ctx, kind === "homework" ? "homework.remind" : "assessments.remind", { id: task.id });
    const target = a.action === "duplicate" ? get(`SELECT * FROM ${kind === "homework" ? "homework" : "assessments"} WHERE id=?`, [r.id]) : task;
    return { result: r, link: taskLink(kind, target || task) };
  }, { staff: true, write: true }),

  tool("save_bank_question", "新增或编辑题库题目", "教师新增题目或修改题库中的题目。已发布任务中的题目快照不会随之改变；需要重新批改时使用 correct_task_answer。执行前需要确认。", {
    course_id: S("课程 ID 或名称"),
    question_id: S("已有题目 ID；新增时省略"),
    question: O({
      ...questionSchema.properties,
      accepted_answers: A(S("可接受答案"), "填空题的其他可接受答案", 30),
      manual_only: B("开放题是否仅由教师人工评分"),
      tags: A(S("标签"), "标签", 20),
      status: S("public 学生可见，private 仅教师可见，draft 草稿", ["public", "private", "draft"]),
    }, "题目内容；编辑时只需提供要修改的字段"),
  }, ["question"], async (ctx, a) => {
    const existing = a.question_id ? get("SELECT * FROM questions WHERE id=?", [a.question_id]) : null;
    if (a.question_id && !existing) return fail("题目不存在", 404);
    const c = managedCourse(ctx, a.course_id || existing?.course_id);
    const { id: _id, ...q } = a.question;
    if (!existing && (!q.type || !q.stem || q.answer === undefined)) return fail("新增题目需要题型、题干和答案");
    if (!await confirm(ctx, "确认保存题目", `将题目保存到《${c.name}》题库。`, { 课程: c.name, 题目: q })) return cancelled;
    return call(ctx, "questions.save", { ...q, id: existing?.id, course_id: c.id });
  }, { staff: true, write: true }),

  tool("batch_manage_questions", "批量管理题库", "教师批量公开、隐藏、删除题目，或修改难度、分值和分类。执行前需要确认。", {
    question_ids: A(S("题目 ID"), "题目列表", 200),
    operation: S("操作", ["publish", "unpublish", "delete", "difficulty", "points", "classify"]),
    difficulty: I("难度", 1, 5), points: N("分值", 0.5, 1000),
    chapter: S("章节"), kp: S("知识点"), tags: A(S("标签"), "标签", 20),
    tag_mode: S("标签修改方式", ["replace", "add", "remove"]),
  }, ["question_ids", "operation"], async (ctx, a) => {
    if (!a.question_ids.length) return fail("请选择题目");
    const rows = a.question_ids.map((id: string) => {
      const q = get("SELECT id,course_id,stem FROM questions WHERE id=?", [id]);
      if (!q) return fail(`题目不存在：${id}`, 404);
      courseManage(ctx.user, q.course_id);
      return q;
    });
    const names: Record<string, string> = { publish: "公开题目", unpublish: "隐藏题目", delete: "删除题目", difficulty: "修改难度", points: "修改分值", classify: "修改分类" };
    const { question_ids, ...rest } = a;
    if (!await confirm(ctx, `确认${names[a.operation]}`, `将对 ${rows.length} 道题执行${names[a.operation]}。`, {
      题目: rows.slice(0, 30).map((q: Row) => short(q.stem, 120)), 修改内容: rest,
    })) return cancelled;
    return call(ctx, "questions.batch", { ids: question_ids, ...rest });
  }, { staff: true, write: true }),
];
