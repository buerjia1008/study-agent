import { randomBytes } from "node:crypto";
import { all, fail, get, insert, now, parse, run, tx, uid, update, type Row } from "../core/db";
import {
  accessibleClasses, accessibleCourses, classAccess, classManage, classStudents,
  courseAccess, courseManage, hashPassword, isStaff, logActivity, notify, requireStaff,
  type User,
} from "../core/access";
import { listFiles, readUnits, removeFile } from "./files";
import { installPack, loadPacks, type Pack } from "./sources";
import { scheduleEmbedding } from "./rag";
import { questionFromRow } from "./questions";
import {
  avg, bool, canSeeTask, classView, ids, int, marks, must, num, ok, round,
  taskClassIds, teachingClasses, text, uniq, userName, type Handlers,
} from "./util";
import { listAnnouncements } from "./community";

export function courseCard(u: User, c: Row): Row {
  const files = all(
    `SELECT id FROM files WHERE course_id=? AND kind='course' AND ${u.role === "student" ? "visibility='course'" : "(visibility<>'private' OR owner_id=?)"}`,
    u.role === "student" ? [c.id] : [c.id, u.id],
  );
  const classes =
    u.role === "student"
      ? all(
          `SELECT c.id,c.name FROM classes c JOIN class_courses cc ON cc.class_id=c.id
           JOIN class_members m ON m.class_id=c.id
           WHERE cc.course_id=? AND m.user_id=? AND m.status='active'`,
          [c.id, u.id],
        )
      : teachingClasses(u, c.id).map((x) => ({ id: x.id, name: x.name }));
  const students = uniq(classStudents(classes.map((x) => x.id)).map((s) => s.id));
  let progress = 0;
  if (files.length) {
    const fids = files.map((f) => f.id);
    if (u.role === "student") {
      const n = get(
        `SELECT COUNT(*) n FROM reading WHERE user_id=? AND completed=1 AND file_id IN (${marks(fids)})`,
        [u.id, ...fids],
      )!.n;
      progress = Math.round((n / files.length) * 100);
    } else if (students.length) {
      const n = get(
        `SELECT COUNT(*) n FROM reading WHERE completed=1 AND user_id IN (${marks(students)}) AND file_id IN (${marks(fids)})`,
        [...students, ...fids],
      )!.n;
      progress = Math.round((n / (files.length * students.length)) * 100);
    }
  }
  const extra = parse<Row>(get("SELECT value FROM platform_meta WHERE key=?", [`course_info:${c.id}`])?.value, {});
  const terms = uniq(classes.map((cl) => get("SELECT term FROM classes WHERE id=?", [cl.id])?.term).filter(Boolean));
  return {
    ...c,
    hours: extra.hours ?? null,
    enrollment: extra.enrollment || "",
    schedule: extra.schedule || "",
    terms,
    knowledge_count: get("SELECT COUNT(*) n FROM knowledge_points WHERE course_id=?", [c.id])!.n,
    teacher_name: userName(c.owner_id),
    chapter_count: get("SELECT COUNT(*) n FROM chapters WHERE course_id=?", [c.id])!.n,
    file_count: files.length,
    question_count: get(
      `SELECT COUNT(*) n FROM questions WHERE course_id=? ${u.role === "student" ? "AND status='public'" : ""}`,
      [c.id],
    )!.n,
    progress,
    classes,
    student_count: students.length,
  };
}

function requireOwner(u: User, courseId: string): Row {
  const c = courseManage(u, courseId);
  if (u.role !== "admin" && c.owner_id !== u.id) fail("只有课程创建者可以执行此操作", 403);
  return c;
}

function assignClasses(u: User, courseId: string, value: unknown, replace = true) {
  requireOwner(u, courseId);
  const wanted = ids(value, "班级列表");
  for (const id of wanted) {
    const c = classAccess(u, id);
    if (u.role !== "admin" && c.owner_id !== u.id) {
      const existing = get("SELECT 1 FROM class_courses WHERE class_id=? AND course_id=? AND teacher_id=?", [id, courseId, u.id]);
      if (!existing) fail("无权将课程分配给该班级", 403);
    }
  }
  const previous = all("SELECT class_id FROM class_courses WHERE course_id=?", [courseId]).map((r) => r.class_id as string);
  if (replace) {
    for (const old of previous) {
      if (!wanted.includes(old)) run("DELETE FROM class_courses WHERE class_id=? AND course_id=?", [old, courseId]);
    }
  }
  for (const id of wanted) {
    if (!previous.includes(id)) {
      run("INSERT INTO class_courses(class_id,course_id,teacher_id) VALUES (?,?,?)", [id, courseId, u.id === "u_admin" ? get("SELECT owner_id FROM courses WHERE id=?", [courseId])!.owner_id : u.id]);
      const c = get("SELECT name FROM courses WHERE id=?", [courseId])!;
      notify(classStudents([id]).map((s) => s.id), "新增课程", `你所在的班级已开设《${c.name}》`, `/?view=course&id=${courseId}`);
    }
  }
}

