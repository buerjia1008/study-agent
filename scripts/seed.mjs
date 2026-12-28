import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
const require = createRequire(import.meta.url);

for (const name of [".env.local", ".env"]) {
  const file = path.join(root, name);
  if (fs.existsSync(file)) {
    try {
      process.loadEnvFile(file);
    } catch {}
  }
}
process.env.DISABLE_BACKGROUND_EMBEDDINGS = "1";

const ts = require("typescript");
const Module = require("node:module");

function resolveTs(request, parent, isMain) {
  if (request.startsWith("@/")) request = path.join(root, "src", request.slice(2));
  return originalResolve.call(this, request, parent, isMain);
}
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain) {
  return resolveTs.call(this, request, parent, isMain);
};
Module._extensions[".ts"] = function (module, filename) {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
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

const core = require(path.join(root, "src/lib/core/db.ts"));
const db = core.getDb();
const dbFile = process.env.PLATFORM_DB_PATH
  ? path.resolve(process.env.PLATFORM_DB_PATH)
  : path.join(core.dataDir(), "platform.db");

const existing = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
if (existing) {
  if (!process.argv.includes("--reset")) {
    console.log(`数据库已初始化：${dbFile}`);
    console.log("如需重新初始化，请先停止服务，再运行 npm run seed -- --reset。");
    db.close();
    process.exit(0);
  }
  const backup = `${dbFile}.backup-${Date.now()}`;
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  console.log(`已备份原数据库：${backup}`);
  core.tx(() => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => r.name);
    for (const table of tables) db.exec(`DELETE FROM "${table.replace(/"/g, '""')}"`);
  });
}

const started = Date.now();
const init = require(path.join(root, "src/lib/platform/init.ts"));
init.ensureInit();
console.log(`初始化完成：${dbFile}（${Date.now() - started} ms）`);
console.log(init.initializationSummary());
db.close();
process.exit(0);
