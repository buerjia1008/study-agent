import { all, fail, get, now, parse, run, tx, uid, update, type Row } from "../core/db";
import { courseManage, isStaff, type User } from "../core/access";
import { ensureGradingSchema } from "./grading-schema";
import {
  defaultPoints, hideQuestion, isLocked, lockedQuestions, normalizeQuestion, normalizeTags,
  questionFromRow, storeQuestion, validateKnowledge, validateQuestion, type Question,
} from "./questions";
import {
  bool, chapterNumber, courseIds, courseName, J, marks, num, resolveChapter, text, uniq, type Handlers,
} from "./util";

export function pageParams(p: Row, fallback = 20): { page: number; size: number } {
  const rawPage = Number(p.page ?? 1);
  const rawSize = Number(p.pageSize ?? p.page_size ?? fallback);
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const size = Number.isFinite(rawSize) && rawSize > 0 ? Math.min(200, Math.max(1, Math.floor(rawSize))) : fallback;
  return { page, size };
}

export function paginate<T>(items: T[], p: Row, fallback = 20) {
  const { page: requested, size } = pageParams(p, fallback);
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(requested, totalPages);
  return {
    items: items.slice((page - 1) * size, page * size),
    total, page, pageSize: size, page_size: size, totalPages, total_pages: totalPages,
  };
}

export function csvCell(v: unknown): string {
  let s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[\s]*[=+@\-]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}
export function toCSV(rows: unknown[][]): string {
  return "\uFEFF" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
}

export function parseCSV(input: string): string[][] {
  const s = input.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((x) => x !== "")) rows.push(row);
      row = []; cell = "";
    } else cell += c;
  }
  if (quoted) fail("CSV 文件中的引号未闭合");
  row.push(cell);
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}

function usageMap(courses: string[]): Map<string, Row[]> {
  const map = new Map<string, Row[]>();
  if (!courses.length) return map;
  for (const kind of ["homework", "assessment"] as const) {
    const table = kind === "homework" ? "homework" : "assessments";
    const rows = all(
      `SELECT t.id,t.title,t.status,t.course_id,t.questions_json FROM ${table} t
       LEFT JOIN users creator ON creator.id=t.${kind === "homework" ? "teacher_id" : "created_by"}
       WHERE t.course_id IN (${marks(courses)}) AND COALESCE(creator.role,'teacher')<>'student'`,
      courses,
    );
    for (const t of rows) {
      const seen = new Set<string>();
      for (const q of parse<Question[]>(t.questions_json, [])) {
        if (seen.has(q.id)) continue;
        seen.add(q.id);
        const key = `${t.course_id}:${q.id}`;
        const list = map.get(key) || [];
        list.push({ id: t.id, title: t.title, status: t.status, task_type: kind });
        map.set(key, list);
      }
    }
  }
  return map;
}

