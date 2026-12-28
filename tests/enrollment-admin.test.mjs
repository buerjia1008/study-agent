import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "study-agent-test-"));
process.chdir(root);
process.env.DATA_DIR = temp;
delete process.env.PLATFORM_DB_PATH;
process.env.DISABLE_BACKGROUND_EMBEDDINGS = "1";
process.env.LLM_API_BASE = "";
process.env.EMBEDDING_API_BASE = "";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const original = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (request.startsWith("@/")) request = path.join(root, "src", request.slice(2));
  return original.call(this, request, parent, ...rest);
};
Module._extensions[".ts"] = function (module, filename) {
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      resolveJsonModule: true,
    },
  });
  module._compile(output.outputText, filename);
};

const db = require(path.join(root, "src/lib/core/db.ts"));
const access = require(path.join(root, "src/lib/core/access.ts"));
const { ensureInit } = require(path.join(root, "src/lib/platform/init.ts"));
const { dispatch } = require(path.join(root, "src/lib/platform/rpc.ts"));
ensureInit();

const teacher = access.userById("u_teacher");
const student = access.userById("u_student");
const call = (u, action, params = {}) => dispatch(u, action, params);
const idOf = (v) => v.id || v.class?.id || v.homework?.id;

after(() => {
  try { db.getDb().close(); } catch {}
  fs.rmSync(temp, { recursive: true, force: true });
});



const admin = access.userById("u_admin");
const login = require(path.join(root, "src/app/api/auth/login/route.ts"));
const register = require(path.join(root, "src/app/api/auth/register/route.ts"));
const post = (url, data) => new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
const sessionReq = (id) => new Request("http://localhost/", { headers: { cookie: `${access.COOKIE}=${encodeURIComponent(access.signSession(id))}` } });
const fresh = (u) => access.userById(u.id);
const studentData = (n, extra = {}) => ({
  role: "student", username: `newstudent${n}`, password: "password123", confirm_password: "password123",
  real_name: `测试学生${n}`, student_no: `2026100${n}`, department: "信息与管理学院", major: "数据科学",
  grade: "2026", student_category: "本科生", class_name: "一班", phone: `1380000000${n}`,
  email: `new${n}@example.edu`, course_ids: ["dav"], ...extra,
});

test("demo login and registration approval workflow", async () => {
  for (const name of ["student", "teacher", "admin"]) {
    const r = await login.POST(post("http://localhost/api/auth/login", { username: name, password: `${name}123` }));
    assert.equal(r.status, 200);
  }
  const catalog = await (await register.GET()).json();
  assert.ok(catalog.courses.length);
  assert.ok(!JSON.stringify(catalog).includes("invite_code"));

  const badAdmin = await register.POST(post("http://localhost/api/auth/register", studentData(1, { role: "admin" })));
  assert.equal(badAdmin.status, 403);
  const mismatch = await register.POST(post("http://localhost/api/auth/register", studentData(1, { confirm_password: "different" })));
  assert.equal(mismatch.status, 400);

  const r = await register.POST(post("http://localhost/api/auth/register", studentData(1, { courses: [{ course_id: "dav", class_id: "class_2" }] })));
  assert.equal(r.status, 200, await r.clone().text());
  const s = (await r.json()).user;
  assert.equal(s.status, "pending");
  assert.ok(access.userFromRequest(sessionReq(s.id)));
  await assert.rejects(call(s, "courses.create", { name: "x" }));
  assert.equal((await call(s, "courses.list")).length, 0);
  const cat = await call(s, "enrollment.catalog", { page_size: 2 });
  assert.equal(cat.items.length, 2);
  assert.equal(cat.items[0].owner_id, undefined);

  await assert.rejects(call(s, "enrollment.review", { course_id: "dav", user_id: s.id, decision: "approve" }));
  await assert.rejects(call(teacher, "enrollment.review", { course_id: "dav", user_id: s.id, decision: "reject" }));
  await call(teacher, "enrollment.review", { course_id: "dav", user_id: s.id, decision: "reject", reason: "资料需补充" });
  assert.equal((await call(s, "enrollment.mine")).items[0].reject_reason, "资料需补充");
  await call(s, "enrollment.apply", { course_id: "dav", class_id: "class_2" });
  await call(s, "enrollment.cancel", { course_id: "dav" });
  await call(s, "enrollment.apply", { course_id: "dav", class_id: "class_2" });
  await call(s, "enrollment.apply", { course_id: "prob" });
  const batch = await call(teacher, "enrollment.batchReview", {
    items: [{ course_id: "dav", user_id: s.id }, { course_id: "prob", user_id: s.id }], decision: "approve",
  });
  assert.equal(batch.count, 2);
  assert.equal(fresh(s).status, "active");
  assert.equal(db.get("SELECT status FROM class_members WHERE class_id='class_2' AND user_id=?", [s.id]).status, "active");
  assert.equal((await call(s, "courses.list")).length, 2);

  await call(s, "enrollment.withdraw", { course_id: "dav" });
  assert.ok(!(await call(s, "courses.list")).some((c) => c.id === "dav"));
  assert.ok((await call(s, "courses.list")).some((c) => c.id === "prob"));
  await call(s, "enrollment.apply", { course_id: "dav" });
  await call(admin, "enrollment.review", { course_id: "dav", user_id: s.id, decision: "approve", direct: true });
  assert.ok((await call(s, "courses.list")).some((c) => c.id === "dav"));
  const h = await call(s, "enrollment.history", { course_id: "dav" });
  assert.ok(h.total >= 8);

  const tr = await register.POST(post("http://localhost/api/auth/register", {
    role: "teacher", username: "newteacher", password: "password123", confirm_password: "password123",
    real_name: "新教师", student_no: "T90001", department: "信息与管理学院", title: "讲师",
    email: "newteacher@example.edu", teach_course_ids: ["dav"],
  }));
  assert.equal(tr.status, 200, await tr.clone().text());
  const t = (await tr.json()).user;
  await assert.rejects(call(t, "courses.create", { name: "未审核课程" }));
  await assert.rejects(call(teacher, "enrollment.review", { course_id: "dav", user_id: t.id, role: "teacher", decision: "approve" }));
  await call(admin, "enrollment.review", { course_id: "dav", user_id: t.id, role: "teacher", decision: "approve" });
  assert.equal(fresh(t).status, "active");
  assert.ok((await call(t, "courses.list")).some((c) => c.id === "dav"));
  const own = await call(t, "courses.create", { name: "新教师课程", term: "2026秋季", objectives: "掌握基础" });
  assert.equal(own.owner_id, t.id);
});

