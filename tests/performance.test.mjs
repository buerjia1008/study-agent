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

process.env.EMBEDDING_COOLDOWN_MS = "0";
delete process.env.RERANK_MODE;
delete process.env.RERANK_API_BASE;
const load = (p) => require(path.join(root, "src/lib", p));
const db = load("core/db.ts");
const access = load("core/access.ts");
const { acquire } = load("core/limiter.ts");
const rag = load("platform/rag.ts");
const rank = load("platform/rag-rank.ts");
const { searchableFiles } = load("platform/file-access.ts");
const { dispatch } = load("platform/rpc.ts");
const { allTools } = load("agent/registry.ts");
const { routeTools, hiddenGroups, CORE_TOOLS, TOOL_GROUPS } = load("agent/tool-router.ts");
load("platform/init.ts").ensureInit();
const teacher = access.userById("u_teacher");
const student = access.userById("u_student");
const realFetch = globalThis.fetch;

after(() => {
  try { db.getDb().close(); } catch {}
  fs.rmSync(temp, { recursive: true, force: true });
});
const at = new Date().toISOString();
function addFile(id, course, texts, visibility = "course", kind = "course") {
  db.insert("files", { id, owner_id: teacher.id, course_id: course, title: id, file_name: `${id}.txt`, ext: "txt", path: `x/${id}`, visibility, kind, created_at: at });
  rag.indexFile(id, texts.map((text, i) => ({ loc: `第${i + 1}页`, text })));
}
const withEnv = async (env, fake, fn) => {
  Object.assign(process.env, env);
  globalThis.fetch = fake;
  try { await fn(); } finally { globalThis.fetch = realFetch; for (const k of Object.keys(env)) delete process.env[k]; }
};

test("directly enrolled students cannot search restricted files", async () => {
  const c = await dispatch(teacher, "courses.create", { name: "检索权限测试" });
  db.run("INSERT INTO course_members(course_id,user_id,role,status,created_at,updated_at) VALUES (?,?,'student','approved',?,?)", [c.id, student.id, at, at]);
  addFile("open", c.id, ["开放讲义讨论贝叶斯定理的应用。"]);
  addFile("staff", c.id, ["仅教师可见的贝叶斯定理评分说明。"], "teacher");
  addFile("mine", c.id, ["教师私人的贝叶斯定理备忘。"], "private", "personal");
  addFile("att", c.id, ["附件中的贝叶斯定理。"], "course", "attachment");
  assert.deepEqual(searchableFiles(student, c.id).map((f) => f.id), ["open"]);
  const { hits } = await rag.searchKnowledge(student, { query: "贝叶斯定理", courseId: c.id });
  assert.deepEqual(hits.map((h) => h.file_id), ["open"]);
  assert.ok(searchableFiles(teacher, c.id).some((f) => f.id === "staff"));
});

test("read cache is invalidated by writes and rollbacks", () => {
  const q = () => db.get("SELECT value FROM platform_meta WHERE key='t'")?.value;
  db.readScope(() => {
    assert.equal(q(), undefined);
    db.run("INSERT INTO platform_meta VALUES ('t','1')");
    assert.equal(q(), "1");
    db.getDb().prepare("UPDATE platform_meta SET value='2' WHERE key='t'").run();
    assert.equal(q(), "2");
    assert.throws(() => db.tx(() => { db.run("UPDATE platform_meta SET value='3' WHERE key='t'"); assert.equal(q(), "3"); throw new Error("x"); }));
    assert.equal(q(), "2");
  });
});

