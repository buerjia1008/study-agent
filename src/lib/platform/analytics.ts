import { readScope, all, fail, get, parse, type Row } from "../core/db";
import { accessibleCourses, classAccess, classStudents, isStaff, type User } from "../core/access";
import { assessmentHandlers } from "./assessments";
import { homeworkHandlers } from "./homework";
import { courseCard } from "./courses";
import { listAnnouncements } from "./community";
import { learningHandlers } from "./learning";
import { listFiles } from "./files";
import {
  avg, canSeeTask, groupBy, latestAttempts, courseIds, directCourseStudents, marks, round, taskStudents, teachingClasses, uniq, type Handlers,
} from "./util";

type Observation = {
  course_id: string; chapter: string; kp: string; value: number; correct: boolean; user_id: string;
};

function analytics(u: User, p: Row): Row {
  let cs = courseIds(u, p.course_id);
  let selectedClass: Row | null = null;
  if (p.class_id) {
    selectedClass = classAccess(u, String(p.class_id));
    const linked = new Set(all("SELECT course_id FROM class_courses WHERE class_id=?", [selectedClass.id]).map((r) => r.course_id));
    cs = cs.filter((c) => linked.has(c));
  }
  const courses = accessibleCourses(u).filter((c) => cs.includes(c.id));
  const courseMap = new Map(courses.map((c) => [c.id, c]));
  const observations: Observation[] = [];
  const trend: Row[] = [];
  const studentMap = new Map<string, Row>();
  const staff = isStaff(u);

  const studentsByCourse = new Map<string, Set<string>>();
  for (const cid of cs) {
    let ids: string[];
    const profiles = new Map<string, Row>();
    if (u.role === "student") ids = [u.id];
    else {
      let classes = teachingClasses(u, cid).map((c) => c.id as string);
      if (selectedClass) classes = classes.filter((id) => id === selectedClass!.id);
      const roster = [
        ...classStudents(classes),
        ...directCourseStudents(cid)
          .filter((s) => !selectedClass || s.class_id === selectedClass.id)
          .filter((s) => canSeeDirectStudent(u, cid, s)),
      ];
      for (const { id, username, real_name, student_no } of roster) profiles.set(id, { id, username, real_name, student_no });
      ids = uniq(roster.map((s) => s.id as string));
    }
    studentsByCourse.set(cid, new Set(ids));
    for (const id of ids) {
      if (!studentMap.has(id)) {
        const s = profiles.get(id) || get("SELECT id,username,real_name,student_no FROM users WHERE id=?", [id]);
        if (s) studentMap.set(id, { ...s, homework_scores: [], assessment_scores: [], homework_total: 0, homework_submitted: 0, assessment_total: 0, assessment_submitted: 0 });
      }
    }
  }

  // Parse each task's question snapshot once instead of once per submission.
  const indexQuestions = (questions: unknown) => {
    const m = new Map<unknown, Row>();
    for (const q of parse<Row[]>(questions, [])) if (!m.has(q.id)) m.set(q.id, q);
    return m;
  };
  const addObservations = (courseId: string, userId: string, qs: Map<unknown, Row>, results: unknown) => {
    for (const r of parse<Row[]>(results, [])) {
      if (r.correct == null) continue;
      const q = qs.get(r.question_id);
      if (!q) continue;
      observations.push({
        course_id: courseId,
        chapter: q.chapter || "未分章节",
        kp: q.kp || "综合知识",
        value: Number(r.max_score) ? (Number(r.score) / Number(r.max_score)) * 100 : 0,
        correct: Boolean(r.correct),
        user_id: userId,
      });
    }
  };

  let homeworkTotal = 0, homeworkSubmitted = 0, homeworkGraded = 0;
  let assessmentTotal = 0, assessmentSubmitted = 0;
  const homeworkScores: number[] = [], assessmentScores: number[] = [];

  if (cs.length) {
    const homeworks = all(`SELECT * FROM homework WHERE status<>'draft' AND course_id IN (${marks(cs)})`, cs);
    for (const h of homeworks) {
      if (!canSeeTask(u, "homework", h)) continue;
      let targetClasses = all("SELECT class_id FROM homework_classes WHERE homework_id=?", [h.id]).map((r) => r.class_id as string);
      if (isStaff(u)) {
        const allowed = new Set(teachingClasses(u, h.course_id).map((c) => c.id));
        targetClasses = targetClasses.filter((c) => allowed.has(c));
      }
      if (selectedClass) targetClasses = targetClasses.filter((c) => c === selectedClass!.id);
      // For students canSeeTask has already proven membership, so skip loading the whole roster.
      let targets = u.role === "student" ? [u.id] : uniq(taskStudents(u, "homework", h).map((s) => s.id as string));
      if (selectedClass) {
        const members = new Set(studentsByCourse.get(h.course_id) || []);
        targets = targets.filter((id) => members.has(id));
      }
      if (u.role === "student") targets = targets.filter((id) => id === u.id);
      const subs = new Map((u.role === "student"
        ? all("SELECT * FROM submissions WHERE homework_id=? AND user_id=?", [h.id, u.id])
        : all("SELECT * FROM submissions WHERE homework_id=?", [h.id])).map((s) => [s.user_id, s]));
      const qs = indexQuestions(h.questions_json);
      const scores: number[] = [];
      for (const sid of targets) {
        homeworkTotal++;
        const st = studentMap.get(sid);
        if (st) st.homework_total++;
        const s = subs.get(sid);
        if (!s) continue;
        if (["submitted", "graded"].includes(s.status)) {
          homeworkSubmitted++;
          if (st) st.homework_submitted++;
        }
        const included = staff
          ? s.status === "graded"
          : Boolean(s.released_at) && s.status === "graded";
        if (included && s.score != null) {
          homeworkGraded++;
          const score = round((Number(s.score) / Number(h.max_score || 100)) * 100);
          scores.push(score);
          homeworkScores.push(score);
          st?.homework_scores.push(score);
        }
        if (included) {
          if (qs.size) addObservations(h.course_id, sid, qs, resultsOf(readGrading("homework", h, s)));
        }
      }
      if (scores.length)
        trend.push({
          date: h.due_at && Date.parse(h.due_at) < Date.now() ? h.due_at : h.published_at || h.created_at,
          title: h.title, score: avg(scores), kind: "homework",
          course_id: h.course_id, course_name: courseMap.get(h.course_id)?.name || "",
        });
    }

    const assessments = all(`SELECT * FROM assessments WHERE status<>'draft' AND course_id IN (${marks(cs)})`, cs);
    for (const a of assessments) {
      let targets: string[] = [];
      if (u.role === "student") {
        if (!canSeeTask(u, "assessment", a)) continue;
        targets = [u.id];
      } else {
        const creator = get("SELECT role FROM users WHERE id=?", [a.created_by]);
        if (creator?.role === "student") {
          // Include students' practice results in mastery, without exposing other courses.
          targets = [...(studentsByCourse.get(a.course_id) || [])].filter((id) => id === a.created_by);
        } else {
          if (!canSeeTask(u, "assessment", a)) continue;
          targets = uniq(taskStudents(u, "assessment", a).map((s) => s.id as string));
          if (selectedClass) {
            const members = new Set(studentsByCourse.get(a.course_id) || []);
            targets = targets.filter((id) => members.has(id));
          }
        }
      }
      const scores: number[] = [];
      let lastDate = a.created_at;
      if (!targets.length) continue;
      const latest = latestAttempts(a.id, "*", u.role === "student" ? u.id : undefined);
      const self = isSelfAssessment(a);
      const qs = indexQuestions(a.questions_json);
      for (const sid of targets) {
        const t = latest.get(sid);
        const st = studentMap.get(sid);
        if (a.kind !== "practice") {
          assessmentTotal++;
          if (st) st.assessment_total++;
        }
        if (!t || t.status === "in_progress" || t.status === "returned") continue;
        if (a.kind !== "practice") {
          assessmentSubmitted++;
          if (st) st.assessment_submitted++;
        }
        if (u.role === "student" && !self && !t.released_at) continue;
        if (!self && !t.reviewed_at && !t.released_at) continue;
        addObservations(a.course_id, sid, qs, self ? t.results_json : resultsOf(readGrading("assessment", a, t)));
        if (t.status === "graded" && t.score != null) {
          scores.push(Number(t.score));
          assessmentScores.push(Number(t.score));
          st?.assessment_scores.push(Number(t.score));
          if (t.submitted_at > lastDate) lastDate = t.submitted_at;
        }
      }
      if (scores.length)
        trend.push({
          date: lastDate, title: a.title, score: avg(scores), kind: a.kind,
          course_id: a.course_id, course_name: courseMap.get(a.course_id)?.name || "",
        });
    }
  }

  const chapterMap = new Map<string, Row>();
  const knowledgeMap = new Map<string, Row>();
  for (const o of observations) {
    const ck = `${o.course_id}\0${o.chapter}`;
    const ch = chapterMap.get(ck) || {
      course_id: o.course_id, course_name: courseMap.get(o.course_id)?.name || "",
      chapter: o.chapter, mastery: 0, total: 0, correct: 0, sum: 0,
    };
    ch.total++;
    ch.correct += o.correct ? 1 : 0;
    ch.sum += o.value;
    chapterMap.set(ck, ch);
    const kk = `${o.course_id}\0${o.kp}`;
    const k = knowledgeMap.get(kk) || {
      course_id: o.course_id, course_name: courseMap.get(o.course_id)?.name || "",
      kp: o.kp, mastery: 0, total: 0, correct: 0, sum: 0,
    };
    k.total++;
    k.correct += o.correct ? 1 : 0;
    k.sum += o.value;
    knowledgeMap.set(kk, k);
  }
  const finish = (m: Map<string, Row>) =>
    [...m.values()].map(({ sum, ...r }) => ({ ...r, mastery: round(sum / r.total) }));
  const chapters = finish(chapterMap);
  const knowledge = finish(knowledgeMap);
  const weak = knowledge.filter((k) => k.mastery < 70).sort((a, b) => a.mastery - b.mastery).slice(0, 12);

  const courseStats = courses.map((c) => {
    const obs = observations.filter((o) => o.course_id === c.id);
    const ct = trend.filter((t) => t.course_id === c.id);
    const studentIds = [...(studentsByCourse.get(c.id) || [])];
    const fileCount = get("SELECT COUNT(*) n FROM files WHERE course_id=? AND kind='course' AND visibility='course'", [c.id])!.n;
    const completed = studentIds.length
      ? get(
          `SELECT COUNT(*) n FROM reading r JOIN files f ON f.id=r.file_id
           WHERE f.course_id=? AND f.kind='course' AND f.visibility='course' AND r.completed=1
           AND r.user_id IN (${marks(studentIds)})`,
          [c.id, ...studentIds],
        )!.n
      : 0;
    return {
      id: c.id, course_id: c.id, name: c.name, course_name: c.name, color: c.color,
      mastery: avg(obs.map((o) => o.value)),
      total: obs.length,
      avg_score: avg(ct.map((t) => Number(t.score))),
      progress: fileCount && studentIds.length ? Math.round((completed / (fileCount * studentIds.length)) * 100) : 0,
      student_count: studentIds.length,
    };
  });

  const byUser = groupBy(observations, (o) => o.user_id);
  const students = (staff ? [...studentMap.values()] : []).map((s) => {
    const obs = byUser.get(s.id) || [];
    const { homework_scores, assessment_scores, ...rest } = s;
    return {
      ...rest,
      homework_avg: avg(homework_scores),
      assessment_avg: avg(assessment_scores),
      avg_score: avg([...homework_scores, ...assessment_scores]),
      mastery: avg(obs.map((o) => o.value)),
    };
  });

  const wrongCount = cs.length && studentMap.size
    ? all(
        `SELECT user_id,course_id FROM wrong_questions WHERE mastered=0 AND course_id IN (${marks(cs)})${u.role === "student" ? " AND user_id=?" : ""}`,
        u.role === "student" ? [...cs, u.id] : cs,
      ).filter((w) => studentsByCourse.get(w.course_id)?.has(w.user_id)).length
    : 0;

  const out: Row = {
    summary: {
      student_count: studentMap.size,
      course_count: courses.length,
      homework_total: homeworkTotal,
      homework_submitted: homeworkSubmitted,
      homework_graded: homeworkGraded,
      submission_rate: homeworkTotal ? round((homeworkSubmitted / homeworkTotal) * 100) : 0,
      homework_avg: avg(homeworkScores),
      assessment_total: assessmentTotal,
      assessment_submitted: assessmentSubmitted,
      assessment_avg: avg(assessmentScores),
      avg_score: avg([...homeworkScores, ...assessmentScores]),
      mastery: avg(observations.map((o) => o.value)),
      wrong_count: wrongCount,
    },
    courses: courseStats,
    chapters,
    knowledge,
    trend: trend.sort((a, b) => String(a.date).localeCompare(String(b.date))),
    weak,
  };
  if (staff) out.students = students;
  return out;
}