test("course and class management, capacity and transfers", async () => {
  const a = await call(teacher, "classes.create", { name: "容量班", capacity: 1, course_ids: ["dav", "prob"], academic_year: "2026-2027", term: "第一学期" });
  const b = await call(teacher, "classes.create", { name: "目标班", capacity: 3, course_ids: ["dav"], require_approval: true });
  const s2 = db.get("SELECT id FROM users WHERE username='newstudent1'");
  await call(teacher, "classes.addStudents", { class_id: a.id, students: [{ user_id: s2.id }], create_missing: false });
  await assert.rejects(call(student, "classes.join", { invite_code: a.invite_code }), /人数已满/);
  await assert.rejects(call(teacher, "classes.update", { class_id: a.id, capacity: -1 }));

  const joined = await call(student, "classes.join", { invite_code: b.invite_code });
  assert.equal(joined.status, "pending");
  await assert.rejects(call(teacher, "classes.approve", { class_id: b.id, user_id: student.id, approve: false }));
  await call(teacher, "classes.approve", { class_id: b.id, user_id: student.id, approve: false, reason: "班级不符" });
  await call(student, "classes.join", { invite_code: b.invite_code });
  await call(teacher, "classes.approve", { class_id: b.id, user_id: student.id, approve: true });

  await call(teacher, "enrollment.transfer", { class_id: a.id, target_class_id: b.id, user_ids: [s2.id] });
  assert.equal(db.get("SELECT * FROM class_members WHERE class_id=? AND user_id=?", [a.id, s2.id]), undefined);
  assert.equal(db.get("SELECT status FROM class_members WHERE class_id=? AND user_id=?", [b.id, s2.id]).status, "active");

  const regenerated = await call(teacher, "classes.regenerateCode", { class_id: b.id });
  assert.notEqual(regenerated.invite_code, b.invite_code);
  await call(teacher, "classes.archive", { class_id: a.id });
  await call(teacher, "classes.restore", { class_id: a.id });
  await call(teacher, "classes.delete", { class_id: a.id });

  const c = await call(admin, "courses.create", { name: "管理员课程", owner_id: teacher.id, course_type: "elective", hours: 48 });
  assert.equal(c.owner_id, teacher.id);
  assert.equal(c.enrollment, "elective");
  await call(admin, "courses.update", { course_id: c.id, enrollment_open: false });
  await assert.rejects(call(student, "enrollment.apply", { course_id: c.id }), /未开放/);
  await call(teacher, "courses.archive", { course_id: c.id });
  assert.ok((await call(teacher, "enrollment.archived")).courses.some((x) => x.id === c.id));
  await call(teacher, "courses.restore", { course_id: c.id });
  await call(admin, "admin.setCourseTeachers", {
    course_id: c.id, teacher_ids: [db.get("SELECT id FROM users WHERE username='newteacher'").id],
  });
});

