import { all, fail, get, insert, now, parse, run, tx, uid, update, type Row } from "../core/db";
import { classAccess, classStudents, courseAccess, courseManage, isStaff, logActivity, notify, type User } from "../core/access";
import {
  filterBank, generateAIQuestions, gradeAll, hideQuestions, isLocked, lockedQuestions,
  percent, prepareQuestions, recordResults, rankByTopic, type Question, type Result,
} from "./questions";
import {
  avg, canSeeTask, courseIds, courseName, date, int, J, marks, must, normalizeAnswers,
  num, ok, overdue, requireTask, round, setTaskClasses, shuffle, targets, taskClassIds,
  taskStudents, text, visibleTaskClasses, type Handlers,
} from "./util";

const KINDS = ["pre", "post", "ability", "practice"];
const KIND_NAMES: Record<string, string> = { pre: "学前测评", post: "学后测评", ability: "能力测评", practice: "自主练习" };

function configOf(a: Row): Row {
  return parse<Row>(a.config_json, {});
}
function timeLimit(a: Row): number {
  return Number(configOf(a).time_limit || 0);
}
function expired(a: Row, t: Row, grace = 0): boolean {
  const limit = timeLimit(a);
  return limit > 0 && Date.now() > Date.parse(t.started_at) + limit * 60000 + grace;
}
function latestAttempt(assessmentId: string, userId: string): Row | undefined {
  return get("SELECT * FROM attempts WHERE assessment_id=? AND user_id=? ORDER BY started_at DESC,rowid DESC LIMIT 1", [assessmentId, userId]);
}

export function attemptView(a: Row, t: Row): Row {
  const { answers_json, results_json, ...rest } = t;
  const results = parse<Result[]>(results_json, []);
  const qs = parse<Question[]>(a.questions_json, []);
  const limit = timeLimit(a);
  return {
    ...rest,
    answers: parse(answers_json, {}),
    results: t.status === "in_progress" ? [] : results,
    real_name: get("SELECT real_name FROM users WHERE id=?", [t.user_id])?.real_name || "",
    student_no: get("SELECT student_no FROM users WHERE id=?", [t.user_id])?.student_no || "",
    max_score: 100,
    total_points: qs.reduce((n, q) => n + Number(q.points || 0), 0),
    expires_at: limit > 0 ? new Date(Date.parse(t.started_at) + limit * 60000).toISOString() : null,
    feedback: get("SELECT value FROM platform_meta WHERE key=?", [`attempt_feedback:${t.id}`])?.value || "",
  };
}

export function assessmentItem(u: User, a: Row): Row {
  const { questions_json, config_json, ...rest } = a;
  const qs = parse<Question[]>(questions_json, []);
  const out: Row = {
    ...rest,
    course_name: courseName(a.course_id),
    question_count: qs.length,
    classes: visibleTaskClasses(u, "assessment", a),
    config: parse(config_json, {}),
    attempt: null,
    stats: null,
  };
  if (u.role === "student") {
    const t = latestAttempt(a.id, u.id);
    out.attempt = t ? attemptView(a, t) : null;
  } else {
    const students = taskStudents(u, "assessment", a);
    const allowed = new Set(students.map((s) => s.id));
    const latest = students.map((s) => latestAttempt(a.id, s.id)).filter(Boolean) as Row[];
    const submitted = latest.filter((t) => t.status !== "in_progress" && allowed.has(t.user_id));
    const graded = submitted.filter((t) => t.status === "graded");
    out.stats = {
      total: students.length,
      submitted: submitted.length,
      graded: graded.length,
      pending: submitted.length - graded.length,
      missing: students.length - submitted.length,
      avg_score: avg(graded.map((t) => Number(t.score || 0))),
    };
  }
  return out;
}

function normalizeConfig(raw: unknown, previous: Row = {}): Row {
  if (raw == null) return previous;
  const c = typeof raw === "string" ? parse<any>(raw, null) : raw;
  if (!c || typeof c !== "object" || Array.isArray(c)) return fail("测评配置格式不正确");
  const out: Row = { ...previous, ...c };
  if (out.time_limit !== undefined && out.time_limit !== null && out.time_limit !== "")
    out.time_limit = int(out.time_limit, 0, 0, 600, "时间限制");
  if (out.max_attempts !== undefined)
    out.max_attempts = int(out.max_attempts, 1, 1, 100, "作答次数");
  if (JSON.stringify(out).length > 10000) return fail("测评配置过长");
  return out;
}

