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

const out = load("agent/tool-output.ts");
const llm = load("core/llm.ts");
const { executeTool } = load("agent/registry.ts");
const ctxFor = (user, extra = {}) => ({ user, courseId: null, signal: new AbortController().signal, emit: () => "", cite: () => 1, form: async () => ({}), approve: async () => false, ...extra });

test("tool output keeps content within budget and stays readable beyond it", () => {
  const text = "a".repeat(5000);
  assert.equal(out.prepareOutput("list_notes", { content: text }, "student").output.content, text);

  const nodes = [{ id: "c", label: "C", type: "course" }, { id: "ch", label: "Ch", type: "chapter" }];
  const edges = [{ source: "c", target: "ch" }];
  for (let i = 0; i < 60; i++) {
    nodes.push({ id: `k${i}`, label: `kp${i}`, type: "knowledge" });
    edges.push({ source: "ch", target: `k${i}` });
  }
  assert.equal(out.prepareOutput("get_knowledge_graph", { nodes, edges }, "student").output.chapters[0].knowledge_points.length, 60);

  const big = { content: "b".repeat(20000), rows: Array.from({ length: 400 }, (_, i) => ({ i, pad: "x".repeat(50) })) };
  const p = out.prepareOutput("other", big, "student");
  assert.ok(JSON.stringify(p.output).length <= out.OUTPUT_BUDGET);
  const stash = new out.ResultStash();
  const handle = stash.put(p.full);
  let s = "", offset = 0;
  do { const r = stash.read({ handle, path: "content", offset }); s += r.content; offset = r.next_offset; } while (offset != null);
  assert.equal(s, big.content);
  assert.equal(stash.read({ handle, path: "rows[399].i" }).value, 399);
  assert.ok(stash.read({ handle, path: "__proto__" }).error);

  const c = { invite_code: "ABC123", password_hash: "h" };
  assert.deepEqual(out.prepareOutput("create_class", c, "teacher").output, { invite_code: "ABC123" });
  assert.deepEqual(out.prepareOutput("get_my_profile", c, "student").output, {});
});

test("paging cursors never skip text and notes accept partial edits", async () => {
  const ctx = ctxFor(teacher);
  const body = 'line "quoted"\n'.repeat(2000);
  db.run("UPDATE files SET units_json=? WHERE id='open'", [JSON.stringify([{ loc: "p1", text: body }])]);
  db.insert("web_pages", { id: "w1", user_id: teacher.id, url: "https://example.com", title: "t", content: body, links_json: JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ text: "link".repeat(20), url: `https://example.com/${i}` }))), created_at: at });
  let a = "", next = { start: 1, offset: 0 };
  while (next) {
    const p = out.prepareOutput("read_file", await executeTool(ctx, "read_file", { file_id: "open", ...next }), "teacher");
    assert.equal(p.full, undefined);
    a += p.output.units.map((u) => u.text).join("");
    next = p.output.next;
  }
  assert.equal(a, body);
  let b = "", offset = 0;
  while (offset != null) {
    const p = out.prepareOutput("open_web_page", await executeTool(ctx, "open_web_page", { page_id: "w1", offset, limit: 12000 }), "teacher");
    assert.equal(p.full, undefined);
    b += p.output.content;
    offset = p.output.next_offset;
  }
  assert.equal(b, body);

  const { note } = await executeTool(ctx, "save_note", { title: "n", content: "one" });
  await executeTool(ctx, "save_note", { note_id: note.id, content: "two", append: true });
  await executeTool(ctx, "save_note", { note_id: note.id, find: "one", replace: "$&1" });
  assert.equal(db.get("SELECT content FROM notes WHERE id=?", [note.id]).content, "$&1\n\ntwo");
});

test("index updates reuse terms and patch vectors in place", async () => {
  const course = db.get("SELECT course_id FROM files WHERE id='deck'").course_id;
  const search = (query = "线性代数") => rag.searchKnowledge(teacher, { query, courseId: course });
  await search();
  const before = rag.indexStats();
  addFile("more", course, ["线性代数研究向量空间。", "矩阵分解的基本方法。"]);
  assert.equal((await search()).hits[0].file_id, "more");
  const built = rag.indexStats();
  assert.equal(built.rebuilds, before.rebuilds + 1);
  assert.equal(built.tokenized, before.tokenized + 2);

  const chunks = db.all("SELECT id,text FROM chunks WHERE file_id='more'");
  rag.storeVectors(chunks.map((c) => ({ ...c, vector: [0, 1] })));
  await withEnv({ EMBEDDING_API_BASE: "http://emb.test", EMBEDDING_MODEL: "e" }, async () => Response.json({ data: [{ index: 0, embedding: [0, 1] }] }), async () => {
    const r = await search("完全不同的查询");
    assert.ok(r.hits.some((h) => h.file_id === "more" && h.methods.includes("vector")));
  });
  assert.equal(rag.indexStats().rebuilds, built.rebuilds);
  assert.equal(rag.indexStats().patched, 2);
});

const reply = (content, usage = { prompt_tokens: 10, completion_tokens: 5 }) => Response.json({ choices: [{ message: { content } }], usage });
const llmEnv = { LLM_API_BASE: "http://llm.test", LLM_MODEL: "m", LLM_RETRY_MS: "1" };
const msgs = [{ role: "user", content: "hi" }];

