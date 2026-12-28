import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { dbGet } from "@/lib/db";

export async function GET(_: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });
  const { id } = await ctx.params;
  const exam = dbGet<{
    id: string;
    title: string;
    kind: string;
    status: string;
    questions_json: string;
  }>("SELECT id, title, kind, status, questions_json FROM assessments WHERE id = ?", [id]);
  if (!exam) return NextResponse.json({ error: "测评不存在" }, { status: 404 });
  if (user.role === "student" && exam.status !== "published") {
    return NextResponse.json({ error: "测评尚未发布" }, { status: 403 });
  }
  const questions = JSON.parse(exam.questions_json) as Record<string, unknown>[];
  const safe = questions.map((q) => {
    if (user.role === "student") {
      const { answer, explanation, ...rest } = q;
      return rest;
    }
    return q;
  });
  return NextResponse.json({ ...exam, questions: safe, questions_json: undefined });
}