import { isSelfAssessment } from "./questions";
import { readGrading, resultsOf } from "./grading-core";

function canSeeDirectStudent(u: User, courseId: string, s: Row): boolean {
  if (u.role === "admin") return true;
  if (u.role !== "teacher") return false;
  const c = get("SELECT owner_id FROM courses WHERE id=?", [courseId]);
  if (c?.owner_id === u.id) return true;
  if (get(
    `SELECT 1 AS ok FROM course_members WHERE course_id=? AND user_id=? AND role='teacher' AND status='approved'
     AND (class_id IS NULL OR class_id='')`, [courseId, u.id],
  )) return true;
  return Boolean(s.class_id && teachingClasses(u, courseId).some((c) => c.id === s.class_id));
}

export const analyticsHandlers: Handlers = {
  "analytics.get": (u, p) => analytics(u, p),
  "dashboard.get": async (u, p) => {
    const [courses, homework, assessments] = readScope(() => [
      accessibleCourses(u).map((c) => courseCard(u, c)),
      homeworkHandlers["homework.list"](u, {}) as Row[],
      assessmentHandlers["assessments.list"](u, {}) as Row[],
    ]);
    const files = listFiles(u, {});
    const recent = files
      .filter((f) => f.read_at)
      .sort((a, b) => String(b.read_at).localeCompare(String(a.read_at)));
    const recentFiles = (recent.length ? recent : files).slice(0, 6);
    const events = await learningHandlers["events.list"](u, {});
    const cs = courses.map((c) => c.id);

    const visibleStudents = new Map<string, Set<string>>();
    let activity: Row[];
    if (u.role === "student") {
      activity = all(
        `SELECT a.*,c.name AS course_name FROM activity a LEFT JOIN courses c ON c.id=a.course_id
         WHERE a.user_id=? ORDER BY a.created_at DESC LIMIT 15`,
        [u.id],
      );
    } else {
      for (const c of cs) visibleStudents.set(c, new Set([
        ...classStudents(teachingClasses(u, c).map((x) => x.id)).map((s) => s.id),
        ...directCourseStudents(c).filter((s) => canSeeDirectStudent(u, c, s)).map((s) => s.id),
      ]));
      activity = all(
        `SELECT a.*,c.name AS course_name,us.real_name FROM activity a
         LEFT JOIN courses c ON c.id=a.course_id LEFT JOIN users us ON us.id=a.user_id
         ORDER BY a.created_at DESC LIMIT 300`,
      )
        .filter((a) => a.user_id === u.id || (a.course_id && visibleStudents.get(a.course_id)?.has(a.user_id) && ["read", "homework", "assessment", "discussion"].includes(a.type)))
        .slice(0, 15);
    }

    const wrongCount = get("SELECT COUNT(*) n FROM wrong_questions WHERE user_id=? AND mastered=0", [u.id])!.n;
    const pendingHomework = homework.filter((h) =>
      u.role === "student"
        ? h.status === "published" && (!h.submission || ["draft", "returned"].includes(h.submission.status))
        : h.status === "published" && (h.stats?.pending || 0) > 0,
    );
    const pendingAssessments = assessments.filter((a) =>
      u.role === "student"
        ? a.status === "published" && (!a.attempt || a.attempt.status === "in_progress")
        : (a.stats?.pending || 0) > 0,
    );
    const scores = u.role === "student"
      ? [
          ...homework.filter((h) => h.submission?.status === "graded" && h.submission.score != null).map((h) => (Number(h.submission.score) / Number(h.max_score || 100)) * 100),
          ...assessments.filter((a) => a.attempt?.status === "graded" && a.attempt.score != null).map((a) => Number(a.attempt.score)),
        ]
      : [];
    const studentCount = isStaff(u)
      ? uniq(cs.flatMap((c) => [...(visibleStudents.get(c) || [])])).length
      : 0;

    homework.sort((a, b) => {
      const pa = pendingHomework.includes(a) ? 0 : 1;
      const pb = pendingHomework.includes(b) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return String(a.due_at || "9999").localeCompare(String(b.due_at || "9999"));
    });

    const workflow: Row[] = [];
    const add = (key: string, label: string, count: number, view: string, params: Record<string, string> = {}) => {
      if (count > 0) workflow.push({ key, label, count, view, params });
    };
    const [{ enrollmentHandlers }, { gradebookHandlers }] = await Promise.all([
      import("./enrollment"), import("./gradebook"),
    ]);
    const appeals: any = await gradebookHandlers["appeals.list"](u, { status: "pending", page_size: 1 });
    if (isStaff(u)) {
      const review: any = await enrollmentHandlers["enrollment.reviewList"](u, { status: "pending", page_size: 1 });
      if (u.role === "admin") {
        const teachers: any = await enrollmentHandlers["enrollment.reviewList"](u, { status: "pending", role: "teacher", page_size: 1 });
        add("teacher_applications", "待审核教师授课申请", Number(teachers.total || 0), "enrollment", { tab: "review" });
        add("student_applications", "待审核学生选课申请", Math.max(0, Number(review.total || 0) - Number(teachers.total || 0)), "enrollment", { tab: "review" });
      } else {
        add("student_applications", "待审核学生选课申请", Number(review.total || 0), "enrollment", { tab: "review" });
      }
      const classPending = all(
        `SELECT m.class_id,m.user_id FROM class_members m JOIN classes c ON c.id=m.class_id
         WHERE m.status='pending' AND COALESCE(c.archived,0)=0 AND (?='admin' OR c.owner_id=?)`,
        [u.role, u.id],
      ).length;
      add("class_applications", "待审核入班申请", classPending, "classes");
      add("assessment_review", "待批阅测评", assessments.reduce((n, a) => n + Number(a.stats?.pending || 0), 0), "grades", { tab: "queue", state: "pending_review" });
      add("release", "已复核待公布成绩", [...homework, ...assessments].reduce((n, t) => n + Number(t.stats?.reviewed || 0), 0), "grades", { tab: "queue", state: "reviewed" });
      add("appeals", "待处理成绩申诉", Number(appeals.total || 0), "grades", { tab: "appeals" });
      if (u.role === "admin") {
        add("pending_users", "待审核账号", Number(get("SELECT COUNT(*) n FROM users WHERE status='pending'")!.n), "admin", { tab: "users" });
      }
    } else {
      const mine: any = await enrollmentHandlers["enrollment.mine"](u, { status: "pending", page_size: 1 });
      add("my_applications", "待审核选课申请", Number(mine.total || 0), "enrollment", { tab: "mine" });
      add("rejected_applications", "未通过的选课申请", Number(mine.counts?.rejected || 0), "enrollment", { tab: "mine" });
      add("awaiting_grades", "已提交待公布成绩",
        homework.filter((h) => h.submission?.status === "submitted").length +
        assessments.filter((a) => !a.self_practice && a.attempt?.status === "submitted").length,
        "grades", { tab: "book", state: "pending_review" });
      add("returned", "被退回需修改",
        homework.filter((h) => h.submission?.status === "returned").length +
        assessments.filter((a) => a.attempt?.status === "returned").length,
        "grades", { tab: "book", state: "returned" });
      add("appeals", "处理中的成绩申诉", Number(appeals.total || 0), "grades", { tab: "appeals" });
    }

    return {
      workflow,
      courses,
      homework,
      assessments,
      announcements: listAnnouncements(u).slice(0, 8),
      recent_files: recentFiles,
      events,
      stats: {
        course_count: courses.length,
        class_count: classAccessCount(u),
        student_count: studentCount,
        pending_homework: pendingHomework.length,
        pending_assessments: pendingAssessments.length,
        completed_files: files.filter((f) => f.completed).length,
        file_count: files.length,
        avg_score: avg(scores),
        unread: get("SELECT COUNT(*) n FROM notifications WHERE user_id=? AND is_read=0", [u.id])!.n,
      },
      activity,
      wrong_count: wrongCount,
    };
  },
};

function classAccessCount(u: User): number {
  return get(
    u.role === "admin"
      ? "SELECT COUNT(*) n FROM classes"
      : u.role === "teacher"
        ? "SELECT COUNT(DISTINCT c.id) n FROM classes c WHERE c.owner_id=? OR EXISTS(SELECT 1 FROM class_courses cc WHERE cc.class_id=c.id AND cc.teacher_id=?)"
        : "SELECT COUNT(*) n FROM class_members WHERE user_id=? AND status='active'",
    u.role === "admin" ? [] : u.role === "teacher" ? [u.id, u.id] : [u.id],
  )!.n;
}

export { fail };
