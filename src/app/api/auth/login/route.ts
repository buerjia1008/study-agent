import { get, now, run } from "@/lib/core/db";
import { audit } from "@/lib/platform/membership";
import { userById, verifyPasswordAsync } from "@/lib/core/access";
import { reserveAttempt } from "@/lib/core/login-throttle";
import { ensureInit } from "@/lib/platform/init";
import { body, checkOrigin, errorResponse, json, sessionCookie } from "@/lib/platform/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    checkOrigin(req);
    ensureInit();
    const p = await body(req, 10000);
    const username = typeof p.username === "string" ? p.username.trim() : "";
    const password = typeof p.password === "string" ? p.password : "";
    if (!username || !password) return json({ error: "请输入用户名和密码" }, 400);
    const row =
      get("SELECT id,password_hash,status FROM users WHERE username=?", [username]) ||
      get("SELECT id,password_hash,status FROM users WHERE student_no<>'' AND student_no=? LIMIT 1", [username]);
    // Username and student number of the same account share one counter.
    const attempt = reserveAttempt(username, row?.id);
    if (!attempt) return json({ error: "登录失败次数过多，请稍后再试" }, 429);
    let valid = false;
    try {
      valid = Boolean(row) && (await verifyPasswordAsync(password, row!.password_hash));
    } catch (e) {
      attempt.cancel();
      throw e;
    }
    if (!row || !valid) return json({ error: "用户名或密码错误" }, 401);
    // The account may have been changed while the hash was being verified.
    const fresh = get("SELECT password_hash,status FROM users WHERE id=?", [row.id]);
    if (!fresh || fresh.password_hash !== row.password_hash) return json({ error: "用户名或密码错误" }, 401);
    attempt.success();
    if (!["active", "pending", "rejected"].includes(String(fresh.status || "active")))
      return json({ error: "账号已停用，请联系管理员" }, 403);
    run("UPDATE users SET last_login_at=? WHERE id=?", [now(), row.id]);
    audit(row.id, "auth.login", "user", row.id, {});
    return json({ user: userById(row.id) }, 200, { "Set-Cookie": sessionCookie(req, row.id) });
  } catch (e) {
    return errorResponse(e);
  }
}
