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

test("public demo initializes courses and supports importing another course", async () => {
  const courses = await call(student, "courses.list");
  assert.equal(courses.length, 3);
  const packs = await call(teacher, "courses.packs");
  const pack = packs.find((p) => !p.imported);
  assert.ok(pack);
  await assert.rejects(call(student, "courses.import", { pack_id: pack.id }));
  const classes = await call(student, "classes.list");
  const imported = await call(teacher, "courses.import", { pack_id: pack.id, class_ids: [classes[0].id] });
  const updated = await call(student, "courses.list");
  assert.ok(updated.some((c) => c.id === imported.id));
});

test("teacher assigns homework, student submits, teacher returns and grades", async () => {
  const cls = await call(teacher, "classes.create", { name: "测试班级", course_ids: ["dav"] });
  const classId = idOf(cls);
  const detail = await call(teacher, "classes.get", { class_id: classId });
  await call(student, "classes.join", { invite_code: detail.class.invite_code });

  const hw = await call(teacher, "homework.save", {
    course_id: "dav", title: "测试作业", description: "完成分析",
    class_ids: [classId], due_at: new Date(Date.now() + 86400000).toISOString(),
  });
  const id = idOf(hw);
  assert.ok(!(await call(student, "homework.list")).some((h) => h.id === id));
  await call(teacher, "homework.publish", { id });
  assert.ok((await call(student, "homework.list")).some((h) => h.id === id));

  await call(student, "homework.submit", { id, content: "草稿", draft: true });
  await call(student, "homework.submit", { id, content: "我的答案" });
  const sub = (await call(teacher, "homework.get", { id })).submissions.find((s) => s.user_id === student.id);
  assert.ok(sub);
  await assert.rejects(call(student, "homework.grade", { submission_id: sub.id, score: 100 }));
  await call(teacher, "homework.grade", { submission_id: sub.id, score: 50, feedback: "补充说明", return: true });
  await call(student, "homework.submit", { id, content: "补充后的答案" });
  await call(teacher, "homework.grade", { submission_id: sub.id, score: 90, feedback: "完成" });
  const reviewed = await call(student, "homework.get", { id });
  assert.equal(reviewed.submission.score, null);
  await call(teacher, "grading.release", { submission_id: sub.id });
  const result = await call(student, "homework.get", { id });
  assert.equal(result.submission.score, 90);
});

test("assessment answers stay hidden until release and mistakes then enter review", async () => {
  const classes = await call(student, "classes.list");
  const a = await call(teacher, "assessments.generate", {
    course_id: "dav", kind: "ability", count: 3, types: ["single"], source: "bank",
  });
  await call(teacher, "assessments.publish", { id: a.id, class_ids: classes.map((c) => c.id).filter((id) =>
    db.get("SELECT 1 AS ok FROM class_courses WHERE class_id=? AND course_id='dav'", [id])) });
  const hidden = await call(student, "assessments.get", { id: a.id });
  assert.ok(hidden.questions.length > 0);
  for (const q of hidden.questions) {
    assert.ok(!q.answer);
    assert.ok(!q.explanation);
  }
  const attempt = await call(student, "assessments.start", { id: a.id });
  const full = await call(teacher, "assessments.get", { id: a.id });
  const answers = Object.fromEntries(full.questions.map((q) => {
    const wrong = Object.keys(q.options).find((k) => k !== q.answer);
    return [q.id, wrong || ""];
  }));
  const previous = await call(student, "wrong.list", { course_id: "dav" });
  const result = await call(student, "assessments.submit", { id: a.id, attempt_id: attempt.id, answers });
  assert.equal(result.score, null);
  const before = await call(student, "wrong.list", { course_id: "dav" });
  const ids = new Set(full.questions.map((q) => q.id));
  const previousIds = new Set(previous.map((w) => w.id));
  assert.ok(!before.some((w) => ids.has(w.question?.id) && !previousIds.has(w.id)));
  assert.deepEqual(
    before.map((w) => [w.id, w.wrong_count]).sort(),
    previous.map((w) => [w.id, w.wrong_count]).sort(),
  );
  await call(teacher, "grading.review", { attempt_id: attempt.id });
  await call(teacher, "grading.release", { attempt_id: attempt.id });
  const released = await call(student, "assessments.get", { id: a.id, attempt_id: attempt.id });
  assert.equal(released.attempt.score, 0);
  const wrong = await call(student, "wrong.list", { course_id: "dav" });
  assert.ok(wrong.length > 0);
});

test("retrieval falls back to keyword search and respects course permissions", async () => {
  const result = await call(student, "search.query", { query: "数据分析", course_id: "dav" });
  assert.equal(result.mode, "bm25");
  assert.ok(result.hits.length > 0);
  const privateCourse = await call(teacher, "courses.create", { name: "未开放课程" });
  await assert.rejects(call(student, "search.query", { query: "数据", course_id: privateCourse.id }));
});
