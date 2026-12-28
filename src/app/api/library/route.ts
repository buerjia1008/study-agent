import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { coursesForUser } from "@/lib/academic";
import { dbAll } from "@/lib/db";
import { keywordFallback } from "@/lib/rag";

export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });
  const url = new URL(req.url);
  const q = url.searchParams.get("q") || "";
  const courses = coursesForUser(user);
  const ids = [...new Set(courses.map((c) => c.id))];
  if (q) {
    return NextResponse.json({ hits: keywordFallback(q, ids, 8) });
  }
  const placeholders = ids.map(() => "?").join(",") || "''";
  const items = ids.length
    ? dbAll(
        `SELECT m.id, m.title, m.chapter, m.source, m.text, c.name AS course_name
         FROM materials m JOIN courses c ON c.id = m.course_id
         WHERE m.course_id IN (${placeholders})
         ORDER BY c.name, m.chapter`,
        ids,
      )
    : [];
  return NextResponse.json({ items });
}
