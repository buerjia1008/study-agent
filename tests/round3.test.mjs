import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "study-agent-round3-"));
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
const calc = require(path.join(root, "src/lib/agent/calculator.ts"));
const { ensureInit } = require(path.join(root, "src/lib/platform/init.ts"));
const { dispatch } = require(path.join(root, "src/lib/platform/rpc.ts"));
ensureInit();

const teacher = access.userById("u_teacher");
const student = access.userById("u_student");
const admin = access.userById("u_admin");

after(() => {
  try { db.getDb().close(); } catch {}
  fs.rmSync(temp, { recursive: true, force: true });
});

test("calculator accepts bases, implicit multiplication and percent", () => {
  assert.equal(calc.calculate("log(8,2)"), 3);
  assert.equal(calc.calculate("log(100)"), 2);
  assert.equal(calc.calculate("SQRT(4)"), 2);
  assert.equal(calc.calculate("2pi") > 6.28 && calc.calculate("2pi") < 6.29, true);
  assert.equal(calc.calculate("50%*8"), 4);
  assert.equal(calc.calculate("2(3+4)"), 14);
  assert.equal(calc.calculate("10%3"), 1);
  assert.throws(() => calc.calculate("pow(2)"));
});

test("knowledge graph mastery matches analytics", async () => {
  const courses = await dispatch(student, "courses.list", {});
  for (const course of courses) {
    const graph = await dispatch(student, "knowledge.graph", { course_id: course.id });
    const analytics = await dispatch(student, "analytics.get", { course_id: course.id });
    const scored = new Map();
    for (const node of graph.nodes) if (node.mastery != null) scored.set(`${node.type}:${node.label}`, node.mastery);
    for (const row of analytics.knowledge || []) {
      const key = `knowledge:${row.kp}`;
      if (scored.has(key)) assert.equal(scored.get(key), row.mastery);
    }
    for (const row of analytics.chapters || []) {
      const key = `chapter:${row.chapter}`;
      if (scored.has(key)) assert.equal(scored.get(key), row.mastery);
    }
  }
  const graph = await dispatch(teacher, "knowledge.graph", { course_id: courses[0].id });
  const analytics = await dispatch(teacher, "analytics.get", { course_id: courses[0].id });
  const chapter = (analytics.chapters || [])[0];
  if (chapter) {
    const node = graph.nodes.find((n) => n.type === "chapter" && n.label === chapter.chapter);
    if (node?.mastery != null) assert.equal(node.mastery, chapter.mastery);
  }
});

test("dry-run import does not keep users and real import hashes asynchronously", async () => {
  const users = [{ username: "round3a", real_name: "导入甲", password: "password123", role: "student" }];
  const dry = await dispatch(admin, "admin.importUsers", { users, dry_run: true });
  assert.equal(dry.valid, 1);
  assert.equal(db.get("SELECT id FROM users WHERE username='round3a'"), undefined);
  const real = await dispatch(admin, "admin.importUsers", { users });
  assert.equal(real.created, 1);
  const row = db.get("SELECT password_hash FROM users WHERE username='round3a'");
  assert.equal(access.verifyPassword("password123", row.password_hash), true);
});

test("teacher homework list omits answer bodies until one submission is requested", async () => {
  const list = await dispatch(teacher, "homework.list", {});
  const homework = list.find((h) => h.status === "published") || list[0];
  assert.ok(homework?.id);
  const page = await dispatch(teacher, "homework.get", { id: homework.id });
  if (page.submissions?.length) {
    assert.equal(page.submissions[0].content, undefined);
    assert.equal(page.submissions[0].answers, undefined);
    const one = await dispatch(teacher, "homework.get", { id: homework.id, submission_id: page.submissions[0].id });
    const full = one.submissions.find((s) => s.id === page.submissions[0].id);
    assert.equal(typeof full.content, "string");
  }
});

test("legacy grading records are backfilled without changing the stored score", async () => {
  const row = db.get("SELECT id,score,grading_json FROM submissions WHERE status='graded' AND score IS NOT NULL LIMIT 1");
  assert.ok(row?.id);
  db.run("UPDATE submissions SET grading_json='{}' WHERE id=?", [row.id]);
  const { backfillGradingJson } = require(path.join(root, "src/lib/platform/grading-core.ts"));
  assert.ok(backfillGradingJson() >= 1);
  const next = db.get("SELECT score,grading_json FROM submissions WHERE id=?", [row.id]);
  assert.equal(next.score, row.score);
  const grading = JSON.parse(next.grading_json);
  assert.equal(Array.isArray(grading.items) && grading.items.length > 0, true);
});

test("staff grade list still reports whether a returned page can be reviewed", async () => {
  const page = await dispatch(teacher, "grades.list", { page_size: 20 });
  assert.ok(Array.isArray(page.items));
  for (const row of page.items) {
    if (["submitted", "graded"].includes(row.status)) {
      assert.equal(typeof row.ready, "boolean");
      assert.equal(typeof row.pending_items, "number");
    }
  }
  const dash = await dispatch(teacher, "dashboard.get", {});
  assert.ok(Array.isArray(dash.homework));
  assert.ok(dash.homework.every((h) => h.stats && typeof h.stats.total === "number"));
});

test("read cache survives await inside one scope", async () => {
  db.run("INSERT OR REPLACE INTO platform_meta(key,value) VALUES ('cache_probe','1')");
  let reads = 0;
  const proto = Object.getPrototypeOf(db.getDb().prepare("SELECT 1"));
  const orig = proto.get;
  proto.get = function (...args) {
    if (String(this.sourceSQL || "").includes("FROM platform_meta WHERE key=?")) reads++;
    return orig.apply(this, args);
  };
  try {
    await db.readScope(async () => {
      db.get("SELECT value FROM platform_meta WHERE key=?", ["cache_probe"]);
      await Promise.resolve();
      db.get("SELECT value FROM platform_meta WHERE key=?", ["cache_probe"]);
    });
  } finally {
    proto.get = orig;
  }
  assert.equal(reads, 1);
});
