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

const qs = [
  { id: "t_single", type: "single", stem: "独立测试单选", options: { A: "甲", B: "乙" }, answer: "A", explanation: "秘密解析单选", points: 2 },
  { id: "t_multi", type: "multi", stem: "独立测试多选", options: { A: "甲", B: "乙", C: "丙" }, answer: "A,C", points: 2 },
  { id: "t_judge", type: "judge", stem: "独立测试判断", options: {}, answer: "正确", points: 2 },
  { id: "t_fill", type: "fill", stem: "独立测试填空", options: {}, answer: "0.5", accepted_answers: ["二分之一"], points: 2 },
  { id: "t_essay", type: "essay", stem: "独立测试简答", options: {}, answer: "参考论述内容", points: 2 },
  { id: "t_manual", type: "essay", stem: "独立测试人工", options: {}, answer: "人工参考内容", points: 2, manual_only: true },
];
const answers = { t_single: "A", t_multi: "C,A", t_judge: "TRUE", t_fill: "１／２", t_essay: "学生论述", t_manual: "人工回答" };

test("seeded historical grades are released consistently", async () => {
  const graded = db.all("SELECT * FROM submissions WHERE status='graded'");
  assert.ok(graded.length);
  for (const s of graded) assert.ok(s.reviewed_at && s.released_at);
  const pending = db.all("SELECT * FROM submissions WHERE status='submitted'");
  for (const s of pending) assert.ok(!s.released_at);
});

test("homework grading, review, release, correction, return and appeal", async () => {
  const h = await call(teacher, "homework.save", {
    course_id: "dav", title: "完整批阅流程", class_ids: ["class_1"], questions: qs, max_score: 12,
    auto_grade: true, publish: true,
  });
  const id = idOf(h);
  const sub = await call(student, "homework.submit", { id, answers });
  assert.equal(sub.score, null);
  assert.deepEqual(sub.results, []);
  const ref = { task_type: "homework", record_id: sub.id };
  let d = await call(teacher, "grading.get", ref);
  assert.deepEqual(d.grading.items.slice(0, 4).map(x => x.correct), [true, true, true, true]);
  assert.equal(d.grading.items[4].score, null);

  await assert.rejects(call(teacher, "grading.review", ref));
  await assert.rejects(call(teacher, "grading.release", ref));
  await assert.rejects(call(student, "grading.ai", ref));
  const ai = await call(teacher, "grading.ai", ref);
  assert.equal(ai.ok, false);

  const originalFetch = global.fetch;
  process.env.LLM_API_BASE = "http://127.0.0.1:1";
  process.env.LLM_MODEL = "mock";
  global.fetch = async () => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ items: [{ question_id: "t_essay", score: 1, analysis: "AI秘密分析" }], feedback: "参考" }) } }],
  }), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const r = await call(teacher, "grading.ai", ref);
    assert.equal(r.ok, true);
    assert.equal(r.items.length, 1);
  } finally {
    global.fetch = originalFetch;
    process.env.LLM_API_BASE = "";
    process.env.LLM_MODEL = "";
  }
  d = await call(teacher, "grading.get", ref);
  assert.equal(d.grading.items[4].score, null);

  await call(teacher, "grading.review", {
    ...ref, item_scores: [
      { question_id: "t_essay", score: 1, adopt_ai: true },
      { question_id: "t_manual", score: 2 },
      { question_id: "t_single", score: 1 },
    ], feedback: "秘密教师评语",
  });
  d = await call(teacher, "grading.get", ref);
  assert.equal(d.state, "reviewed");
  assert.equal(d.score, 10);

  const hidden = [
    await call(student, "homework.get", { id }),
    await call(student, "homework.list"),
    await call(student, "dashboard.get"),
    await call(student, "grades.list", { task_id: id }),
    await call(student, "grades.export", { task_id: id }),
    await call(student, "grading.get", ref),
  ];
  const serialized = JSON.stringify(hidden);
  assert.ok(!serialized.includes("秘密解析单选"));
  assert.ok(!serialized.includes("秘密教师评语"));
  assert.ok(!serialized.includes("AI秘密分析"));
  assert.equal((await call(student, "grades.list", { task_id: id })).items[0].score, null);

  await call(teacher, "grading.release", ref);
  let view = await call(student, "homework.get", { id });
  assert.equal(view.submission.score, 10);
  assert.equal(view.questions[0].answer, "A");
  assert.ok(!JSON.stringify(view).includes("AI秘密分析"));
  let wrong = await call(student, "wrong.list", { course_id: "dav" });
  assert.ok(wrong.some(w => w.question.id === "t_essay"));

  const appeal = await call(student, "appeals.create", { ...ref, question_id: "t_essay", content: "请复核" });
  await call(teacher, "appeals.resolve", { id: appeal.id, status: "accepted", response: "已复核" });

  await call(teacher, "grading.correct", {
    task_type: "homework", task_id: id, question_id: "t_multi", answer: "A,B", preserve_manual: true,
  });
  d = await call(teacher, "grading.get", ref);
  assert.equal(d.state, "pending_review");
  assert.equal(d.score, 8);
  assert.equal(d.grading.items[0].score, 1);
  view = await call(student, "homework.get", { id });
  assert.equal(view.submission.score, null);
  wrong = await call(student, "wrong.list", { course_id: "dav" });
  assert.ok(!wrong.some(w => w.question.id === "t_essay"));

  await call(teacher, "grading.correct", {
    task_type: "homework", task_id: id, question_id: "t_single", answer: "A", preserve_manual: false,
  });
  d = await call(teacher, "grading.get", ref);
  assert.equal(d.grading.items[0].score, 2);

  await call(teacher, "grading.review", ref);
  await call(teacher, "grading.release", ref);
  await call(teacher, "grading.withdraw", ref);
  assert.equal((await call(student, "homework.get", { id })).submission.score, null);
  await call(teacher, "grading.return", { ...ref, feedback: "请补充论述" });
  view = await call(student, "homework.get", { id });
  assert.equal(view.submission.status, "returned");
  assert.equal(view.submission.feedback, "请补充论述");
  await call(student, "homework.submit", { id, answers: { t_essay: "补充后的论述" } });
  assert.equal((await call(teacher, "grading.get", ref)).state, "pending_review");
});