test("admin user lifecycle, import export and protection", async () => {
  await assert.rejects(call(teacher, "admin.listUsers"));
  await assert.rejects(call(admin, "admin.deleteUser", { user_id: admin.id }));
  await assert.rejects(call(admin, "admin.setUserStatus", { user_id: admin.id, status: "disabled" }));
  await assert.rejects(call(admin, "admin.changeRole", { user_id: admin.id, role: "student" }));

  const u = await call(admin, "admin.createUser", { username: "managed", real_name: "受管用户", password: "password123", role: "student" });
  const old = sessionReq(u.id);
  assert.ok(access.userFromRequest(old));
  await call(admin, "admin.setUserStatus", { user_id: u.id, status: "disabled" });
  assert.equal(access.userFromRequest(old), null);
  const denied = await login.POST(post("http://localhost/api/auth/login", { username: "managed", password: "password123" }));
  assert.equal(denied.status, 403);
  await call(admin, "admin.setUserStatus", { user_id: u.id, status: "active" });
  assert.equal(access.userFromRequest(old), null);

  const s1 = sessionReq(u.id);
  const reset = await call(admin, "admin.resetPassword", { user_id: u.id });
  assert.ok(reset.password);
  assert.equal(access.userFromRequest(s1), null);

  await call(admin, "admin.setMembership", { user_id: u.id, operation: "add", course_id: "dav" });
  await call(admin, "admin.setMembership", { user_id: u.id, operation: "add", class_id: "class_1" });
  let detail = await call(admin, "admin.getUser", { user_id: u.id });
  assert.ok(detail.courses.some((c) => c.id === "dav" && c.status === "approved"));
  assert.ok(detail.classes.some((c) => c.id === "class_1"));

  const s2 = sessionReq(u.id);
  await call(admin, "admin.updateUser", { user_id: u.id, role: "teacher", department: "教务处" });
  assert.equal(access.userFromRequest(s2), null);
  detail = await call(admin, "admin.getUser", { user_id: u.id });
  assert.equal(detail.user.role, "teacher");
  assert.equal(detail.classes.length, 0);

  const owned = await call(fresh(u), "courses.create", { name: "待交接课程" });
  await call(admin, "admin.deleteUser", { user_id: u.id, transfer_to: teacher.id });
  assert.equal(access.userById(u.id), undefined);
  assert.equal(db.get("SELECT owner_id FROM courses WHERE id=?", [owned.id]).owner_id, teacher.id);

  const csv = "用户名,姓名,角色,学号或工号\r\nimport1,导入一,学生,20262001\r\nimport2,导入二,教师,T20262002\r\n";
  const dry = await call(admin, "admin.importUsers", { csv, default_password: "password123", dry_run: true });
  assert.equal(dry.valid, 2);
  assert.equal(db.get("SELECT id FROM users WHERE username='import1'"), undefined);
  const imported = await call(admin, "admin.importUsers", { csv, default_password: "password123" });
  assert.equal(imported.created, 2);
  const exported = await call(admin, "admin.exportUsers", { query: "import" });
  assert.equal(exported.count, 2);
  assert.ok(!exported.csv.includes("password"));

  const list = await call(admin, "admin.listUsers", { query: "import", sort: "username", order: "desc", page_size: 1 });
  assert.equal(list.total, 2);
  assert.equal(list.items[0].username, "import2");

  const importedStudent = db.get("SELECT id FROM users WHERE username='import1'");
  await assert.rejects(call(fresh(importedStudent), "session.profile", { role: "admin" }));
  await assert.rejects(call(fresh(importedStudent), "session.profile", { student_no: "changed" }));
  const profile = await call(fresh(importedStudent), "session.profile", { phone: "13900000000" });
  assert.equal(profile.user.phone, "13900000000");
  const before = sessionReq(importedStudent.id);
  await call(fresh(importedStudent), "session.password", { old_password: "password123", new_password: "password456" });
  assert.equal(access.userFromRequest(before), null);

  await call(admin, "admin.deleteUser", { user_id: importedStudent.id });
  const logs = await call(admin, "admin.auditLogs", { query: "admin.deleteUser", page_size: 1 });
  assert.equal(logs.items.length, 1);
  assert.ok(logs.total >= 2);
  assert.ok((await call(admin, "admin.listCourses")).total > 0);
  assert.ok((await call(admin, "admin.listClasses")).total > 0);
});
