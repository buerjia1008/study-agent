import { AppError, fail, required } from "@/lib/core/db";
import { api, body } from "@/lib/agent/http";
import { browserHistory, clearBrowserHistory, getPage, openPage, webSearch } from "@/lib/agent/browser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return api(req, (user) => {
    const id = new URL(req.url).searchParams.get("id");
    return id ? getPage(user, id) : { history: browserHistory(user) };
  });
}

export async function POST(req: Request) {
  return api(req, async (user) => {
    const b = await body(req);
    if (b.action === "open") return openPage(user, required(b.url, "网址"), req.signal);
    if (b.action === "search") {
      try {
        return await webSearch(required(b.query, "搜索内容"), req.signal);
      } catch (e) {
        if (e instanceof AppError) throw e;
        throw new AppError(e instanceof Error ? e.message : "搜索失败", 502);
      }
    }
    return fail("未知的浏览器操作");
  });
}

export async function DELETE(req: Request) {
  return api(req, (user) => {
    clearBrowserHistory(user, new URL(req.url).searchParams.get("id"));
    return { ok: true };
  });
}