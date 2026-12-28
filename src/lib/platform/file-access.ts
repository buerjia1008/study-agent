import { all, fail, get, parse, type Row } from "../core/db";
import type { User } from "../core/access";
import { canManageCourse, canReadCourse, canSeeTask } from "./util";

export const FILE_COLUMNS =
  "f.id,f.owner_id,f.course_id,f.title,f.file_name,f.ext,f.size,f.path,f.folder,f.chapter,f.kind,f.visibility,f.ref_id,f.created_at";

function containsId(json: unknown, id: string): boolean {
  const list = parse<any[]>(json, []);
  return Array.isArray(list) && list.some((x) => (typeof x === "string" ? x : x?.id) === id);
}

export function canAccessFile(u: User, f: Row): boolean {
  if (!f) return false;
  if (f.kind === "personal" || f.kind === "artifact") return f.owner_id === u.id;
  if (f.kind === "course") {
    if (f.visibility === "private") return f.owner_id === u.id;
    if (f.visibility === "teacher") return canManageCourse(u, f.course_id);
    return canReadCourse(u, f.course_id);
  }
  if (f.kind === "attachment") {
    if (f.owner_id === u.id) return true;
    const like = `%${f.id}%`;
    const homeworks = all("SELECT * FROM homework WHERE attachments_json LIKE ?", [like]);
    for (const h of homeworks) {
      if (containsId(h.attachments_json, f.id) && canSeeTask(u, "homework", h)) {
        if (u.role !== "student" || h.status !== "draft") return true;
      }
    }
    const subs = all("SELECT * FROM submissions WHERE attachments_json LIKE ?", [like]);
    for (const s of subs) {
      if (!containsId(s.attachments_json, f.id)) continue;
      const h = get("SELECT * FROM homework WHERE id=?", [s.homework_id]);
      if (!h || !canSeeTask(u, "homework", h)) continue;
      if (u.role === "student") {
        if (s.user_id === u.id) return true;
        continue;
      }
      if (s.status === "draft") continue;
      if (u.role === "admin") return true;
      const member = get(
        `SELECT m.user_id FROM class_members m
         JOIN homework_classes hc ON hc.class_id=m.class_id
         JOIN class_courses cc ON cc.class_id=m.class_id AND cc.course_id=?
         JOIN classes c ON c.id=m.class_id
         WHERE hc.homework_id=? AND m.user_id=? AND m.status='active'
         AND (cc.teacher_id=? OR (c.owner_id=? AND EXISTS(SELECT 1 FROM courses WHERE id=? AND owner_id=?)))`,
        [h.course_id, h.id, s.user_id, u.id, u.id, h.course_id, u.id],
      );
      if (member) return true;
    }
    return false;
  }
  return false;
}

export function fileAccess(u: User, id: string): Row {
  if (!id) return fail("缺少文件标识");
  const f = get("SELECT * FROM files WHERE id=?", [String(id)]);
  if (!f) return fail("文件不存在", 404);
  if (!canAccessFile(u, f)) return fail("无权访问该文件", 403);
  return f;
}

export function canEditFile(u: User, f: Row): boolean {
  if (f.kind === "course") return canManageCourse(u, f.course_id);
  return f.owner_id === u.id;
}

export function searchableFiles(u: User, courseId?: string | null): Row[] {
  let rows: Row[];
  if (u.role === "admin") {
    rows = all(
      `SELECT ${FILE_COLUMNS} FROM files f
       WHERE (f.kind='course' AND (f.visibility<>'private' OR f.owner_id=?) AND EXISTS(SELECT 1 FROM courses c WHERE c.id=f.course_id AND c.archived=0))
       OR (f.kind IN ('personal','artifact') AND f.owner_id=?)`,
      [u.id, u.id],
    );
  } else if (u.role === "teacher") {
    rows = all(
      `SELECT ${FILE_COLUMNS} FROM files f
       WHERE (f.kind='course' AND (f.visibility<>'private' OR f.owner_id=?) AND EXISTS(
          SELECT 1 FROM courses c WHERE c.id=f.course_id AND c.archived=0 AND
          (c.owner_id=? OR EXISTS(SELECT 1 FROM class_courses cc WHERE cc.course_id=c.id AND cc.teacher_id=?))))
       OR (f.kind IN ('personal','artifact') AND f.owner_id=?)`,
      [u.id, u.id, u.id, u.id],
    );
  } else {
    rows = all(
      `SELECT ${FILE_COLUMNS} FROM files f
       WHERE (f.kind='course' AND f.visibility='course' AND EXISTS(
          SELECT 1 FROM courses c JOIN class_courses cc ON cc.course_id=c.id
          JOIN class_members m ON m.class_id=cc.class_id
          WHERE c.id=f.course_id AND c.archived=0 AND m.user_id=? AND m.status='active'))
       OR (f.kind IN ('personal','artifact') AND f.owner_id=?)`,
      [u.id, u.id],
    );
  }
  if (courseId) rows = rows.filter((f) => f.course_id === courseId);
  return rows;
}
