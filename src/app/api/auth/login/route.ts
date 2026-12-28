import { NextResponse } from "next/server";
import { dbGet } from "@/lib/db";
import { encodeSession, sessionCookieName, verifyPassword } from "@/lib/auth";

export async function POST(req: Request) {
  const body = (await req.json()) as { username?: string; password?: string };
  const username = body.username?.trim() || "";
  const password = body.password || "";
  const user = dbGet<{ id: string; password_hash: string }>(
    "SELECT id, password_hash FROM users WHERE username = ?",
    [username],
  );
  if (!user || !verifyPassword(password, user.password_hash)) {
    return NextResponse.json({ error: "用户名或密码不正确" }, { status: 401 });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(sessionCookieName(), encodeSession(user.id), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
  });
  return res;
}
