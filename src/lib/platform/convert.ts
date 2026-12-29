import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { fail, storageDir, uid, type Row } from "../core/db";
import { escapeHtml, hash, safeDataPath } from "./util";

export type Unit = { loc: string; text: string };

export const OFFICE = new Set(["ppt", "pptx", "doc", "docx", "xls", "xlsx"]);
export const IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"]);
export const AUDIO = new Set(["mp3", "wav", "ogg", "m4a", "aac", "flac"]);
export const VIDEO = new Set(["mp4", "webm", "mov"]);
export const TEXT = new Set([
  "md", "markdown", "txt", "csv", "tsv", "json", "py", "js", "ts", "tsx", "jsx", "html", "htm",
  "xml", "yaml", "yml", "sql", "r", "java", "c", "cpp", "h", "css", "tex", "log", "ipynb",
]);

type ProcResult = { code: number; stdout: Buffer; stderr: string };
export function processRun(
  command: string,
  args: string[],
  opts: { timeout?: number; env?: NodeJS.ProcessEnv; input?: string; maxOutput?: number } = {},
): Promise<ProcResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      env: opts.env || process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    let size = 0;
    let stderr = "";
    let done = false;
    const finish = (err?: Error, result?: ProcResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(result!);
    };
    const kill = () => {
      if (process.platform === "win32" && child.pid) {
        try {
          const k = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
          k.on("error", () => child.kill("SIGKILL"));
        } catch {
          child.kill("SIGKILL");
        }
      } else child.kill("SIGKILL");
    };
    const timer = setTimeout(() => {
      kill();
      finish(new Error("文件处理超时"));
    }, opts.timeout || 30000);
    child.stdout.on("data", (d: Buffer) => {
      size += d.length;
      if (size > (opts.maxOutput || 64 * 1024 * 1024)) {
        kill();
        finish(new Error("文件处理结果过大"));
      } else out.push(d);
    });
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < 8000) stderr += d.toString("utf8");
    });
    child.on("error", (e) => finish(e));
    child.on("close", (code) => finish(undefined, { code: code ?? 1, stdout: Buffer.concat(out), stderr }));
    child.stdin.on("error", () => {});
    if (opts.input) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

const PY = `
import sys, json, pymupdf
mode, src = sys.argv[1], sys.argv[2]
doc = pymupdf.open(src)
if doc.needs_pass:
    raise Exception("encrypted PDF")
if mode == "extract":
    units = []
    for i, page in enumerate(doc):
        units.append({"loc": "第%d页" % (i+1), "text": page.get_text("text")})
    sys.stdout.buffer.write(json.dumps(units, ensure_ascii=False).encode("utf-8"))
elif mode == "count":
    sys.stdout.write(str(len(doc)))
elif mode == "render":
    n = int(sys.argv[3])
    if n < 1 or n > len(doc):
        sys.stderr.write("PAGE_OUT_OF_RANGE")
        sys.exit(3)
    page = doc[n-1]
    rect = page.rect
    scale = min(1.6, 1800.0 / max(rect.width, rect.height, 1))
    pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False, colorspace=pymupdf.csRGB)
    pix.save(sys.argv[4], jpg_quality=85)
doc.close()
`;

const WORKER = `
import sys, json, pymupdf
for line in sys.stdin:
    req = json.loads(line)
    try:
        doc = pymupdf.open(req["src"])
        if doc.needs_pass:
            raise Exception("encrypted PDF")
        mode = req["mode"]
        if mode == "extract":
            units = [{"loc": "第%d页" % (i+1), "text": page.get_text("text")} for i, page in enumerate(doc)]
            out = {"ok": True, "stdout": json.dumps(units, ensure_ascii=False)}
        elif mode == "count":
            out = {"ok": True, "stdout": str(len(doc))}
        elif mode == "render":
            n = int(req["page"])
            if n < 1 or n > len(doc):
                out = {"ok": False, "stderr": "PAGE_OUT_OF_RANGE", "code": 3}
            else:
                page = doc[n-1]
                rect = page.rect
                scale = min(1.6, 1800.0 / max(rect.width, rect.height, 1))
                pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False, colorspace=pymupdf.csRGB)
                pix.save(req["dest"], jpg_quality=85)
                out = {"ok": True, "stdout": ""}
        else:
            out = {"ok": False, "stderr": "unknown mode", "code": 2}
        doc.close()
    except Exception as e:
        out = {"ok": False, "stderr": str(e), "code": 1}
    sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\\n")
    sys.stdout.flush()
`;

