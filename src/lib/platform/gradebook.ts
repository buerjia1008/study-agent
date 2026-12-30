import { all, fail, get, insert, now, parse, tx, uid, update, type Row } from "../core/db";
import { classAccess, classStudents, courseManage, isStaff, notify, requireStaff, type User } from "../core/access";
import { attachmentMetas } from "./files";
import {
  autoEnabled, calculatedScore, completeGrading, gradeState, gradingQuestions, history, invalidateReview,
  attemptFeedback, gradingSelect, kindOf, loadRecord, manageRecord, prefetchAttemptFeedback, readGrading, recordTable, resultsOf, startTime,
  taskColumn, taskLink, taskMax, taskTable,
} from "./grading-core";
import { hideQuestion, hideQuestions, isLocked, isSelfAssessment, lockedQuestions, resultVisible } from "./questions";
import { paginate, toCSV } from "./question-bank";
import {
  avg, bool, canSeeTask, groupBy, latestAttempts, courseIds, courseName, date, directCourseStudents, J, marks, must,
  requireTask, round, setTaskClasses, taskClassIds, taskStudents, text, uniq, userName,
  visibleTaskClasses, type Handlers, type TaskKind,
} from "./util";

const stateLabels: Record<string, string> = {
  missing: "未提交", draft: "草稿", in_progress: "作答中", returned: "已退回",
  pending_review: "待批阅", reviewed: "已批阅，待公布", released: "已公布",
};

function collect(u: User, p: Row) {
  const cs = courseIds(u, p.course_id || p.course);
  const rows: Row[] = [];
  const tasks: Row[] = [];
  if (!cs.length) return { rows, tasks };
  let classMembers: Set<string> | null = null;
  if (p.class_id && p.class_id !== "__direct__") {
    classAccess(u, String(p.class_id));
    classMembers = new Set(classStudents([String(p.class_id)]).map((s) => s.id as string));
    for (const c of cs)
      for (const s of directCourseStudents(c)) if (s.class_id === p.class_id) classMembers.add(s.id);
  }
  const kinds: TaskKind[] = p.task_type && p.task_type !== "all" ? [kindOf(p.task_type)] : ["homework", "assessment"];
  const names = new Map(all("SELECT id,name FROM courses").map((c) => [c.id as string, c.name as string]));

  for (const kind of kinds) {
    const list = all(`SELECT * FROM ${taskTable(kind)} WHERE course_id IN (${marks(cs)}) AND status<>'draft' ORDER BY created_at DESC,rowid DESC`, cs);
    for (const task of list) {
      if (p.task_id && task.id !== String(p.task_id)) continue;
      if (!canSeeTask(u, kind, task)) continue;
      const self = kind === "assessment" && isSelfAssessment(task);
      if (self && !(u.role === "student" && bool(p.include_practice))) continue;
      if (p.kind && p.kind !== "all") {
        if (p.kind === "homework" ? kind !== "homework" : kind !== "assessment" || task.kind !== p.kind) continue;
      }
      const classes = visibleTaskClasses(u, kind, task);
      if (p.class_id && p.class_id !== "__direct__" && !taskClassIds(kind, task.id).includes(String(p.class_id))) continue;
      const max = taskMax(kind, task);
      const taskInfo = {
        id: task.id, task_type: kind, title: task.title, course_id: task.course_id,
        course_name: names.get(task.course_id) || "", kind: kind === "homework" ? "homework" : task.kind,
        status: task.status, due_at: task.due_at, max_score: max,
      };
      tasks.push(taskInfo);

      const columns = kind === "homework"
        ? "id,user_id,status,score,late,submitted_at,reviewed_at,released_at"
        : "id,user_id,status,score,submitted_at,reviewed_at,released_at";
      const allRecords = u.role === "student"
        ? all(`SELECT ${columns} FROM ${recordTable(kind)} WHERE ${taskColumn(kind)}=? AND user_id=? ORDER BY rowid DESC`, [task.id, u.id])
        : all(`SELECT ${columns} FROM ${recordTable(kind)} WHERE ${taskColumn(kind)}=? ORDER BY rowid DESC`, [task.id]);
      const students: Row[] = u.role === "student"
        ? [{ id: u.id, real_name: u.real_name, student_no: u.student_no, class_id: classes[0]?.id || "", class_name: classes.map((c) => c.name).join("、") }]
        : taskStudents(u, kind, task);

      const byUser = groupBy(allRecords, (r) => r.user_id);
      const staff = isStaff(u);
      const link = taskLink(kind, task);
      for (const s of students) {
        if (classMembers && !classMembers.has(s.id)) continue;
        if (p.class_id === "__direct__" && !s.direct) continue;
        if (p.student_id && s.id !== String(p.student_id)) continue;
        const mine = byUser.get(s.id) || [];
        const chosen: (Row | null)[] = mine.length
          ? (bool(p.all_attempts) ? mine : [mine[0]])
          : [null];
        for (const r of chosen) {
          let state = gradeState(kind, task, r);
          const released = state === "released";
          const studentHidden = u.role === "student" && !released;
          let score: number | null = r?.score == null ? null : Number(r.score);
          if (studentHidden || !r || ["draft", "in_progress", "returned"].includes(r.status)) score = null;
          if (u.role === "student" && state === "reviewed") state = "pending_review";
          rows.push({
            key: `${kind}:${task.id}:${s.id}:${r?.id || "none"}`,
            task_type: kind, task_id: task.id, record_id: r?.id || null,
            title: task.title, course_id: task.course_id, course_name: taskInfo.course_name,
            kind: taskInfo.kind, task_status: task.status, due_at: task.due_at,
            user_id: s.id, real_name: s.real_name, student_no: s.student_no || "",
            class_id: s.class_id || "", class_name: s.class_name || "",
            state, status: r?.status || "missing",
            score, max_score: max,
            percentage: score == null ? null : round((score / max) * 100, 1),
            late: Boolean(r?.late),
            submitted_at: r?.submitted_at || null,
            released_at: released ? r?.released_at || null : null,
            ...(staff ? { reviewed_at: r?.reviewed_at || null, ready: false, pending_items: 0 } : {}),
            self_practice: self,
            link,
          });
        }
      }
    }
  }
  return { rows, tasks };
}

