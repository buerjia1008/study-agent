import { all, fail, get, parse, type Row } from "../core/db";
import { accessibleCourses, classAccess, classStudents, isStaff, type User } from "../core/access";
import { assessmentHandlers } from "./assessments";
import { homeworkHandlers } from "./homework";
import { courseCard } from "./courses";
import { listAnnouncements } from "./community";
import { learningHandlers } from "./learning";
import { listFiles } from "./files";
import {
  avg, canSeeTask, courseIds, marks, round, teachingClasses, uniq, type Handlers,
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

  const studentsByCourse = new Map<string, Set<string>>();
  for (const cid of cs) {
    let ids: string[];
    if (u.role === "student") ids = [u.id];
    else {
      let classes = teachingClasses(u, cid).map((c) => c.id as string);
      if (selectedClass) classes = classes.filter((id) => id === selectedClass!.id);
      ids = uniq(classStudents(classes).map((s) => s.id as string));
    }
    studentsByCourse.set(cid, new Set(ids));
    for (const id of ids) {
      if (!studentMap.has(id)) {
        const s = get("SELECT id,username,real_name,student_no FROM users WHERE id=?", [id]);
        if (s) studentMap.set(id, { ...s, homework_scores: [], assessment_scores: [], homework_total: 0, homework_submitted: 0, assessment_total: 0, assessment_submitted: 0 });
      }
    }
  }

  const addObservations = (courseId: string, userId: string, questions: unknown, results: unknown) => {
    const qs = parse<Row[]>(questions, []);
    for (const r of parse<Row[]>(results, [])) {
      if (r.correct == null) continue;
      const q = qs.find((x) => x.id === r.question_id);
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
      let targets = uniq(classStudents(targetClasses).map((s) => s.id as string));
      if (u.role === "student") targets = targets.filter((id) => id === u.id);
      const subs = new Map(all("SELECT * FROM submissions WHERE homework_id=?", [h.id]).map((s) => [s.user_id, s]));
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
        if (s.status === "graded" && s.score != null) {
          homeworkGraded++;
          const score = round((Number(s.score) / Number(h.max_score || 100)) * 100);
          scores.push(score);
          homeworkScores.push(score);
          st?.homework_scores.push(score);
        }
        if (["submitted", "graded"].includes(s.status)) {
          const qs = parse<Row[]>(h.questions_json, []);
          if (qs.length) {
            const answers = parse<Record<string, string>>(s.answers_json, {});
            const results = gradeHomework(qs, answers);
            addObservations(h.course_id, sid, qs, results);
          }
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
          let classes = all("SELECT class_id FROM assessment_classes WHERE assessment_id=?", [a.id]).map((r) => r.class_id as string);
          const allowed = new Set(teachingClasses(u, a.course_id).map((c) => c.id));
          classes = classes.filter((c) => allowed.has(c));
          if (selectedClass) classes = classes.filter((c) => c === selectedClass!.id);
          targets = uniq(classStudents(classes).map((s) => s.id as string));
        }
      }
      const scores: number[] = [];
      let lastDate = a.created_at;
      for (const sid of targets) {
        const t = get("SELECT * FROM attempts WHERE assessment_id=? AND user_id=? ORDER BY started_at DESC,rowid DESC LIMIT 1", [a.id, sid]);
        const st = studentMap.get(sid);
        if (a.kind !== "practice") {
          assessmentTotal++;
          if (st) st.assessment_total++;
        }
        if (!t || t.status === "in_progress") continue;
        if (a.kind !== "practice") {
          assessmentSubmitted++;
          if (st) st.assessment_submitted++;
        }
        addObservations(a.course_id, sid, a.questions_json, t.results_json);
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

  const students = [...studentMap.values()].map((s) => {
    const obs = observations.filter((o) => o.user_id === s.id);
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
        `SELECT user_id,course_id FROM wrong_questions WHERE mastered=0 AND course_id IN (${marks(cs)})`,
        cs,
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
  if (isStaff(u)) out.students = students;
  return out;
}

import { gradeAll } from "./questions";
function gradeHomework(qs: Row[], answers: Record<string, string>) {
  return gradeAll(qs as any, answers);
}

export const analyticsHandlers: Handlers = {
  "analytics.get": (u, p) => analytics(u, p),
  "dashboard.get": async (u, p) => {
    const courses = accessibleCourses(u).map((c) => courseCard(u, c));
    const homework: Row[] = await homeworkHandlers["homework.list"](u, {});
    const assessments: Row[] = await assessmentHandlers["assessments.list"](u, {});
    const files = listFiles(u, {});
    const recent = files
      .filter((f) => f.read_at)
      .sort((a, b) => String(b.read_at).localeCompare(String(a.read_at)));
    const recentFiles = (recent.length ? recent : files).slice(0, 6);
    const events = await learningHandlers["events.list"](u, {});
    const cs = courses.map((c) => c.id);

    let activity: Row[];
    if (u.role === "student") {
      activity = all(
        `SELECT a.*,c.name AS course_name FROM activity a LEFT JOIN courses c ON c.id=a.course_id
         WHERE a.user_id=? ORDER BY a.created_at DESC LIMIT 15`,
        [u.id],
      );
    } else {
      const visibleStudents = new Map<string, Set<string>>();
      for (const c of cs) visibleStudents.set(c, new Set(classStudents(teachingClasses(u, c).map((x) => x.id)).map((s) => s.id)));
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
      ? uniq(cs.flatMap((c) => classStudents(teachingClasses(u, c).map((x) => x.id)).map((s) => s.id))).length
      : 0;

    homework.sort((a, b) => {
      const pa = pendingHomework.includes(a) ? 0 : 1;
      const pb = pendingHomework.includes(b) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return String(a.due_at || "9999").localeCompare(String(b.due_at || "9999"));
    });

    return {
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