type PdfWorker = { proc: ReturnType<typeof spawn>; buf: string; waiters: ((line: string) => void)[]; dead: boolean };
const pdfWorker: { current?: PdfWorker; queue: Promise<unknown> } = { queue: Promise.resolve() };

function pythonCandidates() {
  return process.env.PYTHON ? [process.env.PYTHON] : process.platform === "win32" ? ["python", "py", "python3"] : ["python3", "python"];
}

function startWorker(): PdfWorker | null {
  for (const cmd of pythonCandidates()) {
    try {
      const proc = spawn(cmd, ["-u", "-c", WORKER], {
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: "utf-8" },
        stdio: ["pipe", "pipe", "pipe"],
      });
      const worker: PdfWorker = { proc, buf: "", waiters: [], dead: false };
      proc.stdout?.on("data", (chunk: Buffer) => {
        worker.buf += chunk.toString("utf8");
        let nl = worker.buf.indexOf("\n");
        while (nl >= 0) {
          const line = worker.buf.slice(0, nl);
          worker.buf = worker.buf.slice(nl + 1);
          worker.waiters.shift()?.(line);
          nl = worker.buf.indexOf("\n");
        }
      });
      const die = () => {
        worker.dead = true;
        while (worker.waiters.length) worker.waiters.shift()?.("");
        if (pdfWorker.current === worker) pdfWorker.current = undefined;
      };
      proc.on("exit", die);
      proc.on("error", die);
      proc.stdin?.on("error", () => {});
      return worker;
    } catch {
      // Try the next interpreter.
    }
  }
  return null;
}

function workerCall(args: string[], timeout: number): Promise<ProcResult> {
  const run = async () => {
    if (!pdfWorker.current || pdfWorker.current.dead) pdfWorker.current = startWorker() || undefined;
    const worker = pdfWorker.current;
    if (!worker || !worker.proc.stdin) throw new Error("无法启动 Python");
    const req = args[0] === "render"
      ? { mode: "render", src: args[1], page: args[2], dest: args[3] }
      : { mode: args[0], src: args[1] };
    const line = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        worker.dead = true;
        try { worker.proc.kill(); } catch {}
        reject(new Error("文件处理超时"));
      }, timeout);
      worker.waiters.push((text) => { clearTimeout(timer); resolve(text); });
      worker.proc.stdin!.write(JSON.stringify(req) + "\n");
    });
    if (!line) throw new Error("PDF 渲染进程已退出");
    const out = JSON.parse(line);
    return { code: out.ok ? 0 : Number(out.code || 1), stdout: Buffer.from(String(out.stdout || ""), "utf8"), stderr: String(out.stderr || "") };
  };
  const next = pdfWorker.queue.then(run, run);
  pdfWorker.queue = next.catch(() => undefined);
  return next;
}

async function python(args: string[], timeout = 30000): Promise<ProcResult> {
  if (process.env.PDF_WORKER !== "0") {
    try {
      return await workerCall(args, timeout);
    } catch {
      // Fall back to a one-shot process if the resident worker cannot answer.
    }
  }
  const candidates = pythonCandidates();
  let last: any;
  for (const cmd of candidates) {
    try {
      return await processRun(cmd, ["-c", PY, ...args], {
        timeout,
        env: { ...process.env, PYTHONIOENCODING: "utf-8" },
      });
    } catch (e: any) {
      last = e;
      if (e?.code !== "ENOENT") throw e;
    }
  }
  throw last || new Error("无法启动 Python");
}

const g = globalThis as unknown as {
  __platformConvert?: {
    queue: Promise<unknown>;
    failures: Map<string, number>;
    pending: Map<string, Promise<string>>;
  };
};
const state = (g.__platformConvert ||= { queue: Promise.resolve(), failures: new Map(), pending: new Map() });

function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = state.queue.then(fn, fn);
  state.queue = next.catch(() => undefined);
  return next;
}

