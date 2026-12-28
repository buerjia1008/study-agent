import { ensureInit } from "@/lib/platform/init";
import { handleInternalMcp } from "@/lib/agent/mcp";
import { errorResponse } from "@/lib/agent/http";
import { initAgentStore } from "@/lib/agent/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    ensureInit();
    initAgentStore();
    return await handleInternalMcp(req);
  } catch (e) {
    return errorResponse(e);
  }
}