function courseFields(p: Row, creating = false): Row {
  const out: Row = {};
  if (creating || p.name !== undefined) out.name = text(p.name, "课程名称", 120);
  for (const [key, label, max] of [
    ["description", "课程简介", 5000],
    ["code", "课程代码", 80],
    ["textbook", "教材", 2000],
    ["department", "院系", 200],
  ] as const) {
    if (p[key] !== undefined) out[key] = text(p[key], label, max, true);
  }
  if (p.credits !== undefined) out.credits = num(p.credits, 2, 0, 30, "学分");
  if (p.color !== undefined) {
    if (!/^#[0-9a-fA-F]{6}$/.test(String(p.color))) fail("课程颜色格式不正确");
    out.color = p.color;
  }
  return out;
}

function saveCourseInfo(courseId: string, p: Row) {
  const keys = ["hours", "enrollment", "schedule"];
  if (!keys.some((k) => p[k] !== undefined)) return;
  const key = `course_info:${courseId}`;
  const extra = parse<Row>(get("SELECT value FROM platform_meta WHERE key=?", [key])?.value, {});
  if (p.hours !== undefined) extra.hours = p.hours === null || p.hours === "" ? null : num(p.hours, 0, 0, 2000, "学时");
  if (p.enrollment !== undefined) {
    const e = String(p.enrollment || "");
    if (!["", "required", "elective"].includes(e)) fail("课程性质不正确");
    extra.enrollment = e;
  }
  if (p.schedule !== undefined) extra.schedule = text(p.schedule, "上课时间", 200, true);
  run("INSERT OR REPLACE INTO platform_meta(key,value) VALUES (?,?)", [key, JSON.stringify(extra)]);
}

function packImportRecord(u: User, packId: string): Row | undefined {
  const rows = all("SELECT key,value FROM platform_meta WHERE key LIKE ?", [`pack:${packId}:%`]);
  for (const r of rows) {
    const c = get("SELECT * FROM courses WHERE id=? AND archived=0", [r.value]);
    if (c && (u.role === "admin" || c.owner_id === u.id)) return c;
  }
  const direct = get("SELECT * FROM courses WHERE id=? AND archived=0", [packId]);
  if (direct && (u.role === "admin" || direct.owner_id === u.id)) return direct;
  return undefined;
}

function chapterForCourse(courseId: string, chapterId: unknown): string | null {
  if (chapterId == null || chapterId === "") return null;
  const c = get("SELECT id FROM chapters WHERE course_id=? AND (id=? OR title=?)", [courseId, String(chapterId), String(chapterId)]);
  if (!c) return fail("章节不存在或不属于该课程");
  return c.id;
}

export const courseHandlers: Handlers = {
  "courses.list": (u) => accessibleCourses(u).map((c) => courseCard(u, c)),
  "courses.get": (u, p) => {
    const c = courseAccess(u, text(p.course_id, "课程"));
    const files = listFiles(u, { course_id: c.id, kind: "course" });
    const chapters = all("SELECT * FROM chapters WHERE course_id=? ORDER BY sort_order,rowid", [c.id]).map((ch) => ({
      ...ch,
      knowledge_points: all("SELECT * FROM knowledge_points WHERE chapter_id=? ORDER BY sort_order,rowid", [ch.id]),
      files: files.filter((f) => f.chapter === ch.title || f.chapter === ch.id),
    }));
    const mapped = new Set(chapters.flatMap((ch) => ch.files.map((f) => f.id)));
    const card = courseCard(u, c);
    return {
      course: card,
      chapters,
      classes: card.classes.map((cl: Row) => {
        const full = get("SELECT * FROM classes WHERE id=?", [cl.id]);
        return full ? classView(u, full) : cl;
      }),
      announcements: listAnnouncements(u, { course_id: c.id }),
      recent_files: [...files].sort((a, b) => String(b.read_at || b.created_at).localeCompare(String(a.read_at || a.created_at))).slice(0, 6),
      other_files: files.filter((f) => !mapped.has(f.id)),
      unassigned_files: files.filter((f) => !mapped.has(f.id)),
    };
  },
  "courses.create": (u, p) =>
    tx(() => {
      requireStaff(u);
      const id = uid("course");
      insert("courses", { id, ...courseFields(p, true), owner_id: u.id, created_at: now() });
      saveCourseInfo(id, p);
      if (p.class_ids) assignClasses(u, id, p.class_ids);
      logActivity(u, "course", `创建了课程《${p.name}》`, id);
      return courseCard(u, must("courses", id));
    }),
  "courses.update": (u, p) =>
    tx(() => {
      const c = requireOwner(u, text(p.course_id, "课程"));
      update("courses", c.id, courseFields(p));
      saveCourseInfo(c.id, p);
      if (p.class_ids !== undefined) assignClasses(u, c.id, p.class_ids);
      return courseCard(u, must("courses", c.id));
    }),
  "courses.archive": (u, p) => {
    const c = requireOwner(u, text(p.course_id, "课程"));
    update("courses", c.id, { archived: 1 });
    return ok();
  },
  "courses.assign": (u, p) =>
    tx(() => {
      const c = requireOwner(u, text(p.course_id, "课程"));
      assignClasses(u, c.id, p.class_ids || []);
      return courseCard(u, c);
    }),
  "courses.packs": (u) => {
    requireStaff(u);
    const packs = loadPacks();
    // Show optional packs first; include initial packs so another teacher can also import them.
    return packs
      .map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description || "",
        file_count: p.files.filter((f) => f.visibility !== "teacher").length,
        question_count: p.questions.length,
        imported: Boolean(packImportRecord(u, p.id)),
      }))
      .sort((a, b) => Number(a.imported) - Number(b.imported));
  },
  "courses.import": (u, p) =>
    tx(() => {
      requireStaff(u);
      const pack = loadPacks().find((x) => x.id === text(p.pack_id, "课程包"));
      if (!pack) return fail("课程包不存在", 404);
      const existing = packImportRecord(u, pack.id);
      if (existing && (existing.owner_id === u.id || u.role === "admin")) return fail("该课程包已导入", 409);
      const c = installPack(pack, u.id, { preferredId: pack.id });
      run("INSERT OR REPLACE INTO platform_meta(key,value) VALUES (?,?)", [`pack:${pack.id}:${u.id}`, c.id]);
      if (p.class_ids) assignClasses(u, c.id, p.class_ids);
      logActivity(u, "course", `导入了课程《${c.name}》`, c.id);
      scheduleEmbedding();
      return courseCard(u, c);
    }),
  "courses.export": (u, p) => {
    const c = courseManage(u, text(p.course_id, "课程"));
    const chapters = all("SELECT * FROM chapters WHERE course_id=? ORDER BY sort_order,rowid", [c.id]);
    const kps = all("SELECT * FROM knowledge_points WHERE course_id=? ORDER BY sort_order,rowid", [c.id]);
    const files = all("SELECT * FROM files WHERE course_id=? AND kind='course' ORDER BY rowid", [c.id])
      .filter((f) => f.visibility !== "private" || f.owner_id === u.id);
    return {
      format: "study-agent-course",
      version: 1,
      exported_at: now(),
      course: {
        name: c.name, code: c.code, description: c.description, color: c.color,
        textbook: c.textbook, credits: c.credits, department: c.department,
      },
      chapters: chapters.map((ch) => ({
        title: ch.title,
        sort_order: ch.sort_order,
        knowledge_points: kps.filter((k) => k.chapter_id === ch.id).map((k) => ({ title: k.title, description: k.description })),
      })),
      knowledge_points: kps.filter((k) => !k.chapter_id).map((k) => ({ title: k.title, description: k.description, chapter: "" })),
      files: files.map((f) => ({
        title: f.title, file_name: f.file_name, ext: f.ext, folder: f.folder,
        chapter: f.chapter, visibility: f.visibility, units: readUnits(f),
      })),
      questions: all("SELECT * FROM questions WHERE course_id=? ORDER BY rowid", [c.id]).map((q) => {
        const { id: _id, course_id: _c, ...rest } = questionFromRow(q);
        return rest;
      }),
    };
  },
  "courses.importData": (u, p) =>
    tx(() => {
      requireStaff(u);
      let data = p.data;
      if (typeof data === "string") data = parse<any>(data, null);
      if (!data || typeof data !== "object" || Array.isArray(data)) return fail("课程包 JSON 格式不正确");
      const meta = data.course && typeof data.course === "object" ? data.course : data;
      const name = text(meta.name, "课程名称", 120);
      for (const key of ["chapters", "files", "questions", "knowledge_points"]) {
        if (data[key] !== undefined && !Array.isArray(data[key])) return fail("课程包内容格式不正确");
      }
      if ((data.files?.length || 0) > 300 || (data.questions?.length || 0) > 5000 || (data.chapters?.length || 0) > 300)
        return fail("课程包内容过多");
      const pack: Pack = {
        id: uid("course"),
        name,
        code: String(meta.code || ""),
        description: String(meta.description || ""),
        color: meta.color,
        textbook: String(meta.textbook || ""),
        credits: num(meta.credits, 2, 0, 30, "学分"),
        department: String(meta.department || ""),
        chapters: (data.chapters || []).map((ch: any, i: number) => {
          if (typeof ch === "string") return { title: ch, sort_order: i };
          if (!ch || typeof ch !== "object") return fail("章节格式不正确");
          return {
            title: text(ch.title, "章节标题", 300),
            sort_order: int(ch.sort_order, i, 0, 10000, "排序"),
            knowledge_points: Array.isArray(ch.knowledge_points) ? ch.knowledge_points : [],
          };
        }),
        knowledge_points: data.knowledge_points || [],
        // Imported JSON may only supply text; never trust filesystem references.
        files: (data.files || []).map((f: any) => {
          if (!f || typeof f !== "object") return fail("课程资料格式不正确");
          const units = Array.isArray(f.units)
            ? f.units.map((unit: any, i: number) => ({ loc: String(unit?.loc || `第${i + 1}页`), text: String(unit?.text || "") }))
            : typeof f.content === "string" ? [{ loc: "第1页", text: f.content }] : [];
          return {
            title: text(f.title || f.file_name, "资料标题", 300),
            file_name: String(f.file_name || `${f.title}.md`),
            folder: String(f.folder || "课程资料"),
            chapter: String(f.chapter || ""),
            visibility: f.visibility === "teacher" ? "teacher" : "course",
            units,
          };
        }),
        questions: (data.questions || []).map((q: any) => {
          if (!q || typeof q !== "object") return fail("题目格式不正确");
          return { ...q, id: uid("q") };
        }),
      };
      const c = installPack(pack, u.id);
      if (p.class_ids) assignClasses(u, c.id, p.class_ids);
      logActivity(u, "course", `导入了课程《${c.name}》`, c.id);
      scheduleEmbedding();
      return courseCard(u, c);
    }),

  "chapters.save": (u, p) =>
    tx(() => {
      const courseId = text(p.course_id, "课程");
      courseManage(u, courseId);
      const title = text(p.title, "章节标题", 300);
      const existing = p.id ? must("chapters", p.id, "章节") : null;
      if (existing && existing.course_id !== courseId) fail("章节不属于该课程", 403);
      const duplicate = get("SELECT id FROM chapters WHERE course_id=? AND title=?", [courseId, title]);
      if (duplicate && duplicate.id !== existing?.id) fail("已存在同名章节");
      if (existing) {
        update("chapters", existing.id, {
          title,
          sort_order: int(p.sort_order, Number(existing.sort_order), 0, 10000, "排序"),
        });
        if (existing.title !== title) {
          run("UPDATE files SET chapter=? WHERE course_id=? AND chapter=?", [title, courseId, existing.title]);
          run("UPDATE questions SET chapter=? WHERE course_id=? AND chapter=?", [title, courseId, existing.title]);
          for (const a of all("SELECT id,config_json FROM assessments WHERE course_id=?", [courseId])) {
            const cfg = parse<Row>(a.config_json, {});
            if (cfg.chapter === existing.title || cfg.chapter_id === existing.id) {
              update("assessments", a.id, { config_json: JSON.stringify({ ...cfg, chapter: title }) });
            }
          }
        }
        return must("chapters", existing.id);
      }
      const next = get("SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM chapters WHERE course_id=?", [courseId])!.n;
      return insert("chapters", {
        id: uid("ch"), course_id: courseId, title,
        sort_order: int(p.sort_order, Number(next), 0, 10000, "排序"),
      });
    }),
  "chapters.delete": (u, p) =>
    tx(() => {
      const ch = must("chapters", p.id, "章节");
      courseManage(u, ch.course_id);
      run("UPDATE files SET chapter='' WHERE course_id=? AND chapter=?", [ch.course_id, ch.title]);
      run("UPDATE questions SET chapter='' WHERE course_id=? AND chapter=?", [ch.course_id, ch.title]);
      run("UPDATE knowledge_points SET chapter_id=NULL WHERE chapter_id=?", [ch.id]);
      run("DELETE FROM platform_meta WHERE key=? OR (key LIKE 'preview:%' AND substr(key, -length(?)) = ?)", [
        `preview_guide:${ch.id}`, `:${ch.id}`, `:${ch.id}`,
      ]);
      run("DELETE FROM chapters WHERE id=?", [ch.id]);
      return ok();
    }),
  "knowledge.save": (u, p) => {
    const courseId = text(p.course_id, "课程");
    courseManage(u, courseId);
    const title = text(p.title, "知识点名称", 300);
    if (p.id) {
      const k = must("knowledge_points", p.id, "知识点");
      if (k.course_id !== courseId) fail("知识点不属于该课程", 403);
      update("knowledge_points", k.id, {
        title,
        chapter_id: p.chapter_id !== undefined ? chapterForCourse(courseId, p.chapter_id) : k.chapter_id,
        description: p.description !== undefined ? text(p.description, "知识点说明", 5000, true) : k.description,
      });
      return must("knowledge_points", k.id);
    }
    return insert("knowledge_points", {
      id: uid("kp"), course_id: courseId, chapter_id: chapterForCourse(courseId, p.chapter_id),
      title, description: text(p.description, "知识点说明", 5000, true),
      sort_order: get("SELECT COUNT(*) n FROM knowledge_points WHERE course_id=?", [courseId])!.n,
    });
  },
  "knowledge.delete": (u, p) => {
    const k = must("knowledge_points", p.id, "知识点");
    courseManage(u, k.course_id);
    run("DELETE FROM knowledge_points WHERE id=?", [k.id]);
    return ok();
  },
  "knowledge.graph": (u, p) => {
    const c = courseAccess(u, text(p.course_id, "课程"));
    const chapters = all("SELECT * FROM chapters WHERE course_id=? ORDER BY sort_order,rowid", [c.id]);
    const kps = all("SELECT * FROM knowledge_points WHERE course_id=? ORDER BY sort_order,rowid", [c.id]);
    const observations = collectMastery(u, c.id);
    const nodes: Row[] = [{ id: c.id, label: c.name, type: "course" }];
    const edges: Row[] = [];
    const mastery = (items: number[]) => (items.length ? round(items.reduce((a, b) => a + b, 0) / items.length) : undefined);
    for (const ch of chapters) {
      const m = mastery(observations.filter((o) => o.chapter === ch.title).map((o) => o.value));
      nodes.push({ id: ch.id, label: ch.title, type: "chapter", ...(m !== undefined ? { mastery: m } : {}) });
      edges.push({ source: c.id, target: ch.id });
    }
    for (const k of kps) {
      const m = mastery(observations.filter((o) => o.kp === k.title).map((o) => o.value));
      nodes.push({ id: k.id, label: k.title, type: "knowledge", ...(m !== undefined ? { mastery: m } : {}) });
      edges.push({ source: k.chapter_id && chapters.some((ch) => ch.id === k.chapter_id) ? k.chapter_id : c.id, target: k.id });
    }
    return { nodes, edges };
  },
};