async function withFileLock<T>(fn: () => Promise<T>): Promise<T> {
  const lock = path.join(storageDir("cache"), "office-conversion.lock");
  const start = Date.now();
  let fd: number | undefined;
  while (fd === undefined) {
    try {
      fd = fs.openSync(lock, "wx");
      fs.writeSync(fd, String(process.pid));
    } catch (e: any) {
      if (e.code !== "EEXIST") throw e;
      try {
        const st = fs.statSync(lock);
        let dead = false;
        const pid = Number(fs.readFileSync(lock, "utf8"));
        if (pid) {
          try {
            process.kill(pid, 0);
          } catch (err: any) {
            if (err.code === "ESRCH") dead = true;
          }
        }
        if (dead || Date.now() - st.mtimeMs > 180000) fs.unlinkSync(lock);
      } catch {}
      if (Date.now() - start > 120000) throw new Error("等待文档转换超时");
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  try {
    return await fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {}
    try {
      fs.unlinkSync(lock);
    } catch {}
  }
}

const OFFICE_SCRIPT = `
$ErrorActionPreference = 'Stop'
$src = $env:STUDY_CONVERT_SRC
$out = $env:STUDY_CONVERT_OUT
$ext = $env:STUDY_CONVERT_EXT
$app = $null
$doc = $null
$existing = @(Get-Process POWERPNT,WINWORD,EXCEL -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
try {
  if ($ext -in @('ppt','pptx')) {
    $app = New-Object -ComObject PowerPoint.Application
    try { $app.AutomationSecurity = 3 } catch {}
    $doc = $app.Presentations.Open($src, -1, 0, 0)
    $doc.SaveAs($out, 32)
  } elseif ($ext -in @('doc','docx')) {
    $app = New-Object -ComObject Word.Application
    $app.Visible = $false
    $app.DisplayAlerts = 0
    try { $app.AutomationSecurity = 3 } catch {}
    $doc = $app.Documents.Open([ref]$src, [ref]$false, [ref]$true, [ref]$false)
    $doc.ExportAsFixedFormat($out, 17)
  } elseif ($ext -in @('xls','xlsx')) {
    $app = New-Object -ComObject Excel.Application
    $app.Visible = $false
    $app.DisplayAlerts = $false
    try { $app.AutomationSecurity = 3 } catch {}
    $doc = $app.Workbooks.Open($src, 0, $true)
    $doc.ExportAsFixedFormat(0, $out)
  } else { throw 'Unsupported format' }
} finally {
  if ($doc -ne $null) {
    try {
      if ($ext -in @('ppt','pptx')) { $doc.Close() } else { $doc.Close($false) }
    } catch {}
  }
  if ($app -ne $null) {
    try {
      $remaining = 0
      if ($ext -in @('ppt','pptx')) { $remaining = $app.Presentations.Count }
      elseif ($ext -in @('doc','docx')) { $remaining = $app.Documents.Count }
      else { $remaining = $app.Workbooks.Count }
      if ($remaining -eq 0) { $app.Quit() }
    } catch {}
    try { [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($app) } catch {}
  }
}
if (-not (Test-Path -LiteralPath $out)) { exit 2 }
`;

function cacheKey(row: Row): string {
  const abs = safeDataPath(row.path);
  const st = fs.statSync(abs);
  return hash(`${row.id}:${row.path}:${st.size}:${st.mtimeMs}`).slice(0, 32);
}

export function cachedPdf(row: Row): string | null {
  try {
    if (row.ext === "pdf") {
      const p = safeDataPath(row.path);
      return fs.existsSync(p) ? p : null;
    }
    if (!OFFICE.has(row.ext)) return null;
    const p = path.join(storageDir("cache"), `${cacheKey(row)}.pdf`);
    return fs.existsSync(p) && fs.statSync(p).size > 0 ? p : null;
  } catch {
    return null;
  }
}

let wordUnavailableUntil = 0;

async function browserDocxPdf(row: Row, dest: string): Promise<boolean> {
  const candidates = [
    process.env.BROWSER_PATH || "",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].filter(Boolean);
  const browser = candidates.find((p) => fs.existsSync(p));
  if (!browser) return false;
  const dir = fs.mkdtempSync(path.join(storageDir("cache"), "htmlpdf-"));
  try {
    const buffer = fs.readFileSync(safeDataPath(row.path));
    await openZip(buffer);
    const mod: any = await import("mammoth");
    const mammoth = mod.default || mod;
    const result = await mammoth.convertToHtml({ buffer }, { externalFileAccess: false });
    const html = htmlDocument(row.title, sanitizeHtml(result.value)).replace(
      "<head>",
      `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`,
    );
    const input = path.join(dir, "document.html");
    fs.writeFileSync(input, html, "utf8");
    await processRun(
      browser,
      [
        "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
        "--disable-extensions", "--disable-javascript", "--no-pdf-header-footer",
        `--user-data-dir=${path.join(dir, "profile")}`,
        `--print-to-pdf=${dest}`,
        pathToFileURL(input).href,
      ],
      { timeout: 30000 },
    );
    return fs.existsSync(dest) && fs.statSync(dest).size > 0;
  } catch {
    return false;
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}

async function officeProcesses(): Promise<Set<number>> {
  if (process.platform !== "win32") return new Set();
  try {
    const r = await processRun("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      "Get-Process POWERPNT,WINWORD,EXCEL -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }",
    ], { timeout: 10000 });
    return new Set(r.stdout.toString().split(/\s+/).map(Number).filter(Boolean));
  } catch {
    return new Set();
  }
}

export async function toPdf(row: Row): Promise<string> {
  const cached = cachedPdf(row);
  if (cached) return cached;
  if (!OFFICE.has(row.ext)) return fail("该文件格式不支持转换为 PDF", 415);
  const src = safeDataPath(row.path);
  if (!fs.existsSync(src)) return fail("原文件不存在", 404);
  const key = cacheKey(row);
  const pending = state.pending.get(key);
  if (pending) return pending;
  const failed = state.failures.get(key);
  if (failed && Date.now() - failed < 5 * 60000) return fail("文档转换失败，请使用其他预览方式", 422);

  const task = serialized(() =>
    withFileLock(async () => {
      const dir = storageDir("cache");
      const dest = path.join(dir, `${key}.pdf`);
      if (fs.existsSync(dest)) return dest;
      const temp = path.join(dir, `${uid("conv")}.pdf`);
      try {
        let converted = false;
        if (process.platform === "win32" && process.env.DISABLE_OFFICE_CONVERSION !== "1") {
          const before = await officeProcesses();
          try {
            const encoded = Buffer.from(OFFICE_SCRIPT, "utf16le").toString("base64");
            const timeout = row.size > 5 * 1024 * 1024 ? 90000 : 60000;
            const skipWord = ["doc", "docx"].includes(row.ext) && Date.now() < wordUnavailableUntil;
            if (!skipWord) {
              const r = await processRun(
                "powershell.exe",
                ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
                {
                  timeout: ["doc", "docx"].includes(row.ext) ? Math.min(timeout, row.size > 5 * 1024 * 1024 ? 60000 : 25000) : timeout,
                  env: { ...process.env, STUDY_CONVERT_SRC: src, STUDY_CONVERT_OUT: temp, STUDY_CONVERT_EXT: row.ext },
                },
              );
              converted = r.code === 0 && fs.existsSync(temp) && fs.statSync(temp).size > 0;
            }
          } catch (e: any) {
            if (e?.message === "文件处理超时") {
              if (["doc", "docx"].includes(row.ext)) wordUnavailableUntil = Date.now() + 10 * 60000;
              const after = await officeProcesses();
              for (const pid of after) {
                if (!before.has(pid)) {
                  try {
                    process.kill(pid);
                  } catch {}
                }
              }
            }
          }
        }
        if (!converted) {
          const tmpDir = fs.mkdtempSync(path.join(dir, "lo-"));
          try {
            for (const cmd of ["libreoffice", "soffice"]) {
              try {
                const r = await processRun(
                  cmd,
                  [
                    `-env:UserInstallation=${new URL("file:///" + tmpDir.replace(/\\/g, "/").replace(/^\//, "")).href}`,
                    "--headless", "--convert-to", "pdf", "--outdir", tmpDir, src,
                  ],
                  { timeout: 60000 },
                );
                const produced = path.join(tmpDir, path.basename(src, path.extname(src)) + ".pdf");
                if (r.code === 0 && fs.existsSync(produced)) {
                  fs.copyFileSync(produced, temp);
                  converted = true;
                  break;
                }
              } catch (e: any) {
                if (e?.code !== "ENOENT") break;
              }
            }
          } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          }
        }
        if (!converted && row.ext === "docx") {
          converted = await browserDocxPdf(row, temp);
        }
        if (!converted) throw new Error("文档转换失败");
        fs.renameSync(temp, dest);
        state.failures.delete(key);
        return dest;
      } catch {
        state.failures.set(key, Date.now());
        return fail("文档转换失败，请使用其他预览方式", 422);
      } finally {
        try {
          if (fs.existsSync(temp)) fs.unlinkSync(temp);
        } catch {}
      }
    }),
  );
  state.pending.set(key, task);
  try {
    return await task;
  } finally {
    state.pending.delete(key);
  }
}

