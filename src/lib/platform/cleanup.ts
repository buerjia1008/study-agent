import fs from "node:fs";
import path from "node:path";
import { all, dataDir, get, insert, now, parse, run, tx, uid, type Row } from "../core/db";
import { isValidKnowledge, matchKnowledge, normalizeKnowledge, standardChapter } from "./knowledge";

type CleanupData = {
  taxonomy: Record<string, Record<string, [string, string][]>>;
  classification: Record<string, string>;
  question_repairs?: {
    stem: string;
    before: { options?: Record<string, string>; explanation?: string };
    after: { stem?: string; options?: Record<string, string>; explanation?: string };
  }[];
};

let cached: { key: string; data: CleanupData | null } | null = null;
function cleanupData(): CleanupData | null {
  const roots = [...new Set([dataDir(), path.join(process.cwd(), "data")])];
  for (const root of roots) {
    const file = path.join(root, "private", "knowledge-cleanup.json");
    if (!fs.existsSync(file)) continue;
    const key = `${file}:${fs.statSync(file).mtimeMs}`;
    if (cached?.key === key) return cached.data;
    const data = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as CleanupData;
    cached = { key, data };
    return data;
  }
  return null;
}

const courseNames: Record<string, string> = {
  数据分析与可视化: "dav",
  概率论与数理统计: "prob",
  管理学原理: "mgmt",
  细胞生物学: "cell",
  基础生态学: "eco",
};

function packOf(courseId: string): string {
  const row = get("SELECT key FROM platform_meta WHERE key LIKE 'pack:%' AND value=?", [courseId]);
  if (row) return String(row.key).split(":")[1];
  const c = get("SELECT name FROM courses WHERE id=?", [courseId]);
  return courseNames[String(c?.name || "")] || "";
}

function topicOf(chapter: string): string {
  return standardChapter(chapter).replace(/^第[一二三四五六七八九十\d]+章\s*/, "").trim();
}

function questionContent(q: Row): string {
  const options = parse<any>(q.options ?? q.options_json, {});
  let answer = String(q.answer || "");
  if (options && typeof options === "object" && !Array.isArray(options) && ["single", "multi"].includes(q.type)) {
    answer = answer.split(",").map((a) => String(options[a] || "")).join("；");
  }
  return `${q.stem || ""}\n${answer.slice(0, 300)}\n${String(q.explanation || "").slice(0, 300)}`;
}

function defaultPoints(type: string): number {
  return ({ single: 2, multi: 4, judge: 2, fill: 3, essay: 10 } as Record<string, number>)[type] || 2;
}

function genericKnowledge(value: string): string {
  let s = normalizeKnowledge(value);
  s = s.replace(/的核心(定义|特点|用途|原理|概念)$/, "").trim();
  return isValidKnowledge(s) ? s : "";
}

