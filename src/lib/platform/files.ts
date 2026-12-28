import fs from "node:fs";
import path from "node:path";
import { all, AppError, fail, get, insert, now, parse, run, storageDir, tx, uid, type Row } from "../core/db";
import { courseAccess, courseManage, isStaff, logActivity, type User } from "../core/access";
import { canAccessFile, canEditFile, FILE_COLUMNS, fileAccess } from "./file-access";
import {
  AUDIO, IMAGES, OFFICE, TEXT, VIDEO, cachedPdf, extractUnits, pdfPageCount, renderPdfPage, textUnits,
} from "./convert";
import { indexFile, scheduleEmbedding } from "./rag";
import {
  bool, cleanLabel, courseIds, int, isRestrictedMaterial, marks, ok, relativeData, resolveChapter,
  safeDataPath, text, type Handlers,
} from "./util";

export { fileAccess } from "./file-access";
export type Unit = { loc: string; text: string };

export const MAX_FILE_SIZE = 100 * 1024 * 1024;
const BLOCKED = new Set(["exe", "dll", "bat", "cmd", "com", "msi", "scr", "ps1", "vbs", "vbe", "jscript", "wsf", "sh", "jar", "lnk", "reg", "hta", "docm", "xlsm", "pptm"]);

export function absolutePath(row: Row): string {
  return safeDataPath(String(row.path || ""));
}

export function readUnits(row: Row): Unit[] {
  let raw = row.units_json;
  if (raw === undefined && row.id) raw = get("SELECT units_json FROM files WHERE id=?", [row.id])?.units_json;
  const units = parse<Unit[]>(raw, []);
  return Array.isArray(units) ? units : [];
}

export function fileMeta(user: User, row: Row): Row {
  const { path: _path, units_json: _units, ...rest } = row;
  const reading = get("SELECT page,favorite,completed FROM reading WHERE user_id=? AND file_id=?", [user.id, row.id]);
  return {
    ...rest,
    course_name: row.course_id ? get("SELECT name FROM courses WHERE id=?", [row.course_id])?.name || "" : "",
    favorite: Boolean(reading?.favorite),
    completed: Boolean(reading?.completed),
    last_page: Number(reading?.page || 1),
  };
}

export function attachmentMetas(user: User, json: unknown): Row[] {
  const list = parse<any[]>(json, []);
  if (!Array.isArray(list)) return [];
  const out: Row[] = [];
  for (const item of list) {
    const id = typeof item === "string" ? item : item?.id;
    if (!id) continue;
    const f = get(`SELECT ${FILE_COLUMNS} FROM files f WHERE f.id=?`, [id]);
    if (f && canAccessFile(user, f)) out.push(fileMeta(user, f));
  }
  return out;
}

/** Validate files that a user wants to attach to homework or a submission. */
export function validateAttachments(
  user: User,
  courseId: string,
  value: unknown,
  existing: string[] = [],
): string[] {
  if (value == null) return [];
  if (!Array.isArray(value)) return fail("附件列表格式不正确");
  if (value.length > 30) return fail("附件数量不能超过 30 个");
  const out: string[] = [];
  for (const item of value) {
    const id = String(typeof item === "object" && item ? item.id : item);
    if (out.includes(id)) continue;
    if (existing.includes(id)) {
      out.push(id);
      continue;
    }
    const f = fileAccess(user, id);
    if (f.kind === "attachment") {
      if (f.owner_id !== user.id) fail("只能添加自己上传的附件", 403);
      if (f.course_id && f.course_id !== courseId) fail("附件不属于当前课程", 403);
    } else if (f.kind === "course") {
      if (f.course_id !== courseId) fail("附件不属于当前课程", 403);
    } else {
      fail("请将文件作为附件上传", 400);
    }
    out.push(id);
  }
  return out;
}

export function safeFileName(name: string): string {
  const base = String(name || "file").split(/[\\/]/).pop() || "file";
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, "_").replace(/^\.+/, "").trim();
  return (cleaned || "file").slice(0, 180);
}

