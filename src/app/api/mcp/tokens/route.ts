import { required } from "@/lib/core/db";
import { api, body } from "@/lib/agent/http";
import { createExternalToken, listExternalTokens, revokeExternalToken } from "@/lib/agent/mcp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return api(req, (user) => ({ tokens: listExternalTokens(user) }));
}

export async function POST(req: Request) {
  return api(req, async (user) => {
    const b = await body(req);
    const days = b.days === undefined ? 7 : Number(b.days);
    return createExternalToken(user, typeof b.name === "string" ? b.name : "", Number.isFinite(days) ? days : 7);
  });
}

export async function DELETE(req: Request) {
  return api(req, (user) => revokeExternalToken(user, required(new URL(req.url).searchParams.get("id"), "令牌 ID")));
}