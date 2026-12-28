import { get } from "@/lib/core/db";
import { userById, verifyPassword } from "@/lib/core/access";
import { ensureInit } from "@/lib/platform/init";
import { body, checkOrigin, errorResponse, json, sessionCookie } from "@/lib/platform/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const attempts = new Map<string, { count: number; until: number }>();

export async function POST(req: Request) {
  try {
    checkOrigin(req);
    ensureInit();
    const p = await body(req, 10000);
    const username = typeof p.username === "string" ? p.username.trim() : "";
    const password = typeof p.password === "string" ? p.password : "";
    if (!username || !password) return json({ error: "请输入用户名和密码" }, 400);
    const key = username.toLowerCase();
    const record = attempts.get(key);
    if (record && record.until > Date.now() && record.count >= 10)
      return json({ error: "登录失败次数过多，请稍后再试" }, 429);
    const row = get("SELECT id,password_hash FROM users WHERE username=?", [username]);
    if (!row || !verifyPassword(password, row.password_hash)) {
      const active = record && record.until > Date.now() ? record : { count: 0, until: Date.now() + 5 * 60000 };
      active.count++;
      if (attempts.size > 1000) attempts.clear();
      attempts.set(key, active);
      return json({ error: "用户名或密码错误" }, 401);
    }
    attempts.delete(key);
    return json({ user: userById(row.id) }, 200, { "Set-Cookie": sessionCookie(req, row.id) });
  } catch (e) {
    return errorResponse(e);
  }
}