export function standardizeCourse(courseId: string, sourcePack?: string): Row {
  return tx(() => {
    const course = get("SELECT * FROM courses WHERE id=?", [courseId]);
    if (!course) return {};
    const data = cleanupData();
    const pack = sourcePack !== undefined
      ? (["dav", "prob", "mgmt", "cell", "eco"].includes(sourcePack) ? sourcePack : "")
      : packOf(courseId);
    const taxonomy = data?.taxonomy?.[pack];
    const chapters = all("SELECT * FROM chapters WHERE course_id=? ORDER BY sort_order,rowid", [courseId]);
    const before = Number(get("SELECT COUNT(*) n FROM knowledge_points WHERE course_id=?", [courseId])!.n);
    const chapterMap = new Map<string, string>();
    const canonicalChapters = new Map<string, Row>();
    const removedChapters = new Map<string, string>();

    for (const ch of chapters) {
      const title = standardChapter(ch.title);
      chapterMap.set(ch.title, title);
      const existing = canonicalChapters.get(title);
      if (existing) {
        run("UPDATE knowledge_points SET chapter_id=? WHERE chapter_id=?", [existing.id, ch.id]);
        run("DELETE FROM chapters WHERE id=?", [ch.id]);
        removedChapters.set(ch.id, existing.id);
      } else {
        run("UPDATE chapters SET title=? WHERE id=?", [title, ch.id]);
        canonicalChapters.set(title, { ...ch, title });
      }
    }

    const chapterTitle = (value: unknown): string => {
      const s = String(value || "");
      if (!s) return "";
      if (chapterMap.has(s)) return chapterMap.get(s)!;
      const byId = chapters.find((c) => c.id === s);
      if (byId) return standardChapter(byId.title);
      const normalized = standardChapter(s);
      if (canonicalChapters.has(normalized)) return normalized;
      if (taxonomy) {
        const m = normalized.match(/^第[一二三四五六七八九十\d]+章/);
        if (m) {
          const same = [...canonicalChapters.keys()].find((c) => c.startsWith(m[0] + " "));
          if (same) return same;
        }
      }
      return normalized;
    };

    const oldPoints = all("SELECT * FROM knowledge_points WHERE course_id=? ORDER BY sort_order,rowid", [courseId]);
    const oldByChapter = new Map<string, Row[]>();
    for (const k of oldPoints) {
      const ch = [...canonicalChapters.values()].find((c) => c.id === k.chapter_id);
      const key = ch?.title || "";
      if (!oldByChapter.has(key)) oldByChapter.set(key, []);
      oldByChapter.get(key)!.push(k);
    }

    const points = new Map<string, { title: string; description: string }[]>();
    const kept = new Set<string>();
    let order = 0;

    const savePoint = (chapter: Row | null, title: string, description: string, preferred?: Row) => {
      const chapterId = chapter?.id || null;
      const existing =
        preferred && !kept.has(preferred.id) ? preferred :
        oldPoints.find((k) => !kept.has(k.id) && k.chapter_id === chapterId && normalizeKnowledge(k.title) === title);
      if (existing) {
        run("UPDATE knowledge_points SET chapter_id=?,title=?,description=?,sort_order=? WHERE id=?", [
          chapterId, title, description || existing.description || "", order++, existing.id,
        ]);
        kept.add(existing.id);
      } else {
        insert("knowledge_points", {
          id: uid("kp"), course_id: courseId, chapter_id: chapterId,
          title, description, sort_order: order++,
        });
      }
    };

    for (const ch of canonicalChapters.values()) {
      const curated = taxonomy?.[topicOf(ch.title)];
      const old = oldByChapter.get(ch.title) || [];
      if (curated) {
        const list = curated.map(([title, description]) => ({ title, description }));
        points.set(ch.title, list);
        for (const p of list) savePoint(ch, p.title, p.description);
      } else {
        const list: { title: string; description: string }[] = [];
        for (const k of old) {
          const title = genericKnowledge(k.title);
          if (!title || list.some((p) => p.title === title)) continue;
          const p = { title, description: String(k.description || "") };
          list.push(p);
          savePoint(ch, p.title, p.description, k);
        }
        points.set(ch.title, list);
      }
    }

    // Preserve valid unassigned knowledge points in courses without a curated taxonomy.
    if (!taxonomy) {
      const list: { title: string; description: string }[] = [];
      for (const k of oldByChapter.get("") || []) {
        const title = genericKnowledge(k.title);
        if (!title || kept.has(k.id) || list.some((p) => p.title === title)) continue;
        list.push({ title, description: String(k.description || "") });
        savePoint(null, title, String(k.description || ""), k);
      }
      points.set("", list);
    }
    for (const k of oldPoints) {
      if (!kept.has(k.id)) run("DELETE FROM knowledge_points WHERE id=?", [k.id]);
    }

    const allPoints = [...points.values()].flat();
    const resolve = (q: Row): { chapter: string; kp: string } => {
      const originalChapter = String(q.chapter || "");
      const chapter = chapterTitle(originalChapter);
      const label = String(q.kp || "");
      let candidates = points.get(chapter) || [];
      if (taxonomy) {
        const cls = data!.classification;
        const direct = q.id ? cls[`${pack}|${originalChapter}|${q.id}`] : undefined;
        if (direct && candidates.some((c) => c.title === direct)) return { chapter, kp: direct };
        // Question IDs are stable across installations; find by ID if chapter text changed.
        if (q.id) {
          const suffix = `|${q.id}`;
          const hit = classificationIndex(data!).get(`${pack}${suffix}`);
          if (hit && candidates.some((c) => c.title === hit)) return { chapter, kp: hit };
        }
        if (candidates.some((c) => c.title === label)) return { chapter, kp: label };
        const old = cls[`${pack}|${originalChapter}|old:${label}`];
        if (old && candidates.some((c) => c.title === old)) return { chapter, kp: old };
        if (!candidates.length) candidates = allPoints;
        return { chapter, kp: matchKnowledge(candidates, label, questionContent(q)) };
      }
      const normalized = genericKnowledge(label);
      if (normalized) {
        const exact = candidates.find((c) => c.title === normalized);
        if (exact) return { chapter, kp: exact.title };
        if (!candidates.length) return { chapter, kp: normalized };
      }
      if (candidates.length) {
        if (!normalized) return { chapter, kp: matchKnowledge(candidates, label, questionContent(q)) };
        // Keep meaningful labels supplied by a teacher or generated for a new course.
        return { chapter, kp: normalized };
      }
      return { chapter, kp: normalized };
    };

    repairQuestionContent(courseId);

    let changedQuestions = 0;
    const resolved = new Map<string, { chapter: string; kp: string }>();
    for (const q of all("SELECT * FROM questions WHERE course_id=?", [courseId])) {
      const r = resolve(q);
      resolved.set(q.id, r);
      if (r.chapter !== q.chapter || r.kp !== q.kp) changedQuestions++;
      run("UPDATE questions SET chapter=?,kp=?,points=COALESCE(points,?) WHERE id=?", [
        r.chapter, r.kp, defaultPoints(q.type), q.id,
      ]);
    }

    const walk = (v: any): any => {
      if (Array.isArray(v)) return v.map(walk);
      if (!v || typeof v !== "object") return v;
      const out: Row = {};
      for (const [k, value] of Object.entries(v)) out[k] = walk(value);
      if (typeof out.stem === "string" && ("kp" in out || "chapter" in out)) {
        const id = String(out.id || out.question_id || "");
        const bank = get("SELECT stem FROM questions WHERE id=? AND course_id=?", [id, courseId]);
        const r = bank && bank.stem === out.stem && resolved.has(id) ? resolved.get(id)! : resolve(out);
        out.chapter = r.chapter;
        out.kp = r.kp;
      }
      return out;
    };
    const rewrite = (table: string, column: string, where: string, params: unknown[]) => {
      for (const row of all(`SELECT id,${column} AS value FROM ${table} WHERE ${where}`, params)) {
        const original = parse<any>(row.value, null);
        if (original == null) continue;
        const next = JSON.stringify(walk(original));
        if (next !== JSON.stringify(original)) run(`UPDATE ${table} SET ${column}=? WHERE id=?`, [next, row.id]);
      }
    };
    rewrite("homework", "questions_json", "course_id=?", [courseId]);
    rewrite("assessments", "questions_json", "course_id=?", [courseId]);
    rewrite("wrong_questions", "question_json", "course_id=?", [courseId]);
    rewrite("attempts", "results_json", "assessment_id IN (SELECT id FROM assessments WHERE course_id=?)", [courseId]);
    rewrite("attempts", "grading_json", "assessment_id IN (SELECT id FROM assessments WHERE course_id=?)", [courseId]);
    rewrite("submissions", "grading_json", "homework_id IN (SELECT id FROM homework WHERE course_id=?)", [courseId]);
    if (get("SELECT name FROM sqlite_master WHERE type='table' AND name='wrong_question_links'")) {
      for (const row of all("SELECT rowid AS rid,question_json,previous_json FROM wrong_question_links WHERE course_id=?", [courseId])) {
        const q = parse<any>(row.question_json, null);
        const previous = parse<any>(row.previous_json, null);
        if (previous && typeof previous.question_json === "string") {
          const pq = parse<any>(previous.question_json, null);
          if (pq) previous.question_json = JSON.stringify(walk(pq));
        }
        run("UPDATE wrong_question_links SET question_json=?,previous_json=? WHERE rowid=?", [
          q ? JSON.stringify(walk(q)) : row.question_json,
          previous ? JSON.stringify(previous) : row.previous_json,
          row.rid,
        ]);
      }
    }

    // Update only the initial sample notes and cards; preserve content written by users.
    const initial = oldPoints.slice(0, 4);
    const currentPoints = all(
      `SELECT k.* FROM knowledge_points k LEFT JOIN chapters c ON c.id=k.chapter_id
       WHERE k.course_id=? ORDER BY c.sort_order,k.sort_order,k.rowid`, [courseId],
    );
    const noteContent = (list: Row[]) =>
      `# ${course.name}\n\n## 重点回顾\n\n${list.map((k) => `- **${k.title}**${k.description ? "：" + k.description : ""}`).join("\n")}\n\n## 待解决问题\n\n还需要结合练习检查自己是否理解了各概念的适用条件。`;
    const originalOrder = oldPoints.slice().sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
    const seededNote = noteContent(originalOrder.slice(0, 4));
    for (const n of all("SELECT * FROM notes WHERE course_id=? AND user_id='u_student' AND title=?", [courseId, `${course.name} · 学习笔记`])) {
      if (n.content === seededNote || n.content === noteContent(initial))
        run("UPDATE notes SET content=? WHERE id=?", [noteContent(currentPoints.slice(0, 4)), n.id]);
    }
    const usedCards = new Set<string>();
    for (const card of all("SELECT * FROM flashcards WHERE course_id=? AND user_id='u_student' AND deck=?", [courseId, `${course.name}复习卡片`])) {
      const old = oldPoints.find((k) => card.front === `请解释：${k.title}`);
      if (!old) continue;
      const oldChapter = chapters.find((c) => c.id === old.chapter_id);
      const genericBack = card.back === `请结合${oldChapter?.title || course.name}的课程资料，说明${old.title}的含义及应用。`;
      const snippet = oldChapter
        ? get("SELECT 1 FROM chunks WHERE course_id=? AND substr(text,1,500)=? LIMIT 1", [courseId, card.back])
        : null;
      if (!genericBack && !snippet && card.back !== old.description) continue;
      const r = resolve({ chapter: oldChapter?.title || "", kp: old.title });
      let target = currentPoints.find((k) => k.title === r.kp && !usedCards.has(k.title));
      if (!target) target = currentPoints.find((k) => !usedCards.has(k.title));
      if (!target) continue;
      usedCards.add(target.title);
      const ch = get("SELECT title FROM chapters WHERE id=?", [target.chapter_id || ""]);
      run("UPDATE flashcards SET front=?,back=? WHERE id=?", [
        `请解释：${target.title}`,
        target.description || `请结合${ch?.title || course.name}的课程资料，说明${target.title}的含义及应用。`,
        card.id,
      ]);
    }

    for (const [beforeTitle, afterTitle] of chapterMap) {
      if (beforeTitle === afterTitle) continue;
      for (const d of all("SELECT id,title FROM discussions WHERE course_id=? AND title=?", [courseId, `${beforeTitle}学习讨论`]))
        run("UPDATE discussions SET title=? WHERE id=?", [`${afterTitle}学习讨论`, d.id]);
      for (const a of all("SELECT id,content FROM announcements WHERE course_id=?", [courseId])) {
        const prefix = `本周请继续学习${beforeTitle}。`;
        if (String(a.content).startsWith(prefix))
          run("UPDATE announcements SET content=? WHERE id=?", [`本周请继续学习${afterTitle}。${String(a.content).slice(prefix.length)}`, a.id]);
      }
    }

    for (const f of all("SELECT id,title,chapter,kind FROM files WHERE course_id=?", [courseId])) {
      let title = String(f.title || "");
      if (f.kind === "course") {
        if (title === "大纲") title = `${course.name}课程大纲`;
        else if (title === "教学计划") title = `${course.name}教学计划`;
        else if (pack === "dav") {
          // Slide collections used the textbook's numbering, which differs from course chapters.
          title = title.replace(/^第[一二三四五六七八九十\d]+章\s*/, "");
        } else if (pack === "prob") {
          title = title.replace(/^\d+(?:-\d+)?[.、\s-]*\s*/, "");
        } else if (pack === "mgmt") {
          title = title.replace(/^《管理学》（第二版）\s*[-—]?\s*/, "");
        }
        title = standardChapter(title);
      }
      run("UPDATE files SET title=?,chapter=? WHERE id=?", [title || f.title, chapterTitle(f.chapter), f.id]);
    }

    for (const a of all("SELECT id,config_json FROM assessments WHERE course_id=?", [courseId])) {
      const config = parse<Row>(a.config_json, {});
      if (config && typeof config === "object" && config.chapter) {
        config.chapter = chapterTitle(config.chapter);
        run("UPDATE assessments SET config_json=? WHERE id=?", [JSON.stringify(config), a.id]);
      }
    }

    // Cached preview guides may contain the previous knowledge-point names.
    for (const ch of chapters) run("DELETE FROM platform_meta WHERE key=?", [`preview_guide:${ch.id}`]);
    for (const m of all("SELECT key,value FROM platform_meta WHERE key LIKE 'preview:%'")) {
      const p = parse<Row>(m.value, {});
      if (!Array.isArray(p.understood)) continue;
      const ch = chapters.find((c) => String(m.key).endsWith(`:${c.id}`));
      if (!ch) continue;
      const targetId = removedChapters.get(ch.id) || ch.id;
      const current = all("SELECT * FROM knowledge_points WHERE chapter_id=?", [targetId]);
      const mapped = new Set<string>();
      for (const id of p.understood) {
        if (current.some((k) => k.id === id)) {
          mapped.add(id);
          continue;
        }
        const old = oldPoints.find((k) => k.id === id || k.title === id);
        if (!old) continue;
        const r = resolve({ chapter: ch.title, kp: old.title });
        const found = current.find((k) => k.title === r.kp);
        if (found) mapped.add(found.id);
      }
      p.understood = [...mapped];
      run("UPDATE platform_meta SET value=? WHERE key=?", [JSON.stringify(p), m.key]);
    }

    return {
      course_id: courseId,
      before,
      after: Number(get("SELECT COUNT(*) n FROM knowledge_points WHERE course_id=?", [courseId])!.n),
      changed_questions: changedQuestions,
    };
  });
}

