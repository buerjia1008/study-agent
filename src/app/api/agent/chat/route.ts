import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { runAgent } from "@/lib/agent/orchestrator";

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });
  const body = (await req.json()) as { question?: string; slots?: Record<string, string> };
  const question = body.question?.trim() || "";
  if (!question) return NextResponse.json({ error: "请输入问题" }, { status: 400 });
  const events = await runAgent(user, question, body.slots || {});
  return NextResponse.json({ events });
}
