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
import { isValidKnowledge, normalizeKnowledge, standardChapter } from "./knowledge";
import { isSelfAssessment, questionFromRow, resultVisible } from "./questions";
import {
  avg, bool, canSeeTask, classView, directCourseStudents, ids, int, marks, must, num, ok, round,
  taskClassIds, teachingClasses, text, uniq, userName, type Handlers,
} from "./util";
import { listAnnouncements } from "./community";
import {
  addToClass, audit, classCount, courseInfo, hasSeat, history,
  linkClassCourse, removeFromClass, setCourseMember, unlinkClassCourse,
} from "./membership";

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
  const excluded = new Set(
    all("SELECT user_id FROM course_members WHERE course_id=? AND role='student' AND status<>'approved'", [c.id]).map((r) => r.user_id),
  );
  const students = uniq(classStudents(classes.map((x) => x.id)).map((s) => s.id)).filter((id) => !excluded.has(id));
  if (u.role === "admin" || (u.role === "teacher" && (c.owner_id === u.id ||
      get("SELECT 1 FROM course_members WHERE course_id=? AND user_id=? AND role='teacher' AND status='approved'", [c.id, u.id])))) {
    for (const s of all(
      `SELECT cm.user_id,cm.class_id FROM course_members cm JOIN users us ON us.id=cm.user_id
       WHERE cm.course_id=? AND cm.role='student' AND cm.status='approved' AND us.role='student' AND us.status<>'disabled'`,
      [c.id],
    )) {
      if (!students.includes(s.user_id) && (!s.class_id || classes.some((cl) => cl.id === s.class_id))) students.push(s.user_id);
    }
  }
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
  const extra = courseInfo(c);
  const terms = uniq([c.term, ...classes.map((cl) => get("SELECT term FROM classes WHERE id=?", [cl.id])?.term)].filter(Boolean));
  return {
    ...c,
    hours: extra.hours ?? null,
    enrollment: extra.enrollment || "",
    course_type: extra.enrollment || "",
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
  const course = requireOwner(u, courseId);
  const wanted = ids(value, "班级列表");
  const previous = all("SELECT class_id FROM class_courses WHERE course_id=?", [courseId]).map((r) => r.class_id as string);
  for (const id of wanted) {
    if (previous.includes(id)) continue;
    const c = classAccess(u, id);
    if (c.archived) fail(`班级「${c.name}」已归档`);
    if (u.role !== "admin" && c.owner_id !== u.id) fail("无权将课程分配给该班级", 403);
  }
  if (replace) {
    for (const old of previous) {
      if (!wanted.includes(old)) {
        const cl = get("SELECT archived FROM classes WHERE id=?", [old]);
        // Archived classes are hidden from editors; preserve their links.
        if (cl?.archived) continue;
        unlinkClassCourse(old, courseId, u.id);
      }
    }
  }
  for (const id of wanted) {
    if (!previous.includes(id)) {
      linkClassCourse(id, courseId, u.role === "admin" ? course.owner_id : u.id, u.id);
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
    ["term", "开课学期", 120],
    ["schedule", "上课时间", 200],
    ["objectives", "课程目标", 5000],
  ] as const) {
    if (p[key] !== undefined) out[key] = text(p[key], label, max, true);
  }
  if (p.credits !== undefined) out.credits = num(p.credits, 2, 0, 30, "学分");
  if (p.hours !== undefined) out.hours = p.hours === null || p.hours === "" ? 0 : int(p.hours, 0, 0, 2000, "学时");
  const type = p.course_type !== undefined ? p.course_type : p.enrollment;
  if (type !== undefined) {
    const e = String(type || "");
    if (!["", "required", "elective"].includes(e)) fail("课程性质不正确");
    out.course_type = e;
  }
  if (p.enrollment_open !== undefined) out.enrollment_open = bool(p.enrollment_open) ? 1 : 0;
  if (p.color !== undefined) {
    if (!/^#[0-9a-fA-F]{6}$/.test(String(p.color))) fail("课程颜色格式不正确");
    out.color = p.color;
  }
  return out;
}

function saveCourseInfo(courseId: string, p: Row) {
  const keys = ["hours", "enrollment", "course_type", "schedule"];
  if (!keys.some((k) => p[k] !== undefined)) return;
  const key = `course_info:${courseId}`;
  const extra = parse<Row>(get("SELECT value FROM platform_meta WHERE key=?", [key])?.value, {});
  if (p.hours !== undefined) extra.hours = p.hours === null || p.hours === "" ? null : num(p.hours, 0, 0, 2000, "学时");
  const type = p.course_type !== undefined ? p.course_type : p.enrollment;
  if (type !== undefined) {
    const e = String(type || "");
    if (!["", "required", "elective"].includes(e)) fail("课程性质不正确");
    extra.enrollment = e;
  }
  if (p.schedule !== undefined) extra.schedule = text(p.schedule, "上课时间", 200, true);
  run("INSERT OR REPLACE INTO platform_meta(key,value) VALUES (?,?)", [key, JSON.stringify(extra)]);
}

export function assignableStaff(id: unknown): Row {
  const user = must("users", id, "负责人");
  if (!["teacher", "admin"].includes(user.role) || user.status !== "active")
    return fail("请选择已通过审核且处于启用状态的教师或管理员");
  return user;
}

export function setCourseStaff(u: User, courseId: string, p: Row) {
  if (p.owner_id === undefined && p.teacher_ids === undefined) return;
  if (u.role !== "admin") {
    const c = must("courses", courseId, "课程");
    // Teachers may submit the unchanged owner when saving other fields.
    if ((p.owner_id !== undefined && p.owner_id !== c.owner_id) || p.teacher_ids !== undefined)
      fail("只有管理员可以分配课程负责人和授课教师", 403);
    return;
  }
  const c = must("courses", courseId, "课程");
  let owner = c.owner_id;
  if (p.owner_id !== undefined && p.owner_id !== c.owner_id) {
    owner = assignableStaff(p.owner_id).id;
    update("courses", courseId, { owner_id: owner });
    run("UPDATE class_courses SET teacher_id=? WHERE course_id=? AND teacher_id=?", [owner, courseId, c.owner_id]);
    const old = get("SELECT role FROM users WHERE id=?", [c.owner_id]);
    if (old?.role === "teacher") {
      const m = get("SELECT * FROM course_members WHERE course_id=? AND user_id=? AND role='teacher'", [courseId, c.owner_id]);
      if (!m || m.status !== "approved")
        setCourseMember(courseId, c.owner_id, "teacher", "withdrawn", { class_id: null, reviewed_by: u.id });
    }
    notify([owner], "课程负责人变更", `你已被指定为《${c.name}》的课程负责人`, `/?view=course&id=${courseId}`);
  }
  if (p.teacher_ids !== undefined) {
    const wanted = ids(p.teacher_ids, "授课教师").filter((id) => id !== owner);
    for (const id of wanted) {
      const t = assignableStaff(id);
      if (t.role !== "teacher") fail("协同授课人员必须是教师");
    }
    const current = all(
      `SELECT user_id AS id FROM course_members WHERE course_id=? AND role='teacher' AND status='approved'
       UNION SELECT teacher_id AS id FROM class_courses WHERE course_id=?`,
      [courseId, courseId],
    ).map((r) => r.id as string);
    for (const id of current) {
      if (id === owner || wanted.includes(id)) continue;
      run("UPDATE class_courses SET teacher_id=? WHERE course_id=? AND teacher_id=?", [owner, courseId, id]);
      setCourseMember(courseId, id, "teacher", "withdrawn", { class_id: null, reviewed_by: u.id });
      history(u, id, courseId, "withdrawn", "管理员移除了授课权限");
      notify([id], "授课权限已移除", `你已不再担任《${c.name}》的授课教师`, "/?view=enrollment");
    }
    for (const id of wanted) {
      const m = get("SELECT status FROM course_members WHERE course_id=? AND user_id=? AND role='teacher'", [courseId, id]);
      if (m?.status !== "approved") {
        setCourseMember(courseId, id, "teacher", "approved", { class_id: null, reviewed_by: u.id });
        history(u, id, courseId, "approved", "管理员分配授课");
        notify([id], "新增授课课程", `管理员已分配你教授《${c.name}》`, `/?view=course&id=${courseId}`);
      }
    }
  }
  audit(u, "courses.setTeachers", "course", courseId, { name: c.name, owner_id: owner, teacher_ids: p.teacher_ids });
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
      let owner = u.id;
      if (p.owner_id && p.owner_id !== u.id) {
        if (u.role !== "admin") fail("只有管理员可以指定课程负责人", 403);
        owner = assignableStaff(p.owner_id).id;
      }
      insert("courses", { id, ...courseFields(p, true), owner_id: owner, created_at: now() });
      saveCourseInfo(id, p);
      if (p.class_ids) assignClasses(u, id, p.class_ids);
      if (p.teacher_ids !== undefined) setCourseStaff(u, id, { teacher_ids: p.teacher_ids });
      logActivity(u, "course", `创建了课程《${p.name}》`, id);
      audit(u, "courses.create", "course", id, { name: p.name, owner_id: owner });
      return courseCard(u, must("courses", id));
    }),
  "courses.update": (u, p) =>
    tx(() => {
      const c = requireOwner(u, text(p.course_id, "课程"));
      update("courses", c.id, courseFields(p));
      saveCourseInfo(c.id, p);
      setCourseStaff(u, c.id, p);
      if (p.class_ids !== undefined) assignClasses(u, c.id, p.class_ids);
      audit(u, "courses.update", "course", c.id, { name: must("courses", c.id).name });
      return courseCard(u, must("courses", c.id));
    }),
  "courses.archive": (u, p) =>
    tx(() => {
      const c = requireOwner(u, text(p.course_id, "课程"));
      update("courses", c.id, { archived: 1 });
      audit(u, "courses.archive", "course", c.id, { name: c.name });
      return ok();
    }),
  "courses.restore": (u, p) =>
    tx(() => {
      requireStaff(u);
      const c = must("courses", p.course_id, "课程");
      if (u.role !== "admin" && c.owner_id !== u.id) fail("只有课程负责人或管理员可以恢复课程", 403);
      update("courses", c.id, { archived: 0 });
      audit(u, "courses.restore", "course", c.id, { name: c.name });
      return courseCard(u, must("courses", c.id));
    }),
  "courses.assign": (u, p) =>
    tx(() => {
      const c = requireOwner(u, text(p.course_id, "课程"));
      assignClasses(u, c.id, p.class_ids || []);
      audit(u, "courses.assign", "course", c.id, { name: c.name, class_ids: p.class_ids || [] });
      return courseCard(u, must("courses", c.id));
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
      const title = standardChapter(text(p.title, "章节标题", 300));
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
          const renameChapter = (v: any): any => {
            if (Array.isArray(v)) return v.map(renameChapter);
            if (!v || typeof v !== "object") return v;
            const out: Row = {};
            for (const [key, value] of Object.entries(v)) out[key] = renameChapter(value);
            if (typeof out.stem === "string" && out.chapter === existing.title) out.chapter = title;
            return out;
          };
          for (const [table, column] of [["homework", "questions_json"], ["assessments", "questions_json"], ["wrong_questions", "question_json"]]) {
            for (const row of all(`SELECT id,${column} AS value FROM ${table} WHERE course_id=?`, [courseId])) {
              const value = parse<any>(row.value, null);
              if (value == null) continue;
              const next = JSON.stringify(renameChapter(value));
              if (next !== JSON.stringify(value)) run(`UPDATE ${table} SET ${column}=? WHERE id=?`, [next, row.id]);
            }
          }
          run("DELETE FROM platform_meta WHERE key=?", [`preview_guide:${existing.id}`]);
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
  "knowledge.save": (u, p) => tx(() => {
    const courseId = text(p.course_id, "课程");
    courseManage(u, courseId);
    const title = normalizeKnowledge(text(p.title, "知识点名称", 300));
    if (!isValidKnowledge(title))
      fail("请使用规范的知识点名称，例如“数据缓存”；知识点不能是代码、函数名或“本章小结”等通用标题");
    const existing = p.id ? must("knowledge_points", p.id, "知识点") : null;
    if (existing && existing.course_id !== courseId) fail("知识点不属于该课程", 403);
    const chapterId = p.chapter_id !== undefined || !existing
      ? chapterForCourse(courseId, p.chapter_id)
      : existing.chapter_id;
    const duplicate = get(
      "SELECT id FROM knowledge_points WHERE course_id=? AND COALESCE(chapter_id,'')=COALESCE(?,'') AND title=?",
      [courseId, chapterId || null, title],
    );
    if (duplicate && duplicate.id !== existing?.id) fail("该章节已存在同名知识点", 409);
    if (existing) {
      update("knowledge_points", existing.id, {
        title,
        chapter_id: chapterId,
        description: p.description !== undefined ? text(p.description, "知识点说明", 5000, true) : existing.description,
      });
      if (existing.title !== title) {
        const ch = existing.chapter_id ? get("SELECT title FROM chapters WHERE id=?", [existing.chapter_id]) : null;
        if (ch) run("UPDATE questions SET kp=? WHERE course_id=? AND chapter=? AND kp=?", [title, courseId, ch.title, existing.title]);
        else run("UPDATE questions SET kp=? WHERE course_id=? AND kp=?", [title, courseId, existing.title]);
        const rename = (v: any): any => {
          if (Array.isArray(v)) return v.map(rename);
          if (!v || typeof v !== "object") return v;
          const out: Row = {};
          for (const [key, value] of Object.entries(v)) out[key] = rename(value);
          if (typeof out.stem === "string" && out.kp === existing.title && (!ch || out.chapter === ch.title)) out.kp = title;
          return out;
        };
        for (const [table, column, where] of [
          ["homework", "questions_json", "course_id=?"],
          ["assessments", "questions_json", "course_id=?"],
          ["wrong_questions", "question_json", "course_id=?"],
        ]) {
          for (const row of all(`SELECT id,${column} AS value FROM ${table} WHERE ${where}`, [courseId])) {
            const value = parse<any>(row.value, null);
            if (value == null) continue;
            const next = JSON.stringify(rename(value));
            if (next !== JSON.stringify(value)) run(`UPDATE ${table} SET ${column}=? WHERE id=?`, [next, row.id]);
          }
        }
      }
      if (existing.chapter_id) run("DELETE FROM platform_meta WHERE key=?", [`preview_guide:${existing.chapter_id}`]);
      if (chapterId) run("DELETE FROM platform_meta WHERE key=?", [`preview_guide:${chapterId}`]);
      return must("knowledge_points", existing.id);
    }
    return insert("knowledge_points", {
      id: uid("kp"), course_id: courseId, chapter_id: chapterId,
      title, description: text(p.description, "知识点说明", 5000, true),
      sort_order: get("SELECT COALESCE(MAX(sort_order),-1)+1 n FROM knowledge_points WHERE course_id=?", [courseId])!.n,
    });
  }),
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
    u.role === "student"
      ? [u.id]
      : [
          ...classStudents(teachingClasses(u, courseId).map((c) => c.id)).map((s) => s.id),
          ...directCourseStudents(courseId)
            .filter((s) => u.role === "admin" || !s.class_id || teachingClasses(u, courseId).some((c) => c.id === s.class_id))
            .filter(() => u.role === "admin" || get("SELECT owner_id FROM courses WHERE id=?", [courseId])?.owner_id === u.id ||
              Boolean(get("SELECT 1 FROM course_members WHERE course_id=? AND user_id=? AND role='teacher' AND status='approved'", [courseId, u.id])))
            .map((s) => s.id),
        ],
  );
  if (u.role !== "student") {
    for (const r of all("SELECT user_id FROM course_members WHERE course_id=? AND role='student' AND status<>'approved'", [courseId]))
      allowed.delete(r.user_id);
  }
  const own = u.role === "student";
  const attempts = all(
    `SELECT a.assessment_id,a.user_id,a.status,a.released_at,a.grading_json,a.results_json
     FROM attempts a JOIN assessments s ON s.id=a.assessment_id
     WHERE s.course_id=? AND a.status IN ('graded','submitted')${own ? " AND a.user_id=?" : ""}`,
    own ? [courseId, u.id] : [courseId],
  );
  const parsed = new Map<string, Row[]>();
  const assessments = new Map(all("SELECT * FROM assessments WHERE course_id=?", [courseId]).map((a) => [a.id, a]));
  for (const a of attempts) {
    if (!allowed.has(a.user_id)) continue;
    const assessment = assessments.get(a.assessment_id);
    if (!assessment) continue;
    if (u.role === "teacher" && !canSeeTask(u, "assessment", assessment)) continue;
    if (u.role === "student" && !resultVisible(u, "assessment", assessment, a)) continue;
    let qs = parsed.get(assessment.id);
    if (!qs) parsed.set(assessment.id, (qs = parse<Row[]>(assessment.questions_json, [])));
    const grading = parse<Row>(a.grading_json, {});
    const results: Row[] = Array.isArray(grading?.items) ? grading.items : parse<Row[]>(a.results_json, []);
    for (const r of results) {
      if (r.score == null || (r.correct == null && r.source !== "manual")) continue;
      if (r.source === "pending" || r.source === "ai") continue;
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
  const account = must("users", u.id, "用户");
  if (account.status === "disabled") return fail("账号已停用", 403);
  const code = text(codeValue, "邀请码", 40).toUpperCase();
  const c = get("SELECT * FROM classes WHERE upper(invite_code)=?", [code]);
  if (!c) return fail("邀请码无效", 404);
  if (c.archived) return fail("该班级已归档，无法加入");
  const existing = get("SELECT * FROM class_members WHERE class_id=? AND user_id=?", [c.id, u.id]);
  if (existing && ["active", "pending"].includes(existing.status)) return { status: existing.status, class: classView(u, c) };
  if (!hasSeat(c.id, u.id)) return fail(`班级「${c.name}」人数已满`, 409);
  // Newly registered students still need a reviewer before gaining course access.
  const status = c.require_approval || account.status !== "active" ? "pending" : "active";
  if (status === "active") addToClass(c.id, u.id, c.owner_id);
  else {
    run(
      `INSERT INTO class_members(class_id,user_id,status,joined_at) VALUES (?,?, 'pending',?)
       ON CONFLICT(class_id,user_id) DO UPDATE SET status='pending',joined_at=excluded.joined_at`,
      [c.id, u.id, now()],
    );
    notify([c.owner_id], "新的入班申请", `${u.real_name} 申请加入${c.name}`, `/?view=classes&id=${c.id}&tab=pending`);
  }
  audit(u, status === "pending" ? "classes.requestJoin" : "classes.join", "class", c.id, { name: c.name, user_id: u.id });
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

function studentClassTasks(u: User, kind: "homework" | "assessment", classId: string, studentId: string, cids: string[]): Row[] {
  if (!cids.length) return [];
  const table = kind === "homework" ? "homework" : "assessments";
  const links = kind === "homework" ? "homework_classes" : "assessment_classes";
  const column = kind === "homework" ? "homework_id" : "assessment_id";
  return all(
    `SELECT t.* FROM ${table} t
     WHERE t.status<>'draft' AND t.course_id IN (${marks(cids)})
       AND (
         EXISTS(SELECT 1 FROM ${links} l WHERE l.${column}=t.id AND l.class_id=?)
         OR EXISTS(
           SELECT 1 FROM course_members cm
           WHERE cm.course_id=t.course_id AND cm.user_id=? AND cm.role='student'
             AND cm.status='approved' AND (cm.class_id IS NULL OR cm.class_id='')
         )
       )
     ORDER BY t.created_at DESC`,
    [...cids, classId, studentId],
  ).filter((t) => {
    if (kind === "assessment" && (t.kind === "practice" || isSelfAssessment(t))) return false;
    if (u.role === "teacher" && !canSeeTask(u, kind, t)) return false;
    const blocked = get(
      "SELECT 1 FROM course_members WHERE course_id=? AND user_id=? AND role='student' AND status<>'approved'",
      [t.course_id, studentId],
    );
    return !blocked;
  });
}

function studentClassStats(u: User, classId: string, studentId: string): Row {
  const courses = classCourseRows(u, classId);
  const cids = courses.map((c) => c.id);
  if (!cids.length)
    return { homework_submitted: 0, homework_total: 0, homework_graded: 0, avg_score: null, assessment_completed: 0, assessment_total: 0, assessment_avg: null, progress: 0, wrong_count: 0 };
  const hw = studentClassTasks(u, "homework", classId, studentId, cids);
  const scores: number[] = [];
  let submitted = 0, graded = 0;
  for (const h of hw) {
    const s = get("SELECT * FROM submissions WHERE homework_id=? AND user_id=?", [h.id, studentId]);
    if (s && ["submitted", "graded"].includes(s.status)) submitted++;
    if (s?.status === "graded" && s.score != null && (u.role !== "student" || resultVisible(u, "homework", h, s))) {
      graded++;
      scores.push((Number(s.score) / Number(h.max_score || 100)) * 100);
    }
  }
  const assessments = studentClassTasks(u, "assessment", classId, studentId, cids);
  let completed = 0;
  const ascores: number[] = [];
  for (const a of assessments) {
    const t = get("SELECT * FROM attempts WHERE assessment_id=? AND user_id=? ORDER BY started_at DESC LIMIT 1", [a.id, studentId]);
    if (t && t.status !== "in_progress") completed++;
    if (t?.status === "graded" && t.score != null && (u.role !== "student" || resultVisible(u, "assessment", a, t)))
      ascores.push(Number(t.score));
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
  const previous = all("SELECT * FROM class_courses WHERE class_id=?", [classId]);
  for (const cid of wanted) {
    if (previous.some((p) => p.course_id === cid)) continue;
    const c = courseManage(u, cid);
    if (u.role !== "admin" && c.owner_id !== u.id) {
      const coTeacher = get(
        "SELECT 1 FROM course_members WHERE course_id=? AND user_id=? AND role='teacher' AND status='approved'",
        [cid, u.id],
      );
      if (!coTeacher) fail("只有课程负责人或已获批的协同教师可以将该课程加入班级", 403);
    }
  }
  for (const p of previous) {
    if (!wanted.includes(p.course_id)) {
      const c = get("SELECT * FROM courses WHERE id=?", [p.course_id]);
      if (c?.archived) continue;
      if (u.role === "admin" || c?.owner_id === u.id || p.teacher_id === u.id ||
          get("SELECT owner_id FROM classes WHERE id=?", [classId])?.owner_id === u.id)
        unlinkClassCourse(classId, p.course_id, u.id);
    }
  }
  for (const cid of wanted) {
    if (!previous.some((p) => p.course_id === cid)) {
      const c = must("courses", cid, "课程");
      linkClassCourse(classId, cid, u.role === "admin" ? c.owner_id : u.id, u.id);
      notify(classStudents([classId]).map((s) => s.id), "新增课程", `你所在的班级已开设《${c.name}》`, `/?view=course&id=${cid}`);
    }
  }
}

function classFields(p: Row, creating = false): Row {
  const out: Row = {};
  if (creating || p.name !== undefined) out.name = text(p.name, "班级名称", 120);
  for (const key of ["grade", "major", "term", "description"]) {
    if (p[key] !== undefined) out[key] = text(p[key], key, key === "description" ? 3000 : 120, true);
  }
  if (p.academic_year !== undefined && p.academic_year !== "") {
    const year = text(p.academic_year, "学年", 20);
    if (!/^\d{4}(?:[-—–]\d{4})?$/.test(year)) fail("学年格式不正确，例如 2026-2027");
    const term = String(p.term || "").replace(/^\d{4}(?:[-—–]\d{4})?\s*学年\s*/, "");
    out.term = text(`${year} 学年${term}`, "学期", 120, true);
  }
  if (p.capacity !== undefined) {
    const capacity = Number(p.capacity === "" || p.capacity === null ? 0 : p.capacity);
    if (!Number.isInteger(capacity) || capacity < 0 || capacity > 10000) fail("班级容量需为 0 至 10000 的整数，0 表示不限");
    out.capacity = capacity;
  }
  if (p.require_approval !== undefined) out.require_approval = bool(p.require_approval);
  return out;
}

export const classHandlers: Handlers = {
  "classes.list": (u) => accessibleClasses(u).map((c) => classView(u, c)),
  "classes.get": async (u, p) => {
    const c = classAccess(u, text(p.class_id, "班级"));
    const members = all(
      `SELECT us.id,us.username,us.real_name,us.student_no,us.department,us.major,us.grade,us.status AS account_status,m.status,m.joined_at
       FROM class_members m JOIN users us ON us.id=m.user_id
       WHERE m.class_id=? AND us.role='student' ${u.role === "student" ? "AND us.id=?" : ""}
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
      let owner = u.id;
      if (p.owner_id && p.owner_id !== u.id) {
        if (u.role !== "admin") fail("只有管理员可以指定班级负责人", 403);
        owner = assignableStaff(p.owner_id).id;
      }
      insert("classes", { id, ...classFields(p, true), invite_code: inviteCode(), owner_id: owner, created_at: now() });
      if (p.course_ids !== undefined) setClassCourses(u, id, p.course_ids);
      audit(u, "classes.create", "class", id, { name: p.name, owner_id: owner });
      return classView(u, must("classes", id));
    }),
  "classes.update": (u, p) =>
    tx(() => {
      const c = classManage(u, text(p.class_id, "班级"));
      const fields = classFields(p);
      if (fields.capacity && fields.capacity < classCount(c.id))
        fail(`班级现有 ${classCount(c.id)} 名学生，容量不能小于当前人数`);
      if (p.owner_id !== undefined && p.owner_id !== c.owner_id) {
        if (u.role !== "admin") fail("只有管理员可以更改班级负责人", 403);
        fields.owner_id = assignableStaff(p.owner_id).id;
        notify([fields.owner_id], "班级负责人变更", `你已被指定为「${c.name}」的负责人`, `/?view=classes&id=${c.id}`);
      }
      update("classes", c.id, fields);
      if (p.course_ids !== undefined) setClassCourses(u, c.id, p.course_ids);
      audit(u, "classes.update", "class", c.id, { name: fields.name || c.name });
      return classView(u, must("classes", c.id));
    }),
  "classes.archive": (u, p) =>
    tx(() => {
      const c = classManage(u, text(p.class_id, "班级"));
      // Preserve course access while the class itself is archived.
      for (const m of all("SELECT user_id FROM class_members WHERE class_id=? AND status='active'", [c.id]))
        for (const cc of all("SELECT course_id FROM class_courses WHERE class_id=?", [c.id])) {
          const existing = get("SELECT 1 FROM course_members WHERE course_id=? AND user_id=? AND role='student'", [cc.course_id, m.user_id]);
          if (!existing) setCourseMember(cc.course_id, m.user_id, "student", "approved", { class_id: c.id });
        }
      update("classes", c.id, { archived: 1 });
      audit(u, "classes.archive", "class", c.id, { name: c.name });
      return ok();
    }),
  "classes.restore": (u, p) =>
    tx(() => {
      const c = classManage(u, text(p.class_id, "班级"), true);
      update("classes", c.id, { archived: 0 });
      audit(u, "classes.restore", "class", c.id, { name: c.name });
      return classView(u, must("classes", c.id));
    }),
  "classes.delete": (u, p) =>
    tx(() => {
      const c = classManage(u, text(p.class_id, "班级"), true);
      const members = all("SELECT user_id FROM class_members WHERE class_id=?", [c.id]);
      for (const m of members) removeFromClass(c.id, m.user_id, u.id, `班级「${c.name}」已删除`);
      run("DELETE FROM class_members WHERE class_id=?", [c.id]);
      run("DELETE FROM class_courses WHERE class_id=?", [c.id]);
      run("DELETE FROM homework_classes WHERE class_id=?", [c.id]);
      run("DELETE FROM assessment_classes WHERE class_id=?", [c.id]);
      run("DELETE FROM announcements WHERE class_id=?", [c.id]);
      run("UPDATE course_members SET class_id=NULL WHERE class_id=?", [c.id]);
      run("DELETE FROM classes WHERE id=?", [c.id]);
      notify(members.map((m) => m.user_id), "班级已删除", `班级「${c.name}」已被删除`, "/?view=classes");
      audit(u, "classes.delete", "class", c.id, { name: c.name });
      return ok();
    }),
  "classes.join": (u, p) => tx(() => joinClass(u, p.invite_code)),
  "classes.leave": (u, p) => tx(() => {
    if (u.role !== "student") return fail("只有学生可以退出班级", 403);
    const id = text(p.class_id, "班级");
    const m = get("SELECT * FROM class_members WHERE class_id=? AND user_id=?", [id, u.id]);
    if (!m) return fail("你不在该班级中", 403);
    removeFromClass(id, u.id, u.id, "学生主动退出班级");
    audit(u, "classes.leave", "class", id, { user_id: u.id });
    return ok();
  }),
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
        const byId = item.user_id ? get("SELECT * FROM users WHERE id=?", [String(item.user_id)]) : undefined;
        if (item.user_id && !byId) return fail("学生不存在", 404);
        const username = text(byId?.username ?? item.username, "用户名", 64);
        let user = byId || get("SELECT * FROM users WHERE username=?", [username]);
        if (!user && bool(p.match_student_no)) {
          user = get("SELECT * FROM users WHERE student_no=? AND role='student'", [username]);
        }
        if (!user && p.create_missing !== undefined && !bool(p.create_missing))
          return fail(`找不到学生 ${username}`, 404);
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
        const added = addToClass(c.id, user!.id, u.id);
        if (added)
          notify([user!.id], "已加入班级", `你已加入${c.name}`, `/?view=classes&id=${c.id}`);
        results.push({
          id: user!.id, username: user!.username, real_name: user!.real_name, student_no: user!.student_no,
          created, status: added ? "added" : "existing",
          ...(created ? { initial_password: "student123" } : {}),
        });
      }
      audit(u, "classes.addStudents", "class", c.id, {
        name: c.name, user_ids: results.map((r) => r.id), created: results.filter((r) => r.created).length,
      });
      return {
        ok: true, items: results, results,
        created: results.filter((r) => r.created).length,
        added: results.filter((r) => r.status === "added").length,
      };
    }),
  "classes.removeStudent": (u, p) => tx(() => {
    const c = classManage(u, text(p.class_id, "班级"));
    const list = p.user_ids !== undefined ? ids(p.user_ids, "学生列表") : [text(p.user_id, "学生")];
    if (!list.length) return fail("请选择学生");
    for (const id of list) {
      const m = get("SELECT 1 FROM class_members WHERE class_id=? AND user_id=?", [c.id, id]);
      if (!m) continue;
      removeFromClass(c.id, id, u.id, `被移出班级「${c.name}」`);
      notify([id], "已移出班级", `你已被移出「${c.name}」`, "/?view=classes");
      audit(u, "classes.removeStudent", "class", c.id, { name: c.name, user_id: id });
    }
    return ok();
  }),
  "classes.approve": (u, p) =>
    tx(() => {
      const c = classManage(u, text(p.class_id, "班级"));
      const list = p.user_ids !== undefined ? ids(p.user_ids, "学生列表") : [text(p.user_id, "学生")];
      if (!list.length) return fail("请选择学生");
      if (p.approve === undefined) return fail("请选择是否通过申请");
      const approve = bool(p.approve);
      const reason = text(p.reason, "拒绝原因", 500, true);
      if (!approve && !reason) return fail("拒绝时必须填写原因");
      for (const id of list) {
        const m = get("SELECT * FROM class_members WHERE class_id=? AND user_id=?", [c.id, id]);
        if (!m || m.status !== "pending") return fail("没有待审批的入班申请", 404);
        if (approve) addToClass(c.id, id, u.id);
        else run("UPDATE class_members SET status='rejected' WHERE class_id=? AND user_id=?", [c.id, id]);
        notify(
          [id],
          approve ? "入班申请已通过" : "入班申请未通过",
          approve ? `你已加入${c.name}` : `你加入${c.name}的申请未通过。原因：${reason}`,
          approve ? `/?view=classes&id=${c.id}` : "/?view=classes",
        );
        audit(u, approve ? "classes.approve" : "classes.reject", "class", c.id, { name: c.name, user_id: id, reason });
      }
      return { ok: true, status: approve ? "active" : "rejected", count: list.length };
    }),
  "classes.regenerateCode": (u, p) => {
    const c = classManage(u, text(p.class_id, "班级"));
    update("classes", c.id, { invite_code: inviteCode() });
    audit(u, "classes.regenerateCode", "class", c.id, { name: c.name });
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
    const courseNames = new Map(courses.map((co) => [co.id, co.name]));
    const homework = studentClassTasks(u, "homework", c.id, id, cids).map((h) => {
      const sub = get("SELECT * FROM submissions WHERE homework_id=? AND user_id=?", [h.id, id]);
      const draft = sub?.status === "draft";
      return {
        id: h.id, title: h.title, course_id: h.course_id, due_at: h.due_at, max_score: h.max_score,
        course_name: courseNames.get(h.course_id),
        submission_id: draft ? null : sub?.id ?? null,
        status: sub?.status ?? null,
        score: draft ? null : sub?.score ?? null,
        feedback: draft ? "" : sub?.feedback ?? null,
        late: draft ? null : sub?.late ?? null,
        submitted_at: draft ? null : sub?.submitted_at ?? null,
        released_at: sub?.released_at ?? null,
      };
    });
    const assessments = studentClassTasks(u, "assessment", c.id, id, cids).map((a) => {
      const t = get("SELECT * FROM attempts WHERE assessment_id=? AND user_id=? ORDER BY started_at DESC LIMIT 1", [a.id, id]);
      return {
        id: a.id, title: a.title, kind: a.kind, course_id: a.course_id,
        course_name: courseNames.get(a.course_id),
        attempt_id: t?.id ?? null, score: t?.score ?? null, status: t?.status ?? null,
        submitted_at: t?.submitted_at ?? null, released_at: t?.released_at ?? null,
      };
    });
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
