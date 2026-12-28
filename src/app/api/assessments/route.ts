import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { dbAll, dbGet, dbRun } from "@/lib/db";
import { randomUUID } from "node:crypto";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });
  const rows =
    user.role === "student"
      ? dbAll(
          `SELECT a.id, a.title, a.kind, a.status, c.name AS course_name
           FROM assessments a JOIN courses c ON c.id = a.course_id
           JOIN enrollments e ON e.course_id = a.course_id AND e.user_id = ?
           WHERE a.status = 'published'
           ORDER BY a.created_at DESC`,
          [user.id],
        )
      : dbAll(
          `SELECT a.id, a.title, a.kind, a.status, c.name AS course_name
           FROM assessments a JOIN courses c ON c.id = a.course_id
           WHERE a.created_by = ?
           ORDER BY a.created_at DESC`,
          [user.id],
        );
  return NextResponse.json({ items: rows });
}

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });
  const body = (await req.json()) as {
    assessmentId?: string;
    answers?: Record<string, string>;
    publishId?: string;
  };
  if (body.publishId) {
    if (user.role === "student") return NextResponse.json({ error: "无权限" }, { status: 403 });
    dbRun("UPDATE assessments SET status = 'published' WHERE id = ? AND created_by = ?", [body.publishId, user.id]);
    return NextResponse.json({ ok: true });
  }
  if (!body.assessmentId) return NextResponse.json({ error: "缺少测评" }, { status: 400 });
  const exam = dbGet<{ questions_json: string }>("SELECT questions_json FROM assessments WHERE id = ?", [body.assessmentId]);
  if (!exam) return NextResponse.json({ error: "测评不存在" }, { status: 404 });
  const questions = JSON.parse(exam.questions_json) as { id: string; answer: string }[];
  let correct = 0;
  for (const q of questions) {
    if ((body.answers?.[q.id] || "").trim() === q.answer) correct += 1;
  }
  const score = questions.length ? Math.round((correct / questions.length) * 100) : 0;
  dbRun(
    "INSERT INTO assessment_attempts (id, assessment_id, user_id, answers_json, score, status, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [randomUUID(), body.assessmentId, user.id, JSON.stringify(body.answers || {}), score, "submitted", new Date().toISOString()],
  );
  return NextResponse.json({ score, correct, total: questions.length });
}