function collectMastery(u: User, courseId: string): { chapter: string; kp: string; value: number }[] {
  const out: { chapter: string; kp: string; value: number }[] = [];
  const allowed = new Set(
    u.role === "student" ? [u.id] : classStudents(teachingClasses(u, courseId).map((c) => c.id)).map((s) => s.id),
  );
  const attempts = all(
    `SELECT a.*,s.questions_json FROM attempts a JOIN assessments s ON s.id=a.assessment_id
     WHERE s.course_id=? AND a.status IN ('graded','submitted')`,
    [courseId],
  );
  const assessments = new Map(all("SELECT * FROM assessments WHERE course_id=?", [courseId]).map((a) => [a.id, a]));
  for (const a of attempts) {
    if (!allowed.has(a.user_id)) continue;
    const assessment = assessments.get(a.assessment_id);
    if (!assessment) continue;
    if (u.role === "teacher" && !canSeeTask(u, "assessment", assessment)) continue;
    const qs = parse<Row[]>(a.questions_json, []);
    for (const r of parse<Row[]>(a.results_json, [])) {
      if (r.correct == null) continue;
      const q = qs.find((x) => x.id === r.question_id);
      if (q) out.push({ chapter: q.chapter || "", kp: q.kp || "", value: r.max_score ? (100 * r.score) / r.max_score : 0 });
    }
  }
  return out;
}

