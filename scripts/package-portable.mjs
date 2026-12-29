// Build a self-contained portable bundle in release/. The build runs in a clean staging
// directory containing only publishable files, so secrets and private data cannot leak in.
//   npm run package -- [--no-runtime]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { args, report, repo, round } from "./lib/harness.mjs";

const name = `study-agent-${process.platform}-${process.arch}`;
const out = path.join(repo, "release", name);
const stage = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "study-pack-"));
const copy = (a, b) => fs.cpSync(a, b, { recursive: true, dereference: true });

function size(p) {
  const s = fs.statSync(p);
  return s.isDirectory() ? fs.readdirSync(p).reduce((n, f) => n + size(path.join(p, f)), 0) : s.size;
}
const mb = n => round(n / 2 ** 20, 1);

function linkTree(src, dst) {
  // Hard links are cheap on the same volume; fall back to copying.
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const a = path.join(src, e.name), b = path.join(dst, e.name);
    if (e.isDirectory()) linkTree(a, b);
    else if (e.isSymbolicLink()) copy(a, b);
    else try { fs.linkSync(a, b); } catch { fs.copyFileSync(a, b); }
  }
}

/** Copy a package and its runtime dependency closure for the out-of-process MCP bridge. */
function vendor(pkg, from, seen = new Set()) {
  const req = createRequire(path.join(from, "noop.js"));
  const dir = (req.resolve.paths(pkg) || []).map(p => path.join(p, pkg)).find(p => fs.existsSync(path.join(p, "package.json")));
  if (!dir || seen.has(dir)) return seen;
  seen.add(dir);
  copy(dir, path.join(out, path.relative(fs.realpathSync(repo), fs.realpathSync(dir))));
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  for (const d of Object.keys({ ...meta.dependencies, ...meta.optionalDependencies, ...meta.peerDependencies })) vendor(d, dir, seen);
  return seen;
}

try {
  console.log("准备干净的构建目录…");
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: repo, encoding: "utf8" }).split("\0").filter(Boolean);
  for (const f of files) {
    if (!/^(src\/|public\/|package\.json|package-lock\.json|next\.config\.ts|tsconfig\.json|next-env\.d\.ts)/.test(f) || !fs.existsSync(f)) continue;
    fs.mkdirSync(path.dirname(path.join(stage, f)), { recursive: true });
    fs.copyFileSync(f, path.join(stage, f));
  }
  linkTree(path.join(repo, "node_modules"), path.join(stage, "node_modules"));

  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(LLM_|EMBEDDING_|RERANK_|AUTH_SECRET|DATA|PLATFORM_DB)/.test(k)));
  const build = spawnSync(process.execPath, [path.join(stage, "node_modules/next/dist/bin/next"), "build"], {
    cwd: stage, stdio: "inherit", env: { ...env, STUDY_STANDALONE: "1", NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" },
  });
  if (build.status) throw new Error("构建失败");

  if (fs.existsSync(path.join(out, "data", "platform.db"))) {
    const keep = `${out}-data-${Date.now()}`;
    fs.renameSync(path.join(out, "data"), keep);
    console.log(`已保留旧数据包中的数据：${keep}`);
  }
  fs.rmSync(out, { recursive: true, force: true });
  copy(path.join(stage, ".next/standalone"), out);
  for (const f of fs.readdirSync(out)) if (f.startsWith(".env") || ["src", "data", "next.config.ts", "tsconfig.json", "package-lock.json"].includes(f)) fs.rmSync(path.join(out, f), { recursive: true });
  copy(path.join(stage, ".next/static"), path.join(out, ".next/static"));
  if (fs.existsSync("public")) copy("public", path.join(out, "public"));
  for (const f of ["mcp", "skills", "data/demo", "desktop/launcher.mjs", "scripts/backup.mjs", "LICENSE"]) copy(f, path.join(out, f));
  vendor("@modelcontextprotocol/sdk", repo);

  if (!args["no-runtime"]) {
    fs.mkdirSync(path.join(out, "runtime"));
    fs.copyFileSync(process.execPath, path.join(out, "runtime", path.basename(process.execPath)));
  }
  fs.writeFileSync(path.join(out, ".env.example"), fs.readFileSync(".env.example", "utf8").replace(/^LLM_(API_BASE|MODEL)=.*$/gm, "LLM_$1="));
  fs.writeFileSync(path.join(out, "portable.json"), JSON.stringify({ built_at: new Date().toISOString(), node: process.version, platform: process.platform }, null, 2));
  if (process.platform === "win32") fs.writeFileSync(path.join(out, "Start.bat"),
    ["@echo off", "chcp 65001 >nul", 'cd /d "%~dp0"', 'set NODE=node', 'if exist "runtime\\node.exe" set NODE="%~dp0runtime\\node.exe"', "%NODE% desktop\\launcher.mjs %*", "if errorlevel 1 pause", ""].join("\r\n"));
  else fs.writeFileSync(path.join(out, "start.sh"), '#!/bin/sh\ncd "$(dirname "$0")"\nNODE=node; [ -x runtime/node ] && NODE=./runtime/node\nexec "$NODE" desktop/launcher.mjs "$@"\n', { mode: 0o755 });
} finally {
  fs.rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
}

// Smoke test: cold-start the bundle with empty data and wait for a successful demo login.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "study-boot-"));
const t = performance.now();
const child = spawn(process.execPath, [path.join(out, "server.js")], {
  cwd: out, stdio: ["ignore", "ignore", "inherit"],
  env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, HOME: process.env.HOME, DATA_DIR: tmp, PORT: "3951", HOSTNAME: "127.0.0.1", NODE_ENV: "production" },
});
let boot = null, mcp = 0;
while (performance.now() - t < 60000 && child.exitCode === null) {
  try {
    const r = await fetch("http://127.0.0.1:3951/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "student", password: "student123" }) });
    if (r.ok) {
      boot = Math.round(performance.now() - t);
      const tools = await fetch("http://127.0.0.1:3951/api/agent/tools", { headers: { cookie: r.headers.get("set-cookie").split(";")[0] } }).then(x => x.json());
      mcp = (tools.servers || []).filter(s => s.status === "connected").length;
      break;
    }
  } catch {}
  await new Promise(r => setTimeout(r, 100));
}
child.kill();
await new Promise(r => setTimeout(r, 800));
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
if (!boot || mcp < 3) { console.error(`Bundle failed its startup check (MCP servers connected: ${mcp})`); process.exit(1); }
const runtimeBytes = fs.existsSync(path.join(out, "runtime")) ? size(path.join(out, "runtime")) : 0;
const result = { full_dependencies_mb: mb(size("node_modules")), portable_app_mb: mb(size(out) - runtimeBytes), bundled_runtime_mb: mb(runtimeBytes), cold_start_to_login_ms: boot };
report("portability", result);
console.log(result, `\n${out}`);