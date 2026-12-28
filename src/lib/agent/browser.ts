import * as parse5 from "parse5";
import { all, fail, get, insert, now, parse, run, tx, uid } from "@/lib/core/db";
import type { User } from "@/lib/core/access";
import { decodeBody, escapeHtml, normalizeUrl, publicLink, safeFetch } from "./network";
import { initAgentStore } from "./store";

type N = any;

export type WebPage = {
  id: string;
  url: string;
  title: string;
  content: string;
  links: { title: string; url: string }[];
  screenshot?: string;
  created_at: string;
};
export type SearchResult = { title: string; url: string; snippet: string };

const tag = (n: N): string => n?.tagName || "";
const children = (n: N): N[] => n?.childNodes || [];
function attr(n: N, name: string): string {
  return n?.attrs?.find((a: any) => a.name === name)?.value ?? "";
}
function hasClass(n: N, c: string) {
  return attr(n, "class").split(/\s+/).includes(c);
}
function walk(n: N, fn: (n: N) => void | false, depth = 0) {
  if (!n || depth > 200) return;
  if (fn(n) === false) return;
  for (const c of children(n)) walk(c, fn, depth + 1);
}
function findAll(n: N, pred: (n: N) => boolean): N[] {
  const out: N[] = [];
  walk(n, (x) => {
    if (pred(x)) out.push(x);
  });
  return out;
}
function find(n: N, pred: (n: N) => boolean): N | undefined {
  let found: N;
  const visit = (x: N, depth: number) => {
    if (!x || found || depth > 200) return;
    if (pred(x)) {
      found = x;
      return;
    }
    for (const c of children(x)) {
      visit(c, depth + 1);
      if (found) return;
    }
  };
  visit(n, 0);
  return found;
}

const dropTags = new Set([
  "script", "style", "noscript", "template", "iframe", "frame", "frameset", "object", "embed",
  "svg", "canvas", "form", "input", "button", "select", "textarea", "head", "link", "meta",
  "audio", "video", "source", "track", "applet", "base", "dialog",
]);

