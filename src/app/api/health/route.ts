import { get } from "@/lib/core/db";
import { embeddingsAvailable, llmAvailable } from "@/lib/core/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Liveness probe for launchers and containers. Exposes capability flags only.
export async function GET() {
  try {
    get("SELECT 1 AS ok");
    const up = (globalThis as { __studyAgentRuns?: Map<string, unknown> }).__studyAgentRuns;
    return Response.json({
      ok: true,
      uptime_s: Math.round(process.uptime()),
      llm: llmAvailable(),
      retrieval: embeddingsAvailable() ? "hybrid" : "bm25",
      active_runs: up?.size || 0,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