export async function pdfPageCount(row: Row): Promise<number> {
  const pdf = await toPdf(row);
  const meta = path.join(storageDir("cache"), `${cacheKey(row)}.count`);
  if (fs.existsSync(meta)) {
    const n = Number(fs.readFileSync(meta, "utf8"));
    if (n > 0) return n;
  }
  const r = await python(["count", pdf]);
  const n = Number(r.stdout.toString().trim());
  if (r.code !== 0 || !n) return fail("无法读取 PDF 页数", 422);
  fs.writeFileSync(meta, String(n));
  return n;
}

export async function renderPdfPage(row: Row, page: number): Promise<Buffer> {
  if (!Number.isInteger(page) || page < 1) return fail("页码不正确");
  const pdf = await toPdf(row);
  const dest = path.join(storageDir("cache"), `${cacheKey(row)}-p${page}.jpg`);
  if (fs.existsSync(dest)) return fs.readFileSync(dest);
  const temp = path.join(storageDir("cache"), `${uid("page")}.jpg`);
  try {
    const r = await python(["render", pdf, String(page), temp]);
    if (r.code !== 0) {
      if (r.stderr.includes("PAGE_OUT_OF_RANGE")) return fail("页码超出范围", 404);
      return fail("页面渲染失败", 422);
    }
    const data = fs.readFileSync(temp);
    fs.writeFileSync(dest, data);
    return data;
  } finally {
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    } catch {}
  }
}