function mergeAnswers(a: Row, previous: unknown, incoming: unknown): Record<string, string> {
  const out = { ...parse<Record<string, string>>(previous, {}) };
  const next = normalizeAnswers(incoming);
  for (const q of parse<Question[]>(a.questions_json, [])) {
    if (Object.prototype.hasOwnProperty.call(next, q.id)) out[q.id] = next[q.id];
  }
  return out;
}

function finalize(u: User, a: Row, t: Row, answers: Record<string, string>): Row {
  const qs = parse<Question[]>(a.questions_json, []);
  const results = gradeAll(qs, answers);
  const pending = results.some((r) => r.correct === null);
  const at = now();
  update("attempts", t.id, {
    answers_json: J(answers),
    results_json: J(results),
    score: pending ? null : percent(results),
    status: pending ? "submitted" : "graded",
    submitted_at: at,
  });
  recordResults(u.id, a.course_id, qs, results, at);
  logActivity(u, "assessment", `完成了测评《${a.title}》`, a.course_id);
  if (pending && a.kind !== "practice") {
    const teachers = all(
      `SELECT DISTINCT cc.teacher_id FROM assessment_classes ac
       JOIN class_members m ON m.class_id=ac.class_id
       JOIN class_courses cc ON cc.class_id=ac.class_id AND cc.course_id=?
       WHERE ac.assessment_id=? AND m.user_id=? AND m.status='active'`,
      [a.course_id, a.id, u.id],
    ).map((r) => r.teacher_id as string);
    notify(
      teachers.length ? teachers : [a.created_by],
      "测评等待批阅",
      `${u.real_name} 提交了《${a.title}》，其中包含需要批阅的简答题`,
      `/?view=assessment&kind=${a.kind}&id=${a.id}`,
    );
  }
  return attemptView(a, must("attempts", t.id));
}

function ownAttempt(u: User, a: Row, attemptId?: unknown): Row {
  if (u.role !== "student") return fail("只有学生可以参加测评", 403);
  const t = attemptId ? must("attempts", attemptId, "测评记录") : latestAttempt(a.id, u.id);
  if (!t) return fail("请先开始测评", 409);
  if (t.assessment_id !== a.id || t.user_id !== u.id) return fail("无权访问该测评记录", 403);
  return t;
}

function publish(u: User, a: Row, classIds: unknown, dueAt?: unknown): Row {
  const selected = targets(u, a.course_id, classIds !== undefined ? classIds : taskClassIds("assessment", a.id));
  if (!selected.length) return fail("请选择要发布测评的班级");
  if (!parse<Question[]>(a.questions_json, []).length) return fail("测评至少需要一道题目");
  const previous = a.status === "published" ? classStudents(taskClassIds("assessment", a.id)).map((s) => s.id) : [];
  const prev = new Set(previous);
  setTaskClasses("assessment", a.id, selected);
  update("assessments", a.id, {
    status: "published",
    due_at: dueAt !== undefined ? date(dueAt, "截止时间") : a.due_at,
  });
  notify(
    classStudents(selected).map((s) => s.id).filter((id) => !prev.has(id)),
    "新测评已发布",
    `${courseName(a.course_id)}：${a.title}`,
    `/?view=assessment&kind=${a.kind}&id=${a.id}`,
  );
  return { id: a.id, ok: true };
}