const zhCollator = new Intl.Collator("zh-CN");
const compare = new Intl.Collator().compare;

function filtered(u: User, p: Row) {
  const { rows, tasks } = collect(u, p);
  const query = String(p.query || "").trim().toLowerCase();
  const appealCounts = new Map<string, number>();
  for (const a of all("SELECT task_type,record_id,COUNT(*) n FROM grade_appeals WHERE status='pending' GROUP BY task_type,record_id"))
    appealCounts.set(`${a.task_type}:${a.record_id}`, Number(a.n));

  let list = rows.filter((r) => {
    if (query && !`${r.title} ${r.real_name} ${r.student_no} ${r.course_name} ${r.class_name}`.toLowerCase().includes(query)) return false;
    if (p.late !== undefined && p.late !== "" && bool(p.late) !== r.late) return false;
    if (p.min_score !== undefined && p.min_score !== "" && (r.percentage == null || r.percentage < Number(p.min_score))) return false;
    if (p.max_score !== undefined && p.max_score !== "" && (r.percentage == null || r.percentage > Number(p.max_score))) return false;
    return true;
  });
  const counts: Record<string, number> = { all: list.length };
  for (const r of list) counts[r.state] = (counts[r.state] || 0) + 1;
  if (p.state && p.state !== "all") {
    if (p.state === "submitted") list = list.filter((r) => ["pending_review", "reviewed", "released"].includes(r.state));
    else list = list.filter((r) => r.state === p.state);
  }
  list = list.map((r) => ({ ...r, pending_appeals: appealCounts.get(`${r.task_type}:${r.record_id}`) || 0 }));
  const sort = String(p.sort || "submitted_desc");
  list.sort((a, b) => {
    switch (sort) {
      case "score_desc": return (b.percentage ?? -1) - (a.percentage ?? -1);
      case "score_asc": return (a.percentage ?? 101) - (b.percentage ?? 101);
      case "student": return zhCollator.compare(String(a.student_no || a.real_name), String(b.student_no || b.real_name));
      case "submitted_asc": return compare(String(a.submitted_at || "9999"), String(b.submitted_at || "9999"));
      case "title": return zhCollator.compare(String(a.title), String(b.title));
      default: return compare(String(b.submitted_at || ""), String(a.submitted_at || ""));
    }
  });
  return { list, counts, tasks };
}

