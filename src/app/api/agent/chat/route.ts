import { api, body, ndjson } from "@/lib/agent/http";
import { resumeChat, startChat } from "@/lib/agent/runtime";
import { internalBase } from "@/lib/agent/mcp";
import { required } from "@/lib/core/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request) {
  return api(req, async (user) => ndjson(startChat(user, await body(req), internalBase(req))));
}

export async function GET(req: Request) {
  return api(req, (user) => {
    const id = required(new URL(req.url).searchParams.get("conversation_id"), "会话 ID");
    return ndjson(resumeChat(user, id));
  });
}