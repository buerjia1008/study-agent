import { all, fail, required, run, update, now } from "@/lib/core/db";
import { api, body } from "@/lib/agent/http";
import { isRunning, recoverInterrupted, removeConversation } from "@/lib/agent/runtime";
import { ownedConversation, readMessages } from "@/lib/agent/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return api(req, (user) => {
    run("UPDATE conversations SET course_id=NULL WHERE user_id=? AND course_id IS NOT NULL", [user.id]);
    const id = new URL(req.url).searchParams.get("id");
    if (!id) {
      return { conversations: all("SELECT id,title,course_id,created_at,updated_at FROM conversations WHERE user_id=? ORDER BY updated_at DESC", [user.id]) };
    }
    ownedConversation(user, id);
    recoverInterrupted(user, id);
    return { conversation: ownedConversation(user, id), messages: readMessages(user, id), running: isRunning(id) };
  });
}

export async function PATCH(req: Request) {
  return api(req, async (user) => {
    const b = await body(req);
    const c = ownedConversation(user, b.id);
    const title = required(b.title, "会话标题");
    if (title.length > 120) return fail("会话标题不能超过 120 字");
    update("conversations", c.id, { title, updated_at: now() });
    return { conversation: ownedConversation(user, c.id) };
  });
}

export async function DELETE(req: Request) {
  return api(req, (user) => removeConversation(user, required(new URL(req.url).searchParams.get("id"), "会话 ID")));
}