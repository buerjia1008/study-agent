import { ensureInit } from "@/lib/platform/init";
import { registerAccount, registrationCatalog } from "@/lib/platform/enrollment";
import { body, checkOrigin, errorResponse, json, sessionCookie } from "@/lib/platform/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    ensureInit();
    return json(registrationCatalog());
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request) {
  try {
    checkOrigin(req);
    ensureInit();
    const p = await body(req, 30000);
    const result = registerAccount(p);
    return json(result, 200, { "Set-Cookie": sessionCookie(req, result.user.id) });
  } catch (e) {
    return errorResponse(e);
  }
}