test("PDF cleanup rejoins wrapped words and retrieval reranks", async () => {
  const cleaned = rank.cleanPassage("这一段比较长的正文在排版时被截断了，管理幅\n度影响组织层级\n\ue001");
  assert.ok(cleaned.includes("管理幅度"));
  assert.ok(!rank.cleanQuery("请问管理幅度是什么？").includes("请问"));
  const c = await dispatch(teacher, "courses.create", { name: "重排测试" });
  addFile("deck", c.id, [
    "组织扁平化以后，管理者直接领导的下属数量称为管理幅度，它与组织层级呈反向关系。",
    "预算控制包括收入预算、支出预算和现金预算。",
    "领导风格理论区分了专制型、民主型和放任型。",
    "无关内容一：计划的类型。", "无关内容二：激励。", "无关内容三：沟通。",
  ]);
  const r = await rag.searchKnowledge(teacher, { query: "请问什么是管理幅度", courseId: c.id });
  assert.equal(r.hits[0].page, 1);
  assert.ok(r.hits[0].methods.includes("rerank"));

  const env = { RERANK_API_BASE: "http://rerank.test", RERANK_MODEL: "m" };
  await withEnv(env, async (_, init) => {
    const { documents } = JSON.parse(init.body);
    return Response.json({ results: documents.map((d, index) => ({ index, relevance_score: d.includes("预算") ? 1 : 0 })) });
  }, async () => {
    const x = await rag.searchKnowledge(teacher, { query: "预算控制 管理幅度 控制", courseId: c.id });
    assert.equal(x.mode, "bm25+rerank");
    assert.equal(x.hits[0].page, 2);
  });
  await withEnv(env, async () => new Response("", { status: 500 }), async () => {
    const x = await rag.searchKnowledge(teacher, { query: "管理幅度", courseId: c.id });
    assert.equal(x.hits[0].page, 1);
    assert.ok(x.warnings.length);
  });
});

test("embedding requests are shared and failures fall back to BM25", async () => {
  db.getDb().prepare("UPDATE chunks SET embedding=?").run(new Uint8Array(new Float32Array([1, 0]).buffer));
  let calls = 0;
  const env = { EMBEDDING_API_BASE: "http://emb.test", EMBEDDING_MODEL: "e" };
  await withEnv(env, async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return Response.json({ data: [{ index: 0, embedding: [1, 0] }] }); }, async () => {
    const rs = await Promise.all([1, 2, 3, 4].map(() => rag.searchKnowledge(teacher, { query: "管理幅度层级" })));
    assert.equal(calls, 1);
    assert.ok(rs.every((r) => r.mode === "hybrid"));
  });
  await withEnv(env, async () => new Response("", { status: 503 }), async () => {
    const r = await rag.searchKnowledge(teacher, { query: "预算控制" });
    assert.equal(r.mode, "bm25");
    assert.ok(r.hits.length);
  });
});

test("every tool belongs to a routing group and routing is selective", () => {
  const grouped = new Set([...CORE_TOOLS, ...TOOL_GROUPS.flatMap((g) => g.tools)]);
  const names = new Set(allTools.map((t) => t.name));
  assert.deepEqual([...names].filter((n) => !grouped.has(n)), []);
  assert.deepEqual([...grouped].filter((n) => !names.has(n)), []);
  const picked = routeTools(allTools, "给这门课发一条公告");
  assert.ok(picked.has("publish_announcement"));
  assert.ok(picked.size < allTools.length / 3);
  assert.ok(hiddenGroups(allTools, picked).some((g) => g.key === "grading"));
  assert.ok(routeTools(allTools, "继续", { prior: ["grade_homework"] }).has("grade_homework"));
});

test("concurrency gate enforces its limit and honours cancellation", async () => {
  let active = 0, peak = 0;
  await Promise.all(Array.from({ length: 10 }, async () => {
    const release = await acquire("t", 3);
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, 5));
    active--; release(); release();
  }));
  assert.equal(peak, 3);
  const held = await acquire("t", 1);
  const ac = new AbortController();
  const waiting = acquire("t", 1, ac.signal);
  ac.abort();
  await assert.rejects(waiting);
  held();
  (await acquire("t", 1))();
});

test("async password verification matches the stored hash", async () => {
  const h = access.hashPassword("secret-pass");
  assert.equal(await access.verifyPasswordAsync("secret-pass", h), true);
  assert.equal(await access.verifyPasswordAsync("wrong", h), false);
});
