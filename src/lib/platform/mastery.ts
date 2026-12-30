import { all, get, parse, type Row } from "../core/db";
import { classStudents, type User } from "../core/access";
import { isSelfAssessment } from "./questions";
import { gradingSelect, prefetchAttemptFeedback, readGrading, resultsOf } from "./grading-core";
import {
  canSeeTask, directCourseStudents, groupBy, latestAttempts, marks, taskStudents, teachingClasses, uniq,
} from "./util";

export type MasteryObservation = {
  course_id: string;
  chapter: string;
  kp: string;
  value: number;
  correct: boolean;
  user_id: string;
};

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

function indexQuestions(questions: unknown) {
  const m = new Map<unknown, Row>();
  for (const q of parse<Row[]>(questions, [])) if (!m.has(q.id)) m.set(q.id, q);
  return m;
}

function addObservations(out: MasteryObservation[], courseId: string, userId: string, qs: Map<unknown, Row>, results: unknown) {
  for (const r of parse<Row[]>(results, [])) {
    if (r.correct == null) continue;
    const q = qs.get(r.question_id);
    if (!q) continue;
    out.push({
      course_id: courseId,
      chapter: q.chapter || "未分章节",
      kp: q.kp || "综合知识",
      value: Number(r.max_score) ? (Number(r.score) / Number(r.max_score)) * 100 : 0,
      correct: Boolean(r.correct),
      user_id: userId,
    });
  }
}

/** Same inclusion rules as learning analytics: homework and latest attempts, released results for students. */
export function collectMasteryObservations(u: User, courseIds: string[], classId?: string): MasteryObservation[] {
  const observations: MasteryObservation[] = [];
  if (!courseIds.length) return observations;
  const staff = u.role !== "student";
  const studentsByCourse = new Map<string, Set<string>>();
  for (const cid of courseIds) {
    if (u.role === "student") {
      studentsByCourse.set(cid, new Set([u.id]));
      continue;
    }
    let classes = teachingClasses(u, cid).map((c) => c.id as string);
    if (classId) classes = classes.filter((id) => id === classId);
    const roster = [
      ...classStudents(classes),
      ...directCourseStudents(cid)
        .filter((s) => !classId || s.class_id === classId)
        .filter((s) => canSeeDirectStudent(u, cid, s)),
    ];
    studentsByCourse.set(cid, new Set(uniq(roster.map((s) => s.id as string))));
  }

  const homeworks = all(`SELECT * FROM homework WHERE status<>'draft' AND course_id IN (${marks(courseIds)})`, courseIds)
    .filter((h) => canSeeTask(u, "homework", h));
  const homeworkIds = homeworks.map((h) => h.id as string);
  const homeworkSubs = homeworkIds.length
    ? groupBy(
      u.role === "student"
        ? all(`SELECT ${gradingSelect("homework")} FROM submissions WHERE user_id=? AND homework_id IN (${marks(homeworkIds)})`, [u.id, ...homeworkIds])
        : all(`SELECT ${gradingSelect("homework")} FROM submissions WHERE homework_id IN (${marks(homeworkIds)})`, homeworkIds),
      (s) => s.homework_id,
    )
    : new Map<string, Row[]>();
  for (const h of homeworks) {
    let targets = u.role === "student" ? [u.id] : uniq(taskStudents(u, "homework", h).map((s) => s.id as string));
    if (classId) {
      const members = studentsByCourse.get(h.course_id) || new Set<string>();
      targets = targets.filter((id) => members.has(id));
    }
    if (u.role === "student") targets = targets.filter((id) => id === u.id);
    const subs = new Map((homeworkSubs.get(h.id) || []).map((s) => [s.user_id, s]));
    const qs = indexQuestions(h.questions_json);
    if (!qs.size) continue;
    for (const sid of targets) {
      const s = subs.get(sid);
      if (!s) continue;
      const included = staff ? s.status === "graded" : Boolean(s.released_at) && s.status === "graded";
      if (included) addObservations(observations, h.course_id, sid, qs, resultsOf(readGrading("homework", h, s)));
    }
  }

  const assessments = all(`SELECT * FROM assessments WHERE status<>'draft' AND course_id IN (${marks(courseIds)})`, courseIds);
  for (const a of assessments) {
    let targets: string[] = [];
    if (u.role === "student") {
      if (!canSeeTask(u, "assessment", a)) continue;
      targets = [u.id];
    } else {
      const creator = get("SELECT role FROM users WHERE id=?", [a.created_by]);
      if (creator?.role === "student") {
        targets = [...(studentsByCourse.get(a.course_id) || [])].filter((id) => id === a.created_by);
      } else {
        if (!canSeeTask(u, "assessment", a)) continue;
        targets = uniq(taskStudents(u, "assessment", a).map((s) => s.id as string));
        if (classId) {
          const members = studentsByCourse.get(a.course_id) || new Set<string>();
          targets = targets.filter((id) => members.has(id));
        }
      }
    }
    if (!targets.length) continue;
    const latest = latestAttempts(a.id, gradingSelect("assessment"), u.role === "student" ? u.id : undefined);
    prefetchAttemptFeedback([...latest.values()].map((t) => t.id));
    const self = isSelfAssessment(a);
    const qs = indexQuestions(a.questions_json);
    for (const sid of targets) {
      const t = latest.get(sid);
      if (!t || t.status === "in_progress" || t.status === "returned") continue;
      if (u.role === "student" && !self && !t.released_at) continue;
      if (!self && !t.reviewed_at && !t.released_at) continue;
      addObservations(observations, a.course_id, sid, qs, self ? t.results_json : resultsOf(readGrading("assessment", a, t)));
    }
  }
  return observations;
}