test("manual mode, delayed start, formal assessments and self practice", async () => {
  const future = new Date(Date.now() + 86400000).toISOString();
  const h = await call(teacher, "homework.save", {
    course_id: "dav", title: "手动批阅", class_ids: ["class_1"], questions: qs.slice(0, 2),
    auto_grade: false, start_at: future, publish: true,
  });
  const id = idOf(h);
  assert.equal((await call(student, "homework.get", { id })).questions.length, 0);
  await assert.rejects(call(student, "homework.submit", { id, answers }));
  db.run("UPDATE homework SET start_at=NULL WHERE id=?", [id]);
  const sub = await call(student, "homework.submit", { id, answers });
  const ref = { task_type: "homework", record_id: sub.id };
  let d = await call(teacher, "grading.get", ref);
  assert.ok(d.grading.items.every(i => i.score === null));
  await call(teacher, "grading.auto", ref);
  d = await call(teacher, "grading.get", ref);
  assert.ok(d.grading.items.every(i => i.correct === true));
  await call(teacher, "tasks.extend", { task_type: "homework", id, due_at: future });
  await call(teacher, "tasks.duplicate", { task_type: "homework", id });

  const a = await call(teacher, "assessments.save", {
    course_id: "dav", title: "正式测评流程", kind: "post", questions: qs.slice(0, 2),
  });
  await call(teacher, "assessments.publish", { id: a.id, class_ids: ["class_1"] });
  const at = await call(student, "assessments.start", { id: a.id });
  const result = await call(student, "assessments.submit", { id: a.id, attempt_id: at.id, answers: { t_single: "B", t_multi: "A,C" } });
  assert.equal(result.score, null);
  const ar = { task_type: "assessment", record_id: at.id };
  await call(teacher, "grading.review", { items: [ar] });
  await call(teacher, "grading.release", { items: [ar] });
  assert.equal((await call(student, "assessments.get", { id: a.id })).attempt.score, 50);
  await call(teacher, "grading.return", { ...ar, feedback: "请重新检查" });
  const again = await call(student, "assessments.start", { id: a.id });
  assert.equal(again.id, at.id);
  await call(student, "assessments.submit", { id: a.id, attempt_id: at.id, answers: { t_single: "A" } });

  const p = await call(student, "assessments.generate", { course_id: "dav", kind: "practice", count: 2, types: ["single"] });
  const pt = await call(student, "assessments.start", { id: p.id });
  const pr = await call(student, "assessments.submit", { id: p.id, attempt_id: pt.id, answers: {} });
  assert.equal(pr.score, 0);
  assert.equal(pr.results.length, 2);
});