export function decodeText(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString("utf16le");
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const b = Buffer.from(buffer.subarray(2));
    if (b.length % 2 === 0) return b.swap16().toString("utf16le");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer).replace(/^\uFEFF/, "");
  } catch {
    try {
      return new TextDecoder("gb18030").decode(buffer);
    } catch {
      return buffer.toString("utf8");
    }
  }
}

function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try {
        return String.fromCodePoint(n);
      } catch {
        return m;
      }
    }
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()] ?? m;
  });
}

async function openZip(buffer: Buffer) {
  const mod: any = await import("adm-zip");
  const AdmZip = mod.default || mod;
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();
  if (entries.length > 10000) throw new Error("压缩文件包含过多条目");
  let total = 0;
  for (const e of entries) {
    total += Number(e.header?.size || 0);
    if (total > 300 * 1024 * 1024) throw new Error("解压后的文件过大");
  }
  return zip;
}

function xmlParagraphs(xml: string, prefix: string): string {
  const paragraphs = xml.match(new RegExp(`<${prefix}:p(?:\\s[^>]*)?>[\\s\\S]*?</${prefix}:p>`, "g")) || [];
  return paragraphs
    .map((p) => {
      const parts: string[] = [];
      const re = new RegExp(`<${prefix}:t(?:\\s[^>]*)?>([\\s\\S]*?)</${prefix}:t>|<${prefix}:(?:br|tab)\\b[^>]*/>`, "g");
      let m: RegExpExecArray | null;
      while ((m = re.exec(p))) parts.push(m[1] !== undefined ? decodeXml(m[1]) : " ");
      return parts.join("");
    })
    .filter((p) => p.trim())
    .join("\n");
}