const indexes = new WeakMap<CleanupData, Map<string, string>>();
function classificationIndex(data: CleanupData): Map<string, string> {
  let index = indexes.get(data);
  if (!index) {
    index = new Map();
    for (const [key, value] of Object.entries(data.classification)) {
      const first = key.indexOf("|");
      const last = key.indexOf("|", first + 1);
      if (first < 0 || last < 0) continue;
      const id = key.slice(last + 1);
      if (!id.startsWith("old:")) index.set(`${key.slice(0, first)}|${id}`, value);
    }
    indexes.set(data, index);
  }
  return index;
}

function fill(table: string, id: string, values: Row) {
  const row = get(`SELECT * FROM ${table} WHERE id=?`, [id]);
  if (!row) return;
  for (const [k, v] of Object.entries(values)) {
    if (row[k] == null || row[k] === "" || row[k] === 0) {
      run(`UPDATE ${table} SET ${k}=? WHERE id=?`, [v, id]);
    }
  }
}

export function standardizeProfiles() {
  const at = now();
  for (const u of all("SELECT * FROM users")) {
    const seeded = ["u_teacher", "u_student", "u_admin", "u_sim_pending"].includes(u.id) || /^u_sim_\d+$/.test(u.id);
    if (!seeded) continue;
    const cls = get(
      `SELECT c.* FROM classes c JOIN class_members m ON m.class_id=c.id
       WHERE m.user_id=? ORDER BY CASE m.status WHEN 'active' THEN 0 ELSE 1 END,c.created_at LIMIT 1`,
      [u.id],
    );
    const values: Row = { email: `${u.username}@example.edu` };
    if (u.role === "student") {
      Object.assign(values, {
        grade: cls?.grade || "2026",
        major: cls?.major || "数据科学",
        student_category: "本科生",
        class_name: cls?.name || "",
      });
    } else if (u.role === "teacher") {
      Object.assign(values, { title: "讲师", student_no: "T2026001" });
    } else if (u.role === "admin") {
      Object.assign(values, { title: "教务管理员", student_no: "A2026001" });
    }
    fill("users", u.id, values);
    run("UPDATE users SET updated_at=COALESCE(updated_at,?) WHERE id=?", [at, u.id]);
  }

  const schedules: Record<string, string> = {
    dav: "周一 1—2 节",
    prob: "周三 3—4 节",
    mgmt: "周四 5—6 节",
  };
  for (const c of all("SELECT * FROM courses")) {
    const cls = get(
      "SELECT cl.term FROM classes cl JOIN class_courses cc ON cc.class_id=cl.id WHERE cc.course_id=? LIMIT 1",
      [c.id],
    );
    const credits = Number(c.credits || 2);
    fill("courses", c.id, {
      term: cls?.term || "2026—2027 学年第一学期",
      course_type: c.id === "dav" ? "elective" : "required",
      hours: Math.round(credits * 16),
      objectives: c.description || "",
      ...(schedules[c.id] ? { schedule: schedules[c.id] } : {}),
    });
    if (c.textbook === "数据分析与可视化技术_讲义")
      run("UPDATE courses SET textbook=? WHERE id=?", ["《数据分析与可视化技术》讲义", c.id]);
    if (c.department === "经管学院、人发学院、烟台研究院")
      run("UPDATE courses SET department=? WHERE id=?", ["经济管理学院", c.id]);
  }
  run("UPDATE classes SET capacity=60 WHERE capacity IS NULL OR capacity=0");
}