export function inviteCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (;;) {
    const bytes = randomBytes(8);
    const code = [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
    if (!get("SELECT id FROM classes WHERE invite_code=?", [code])) return code;
  }
}

export function joinClass(u: User, codeValue: unknown): Row {
  if (u.role !== "student") return fail("只有学生可以通过邀请码加入班级", 403);
  const code = text(codeValue, "邀请码", 40).toUpperCase();
  const c = get("SELECT * FROM classes WHERE upper(invite_code)=?", [code]);
  if (!c) return fail("邀请码无效", 404);
  const existing = get("SELECT * FROM class_members WHERE class_id=? AND user_id=?", [c.id, u.id]);
  if (existing) return { status: existing.status, class: classView(u, c) };
  const status = c.require_approval ? "pending" : "active";
  run("INSERT INTO class_members(class_id,user_id,status,joined_at) VALUES (?,?,?,?)", [c.id, u.id, status, now()]);
  if (status === "pending")
    notify([c.owner_id], "新的入班申请", `${u.real_name} 申请加入${c.name}`, `/?view=classes&id=${c.id}`);
  logActivity(u, "class", status === "pending" ? `申请加入${c.name}` : `加入了${c.name}`);
  return { status, class: classView(u, c) };
}

function classCourseRows(u: User, classId: string): Row[] {
  const accessible = new Set(accessibleCourses(u).map((c) => c.id));
  return all(
    `SELECT co.*,cc.teacher_id,us.real_name AS teacher_name FROM class_courses cc
     JOIN courses co ON co.id=cc.course_id LEFT JOIN users us ON us.id=cc.teacher_id
     WHERE cc.class_id=? AND co.archived=0`,
    [classId],
  ).filter((c) => accessible.has(c.id));
}

