import { all, fail, required, run } from "@/lib/core/db";
import { api, body } from "@/lib/agent/http";
import { addMemory } from "@/lib/agent/academic";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return api(req, (user) => ({
    memories: all("SELECT id,content,created_at FROM memories WHERE user_id=? ORDER BY created_at DESC", [user.id]),
  }));
}

export async function POST(req: Request) {
  return api(req, async (user) => ({ memory: addMemory(user.id, (await body(req)).content) }));
}

export async function DELETE(req: Request) {
  return api(req, (user) => {
    const id = required(new URL(req.url).searchParams.get("id"), "记忆 ID");
    const r = run("DELETE FROM memories WHERE id=? AND user_id=?", [id, user.id]);
    if (!Number(r.changes)) return fail("记忆不存在", 404);
    return { ok: true };
  });
}