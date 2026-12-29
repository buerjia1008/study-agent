import { requireUser } from "@/lib/core/access";
import { ensureInit } from "@/lib/platform/init";
import { dispatch } from "@/lib/platform/rpc";
import { withLLMScope } from "@/lib/core/llm";
import { body, checkOrigin, errorResponse, json } from "@/lib/platform/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    checkOrigin(req);
    ensureInit();
    const user = requireUser(req);
    const data = await body(req);
    const { action, ...params } = data;
    if (typeof action !== "string" || !action) return json({ error: "缺少操作名称" }, 400);
    return json(await withLLMScope({ userId: user.id, signal: req.signal }, () => dispatch(user, action, params)));
  } catch (e) {
    return errorResponse(e);
  }
}
