// HTTP load test against a throwaway production server backed by an isolated copy of the data.
//   npm run build && npm run bench:load -- --levels=10,50,100,200 --seconds=15
import fs from "node:fs";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { args, codeRoot, isolate, load, mean, pct, pool, report, rng, round } from "../lib/harness.mjs";
import { cookieFor, populate, workload } from "../lib/population.mjs";

if (!fs.existsSync(path.join(codeRoot, ".next", "BUILD_ID"))) { console.error("请先运行 npm run build"); process.exit(1); }
const port = Number(args.port || 3917);
const seconds = Number(args.seconds || 15);
const levels = String(args.levels || "10,50,100,200").split(",").map(Number);
const secret = randomBytes(32).toString("hex");
process.env.EMBEDDING_API_BASE = process.env.LLM_API_BASE = "";

const { dir } = isolate();
load("lib/platform/init.ts").ensureInit();
const db = load("lib/core/db.ts");
const students = Number(args.students || 600);
const pop = populate(db, load("lib/core/access.ts"), students);
const kps = db.all("SELECT title FROM knowledge_points ORDER BY id LIMIT 40").map(k => k.title);
db.getDb().close();
const wl = workload(pop);
console.log("数据规模", pop.scale);

const server = spawn(process.execPath, [path.join(codeRoot, "node_modules/next/dist/bin/next"), "start", "--keepAliveTimeout", "60000", "-p", String(port), "-H", "127.0.0.1"], {
  cwd: codeRoot, stdio: ["ignore", "ignore", "inherit"],
  env: { ...process.env, NODE_ENV: "production", DATA_DIR: dir, PLATFORM_DB_PATH: path.join(dir, "platform.db"), AUTH_SECRET: secret, LLM_API_BASE: "", LLM_MODEL: "", EMBEDDING_API_BASE: "", EMBEDDING_MODEL: "" },
});
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
let agent = new http.Agent({ keepAlive: true, maxSockets: 1024 });

function post(route, body, cookie) {
  const payload = Buffer.from(JSON.stringify(body));
  const t = performance.now();
  return new Promise(resolve => {
    const req = http.request({ host: "127.0.0.1", port, path: route, method: "POST", agent, timeout: 30000,
      headers: { "content-type": "application/json", "content-length": payload.length, ...(cookie ? { cookie } : {}) } }, res => {
      res.resume();
      res.on("end", () => {
        if (res.statusCode !== 200 && cookie) console.warn(body.action || route, res.statusCode);
        resolve({ ok: res.statusCode === 200, status: res.statusCode, ms: performance.now() - t });
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", e => {
      if (cookie || route.includes("login")) console.warn(body.action || route, e.code || e.message);
      resolve({ ok: false, status: 0, ms: performance.now() - t });
    });
    req.end(payload);
  });
}
const summary = (rs, elapsed) => {
  const ms = rs.map(r => r.ms);
  return { requests: rs.length, rps: round(rs.length / (elapsed / 1000), 1), avg_ms: round(mean(ms), 1), p50_ms: pct(ms, 50), p95_ms: pct(ms, 95), p99_ms: pct(ms, 99), max_ms: round(Math.max(...ms), 1), error_rate: round(rs.filter(r => !r.ok).length / Math.max(1, rs.length)) };
};

for (let i = 0; ; i++) {
  if ((await post("/api/rpc", {})).status) break;
  if (i > 100 || server.exitCode !== null) { console.error("服务启动失败"); process.exit(1); }
  await new Promise(r => setTimeout(r, 300));
}
const cookies = pop.users.map(u => cookieFor(u.id, secret));
const teacher = cookieFor(pop.teacher, secret);
const fire = (x, i, c) => {
  const k = (c * 7 + i) % pop.users.length;
  return post("/api/rpc", { action: x.action, ...wl.params(x, i, pop.users[k].id) }, x.role === "teacher" ? teacher : cookies[k]);
};
for (const x of wl.list) { const r = await fire(x, 0, 0); if (!r.ok) console.warn("预热失败", x.action, r.status); }

const mixed = [];
for (const c of levels) {
  const rs = [], t0 = performance.now();
  await Promise.all(Array.from({ length: c }, async (_, w) => {
    const rand = rng(1000 + w);
    for (let i = 0; performance.now() - t0 < seconds * 1000; i++) rs.push(await fire(wl.pick(rand), i, w));
  }));
  mixed.push({ concurrency: c, ...summary(rs, performance.now() - t0) });
  console.log("混合读写", mixed.at(-1));
}

// Burst: a class submits at the deadline. Here every student saves a record at the same instant.
const burstN = Math.min(200, pop.users.length);
let t0 = performance.now();
const burst = summary(await Promise.all(pop.users.slice(0, burstN).map((u, k) => post("/api/rpc", { action: "notes.save", title: "截止前写入", content: "并发写入" }, cookies[k]))), performance.now() - t0);
console.log("瞬时写入", burst);

// Retrieval (lexical path, so that external model latency is excluded).
if (kps[0]) await post("/api/rpc", { action: "search.query", query: kps[0] }, cookies[0]);
t0 = performance.now();
const retrieval = kps.length ? summary(await pool(Array.from({ length: 300 }, (_, i) => i), 50, i => post("/api/rpc", { action: "search.query", query: kps[i % kps.length] }, cookies[i])), performance.now() - t0) : null;
console.log("检索", retrieval);

// Login storm plus the latency an already signed-in user sees meanwhile.
t0 = performance.now();
let logging = true; const bg = [];
const probe = (async () => { while (logging) { bg.push(await post("/api/rpc", { action: "notifications.list" }, cookies[0])); await new Promise(r => setTimeout(r, 20)); } })();
const logins = await pool(pop.users.slice(0, 100), 20, u => post("/api/auth/login", { username: u.username, password: pop.password }));
const login = summary(logins, performance.now() - t0);
logging = false; await probe;
login.bystander_p95_ms = pct(bg.map(r => r.ms), 95);
console.log("集中登录", login);

report(args.section || "load_test", {
  environment: { cpu: os.cpus()[0].model.trim(), cores: os.cpus().length, memory_gb: Math.round(os.totalmem() / 2 ** 30), node: process.version, mode: "next start, single process" },
  scale: pop.scale, seconds_per_level: seconds, mixed, burst_writes: burst, retrieval_lexical: retrieval, login_storm: login,
});
agent.destroy();
stop();
await new Promise(r => setTimeout(r, 800));
process.exit(0);
