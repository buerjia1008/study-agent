import { AppError, fail } from "@/lib/core/db";
import { requireUser, type User } from "@/lib/core/access";
import { ensureInit } from "@/lib/platform/init";
import { errorMessage, initAgentStore } from "./store";

export function errorResponse(e: unknown): Response {
  if (e instanceof AppError) return Response.json({ error: e.message }, { status: e.status });
  const status = typeof (e as any)?.status === "number" ? (e as any).status : 500;
  if (status >= 500) console.error("智能体接口错误：", errorMessage(e));
  return Response.json({ error: status >= 500 && !(e instanceof AppError) ? (status === 500 ? "服务器处理请求失败" : errorMessage(e)) : errorMessage(e) }, { status });
}

export async function body(req: Request): Promise<Record<string, any>> {
  const text = await req.text();
  if (text.length > 2 * 1024 * 1024) return fail("请求内容过大", 413);
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    return fail("请求格式错误");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return fail("请求格式错误");
  return data;
}

export function checkOrigin(req: Request) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
  const origin = req.headers.get("origin");
  if (!origin) return;
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  try {
    const o = new URL(origin);
    if (host && o.host === host) return;
    if (o.origin === new URL(req.url).origin) return;
  } catch {}
  fail("不允许跨站请求", 403);
}

export async function api<T = any>(
  req: Request,
  handler: (user: User) => Promise<T> | T,
): Promise<Response> {
  try {
    ensureInit();
    initAgentStore();
    const user = requireUser(req);
    checkOrigin(req);
    const result = await handler(user);
    if (result instanceof Response) return result;
    return Response.json(result ?? { ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}

export function ndjson(stream: ReadableStream<Uint8Array>) {
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
