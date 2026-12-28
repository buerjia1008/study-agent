import fs from "node:fs";
import { requireUser } from "@/lib/core/access";
import { fail, get } from "@/lib/core/db";
import { ensureInit } from "@/lib/platform/init";
import { absolutePath, fileAccess, readUnits } from "@/lib/platform/files";
import { decodeText, htmlPreview, makeDocx, renderPdfPage, toPdf } from "@/lib/platform/convert";
import { errorResponse } from "@/lib/platform/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MIME: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  txt: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
  markdown: "text/plain; charset=utf-8",
  csv: "text/plain; charset=utf-8",
  tsv: "text/plain; charset=utf-8",
  json: "text/plain; charset=utf-8",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

function disposition(type: "inline" | "attachment", name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())}`;
}

function headers(type: string, dispositionValue: string): Headers {
  return new Headers({
    "Content-Type": type,
    "Content-Disposition": dispositionValue,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
  });
}

function bytes(buffer: Buffer): Uint8Array<ArrayBuffer> {
  return new Uint8Array(buffer);
}

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    ensureInit();
    const user = requireUser(req);
    const { id } = await context.params;
    const url = new URL(req.url);
    const format = url.searchParams.get("format") || "";

    // Notes can also be exported directly through the file endpoint.
    if (format === "docx" && id.startsWith("note_")) {
      const note = get("SELECT * FROM notes WHERE id=? AND user_id=?", [id, user.id]);
      if (!note) return fail("笔记不存在或无权访问", 404);
      const doc = await makeDocx(note.title, note.content);
      return new Response(bytes(doc), {
        headers: headers(MIME.docx, disposition("attachment", `${note.title}.docx`)),
      });
    }

    const f = fileAccess(user, id);
    const download = url.searchParams.get("download") === "1";

    if (format === "docx") {
      let content: Buffer;
      if (f.ext === "docx" && fs.existsSync(absolutePath(f))) content = fs.readFileSync(absolutePath(f));
      else {
        const units = readUnits(f);
        let markdown = units.map((u) => u.text).join("\n\n");
        if (["md", "markdown", "txt"].includes(f.ext) && fs.existsSync(absolutePath(f)))
          markdown = decodeText(fs.readFileSync(absolutePath(f)));
        else if (units.length > 1) markdown = units.map((u) => `## ${u.loc}\n\n${u.text}`).join("\n\n");
        content = await makeDocx(f.title, markdown);
      }
      return new Response(bytes(content), {
        headers: headers(MIME.docx, disposition("attachment", `${f.title}.docx`)),
      });
    }

    if (format === "pdf") {
      const pdf = await toPdf(f);
      const data = fs.readFileSync(pdf);
      return new Response(bytes(data), {
        headers: headers("application/pdf", disposition(download ? "attachment" : "inline", `${f.title}.pdf`)),
      });
    }

    if (format === "page") {
      const page = Number(url.searchParams.get("page") || 1);
      if (!Number.isInteger(page) || page < 1) return fail("页码不正确");
      const data = await renderPdfPage(f, page);
      return new Response(bytes(data), { headers: headers("image/jpeg", disposition("inline", `page-${page}.jpg`)) });
    }

    if (format === "html") {
      const html = await htmlPreview(f, readUnits(f));
      const h = headers("text/html; charset=utf-8", disposition("inline", `${f.title}.html`));
      h.set("Content-Security-Policy", "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
      return new Response(html, { headers: h });
    }

    if (format) return fail("不支持的预览格式");

    const abs = absolutePath(f);
    if (!fs.existsSync(abs)) return fail("原文件不存在", 404);
    const stat = fs.statSync(abs);
    const mime = MIME[f.ext];
    const inline = Boolean(mime) && !["docx", "pptx", "xlsx"].includes(f.ext);
    const h = headers(mime || "application/octet-stream", disposition(download || !inline ? "attachment" : "inline", f.file_name));
    if (f.ext !== "pdf") h.set("Content-Security-Policy", "sandbox; default-src 'none'");
    h.set("Accept-Ranges", "bytes");

    const range = req.headers.get("range");
    if (range && !download) {
      const m = range.match(/^bytes=(\d*)-(\d*)$/);
      if (!m || (!m[1] && !m[2])) {
        h.set("Content-Range", `bytes */${stat.size}`);
        return new Response(null, { status: 416, headers: h });
      }
      let start: number, end: number;
      if (!m[1]) {
        const suffix = Number(m[2]);
        start = Math.max(0, stat.size - suffix);
        end = stat.size - 1;
      } else {
        start = Number(m[1]);
        end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
      }
      if (start > end || start >= stat.size) {
        h.set("Content-Range", `bytes */${stat.size}`);
        return new Response(null, { status: 416, headers: h });
      }
      const fd = fs.openSync(abs, "r");
      try {
        const buffer = Buffer.alloc(end - start + 1);
        fs.readSync(fd, buffer, 0, buffer.length, start);
        h.set("Content-Range", `bytes ${start}-${end}/${stat.size}`);
        h.set("Content-Length", String(buffer.length));
        return new Response(bytes(buffer), { status: 206, headers: h });
      } finally {
        fs.closeSync(fd);
      }
    }
    h.set("Content-Length", String(stat.size));
    return new Response(bytes(fs.readFileSync(abs)), { headers: h });
  } catch (e) {
    return errorResponse(e);
  }
}