export function cleanOrphanRecords() {
  for (const n of all("SELECT id,link FROM notifications WHERE link IS NOT NULL AND link<>''")) {
    let url: URL;
    try {
      url = new URL(String(n.link), "http://localhost");
    } catch {
      continue;
    }
    const view = url.searchParams.get("view");
    const id = url.searchParams.get("id");
    if (!id) continue;
    const table = view === "homework" ? "homework" : view === "assessment" ? "assessments" : view === "course" ? "courses" : "";
    if (table && !get(`SELECT id FROM ${table} WHERE id=?`, [id])) run("DELETE FROM notifications WHERE id=?", [n.id]);
  }
  run("DELETE FROM notifications WHERE user_id NOT IN (SELECT id FROM users)");
  run("DELETE FROM class_members WHERE user_id NOT IN (SELECT id FROM users) OR class_id NOT IN (SELECT id FROM classes)");
  run("DELETE FROM reading WHERE file_id NOT IN (SELECT id FROM files) OR user_id NOT IN (SELECT id FROM users)");

  // Remove leftover test attachments only when nothing refers to them.
  for (const f of all("SELECT * FROM files WHERE kind='attachment' AND title='test' AND ref_id IS NULL")) {
    const like = `%${f.id}%`;
    const used =
      get("SELECT 1 FROM homework WHERE attachments_json LIKE ? LIMIT 1", [like]) ||
      get("SELECT 1 FROM submissions WHERE attachments_json LIKE ? LIMIT 1", [like]) ||
      get("SELECT 1 FROM messages WHERE attachments_json LIKE ? LIMIT 1", [like]) ||
      get("SELECT 1 FROM notes WHERE file_id=? LIMIT 1", [f.id]);
    if (!used) {
      run("DELETE FROM chunks WHERE file_id=?", [f.id]);
      run("DELETE FROM reading WHERE file_id=?", [f.id]);
      run("DELETE FROM files WHERE id=?", [f.id]);
    }
  }
}

