import { all, fail, get, insert, now, parse, run, tx, uid, update, type Row } from "../core/db";
import { classStudents, courseAccess, courseManage, isStaff, logActivity, type User } from "../core/access";
import { llmAvailable } from "../core/llm";
import { listFiles, readUnits } from "./files";
import {
  brokenQuestion, filterBank, generateAIQuestions, isSelfAssessment, percent, type Question,
} from "./questions";
import {
  isRestrictedMaterial, avg, bool, canSeeTask, chapterTopic, directCourseStudents, ids, J, round, shuffle, teachingClasses,
  text, uniq, type Handlers,
} from "./util";

function meta<T = Row>(key: string, fallback: T): T {
  return parse<T>(get("SELECT value FROM platform_meta WHERE key=?", [key])?.value, fallback);
}
function putMeta(key: string, value: unknown) {
  run("INSERT OR REPLACE INTO platform_meta(key,value) VALUES (?,?)", [key, J(value)]);
}
const previewKey = (userId: string, chapterId: string) => `preview:${userId}:${chapterId}`;
const guideKey = (chapterId: string) => `preview_guide:${chapterId}`;

function chapterOf(courseId: string, value: unknown): Row {
  const v = text(value, "章节", 300);
  return get("SELECT * FROM chapters WHERE course_id=? AND (id=? OR title=?)", [courseId, v, v]) || fail("章节不存在或不属于该课程", 404);
}
function chaptersOf(courseId: string): Row[] {
  return all("SELECT * FROM chapters WHERE course_id=? ORDER BY sort_order,rowid", [courseId]);
}
function emptyPreview(): Row {
  return { notes: "", questions: "", read_files: [], understood: [], completed: false, completed_at: null, updated_at: null, note_id: null };
}
function previewState(userId: string, chapterId: string): Row {
  const s = { ...emptyPreview(), ...meta<Row>(previewKey(userId, chapterId), {}) };
  if (s.note_id) {
    const n = get("SELECT content FROM notes WHERE id=? AND user_id=?", [s.note_id, userId]);
    if (!n) s.note_id = null;
    else if (typeof s.synced_content === "string" && n.content !== s.synced_content) {
      // Preserve edits made later from the notes page.
      s.notes = n.content;
      s.questions = "";
    }
  }
  delete s.synced_content;
  return s;
}

function clean(s: unknown): string {
  return String(s || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n).trimEnd() + "…" : s;
}

function courseFiles(u: User, courseId: string) {
  return listFiles(u, { course_id: courseId, kind: "course" });
}
function filesOf(files: Row[], ch: Row) {
  return files.filter((f) => f.chapter === ch.title || f.chapter === ch.id);
}

