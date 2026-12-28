import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { coursesForUser } from "@/lib/academic";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ user: null }, { status: 401 });
  return NextResponse.json({ user, courses: coursesForUser(user) });
}