function repairQuestionContent(courseId: string) {
  const repairs = cleanupData()?.question_repairs || [];
  const apply = (q: Row): boolean => {
    if (!q || typeof q.stem !== "string") return false;
    let changed = false;
    for (const repair of repairs) {
      if (q.stem !== repair.stem) continue;
      const optionKey = "options" in q ? "options" : "options_json" in q ? "options_json" : "";
      if (repair.before.options) {
        if (!optionKey) continue;
        const current = parse<Record<string, string>>(q[optionKey], {});
        if (JSON.stringify(current) !== JSON.stringify(repair.before.options)) continue;
      }
      if (repair.before.explanation !== undefined && q.explanation !== repair.before.explanation) continue;
      for (const [key, value] of Object.entries(repair.after)) {
        if (key === "options") {
          q[optionKey] = typeof q[optionKey] === "string" ? JSON.stringify(value) : value;
        } else {
          q[key] = value;
        }
      }
      changed = true;
      break;
    }
    return changed;
  };

  for (const q of all("SELECT * FROM questions WHERE course_id=?", [courseId])) {
    if (apply(q)) {
      run("UPDATE questions SET stem=?,options_json=?,explanation=? WHERE id=?", [
        q.stem, q.options_json, q.explanation, q.id,
      ]);
    }
  }

  const walk = (v: any): boolean => {
    if (Array.isArray(v)) return v.map(walk).some(Boolean);
    if (!v || typeof v !== "object") return false;
    let changed = apply(v);
    for (const value of Object.values(v)) if (walk(value)) changed = true;
    return changed;
  };
  const rewrite = (table: string, column: string, where: string, params: unknown[]) => {
    for (const row of all(`SELECT rowid AS rid,${column} AS value FROM ${table} WHERE ${where}`, params)) {
      const value = parse<any>(row.value, null);
      if (value == null) continue;
      let changed = walk(value);
      if (table === "wrong_question_links" && column === "previous_json" && typeof value.question_json === "string") {
        const previous = parse<any>(value.question_json, null);
        if (previous && walk(previous)) {
          value.question_json = JSON.stringify(previous);
          changed = true;
        }
      }
      if (changed) run(`UPDATE ${table} SET ${column}=? WHERE rowid=?`, [JSON.stringify(value), row.rid]);
    }
  };
  if (repairs.length) {
    rewrite("homework", "questions_json", "course_id=?", [courseId]);
    rewrite("assessments", "questions_json", "course_id=?", [courseId]);
    rewrite("wrong_questions", "question_json", "course_id=?", [courseId]);
    rewrite("attempts", "results_json", "assessment_id IN (SELECT id FROM assessments WHERE course_id=?)", [courseId]);
    rewrite("attempts", "grading_json", "assessment_id IN (SELECT id FROM assessments WHERE course_id=?)", [courseId]);
    rewrite("submissions", "grading_json", "homework_id IN (SELECT id FROM homework WHERE course_id=?)", [courseId]);
    if (get("SELECT name FROM sqlite_master WHERE type='table' AND name='wrong_question_links'")) {
      rewrite("wrong_question_links", "question_json", "course_id=?", [courseId]);
      rewrite("wrong_question_links", "previous_json", "course_id=?", [courseId]);
    }
  }

  // Imported course questions originally received the default manual source.
  const pack = packOf(courseId);
  if (pack) {
    run(
      `UPDATE questions SET source='course'
       WHERE course_id=? AND source='manual' AND id LIKE ? AND updated_at IS NULL`,
      [courseId, `q_${pack}_%`],
    );
  }
}

export function standardizeExistingData() {
  standardizeInitialData();
  if (get("SELECT value FROM platform_meta WHERE key='standardize_questions_v2'")) return;
  if (!cleanupData()?.question_repairs && fs.existsSync(path.join(dataDir(), "private", "taxonomy.json"))) return;
  tx(() => {
    if (get("SELECT value FROM platform_meta WHERE key='standardize_questions_v2'")) return;
    for (const c of all("SELECT id FROM courses")) repairQuestionContent(c.id);
    run("INSERT INTO platform_meta(key,value) VALUES ('standardize_questions_v2',?)", [now()]);
  });
}

function standardizeInitialData() {
  if (get("SELECT value FROM platform_meta WHERE key='standardize_data_v1'")) return;
  if (!cleanupData() && fs.existsSync(path.join(dataDir(), "private", "taxonomy.json"))) return;
  tx(() => {
    if (get("SELECT value FROM platform_meta WHERE key='standardize_data_v1'")) return;
    for (const c of all("SELECT id FROM courses")) standardizeCourse(c.id);
    standardizeProfiles();
    cleanOrphanRecords();
    run("INSERT INTO platform_meta(key,value) VALUES ('standardize_data_v1',?)", [now()]);
  });
}
