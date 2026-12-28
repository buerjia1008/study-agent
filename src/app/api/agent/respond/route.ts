import { api, body } from "@/lib/agent/http";
import { respond } from "@/lib/agent/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return api(req, async (user) => respond(user, await body(req)));
}