const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => "\\" + c)}%`;

function buildQuery(u: User, p: Row) {
  ensureGradingSchema();
  const cs = courseIds(u, p.course_id);
  const usage = usageMap(cs);
  const where = [`questions.course_id IN (${marks(cs)})`];
  const args: unknown[] = [...cs];

  if (u.role === "student") where.push("questions.status='public'");
  else if (p.status && p.status !== "all") {
    where.push("questions.status=?");
    args.push(String(p.status));
  }
  if (p.chapter) {
    if (p.chapter === "__none__") where.push("COALESCE(questions.chapter,'')=''");
    else {
      where.push("questions.chapter=?");
      args.push(p.course_id ? resolveChapter(String(p.course_id), p.chapter) : String(p.chapter));
    }
  }
  const types = Array.isArray(p.types) ? p.types.map(String) : p.type ? [String(p.type)] : [];
  if (types.length) {
    where.push(`questions.type IN (${marks(types)})`);
    args.push(...types);
  }
  if (p.difficulty != null && p.difficulty !== "") {
    where.push("questions.difficulty=?");
    args.push(num(p.difficulty, 2, 1, 5, "难度"));
  }
  if (p.kp) {
    if (p.kp === "__none__") where.push("COALESCE(questions.kp,'')=''");
    else {
      where.push("questions.kp=?");
      args.push(String(p.kp));
    }
  }
  if (p.source) {
    where.push("COALESCE(NULLIF(questions.source,''),'manual')=?");
    args.push(String(p.source));
  }
  if (p.created_by) {
    where.push("questions.created_by=?");
    args.push(String(p.created_by));
  }
  const tags = p.tags !== undefined && p.tags !== "" ? normalizeTags(p.tags) : p.tag ? [String(p.tag)] : [];
  for (const tag of tags) {
    where.push("EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(questions.tags_json) THEN questions.tags_json ELSE '[]' END) WHERE value=?)");
    args.push(tag);
  }

  const locked = lockedQuestions(u, p.course_id ? String(p.course_id) : undefined);
  if (u.role === "student" && (locked.ids.size || locked.stems.size)) {
    // Locked questions remain unavailable in the student bank until results are released.
    where.push("NOT EXISTS(SELECT 1 FROM json_each(?) l WHERE l.value=questions.id)");
    args.push(J([...locked.ids]));
    where.push("NOT EXISTS(SELECT 1 FROM json_each(?) l WHERE l.value=questions.course_id || char(31) || trim(questions.stem))");
    args.push(J(lockedStemKeys(u, cs)));
  }

  const query = String(p.query ?? p.search ?? "").trim();
  if (query) {
    const fields = ["questions.stem", "questions.options_json", "questions.kp", "questions.chapter", "questions.tags_json"];
    if (isStaff(u)) fields.push("questions.explanation");
    where.push(`(${fields.map((f) => `COALESCE(${f},'') LIKE ? ESCAPE '\\'`).join(" OR ")})`);
    for (const _ of fields) args.push(like(query));
  }

  const usedIds: string[] = [];
  if (p.usage && p.usage !== "all") {
    for (const [key, list] of usage) {
      const cid = key.slice(0, key.indexOf(":"));
      const qid = key.slice(key.indexOf(":") + 1);
      const match =
        p.usage === "used" || p.usage === "unused" ? true :
        p.usage === "homework" ? list.some((x) => x.task_type === "homework") :
        p.usage === "assessment" ? list.some((x) => x.task_type === "assessment") :
        p.usage === "active" ? list.some((x) => x.status === "published") : false;
      if (match) usedIds.push(`${cid}:${qid}`);
    }
    const negative = p.usage === "unused";
    where.push(`${negative ? "NOT " : ""}EXISTS(SELECT 1 FROM json_each(?) x WHERE x.value=questions.course_id || ':' || questions.id)`);
    args.push(J(usedIds));
  }
  if (Array.isArray(p.ids)) {
    where.push("EXISTS(SELECT 1 FROM json_each(?) x WHERE x.value=questions.id)");
    args.push(J(p.ids.map(String)));
  }

  const sorts: Record<string, string> = {
    oldest: "questions.created_at ASC,questions.rowid ASC",
    newest: "questions.created_at DESC,questions.rowid DESC",
    updated: "COALESCE(questions.updated_at,questions.created_at) DESC,questions.rowid DESC",
    difficulty_asc: "questions.difficulty ASC,questions.rowid ASC",
    difficulty_desc: "questions.difficulty DESC,questions.rowid DESC",
    points_asc: "COALESCE(questions.points,CASE questions.type WHEN 'essay' THEN 10 WHEN 'multi' THEN 4 ELSE 2 END) ASC,questions.rowid ASC",
    points_desc: "COALESCE(questions.points,CASE questions.type WHEN 'essay' THEN 10 WHEN 'multi' THEN 4 ELSE 2 END) DESC,questions.rowid DESC",
    chapter: `(SELECT c.rowid FROM courses c WHERE c.id=questions.course_id) ASC,
      COALESCE((SELECT ch.sort_order FROM chapters ch WHERE ch.course_id=questions.course_id AND ch.title=questions.chapter LIMIT 1),9999) ASC,
      questions.chapter ASC,questions.kp ASC,questions.rowid ASC`,
    type: "questions.type ASC,questions.rowid ASC",
  };
  const order = sorts[String(p.sort || "oldest")] || sorts.oldest;
  return { cs, usage, sql: where.join(" AND "), args, order, locked };
}

function lockedStemKeys(u: User, cs: string[]): string[] {
  const out: string[] = [];
  for (const c of cs) {
    const l = lockedQuestions(u, c);
    for (const stem of l.stems) out.push(`${c}\u001f${stem}`);
  }
  return out;
}

function bankView(u: User, r: Row, usage: Map<string, Row[]>, names: Map<string, string>, locked: ReturnType<typeof lockedQuestions>): Row {
  const q: Row = { ...questionFromRow(r), course_name: names.get(r.course_id) || "", tags: parse(r.tags_json, []) };
  if (u.role === "student") {
    const hidden = hideQuestion(q);
    return hidden;
  }
  const uses = usage.get(`${r.course_id}:${r.id}`) || [];
  return {
    ...q,
    source: r.source || "manual",
    created_by: r.created_by,
    created_at: r.created_at,
    updated_at: r.updated_at || r.created_at,
    usage_count: uses.length,
    usage: uses,
    locked: isLocked(locked, q as Question),
  };
}

function managedQuestions(u: User, value: unknown): Row[] {
  if (!Array.isArray(value) || !value.length) return fail("请选择题目");
  const list = uniq(value.map(String));
  if (list.length > 1000) return fail("单次最多操作 1000 道题目");
  return list.map((id) => {
    const q = get("SELECT * FROM questions WHERE id=?", [id]);
    if (!q) return fail("部分题目不存在，请刷新后重试", 404);
    courseManage(u, q.course_id);
    return q;
  });
}

function checkPoints(raw: Row) {
  const pts = raw.points ?? raw.score;
  if (pts !== undefined && pts !== null && pts !== "") {
    const n = Number(pts);
    if (!Number.isFinite(n) || n <= 0 || n > 1000) fail("题目分值应大于 0 且不超过 1000");
  }
}

function importItems(p: Row): Row[] {
  if (Array.isArray(p.items)) return p.items;
  if (Array.isArray(p.questions)) return p.questions;
  const content = String(p.content ?? "").replace(/^\uFEFF/, "").trim();
  if (!content) return fail("请提供要导入的题目");
  if (p.format === "json" || (!p.format && /^[\[{]/.test(content))) {
    let data: any;
    try { data = JSON.parse(content); } catch { return fail("JSON 格式不正确"); }
    const list = Array.isArray(data) ? data : data?.items || data?.questions;
    if (!Array.isArray(list)) return fail("JSON 中没有题目列表");
    return list;
  }
  const rows = parseCSV(content);
  if (rows.length < 2) return fail("CSV 文件中没有题目");
  const aliases: Record<string, string> = {
    题型: "type", 题干: "stem", 题目: "stem", 选项: "options", 答案: "answer", 正确答案: "answer",
    解析: "explanation", 答案解析: "explanation", 章节: "chapter", 知识点: "kp", 难度: "difficulty",
    分值: "points", 标签: "tags", 其他可接受答案: "accepted_answers", 状态: "status", 仅人工评分: "manual_only",
  };
  const headers = rows[0].map((h) => aliases[h.trim()] || h.trim());
  if (!headers.includes("stem")) return fail("CSV 缺少题干列（stem 或 题干）");
  return rows.slice(1).map((r) => {
    const out: Row = {};
    headers.forEach((h, i) => {
      let v = r[i] ?? "";
      if (/^'[\s]*[=+@\-]/.test(v)) v = v.slice(1);
      out[h] = v;
    });
    if (typeof out.options === "string" && out.options && !/^\s*[\[{]/.test(out.options)) {
      const opts: Row = {};
      for (const line of out.options.split(/\n|\|/).map((x: string) => x.trim()).filter(Boolean)) {
        const m = line.match(/^([A-H])\s*[.、:：)）]\s*(.*)$/i);
        if (m) opts[m[1].toUpperCase()] = m[2];
      }
      out.options = opts;
    }
    const letterOptions: Row = {};
    for (const k of "ABCDEFGH") if (out[k]) letterOptions[k] = out[k];
    if (Object.keys(letterOptions).length) out.options = letterOptions;
    if (typeof out.accepted_answers === "string") {
      const parsed = parse<any>(out.accepted_answers, null);
      out.accepted_answers = Array.isArray(parsed) ? parsed : out.accepted_answers.split(/\n|\|\|/).map((x: string) => x.trim()).filter(Boolean);
    }
    return out;
  });
}

export const questionBankHandlers: Handlers = {
  "questions.list": (u, p) => {
    const { cs, usage, sql, args, order, locked } = buildQuery(u, p);
    const { page: requested, size } = pageParams(p);
    if (!cs.length) return { items: [], total: 0, page: 1, page_size: size, pageSize: size, totalPages: 1, total_pages: 1 };
    const total = Number(get(`SELECT COUNT(*) AS n FROM questions WHERE ${sql}`, args)!.n);
    const totalPages = Math.max(1, Math.ceil(total / size));
    const page = Math.min(requested, totalPages);
    let rows: Row[];
    if (p.sort === "usage_desc" || p.sort === "usage_asc") {
      if (!isStaff(u)) return fail("需要教师权限", 403);
      const counts = [...usage.entries()].map(([key, list]) => ({ key, n: list.length }));
      const direction = p.sort === "usage_desc" ? "DESC" : "ASC";
      rows = all(
        `WITH usage_counts AS (
           SELECT json_extract(value,'$.key') AS k, json_extract(value,'$.n') AS n FROM json_each(?)
         )
         SELECT questions.* FROM questions LEFT JOIN usage_counts uc ON uc.k=questions.course_id || ':' || questions.id
         WHERE ${sql} ORDER BY COALESCE(uc.n,0) ${direction},questions.rowid ASC LIMIT ? OFFSET ?`,
        [J(counts), ...args, size, (page - 1) * size],
      );
    } else {
      rows = all(`SELECT * FROM questions WHERE ${sql} ORDER BY ${order} LIMIT ? OFFSET ?`, [...args, size, (page - 1) * size]);
    }
    const names = new Map(all("SELECT id,name FROM courses").map((c) => [c.id as string, c.name as string]));
    return {
      items: rows.map((r) => bankView(u, r, usage, names, locked)),
      total, page, page_size: size, pageSize: size, totalPages, total_pages: totalPages,
    };
  },

  "questions.facets": (u, p) => {
    ensureGradingSchema();
    const cs = courseIds(u, p.course_id);
    if (!cs.length) return { chapters: [], knowledge: [], tags: [], sources: [], total: 0, locked_count: 0 };
    const rows = all(
      `SELECT * FROM questions WHERE course_id IN (${marks(cs)}) ${u.role === "student" ? "AND status='public'" : ""}`,
      cs,
    );
    const locked = lockedQuestions(u, p.course_id ? String(p.course_id) : undefined);
    const visible = rows.filter((r) => !isLocked(locked, questionFromRow(r)));
    const sort = (a: string[]) => uniq(a.filter(Boolean)).sort((x, y) => x.localeCompare(y, "zh-CN"));
    return {
      chapters: uniq(visible.map((r) => String(r.chapter || "")).filter(Boolean)).sort((x, y) => {
        const rank = (s: string) => /^(绪论|导论|前言)/.test(s) ? 0 : chapterNumber(s) ?? 1000;
        return rank(x) - rank(y) || x.localeCompare(y, "zh-CN");
      }),
      knowledge: sort(visible.map((r) => r.kp || "")),
      tags: sort(visible.flatMap((r) => parse<string[]>(r.tags_json, []))),
      sources: isStaff(u) ? sort(visible.map((r) => r.source || "manual")) : [],
      total: visible.length,
      locked_count: rows.length - visible.length,
    };
  },

  "questions.get": (u, p) => {
    ensureGradingSchema();
    const r = get("SELECT * FROM questions WHERE id=?", [text(p.id, "题目标识")]);
    if (!r) return fail("题目不存在", 404);
    courseIds(u, r.course_id);
    const locked = lockedQuestions(u, r.course_id);
    if (u.role === "student" && (r.status !== "public" || isLocked(locked, questionFromRow(r))))
      return fail("题目不可用或正在用于尚未公布成绩的任务", 403);
    return bankView(u, r, usageMap([r.course_id]), new Map([[r.course_id, courseName(r.course_id)]]), locked);
  },

  "questions.save": (u, p) => tx(() => {
    ensureGradingSchema();
    const raw = p.question && typeof p.question === "object" ? { ...p.question, ...p } : p;
    const existing = raw.id ? get("SELECT * FROM questions WHERE id=?", [String(raw.id)]) : undefined;
    const courseId = text(raw.course_id || existing?.course_id, "课程");
    courseManage(u, courseId);
    if (existing && existing.course_id !== courseId) fail("不能将题目移动到其他课程", 403);
    checkPoints(raw);
    const merged: Row = existing ? { ...questionFromRow(existing), ...raw } : { ...raw };
    if (existing && raw.answer !== undefined && raw.accepted_answers === undefined && raw.answer !== existing.answer) {
      // Preserve alternatives unless explicitly changed.
      merged.accepted_answers = questionFromRow(existing).accepted_answers || [];
    }
    const q = normalizeQuestion({ ...merged, id: existing?.id }, courseId, { keepId: Boolean(existing) });
    validateQuestion(q);
    if (!existing || q.kp !== (existing.kp || "")) q.kp = validateKnowledge(q.kp);
    const status = raw.status === undefined ? existing?.status || "public" : String(raw.status);
    if (!["public", "private", "draft"].includes(status)) fail("题目状态不正确");
    if (existing) {
      update("questions", existing.id, {
        chapter: q.chapter, kp: q.kp, type: q.type, difficulty: q.difficulty,
        stem: q.stem, options_json: J(q.options), answer: q.answer, explanation: q.explanation,
        status, points: q.points ?? defaultPoints(q.type), tags_json: J(q.tags || []),
        accepted_answers_json: J(q.accepted_answers || []), manual_only: q.manual_only ? 1 : 0,
        updated_at: now(),
      });
    } else {
      const source = ["ai", "import", "manual"].includes(String(raw.source)) ? String(raw.source) : "manual";
      storeQuestion(courseId, q, u.id, status, source);
    }
    return { ...q, tags: q.tags || [], course_id: courseId, status, course_name: courseName(courseId) };
  }),

  "questions.batch": (u, p) => tx(() => {
    ensureGradingSchema();
    const rows = managedQuestions(u, p.ids);
    const op = String(p.operation || "");
    const at = now();
    for (const r of rows) {
      const q = questionFromRow(r);
      switch (op) {
        case "publish":
          validateQuestion(q);
          update("questions", r.id, { status: "public", updated_at: at });
          break;
        case "unpublish":
          update("questions", r.id, { status: p.status === "draft" ? "draft" : "private", updated_at: at });
          break;
        case "delete":
          run("DELETE FROM questions WHERE id=?", [r.id]);
          break;
        case "difficulty": {
          if (p.difficulty === undefined || p.difficulty === null || p.difficulty === "") fail("请选择难度");
          const d = num(p.difficulty, 2, 1, 5, "难度");
          update("questions", r.id, { difficulty: Math.round(d), updated_at: at });
          break;
        }
        case "points": {
          checkPoints({ points: p.points });
          if (p.points === undefined || p.points === null || p.points === "") fail("请填写分值");
          update("questions", r.id, { points: Number(p.points), updated_at: at });
          break;
        }
        case "classify": {
          const changes: Row = { updated_at: at };
          if (p.chapter !== undefined) changes.chapter = resolveChapter(r.course_id, text(p.chapter, "章节", 300, true));
          if (p.kp !== undefined) changes.kp = validateKnowledge(text(p.kp, "知识点", 300, true));
          if (p.tags !== undefined) {
            const tags = normalizeTags(p.tags);
            const current = q.tags || [];
            const next = p.tag_mode === "add" ? uniq([...current, ...tags]) :
              p.tag_mode === "remove" ? current.filter((t) => !tags.includes(t)) : tags;
            changes.tags_json = J(normalizeTags(next));
          }
          if (Object.keys(changes).length === 1) fail("请选择要修改的分类信息");
          update("questions", r.id, changes);
          break;
        }
        default:
          return fail("不支持的批量操作");
      }
    }
    return { ok: true, count: rows.length };
  }),

  "questions.duplicate": (u, p) => tx(() => {
    ensureGradingSchema();
    const rows = managedQuestions(u, p.ids ?? (p.id ? [p.id] : []));
    const items = rows.map((r) => {
      const q = questionFromRow(r);
      const copy: Question = { ...q, id: uid("q") };
      const status = p.status && ["public", "private", "draft"].includes(String(p.status)) ? String(p.status) : "draft";
      storeQuestion(r.course_id, copy, u.id, status, "manual");
      return { ...copy, course_id: r.course_id, status };
    });
    return { ok: true, count: items.length, items, item: items[0] };
  }),

  "questions.import": (u, p) => tx(() => {
    ensureGradingSchema();
    const courseId = text(p.course_id, "课程");
    courseManage(u, courseId);
    const input = importItems(p);
    if (!input.length) return fail("没有可导入的题目");
    if (input.length > 1000) return fail("单次最多导入 1000 道题目");
    const status = p.status === undefined ? "draft" : String(p.status);
    if (!["public", "private", "draft"].includes(status)) fail("题目状态不正确");
    const existing = new Set(all("SELECT stem,type FROM questions WHERE course_id=?", [courseId]).map((r) => `${r.type}\0${String(r.stem).trim()}`));
    const valid: Question[] = [];
    const errors: Row[] = [];
    let duplicates = 0;
    input.forEach((raw, i) => {
      try {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("题目格式不正确");
        checkPoints(raw);
        const q = normalizeQuestion({ ...raw, id: undefined }, courseId, { keepId: false });
        validateQuestion(q);
        q.kp = validateKnowledge(q.kp);
        const key = `${q.type}\0${q.stem.trim()}`;
        if (p.skip_duplicates !== false && existing.has(key)) {
          duplicates++;
          return;
        }
        existing.add(key);
        valid.push(q);
      } catch (e: any) {
        errors.push({ row: i + 1, message: e?.message || "题目格式不正确" });
      }
    });
    if (bool(p.preview)) return { ok: true, preview: true, count: valid.length, items: valid.slice(0, 100), duplicates, errors };
    if (errors.length && !bool(p.skip_invalid)) {
      return fail(`第 ${errors[0].row} 道题：${errors[0].message}${errors.length > 1 ? `（共 ${errors.length} 道题有误）` : ""}`);
    }
    for (const q of valid) storeQuestion(courseId, q, u.id, status, "import");
    return { ok: true, count: valid.length, imported: valid.length, duplicates, errors, ids: valid.map((q) => q.id) };
  }),

  "questions.export": (u, p) => {
    if (!isStaff(u)) return fail("需要教师权限", 403);
    const { cs, usage, sql, args, order, locked } = buildQuery(u, p);
    const rows = cs.length ? all(`SELECT * FROM questions WHERE ${sql} ORDER BY ${order}`, args) : [];
    const names = new Map(all("SELECT id,name FROM courses").map((c) => [c.id as string, c.name as string]));
    const items = rows.map((r) => {
      const { usage: _usage, usage_count: _count, locked: _locked, ...q } = bankView(u, r, usage, names, locked);
      return q;
    });
    const format = p.format === "csv" ? "csv" : "json";
    const content = format === "csv"
      ? toCSV([
          ["题型", "题干", "选项", "答案", "其他可接受答案", "解析", "章节", "知识点", "难度", "分值", "标签", "仅人工评分"],
          ...items.map((q) => [
            q.type, q.stem, q.options, q.answer, J(q.accepted_answers || []), q.explanation,
            q.chapter, q.kp, q.difficulty, q.points, (q.tags || []).join("、"), q.manual_only ? "true" : "false",
          ]),
        ])
      : JSON.stringify({ format: "study-agent-questions", version: 1, items }, null, 2);
    return {
      format, count: items.length, content,
      filename: `题库-${new Date().toISOString().slice(0, 10)}.${format}`,
      mime: format === "csv" ? "text/csv;charset=utf-8" : "application/json;charset=utf-8",
    };
  },
};
