// Environment check for moving the project to a new machine. Prints no secrets.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (fs.existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));
let bad = false;
const line = (level, msg) => { if (level === "fail") bad = true; console.log(`${{ ok: "✓", warn: "!", fail: "✗" }[level]} ${msg}`); };

const [maj, min] = process.versions.node.split(".").map(Number);
line(maj > 22 || (maj === 22 && min >= 13) ? "ok" : "fail", `Node.js ${process.version}（需要内置 node:sqlite，>= 22.13）`);
const data = path.resolve(root, process.env.DATA_DIR || "data");
try { fs.mkdirSync(data, { recursive: true }); fs.accessSync(data, fs.constants.W_OK); line("ok", `数据目录可写：${data}`); } catch { line("fail", `数据目录不可写：${data}`); }
line(fs.existsSync(path.join(root, "skills")) && fs.existsSync(path.join(root, "mcp/bridge.mjs")) ? "ok" : "fail", "MCP 服务与业务技能文件");

async function probe(label, prefix, missing) {
  const base = process.env[`${prefix}_API_BASE`];
  if (!base || !process.env[`${prefix}_MODEL`]) return line("warn", `${label}未配置：${missing}`);
  try {
    const key = process.env[`${prefix}_API_KEY`] || process.env.LLM_API_KEY || "";
    const r = await fetch(base.replace(/\/$/, "") + "/models", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000) });
    line(r.status === 401 || r.status >= 500 ? "warn" : "ok", `${label}：HTTP ${r.status}`);
  } catch { line("warn", `${label}无法连接`); }
}
await probe("对话模型", "LLM", "平台功能可用，智能体对话不可用");
await probe("向量模型", "EMBEDDING", "检索使用 BM25");
await probe("重排模型", "RERANK", "使用本地特征重排");
const py = [process.env.PYTHON, "python3", "python"].filter(Boolean).find(p => spawnSync(p, ["-c", "import pymupdf"], { stdio: "ignore", timeout: 8000 }).status === 0);
line(py ? "ok" : "warn", py ? "PyMuPDF 可用" : "未检测到 PyMuPDF（解析新上传的 PDF 和页面渲染需要：pip install pymupdf）");
process.exitCode = bad ? 1 : 0;
