import { get, now, run } from "@/lib/core/db";
import { audit } from "@/lib/platform/membership";
import { userById, verifyPasswordAsync } from "@/lib/core/access";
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
    const row =
      get("SELECT id,password_hash,status FROM users WHERE username=?", [username]) ||
      get("SELECT id,password_hash,status FROM users WHERE student_no<>'' AND student_no=? LIMIT 1", [username]);
    if (!row || !(await verifyPasswordAsync(password, row.password_hash))) {
      const active = record && record.until > Date.now() ? record : { count: 0, until: Date.now() + 5 * 60000 };
      active.count++;
      if (attempts.size > 1000) attempts.clear();
      attempts.set(key, active);
      return json({ error: "用户名或密码错误" }, 401);
    }
    attempts.delete(key);
    if (!["active", "pending", "rejected"].includes(String(row.status || "active")))
      return json({ error: "账号已停用，请联系管理员" }, 403);
    run("UPDATE users SET last_login_at=? WHERE id=?", [now(), row.id]);
    audit(row.id, "auth.login", "user", row.id, {});
    return json({ user: userById(row.id) }, 200, { "Set-Cookie": sessionCookie(req, row.id) });
  } catch (e) {
    return errorResponse(e);
  }
}