export async function saveFile(
  user: User,
  input: {
    buffer: Buffer;
    fileName: string;
    title?: string;
    courseId?: string | null;
    kind?: "course" | "personal" | "attachment" | "artifact";
    folder?: string;
    chapter?: string;
    units?: Unit[];
  },
): Promise<Row> {
  const kind = input.kind || (input.courseId && isStaff(user) ? "course" : "personal");
  if (!["course", "personal", "attachment", "artifact"].includes(kind)) return fail("文件类别不正确");
  const courseId = input.courseId ? String(input.courseId) : null;
  if (kind === "course") {
    if (!courseId) return fail("请选择课程");
    courseManage(user, courseId);
  } else if (courseId) courseAccess(user, courseId);
  if (!Buffer.isBuffer(input.buffer)) return fail("文件内容无效");
  if (input.buffer.length > MAX_FILE_SIZE) return fail("单个文件不能超过 100 MB", 413);
  const fileName = safeFileName(input.fileName);
  const ext = path.extname(fileName).slice(1).toLowerCase();
  if (BLOCKED.has(ext)) return fail("不支持上传可执行文件或含宏的文件", 415);
  if (ext === "pdf" && !input.buffer.subarray(0, 1024).includes(Buffer.from("%PDF-")))
    return fail("文件内容与 PDF 格式不符");

  const id = uid("file");
  const abs = path.join(storageDir("uploads"), `${id}${ext ? "." + ext.replace(/[^a-z0-9]/g, "") : ""}`);
  fs.writeFileSync(abs, input.buffer, { flag: "wx" });
  try {
    let units: Unit[];
    if (input.units) {
      units = input.units.map((u, i) => ({ loc: String(u.loc || `第${i + 1}页`), text: String(u.text || "") }));
    } else {
      try {
        units = await extractUnits(input.buffer, ext, abs);
      } catch (e) {
        if (e instanceof AppError) throw e;
        return fail("无法读取文件内容，请检查文件是否损坏或加密", 422);
      }
    }
    const title = cleanLabel(input.title || path.basename(fileName, path.extname(fileName))) || fileName;
    const restricted = kind === "course" && isRestrictedMaterial(`${title} ${fileName}`, input.folder || "");
    const folder =
      cleanLabel(input.folder) ||
      (kind === "course" ? "课程资料" : kind === "attachment" ? "附件" : kind === "artifact" ? "学习成果" : "个人资料");
    const row = {
      id,
      owner_id: user.id,
      course_id: courseId,
      title,
      file_name: fileName,
      ext,
      size: input.buffer.length,
      path: relativeData(abs),
      folder,
      chapter: resolveChapter(courseId, input.chapter),
      kind,
      visibility: kind === "course" ? (restricted ? "teacher" : "course") : "private",
      ref_id: null,
      units_json: JSON.stringify(units),
      created_at: now(),
    };
    tx(() => {
      insert("files", row);
      if (kind !== "attachment") indexFile(id, units);
      logActivity(user, "upload", `上传了《${title}》`, courseId);
    });
    scheduleEmbedding();
    return fileMeta(user, row);
  } catch (e) {
    try {
      fs.unlinkSync(abs);
    } catch {}
    throw e;
  }
}

export async function renderPage(user: User, id: string, page: number): Promise<Buffer> {
  const f = fileAccess(user, id);
  return renderPdfPage(f, Number(page));
}