export function textUnits(content: string): Unit[] {
  const s = content.replace(/\r\n/g, "\n").trim();
  if (!s) return [];
  const units: Unit[] = [];
  const sections = s.split(/(?=^#{1,2}\s+)/m).filter((x) => x.trim());
  for (const section of sections) {
    let start = 0;
    while (start < section.length) {
      let end = Math.min(section.length, start + 2400);
      if (end < section.length) {
        const nl = section.lastIndexOf("\n", end);
        if (nl > start + 1000) end = nl + 1;
      }
      const part = section.slice(start, end).trim();
      if (part) units.push({ loc: `第${units.length + 1}页`, text: part });
      start = end;
    }
  }
  return units;
}

export function stripHtml(s: string): string {
  return decodeXml(
    s
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
      .replace(/<\/(p|div|h[1-6]|li|tr|br)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  );
}

export async function extractUnits(buffer: Buffer, ext: string, abs?: string): Promise<Unit[]> {
  if (TEXT.has(ext)) {
    let s = decodeText(buffer);
    if (ext === "html" || ext === "htm" || ext === "xml") s = stripHtml(s);
    if (ext === "ipynb") {
      try {
        const nb = JSON.parse(s);
        s = (nb.cells || []).map((c: any) => (Array.isArray(c.source) ? c.source.join("") : String(c.source || ""))).join("\n\n");
      } catch {}
    }
    return textUnits(s);
  }
  if (ext === "pdf") {
    const temp = abs || path.join(storageDir("cache"), `${uid("extract")}.pdf`);
    try {
      if (!abs) fs.writeFileSync(temp, buffer);
      const r = await python(["extract", temp], 60000);
      if (r.code !== 0) throw new Error("无法提取 PDF 文本");
      return JSON.parse(r.stdout.toString("utf8"));
    } finally {
      if (!abs) {
        try {
          fs.unlinkSync(temp);
        } catch {}
      }
    }
  }
  if (ext === "docx") {
    const zip = await openZip(buffer);
    const entry = zip.getEntry("word/document.xml");
    if (!entry) throw new Error("无效的 Word 文件");
    const xml = entry.getData().toString("utf8");
    const pages = xml.split(/<w:lastRenderedPageBreak\s*\/>|<w:br\b[^>]*w:type="page"[^>]*\/>/);
    if (pages.length > 1) {
      // Splitting inside paragraphs is harmless for text extraction.
      const units = pages.map((p: string, i: number) => {
        let content = xmlParagraphs(p, "w");
        if (!content) {
          content = [...p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => decodeXml(m[1])).join("");
        }
        return { loc: `第${i + 1}页`, text: content };
      });
      return units;
    }
    return textUnits(xmlParagraphs(xml, "w"));
  }
  if (ext === "pptx") {
    const zip = await openZip(buffer);
    let slides: string[] = [];
    const pres = zip.getEntry("ppt/presentation.xml");
    const rels = zip.getEntry("ppt/_rels/presentation.xml.rels");
    if (pres && rels) {
      const relMap = new Map<string, string>();
      for (const m of rels.getData().toString("utf8").matchAll(/<Relationship\b[^>]*>/g)) {
        const id = m[0].match(/\bId="([^"]+)"/)?.[1];
        const target = m[0].match(/\bTarget="([^"]+)"/)?.[1];
        if (id && target) relMap.set(id, target.startsWith("/") ? target.slice(1) : path.posix.normalize("ppt/" + target));
      }
      for (const m of pres.getData().toString("utf8").matchAll(/<p:sldId\b[^>]*>/g)) {
        const id = m[0].match(/\br:id="([^"]+)"/)?.[1];
        if (id && relMap.has(id)) slides.push(relMap.get(id)!);
      }
    }
    if (!slides.length) {
      slides = zip
        .getEntries()
        .map((e: any) => e.entryName as string)
        .filter((n: string) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
        .sort((a: string, b: string) => Number(a.match(/(\d+)\.xml$/)![1]) - Number(b.match(/(\d+)\.xml$/)![1]));
    }
    return slides.map((name, i) => {
      const e = zip.getEntry(name);
      return { loc: `第${i + 1}张`, text: e ? xmlParagraphs(e.getData().toString("utf8"), "a") : "" };
    });
  }
  if (ext === "xlsx") {
    const zip = await openZip(buffer);
    const sharedEntry = zip.getEntry("xl/sharedStrings.xml");
    const shared: string[] = sharedEntry
      ? [...sharedEntry.getData().toString("utf8").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m: any) =>
          [...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t: any) => decodeXml(t[1])).join(""),
        )
      : [];
    const sheets = zip
      .getEntries()
      .filter((e: any) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.entryName))
      .sort((a: any, b: any) => Number(a.entryName.match(/(\d+)\.xml$/)[1]) - Number(b.entryName.match(/(\d+)\.xml$/)[1]));
    const units: Unit[] = [];
    sheets.forEach((sheet: any, i: number) => {
      const xml = sheet.getData().toString("utf8");
      const rows: string[] = [];
      for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
        const cells: string[] = [];
        for (const c of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const attrs = c[1] || "";
          const body = c[2] || "";
          const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? "";
          if (/\bt="s"/.test(attrs)) cells.push(shared[Number(v)] || "");
          else if (/\bt="inlineStr"/.test(attrs))
            cells.push([...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => decodeXml(t[1])).join(""));
          else cells.push(decodeXml(v));
        }
        if (cells.some(Boolean)) rows.push(cells.join("\t"));
        if (rows.length >= 5000) break;
      }
      units.push({ loc: `第${i + 1}页`, text: rows.join("\n") });
    });
    return units;
  }
  if (ext === "svg") return textUnits(stripHtml(decodeText(buffer)));
  return [];
}