function previewDetail(u: User, course: Row, ch: Row): Row {
  const files = courseFiles(u, course.id);
  const kps = all("SELECT id,title,description FROM knowledge_points WHERE chapter_id=? ORDER BY sort_order,rowid", [ch.id]);
  const guide = meta<Row>(guideKey(ch.id), {});
  let readings = filesOf(files, ch);
  let supplementary = false;
  if (Array.isArray(guide.file_ids)) {
    const selected = new Set(guide.file_ids);
    readings = files.filter((f) => selected.has(f.id));
  } else if (!readings.length) {
    readings = files.filter((f) => !f.chapter && /大纲|指南|教材|参考/.test(`${f.folder} ${f.title}`)).slice(0, 2);
    supplementary = readings.length > 0;
  }
  const unitsByFile = readings.map((f) => ({ file: f, units: readUnits(f) }));
  const topic = chapterTopic(ch.title) || ch.title;

  const keyPoints: Row[] = kps.slice(0, 10).map((k) => {
    let best: Row | null = null;
    let bestScore = 0;
    const title = String(k.title || "");
    const terms = new Set<string>();
    for (const part of title.split(/[的与和及、，,\s/：:（）()]+/).filter(Boolean)) {
      if (part.length >= 2) terms.add(part);
      for (let i = 0; i + 2 <= part.length; i++) {
        const gram = part.slice(i, i + 2);
        if (/^[\u4e00-\u9fff]{2}$/.test(gram)) terms.add(gram);
      }
    }
    for (const { file, units } of unitsByFile) {
      units.forEach((unit, i) => {
        const t = clean(unit.text);
        const lower = t.toLowerCase();
        const exact = lower.indexOf(title.toLowerCase());
        const matched = [...terms].filter((term) => lower.includes(term.toLowerCase()));
        const coverage = terms.size ? matched.length / terms.size : 0;
        if (exact < 0 && (coverage < 0.4 || !matched.length)) return;
        const score = (exact >= 0 ? 10 : coverage * 9) + (t.length >= 30 ? 5 : 0) + (/定义|是指|称为|特点|包括|作用|原理/.test(t) ? 3 : 0) - (supplementary ? 4 : 0);
        if (score > bestScore) {
          const longest = [...matched].sort((a, b) => b.length - a.length)[0];
          const at = exact >= 0 ? exact : Math.max(0, lower.indexOf(String(longest || "").toLowerCase()));
          const start = Math.max(0, at - 30);
          bestScore = score;
          best = { excerpt: (start ? "…" : "") + clip(t.slice(start), 180), file_id: file.id, file_title: file.title, page: i + 1, loc: unit.loc };
        }
      });
    }
    const found = best as Row | null;
    return {
      id: k.id, title: k.title,
      description: k.description || found?.excerpt || "",
      file_id: found?.file_id || null, file_title: found?.file_title || "",
      page: found?.page || 1, loc: found?.loc || "",
    };
  });

  // Give unmatched topics a reading location so every key point leads into the material.
  const contentPages = unitsByFile.flatMap(({ file, units }) =>
    units.map((unit, i) => ({ file, unit, page: i + 1, text: clean(unit.text) }))
      .filter((x) => x.text.length >= 60 && !/https?:\/\//.test(x.text)),
  );
  keyPoints.forEach((k, i) => {
    if (k.file_id || !contentPages.length) return;
    const x = contentPages[Math.min(contentPages.length - 1, Math.floor(i * contentPages.length / keyPoints.length))];
    k.file_id = x.file.id;
    k.file_title = x.file.title;
    k.page = x.page;
    k.loc = x.unit.loc;
    if (!k.description) k.description = `阅读时请思考「${k.title}」的含义，并用自己的话记录理解。`;
  });

  if (!keyPoints.length && !supplementary) {
    for (const { file, units } of unitsByFile) {
      const step = Math.max(1, Math.floor(units.length / 5));
      for (let i = 0; i < units.length && keyPoints.length < 6; i += step) {
        const t = clean(units[i].text);
        if (t.length < 12) continue;
        const first = clean(String(units[i].text || "").split(/\n/).find((l) => clean(l).length > 1) || "");
        keyPoints.push({
          id: `${file.id}:${i}`, title: clip(first, 30) || units[i].loc,
          description: clip(t, 180), file_id: file.id, file_title: file.title, page: i + 1, loc: units[i].loc,
        });
      }
    }
  }

  const names = keyPoints.map((k) => String(k.title));
  let objectives: string[] = [];
  if (names.length) {
    const group = Math.ceil(Math.min(names.length, 9) / 3);
    const verbs = ["了解并解释", "理解并区分", "运用所学知识分析"];
    for (let i = 0; i < Math.min(names.length, 9); i += group) {
      objectives.push(`${verbs[Math.min(2, Math.floor(i / group))]}：${names.slice(i, i + group).join("、")}`);
    }
  } else {
    objectives.push(`了解「${topic}」的基本概念和主要内容`, `梳理「${topic}」与本课程其他章节的联系`);
  }
  objectives.push(`记录「${topic}」中尚未理解的问题，带着问题进入课堂`);

  if (Array.isArray(guide.objectives) && guide.objectives.length) objectives = guide.objectives;
  if (Array.isArray(guide.key_points) && guide.key_points.length) {
    keyPoints.splice(0, keyPoints.length, ...guide.key_points.map((line: string, i: number) => {
      const parts = line.split(/[：:]/);
      return {
        id: `custom-${i}`, title: parts.length > 1 && parts[0].length <= 40 ? parts[0].trim() : `重点 ${i + 1}`,
        description: parts.length > 1 && parts[0].length <= 40 ? parts.slice(1).join("：").trim() : line,
        file_id: null, file_title: "", page: 1, loc: "",
      };
    }));
  }

  const chars = unitsByFile.reduce((n, x) => n + x.units.reduce((m, un) => m + String(un.text || "").length, 0), 0);
  const minutes = Math.max(5, Math.min(30, Math.round(5 + Math.min(chars, 6000) / 400 + keyPoints.length * 0.5)));
  const reflection = names.slice(0, 3).map((n, i) =>
    i === 0 ? `你如何用自己的话解释「${n}」？` :
    i === 1 ? `「${n}」可以用来解决什么问题？` :
    `「${n}」与「${names[0]}」有什么联系？`,
  );
  if (!reflection.length) reflection.push(`关于「${topic}」，你已经了解哪些内容？`, `学习本章前，你最想解决什么问题？`);

  return {
    chapter: { id: ch.id, title: ch.title },
    objectives,
    key_points: keyPoints,
    readings: unitsByFile.map(({ file, units }) => ({
      ...file,
      unit_count: units.length,
      excerpt: clip(clean(units.map((x) => x.text).filter(Boolean).slice(0, 4).join(" ")), 220),
      supplementary,
    })),
    reflection,
    minutes,
    guidance: guide.guidance || "",
    guide: {
      objectives: guide.objectives || [],
      key_points: guide.key_points || [],
      file_ids: Array.isArray(guide.file_ids) ? guide.file_ids : null,
      guidance: guide.guidance || "",
    },
    available_files: isStaff(u) ? files.map((f) => ({ id: f.id, title: f.title, chapter: f.chapter, visibility: f.visibility })) : [],
    progress: previewState(u.id, ch.id),
  };
}

type Phase = "pre" | "post" | "ability";
const phaseNames: Record<Phase, string> = { pre: "学前测评", post: "学后测评", ability: "能力测评" };

function isSelf(a: Row): boolean {
  return Boolean(parse<Row>(a.config_json, {}).self_chapter);
}

function objectiveBank(u: User, courseId: string, chapter?: string): Question[] {
  const bank = filterBank(u, courseId, chapter ? { chapter } : {}).filter((q) => !brokenQuestion(q));
  const objective = bank.filter((q) => q.type !== "essay");
  return objective.length ? objective : bank;
}

function selectQuestions(bank: Question[], count: number, phase: Phase, avoid: Set<string>): Question[] {
  const ranked = shuffle(bank).sort((a, b) => {
    const pa = avoid.has(a.id) ? 1 : 0;
    const pb = avoid.has(b.id) ? 1 : 0;
    if (pa !== pb) return pa - pb;
    if (phase === "pre") return Math.min(a.difficulty, 3) - Math.min(b.difficulty, 3) > 1 ? 1 : 0;
    return 0;
  });
  // Prefer easier questions for diagnostics while retaining some variety.
  if (phase === "pre") {
    ranked.sort((a, b) => {
      const score = (q: Question) => (avoid.has(q.id) ? 3 : 0) + (q.difficulty >= 3 ? 1 : 0);
      return score(a) - score(b);
    });
  }
  const chosen: Question[] = [];
  const stems = new Set<string>();
  const kpCount = new Map<string, number>();
  for (let pass = 1; pass <= count && chosen.length < count; pass++) {
    for (const q of ranked) {
      if (chosen.length >= count) break;
      const stem = q.stem.trim();
      if (stems.has(stem)) continue;
      const key = phase === "ability" ? q.chapter || "" : q.kp || "";
      if (key && (kpCount.get(key) || 0) >= pass) continue;
      chosen.push(q);
      stems.add(stem);
      if (key) kpCount.set(key, (kpCount.get(key) || 0) + 1);
    }
  }
  return chosen;
}

function attemptsOf(assessmentId: string, userId: string): Row[] {
  return all("SELECT * FROM attempts WHERE assessment_id=? AND user_id=? ORDER BY started_at DESC,rowid DESC", [assessmentId, userId]);
}

function matchesChapter(a: Row, ch: Row): boolean {
  const c = parse<Row>(a.config_json, {});
  if (c.chapter_id) return c.chapter_id === ch.id;
  return Boolean(c.chapter) && (c.chapter === ch.title || c.chapter === ch.id);
}

function attemptSummary(a: Row, t: Row): Row {
  const self = isSelfAssessment(a);
  const released = self || Boolean(t.released_at);
  return {
    assessment_id: a.id, attempt_id: t.id, title: a.title, kind: a.kind,
    status: released || ["in_progress", "returned"].includes(t.status) ? t.status : "submitted",
    score: released && t.status === "graded" ? t.score : null,
    started_at: t.started_at, submitted_at: t.submitted_at,
    self: isSelf(a),
  };
}

function knowledgeBreakdown(a: Row, t: Row, ch?: Row): Map<string, { got: number; max: number }> {
  const out = new Map<string, { got: number; max: number }>();
  if (t.status === "in_progress" || t.status === "returned") return out;
  if (!isSelfAssessment(a) && !t.released_at) return out;
  const qs = parse<Question[]>(a.questions_json, []);
  for (const r of parse<Row[]>(t.results_json, [])) {
    if (r.correct == null) continue;
    const q = qs.find((x) => x.id === r.question_id);
    if (!q) continue;
    if (ch && q.chapter !== ch.title && q.chapter !== ch.id) continue;
    const key = q.kp || "综合知识";
    const v = out.get(key) || { got: 0, max: 0 };
    v.got += Number(r.score || 0);
    v.max += Number(r.max_score || 0);
    out.set(key, v);
  }
  return out;
}

function chapterHub(u: User, courseId: string): Row {
  const course = courseAccess(u, courseId);
  const chapters = chaptersOf(courseId);
  const visible = all("SELECT * FROM assessments WHERE course_id=? ORDER BY created_at DESC,rowid DESC", [courseId])
    .filter((a) => canSeeTask(u, "assessment", a));
  const bank = u.role === "student" ? objectiveBank(u, courseId) : [];
  const students = isStaff(u) ? uniq([
    ...classStudents(teachingClasses(u, courseId).map((c) => c.id)).map((s) => s.id as string),
    ...directCourseStudents(courseId).filter((s) => {
      if (u.role === "admin") return true;
      const c = get("SELECT owner_id FROM courses WHERE id=?", [courseId]);
      if (c?.owner_id === u.id) return true;
      if (get(`SELECT 1 AS ok FROM course_members WHERE course_id=? AND user_id=? AND role='teacher' AND status='approved' AND (class_id IS NULL OR class_id='')`, [courseId, u.id])) return true;
      return Boolean(s.class_id && teachingClasses(u, courseId).some((cl) => cl.id === s.class_id));
    }).map((s) => s.id as string),
  ]) : [];
  const studentSet = new Set(students);

  // Teachers see aggregate results of their students' self-directed chapter assessments.
  const selfRows = isStaff(u)
    ? all(
        `SELECT a.*,us.role AS creator_role FROM assessments a JOIN users us ON us.id=a.created_by
         WHERE a.course_id=? AND us.role='student'`, [courseId],
      ).filter((a) => isSelf(a) && studentSet.has(a.created_by))
    : [];

  const studentAttempts = new Map<string, Row[]>();
  if (u.role === "student") {
    for (const a of visible) studentAttempts.set(a.id, attemptsOf(a.id, u.id));
  }

  function phaseData(phase: Phase, ch?: Row): Row {
    const relevant = visible.filter((a) => a.kind === phase && (ch ? matchesChapter(a, ch) : !parse<Row>(a.config_json, {}).chapter));
    const self = relevant.filter(isSelf);
    const assigned = relevant.filter((a) => !isSelf(a));

    if (isStaff(u)) {
      const latestByStudent = new Map<string, Row>();
      const rows: { a: Row; t: Row }[] = [];
      for (const a of [...assigned, ...selfRows.filter((s) => s.kind === phase && (ch ? matchesChapter(s, ch) : !parse<Row>(s.config_json, {}).chapter))]) {
        for (const t of all("SELECT * FROM attempts WHERE assessment_id=? AND status<>'in_progress'", [a.id])) {
          if (studentSet.has(t.user_id)) rows.push({ a, t });
        }
      }
      rows.sort((x, y) => String(y.t.submitted_at || "").localeCompare(String(x.t.submitted_at || "")));
      for (const r of rows) if (!latestByStudent.has(r.t.user_id)) latestByStudent.set(r.t.user_id, r.t);
      const completed = [...latestByStudent.values()];
      return {
        completed_count: completed.length,
        student_count: students.length,
        score: avg(completed.filter((t) => t.status === "graded" && t.score != null).map((t) => Number(t.score))),
        assigned: assigned.map((a) => ({ id: a.id, title: a.title, status: a.status })),
      };
    }

    const selfLatest = self[0];
    const selfAttempts = selfLatest ? studentAttempts.get(selfLatest.id) || [] : [];
    const activeSelf = self.find((a) => (studentAttempts.get(a.id) || [])[0]?.status === "in_progress");

    const completed: { a: Row; t: Row; derived: boolean; score: number | null }[] = [];
    for (const a of visible) {
      if (a.kind !== phase) continue;
      const direct = ch ? matchesChapter(a, ch) : !parse<Row>(a.config_json, {}).chapter;
      const cfg = parse<Row>(a.config_json, {});
      const courseWide = !cfg.chapter && !cfg.chapter_id;
      if (!direct && !(ch && courseWide && (phase === "pre" || phase === "post"))) continue;
      const t = (studentAttempts.get(a.id) || []).find((x) => x.status !== "in_progress");
      if (!t) continue;
      const released = isSelfAssessment(a) || Boolean(t.released_at);
      if (direct) {
        completed.push({ a, t, derived: false, score: released && t.status === "graded" && t.score != null ? Number(t.score) : null });
      } else if (ch) {
        const qs = parse<Question[]>(a.questions_json, []).filter((q) => q.chapter === ch.title || q.chapter === ch.id);
        if (!qs.length) continue;
        const rs = parse<any[]>(t.results_json, []).filter((r) => qs.some((q) => q.id === r.question_id));
        completed.push({
          a, t, derived: true,
          score: released && rs.length && rs.every((r) => r.correct != null) ? percent(rs) : null,
        });
      }
    }
    completed.sort((x, y) => Number(x.derived) - Number(y.derived) || String(y.t.submitted_at || "").localeCompare(String(x.t.submitted_at || "")));
    const result = completed[0];

    const assignedItems = assigned.map((a) => {
      const ts = studentAttempts.get(a.id) || [];
      return {
        id: a.id, title: a.title, status: a.status, due_at: a.due_at,
        attempt: ts[0] ? attemptSummary(a, ts[0]) : null,
      };
    });
    const assignedActive = assignedItems.find((a) => a.attempt?.status === "in_progress");
    return {
      self_id: selfLatest?.id || null,
      active: activeSelf
        ? attemptSummary(activeSelf, (studentAttempts.get(activeSelf.id) || [])[0])
        : assignedActive?.attempt || null,
      result: result ? { ...attemptSummary(result.a, result.t), score: result.score, derived: result.derived } : null,
      history: selfAttempts.filter((t) => t.status !== "in_progress").map((t) => attemptSummary(selfLatest, t)),
      assigned: assignedItems,
      _a: result?.a,
      _t: result?.t,
    };
  }

  function combine(ch?: Row): Row {
    const pre = phaseData("pre", ch);
    const post = phaseData("post", ch);
    let comparison: Row | null = null;
    if (u.role === "student" && pre.result && post.result) {
      const keys = new Set<string>();
      const pm = knowledgeBreakdown(pre._a, pre._t, pre.result.derived ? ch : undefined);
      const qm = knowledgeBreakdown(post._a, post._t, post.result.derived ? ch : undefined);
      pm.forEach((_, k) => keys.add(k));
      qm.forEach((_, k) => keys.add(k));
      const val = (m: Map<string, { got: number; max: number }>, k: string) => {
        const v = m.get(k);
        return v && v.max ? round((v.got / v.max) * 100) : null;
      };
      comparison = {
        delta: pre.result.score != null && post.result.score != null ? round(post.result.score - pre.result.score) : null,
        knowledge: [...keys].map((k) => ({ kp: k, pre: val(pm, k), post: val(qm, k) })),
      };
    } else if (isStaff(u) && pre.score != null && post.score != null) {
      comparison = { delta: round(post.score - pre.score), knowledge: [] };
    }
    for (const p of [pre, post]) { delete p._a; delete p._t; }
    return { pre, post, comparison };
  }

  const ability = combineAbility();
  function combineAbility() {
    const a = phaseData("ability");
    delete a._a; delete a._t;
    return a;
  }

  return {
    course: { id: course.id, name: course.name },
    chapters: chapters.map((ch, i) => ({
      id: ch.id, title: ch.title, index: i + 1,
      knowledge_count: get("SELECT COUNT(*) n FROM knowledge_points WHERE chapter_id=?", [ch.id])!.n,
      available: u.role === "student" ? bank.filter((q) => q.chapter === ch.title).length : get("SELECT COUNT(*) n FROM questions WHERE course_id=? AND chapter=?", [courseId, ch.title])!.n,
      preview_completed: Boolean(meta<Row>(previewKey(u.id, ch.id), {}).completed),
      ...combine(ch),
    })),
    ability: { ...ability, available: bank.length },
    ai_available: llmAvailable(),
  };
}

async function startChapter(u: User, p: Row): Promise<Row> {
  if (u.role !== "student") return fail("只有学生可以开始测评", 403);
  const course = courseAccess(u, text(p.course_id, "课程"));
  const phase = String(p.kind || "") as Phase;
  if (!["pre", "post", "ability"].includes(phase)) return fail("测评类型不正确");
  const ch = phase === "ability" && !p.chapter ? null : chapterOf(course.id, p.chapter ?? p.chapter_id);

  const existing = () => all(
    "SELECT * FROM assessments WHERE course_id=? AND created_by=? AND kind=? ORDER BY created_at DESC,rowid DESC",
    [course.id, u.id, phase],
  ).filter((a) => {
    if (!isSelf(a)) return false;
    const c = parse<Row>(a.config_json, {});
    return ch ? c.chapter_id === ch.id : !c.chapter_id;
  });

  const current = existing()[0];
  if (current) {
    const last = attemptsOf(current.id, u.id)[0];
    if (last?.status === "in_progress") return { id: current.id, attempt_id: last.id, resumed: true };
    if (last && !bool(p.retake)) return { id: current.id, attempt_id: last.id, completed: true };
  }

  // Prefer an unfinished teacher-published assessment for this exact chapter.
  if (!bool(p.retake) && !bool(p.self)) {
    const assigned = all(
      "SELECT * FROM assessments WHERE course_id=? AND kind=? AND status='published' ORDER BY created_at DESC",
      [course.id, phase],
    ).filter((a) => {
      if (isSelf(a) || !canSeeTask(u, "assessment", a)) return false;
      const c = parse<Row>(a.config_json, {});
      const match = ch ? matchesChapter(a, ch) : !c.chapter && !c.chapter_id;
      if (!match) return false;
      if (a.due_at && Date.now() > Date.parse(a.due_at)) return false;
      if (c.start_at && Date.now() < Date.parse(c.start_at)) return false;
      const last = attemptsOf(a.id, u.id)[0];
      return !last || last.status === "in_progress";
    });
    // Course-wide ability assessments remain available separately; only auto-open chapter-specific ones.
    if (assigned.length && ch) {
      const a = assigned[0];
      // Timed teacher assessments require an explicit start on the introduction page.
      if (Number(parse<Row>(a.config_json, {}).time_limit || 0) > 0) {
        return { id: a.id, attempt_id: null, teacher: true };
      }
      const { assessmentHandlers } = await import("./assessments");
      const t = await assessmentHandlers["assessments.start"](u, { id: a.id });
      return { id: a.id, attempt_id: t.id, teacher: true };
    }
  }

  const count = phase === "pre" ? 5 : phase === "post" ? 8 : 10;
  const bank = objectiveBank(u, course.id, ch?.title);
  const avoid = new Set<string>();
  if (phase === "post" && ch) {
    for (const a of all("SELECT * FROM assessments WHERE course_id=? AND created_by=? AND kind='pre'", [course.id, u.id])) {
      if (parse<Row>(a.config_json, {}).chapter_id === ch.id) {
        // Keep a few repeated questions for comparability by avoiding only part of them.
        parse<Question[]>(a.questions_json, []).slice(0, 3).forEach((q) => avoid.add(q.id));
      }
    }
  }
  if (current) {
    const last = attemptsOf(current.id, u.id)[0];
    if (last) parse<Question[]>(current.questions_json, []).slice(0, 2).forEach((q) => avoid.add(q.id));
  }
  let qs = selectQuestions(bank, count, phase, avoid);
  if (!qs.length && llmAvailable()) {
    qs = await generateAIQuestions(u, {
      course_id: course.id, chapter: ch?.title || "", count: Math.min(count, 5),
      types: ["single", "multi", "judge", "fill"],
    });
  }
  if (!qs.length) return fail(ch ? "本章暂无可用题目，请先学习课程内容或联系教师补充题库" : "本课程暂无可用题目", 404);

  return tx(() => {
    courseAccess(u, course.id);
    const again = existing()[0];
    if (again) {
      const last = attemptsOf(again.id, u.id)[0];
      if (last?.status === "in_progress") return { id: again.id, attempt_id: last.id, resumed: true };
    }
    const at = now();
    const id = uid("as");
    const attemptId = uid("att");
    const seen = new Set<string>();
    const questions = qs.map((q) => {
      const copy = { ...q };
      if (seen.has(copy.id)) copy.id = uid("q");
      seen.add(copy.id);
      return copy;
    });
    insert("assessments", {
      id, course_id: course.id,
      title: `${ch ? ch.title : course.name} · ${phaseNames[phase]}`,
      kind: phase, status: "published", created_by: u.id,
      questions_json: J(questions),
      config_json: J({
        self_chapter: true, chapter_id: ch?.id || "", chapter: ch?.title || "",
        time_limit: 0, max_attempts: 1, source: bank.length ? "bank" : "ai",
        description: phase === "pre" ? "了解本章已有基础，确定预习和学习重点。" :
          phase === "post" ? "检验本章学习效果，并与学前测评进行对比。" :
          "综合考查本课程各章节知识的理解与应用。",
      }),
      due_at: null, created_at: at,
    });
    insert("attempts", {
      id: attemptId, assessment_id: id, user_id: u.id, answers_json: "{}", results_json: "[]",
      score: null, status: "in_progress", started_at: at, submitted_at: null,
    });
    return { id, attempt_id: attemptId };
  });
}

function folderScope(u: User, p: Row): { key: string; courseId: string | null } {
  if (p.scope === "personal") return { key: `folders:personal:${u.id}`, courseId: null };
  const course = courseAccess(u, text(p.course_id, "课程"));
  return { key: `folders:course:${course.id}`, courseId: course.id };
}
function normalizeFolder(v: unknown): string {
  const s = text(v, "文件夹名称", 100);
  const parts = s.split("/").map((x) => x.trim());
  if (parts.some((x) => !x || x === "." || x === "..") || /[\\\u0000-\u001f]/.test(s))
    return fail("文件夹名称格式不正确");
  if (parts[0].startsWith("__")) return fail("文件夹名称不能以双下划线开头");
  if (parts.length > 5) return fail("文件夹最多支持 5 层");
  return parts.join("/");
}
function within(path: string, parent: string) {
  return path === parent || path.startsWith(parent + "/");
}
function folderFiles(u: User, p: Row, courseId: string | null): Row[] {
  if (p.scope === "personal") {
    return all("SELECT * FROM files WHERE owner_id=? AND kind IN ('personal','artifact')", [u.id]);
  }
  return all("SELECT * FROM files WHERE course_id=? AND kind='course'", [courseId]);
}

export const lifecycleHandlers: Handlers = {
  "preview.list": (u, p) => {
    const course = courseAccess(u, text(p.course_id, "课程"));
    const files = courseFiles(u, course.id);
    const students = isStaff(u) ? uniq(classStudents(teachingClasses(u, course.id).map((c) => c.id)).map((s) => s.id as string)) : [];
    const knowledge = new Map(all("SELECT chapter_id, COUNT(*) n FROM knowledge_points WHERE course_id=? GROUP BY chapter_id", [course.id])
      .map((r) => [r.chapter_id as string, Number(r.n)]));
    const metaRows = all("SELECT key, value FROM platform_meta WHERE key LIKE 'preview:%' OR key LIKE 'preview_guide:%'");
    const metaMap = new Map(metaRows.map((r) => [r.key as string, parse<Row>(r.value, {})]));
    return {
      chapters: chaptersOf(course.id).map((ch, i) => {
        const s = { ...emptyPreview(), ...(metaMap.get(previewKey(u.id, ch.id)) || {}) };
        const guide = metaMap.get(guideKey(ch.id)) || {};
        const fs = Array.isArray(guide.file_ids) ? files.filter((f) => guide.file_ids.includes(f.id)) : filesOf(files, ch);
        return {
          id: ch.id, title: ch.title, index: i + 1,
          file_count: fs.length,
          knowledge_count: knowledge.get(ch.id) || 0,
          completed: Boolean(s.completed),
          started: Boolean(s.updated_at),
          read_count: fs.filter((f) => Array.isArray(s.read_files) && s.read_files.includes(f.id)).length,
          has_notes: Boolean(String(s.notes || "").trim() || String(s.questions || "").trim()),
          ...(isStaff(u) ? {
            student_count: students.length,
            completed_students: students.filter((id) => metaMap.get(previewKey(id, ch.id))?.completed).length,
          } : {}),
        };
      }),
    };
  },
  "preview.get": (u, p) => {
    const course = courseAccess(u, text(p.course_id, "课程"));
    return previewDetail(u, course, chapterOf(course.id, p.chapter_id ?? p.chapter));
  },
  "preview.save": (u, p) =>
    tx(() => {
      const course = courseAccess(u, text(p.course_id, "课程"));
      const ch = chapterOf(course.id, p.chapter_id ?? p.chapter);
      const detail = previewDetail(u, course, ch);
      const s = { ...detail.progress };
      if (p.notes !== undefined) {
        if (typeof p.notes !== "string") fail("预习笔记格式不正确");
        if (p.notes.length > 20000) fail("预习笔记过长，最多 20000 个字符");
        s.notes = p.notes;
      }
      if (p.questions !== undefined) {
        if (typeof p.questions !== "string") fail("预习疑问格式不正确");
        if (p.questions.length > 10000) fail("预习疑问过长，最多 10000 个字符");
        s.questions = p.questions;
      }
      if (p.read_files !== undefined) {
        const allowed = new Set(detail.readings.map((f: Row) => f.id));
        s.read_files = ids(p.read_files, "阅读资料").filter((id) => allowed.has(id));
      }
      if (p.understood !== undefined) {
        const allowed = new Set(detail.key_points.map((k: Row) => k.id));
        s.understood = ids(p.understood, "预习重点").filter((id) => allowed.has(id));
      }
      const at = now();
      if (p.completed !== undefined) {
        const completed = bool(p.completed);
        if (completed && !s.completed) {
          const required = detail.readings.filter((f: Row) => !f.supplementary);
          const unread = required.filter((f: Row) => !s.read_files.includes(f.id));
          if (unread.length) fail(`还有 ${unread.length} 份预习资料未标记为已读`);
          s.completed_at = at;
          logActivity(u, "preview", `完成了「${ch.title}」的课前预习`, course.id);
        }
        if (!completed) s.completed_at = null;
        s.completed = completed;
      }
      s.updated_at = at;

      let synced: string | undefined = meta<Row>(previewKey(u.id, ch.id), {}).synced_content;
      if (p.notes !== undefined || p.questions !== undefined) {
        const content = [
          String(s.notes || "").trim(),
          String(s.questions || "").trim() ? `## 待解决的疑问\n\n${String(s.questions).trim()}` : "",
        ].filter(Boolean).join("\n\n");
        if (content) {
          const title = `预习笔记 · ${ch.title}`;
          if (s.note_id && get("SELECT id FROM notes WHERE id=? AND user_id=?", [s.note_id, u.id])) {
            update("notes", s.note_id, { content, updated_at: at });
          } else {
            s.note_id = uid("note");
            insert("notes", {
              id: s.note_id, user_id: u.id, course_id: course.id, file_id: null,
              title, content, created_at: at, updated_at: at,
            });
            logActivity(u, "note", `创建了笔记《${title}》`, course.id);
          }
          synced = content;
        } else if (s.note_id) {
          run("DELETE FROM notes WHERE id=? AND user_id=?", [s.note_id, u.id]);
          s.note_id = null;
          synced = undefined;
        }
      }
      putMeta(previewKey(u.id, ch.id), { ...s, synced_content: synced });
      return s;
    }),
  "preview.guide": (u, p) =>
    tx(() => {
      const course = courseManage(u, text(p.course_id, "课程"));
      const ch = chapterOf(course.id, p.chapter_id ?? p.chapter);
      if (p.reset) {
        run("DELETE FROM platform_meta WHERE key=?", [guideKey(ch.id)]);
        return { ok: true };
      }
      const lines = (v: unknown, label: string) => {
        if (v == null) return [];
        if (!Array.isArray(v)) return fail(`${label}格式不正确`);
        if (v.length > 20) return fail(`${label}最多 20 条`);
        return v.map((x) => text(x, label, 500, true)).filter(Boolean);
      };
      let fileIds: string[] | null = null;
      if (p.file_ids != null) {
        fileIds = ids(p.file_ids, "预习资料");
        const allowed = new Set(courseFiles(u, course.id).map((f) => f.id));
        if (fileIds.some((id) => !allowed.has(id))) fail("预习资料不存在或不属于该课程");
      }
      putMeta(guideKey(ch.id), {
        objectives: lines(p.objectives, "学习目标"),
        key_points: lines(p.key_points, "预习重点"),
        file_ids: fileIds,
        guidance: text(p.guidance, "预习指导", 3000, true),
        updated_at: now(),
      });
      return { ok: true };
    }),

  "assessments.chapters": (u, p) => chapterHub(u, text(p.course_id, "课程")),
  "assessments.chapterStart": (u, p) => startChapter(u, p),

  "folders.list": (u, p) => {
    const courses = p.course_id ? [courseAccess(u, String(p.course_id))] : [];
    const out: Row[] = [];
    const courseList = p.course_id ? courses : all("SELECT id FROM courses WHERE archived=0").filter((c) => {
      try { courseAccess(u, c.id); return true; } catch { return false; }
    });
    for (const c of courseList) {
      for (const path of meta<string[]>(`folders:course:${c.id}`, [])) {
        if (isStaff(u)) out.push({ path, course_id: c.id, scope: "course" });
      }
    }
    for (const path of meta<string[]>(`folders:personal:${u.id}`, [])) out.push({ path, course_id: null, scope: "personal" });
    return out;
  },
  "folders.create": (u, p) =>
    tx(() => {
      const { key, courseId } = folderScope(u, p);
      if (courseId) courseManage(u, courseId);
      const path = normalizeFolder(p.path);
      const list = meta<string[]>(key, []);
      const files = folderFiles(u, p, courseId);
      if (list.includes(path) || files.some((f) => within(String(f.folder || ""), path))) fail("同名文件夹已存在", 409);
      if (list.length >= 300) fail("文件夹数量过多");
      putMeta(key, [...list, path]);
      return { ok: true, path };
    }),
  "folders.rename": (u, p) =>
    tx(() => {
      const { key, courseId } = folderScope(u, p);
      if (courseId) courseManage(u, courseId);
      const old = text(p.path, "文件夹", 300);
      const next = normalizeFolder(p.new_path);
      if (old === next) return { ok: true, path: next };
      if (next.startsWith(old + "/")) fail("不能将文件夹移动到自身的子文件夹中");
      const list = meta<string[]>(key, []);
      const files = folderFiles(u, p, courseId);
      if (!list.some((x) => within(x, old)) && !files.some((f) => within(String(f.folder || "未分类"), old)))
        fail("文件夹不存在", 404);
      if (list.some((x) => within(x, next)) || files.some((f) => within(String(f.folder || ""), next)))
        fail("目标文件夹已存在", 409);
      const replace = (x: string) => next + x.slice(old.length);
      for (const f of files) {
        const folder = String(f.folder || "未分类");
        if (!within(folder, old)) continue;
        const value = replace(folder);
        if (value.length > 100) fail("子文件夹路径过长");
        const changes: Row = { folder: value };
        if (f.kind === "course" && isRestrictedMaterial(`${f.title} ${f.file_name}`, value)) changes.visibility = "teacher";
        update("files", f.id, changes);
      }
      putMeta(key, uniq([...list.map((x) => within(x, old) ? replace(x) : x), next]));
      return { ok: true, path: next };
    }),
  "folders.delete": (u, p) =>
    tx(() => {
      const { key, courseId } = folderScope(u, p);
      if (courseId) courseManage(u, courseId);
      const path = text(p.path, "文件夹", 300);
      const files = folderFiles(u, p, courseId);
      if (files.some((f) => within(String(f.folder || "未分类"), path)))
        fail("文件夹或其子文件夹中仍有资料，请先移动或删除资料", 409);
      putMeta(key, meta<string[]>(key, []).filter((x) => !within(x, path)));
      return { ok: true };
    })
};
