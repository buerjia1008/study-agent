import { requireUser } from "@/lib/core/access";
import { fail } from "@/lib/core/db";
import { ensureInit } from "@/lib/platform/init";
import { MAX_FILE_SIZE, saveFile } from "@/lib/platform/files";
import { checkOrigin, errorResponse, json } from "@/lib/platform/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    checkOrigin(req);
    ensureInit();
    const user = requireUser(req);
    if (user.status && user.status !== "active") return fail("账号尚未通过审核，暂不能上传文件", 403);
    const length = Number(req.headers.get("content-length") || 0);
    if (length > MAX_FILE_SIZE * 3) return fail("上传内容过大", 413);
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return fail("请使用表单上传文件");
    }
    const files = [...form.getAll("file"), ...form.getAll("files")].filter((f): f is File => typeof f !== "string");
    if (!files.length) return fail("请选择要上传的文件");
    if (files.length > 20) return fail("单次最多上传 20 个文件");
    for (const f of files) {
      if (f.size > MAX_FILE_SIZE) return fail("单个文件不能超过 100 MB", 413);
    }
    const kindRaw = String(form.get("kind") || "");
    if (kindRaw && !["course", "personal", "attachment"].includes(kindRaw)) return fail("文件类别不正确");
    const courseId = String(form.get("course_id") || "") || null;
    const kind = (kindRaw || (courseId && user.role !== "student" ? "course" : "personal")) as "course" | "personal" | "attachment";
    const out = [];
    for (const f of files) {
      out.push(
        await saveFile(user, {
          buffer: Buffer.from(await f.arrayBuffer()),
          fileName: f.name,
          courseId,
          kind,
          folder: String(form.get("folder") || ""),
          chapter: String(form.get("chapter") || ""),
        }),
      );
    }
    return json({ files: out });
  } catch (e) {
    return errorResponse(e);
  }
}
