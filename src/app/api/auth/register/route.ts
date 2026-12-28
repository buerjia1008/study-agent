import { fail, get, insert, now, tx, uid } from "@/lib/core/db";
import { hashPassword, userById } from "@/lib/core/access";
import { ensureInit } from "@/lib/platform/init";
import { joinClass, validatePassword, validateUsername } from "@/lib/platform/courses";
import { body, checkOrigin, errorResponse, json, sessionCookie } from "@/lib/platform/http";
import { text } from "@/lib/platform/util";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    checkOrigin(req);
    ensureInit();
    const p = await body(req, 10000);
    const username = text(p.username, "用户名", 64);
    validateUsername(username);
    const password = validatePassword(p.password);
    const realName = text(p.real_name, "姓名", 80);
    const result = tx(() => {
      if (get("SELECT id FROM users WHERE username=?", [username])) return fail("用户名已存在", 409);
      const id = uid("u");
      insert("users", {
        id, username, password_hash: hashPassword(password), real_name: realName,
        role: "student", student_no: text(p.student_no, "学号", 80, true),
        department: "", created_at: now(),
      });
      const user = userById(id)!;
      const joined = p.invite_code ? joinClass(user, p.invite_code) : null;
      return { user, ...(joined ? { joined: { status: joined.status, class: joined.class } } : {}) };
    });
    return json(result, 200, { "Set-Cookie": sessionCookie(req, result.user.id) });
  } catch (e) {
    return errorResponse(e);
  }
}
