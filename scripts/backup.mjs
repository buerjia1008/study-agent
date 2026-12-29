// Consistent online backup and offline restore of the platform data.
//   npm run backup [-- --out=dir] [--db-only]
//   npm run restore -- <backup-dir>        (stop the server first)
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (fs.existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));
const data = path.resolve(root, process.env.DATA_DIR || "data");
const dbFile = path.resolve(root, process.env.PLATFORM_DB_PATH || path.join(data, "platform.db"));
const argv = process.argv.slice(2);
const opt = k => argv.find(a => a.startsWith(`--${k}=`))?.split("=").slice(1).join("=");
const sha = f => createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const die = m => { console.error(m); process.exit(1); };

if (argv[0] === "restore") {
  const src = path.resolve(argv[1] || die("用法：npm run restore -- <备份目录>"));
  const manifest = JSON.parse(fs.readFileSync(path.join(src, "manifest.json"), "utf8"));
  if (sha(path.join(src, "platform.db")) !== manifest.sha256) die("备份校验失败，未做任何修改");
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const had = fs.existsSync(dbFile);
  for (const ext of ["", "-wal", "-shm"]) if (fs.existsSync(dbFile + ext)) fs.renameSync(dbFile + ext, `${dbFile}.backup-${stamp}${ext}`);
  fs.copyFileSync(path.join(src, "platform.db"), dbFile);
  if (manifest.files) fs.cpSync(path.join(src, "private"), path.join(data, "private"), { recursive: true });
  console.log(`已恢复 ${manifest.created_at} 的备份。${had ? `原数据库已另存为 ${path.basename(dbFile)}.backup-${stamp}` : ""}`);
} else {
  if (!fs.existsSync(dbFile)) die(`未找到数据库：${dbFile}`);
  const dst = path.resolve(opt("out") || path.join(data, "backups", stamp));
  fs.mkdirSync(dst, { recursive: true });
  const db = new DatabaseSync(dbFile);
  db.exec("PRAGMA busy_timeout=5000");
  db.exec(`VACUUM INTO '${path.join(dst, "platform.db").replaceAll("'", "''")}'`);
  db.close();
  const priv = path.join(data, "private");
  const files = !argv.includes("--db-only") && fs.existsSync(priv);
  if (files) fs.cpSync(priv, path.join(dst, "private"), { recursive: true, filter: f => !/\.(tar|tgz|db|session-secret)$/.test(f) });
  fs.writeFileSync(path.join(dst, "manifest.json"), JSON.stringify({ created_at: new Date().toISOString(), sha256: sha(path.join(dst, "platform.db")), files }, null, 2));
  console.log(`备份完成：${dst}`);
}