function studentClassStats(u: User, classId: string, studentId: string): Row {
  const courses = classCourseRows(u, classId);
  const cids = courses.map((c) => c.id);
  if (!cids.length)
    return { homework_submitted: 0, homework_total: 0, homework_graded: 0, avg_score: null, assessment_completed: 0, assessment_total: 0, assessment_avg: null, progress: 0, wrong_count: 0 };
  const hw = all(
    `SELECT h.* FROM homework h JOIN homework_classes hc ON hc.homework_id=h.id
     WHERE hc.class_id=? AND h.status<>'draft' AND h.course_id IN (${marks(cids)})`,
    [classId, ...cids],
  );
  const scores: number[] = [];
  let submitted = 0, graded = 0;
  for (const h of hw) {
    const s = get("SELECT status,score FROM submissions WHERE homework_id=? AND user_id=?", [h.id, studentId]);
    if (s && ["submitted", "graded"].includes(s.status)) submitted++;
    if (s?.status === "graded" && s.score != null) {
      graded++;
      scores.push((Number(s.score) / Number(h.max_score || 100)) * 100);
    }
  }
  const assessments = all(
    `SELECT a.id FROM assessments a JOIN assessment_classes ac ON ac.assessment_id=a.id
     WHERE ac.class_id=? AND a.status<>'draft' AND a.course_id IN (${marks(cids)})`,
    [classId, ...cids],
  );
  let completed = 0;
  const ascores: number[] = [];
  for (const a of assessments) {
    const t = get("SELECT * FROM attempts WHERE assessment_id=? AND user_id=? ORDER BY started_at DESC LIMIT 1", [a.id, studentId]);
    if (t && t.status !== "in_progress") completed++;
    if (t?.status === "graded" && t.score != null) ascores.push(Number(t.score));
  }
  const totalFiles = get(`SELECT COUNT(*) n FROM files WHERE kind='course' AND visibility='course' AND course_id IN (${marks(cids)})`, cids)!.n;
  const readFiles = get(
    `SELECT COUNT(*) n FROM reading r JOIN files f ON f.id=r.file_id
     WHERE r.user_id=? AND r.completed=1 AND f.kind='course' AND f.visibility='course' AND f.course_id IN (${marks(cids)})`,
    [studentId, ...cids],
  )!.n;
  return {
    homework_submitted: submitted,
    homework_total: hw.length,
    homework_graded: graded,
    avg_score: avg(scores),
    assessment_completed: completed,
    assessment_total: assessments.length,
    assessment_avg: avg(ascores),
    progress: totalFiles ? Math.round((readFiles / totalFiles) * 100) : 0,
    wrong_count: get(
      `SELECT COUNT(*) n FROM wrong_questions WHERE user_id=? AND mastered=0 AND course_id IN (${marks(cids)})`,
      [studentId, ...cids],
    )!.n,
  };
}