/** Rebuild a conservative HTML subset; never pass through arbitrary attributes. */
export function sanitizeHtml(html: string): string {
  const allowed = new Set([
    "p", "br", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "strong", "b", "em", "i",
    "u", "s", "sub", "sup", "blockquote", "pre", "code", "table", "thead", "tbody", "tfoot",
    "tr", "td", "th", "a", "img", "hr", "div", "span",
  ]);
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|iframe|object|embed|svg|math|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  return cleaned.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>|<|>/g, (match, tag?: string, attrs?: string) => {
    if (!tag) return match === "<" ? "&lt;" : match === ">" ? "&gt;" : escapeHtml(match);
    const name = tag.toLowerCase();
    if (!allowed.has(name)) return "";
    if (match.startsWith("</")) return `</${name}>`;
    let out = "";
    const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(attrs || ""))) {
      const key = m[1].toLowerCase();
      const value = decodeXml(m[2] ?? m[3] ?? m[4] ?? "");
      if (name === "a" && key === "href" && /^(https?:\/\/|mailto:|#)/i.test(value))
        out += ` href="${escapeHtml(value)}" rel="noopener noreferrer"`;
      else if (name === "img" && key === "src" && /^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(value))
        out += ` src="${escapeHtml(value)}"`;
      else if (name === "img" && key === "alt") out += ` alt="${escapeHtml(value)}"`;
      else if ((name === "td" || name === "th") && (key === "colspan" || key === "rowspan") && /^\d{1,3}$/.test(value))
        out += ` ${key}="${value}"`;
    }
    return `<${name}${out}>`;
  });
}

function inlineMarkdown(s: string): string {
  return escapeHtml(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
}

export function markdownHtml(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let list: "ul" | "ol" | null = null;
  let code = false;
  let codeLines: string[] = [];
  const close = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      close();
      if (code) {
        out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        codeLines = [];
      }
      code = !code;
      continue;
    }
    if (code) {
      codeLines.push(line);
      continue;
    }
    if (!line.trim()) {
      close();
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      close();
      out.push(`<h${h[1].length}>${inlineMarkdown(h[2])}</h${h[1].length}>`);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      close();
      const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      out.push("<table><thead><tr>" + cells(line).map((c) => `<th>${inlineMarkdown(c)}</th>`).join("") + "</tr></thead><tbody>");
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        out.push("<tr>" + cells(lines[i]).map((c) => `<td>${inlineMarkdown(c)}</td>`).join("") + "</tr>");
        i++;
      }
      i--;
      out.push("</tbody></table>");
      continue;
    }
    const li = line.match(/^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/);
    if (li) {
      const type = li[1] ? "ul" : "ol";
      if (list !== type) {
        close();
        list = type;
        out.push(`<${type}>`);
      }
      out.push(`<li>${inlineMarkdown(li[3])}</li>`);
      continue;
    }
    close();
    if (/^>\s?/.test(line)) out.push(`<blockquote>${inlineMarkdown(line.replace(/^>\s?/, ""))}</blockquote>`);
    else if (/^\s*([-*_])\1{2,}\s*$/.test(line)) out.push("<hr>");
    else out.push(`<p>${inlineMarkdown(line)}</p>`);
  }
  close();
  if (code) out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
  return out.join("\n");
}