function inlineText(n: N, depth = 0): string {
  if (!n || depth > 100) return "";
  if (n.nodeName === "#text") return n.value || "";
  const t = tag(n);
  if (t === "script" || t === "style" || t === "noscript" || t === "template") return "";
  if (t === "br") return " ";
  return children(n).map((c) => inlineText(c, depth + 1)).join("");
}
const cleanText = (s: string) => s.replace(/[\t\r\f\v \u00a0]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();

const blockTags = new Set([
  "p", "div", "section", "article", "main", "header", "footer", "aside", "nav", "ul", "ol",
  "table", "tr", "blockquote", "pre", "figure", "figcaption", "dl", "dt", "dd", "hr", "details", "summary",
]);

function hidden(n: N): boolean {
  if (!n?.attrs) return false;
  if (n.attrs.some((a: any) => a.name === "hidden")) return true;
  if (attr(n, "aria-hidden") === "true") return true;
  const style = attr(n, "style").replace(/\s/g, "").toLowerCase();
  return style.includes("display:none") || style.includes("visibility:hidden");
}

function toText(n: N, depth = 0, inPre = false): string {
  if (!n || depth > 150) return "";
  if (n.nodeName === "#text") return inPre ? n.value || "" : String(n.value || "").replace(/\s+/g, " ");
  const t = tag(n);
  if (dropTags.has(t) || hidden(n)) return "";
  if (t === "br") return "\n";
  if (t === "img") {
    const alt = attr(n, "alt").trim();
    return alt ? `[${alt}]` : "";
  }
  const inner = children(n).map((c) => toText(c, depth + 1, inPre || t === "pre")).join("");
  if (/^h[1-6]$/.test(t)) return `\n\n${"#".repeat(Number(t[1]))} ${cleanText(inner)}\n\n`;
  if (t === "li") return `\n- ${inner.trim()}\n`;
  if (t === "td" || t === "th") return ` ${inner.trim()} |`;
  if (t === "pre") return `\n\n${inner.trim()}\n\n`;
  if (blockTags.has(t)) return `\n${inner}\n`;
  return inner;
}
function normalizeText(s: string) {
  return s
    .split("\n")
    .map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const allowedTags = new Set([
  "a", "abbr", "article", "aside", "b", "blockquote", "br", "caption", "cite", "code", "dd", "del",
  "details", "div", "dl", "dt", "em", "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5",
  "h6", "header", "hr", "i", "img", "ins", "kbd", "li", "main", "mark", "nav", "ol", "p", "pre", "q",
  "s", "section", "small", "span", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot",
  "th", "thead", "time", "tr", "u", "ul",
]);
const voidTags = new Set(["br", "hr", "img"]);

function frameDocument(title: string, body: string, url: string) {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title><style>
html{color-scheme:light}body{margin:0;background:#fff;color:#1f2937;font:16px/1.75 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
.source{padding:10px 24px;background:#f8fafc;border-bottom:1px solid #e5e7eb;color:#64748b;font-size:13px}
.page{max-width:960px;margin:0 auto;padding:24px}h1,h2,h3,h4{line-height:1.35;margin:1.4em 0 .6em}h1{font-size:1.8em}h2{font-size:1.4em}
a{color:#2563eb;text-decoration:none}a:hover{text-decoration:underline}img{max-width:100%;height:auto}
table{border-collapse:collapse;max-width:100%;display:block;overflow:auto;margin:16px 0}td,th{border:1px solid #e5e7eb;padding:6px 10px}th{background:#f8fafc}
pre{white-space:pre-wrap;background:#f3f4f6;padding:12px;border-radius:8px}code{font-family:Consolas,monospace}blockquote{margin:16px 0;padding-left:16px;border-left:3px solid #cbd5e1;color:#475569}
nav,aside{font-size:14px;color:#475569}.plain{white-space:pre-wrap}
</style></head><body><div class="source">${escapeHtml(url)}</div><div class="page">${body}</div></body></html>`;
}

export function extractHtml(html: string, url: string, pageId: string) {
  const doc: N = parse5.parse(html);
  const titleNode = find(doc, (n) => tag(n) === "title");
  const h1 = find(doc, (n) => tag(n) === "h1");
  const og = find(doc, (n) => tag(n) === "meta" && attr(n, "property") === "og:title");
  const title = cleanText(inlineText(titleNode) || attr(og, "content") || inlineText(h1) || new URL(url).hostname).slice(0, 300);
  const baseNode = find(doc, (n) => tag(n) === "base" && Boolean(attr(n, "href")));
  const base = (baseNode && publicLink(attr(baseNode, "href"), url)) || url;
  const body = find(doc, (n) => tag(n) === "body") || doc;

  const candidates = findAll(body, (n) =>
    tag(n) === "article" || tag(n) === "main" || attr(n, "role") === "main" ||
    ["content", "main-content", "mw-content-text", "article", "article-content", "js_content", "bodyContent"].includes(attr(n, "id")),
  );
  let best = "";
  for (const c of candidates.slice(0, 20)) {
    const text = normalizeText(toText(c));
    if (text.length > best.length && text.length < 200000) best = text;
  }
  // Remove boilerplate from the fallback body extraction.
  const fallback = normalizeText(
    (function extract(n: N, depth: number): string {
      if (!n || depth > 150) return "";
      const t = tag(n);
      if (["nav", "footer", "aside"].includes(t)) return "";
      if (n.nodeName === "#text") return String(n.value || "").replace(/\s+/g, " ");
      if (dropTags.has(t) || hidden(n)) return "";
      if (t === "br") return "\n";
      if (/^h[1-6]$/.test(t) || t === "li" || t === "pre" || t === "table") return toText(n, depth);
      const inner = children(n).map((c) => extract(c, depth + 1)).join("");
      return blockTags.has(t) ? `\n${inner}\n` : inner;
    })(body, 0),
  );
  const content = (best.length >= 300 ? best : fallback || best).slice(0, 100000);

  const links: { title: string; url: string }[] = [];
  const seen = new Set<string>();
  for (const a of findAll(body, (n) => tag(n) === "a")) {
    const href = attr(a, "href");
    if (!href || href.startsWith("#")) continue;
    const link = publicLink(href, base);
    if (!link || seen.has(link)) continue;
    seen.add(link);
    const img = find(a, (n) => tag(n) === "img");
    const label = cleanText(inlineText(a) || attr(a, "title") || attr(a, "aria-label") || attr(img, "alt"));
    links.push({ title: (label || link).slice(0, 200), url: link });
    if (links.length >= 120) break;
  }

  const images: string[] = [];
  let rendered = 0;
  const sanitize = (n: N, depth: number): string => {
    if (!n || depth > 120 || rendered > 600000) return "";
    if (n.nodeName === "#text") {
      const s = escapeHtml(n.value || "");
      rendered += s.length;
      return s;
    }
    const t = tag(n);
    if (!t) return children(n).map((c) => sanitize(c, depth + 1)).join("");
    if (dropTags.has(t) || hidden(n)) return "";
    if (t === "img") {
      const src = attr(n, "src") || attr(n, "data-src");
      const resolved = src ? publicLink(src, base) : null;
      if (!resolved || images.length >= 40) return attr(n, "alt") ? escapeHtml(attr(n, "alt")) : "";
      const idx = images.push(resolved) - 1;
      return `<img src="/api/browser/frame?id=${encodeURIComponent(pageId)}&amp;img=${idx}" alt="${escapeHtml(attr(n, "alt"))}" loading="lazy">`;
    }
    const inner = children(n).map((c) => sanitize(c, depth + 1)).join("");
    if (!allowedTags.has(t)) return inner;
    let attrs = "";
    if (attr(n, "title")) attrs += ` title="${escapeHtml(attr(n, "title"))}"`;
    if (t === "a") {
      const href = attr(n, "href");
      const link = href && !href.startsWith("#") ? publicLink(href, base) : null;
      if (link) {
        // Open links inside the platform's built-in browser.
        attrs += ` href="${escapeHtml(`/?view=browser&url=${encodeURIComponent(link)}`)}" target="_blank" rel="noopener noreferrer" data-url="${escapeHtml(link)}"`;
      }
    }
    if (t === "td" || t === "th") {
      for (const k of ["colspan", "rowspan"]) {
        const v = attr(n, k);
        if (/^\d{1,3}$/.test(v)) attrs += ` ${k}="${v}"`;
      }
    }
    if (voidTags.has(t)) return `<${t}${attrs}>`;
    return `<${t}${attrs}>${inner}</${t}>`;
  };
  const frame = frameDocument(title, children(body).map((c) => sanitize(c, 0)).join(""), url);
  return { title, content, links, frame, images };
}

function storePage(user: User, page: WebPage, frame: string, images: string[]) {
  initAgentStore();
  tx(() => {
    insert("web_pages", {
      id: page.id, user_id: user.id, url: page.url, title: page.title, content: page.content,
      links_json: JSON.stringify(page.links), created_at: page.created_at,
    });
    insert("agent_browser_frames", { page_id: page.id, html: JSON.stringify({ frame, images }) });
  });
  return page;
}

export async function openPage(user: User, input: string, signal?: AbortSignal): Promise<WebPage> {
  const url = normalizeUrl(input).toString();
  const res = await safeFetch(url, { signal });
  const id = uid("web");
  const type = res.contentType.toLowerCase();
  const created_at = now();

  if (type.startsWith("image/")) {
    const mime = type.split(";")[0].trim();
    if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(mime)) return fail("不支持此图片格式");
    const data = `data:${mime};base64,${res.buffer.toString("base64")}`;
    const title = decodeURIComponent(new URL(res.url).pathname.split("/").pop() || new URL(res.url).hostname);
    const page: WebPage = { id, url: res.url, title, content: `图片：${title}`, links: [], created_at };
    return storePage(user, page, frameDocument(title, `<img src="${data}" alt="${escapeHtml(title)}">`, res.url), []);
  }

  if (type.includes("application/pdf") || res.buffer.subarray(0, 5).toString() === "%PDF-") {
    const text = await extractPdf(res.buffer);
    const title = safeDecode(new URL(res.url).pathname.split("/").pop() || "PDF 文档");
    const page: WebPage = { id, url: res.url, title, content: text || "此 PDF 没有可提取的文本。", links: [], created_at };
    return storePage(user, page, frameDocument(title, `<h1>${escapeHtml(title)}</h1><div class="plain">${escapeHtml(page.content)}</div>`, res.url), []);
  }

  const decoded = decodeBody(res);
  const isHtml = type.includes("html") || type.includes("xml") && /<html|<body/i.test(decoded.slice(0, 2000)) ||
    (!type && /<(!doctype|html|body|head)/i.test(decoded.slice(0, 2000)));
  if (isHtml) {
    const ex = extractHtml(decoded, res.url, id);
    let content = ex.content;
    if (!content) {
      const doc: N = parse5.parse(decoded);
      const desc = find(doc, (n) => tag(n) === "meta" && ["description", "og:description"].includes(attr(n, "name") || attr(n, "property")));
      content = attr(desc, "content") || "此网页没有可提取的正文，可能需要启用脚本或登录后才能查看。";
    }
    const page: WebPage = { id, url: res.url, title: ex.title, content, links: ex.links, created_at };
    return storePage(user, page, ex.frame, ex.images);
  }
  if (type.startsWith("text/") || type.includes("json") || type.includes("xml")) {
    const content = decoded.slice(0, 100000);
    const title = safeDecode(new URL(res.url).pathname.split("/").pop() || "") || new URL(res.url).hostname;
    const page: WebPage = { id, url: res.url, title, content, links: [], created_at };
    return storePage(user, page, frameDocument(title, `<div class="plain">${escapeHtml(content)}</div>`, res.url), []);
  }
  return fail(`不支持打开此类型的网页内容（${type.split(";")[0] || "未知类型"}）`, 415);
}

function safeDecode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

async function extractPdf(buffer: Buffer): Promise<string> {
  try {
    const { extractUnits } = await import("@/lib/platform/convert");
    const units = await extractUnits(buffer, "pdf");
    return units.map((u) => u.text).join("\n\n").slice(0, 100000);
  } catch {
    return fail("无法提取此在线 PDF 的文本，请下载后上传到资料库", 415);
  }
}

export function getPage(user: User, id: string): WebPage {
  initAgentStore();
  const p = get("SELECT * FROM web_pages WHERE id=? AND user_id=?", [id, user.id]);
  if (!p) return fail("网页不存在或无权访问", 404);
  return {
    id: p.id, url: p.url, title: p.title, content: p.content,
    links: parse(p.links_json, []), created_at: p.created_at,
  };
}

export function browserHistory(user: User) {
  initAgentStore();
  return all("SELECT id,url,title,created_at FROM web_pages WHERE user_id=? ORDER BY created_at DESC LIMIT 100", [user.id]);
}

export async function frameResponse(user: User, id: string, image: string | null, signal?: AbortSignal): Promise<Response> {
  const page = getPage(user, id);
  const row = get("SELECT html FROM agent_browser_frames WHERE page_id=?", [id]);
  const stored = parse<{ frame: string; images: string[] }>(row?.html, { frame: "", images: [] });
  if (image !== null) {
    const idx = Number(image);
    if (!Number.isInteger(idx) || idx < 0 || idx >= stored.images.length) return fail("图片不存在", 404);
    const res = await safeFetch(stored.images[idx], { signal, maxBytes: 3 * 1024 * 1024, accept: "image/*" });
    const mime = res.contentType.split(";")[0].trim().toLowerCase();
    if (!["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"].includes(mime)) return fail("不支持此图片格式", 415);
    return new Response(new Uint8Array(res.buffer), {
      headers: {
        "Content-Type": mime,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cache-Control": "private, max-age=3600",
      },
    });
  }
  const html = stored.frame || frameDocument(page.title, `<h1>${escapeHtml(page.title)}</h1><div class="plain">${escapeHtml(page.content)}</div>`, page.url);
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-popups allow-popups-to-escape-sandbox",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "private, no-store",
    },
  });
}

function bingTarget(href: string): string | null {
  const link = publicLink(href, "https://www.bing.com");
  if (!link) return null;
  try {
    const u = new URL(link);
    if (/(^|\.)bing\.com$/.test(u.hostname) && u.pathname.startsWith("/ck/")) {
      const encoded = u.searchParams.get("u");
      if (encoded?.startsWith("a1")) {
        return publicLink(Buffer.from(encoded.slice(2), "base64url").toString("utf8"));
      }
    }
    return link;
  } catch {
    return link;
  }
}

async function searchBing(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const res = await safeFetch(`https://cn.bing.com/search?q=${encodeURIComponent(query)}&setlang=zh-CN&count=10`, { signal, timeoutMs: 8000 });
  const doc: N = parse5.parse(decodeBody(res));
  const out: SearchResult[] = [];
  for (const li of findAll(doc, (n) => tag(n) === "li" && hasClass(n, "b_algo"))) {
    const h2 = find(li, (n) => tag(n) === "h2");
    const a = h2 && find(h2, (n) => tag(n) === "a");
    if (!a) continue;
    const url = bingTarget(attr(a, "href"));
    const p = find(li, (n) => tag(n) === "p") || find(li, (n) => hasClass(n, "b_caption"));
    if (url) out.push({ title: cleanText(inlineText(a)), url, snippet: cleanText(inlineText(p)).slice(0, 500) });
  }
  return out;
}

async function searchBingRss(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const res = await safeFetch(`https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss`, { signal, timeoutMs: 8000 });
  const xml = decodeBody(res);
  const out: SearchResult[] = [];
  const decode = (s: string) => {
    const cdata = /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(s.trim());
    const raw = cdata ? cdata[1] : s;
    return cleanText(inlineText(parse5.parseFragment(raw)));
  };
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const item = m[1];
    const pick = (name: string) => decode(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(item)?.[1] || "");
    const url = publicLink(pick("link"));
    if (url) out.push({ title: pick("title"), url, snippet: pick("description").slice(0, 500) });
  }
  return out;
}

async function searchDuckDuckGo(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const res = await safeFetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, { signal, timeoutMs: 8000 });
  const doc: N = parse5.parse(decodeBody(res));
  const out: SearchResult[] = [];
  for (const block of findAll(doc, (n) => hasClass(n, "result") && !hasClass(n, "result--ad"))) {
    const a = find(block, (n) => tag(n) === "a" && hasClass(n, "result__a"));
    if (!a) continue;
    let href = attr(a, "href");
    try {
      const u = new URL(href, "https://duckduckgo.com");
      href = u.searchParams.get("uddg") || u.toString();
    } catch {}
    const url = publicLink(href);
    const snippet = find(block, (n) => hasClass(n, "result__snippet"));
    if (url) out.push({ title: cleanText(inlineText(a)), url, snippet: cleanText(inlineText(snippet)).slice(0, 500) });
  }
  return out;
}

async function searchWikipedia(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const lang = /[\u3400-\u9fff]/.test(query) ? "zh" : "en";
  const search = async (l: string) => {
    const res = await safeFetch(
      `https://${l}.wikipedia.org/w/api.php?action=query&list=search&format=json&utf8=1&srlimit=8&srsearch=${encodeURIComponent(query)}`,
      { signal, timeoutMs: 6000, accept: "application/json" },
    );
    const data = JSON.parse(decodeBody(res));
    return (data.query?.search || []).map((r: any) => ({
      title: `${r.title} - 维基百科`,
      url: `https://${l}.wikipedia.org/wiki/${encodeURIComponent(String(r.title).replace(/ /g, "_"))}`,
      snippet: cleanText(inlineText(parse5.parseFragment(String(r.snippet || "")))),
    })) as SearchResult[];
  };
  try {
    const r = await search(lang);
    if (r.length || lang === "en") return r;
  } catch (e) {
    if (signal?.aborted || lang === "en") throw e;
  }
  return search("en");
}

async function searchBaidu(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const res = await safeFetch(`https://www.baidu.com/s?wd=${encodeURIComponent(query)}&rn=10`, { signal, timeoutMs: 8000 });
  const doc: N = parse5.parse(decodeBody(res));
  const out: SearchResult[] = [];
  for (const block of findAll(doc, (n) => hasClass(n, "result") || hasClass(n, "c-container"))) {
    const h3 = find(block, (n) => tag(n) === "h3");
    const a = h3 && find(h3, (n) => tag(n) === "a");
    if (!a) continue;
    const url = publicLink(attr(block, "mu")) || publicLink(attr(a, "href"), "https://www.baidu.com");
    if (!url) continue;
    const text = cleanText(inlineText(block));
    const title = cleanText(inlineText(a));
    out.push({ title, url, snippet: text.replace(title, "").slice(0, 400) });
  }
  return out;
}

const searchCache = new Map<string, { at: number; results: SearchResult[]; engine: string }>();

export async function webSearchDetailed(queryInput: string, signal?: AbortSignal): Promise<{ results: SearchResult[]; engine: string }> {
  const query = String(queryInput || "").trim();
  if (!query) return fail("请输入搜索内容");
  if (query.length > 500) return fail("搜索内容过长");
  const cached = searchCache.get(query);
  if (cached && Date.now() - cached.at < 5 * 60_000) return { results: cached.results, engine: cached.engine };

  const engines: [string, (q: string, s?: AbortSignal) => Promise<SearchResult[]>][] = [
    ["Bing", searchBing],
    ["DuckDuckGo", searchDuckDuckGo],
    ["Bing RSS", searchBingRss],
    ["百度", searchBaidu],
    ["维基百科", searchWikipedia],
  ];

  // Start with the primary engine, then race fallbacks if it fails or is slow.
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let started = 0;
    let finished = 0;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (done) return;
      done = true;
      cleanup();
      controller.abort();
      reject(signal?.reason || new Error("操作已取消"));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    const launch = () => {
      if (done || started >= engines.length) return;
      if (timer) clearTimeout(timer);
      const [name, fn] = engines[started++];
      timer = setTimeout(launch, 3500);
      fn(query, combined)
        .then((results) => {
          if (done) return;
          const seen = new Set<string>();
          const unique = results.filter((r) => {
            if (!r.title || !r.url || seen.has(r.url)) return false;
            seen.add(r.url);
            return true;
          }).slice(0, 10);
          if (unique.length) {
            done = true;
            cleanup();
            if (searchCache.size > 100) searchCache.delete(searchCache.keys().next().value as string);
            searchCache.set(query, { at: Date.now(), results: unique, engine: name });
            resolve({ results: unique, engine: name });
            controller.abort();
          }
        })
        .catch(() => {})
        .finally(() => {
          finished++;
          if (done) return;
          if (finished === engines.length) {
            done = true;
            cleanup();
            reject(new Error("暂时无法获取网络搜索结果，请稍后重试"));
          } else if (started < engines.length && finished === started) {
            launch();
          }
        });
    };
    launch();
  });
}

export async function webSearch(query: string, signal?: AbortSignal) {
  const { results } = await webSearchDetailed(query, signal);
  return { results };
}

export function clearBrowserHistory(user: User, id?: string | null) {
  initAgentStore();
  tx(() => {
    if (id) {
      getPage(user, id);
      run("DELETE FROM agent_browser_frames WHERE page_id=?", [id]);
      run("DELETE FROM web_pages WHERE id=? AND user_id=?", [id, user.id]);
    } else {
      run("DELETE FROM agent_browser_frames WHERE page_id IN (SELECT id FROM web_pages WHERE user_id=?)", [user.id]);
      run("DELETE FROM web_pages WHERE user_id=?", [user.id]);
    }
  });
}