export const assessmentHandlers: Handlers = {
  "assessments.list": (u, p) => {
    const cs = courseIds(u, p.course_id);
    if (p.class_id) classAccess(u, String(p.class_id));
    if (!cs.length) return [];
    return all(
      `SELECT * FROM assessments WHERE course_id IN (${marks(cs)}) ${p.kind ? "AND kind=?" : ""} ORDER BY created_at DESC,rowid DESC`,
      p.kind ? [...cs, String(p.kind)] : cs,
    )
      .filter((a) => canSeeTask(u, "assessment", a))
      .filter((a) => !p.class_id || taskClassIds("assessment", a.id).includes(String(p.class_id)))
      .map((a) => assessmentItem(u, a));
  },
  "assessments.get": (u, p) => {
    const a = requireTask(u, "assessment", p.id);
    let t: Row | undefined;
    if (p.attempt_id) {
      t = must("attempts", p.attempt_id, "测评记录");
      if (t.assessment_id !== a.id) return fail("测评记录不匹配", 403);
      if (u.role === "student") {
        if (t.user_id !== u.id) return fail("无权访问该测评记录", 403);
      } else if (!taskStudents(u, "assessment", a).some((s) => s.id === t!.user_id)) {
        return fail("无权访问该学生的测评记录", 403);
      }
    } else if (u.role === "student") t = latestAttempt(a.id, u.id);

    const qs = parse<Question[]>(a.questions_json, []);
    const reveal = isStaff(u) || (t && t.status !== "in_progress");
    const out: Row = {
      assessment: assessmentItem(u, a),
      questions: reveal ? qs : hideQuestions(qs),
      attempt: t ? attemptView(a, t) : null,
    };
    if (isStaff(u)) {
      const allowed = new Set(taskStudents(u, "assessment", a).map((s) => s.id));
      out.attempts = all("SELECT * FROM attempts WHERE assessment_id=? AND status<>'in_progress' ORDER BY submitted_at DESC", [a.id])
        .filter((x) => allowed.has(x.user_id))
        .map((x) => attemptView(a, x));
    }
    return out;
  },
  "assessments.generate": async (u, p) => {
    const courseId = text(p.course_id, "课程");
    courseAccess(u, courseId);
    const kind = String(p.kind || "practice");
    if (!KINDS.includes(kind)) return fail("测评类型不正确");
    if (u.role === "student" && kind !== "practice") return fail("学生只能创建自主练习", 403);
    const source = String(p.source || "bank");
    if (!["bank", "ai", "mixed", "wrong"].includes(source)) return fail("题目来源不正确");
    const count = int(p.count, 5, 1, 50, "题目数量");
    const selectedClasses = isStaff(u) ? targets(u, courseId, p.class_ids || []) : [];
    const topic = text(p.topic, "主题", 500, true);
    let qs: Question[] = [];

    const bank = () => rankByTopic(filterBank(u, courseId, p), topic);
    if (source === "bank") qs = bank().slice(0, count);
    else if (source === "wrong") {
      if (u.role === "student") {
        const locked = lockedQuestions(u, courseId);
        const chapter = p.chapter ? get("SELECT title FROM chapters WHERE course_id=? AND (id=? OR title=?)", [courseId, String(p.chapter), String(p.chapter)])?.title || String(p.chapter) : "";
        const wrong = all("SELECT * FROM wrong_questions WHERE user_id=? AND course_id=? AND mastered=0 ORDER BY wrong_count DESC,updated_at DESC", [u.id, courseId])
          .map((w) => parse<Question>(w.question_json, null as any))
          .filter(Boolean)
          .filter((q) => !isLocked(locked, q))
          .filter((q) => !chapter || q.chapter === chapter)
          .filter((q) => !Array.isArray(p.types) || !p.types.length || p.types.includes(q.type))
          .filter((q) => p.difficulty == null || p.difficulty === "" || Number(q.difficulty) === Number(p.difficulty));
        qs = (topic ? rankByTopic(wrong, topic) : wrong).slice(0, count);
      } else {
        const students = classStudents(
          (selectedClasses.length ? selectedClasses : visibleCourseClasses(u, courseId)),
        ).map((s) => s.id);
        const wrong = students.length
          ? all(`SELECT * FROM wrong_questions WHERE course_id=? AND mastered=0 AND user_id IN (${marks(students)}) ORDER BY wrong_count DESC`, [courseId, ...students])
          : [];
        const unique = new Map<string, Question>();
        for (const w of wrong) {
          const q = parse<Question>(w.question_json, null as any);
          if (q && !unique.has(q.stem)) unique.set(q.stem, q);
        }
        let list = [...unique.values()];
        if (p.chapter) {
          const chapter = get("SELECT title FROM chapters WHERE course_id=? AND (id=? OR title=?)", [courseId, String(p.chapter), String(p.chapter)])?.title || String(p.chapter);
          list = list.filter((q) => q.chapter === chapter);
        }
        if (Array.isArray(p.types) && p.types.length) list = list.filter((q) => p.types.includes(q.type));
        if (p.difficulty != null && p.difficulty !== "") list = list.filter((q) => Number(q.difficulty) === Number(p.difficulty));
        qs = (topic ? rankByTopic(list, topic) : list).slice(0, count);
      }
    } else if (source === "ai") {
      qs = await generateAIQuestions(u, { ...p, count: Math.min(count, 20) });
    } else {
      const available = bank();
      const aiCount = Math.min(20, Math.ceil(count / 2));
      let generated: Question[] = [];
      try {
        generated = await generateAIQuestions(u, { ...p, count: aiCount });
      } catch (e) {
        if (!available.length) throw e;
      }
      const seen = new Set(generated.map((q) => q.stem.trim()));
      qs = shuffle([...generated, ...available.filter((q) => !seen.has(q.stem)).slice(0, count - generated.length)]);
    }
    if (!qs.length) {
      return fail(
        source === "wrong" ? "当前没有符合条件的错题" : "没有符合条件的题目，请调整筛选条件或使用智能出题",
        404,
      );
    }
    // Ensure unique IDs within the assessment.
    const seenIds = new Set<string>();
    qs = qs.map((q) => {
      const copy = { ...q };
      if (seenIds.has(copy.id)) copy.id = uid("q");
      seenIds.add(copy.id);
      return copy;
    });

    const id = uid("as");
    const title = text(p.title, "测评标题", 300, true) || `${courseName(courseId)} · ${KIND_NAMES[kind]}${topic ? " · " + topic : ""}`;
    tx(() => {
      courseAccess(u, courseId);
      insert("assessments", {
        id, course_id: courseId, title, kind,
        status: u.role === "student" ? "published" : "draft",
        created_by: u.id, questions_json: J(qs),
        config_json: J(normalizeConfig({
          time_limit: p.time_limit || 0,
          max_attempts: kind === "practice" ? 100 : 1,
          source,
          chapter: p.chapter || "",
          topic,
        })),
        due_at: date(p.due_at, "截止时间"),
        created_at: now(),
      });
      setTaskClasses("assessment", id, selectedClasses);
    });
    return { id };
  },
  "assessments.save": (u, p) =>
    tx(() => {
      const existing = p.id ? requireTask(u, "assessment", p.id, true) : null;
      const courseId = text(p.course_id || existing?.course_id, "课程");
      courseManage(u, courseId);
      if (existing && existing.course_id !== courseId) fail("不能将测评移动到其他课程", 403);
      if (existing?.status === "closed") fail("测评已关闭，无法编辑", 409);
      const kind = String(p.kind || existing?.kind || "pre");
      if (!KINDS.includes(kind)) fail("测评类型不正确");
      const title = text(p.title ?? existing?.title, "测评标题", 300);
      const qs = p.questions !== undefined || p.question_ids !== undefined
        ? prepareQuestions(courseId, p.questions || [], p.question_ids || [])
        : parse<Question[]>(existing?.questions_json, []);
      if (existing && get("SELECT id FROM attempts WHERE assessment_id=? LIMIT 1", [existing.id])) {
        if (J(qs) !== J(parse(existing.questions_json, [])) || kind !== existing.kind)
          fail("已有学生开始作答，不能修改测评题目或类型", 409);
      }
      const config = normalizeConfig(p.config, existing ? configOf(existing) : { time_limit: 0, max_attempts: kind === "practice" ? 100 : 1 });
      const values = {
        course_id: courseId, title, kind, questions_json: J(qs),
        config_json: J(config),
        due_at: p.due_at !== undefined ? date(p.due_at, "截止时间") : existing?.due_at || null,
      };
      const id = existing?.id || uid("as");
      if (existing) update("assessments", id, values);
      else insert("assessments", { id, ...values, status: "draft", created_by: u.id, created_at: now() });
      if (p.class_ids !== undefined) {
        const selected = targets(u, courseId, p.class_ids);
        if (existing?.status === "published") publish(u, must("assessments", id), selected);
        else setTaskClasses("assessment", id, selected);
      }
      return { id };
    }),
  "assessments.publish": (u, p) =>
    tx(() => {
      const a = requireTask(u, "assessment", p.id, true);
      if (a.status === "closed") fail("测评已关闭", 409);
      return publish(u, a, p.class_ids, p.due_at);
    }),
  "assessments.close": (u, p) => {
    const a = requireTask(u, "assessment", p.id, true);
    if (a.status === "draft") fail("草稿测评尚未发布");
    update("assessments", a.id, { status: "closed" });
    return ok({ id: a.id });
  },
  "assessments.delete": (u, p) =>
    tx(() => {
      const a = requireTask(u, "assessment", p.id);
      if (u.role === "student") {
        if ((a.kind !== "practice" && !configOf(a).self_chapter) || a.created_by !== u.id) fail("无权删除该测评", 403);
      } else requireTask(u, "assessment", p.id, true);
      run("DELETE FROM attempts WHERE assessment_id=?", [a.id]);
      run("DELETE FROM assessment_classes WHERE assessment_id=?", [a.id]);
      run("DELETE FROM assessments WHERE id=?", [a.id]);
      return ok();
    }),
  "assessments.start": (u, p) =>
    tx(() => {
      if (u.role !== "student") return fail("只有学生可以开始测评", 403);
      const a = requireTask(u, "assessment", p.id);
      const prev = latestAttempt(a.id, u.id);
      if (prev?.status === "in_progress") return attemptView(a, prev);
      if (a.status !== "published") return fail("测评已关闭或尚未发布", 409);
      if (overdue(a.due_at)) return fail("测评已截止", 409);
      const count = get("SELECT COUNT(*) n FROM attempts WHERE assessment_id=? AND user_id=?", [a.id, u.id])!.n;
      const max = Number(configOf(a).max_attempts || (a.kind === "practice" ? 100 : 1));
      if (count >= max) return fail("已达到该测评的作答次数上限", 409);
      const id = uid("att");
      insert("attempts", {
        id, assessment_id: a.id, user_id: u.id, answers_json: "{}", results_json: "[]",
        score: null, status: "in_progress", started_at: now(), submitted_at: null,
      });
      return attemptView(a, must("attempts", id));
    }),
  "assessments.draft": (u, p) =>
    tx(() => {
      const a = requireTask(u, "assessment", p.id);
      const t = ownAttempt(u, a, p.attempt_id);
      if (t.status !== "in_progress") return fail("测评已提交", 409);
      if (a.status !== "published") return fail("测评已关闭", 409);
      if (expired(a, t)) return fail("测评时间已到，请提交已保存的答案", 409);
      if (overdue(a.due_at)) return fail("测评已截止", 409);
      const answers = mergeAnswers(a, t.answers_json, p.answers);
      update("attempts", t.id, { answers_json: J(answers) });
      return attemptView(a, must("attempts", t.id));
    }),
  "assessments.submit": (u, p) =>
    tx(() => {
      const a = requireTask(u, "assessment", p.id);
      const t = ownAttempt(u, a, p.attempt_id);
      if (t.status !== "in_progress") return fail("测评已提交", 409);
      let answers: Record<string, string>;
      // After the deadline, only answers saved before the deadline are accepted.
      if (a.status !== "published" || expired(a, t, 5000) || overdue(a.due_at, 5000)) {
        answers = parse(t.answers_json, {});
      } else {
        answers = mergeAnswers(a, t.answers_json, p.answers || {});
      }
      return finalize(u, a, t, answers);
    }),
  "assessments.grade": (u, p) =>
    tx(() => {
      const t = must("attempts", p.attempt_id, "测评记录");
      const a = requireTask(u, "assessment", t.assessment_id);
      courseManage(u, a.course_id);
      if (!taskStudents(u, "assessment", a).some((s) => s.id === t.user_id))
        return fail("无权批阅该学生的测评", 403);
      if (t.status === "in_progress") return fail("学生尚未提交测评", 409);
      if (!p.scores || typeof p.scores !== "object" || Array.isArray(p.scores)) return fail("请填写评分");
      const qs = parse<Question[]>(a.questions_json, []);
      const answers = parse<Record<string, string>>(t.answers_json, {});
      const results = parse<Result[]>(t.results_json, []);
      const current = results.length ? results : gradeAll(qs, answers);
      const changed: Result[] = [];
      for (const [qid, value] of Object.entries(p.scores)) {
        const r = current.find((x) => x.question_id === qid);
        if (!r) return fail("评分中包含不存在的题目");
        if (value === null || value === "" || value === undefined) return fail("请填写有效分数");
        const score = num(value, 0, 0, r.max_score, "分数");
        const wasPending = r.correct === null;
        const previousCorrect = r.correct;
        r.score = round(score, 2);
        r.correct = score >= r.max_score;
        r.feedback = "教师已批阅";
        if (wasPending || previousCorrect !== r.correct) changed.push(r);
      }
      const pending = current.some((r) => r.correct === null);
      const feedback = text(p.feedback, "评语", 10000, true);
      update("attempts", t.id, {
        results_json: J(current),
        score: pending ? null : percent(current),
        status: pending ? "submitted" : "graded",
      });
      if (p.feedback !== undefined) {
        run("INSERT OR REPLACE INTO platform_meta(key,value) VALUES (?,?)", [`attempt_feedback:${t.id}`, feedback]);
      }
      recordResults(t.user_id, a.course_id, qs, changed);
      notify(
        [t.user_id],
        "测评已批阅",
        `《${a.title}》${pending ? "部分题目已批阅" : `得分 ${percent(current)}`}${feedback ? "。" + feedback : ""}`,
        `/?view=assessment&kind=${a.kind}&id=${a.id}`,
      );
      return { ...attemptView(a, must("attempts", t.id)), feedback };
    }),
};

function visibleCourseClasses(u: User, courseId: string): string[] {
  return all(
    `SELECT class_id FROM class_courses WHERE course_id=? ${u.role === "admin" ? "" : "AND teacher_id=?"}`,
    u.role === "admin" ? [courseId] : [courseId, u.id],
  ).map((r) => r.class_id);
}
