import { dbAll, dbGet } from "./db";
import type { SessionUser } from "./auth";

export type CourseRef = { id: string; name: string; class_id: string; class_name: string };

export function coursesForUser(user: SessionUser): CourseRef[] {
  if (user.role === "teacher" || user.role === "admin") {
    return dbAll<CourseRef>(
      `SELECT c.id, c.name, cl.id AS class_id, cl.name AS class_name
       FROM class_courses cc
       JOIN courses c ON c.id = cc.course_id
       JOIN classes cl ON cl.id = cc.class_id
       WHERE cc.teacher_id = ?
       ORDER BY cl.name, c.name`,
      [user.id],
    );
  }
  return dbAll<CourseRef>(
    `SELECT c.id, c.name, cl.id AS class_id, cl.name AS class_name
     FROM enrollments e
     JOIN courses c ON c.id = e.course_id
     JOIN classes cl ON cl.id = e.class_id
     WHERE e.user_id = ?
     ORDER BY c.name`,
    [user.id],
  );
}

export function studentHomework(userId: string) {
  return dbAll<{
    id: string;
    title: string;
    course_name: string;
    due_at: string;
    status: string;
    score: number | null;
  }>(
    `SELECT h.id, h.title, c.name AS course_name, h.due_at, s.status, s.score
     FROM homework h
     JOIN homework_submissions s ON s.homework_id = h.id
     JOIN courses c ON c.id = h.course_id
     WHERE s.user_id = ?
     ORDER BY h.due_at`,
    [userId],
  );
}

export function studentScores(userId: string) {
  return dbAll<{
    title: string;
    course_name: string;
    kind: string;
    score: number | null;
    max_score: number;
    status: string;
  }>(
    `SELECT q.title, c.name AS course_name, q.kind, s.score, q.max_score, s.status
     FROM quizzes q
     JOIN quiz_scores s ON s.quiz_id = q.id
     JOIN courses c ON c.id = q.course_id
     WHERE s.user_id = ?
     ORDER BY c.name, q.title`,
    [userId],
  );
}

export function classOverview(teacherId: string, className?: string) {
  const classes = dbAll<{ id: string; name: string }>(
    `SELECT DISTINCT cl.id, cl.name
     FROM class_courses cc JOIN classes cl ON cl.id = cc.class_id
     WHERE cc.teacher_id = ? ${className ? "AND cl.name = ?" : ""}
     ORDER BY cl.name`,
    className ? [teacherId, className] : [teacherId],
  );
  return classes.map((cls) => {
    const students = dbAll<{
      id: string;
      real_name: string;
      student_no: string;
      missing: number;
      avg_score: number | null;
    }>(
      `SELECT u.id, u.real_name, u.student_no,
              (SELECT COUNT(*)
                 FROM homework h
                 JOIN homework_submissions hs ON hs.homework_id = h.id
                WHERE h.class_id = ? AND hs.user_id = u.id AND hs.status = 'missing') AS missing,
              (SELECT AVG(qs.score)
                 FROM quizzes q
                 JOIN quiz_scores qs ON qs.quiz_id = q.id
                WHERE q.class_id = ? AND qs.user_id = u.id AND qs.score IS NOT NULL) AS avg_score
       FROM users u
       WHERE u.id IN (SELECT user_id FROM enrollments WHERE class_id = ?)
       ORDER BY u.student_no`,
      [cls.id, cls.id, cls.id],
    );
    return { ...cls, students };
  });
}

export function publicQuestions(courseId: string, chapter?: string, limit = 8) {
  if (chapter) {
    return dbAll(
      `SELECT id, chapter, kp, type, difficulty, stem, options_json, answer, explanation
       FROM questions WHERE course_id = ? AND visibility = 'public' AND chapter LIKE ?
       ORDER BY difficulty, id LIMIT ?`,
      [courseId, `%${chapter}%`, limit],
    );
  }
  return dbAll(
    `SELECT id, chapter, kp, type, difficulty, stem, options_json, answer, explanation
     FROM questions WHERE course_id = ? AND visibility = 'public'
     ORDER BY difficulty, id LIMIT ?`,
    [courseId, limit],
  );
}

export function findCourseByName(name: string, allowed: CourseRef[]): CourseRef | undefined {
  return allowed.find((c) => name.includes(c.name) || c.name.includes(name));
}

export function getCourse(courseId: string) {
  return dbGet<{ id: string; name: string; instructor: string; summary: string }>(
    "SELECT id, name, instructor, summary FROM courses WHERE id = ?",
    [courseId],
  );
}
