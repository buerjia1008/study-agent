import { required } from "@/lib/core/db";
import { api } from "@/lib/agent/http";
import { frameResponse } from "@/lib/agent/browser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return api(req, (user) => {
    const q = new URL(req.url).searchParams;
    return frameResponse(user, required(q.get("id"), "网页 ID"), q.get("img"), req.signal);
  });
}