export function htmlDocument(title: string, body: string): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>
body{font-family:"Microsoft YaHei","PingFang SC",sans-serif;line-height:1.8;color:#1f2937;max-width:900px;margin:0 auto;padding:28px 24px;overflow-wrap:anywhere}
h1,h2,h3{line-height:1.4;color:#111827}img{max-width:100%;height:auto}table{border-collapse:collapse;width:100%;margin:16px 0}
td,th{border:1px solid #d1d5db;padding:8px 10px}th{background:#f3f4f6}pre{white-space:pre-wrap;background:#f6f7f9;padding:14px;border-radius:8px}
blockquote{margin:12px 0;padding-left:14px;border-left:3px solid #93c5fd;color:#4b5563}section{margin-bottom:28px}
</style></head><body>${body}</body></html>`;
}

export async function htmlPreview(row: Row, units: Unit[]): Promise<string> {
  const abs = safeDataPath(row.path);
  if (row.ext === "docx" && fs.existsSync(abs)) {
    try {
      const buffer = fs.readFileSync(abs);
      await openZip(buffer);
      const mod: any = await import("mammoth");
      const mammoth = mod.default || mod;
      const result = await mammoth.convertToHtml({ buffer }, { externalFileAccess: false });
      return htmlDocument(row.title, sanitizeHtml(result.value));
    } catch {}
  }
  if ((row.ext === "md" || row.ext === "markdown") && fs.existsSync(abs))
    return htmlDocument(row.title, markdownHtml(decodeText(fs.readFileSync(abs))));
  const body = units
    .map((u) => `<section>${units.length > 1 ? `<h3>${escapeHtml(u.loc)}</h3>` : ""}<p>${escapeHtml(u.text).replace(/\n/g, "<br>")}</p></section>`)
    .join("\n");
  return htmlDocument(row.title, body || "<p>此文件没有可显示的文本内容。</p>");
}

function cleanXmlText(s: string): string {
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

export async function makeDocx(title: string, content: string): Promise<Buffer> {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType } = await import("docx");
  const runs = (s: string, bold = false) => {
    const parts = cleanXmlText(s).split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean);
    return parts.map((p) => {
      if (p.startsWith("**") && p.endsWith("**") && p.length > 4)
        return new TextRun({ text: p.slice(2, -2), bold: true });
      if (p.startsWith("`") && p.endsWith("`") && p.length > 2)
        return new TextRun({ text: p.slice(1, -1), font: "Consolas" });
      return new TextRun({ text: p, bold });
    });
  };
  const children: any[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: cleanXmlText(title), bold: true })], spacing: { after: 240 } }),
  ];
  const lines = String(content || "").replace(/\r\n/g, "\n").split("\n");
  let code = false;
  const headings = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      code = !code;
      continue;
    }
    if (code) {
      children.push(new Paragraph({ children: [new TextRun({ text: cleanXmlText(line), font: "Consolas", size: 20 })], spacing: { after: 0 } }));
      continue;
    }
    if (i === 0 && line.trim() === `# ${title}`) continue;
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      children.push(new Paragraph({ heading: headings[h[1].length - 1], children: runs(h[2]), spacing: { before: 200, after: 120 } }));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      const data = [cells(line)];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) data.push(cells(lines[i++]));
      i--;
      const width = Math.max(...data.map((r) => r.length));
      children.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: data.map(
            (r, ri) =>
              new TableRow({
                children: Array.from({ length: width }, (_, ci) =>
                  new TableCell({ children: [new Paragraph({ children: runs(r[ci] || "", ri === 0) })] }),
                ),
              }),
          ),
        }),
      );
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      children.push(new Paragraph({ children: runs(bullet[1]), bullet: { level: 0 }, spacing: { after: 80 } }));
      continue;
    }
    children.push(
      new Paragraph({
        children: runs(line.replace(/^>\s?/, "")),
        spacing: { after: 120, line: 320 },
      }),
    );
  }
  const doc = new Document({
    creator: "智学 Study Agent",
    title: cleanXmlText(title),
    styles: { default: { document: { run: { font: { ascii: "Calibri", eastAsia: "Microsoft YaHei", hAnsi: "Calibri" }, size: 22 } } } },
    sections: [{ children }],
  });
  return Packer.toBuffer(doc);
}
