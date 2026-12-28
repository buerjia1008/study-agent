import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import zlib from "node:zlib";
import { Readable, Transform } from "node:stream";
import iconv from "iconv-lite";
import { AppError, fail } from "@/lib/core/db";

const blocked = new net.BlockList();
for (const [addr, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as [string, number][]) blocked.addSubnet(addr, prefix, "ipv4");

const globalV6 = new net.BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new net.BlockList();
for (const [addr, prefix] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
] as [string, number][]) blockedV6.addSubnet(addr, prefix, "ipv6");

export function isPublicIP(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return !blocked.check(ip, "ipv4");
  if (family === 6) {
    // Only global unicast is allowed; this excludes mapped IPv4, loopback,
    // unique-local, link-local, multicast and translation addresses.
    return globalV6.check(ip, "ipv6") && !blockedV6.check(ip, "ipv6");
  }
  return false;
}

export function escapeHtml(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function normalizeUrl(input: string, base?: string): URL {
  let raw = String(input || "").trim();
  if (!raw) return fail("请输入网址");
  if (raw.length > 4096) return fail("网址过长");
  if (!base && (/^[^/?#:]+:\d+(?:[/?#]|$)/.test(raw) || !/^[a-z][a-z\d+.-]*:/i.test(raw))) raw = "https://" + raw;
  // Support host:port without a scheme only to reject or handle it consistently.
  let url: URL;
  try {
    url = base ? new URL(raw, base) : new URL(raw);
  } catch {
    return fail("网址格式不正确");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return fail("仅支持 HTTP 或 HTTPS 网页");
  if (url.username || url.password) return fail("不支持包含用户名或密码的网址");
  return url;
}

export function publicLink(input: string, base?: string): string | null {
  try {
    if (!input || /^(javascript|data|vbscript|file|mailto|tel|blob):/i.test(input.trim())) return null;
    const u = base ? new URL(input, base) : new URL(input);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function hostOf(url: URL) {
  return url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
}

async function resolvePublic(url: URL, signal: AbortSignal): Promise<{ address: string; family: number }[]> {
  const host = hostOf(url);
  if (
    !host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
    host.endsWith(".internal") || host.endsWith(".lan") || host.endsWith(".home.arpa") ||
    (!host.includes(".") && !net.isIP(host))
  ) return fail("不允许访问本机或内部网络地址", 403);

  if (net.isIP(host)) {
    if (!isPublicIP(host)) return fail("不允许访问本机或内部网络地址", 403);
    return [{ address: host, family: net.isIP(host) }];
  }
  const addresses = await abortable(dns.promises.lookup(host, { all: true, verbatim: true }), signal);
  if (!addresses.length) return fail("无法解析该网站域名", 502);
  if (addresses.some((a) => !isPublicIP(a.address))) {
    // If every address is private, reject. Mixed results are also rejected to avoid rebinding.
    return fail("不允许访问本机或内部网络地址", 403);
  }
  return [...addresses].sort((a, b) => a.family - b.family);
}

export function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error("操作已取消"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("操作已取消"));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export type FetchResult = {
  url: string;
  status: number;
  contentType: string;
  buffer: Buffer;
};

type Options = {
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
  method?: "GET" | "POST";
  body?: string;
  accept?: string;
};

async function requestOnce(url: URL, addresses: { address: string; family: number }[], index: number, signal: AbortSignal, opts: Options) {
  const target = addresses[index];
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; buffer: Buffer }>((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const maxBytes = opts.maxBytes ?? 4 * 1024 * 1024;
    const host = hostOf(url);
    const lookup: any = (_hostname: string, options: any, cb: any) => {
      if (typeof options === "function") {
        cb = options;
        options = {};
      }
      if (options?.all) cb(null, [target]);
      else cb(null, target.address, target.family);
    };
    const headers: Record<string, string> = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      Accept: opts.accept || "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      "Accept-Encoding": "gzip, deflate, br",
    };
    if (opts.body) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      headers["Content-Length"] = String(Buffer.byteLength(opts.body));
    }
    const req = lib.request(url, {
      method: opts.method || "GET",
      headers,
      lookup,
      agent: false,
      ...(url.protocol === "https:" && !net.isIP(host) ? { servername: host } : {}),
      signal,
    });
    let settled = false;
    const streams: Readable[] = [];
    const rejectOnce = (e: Error) => {
      if (settled) return;
      settled = true;
      for (const s of streams) s.destroy();
      req.destroy();
      reject(e);
    };
    req.on("error", rejectOnce);
    req.on("response", (res) => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        settled = true;
        res.destroy();
        resolve({ status, headers: res.headers, buffer: Buffer.alloc(0) });
        return;
      }
      const encoding = String(res.headers["content-encoding"] || "").toLowerCase().trim();
      let stream: Readable = res;
      streams.push(res);
      let decoder: Transform | null = null;
      if (encoding === "gzip" || encoding === "x-gzip") decoder = zlib.createGunzip();
      else if (encoding === "deflate") decoder = zlib.createInflate();
      else if (encoding === "br") decoder = zlib.createBrotliDecompress();
      if (decoder) {
        streams.push(decoder);
        res.pipe(decoder);
        stream = decoder;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on("data", (chunk: Buffer) => {
        if (settled) return;
        size += chunk.length;
        if (size > maxBytes) {
          rejectOnce(new AppError("网页内容超过大小限制", 413));
          return;
        }
        chunks.push(chunk);
      });
      stream.on("error", rejectOnce);
      res.on("error", rejectOnce);
      res.on("aborted", () => rejectOnce(new Error("网页连接中断")));
      stream.on("end", () => {
        if (settled) return;
        settled = true;
        resolve({ status, headers: res.headers, buffer: Buffer.concat(chunks) });
      });
    });
    req.setTimeout(opts.timeoutMs ?? 12000, () => rejectOnce(new AppError("访问网页超时", 504)));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

export async function safeFetch(input: string, opts: Options = {}): Promise<FetchResult> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 15000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let url = normalizeUrl(input);
  let current = { ...opts };
  try {
    for (let redirects = 0; redirects <= 5; redirects++) {
      signal.throwIfAborted();
      const addresses = await resolvePublic(url, signal);
      let response: Awaited<ReturnType<typeof requestOnce>> | undefined;
      let lastError: unknown;
      for (let i = 0; i < Math.min(addresses.length, 3); i++) {
        try {
          response = await requestOnce(url, addresses, i, signal, current);
          break;
        } catch (e) {
          lastError = e;
          if (signal.aborted || e instanceof AppError) throw e;
        }
      }
      if (!response) throw lastError || new Error("无法访问网页");
      if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.location) {
        if (redirects === 5) return fail("网页重定向次数过多", 502);
        const next = new URL(String(response.headers.location), url);
        url = normalizeUrl(next.toString());
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && current.method === "POST")) {
          current = { ...current, method: "GET", body: undefined };
        }
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        return fail(`网站返回错误（HTTP ${response.status}）`, 502);
      }
      return {
        url: url.toString(),
        status: response.status,
        contentType: String(response.headers["content-type"] || ""),
        buffer: response.buffer,
      };
    }
    return fail("网页重定向次数过多", 502);
  } catch (e) {
    if (opts.signal?.aborted) throw e;
    if (timeout.aborted) throw new AppError("访问网页超时", 504);
    if (e instanceof AppError) throw e;
    const code = (e as any)?.code;
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") throw new AppError("无法解析该网站域名", 502);
    throw new AppError(`无法访问网页：${e instanceof Error ? e.message : String(e)}`, 502);
  }
}

export function decodeBody(res: FetchResult): string {
  const b = res.buffer;
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.subarray(3).toString("utf8");
  if (b[0] === 0xff && b[1] === 0xfe) return iconv.decode(b, "utf-16le");
  if (b[0] === 0xfe && b[1] === 0xff) return iconv.decode(b, "utf-16be");
  const header = /charset\s*=\s*["']?([\w.:-]+)/i.exec(res.contentType)?.[1];
  const head = b.subarray(0, 8192).toString("latin1");
  const meta = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1] ||
    /<\?xml[^>]+encoding\s*=\s*["']([\w.:-]+)/i.exec(head)?.[1];
  const charset = (header || meta || "utf-8").toLowerCase();
  try {
    if (iconv.encodingExists(charset as any)) return iconv.decode(b, charset as any);
  } catch {}
  return b.toString("utf8");
}