test("question bank pagination, filters, batch, import and export", async () => {
  await assert.rejects(call(teacher, "questions.save", {
    course_id: "dav", type: "fill", stem: "无效知识点", answer: "1", kp: "@st.cache_resource",
  }));
  const imported = await call(teacher, "questions.import", {
    course_id: "dav", status: "public",
    items: Array.from({ length: 5 }, (_, i) => ({
      type: "fill", stem: `分页测试题目${i}`, answer: String(i), accepted_answers: [`答案${i}`],
      explanation: "独特解析词", tags: ["测试标签"], kp: "测试知识点", points: 3,
    })),
  });
  assert.equal(imported.count, 5);
  let list = await call(teacher, "questions.list", { course_id: "dav", tag: "测试标签", source: "import", page: 99, pageSize: 2 });
  assert.equal(list.total, 5);
  assert.equal(list.page, 3);
  assert.equal(list.totalPages, 3);
  assert.equal(list.items.length, 1);
  list = await call(teacher, "questions.list", { course_id: "dav", query: "独特解析词" });
  assert.equal(list.total, 5);
  list = await call(student, "questions.list", { course_id: "dav", query: "独特解析词" });
  assert.equal(list.total, 0);

  const h = await call(teacher, "homework.save", {
    course_id: "dav", title: "题库锁定测试", class_ids: ["class_1"], question_ids: [imported.ids[0]], publish: true,
  });
  assert.ok(idOf(h));
  list = await call(student, "questions.list", { course_id: "dav", tag: "测试标签" });
  assert.equal(list.total, 4);
  assert.ok(list.items.every(q => q.answer === undefined && q.accepted_answers === undefined));

  await call(teacher, "questions.batch", { ids: imported.ids, operation: "difficulty", difficulty: 3 });
  await call(teacher, "questions.batch", { ids: imported.ids, operation: "classify", tags: ["新标签"], tag_mode: "add" });
  const copy = await call(teacher, "questions.duplicate", { id: imported.ids[0] });
  assert.equal(copy.count, 1);
  const csv = await call(teacher, "questions.export", { course_id: "dav", ids: imported.ids, format: "csv" });
  assert.equal(csv.count, 5);
  const preview = await call(teacher, "questions.import", { course_id: "dav", format: "csv", content: csv.content, preview: true });
  assert.equal(preview.duplicates, 5);
  await assert.rejects(call(student, "questions.export", { course_id: "dav" }));
  await call(teacher, "questions.batch", { ids: [...imported.ids, copy.item.id], operation: "delete" });
});

test("directly enrolled students receive course tasks", async () => {
  const c = await call(teacher, "courses.create", { name: "直属课程测试" });
  const at = new Date().toISOString();
  db.run("INSERT INTO course_members(course_id,user_id,role,status,created_at,updated_at) VALUES (?,?, 'student','approved',?,?)", [c.id, student.id, at, at]);
  const h = await call(teacher, "homework.save", { course_id: c.id, title: "直属学生作业", class_ids: [], publish: true });
  const id = idOf(h);
  const sub = await call(student, "homework.submit", { id, content: "直属学生答案" });
  const d = await call(teacher, "homework.get", { id });
  assert.equal(d.submissions.length, 1);
  await call(teacher, "homework.grade", { submission_id: sub.id, score: 88, feedback: "良好" });
  await call(teacher, "grading.release", { submission_id: sub.id });
  assert.equal((await call(student, "homework.get", { id })).submission.score, 88);
  const an = await call(teacher, "analytics.get", { course_id: c.id });
  assert.equal(an.summary.homework_avg, 88);
});
