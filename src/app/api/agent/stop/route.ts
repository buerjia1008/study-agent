import { api, body } from "@/lib/agent/http";
import { stopRun } from "@/lib/agent/runtime";
import { required } from "@/lib/core/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return api(req, async (user) => stopRun(user, required((await body(req)).conversation_id, "会话 ID")));
}