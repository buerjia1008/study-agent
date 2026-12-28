import { checkOrigin, clearCookie, errorResponse, json } from "@/lib/platform/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    checkOrigin(req);
    return json({ ok: true }, 200, { "Set-Cookie": clearCookie(req) });
  } catch (e) {
    return errorResponse(e);
  }
}