export function listFiles(user: User, p: Row = {}): Row[] {
  const cs = courseIds(user, p.course_id);
  const conditions: string[] = [];
  const args: unknown[] = [];
  if (cs.length) {
    if (user.role === "student") {
      conditions.push(`(f.kind='course' AND f.visibility='course' AND f.course_id IN (${marks(cs)}))`);
    } else {
      conditions.push(`(f.kind='course' AND (f.visibility IN ('course','teacher') OR f.owner_id=?) AND f.course_id IN (${marks(cs)}))`);
      args.push(user.id);
    }
    args.push(...cs);
  }
  conditions.push("(f.kind IN ('personal','artifact') AND f.owner_id=?" + (p.course_id ? " AND f.course_id=?)" : ")"));
  args.push(user.id);
  if (p.course_id) args.push(String(p.course_id));

  let sql = `SELECT ${FILE_COLUMNS}, c.name AS course_name,
      COALESCE(r.favorite,0) AS favorite, COALESCE(r.completed,0) AS completed,
      COALESCE(r.page,1) AS last_page, r.updated_at AS read_at
    FROM files f LEFT JOIN courses c ON c.id=f.course_id
    LEFT JOIN reading r ON r.file_id=f.id AND r.user_id=?
    WHERE (${conditions.join(" OR ")})`;
  const params: unknown[] = [user.id, ...args];
  if (p.kind) {
    sql += " AND f.kind=?";
    params.push(String(p.kind));
  }
  if (p.folder) {
    sql += " AND f.folder=?";
    params.push(String(p.folder));
  }
  if (p.chapter) {
    sql += " AND f.chapter=?";
    params.push(resolveChapter(p.course_id ? String(p.course_id) : null, p.chapter));
  }
  if (p.favorite !== undefined && p.favorite !== null && p.favorite !== "" && bool(p.favorite))
    sql += " AND r.favorite=1";
  if (p.query) {
    sql += ` AND (f.title LIKE ? OR f.file_name LIKE ? OR f.chapter LIKE ? OR EXISTS(
      SELECT 1 FROM chunks ch WHERE ch.file_id=f.id AND ch.text LIKE ?))`;
    const q = `%${String(p.query).trim()}%`;
    params.push(q, q, q, q);
  }
  sql += " ORDER BY f.created_at DESC, f.rowid";
  return all(sql, params).map(({ path: _p, ...f }) => ({
    ...f,
    course_name: f.course_name || "",
    favorite: Boolean(f.favorite),
    completed: Boolean(f.completed),
  }));
}

export function removeFile(id: string) {
  const f = get("SELECT * FROM files WHERE id=?", [id]);
  if (!f) return;
  tx(() => {
    run("DELETE FROM chunks WHERE file_id=?", [id]);
    run("DELETE FROM reading WHERE file_id=?", [id]);
    run("UPDATE notes SET file_id=NULL WHERE file_id=?", [id]);
    run("DELETE FROM files WHERE id=?", [id]);
  });
  // Preserve original imported course files; remove only files created by the platform.
  const shared = get("SELECT id FROM files WHERE path=?", [f.path]);
  if (!shared && /^private\/(uploads|exports|generated)\//.test(String(f.path))) {
    try {
      const abs = absolutePath(f);
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
    } catch {}
  }
}