test("non-streaming model calls share the gate, quota, retry and accounting rules", async () => {
  let active = 0, peak = 0, used = 0;
  await withEnv({ ...llmEnv, LLM_USER_CONCURRENCY: "2" }, async () => {
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, 10));
    active--;
    return reply("ok");
  }, async () => {
    await llm.withLLMScope({ userId: "u1", onUsage: (u) => { used += u.prompt_tokens; } }, () => Promise.all([1, 2, 3, 4, 5].map(() => llm.complete(msgs))));
  });
  assert.equal(peak, 2);
  assert.equal(used, 50);

  let calls = 0;
  await withEnv(llmEnv, async () => { calls++; return new Response("", { status: 400 }); }, async () => {
    await assert.rejects(llm.complete(msgs));
  });
  assert.equal(calls, 1);
  calls = 0;
  await withEnv(llmEnv, async () => (++calls === 1 ? new Response("", { status: 503 }) : reply("ok")), async () => {
    assert.equal(await llm.complete(msgs), "ok");
  });
  assert.equal(calls, 2);
});

test("stopping a task cancels quiz generation inside the platform service", async () => {
  const course = access.accessibleCourses(student)[0].id;
  const total = () => db.get("SELECT COUNT(*) n FROM assessments").n;
  const before = total();
  const ac = new AbortController();
  let reached = false;
  await withEnv(llmEnv, (_, init) => new Promise((_, reject) => {
    reached = true;
    init.signal.addEventListener("abort", () => reject(init.signal.reason));
    ac.abort(new Error("stopped"));
  }), async () => {
    await assert.rejects(executeTool(ctxFor(student, { signal: ac.signal }), "generate_assessment", { course_id: course, count: 3, difficulty: 2, source: "mixed" }));
  });
  assert.ok(reached);
  assert.equal(total(), before);
});

test("JSON extraction preserves fences in content and tolerates surrounding prose", () => {
  const v = { code: "```js\nx = [1]\n```", s: "}" };
  const j = JSON.stringify(v);
  assert.deepEqual(llm.extractJSON(j), v);
  assert.deepEqual(llm.extractJSON("```json\n" + j + "\n```"), v);
  assert.deepEqual(llm.extractJSON(`根据 [1]，结果如下：${j} 以上。]`), v);
  assert.deepEqual(llm.extractJSON('{"a":"x\ny","b":[1,2,],}'), { a: "x\ny", b: [1, 2] });
  assert.throws(() => llm.extractJSON("没有数据"));
});

test("login throttle holds under concurrency and spans identifiers of one account", async () => {
  const login = require(path.join(root, "src/app/api/auth/login/route.ts"));
  const post = (username, password) => login.POST(new Request("http://localhost/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password }) }));
  db.insert("users", { id: "u_lock", username: "lockme", password_hash: access.hashPassword("right-pass"), real_name: "L", role: "student", student_no: "L0001", created_at: at });
  const res = await Promise.all(Array.from({ length: 20 }, (_, i) => post(i % 2 ? "L0001" : "lockme", "wrong")));
  assert.equal(res.filter((r) => r.status === 401).length, 10);
  assert.equal(res.filter((r) => r.status === 429).length, 10);

  // A password reset during verification invalidates the login.
  db.run("UPDATE users SET id='u_lock2' WHERE id='u_lock'");
  const pending = post("lockme", "right-pass");
  await new Promise((r) => setImmediate(r));
  db.run("UPDATE users SET password_hash=? WHERE id='u_lock2'", [access.hashPassword("other-pass")]);
  assert.equal((await pending).status, 401);
  assert.equal((await post("lockme", "other-pass")).status, 200);
});

test("context strategies default to prefetching and only trigger on clear requests", () => {
  const st = load("agent/strategy.ts");
  const courses = [{ id: "m", name: "示例课程" }];
  delete process.env.AGENT_STRATEGY;
  assert.deepEqual(Object.entries(st.activeStrategy()).filter(([, on]) => on).map(([k]) => k), ["prefetch_search"]);
  assert.equal(st.withStrategy("none", () => st.activeStrategy().prefetch_search), false);
  assert.equal(st.withStrategy("-prefetch_search,rule_quiz", () => st.activeStrategy().rule_quiz), true);

  assert.deepEqual(st.searchIntent("示例课程：边际效用递减是什么意思？请结合课程资料回答。", courses, "auto", false), { query: "边际效用递减是什么意思？", course_id: "m" });
  for (const q of ["示例课程我还有哪些作业没交？", "示例课程这门课有多少学分？", "你好，今天过得怎么样呀", "3*4 等于多少，示例课程里讲过"])
    assert.equal(st.searchIntent(q, courses, "auto", false), null);
  assert.equal(st.searchIntent("示例课程：边际效用递减是什么意思？", courses, "practice", false), null);

  assert.deepEqual(st.ruleQuiz("从示例课程题库里给我出 3 道中等难度的单选题", courses, false, "student"), { course_id: "m", count: 3, difficulty: 2, types: ["single"], source: "bank" });
  assert.equal(st.ruleQuiz("示例课程第三章出 3 道简单题", courses, false, "student"), null);
  assert.equal(st.ruleQuiz("示例课程出 3 道简单题", courses, true, "student"), null);

  const mem = st.entityMemory([{ role: "assistant", events: [{ id: "e", type: "tool", status: "done", data: { args: { homework_id: "h1" }, result: { homework: { title: "报告" } } } }] }]);
  assert.ok(mem.includes("homework_id=h1"));
  const [hi, lo] = rank.fuseCross([-8, 3], [1, 0.8], 0.7, "zscore");
  assert.ok(lo > hi);
});