function setClassCourses(u: User, classId: string, value: unknown) {
  const wanted = ids(value, "课程列表");
  for (const cid of wanted) requireOwner(u, cid);
  const previous = all("SELECT * FROM class_courses WHERE class_id=?", [classId]);
  for (const p of previous) {
    if (!wanted.includes(p.course_id)) {
      const c = get("SELECT * FROM courses WHERE id=?", [p.course_id]);
      if (u.role === "admin" || c?.owner_id === u.id || p.teacher_id === u.id)
        run("DELETE FROM class_courses WHERE class_id=? AND course_id=?", [classId, p.course_id]);
    }
  }
  for (const cid of wanted) {
    if (!previous.some((p) => p.course_id === cid))
      run("INSERT INTO class_courses(class_id,course_id,teacher_id) VALUES (?,?,?)", [classId, cid, u.id]);
  }
}

function classFields(p: Row, creating = false): Row {
  const out: Row = {};
  if (creating || p.name !== undefined) out.name = text(p.name, "班级名称", 120);
  for (const key of ["grade", "major", "term", "description"]) {
    if (p[key] !== undefined) out[key] = text(p[key], key, key === "description" ? 3000 : 120, true);
  }
  if (p.require_approval !== undefined) out.require_approval = bool(p.require_approval);
  return out;
}

