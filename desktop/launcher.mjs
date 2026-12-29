import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const desktopDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(desktopDir, "..");
const args = process.argv.slice(2);

function arg(name) {
  const i = args.indexOf(name);
  if (i >= 0) return args[i + 1];
  const p = args.find((a) => a.startsWith(name + "="));
  return p ? p.slice(name.length + 1) : undefined;
}

function available(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen({ port, host: "127.0.0.1", exclusive: true }, () => s.close(() => resolve(true)));
  });
}

function findBrowser() {
  const candidates = [];
  if (process.platform === "win32") {
    const roots = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
    for (const r of roots) candidates.push(path.join(r, "Microsoft", "Edge", "Application", "msedge.exe"));
    for (const r of roots) candidates.push(path.join(r, "Google", "Chrome", "Application", "chrome.exe"));
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    );
  } else {
    for (const dir of (process.env.PATH || "").split(path.delimiter)) {
      for (const name of ["microsoft-edge", "google-chrome", "chromium", "chromium-browser"]) candidates.push(path.join(dir, name));
    }
  }
  return candidates.find((p) => fs.existsSync(p));
}

function findElectron() {
  if (args.includes("--browser")) return null;
  for (const base of [path.join(root, "package.json"), path.join(desktopDir, "package.json")]) {
    try {
      const req = createRequire(base);
      const executable = req("electron");
      if (typeof executable === "string" && fs.existsSync(executable)) return executable;
    } catch {}
  }
  return null;
}

let server;
let windowProcess;
let stopping = false;

function killTree(child) {
  if (!child?.pid || child.exitCode !== null) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } else {
      process.kill(-child.pid, "SIGTERM");
    }
  } catch {}
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  killTree(windowProcess);
  killTree(server);
  process.exit(code);
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
process.on("exit", () => {
  if (!stopping) {
    killTree(windowProcess);
    killTree(server);
  }
});

async function main() {
  const started = Date.now();
  const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
  // Portable bundles ship a prebuilt standalone server instead of the Next CLI.
  const standalone = path.join(root, "server.js");
  const portable = fs.existsSync(standalone) && fs.existsSync(path.join(root, "portable.json"));
  if (portable && fs.existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));
  if (args.includes("--data")) process.env.DATA_DIR = path.resolve(arg("--data"));
  if (!portable && !fs.existsSync(nextBin)) throw new Error("缺少项目依赖，请先在项目目录运行 npm install。");

  const requested = arg("--port") || process.env.STUDY_DESKTOP_PORT;
  let port = requested ? Number(requested) : 3200;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("端口无效");
  if (!(await available(port))) {
    if (requested) throw new Error(`端口 ${port} 已被占用`);
    let found = false;
    for (let p = port + 1; p < port + 50; p++) {
      if (await available(p)) {
        port = p;
        found = true;
        break;
      }
    }
    if (!found) throw new Error("找不到可用端口");
  }

  const production = portable || (!args.includes("--dev") && fs.existsSync(path.join(root, ".next", "BUILD_ID")));
  const url = `http://localhost:${port}`;
  console.log(`正在启动智学（${portable ? "便携模式" : production ? "生产模式" : "开发模式"}）：${url}`);
  server = spawn(process.execPath, portable ? [standalone] : [nextBin, production ? "start" : "dev", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), AGENT_INTERNAL_URL: `http://127.0.0.1:${port}`,
      ...(portable ? { HOSTNAME: "127.0.0.1", NODE_ENV: "production" } : {}),
    },
    stdio: ["ignore", "inherit", "inherit"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
  server.on("error", (e) => {
    console.error("无法启动服务：", e.message);
    stop(1);
  });
  server.on("exit", (code) => {
    if (!stopping) {
      console.error(`智学服务已退出（${code ?? "未知"}）`);
      stop(code || 1);
    }
  });

  const deadline = Date.now() + 120000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(5000),
        redirect: "manual",
      });
      await res.arrayBuffer();
      if (res.status < 500) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!ready) throw new Error("启动超时，请查看上方日志。");

  if (args.includes("--no-window")) {
    console.log(`服务已就绪：${url}（${Date.now() - started} ms）`);
    return;
  }

  const profile = portable
    ? path.join(root, "data", "desktop-profile")
    : path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share"), "StudyAgent", "desktop-profile");
  fs.mkdirSync(profile, { recursive: true });
  const electron = findElectron();
  if (electron) {
    const env = { ...process.env, STUDY_DESKTOP_URL: url };
    delete env.ELECTRON_RUN_AS_NODE;
    windowProcess = spawn(electron, [path.join(desktopDir, "electron.cjs")], { cwd: root, env, stdio: "inherit" });
  } else {
    const browser = findBrowser();
    if (!browser) {
      console.log(`未找到 Edge、Chrome 或 Electron，请在浏览器中打开 ${url}，按 Ctrl+C 停止服务。`);
      return;
    }
    windowProcess = spawn(browser, [
      `--app=${url}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1440,920",
    ], { cwd: root, stdio: "ignore" });
  }
  const opened = Date.now();
  windowProcess.on("error", (e) => {
    console.error("无法打开应用窗口：", e.message);
    stop(1);
  });
  windowProcess.on("exit", () => {
    if (stopping) return;
    if (Date.now() - opened < 3000) {
      console.log("应用窗口可能已在现有桌面进程中打开。按 Ctrl+C 停止服务。");
      return;
    }
    stop(0);
  });
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  stop(1);
});
