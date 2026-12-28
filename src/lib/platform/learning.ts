import { all, fail, get, insert, now, parse, run, tx, uid, update, type Row } from "../core/db";
import { courseAccess, logActivity, type User } from "../core/access";
import { fileAccess, saveFile } from "./files";
import { makeDocx } from "./convert";
import {
  bool, canReadCourse, courseIds, courseName, date, J, must, ok, text, type Handlers,
} from "./util";
import { isLocked, lockedQuestions, type Question } from "./questions";

function owned(table: string, u: User, id: unknown, label: string): Row {
  const r = must(table, id, label);
  if (r.user_id !== u.id) return fail(`无权访问该${label}`, 403);
  return r;
}
function optionalCourse(u: User, value: unknown): string | null {
  if (value == null || value === "") return null;
  return courseAccess(u, String(value)).id;
}
function noteView(n: Row): Row {
  return {
    ...n,
    course_name: courseName(n.course_id),
    file_title: n.file_id ? get("SELECT title FROM files WHERE id=?", [n.file_id])?.title || "" : "",
  };
}

export const learningHandlers: Handlers = {
  "notes.list": (u, p) => {
    if (p.course_id) courseAccess(u, String(p.course_id));
    const query = String(p.query || "").trim().toLowerCase();
    return all(
      `SELECT * FROM notes WHERE user_id=? ${p.course_id ? "AND course_id=?" : ""} ORDER BY updated_at DESC`,
      p.course_id ? [u.id, String(p.course_id)] : [u.id],
    )
      .filter((n) => !query || `${n.title}\n${n.content}`.toLowerCase().includes(query))
      .map(noteView);
  },
  "notes.save": (u, p) => {
    const existing = p.id ? owned("notes", u, p.id, "笔记") : null;
    const title = text(p.title ?? existing?.title, "笔记标题", 300);
    const content = text(p.content ?? existing?.content ?? "", "笔记内容", 200000, true);
    let courseId = p.course_id !== undefined ? optionalCourse(u, p.course_id) : existing?.course_id || null;
    const fileId = p.file_id !== undefined ? (p.file_id ? String(p.file_id) : null) : existing?.file_id || null;
    if (fileId) {
      const f = fileAccess(u, fileId);
      if (!courseId && f.course_id) courseId = f.course_id;
      if (courseId && f.course_id && courseId !== f.course_id) fail("关联资料不属于所选课程");
    }
    const at = now();
    if (existing) {
      update("notes", existing.id, { title, content, course_id: courseId, file_id: fileId, updated_at: at });
      return noteView(must("notes", existing.id));
    }
    const id = uid("note");
    insert("notes", { id, user_id: u.id, course_id: courseId, file_id: fileId, title, content, created_at: at, updated_at: at });
    logActivity(u, "note", `创建了笔记《${title}》`, courseId);
    return noteView(must("notes", id));
  },
  "notes.delete": (u, p) => {
    const n = owned("notes", u, p.id, "笔记");
    run("DELETE FROM notes WHERE id=?", [n.id]);
    return ok();
  },
  "notes.export": async (u, p) => {
    const n = owned("notes", u, p.id, "笔记");
    const buffer = await makeDocx(n.title, n.content);
    const courseId = n.course_id && canReadCourse(u, n.course_id) ? n.course_id : null;
    const f = await saveFile(u, {
      buffer, fileName: `${n.title}.docx`, title: n.title, courseId,
      kind: "artifact", folder: "学习笔记",
      units: [{ loc: "第1页", text: n.content }],
    });
    run("UPDATE files SET ref_id=? WHERE id=?", [n.id, f.id]);
    return { ...f, ref_id: n.id };
  },

  "cards.list": (u, p) => {
    if (p.course_id) courseAccess(u, String(p.course_id));
    return all(
      `SELECT f.*,c.name AS course_name FROM flashcards f LEFT JOIN courses c ON c.id=f.course_id
       WHERE f.user_id=? ${p.course_id ? "AND f.course_id=?" : ""} ORDER BY f.due_at,f.created_at`,
      p.course_id ? [u.id, String(p.course_id)] : [u.id],
    );
  },
  "cards.save": (u, p) =>
    tx(() => {
      const courseId = optionalCourse(u, p.course_id);
      const cards = Array.isArray(p.cards) ? p.cards : p.front !== undefined ? [p] : null;
      if (!cards || !cards.length) return fail("请填写卡片内容");
      if (cards.length > 300) return fail("单次最多保存 300 张卡片");
      const out: Row[] = [];
      for (const c of cards) {
        if (!c || typeof c !== "object") return fail("卡片格式不正确");
        const front = text(c.front, "卡片正面", 10000);
        const back = text(c.back, "卡片背面", 20000);
        if (c.id) {
          const old = owned("flashcards", u, c.id, "卡片");
          update("flashcards", old.id, {
            front, back,
            course_id: p.course_id !== undefined ? courseId : old.course_id,
            deck: text(c.deck ?? p.deck ?? old.deck, "卡片组", 120),
          });
          out.push(must("flashcards", old.id));
        } else {
          out.push(insert("flashcards", {
            id: uid("card"), user_id: u.id, course_id: courseId,
            deck: text(c.deck || p.deck || "默认卡片", "卡片组", 120),
            front, back, level: 0, due_at: now(), created_at: now(),
          }));
        }
      }
      return { ok: true, items: out, cards: out, count: out.length };
    }),
  "cards.review": (u, p) => {
    const c = owned("flashcards", u, p.id, "卡片");
    if (p.remembered === undefined) return fail("请选择是否记住");
    const remembered = bool(p.remembered);
    const level = remembered ? Math.min(6, Number(c.level || 0) + 1) : 0;
    const intervals = [0, 1, 2, 4, 7, 15, 30];
    const delay = remembered ? intervals[level] * 86400000 : 10 * 60000;
    update("flashcards", c.id, { level, due_at: new Date(Date.now() + delay).toISOString() });
    logActivity(u, "flashcard", "复习了记忆卡片", c.course_id || null);
    return must("flashcards", c.id);
  },
  "cards.delete": (u, p) => {
    const c = owned("flashcards", u, p.id, "卡片");
    run("DELETE FROM flashcards WHERE id=?", [c.id]);
    return ok();
  },

  "events.list": (u, p) => {
    if (p.course_id) courseAccess(u, String(p.course_id));
    return all(
      `SELECT e.*,c.name AS course_name FROM events e LEFT JOIN courses c ON c.id=e.course_id
       WHERE e.user_id=? ${p.course_id ? "AND e.course_id=?" : ""} ORDER BY e.start_at`,
      p.course_id ? [u.id, String(p.course_id)] : [u.id],
    ).map((e) => ({ ...e, done: Boolean(e.done) }));
  },
  "events.save": (u, p) => {
    const existing = p.id ? owned("events", u, p.id, "日程") : null;
    const courseId = p.course_id !== undefined ? optionalCourse(u, p.course_id) : existing?.course_id || null;
    const start = date(p.start_at ?? existing?.start_at, "开始时间");
    if (!start) return fail("请填写开始时间");
    const values = {
      course_id: courseId,
      title: text(p.title ?? existing?.title, "日程标题", 300),
      description: text(p.description ?? existing?.description ?? "", "日程说明", 10000, true),
      start_at: start,
      done: p.done !== undefined ? bool(p.done) : Boolean(existing?.done),
    };
    if (existing) {
      update("events", existing.id, values);
      return { ...must("events", existing.id), course_name: courseName(courseId) };
    }
    const id = uid("ev");
    insert("events", { id, user_id: u.id, ...values, created_at: now() });
    return { ...must("events", id), course_name: courseName(courseId) };
  },
  "events.delete": (u, p) => {
    const e = owned("events", u, p.id, "日程");
    run("DELETE FROM events WHERE id=?", [e.id]);
    return ok();
  },

  "wrong.list": (u, p) => {
    const cs = courseIds(u, p.course_id);
    const set = new Set(cs);
    const locked = lockedQuestions(u, p.course_id ? String(p.course_id) : undefined);
    return all("SELECT * FROM wrong_questions WHERE user_id=? ORDER BY updated_at DESC", [u.id])
      .filter((w) => set.has(w.course_id))
      .filter((w) => p.mastered === undefined || p.mastered === null || p.mastered === "" || Boolean(w.mastered) === bool(p.mastered))
      .map((w) => {
        const q = parse<Question>(w.question_json, null as any);
        let question: any = q;
        if (q && isLocked(locked, q)) {
          const { answer: _a, explanation: _e, ...rest } = q;
          question = rest;
        }
        return {
          id: w.id, course_id: w.course_id, course_name: courseName(w.course_id),
          question, user_answer: w.user_answer, wrong_count: w.wrong_count,
          mastered: Boolean(w.mastered), updated_at: w.updated_at,
        };
      });
  },
  "wrong.update": (u, p) => {
    const w = owned("wrong_questions", u, p.id, "错题");
    if (p.mastered === undefined) return fail("请选择掌握状态");
    update("wrong_questions", w.id, { mastered: bool(p.mastered), updated_at: now() });
    return ok();
  },
  "wrong.delete": (u, p) => {
    const w = owned("wrong_questions", u, p.id, "错题");
    run("DELETE FROM wrong_questions WHERE id=?", [w.id]);
    return ok();
  },
};

export { J };
