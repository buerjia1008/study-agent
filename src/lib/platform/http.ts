import { AppError, fail } from "../core/db";
import { COOKIE, signSession } from "../core/access";

export function checkOrigin(req: Request): void {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase())) return;
  const origin = req.headers.get("origin");
  const fetchSite = req.headers.get("sec-fetch-site");
  const url = new URL(req.url);
  const host = req.headers.get("host") || url.host;
  if (origin) {
    if (origin === "null") return fail("请求来源不被允许", 403);
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      return fail("请求来源不被允许", 403);
    }
    if (parsed.host !== host && parsed.origin !== url.origin) return fail("请求来源不被允许", 403);
    return;
  }
  if (fetchSite === "cross-site") return fail("请求来源不被允许", 403);
  const referer = req.headers.get("referer");
  if (referer) {
    try {
      const r = new URL(referer);
      if (r.host !== host && r.origin !== url.origin) return fail("请求来源不被允许", 403);
    } catch {
      return fail("请求来源不被允许", 403);
    }
  }
}

export function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  const h = new Headers(headers);
  h.set("Content-Type", "application/json; charset=utf-8");
  h.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(data), { status, headers: h });
}

export function errorResponse(e: unknown): Response {
  if (e instanceof AppError) return json({ error: e.message }, e.status);
  // Handle errors across Next.js module instances.
  if (e && typeof e === "object" && (e as any).name === "AppError" && typeof (e as any).status === "number")
    return json({ error: (e as any).message }, (e as any).status);
  const err = e as any;
  if (err?.name === "AbortError" || err?.name === "TimeoutError") return json({ error: "请求已取消或超时" }, 408);
  console.error("[platform]", err?.message || e);
  if (String(err?.message || "").includes("UNIQUE constraint failed")) return json({ error: "记录已存在，请勿重复创建" }, 409);
  return json({ error: "服务器处理失败，请稍后重试" }, 500);
}

export async function body(req: Request, maxBytes = 30 * 1024 * 1024): Promise<Record<string, any>> {
  const length = Number(req.headers.get("content-length") || 0);
  if (length > maxBytes) return fail("请求内容过大", 413);
  let data: any;
  try {
    data = await req.json();
  } catch {
    return fail("请求内容不是有效的 JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return fail("请求内容格式不正确");
  return data;
}

export function sessionCookie(req: Request, userId: string): string {
  const url = new URL(req.url);
  const secure = url.protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
  return `${COOKIE}=${encodeURIComponent(signSession(userId))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 86400}${secure ? "; Secure" : ""}`;
}
export function clearCookie(req: Request): string {
  const url = new URL(req.url);
  const secure = url.protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}
