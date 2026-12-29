// Populate an isolated database with synthetic classes, students and their records.
import { createHmac, randomBytes } from "node:crypto";

export function populate(db, access, students = 600, perClass = 50) {
  const password = randomBytes(8).toString("hex");
  const hash = access.hashPassword(password);
  const at = new Date().toISOString();
  const cc = db.all("SELECT * FROM class_courses WHERE class_id=(SELECT class_id FROM class_courses GROUP BY class_id ORDER BY COUNT(*) DESC, class_id LIMIT 1) ORDER BY course_id");
  const src = cc[0].class_id;
  const proto = db.get("SELECT user_id FROM submissions ORDER BY (user_id='u_student') DESC LIMIT 1")?.user_id;
  const rows = t => db.all(`SELECT * FROM ${t} WHERE user_id=? ORDER BY rowid`, [proto]);
  const templates = ["submissions", "attempts", "wrong_questions", "reading", "activity", "notifications"].map(t => [t, rows(t)]);
  const hws = db.all("SELECT homework_id FROM homework_classes WHERE class_id=? ORDER BY homework_id", [src]);
  const asm = db.all("SELECT assessment_id FROM assessment_classes WHERE class_id=?", [src]);
  const users = [];
  const note = "压测环境中的示例学习笔记。".repeat(20);
  db.tx(() => {
    let cls;
    for (let i = 0; i < students; i++) {
      if (i % perClass === 0) {
        cls = `bc_${i / perClass}`;
        db.insert("classes", { id: cls, name: `压测班级 ${i / perClass + 1}`, invite_code: `BENCH${i}`, owner_id: cc[0].teacher_id, created_at: at });
        for (const c of cc) db.insert("class_courses", { ...c, class_id: cls });
        for (const h of hws) db.insert("homework_classes", { homework_id: h.homework_id, class_id: cls });
        for (const a of asm) db.insert("assessment_classes", { assessment_id: a.assessment_id, class_id: cls });
      }
      const id = `bu_${i}`;
      db.insert("users", { id, username: `bench${i}`, password_hash: hash, real_name: `压测学生${i}`, role: "student", student_no: `9${String(i).padStart(7, "0")}`, created_at: at });
      db.insert("class_members", { class_id: cls, user_id: id, status: "active", joined_at: at });
      for (const [t, list] of templates) list.forEach((r, k) => db.insert(t, { ...r, ...(r.id ? { id: `b${i}_${k}` } : {}), user_id: id }));
      for (let k = 0; k < 5; k++) db.insert("notes", { id: `bn${i}_${k}`, user_id: id, course_id: cc[0].course_id, title: `笔记${k}`, content: note, created_at: at, updated_at: at });
      for (let k = 0; k < 2; k++) db.insert("events", { id: `be${i}_${k}`, user_id: id, title: `日程${k}`, start_at: at, created_at: at });
      users.push({ id, username: `bench${i}` });
    }
  });
  const count = t => db.get(`SELECT COUNT(*) n FROM ${t}`).n;
  return {
    users, password, teacher: cc[0].teacher_id, courses: cc.map(c => c.course_id), homework: hws.map(h => h.homework_id).filter(id => { const h = db.get("SELECT * FROM homework WHERE id=?", [id]); return h.status === "published" && (!h.start_at || h.start_at <= at); }),
    files: db.all("SELECT id FROM files WHERE course_id=? AND kind='course' AND visibility='course' ORDER BY id LIMIT 10", [cc[0].course_id]).map(f => f.id),
    scale: { students, classes: Math.ceil(students / perClass), submissions: count("submissions"), attempts: count("attempts"), wrong_questions: count("wrong_questions"), notes: count("notes"), questions: count("questions"), chunks: count("chunks") },
  };
}

export function cookieFor(userId, secret) {
  const p = `${userId}.${Date.now()}`;
  return `study_agent_session=${p}.${createHmac("sha256", secret).update(p).digest("hex")}`;
}

/** Weighted mix of typical requests. */
export function workload(pop) {
  const c = pop.courses[0];
  const S = (w, action, p = {}) => ({ w, role: "student", action, p });
  const T = (w, action, p = {}) => ({ w, role: "teacher", action, p });
  const list = [
    S(12, "session.me"), S(10, "dashboard.get"), S(8, "courses.list"), S(8, "homework.list"), S(8, "assessments.list"),
    S(6, "courses.get", { course_id: c }), S(6, "questions.list", i => ({ course_id: c, page: 1 + (i % 3), pageSize: 20 })),
    S(5, "notifications.list"), S(4, "wrong.list"), S(4, "analytics.get", { course_id: c }), S(4, "notes.list"), S(3, "events.list"),
    S(3, "announcements.list"), S(3, "discussions.list", { course_id: c }), S(3, "files.list", { course_id: c }), S(3, "grades.list"),
    S(3, "knowledge.graph", { course_id: c }),
    S(5, "notes.save", (i, u) => ({ id: `bn${u.slice(3)}_0`, title: "更新笔记", content: `第 ${i} 次更新` })),
    ...(pop.files.length ? [S(4, "files.progress", i => ({ id: pop.files[i % pop.files.length], page: 2 }))] : []),
    ...(pop.homework.length ? [S(4, "homework.get", i => ({ id: pop.homework[i % pop.homework.length] }))] : []),
    T(1, "dashboard.get"), T(1, "homework.list"), T(1, "analytics.get", { course_id: c }), T(1, "grades.list", { course_id: c }), T(1, "classes.list"),
  ];
  const total = list.reduce((a, x) => a + x.w, 0);
  return {
    list,
    params: (x, i, u) => (typeof x.p === "function" ? x.p(i, u) : x.p),
    pick: rand => { let r = rand() * total; for (const x of list) if ((r -= x.w) < 0) return x; return list[0]; },
  };
}
