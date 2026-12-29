// Shared helpers for benchmarks: load the TypeScript services in-process and work on isolated data.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Module, { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
process.chdir(repo);
if (fs.existsSync(path.join(repo, ".env"))) process.loadEnvFile(path.join(repo, ".env"));

export const args = Object.fromEntries(process.argv.slice(2).map(a => {
  const [k, ...v] = a.replace(/^--/, "").split("=");
  return [k, v.length ? v.join("=") : true];
}));
export const codeRoot = path.resolve(args.root || repo);
export const sourceData = path.resolve(repo, args.source || process.env.DATA_DIR || "data");


/** Copy the database (and private import files) so evaluations never touch live data. */
export function isolate({ empty = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-bench-"));
  const db = path.join(sourceData, "platform.db");
  const copied = !empty && fs.existsSync(db);
  if (copied) {
    const src = new DatabaseSync(db, { readOnly: true });
    src.exec(`VACUUM INTO '${path.join(dir, "platform.db").replaceAll("'", "''")}'`);
    src.close();
    const priv = path.join(sourceData, "private");
    fs.mkdirSync(path.join(dir, "private"));
    if (fs.existsSync(priv)) for (const f of fs.readdirSync(priv))
      if (f.endsWith(".json")) fs.copyFileSync(path.join(priv, f), path.join(dir, "private", f));
  }
  process.env.DATA_DIR = dir;
  process.env.DISABLE_BACKGROUND_EMBEDDINGS = "1";
  process.env.PLATFORM_DB_PATH = path.join(dir, "platform.db");
  process.on("exit", () => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch {} });
  return { dir, copied };
}

let installed = false;
export function load(rel) {
  const require = createRequire(path.join(codeRoot, "package.json"));
  if (!installed) {
    installed = true;
    const ts = require("typescript");
    const resolve = Module._resolveFilename;
    Module._resolveFilename = function (request, ...rest) {
      return resolve.call(this, request.startsWith("@/") ? path.join(codeRoot, "src", request.slice(2)) : request, ...rest);
    };
    require.extensions[".ts"] = (mod, file) => {
      const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
        fileName: file,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      });
      mod._compile(outputText, file);
    };
  }
  return require(path.join(codeRoot, "src", rel));
}

/** Deterministic PRNG so generated sets are reproducible for the same seed. */
export function rng(seed = 20261229) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function shuffle(list, rand) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}
export const pct = (list, p) => {
  if (!list.length) return 0;
  const s = [...list].sort((a, b) => a - b);
  return round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)], 2);
};
export const round = (x, d = 4) => Number(Number(x).toFixed(d));
export const mean = list => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
}
/** Merge one section of aggregate metrics into eval/reports/latest.json. Aggregates only, no course text. */
export function report(section, data) {
  if (args["no-report"]) return;
  const file = path.resolve(repo, args.report || "eval/reports/latest.json");
  const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  all[section] = { measured_at: new Date().toISOString(), ...data };
  writeJson(file, all);
  console.log(`\n已写入 ${path.relative(repo, file)} [${section}]`);
}