function fillGradeReady(items: Row[]) {
  for (const kind of ["homework", "assessment"] as TaskKind[]) {
    const ids = items
      .filter((r) => r.task_type === kind && r.record_id && ["submitted", "graded"].includes(r.status))
      .map((r) => r.record_id as string);
    if (!ids.length) continue;
    const records = new Map(all(`SELECT ${gradingSelect(kind)} FROM ${recordTable(kind)} WHERE id IN (${marks(ids)})`, ids).map((r) => [r.id as string, r]));
    if (kind === "assessment") prefetchAttemptFeedback(ids);
    const tasks = new Map<string, Row>();
    for (const item of items) {
      if (item.task_type !== kind || !item.record_id || !["submitted", "graded"].includes(item.status)) continue;
      const record = records.get(item.record_id);
      if (!record) continue;
      const task = tasks.get(item.task_id) || must(taskTable(kind), item.task_id, kind === "homework" ? "作业" : "测评");
      tasks.set(item.task_id, task);
      const g = readGrading(kind, task, record);
      item.ready = completeGrading(g);
      item.pending_items = g.total_override != null ? 0 : g.items.filter((i) => i.score == null).length;
    }
  }
}

function statistics(list: Row[]) {
  const scores = list.filter((r) => r.percentage != null).map((r) => Number(r.percentage));
  const sorted = [...scores].sort((a, b) => a - b);
  const median = sorted.length
    ? sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : round((sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2)
    : null;
  const bands = [
    { label: "90–100", min: 90, max: 101 },
    { label: "80–89", min: 80, max: 90 },
    { label: "70–79", min: 70, max: 80 },
    { label: "60–69", min: 60, max: 70 },
    { label: "60 以下", min: 0, max: 60 },
  ];
  return {
    total: list.length,
    submitted: list.filter((r) => ["pending_review", "reviewed", "released"].includes(r.state)).length,
    pending_review: list.filter((r) => r.state === "pending_review").length,
    reviewed: list.filter((r) => r.state === "reviewed").length,
    released: list.filter((r) => r.state === "released").length,
    missing: list.filter((r) => ["missing", "draft", "in_progress"].includes(r.state)).length,
    returned: list.filter((r) => r.state === "returned").length,
    late: list.filter((r) => r.late).length,
    average: avg(scores),
    median,
    highest: scores.length ? Math.max(...scores) : null,
    lowest: scores.length ? Math.min(...scores) : null,
    pass_rate: scores.length ? round(scores.filter((s) => s >= 60).length / scores.length * 100) : null,
    distribution: bands.map((b) => ({ label: b.label, count: scores.filter((s) => s >= b.min && s < b.max).length })),
  };
}

function appealView(a: Row): Row {
  const kind = a.task_type as TaskKind;
  const task = get(`SELECT * FROM ${taskTable(kind)} WHERE id=?`, [a.task_id]);
  const user = get("SELECT real_name,student_no FROM users WHERE id=?", [a.user_id]);
  const q = task ? gradingQuestions(kind, task).find((x) => x.id === a.question_id) : undefined;
  return {
    ...a,
    title: task?.title || "",
    course_id: task?.course_id || "",
    course_name: task ? courseName(task.course_id) : "",
    real_name: user?.real_name || "",
    student_no: user?.student_no || "",
    handler_name: userName(a.handled_by),
    question_stem: q?.stem || "",
  };
}

function canHandleAppeal(u: User, a: Row): boolean {
  try {
    const kind = kindOf(a.task_type);
    const { task } = loadRecord(kind, a.record_id);
    courseManage(u, task.course_id);
    return canSeeTask(u, kind, task) && taskStudents(u, kind, task).some((s) => s.id === a.user_id);
  } catch {
    return false;
  }
}

function detail(u: User, p: Row): Row {
  let kind: TaskKind;
  let id: unknown;
  if (p.submission_id) { kind = "homework"; id = p.submission_id; }
  else if (p.attempt_id) { kind = "assessment"; id = p.attempt_id; }
  else { kind = kindOf(p.task_type); id = p.record_id; }
  const { task, record } = loadRecord(kind, id);

  if (u.role === "student") {
    if (record.user_id !== u.id) return fail("无权访问该记录", 403);
    requireTask(u, kind, task.id);
  } else {
    manageRecord(u, kind, id, true);
  }
  const state = gradeState(kind, task, record);
  const student = get("SELECT id,real_name,student_no FROM users WHERE id=?", [record.user_id]) || {};
  const qs = gradingQuestions(kind, task);
  const answers = parse<Record<string, string>>(record.answers_json, {});
  const base: Row = {
    task_type: kind,
    task: {
      id: task.id, title: task.title, course_id: task.course_id, course_name: courseName(task.course_id),
      kind: kind === "homework" ? "homework" : task.kind, status: task.status,
      description: kind === "homework" ? task.description : parse<Row>(task.config_json, {}).description || "",
      rubric: kind === "homework" ? task.rubric || "" : parse<Row>(task.config_json, {}).rubric || "",
      max_score: taskMax(kind, task), auto_grade: autoEnabled(kind, task),
      due_at: task.due_at, start_at: startTime(kind, task),
    },
    record: {
      id: record.id, user_id: record.user_id, real_name: student.real_name || "",
      student_no: student.student_no || "", submitted_at: record.submitted_at,
      late: Boolean(record.late), content: record.content || "", answers,
      attachments: kind === "homework" ? attachmentMetas(u, record.attachments_json) : [],
      status: record.status,
    },
    state,
  };
  const appeals = all("SELECT * FROM grade_appeals WHERE task_type=? AND record_id=? ORDER BY created_at DESC", [kind, record.id]);

  if (u.role === "student") {
    if (!resultVisible(u, kind, task, record)) {
      const g = parse<Row>(record.grading_json, {});
      return {
        ...base,
        state: state === "reviewed" ? "pending_review" : state,
        record: { ...base.record, status: state === "reviewed" ? "submitted" : record.status },
        questions: hideQuestions(qs),
        score: null,
        feedback: record.status === "returned" ? (g.return_reason ?? record.feedback ?? "") : "",
        results: [],
        appeals: appeals.map((a) => ({ ...appealView(a), question_stem: "" })),
      };
    }
    const locked = lockedQuestions(u, task.course_id);
    const self = kind === "assessment" && isSelfAssessment(task);
    const g = self ? null : readGrading(kind, task, record);
    const results = self ? parse<Row[]>(record.results_json, []) : resultsOf(g!);
    return {
      ...base,
      questions: qs.map((q) => isLocked(locked, q) ? hideQuestion(q) : q),
      score: record.score,
      feedback: self ? attemptFeedback(record.id) : g!.feedback,
      results: results
        .filter((r) => {
          if (!self) return true;
          const q = qs.find((x) => x.id === r.question_id);
          return !q || !isLocked(locked, q);
        })
        .map((r) => ({
          question_id: r.question_id, correct: r.correct, score: r.score,
          max_score: r.max_score, feedback: r.feedback, user_answer: r.user_answer,
        })),
      released_at: record.released_at,
      appeals: appeals.map(appealView),
    };
  }

  if (record.status === "returned") {
    const g = readGrading(kind, task, record);
    return {
      ...base, questions: qs, score: null, feedback: g.return_reason || record.feedback || "",
      grading: g, results: [], history: historyRows(kind, record.id), appeals: appeals.map(appealView),
    };
  }
  const g = readGrading(kind, task, record);
  return {
    ...base,
    questions: qs,
    score: record.score,
    calculated_score: calculatedScore(kind, task, g),
    feedback: g.feedback,
    grading: g,
    results: resultsOf(g),
    complete: completeGrading(g),
    reviewed_at: record.reviewed_at,
    reviewer_name: userName(record.reviewed_by),
    released_at: record.released_at,
    history: historyRows(kind, record.id),
    appeals: appeals.map(appealView),
  };
}

function historyRows(kind: TaskKind, recordId: string): Row[] {
  return all(
    `SELECT h.*,u.real_name AS actor_name FROM grading_history h LEFT JOIN users u ON u.id=h.actor_id
     WHERE h.task_type=? AND h.record_id=? ORDER BY h.created_at DESC,h.rowid DESC LIMIT 100`,
    [kind, recordId],
  ).map(({ detail_json, ...h }) => ({ ...h, detail: parse(detail_json, {}) }));
}

export const gradebookHandlers: Handlers = {
  "tasks.audience": (u, p) => {
    requireStaff(u);
    const courseId = text(p.course_id, "课程");
    courseManage(u, courseId);
    const direct = directCourseStudents(courseId).filter((s) => !s.class_id);
    return { direct_count: direct.length };
  },

  "grades.list": (u, p) => {
    const { list, counts, tasks } = filtered(u, p);
    const page = paginate(list, p, 20);
    if (isStaff(u)) fillGradeReady(page.items);
    return { ...page, counts, stats: statistics(list), tasks };
  },

  "grades.export": (u, p) => {
    const { list } = filtered(u, p);
    const headers = u.role === "student"
      ? ["课程", "任务", "类型", "状态", "成绩", "满分", "提交时间", "公布时间"]
      : ["课程", "任务", "类型", "学生", "学号", "班级", "状态", "成绩", "满分", "百分制", "迟交", "提交时间", "公布时间"];
    const typeName = (r: Row) => r.task_type === "homework" ? "作业" :
      ({ pre: "学前测评", post: "学后测评", ability: "能力测评", practice: "自主练习" } as Record<string, string>)[r.kind] || "测评";
    const data = list.map((r) => u.role === "student"
      ? [r.course_name, r.title, typeName(r), stateLabels[r.state] || r.state, r.score ?? "", r.max_score, r.submitted_at || "", r.released_at || ""]
      : [r.course_name, r.title, typeName(r), r.real_name, r.student_no, r.class_name, stateLabels[r.state] || r.state,
        r.score ?? "", r.max_score, r.percentage ?? "", r.late ? "是" : "否", r.submitted_at || "", r.released_at || ""]);
    return {
      filename: `成绩-${new Date().toISOString().slice(0, 10)}.csv`,
      content: toCSV([headers, ...data]),
      mime: "text/csv;charset=utf-8",
      count: list.length,
    };
  },

  "grading.get": (u, p) => detail(u, p),

  "grading.history": (u, p) => {
    requireStaff(u);
    const kind = kindOf(p.task_type);
    const task = requireTask(u, kind, p.task_id);
    courseManage(u, task.course_id);
    const allowed = new Set(taskStudents(u, kind, task).map((s) => s.id));
    const records = new Map(all(`SELECT id,user_id FROM ${recordTable(kind)} WHERE ${taskColumn(kind)}=?`, [task.id]).map((r) => [r.id, r.user_id]));
    const rows = all(
      `SELECT h.*,us.real_name AS actor_name FROM grading_history h LEFT JOIN users us ON us.id=h.actor_id
       WHERE h.task_type=? AND h.task_id=? ORDER BY h.created_at DESC,h.rowid DESC`,
      [kind, task.id],
    ).filter((h) => !h.record_id || allowed.has(records.get(h.record_id)))
      .map(({ detail_json, ...h }) => ({ ...h, detail: parse(detail_json, {}) }));
    return paginate(rows, p, 30);
  },

  "appeals.create": (u, p) => tx(() => {
    if (u.role !== "student") return fail("只有学生可以提出成绩申诉", 403);
    const kind = kindOf(p.task_type);
    const { task, record } = loadRecord(kind, p.record_id);
    requireTask(u, kind, task.id);
    if (record.user_id !== u.id) return fail("无权申诉该成绩", 403);
    if ((kind === "assessment" && isSelfAssessment(task)) || !record.released_at)
      return fail("只能对已公布的正式成绩提出申诉", 409);
    const questionId = text(p.question_id, "题目", 200, true);
    if (questionId && !gradingQuestions(kind, task).some((q) => q.id === questionId)) fail("申诉题目不存在");
    const content = text(p.content, "申诉理由", 5000);
    const existing = get(
      "SELECT id FROM grade_appeals WHERE task_type=? AND record_id=? AND question_id=? AND status='pending'",
      [kind, record.id, questionId],
    );
    if (existing) return fail("已有待处理的申诉，请等待教师处理", 409);
    const id = uid("ap");
    insert("grade_appeals", {
      id, task_type: kind, task_id: task.id, record_id: record.id, user_id: u.id,
      question_id: questionId, content, status: "pending", response: "", created_at: now(),
    });
    history(u, kind, task, record.id, "appeal", { appeal_id: id, question_id: questionId });
    const teacher = kind === "homework" ? task.teacher_id : task.created_by;
    notify([teacher], "收到成绩申诉", `${u.real_name} 对《${task.title}》的成绩提出了申诉`, `/?view=grades&tab=appeals&course=${task.course_id}`);
    return appealView(must("grade_appeals", id));
  }),

  "appeals.list": (u, p) => {
    const cs = new Set(courseIds(u, p.course_id || p.course));
    const rows = u.role === "student"
      ? all("SELECT * FROM grade_appeals WHERE user_id=? ORDER BY created_at DESC,rowid DESC", [u.id])
      : all("SELECT * FROM grade_appeals ORDER BY created_at DESC,rowid DESC");
    const query = String(p.query || "").trim().toLowerCase();
    const list = rows
      .filter((a) => u.role === "student" || canHandleAppeal(u, a))
      .map(appealView)
      .filter((a) => cs.has(a.course_id))
      .filter((a) => !p.status || p.status === "all" || a.status === p.status)
      .filter((a) => !p.task_id || a.task_id === p.task_id)
      .filter((a) => !query || `${a.title} ${a.real_name} ${a.student_no} ${a.content}`.toLowerCase().includes(query));
    return paginate(list, p, 20);
  },

  "appeals.resolve": (u, p) => tx(() => {
    requireStaff(u);
    const a = must("grade_appeals", p.id, "申诉");
    if (!canHandleAppeal(u, a)) return fail("无权处理该申诉", 403);
    if (a.status !== "pending") return fail("该申诉已处理", 409);
    const status = String(p.status || "");
    if (!["accepted", "rejected"].includes(status)) return fail("请选择接受或驳回申诉");
    const response = text(p.response, "处理回复", 5000);
    update("grade_appeals", a.id, { status, response, handled_by: u.id, handled_at: now() });
    const kind = kindOf(a.task_type);
    const { task, record } = loadRecord(kind, a.record_id);
    if (status === "accepted" && bool(p.reopen) && record.released_at) {
      // Reopen for review through the shared invalidation path.
      reopen(kind, task, record);
    }
    history(u, kind, task, record.id, "appeal_resolve", { appeal_id: a.id, status, response });
    notify([a.user_id], status === "accepted" ? "成绩申诉已接受" : "成绩申诉未通过", `《${task.title}》：${response}`, `/?view=grades&tab=appeals&course=${task.course_id}`);
    return appealView(must("grade_appeals", a.id));
  }),

  "appeals.cancel": (u, p) => tx(() => {
    if (u.role !== "student") return fail("只有学生可以撤销申诉", 403);
    const a = must("grade_appeals", p.id, "申诉");
    if (a.user_id !== u.id) return fail("无权撤销该申诉", 403);
    if (a.status !== "pending") return fail("该申诉已处理", 409);
    update("grade_appeals", a.id, { status: "cancelled", handled_at: now() });
    return { ok: true };
  }),

  "tasks.extend": (u, p) => tx(() => {
    const kind = kindOf(p.task_type || "homework");
    const task = requireTask(u, kind, p.id ?? p.task_id, true);
    if (task.status === "draft") fail("请直接编辑草稿中的截止时间", 409);
    const due = date(p.due_at, "截止时间");
    if (!due) return fail("请填写新的截止时间");
    if (Date.parse(due) <= Date.now()) return fail("新的截止时间必须晚于当前时间");
    if (task.due_at && Date.parse(due) <= Date.parse(task.due_at)) return fail("新的截止时间必须晚于原截止时间");
    const start = startTime(kind, task);
    if (start && Date.parse(start) >= Date.parse(due)) return fail("截止时间必须晚于开始时间");
    const changes: Row = { due_at: due };
    if (bool(p.reopen)) changes.status = "published";
    update(taskTable(kind), task.id, changes);
    history(u, kind, task, null, "extend", { previous_due_at: task.due_at, due_at: due });
    if (p.notify !== false) {
      notify(
        taskStudents(u, kind, task).map((s) => s.id),
        "任务截止时间已延长",
        `《${task.title}》截止时间延长至 ${new Date(due).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}`,
        taskLink(kind, task),
      );
    }
    return { ok: true, id: task.id, due_at: due, status: changes.status || task.status };
  }),

  "tasks.reopen": (u, p) => tx(() => {
    const kind = kindOf(p.task_type || "homework");
    const task = requireTask(u, kind, p.id ?? p.task_id, true);
    if (task.status !== "closed") return fail("只有已结束的任务可以重新开放", 409);
    const due = p.due_at !== undefined ? date(p.due_at, "截止时间") : task.due_at;
    const start = startTime(kind, task);
    if (start && due && Date.parse(start) >= Date.parse(due)) return fail("截止时间必须晚于开始时间");
    update(taskTable(kind), task.id, { status: "published", due_at: due });
    history(u, kind, task, null, "reopen", { due_at: due });
    return { ok: true, id: task.id };
  }),

  "tasks.duplicate": (u, p) => tx(() => {
    const kind = kindOf(p.task_type || "homework");
    const task = requireTask(u, kind, p.id ?? p.task_id, true);
    const id = uid(kind === "homework" ? "hw" : "as");
    const title = text(p.title || `${task.title}（副本）`, "标题", 300);
    if (kind === "homework") {
      insert("homework", {
        id, course_id: task.course_id, teacher_id: u.id, title,
        description: task.description, status: "draft", due_at: null,
        max_score: task.max_score, allow_late: task.allow_late,
        attachments_json: task.attachments_json, questions_json: task.questions_json,
        rubric: task.rubric, created_at: now(), published_at: null,
        auto_grade: task.auto_grade ?? 1, start_at: null,
      });
    } else {
      const config = parse<Row>(task.config_json, {});
      insert("assessments", {
        id, course_id: task.course_id, title, kind: task.kind, status: "draft",
        created_by: u.id, questions_json: task.questions_json,
        config_json: J({ ...config, start_at: null }), due_at: null, created_at: now(),
      });
    }
    setTaskClasses(kind, id, taskClassIds(kind, task.id));
    return { ok: true, id };
  }),

  "assessments.remind": (u, p) => {
    const a = requireTask(u, "assessment", p.id);
    courseManage(u, a.course_id);
    if (a.status !== "published") return fail("只能提醒已发布且未关闭的测评");
    const latest = latestAttempts(a.id, "user_id,status");
    const missing = taskStudents(u, "assessment", a).filter((s) => {
      const t = latest.get(s.id);
      return !t || ["in_progress", "returned"].includes(t.status);
    });
    notify(missing.map((s) => s.id), "测评提醒", `请完成${courseName(a.course_id)}的测评《${a.title}》`, taskLink("assessment", a));
    return { ok: true, count: missing.length, reminded: missing.length };
  },
};

function reopen(kind: TaskKind, task: Row, record: Row) {
  invalidateReview(kind, task, record);
  notify([record.user_id], "成绩已撤回", `《${task.title}》正在复核，教师重新公布后可查看。`, taskLink(kind, task));
}