export const classHandlers: Handlers = {
  "classes.list": (u) => accessibleClasses(u).map((c) => classView(u, c)),
  "classes.get": async (u, p) => {
    const c = classAccess(u, text(p.class_id, "班级"));
    const members = all(
      `SELECT us.id,us.username,us.real_name,us.student_no,us.department,m.status,m.joined_at
       FROM class_members m JOIN users us ON us.id=m.user_id
       WHERE m.class_id=? ${u.role === "student" ? "AND us.id=?" : ""}
       ORDER BY CASE m.status WHEN 'pending' THEN 0 ELSE 1 END,us.student_no,us.real_name`,
      u.role === "student" ? [c.id, u.id] : [c.id],
    );
    const students = members.map((m) => ({ ...m, ...studentClassStats(u, c.id, m.id) }));
    const { homeworkHandlers } = await import("./homework");
    const { assessmentHandlers } = await import("./assessments");
    return {
      class: classView(u, c),
      students,
      courses: classCourseRows(u, c.id),
      homework: await homeworkHandlers["homework.list"](u, { class_id: c.id }),
      assessments: await assessmentHandlers["assessments.list"](u, { class_id: c.id }),
    };
  },
  "classes.create": (u, p) =>
    tx(() => {
      requireStaff(u);
      const id = uid("class");
      insert("classes", { id, ...classFields(p, true), invite_code: inviteCode(), owner_id: u.id, created_at: now() });
      if (p.course_ids !== undefined) setClassCourses(u, id, p.course_ids);
      return classView(u, must("classes", id));
    }),
  "classes.update": (u, p) =>
    tx(() => {
      const c = classManage(u, text(p.class_id, "班级"));
      update("classes", c.id, classFields(p));
      if (p.course_ids !== undefined) setClassCourses(u, c.id, p.course_ids);
      return classView(u, must("classes", c.id));
    }),
  "classes.delete": (u, p) =>
    tx(() => {
      const c = classManage(u, text(p.class_id, "班级"));
      run("DELETE FROM class_members WHERE class_id=?", [c.id]);
      run("DELETE FROM class_courses WHERE class_id=?", [c.id]);
      run("DELETE FROM homework_classes WHERE class_id=?", [c.id]);
      run("DELETE FROM assessment_classes WHERE class_id=?", [c.id]);
      run("DELETE FROM announcements WHERE class_id=?", [c.id]);
      run("DELETE FROM classes WHERE id=?", [c.id]);
      return ok();
    }),
  "classes.join": (u, p) => tx(() => joinClass(u, p.invite_code)),
  "classes.leave": (u, p) => {
    if (u.role !== "student") return fail("只有学生可以退出班级", 403);
    const id = text(p.class_id, "班级");
    const m = get("SELECT * FROM class_members WHERE class_id=? AND user_id=?", [id, u.id]);
    if (!m) return fail("你不在该班级中", 403);
    run("DELETE FROM class_members WHERE class_id=? AND user_id=?", [id, u.id]);
    return ok();
  },
  "classes.addStudents": (u, p) =>
    tx(() => {
      const c = classManage(u, text(p.class_id, "班级"));
      if (!Array.isArray(p.students) || !p.students.length) return fail("请填写学生名单");
      if (p.students.length > 300) return fail("单次最多添加 300 名学生");
      const results: Row[] = [];
      let defaultHash: string | null = null;
      for (const raw of p.students) {
        const item = typeof raw === "string" ? { username: raw } : raw;
        if (!item || typeof item !== "object") return fail("学生信息格式不正确");
        const username = text(item.username, "用户名", 64);
        let user = get("SELECT * FROM users WHERE username=?", [username]);
        let created = false;
        if (user && user.role !== "student") return fail(`用户名 ${username} 已被非学生账号使用`);
        if (!user) {
          validateUsername(username);
          defaultHash ||= hashPassword("student123");
          const id = uid("u");
          insert("users", {
            id, username, password_hash: defaultHash,
            real_name: text(item.real_name || username, "姓名", 80),
            role: "student", student_no: text(item.student_no, "学号", 80, true),
            department: "", created_at: now(),
          });
          user = must("users", id);
          created = true;
        }
        const existing = get("SELECT status FROM class_members WHERE class_id=? AND user_id=?", [c.id, user!.id]);
        run(
          `INSERT INTO class_members(class_id,user_id,status,joined_at) VALUES (?,?, 'active',?)
           ON CONFLICT(class_id,user_id) DO UPDATE SET status='active'`,
          [c.id, user!.id, now()],
        );
        if (!existing || existing.status !== "active")
          notify([user!.id], "已加入班级", `你已加入${c.name}`, `/?view=classes&id=${c.id}`);
        results.push({
          id: user!.id, username, real_name: user!.real_name, student_no: user!.student_no,
          created, status: existing?.status === "active" ? "existing" : "added",
          ...(created ? { initial_password: "student123" } : {}),
        });
      }
      return {
        ok: true, items: results, results,
        created: results.filter((r) => r.created).length,
        added: results.filter((r) => r.status === "added").length,
      };
    }),
  "classes.removeStudent": (u, p) => {
    const c = classManage(u, text(p.class_id, "班级"));
    const id = text(p.user_id, "学生");
    run("DELETE FROM class_members WHERE class_id=? AND user_id=?", [c.id, id]);
    return ok();
  },
  "classes.approve": (u, p) =>
    tx(() => {
      const c = classManage(u, text(p.class_id, "班级"));
      const id = text(p.user_id, "学生");
      const m = get("SELECT * FROM class_members WHERE class_id=? AND user_id=?", [c.id, id]);
      if (!m || m.status !== "pending") return fail("没有待审批的入班申请", 404);
      if (p.approve === undefined) return fail("请选择是否通过申请");
      const approve = bool(p.approve);
      if (approve) run("UPDATE class_members SET status='active' WHERE class_id=? AND user_id=?", [c.id, id]);
      else run("DELETE FROM class_members WHERE class_id=? AND user_id=?", [c.id, id]);
      notify([id], approve ? "入班申请已通过" : "入班申请未通过", approve ? `你已加入${c.name}` : `你加入${c.name}的申请未通过`, approve ? `/?view=classes&id=${c.id}` : "/?view=classes");
      return { ok: true, status: approve ? "active" : "rejected" };
    }),
  "classes.regenerateCode": (u, p) => {
    const c = classManage(u, text(p.class_id, "班级"));
    update("classes", c.id, { invite_code: inviteCode() });
    return classView(u, must("classes", c.id));
  },
  "classes.student": (u, p) => {
    const c = classAccess(u, text(p.class_id, "班级"));
    const id = text(p.user_id, "学生");
    if (!isStaff(u)) return fail("需要教师权限", 403);
    const s = get(
      `SELECT u.id,u.username,u.real_name,u.student_no,u.department,m.status,m.joined_at
       FROM users u JOIN class_members m ON m.user_id=u.id WHERE m.class_id=? AND u.id=?`,
      [c.id, id],
    );
    if (!s) return fail("该学生不在班级中", 404);
    const courses = classCourseRows(u, c.id);
    const cids = courses.map((x) => x.id);
    const homework = cids.length
      ? all(
          `SELECT h.id,h.title,h.course_id,h.due_at,h.max_score,co.name AS course_name,
                  s.id AS submission_id,s.status,s.score,s.feedback,s.late,s.submitted_at
           FROM homework h JOIN homework_classes hc ON hc.homework_id=h.id
           JOIN courses co ON co.id=h.course_id
           LEFT JOIN submissions s ON s.homework_id=h.id AND s.user_id=?
           WHERE hc.class_id=? AND h.status<>'draft' AND h.course_id IN (${marks(cids)})
           ORDER BY h.created_at DESC`,
          [id, c.id, ...cids],
        ).map((h) => h.status === "draft" ? { ...h, submission_id: null, feedback: "", submitted_at: null } : h)
      : [];
    const assessments = cids.length
      ? all(
          `SELECT a.id,a.title,a.kind,a.course_id,co.name AS course_name,
                  t.id AS attempt_id,t.score,t.status,t.submitted_at
           FROM assessments a JOIN assessment_classes ac ON ac.assessment_id=a.id
           JOIN courses co ON co.id=a.course_id
           LEFT JOIN attempts t ON t.id=(SELECT t2.id FROM attempts t2 WHERE t2.assessment_id=a.id AND t2.user_id=? ORDER BY t2.started_at DESC LIMIT 1)
           WHERE ac.class_id=? AND a.status<>'draft' AND a.course_id IN (${marks(cids)})
           ORDER BY a.created_at DESC`,
          [id, c.id, ...cids],
        )
      : [];
    const activity = cids.length
      ? all(
          `SELECT * FROM activity WHERE user_id=? AND course_id IN (${marks(cids)})
           AND type IN ('read','homework','assessment','discussion')
           ORDER BY created_at DESC LIMIT 30`,
          [id, ...cids],
        )
      : [];
    const stats = studentClassStats(u, c.id, id);
    return { class: classView(u, c), student: { ...s, ...stats }, stats, courses, homework, assessments, activity };
  },
};

export function validateUsername(username: string) {
  if (!/^[\p{L}\p{N}_.@-]{2,64}$/u.test(username))
    fail("用户名需为 2 至 64 个字符，可使用文字、字母、数字、下划线、点、@ 或短横线");
}

export function validatePassword(password: unknown): string {
  if (typeof password !== "string" || password.length < 6) return fail("密码至少需要 6 个字符");
  if (password.length > 128) return fail("密码不能超过 128 个字符");
  return password;
}

export function deleteCourseFiles(courseId: string) {
  for (const f of all("SELECT id FROM files WHERE course_id=? AND kind='course'", [courseId])) removeFile(f.id);
}

export { taskClassIds };
