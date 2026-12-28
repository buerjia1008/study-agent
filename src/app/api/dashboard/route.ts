import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { classOverview, coursesForUser, studentHomework, studentScores } from "@/lib/academic";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });
  if (user.role === "student") {
    const homework = studentHomework(user.id);
    const scores = studentScores(user.id);
    return NextResponse.json({
      user,
      courses: coursesForUser(user),
      homework,
      scores,
      missing: homework.filter((h) => h.status === "missing").length,
    });
  }
  return NextResponse.json({
    user,
    courses: coursesForUser(user),
    classes: classOverview(user.id),
  });
}