export const fileHandlers: Handlers = {
  "files.list": (u, p) => listFiles(u, p),
  "files.get": async (u, p) => {
    const f = fileAccess(u, text(p.id, "文件标识"));
    const units = readUnits(f);
    let preview: Row;
    const exists = fs.existsSync(absolutePath(f));
    if (p.progressive && OFFICE.has(f.ext) && exists && units.length > 0 && !cachedPdf(f)) {
      void pdfPageCount(f).catch(() => {});
      preview = { type: f.ext === "docx" ? "html" : "text", page_count: units.length, pending: true };
    } else if ((f.ext === "pdf" || OFFICE.has(f.ext)) && exists) {
      try {
        const count = await pdfPageCount(f);
        preview = { type: "pages", page_count: count };
      } catch {
        preview = {
          type: f.ext === "docx" ? "html" : "text",
          page_count: units.length,
          warning: "暂时无法生成页面预览，已显示文档内容。",
        };
      }
    } else if (IMAGES.has(f.ext) && exists) preview = { type: "image", page_count: 1 };
    else if (AUDIO.has(f.ext) && exists) preview = { type: "audio", page_count: 1 };
    else if (VIDEO.has(f.ext) && exists) preview = { type: "video", page_count: 1 };
    else if ((f.ext === "md" || f.ext === "markdown") && exists) preview = { type: "html", page_count: units.length };
    else preview = { type: "text", page_count: units.length || (TEXT.has(f.ext) ? 1 : 0) };
    const notes = all("SELECT * FROM notes WHERE user_id=? AND file_id=? ORDER BY updated_at DESC", [u.id, f.id]);
    return { file: fileMeta(u, f), units, preview, notes };
  },
  "files.update": (u, p) => {
    const f = fileAccess(u, text(p.id, "文件标识"));
    if (!canEditFile(u, f)) return fail("无权修改该文件", 403);
    const changes: Row = {};
    if (p.title !== undefined) changes.title = text(p.title, "文件标题", 300);
    if (p.folder !== undefined) changes.folder = text(p.folder, "文件夹", 100, true) || "课程资料";
    if (p.chapter !== undefined) changes.chapter = resolveChapter(f.course_id, text(p.chapter, "章节", 300, true));
    if (p.visibility !== undefined) {
      if (f.kind !== "course") return fail("只能修改课程资料的可见范围");
      if (!["course", "teacher"].includes(p.visibility)) return fail("可见范围不正确");
      changes.visibility = p.visibility;
    }
    if (f.kind === "course") {
      const title = changes.title ?? f.title;
      const folder = changes.folder ?? f.folder;
      if ((p.title !== undefined || p.folder !== undefined || p.visibility === "course") && isRestrictedMaterial(title, folder)) {
        if (p.visibility === "course") return fail("该资料属于教师专用资料，不能向学生公开");
        changes.visibility = "teacher";
      }
    }
    const keys = Object.keys(changes);
    if (keys.length) run(`UPDATE files SET ${keys.map((k) => `${k}=?`).join(",")} WHERE id=?`, [...keys.map((k) => changes[k]), f.id]);
    return fileMeta(u, get("SELECT * FROM files WHERE id=?", [f.id])!);
  },
  "files.delete": (u, p) => {
    const f = fileAccess(u, text(p.id, "文件标识"));
    if (!canEditFile(u, f)) return fail("无权删除该文件", 403);
    if (f.kind === "attachment") {
      const like = `%${f.id}%`;
      const used =
        get("SELECT id FROM homework WHERE attachments_json LIKE ? LIMIT 1", [like]) ||
        get("SELECT id FROM submissions WHERE attachments_json LIKE ? AND status<>'draft' LIMIT 1", [like]);
      if (used) return fail("该附件已被作业使用，无法删除", 409);
    }
    removeFile(f.id);
    return ok();
  },
  "files.progress": (u, p) => {
    const f = fileAccess(u, text(p.id, "文件标识"));
    const prev = get("SELECT * FROM reading WHERE user_id=? AND file_id=?", [u.id, f.id]);
    const page = p.page !== undefined ? int(p.page, 1, 1, 100000, "页码") : Number(prev?.page || 1);
    const favorite = p.favorite !== undefined ? bool(p.favorite) : Boolean(prev?.favorite);
    const completed = p.completed !== undefined ? bool(p.completed) : Boolean(prev?.completed);
    run(
      `INSERT INTO reading(user_id,file_id,page,favorite,completed,updated_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(user_id,file_id) DO UPDATE SET page=excluded.page,favorite=excluded.favorite,
       completed=excluded.completed,updated_at=excluded.updated_at`,
      [u.id, f.id, page, favorite, completed, now()],
    );
    if (p.page !== undefined || (completed && !prev?.completed)) {
      const recent = get(
        "SELECT id FROM activity WHERE user_id=? AND type='read' AND detail=? AND created_at>?",
        [u.id, `阅读了《${f.title}》`, new Date(Date.now() - 30 * 60000).toISOString()],
      );
      if (!recent) logActivity(u, "read", `阅读了《${f.title}》`, f.course_id || null);
    }
    return fileMeta(u, f);
  },
};

export function unitsToMarkdown(title: string, units: Unit[]): string {
  return `# ${title}\n\n` + units.map((u) => `## ${u.loc}\n\n${u.text}`).join("\n\n");
}

export { textUnits };
