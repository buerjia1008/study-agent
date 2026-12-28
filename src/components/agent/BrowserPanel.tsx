"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, Check, ClockArrowLeft,
  ExternalLink, Globe, GraduationCap, House, Link, Monitor, NotebookPen,
  RefreshCw, Search, Sparkles, X, CircleX,
} from "lucide-react";
import { request, rpc, type Navigate, formatDate } from "../shared/api";
import {
  CopyButton, Modal, WebPage, domainOf, errMsg, parseMaybe, post, safeImage, safeUrl,
} from "./common";
import Markdown from "./Markdown";
import "./agent.css";

export type BrowserPanelProps = {
  user: any;
  navigate: Navigate;
  initialUrl?: string;
  pageId?: string;
  onAskAgent?: (page: { id: string; url: string; title: string }) => void;
};

type SearchResult = { title: string; url: string; snippet: string };
type Entry =
  | { type: "home" }
  | { type: "page"; page: WebPage }
  | { type: "search"; query: string; results: SearchResult[] };
type HistoryItem = { id: string; url: string; title: string; created_at: string };

const bookmarks = [
  { title: "维基百科", description: "查阅百科知识与概念定义", url: "https://zh.wikipedia.org/", mark: "W", color: "#334155" },
  { title: "Khan Academy", description: "免费课程与互动练习", url: "https://zh.khanacademy.org/", mark: "K", color: "#0d9488" },
  { title: "MDN Web Docs", description: "Web 开发技术文档", url: "https://developer.mozilla.org/zh-CN/", mark: "M", color: "#2563eb" },
  { title: "中国大学MOOC", description: "浏览高校精品在线课程", url: "https://www.icourse163.org/", mark: "慕", color: "#db2777" },
  { title: "国家智慧教育平台", description: "汇集优质公共教育资源", url: "https://www.smartedu.cn/", mark: "教", color: "#ea580c" },
  { title: "arXiv", description: "检索学术预印本论文", url: "https://arxiv.org/", mark: "A", color: "#b91c1c" },
  { title: "Google 学术", description: "搜索论文与研究资料", url: "https://scholar.google.com/", mark: "G", color: "#4f46e5" },
  { title: "中国知网", description: "查找中文学术文献", url: "https://www.cnki.net/", mark: "知", color: "#0369a1" },
];

function classify(input: string): { type: "url" | "search"; value: string } {
  const s = input.trim();
  if (/^https?:\/\//i.test(s)) return { type: "url", value: s };
  if (/^(javascript|data|file|vbscript|blob|mailto):/i.test(s)) {
    throw new Error("仅支持访问 HTTP 或 HTTPS 网页");
  }
  if (!/\s/.test(s) && (
    /^(?:www\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#].*)?$/i.test(s) ||
    /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:[/?#].*)?$/.test(s)
  )) {
    return { type: "url", value: `https://${s}` };
  }
  return { type: "search", value: s };
}

function normalizePage(data: any): WebPage {
  const p = data?.page || data;
  if (!p || !p.id) throw new Error("未能读取网页内容");
  const links = parseMaybe(p.links ?? p.links_json ?? []);
  return {
    ...p,
    id: String(p.id),
    title: p.title || domainOf(p.url) || "网页",
    content: typeof p.content === "string" ? p.content : "",
    links: Array.isArray(links) ? links.filter((l: any) => l && safeUrl(l.url)) : [],
  };
}

function entryAddress(e?: Entry): string {
  if (!e) return "";
  if (e.type === "page") return e.page.url;
  if (e.type === "search") return e.query;
  return "";
}

function BrowserFrame({
  page,
  frameRef,
  onLoad,
}: {
  page: WebPage;
  frameRef: React.RefObject<HTMLIFrameElement | null>;
  onLoad: () => void;
}) {
  const source = `/api/browser/frame?id=${encodeURIComponent(page.id)}`;
  const [html, setHtml] = useState<string | null>(null);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    // Keep links inside the embedded browser instead of navigating the whole platform.
    void fetch(source, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error("frame");
        return res.text();
      })
      .then((text) => {
        if (controller.signal.aborted) return;
        const doc = new DOMParser().parseFromString(text, "text/html");
        doc.querySelectorAll("script, base, meta[http-equiv]").forEach((el) => el.remove());
        const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)))
          .map((b) => b.toString(16).padStart(2, "0")).join("");
        const policy = doc.createElement("meta");
        policy.httpEquiv = "Content-Security-Policy";
        policy.content = `default-src 'none'; img-src ${window.location.origin} data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'`;
        doc.head.prepend(policy);
        const script = doc.createElement("script");
        script.setAttribute("nonce", nonce);
        script.textContent = `
          document.addEventListener('click', function(event) {
            var target = event.target;
            var a = target && target.closest ? target.closest('a') : null;
            if (!a) return;
            var href = a.getAttribute('href') || '';
            if (href.charAt(0) === '#') return;
            event.preventDefault();
            var url = a.getAttribute('data-url');
            if (!url) {
              try {
                var parsed = new URL(href, ${JSON.stringify(window.location.origin)});
                if (parsed.origin === ${JSON.stringify(window.location.origin)} && parsed.searchParams.get('view') === 'browser') {
                  url = parsed.searchParams.get('url');
                } else if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                  url = parsed.href;
                }
              } catch (_) {}
            }
            if (url && /^https?:\\/\\//i.test(url)) {
              parent.postMessage({ type: 'browser:open', url: url }, '*');
            }
          }, true);
        `;
        doc.body.appendChild(script);
        setHtml("<!DOCTYPE html>" + doc.documentElement.outerHTML);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFallback(true);
      });
    return () => controller.abort();
  }, [source]);

  return (
    <iframe
      ref={frameRef}
      {...(html !== null ? { srcDoc: html } : fallback ? { src: source } : {})}
      title={page.title}
      sandbox="allow-scripts allow-forms allow-popups"
      referrerPolicy="no-referrer"
      onLoad={() => {
        if (html !== null || fallback) onLoad();
      }}
      className="ag-frame"
    />
  );
}

export default function BrowserPanel({
  user, navigate, initialUrl, pageId, onAskAgent, courseId, onPageChange,
}: BrowserPanelProps & {
  courseId?: string;
  onPageChange?: (page: { id: string; url: string; title: string }) => void;
}) {
  const [stack, setStack] = useState<{ entries: Entry[]; index: number }>({
    entries: [{ type: "home" }], index: 0,
  });
  const stackRef = useRef(stack);
  const current = stack.entries[stack.index] || { type: "home" as const };
  const page = current.type === "page" ? current.page : null;

  const [address, setAddress] = useState(initialUrl || "");
  const [homeQuery, setHomeQuery] = useState("");
  const [mode, setMode] = useState<"web" | "read">("web");
  const [loading, setLoading] = useState(false);
  const [loadingText, setLoadingText] = useState("");
  const [error, setError] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [historyQuery, setHistoryQuery] = useState("");
  const [linkQuery, setLinkQuery] = useState("");
  const [frameKey, setFrameKey] = useState(0);
  const [frameLoading, setFrameLoading] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteTitle, setNoteTitle] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [noteCourse, setNoteCourse] = useState(courseId || "");
  const [courses, setCourses] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);
  const [noteError, setNoteError] = useState("");
  const [savedPages, setSavedPages] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState("");

  const controllerRef = useRef<AbortController | null>(null);
  const requestSeq = useRef(0);
  const retryRef = useRef<(() => void) | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pageChangeRef = useRef(onPageChange);
  pageChangeRef.current = onPageChange;

  const commit = useCallback((next: { entries: Entry[]; index: number }) => {
    stackRef.current = next;
    setStack(next);
    const e = next.entries[next.index];
    setAddress(entryAddress(e));
    setHistoryOpen(false);
    setError("");
    setLinkQuery("");
    setNotice("");
    if (e?.type === "page") {
      setFrameLoading(true);
      pageChangeRef.current?.({ id: e.page.id, url: e.page.url, title: e.page.title });
    }
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, []);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const d = await request<{ history: HistoryItem[] }>("/api/browser");
      setHistory(Array.isArray(d.history) ? d.history : []);
      setHistoryError("");
    } catch (e) {
      setHistoryError(errMsg(e));
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const cancel = useCallback(() => {
    requestSeq.current++;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setLoading(false);
  }, []);

  const execute = useCallback(async (
    text: string,
    task: (signal: AbortSignal) => Promise<Entry>,
    placement: "push" | "replace" = "push",
  ) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const seq = ++requestSeq.current;
    setLoading(true);
    setLoadingText(text);
    setError("");
    setHistoryOpen(false);
    retryRef.current = () => { void execute(text, task, placement); };
    try {
      const entry = await task(controller.signal);
      if (seq !== requestSeq.current) return;
      const s = stackRef.current;
      if (placement === "replace") {
        const entries = s.entries.slice();
        entries[s.index] = entry;
        commit({ entries, index: s.index });
      } else {
        const entries = [...s.entries.slice(0, s.index + 1), entry].slice(-50);
        commit({ entries, index: entries.length - 1 });
      }
      if (entry.type === "page") void loadHistory();
    } catch (e) {
      if (seq === requestSeq.current && !controller.signal.aborted) setError(errMsg(e));
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        controllerRef.current = null;
      }
    }
  }, [commit, loadHistory]);

  const openUrl = useCallback((url: string, placement: "push" | "replace" = "push") => {
    const target = url.trim();
    if (!target) return;
    setAddress(target);
    void execute(`正在打开 ${domainOf(target) || target}`, async (signal) => ({
      type: "page",
      page: normalizePage(await post("/api/browser", { action: "open", url: target }, signal)),
    }), placement);
  }, [execute]);

  const openPage = useCallback((id: string) => {
    void execute("正在读取网页…", async (signal) => ({
      type: "page",
      page: normalizePage(await request(`/api/browser?id=${encodeURIComponent(id)}`, { signal })),
    }));
  }, [execute]);

  const search = useCallback((query: string, placement: "push" | "replace" = "push") => {
    const q = query.trim();
    if (!q) return;
    setAddress(q);
    void execute(`正在搜索“${q}”`, async (signal) => {
      const d = await post<{ results: SearchResult[] }>("/api/browser", { action: "search", query: q }, signal);
      return {
        type: "search",
        query: q,
        results: (d.results || []).filter((r) => r && safeUrl(r.url)),
      };
    }, placement);
  }, [execute]);

  const submit = useCallback((input: string) => {
    if (!input.trim()) return;
    try {
      const c = classify(input);
      if (c.type === "url") openUrl(c.value);
      else search(c.value);
    } catch (e) {
      setError(errMsg(e));
      retryRef.current = null;
    }
  }, [openUrl, search]);

  const initialRef = useRef<string | null>(null);
  useEffect(() => {
    const signature = JSON.stringify([pageId || "", initialUrl || ""]);
    if (initialRef.current === signature) return;
    initialRef.current = signature;
    if (pageId) {
      const e = stackRef.current.entries[stackRef.current.index];
      if (e?.type === "page" && e.page.id === pageId) return;
      openPage(pageId);
    } else if (initialUrl) {
      submit(initialUrl);
    }
  }, [pageId, initialUrl, openPage, submit]);

  useEffect(() => {
    void loadHistory();
    return () => {
      requestSeq.current++;
      controllerRef.current?.abort();
      initialRef.current = null;
    };
  }, [loadHistory]);

  const openLink = useCallback((url: string) => {
    if (!url) return;
    try {
      const base = page?.url || window.location.origin;
      const resolved = new URL(url, base);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return;
      openUrl(resolved.toString());
    } catch {
      setError("无法打开此链接");
    }
  }, [openUrl, page?.url]);

  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      const d = event.data;
      if (!d || typeof d !== "object") return;
      const type = String(d.type || "");
      if (![
        "browser:open", "browser:navigate", "zhixue:browser:open", "zhixue-browser-navigate",
        "study-agent:navigate", "browser-navigate", "open-url", "navigate",
      ].includes(type)) return;
      if (typeof d.page_id === "string" && d.page_id) {
        openPage(d.page_id);
      } else if (typeof d.url === "string" && /^https?:\/\//i.test(d.url)) {
        openUrl(d.url);
      }
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [openPage, openUrl]);

  const travel = (delta: number) => {
    const s = stackRef.current;
    const index = s.index + delta;
    if (index < 0 || index >= s.entries.length) return;
    cancel();
    commit({ entries: s.entries, index });
  };

  const home = () => {
    cancel();
    const s = stackRef.current;
    if (s.entries[s.index]?.type === "home") {
      setHistoryOpen(false);
      setError("");
      setAddress("");
      return;
    }
    const entries = [...s.entries.slice(0, s.index + 1), { type: "home" } as Entry];
    commit({ entries, index: entries.length - 1 });
  };

  const refresh = () => {
    if (current.type === "page") {
      setFrameKey((k) => k + 1);
      openUrl(current.page.url, "replace");
    } else if (current.type === "search") {
      search(current.query, "replace");
    } else {
      void loadHistory();
    }
  };

  const ask = () => {
    if (!page) return;
    const p = { id: page.id, url: page.url, title: page.title };
    if (onAskAgent) onAskAgent(p);
    else {
      navigate("agent", {
        prompt: `请帮我总结并分析网页《${page.title}》的主要内容。`,
        web_page_id: page.id,
        web_title: page.title,
        web_url: page.url,
      });
    }
  };

  const beginNote = () => {
    if (!page) return;
    const selection = window.getSelection();
    const selected = selection?.toString().trim() || "";
    const inContent = Boolean(selection?.anchorNode && contentRef.current?.contains(selection.anchorNode));
    const body = selected && inContent ? selected : page.content;
    setNoteTitle(page.title);
    setNoteContent(`来源：[${page.title.replace(/[\[\]]/g, "")}](${page.url})\n\n${body}`);
    setNoteCourse(courseId || "");
    setNoteError("");
    setNoteOpen(true);
    void rpc<any[]>("courses.list").then((d) => {
      setCourses(Array.isArray(d) ? d : []);
    }).catch(() => setCourses([]));
  };

  const saveNote = async () => {
    if (!page || saving) return;
    if (!noteTitle.trim()) {
      setNoteError("请输入笔记标题");
      return;
    }
    setSaving(true);
    try {
      await rpc("notes.save", {
        title: noteTitle.trim(),
        content: noteContent,
        ...(noteCourse ? { course_id: noteCourse } : {}),
      });
      setSavedPages((s) => ({ ...s, [page.id]: true }));
      setNoteOpen(false);
      setNotice("网页内容已保存到学习笔记");
    } catch (e) {
      setNoteError(errMsg(e));
    } finally {
      setSaving(false);
    }
  };

  const filteredHistory = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    return history.filter((h) => !q || `${h.title} ${h.url}`.toLowerCase().includes(q));
  }, [history, historyQuery]);

  const filteredLinks = useMemo(() => {
    const q = linkQuery.trim().toLowerCase();
    return (page?.links || []).filter((l) => !q || `${l.title} ${l.url}`.toLowerCase().includes(q));
  }, [page, linkQuery]);

  return (
    <div className="ag-browser">
      <div className="ag-browser-toolbar">
        <div className="ag-browser-nav">
          <button type="button" className="ag-icon" aria-label="后退" title="后退"
            disabled={stack.index <= 0} onClick={() => travel(-1)}><ArrowLeft size={17} /></button>
          <button type="button" className="ag-icon" aria-label="前进" title="前进"
            disabled={stack.index >= stack.entries.length - 1} onClick={() => travel(1)}><ArrowRight size={17} /></button>
          {loading ? (
            <button type="button" className="ag-icon" aria-label="停止加载" title="停止加载"
              onClick={() => { cancel(); setAddress(entryAddress(current)); }}><X size={17} /></button>
          ) : (
            <button type="button" className="ag-icon" aria-label="刷新" title="刷新" onClick={refresh}>
              <RefreshCw size={16} />
            </button>
          )}
          <button type="button" className="ag-icon" aria-label="浏览器首页" title="浏览器首页" onClick={home}>
            <House size={16} />
          </button>
        </div>
        <form className="ag-address" onSubmit={(e) => { e.preventDefault(); submit(address); }}>
          {page ? <Globe size={14} /> : <Search size={14} />}
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            placeholder="输入网址或搜索内容"
            aria-label="网址或搜索内容"
            spellCheck={false}
          />
          {address && (
            <button type="button" className="ag-address-clear" aria-label="清空地址栏"
              onClick={() => setAddress("")}><X size={13} /></button>
          )}
        </form>
        <button type="button" className={`ag-icon ${historyOpen ? "active" : ""}`}
          aria-label="浏览历史" title="浏览历史" aria-pressed={historyOpen}
          onClick={() => {
            setHistoryOpen(!historyOpen);
            if (!historyOpen) void loadHistory();
          }}>
          <ClockArrowLeft size={17} />
        </button>
      </div>

      {page && !historyOpen && (
        <div className="ag-browser-subbar">
          <div className="ag-segmented" role="group" aria-label="网页显示方式">
            <button type="button" className={mode === "web" ? "active" : ""}
              aria-pressed={mode === "web"} onClick={() => setMode("web")}>
              <Monitor size={14} />网页
            </button>
            <button type="button" className={mode === "read" ? "active" : ""}
              aria-pressed={mode === "read"} onClick={() => setMode("read")}>
              <BookOpen size={14} />阅读模式
            </button>
          </div>
          <div className="ag-grow" />
          <button type="button" className="ag-action ag-action-primary" onClick={ask} title="询问智能体当前网页">
            <Sparkles size={14} /><span>询问智能体</span>
          </button>
          <button type="button" className="ag-action" onClick={beginNote} title="保存网页内容为笔记">
            {savedPages[page.id] ? <Check size={14} /> : <NotebookPen size={14} />}
            <span>{savedPages[page.id] ? "已保存" : "保存笔记"}</span>
          </button>
          <CopyButton text={page.url} className="ag-hide-narrow" />
          {safeUrl(page.url) && (
            <a className="ag-icon" href={safeUrl(page.url)} target="_blank" rel="noopener noreferrer"
              title="在新窗口打开原网页" aria-label="在新窗口打开原网页">
              <ExternalLink size={15} />
            </a>
          )}
        </div>
      )}

      {loading && (
        <div className="ag-browser-loading" role="status">
          <div className="ag-progress-line" />
          <span className="ag-spinner" />{loadingText}
        </div>
      )}
      {error && (
        <div className="ag-browser-error" role="alert">
          <CircleX size={16} />
          <span>{error}</span>
          {retryRef.current && <button type="button" className="ag-action" onClick={() => retryRef.current?.()}>重试</button>}
          <button type="button" className="ag-icon" aria-label="关闭错误提示" onClick={() => setError("")}><X size={14} /></button>
        </div>
      )}
      {notice && (
        <div className="ag-browser-notice" role="status">
          <Check size={15} /><span>{notice}</span>
          <button type="button" className="ag-action" onClick={() => navigate("notes")}>查看笔记</button>
          <button type="button" className="ag-icon" aria-label="关闭提示" onClick={() => setNotice("")}><X size={14} /></button>
        </div>
      )}

      <div className="ag-browser-content" ref={contentRef}>
        {historyOpen ? (
          <div className="ag-browser-history">
            <div className="ag-section-heading">
              <h3>浏览历史</h3>
              <button type="button" className="ag-icon" onClick={() => setHistoryOpen(false)} aria-label="关闭浏览历史"><X size={16} /></button>
            </div>
            <label className="ag-search">
              <Search size={15} />
              <input value={historyQuery} onChange={(e) => setHistoryQuery(e.target.value)}
                placeholder="搜索浏览历史" aria-label="搜索浏览历史" />
            </label>
            {historyError && <div className="ag-error-box">{historyError}</div>}
            {historyLoading && !history.length ? (
              <div className="ag-empty"><span className="ag-spinner" />正在加载历史记录…</div>
            ) : filteredHistory.length ? (
              <div className="ag-history-list">
                {filteredHistory.map((h) => (
                  <button type="button" key={h.id} onClick={() => openPage(h.id)}>
                    <Globe size={16} />
                    <span><strong>{h.title || domainOf(h.url)}</strong><small>{h.url}</small></span>
                    <time>{formatDate(h.created_at)}</time>
                  </button>
                ))}
              </div>
            ) : (
              <div className="ag-empty">{historyQuery ? "没有匹配的浏览记录" : "还没有浏览记录"}</div>
            )}
          </div>
        ) : current.type === "home" ? (
          <div className="ag-browser-home">
            <div className="ag-browser-hero">
              <div className="ag-browser-hero-icon"><GraduationCap size={27} /></div>
              <h2>探索学习资源</h2>
              <p>搜索知识、阅读网页，并与智学一起整理笔记</p>
              <form className="ag-browser-home-search" onSubmit={(e) => { e.preventDefault(); submit(homeQuery); }}>
                <Search size={18} />
                <input value={homeQuery} onChange={(e) => setHomeQuery(e.target.value)}
                  placeholder="搜索学习内容" aria-label="搜索学习内容" />
                <button type="submit" className="ag-btn ag-btn-primary" disabled={!homeQuery.trim()}>搜索</button>
              </form>
            </div>
            <div className="ag-section-heading"><h3>常用学习网站</h3></div>
            <div className="ag-bookmarks">
              {bookmarks.map((b) => (
                <button type="button" key={b.url} className="ag-bookmark" onClick={() => openUrl(b.url)}>
                  <span className="ag-bookmark-mark" style={{ color: b.color, background: `${b.color}12` }}>{b.mark}</span>
                  <span><strong>{b.title}</strong><small>{b.description}</small></span>
                </button>
              ))}
            </div>
            {history.length > 0 && (
              <>
                <div className="ag-section-heading">
                  <h3>最近访问</h3>
                  <button type="button" className="ag-action" onClick={() => setHistoryOpen(true)}>全部历史<ArrowRight size={13} /></button>
                </div>
                <div className="ag-history-list">
                  {history.slice(0, 5).map((h) => (
                    <button type="button" key={h.id} onClick={() => openPage(h.id)}>
                      <Globe size={16} />
                      <span><strong>{h.title || domainOf(h.url)}</strong><small>{domainOf(h.url)}</small></span>
                      <time>{formatDate(h.created_at, false)}</time>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : current.type === "search" ? (
          <div className="ag-search-results">
            <div className="ag-search-results-head">
              <span>网络搜索</span>
              <h2>{current.query}</h2>
              <p>找到 {current.results.length} 条结果</p>
            </div>
            {current.results.length ? current.results.map((r, i) => (
              <button type="button" className="ag-search-result" key={`${r.url}-${i}`} onClick={() => openLink(r.url)}>
                <span className="ag-result-domain"><Globe size={13} />{domainOf(r.url)}</span>
                <strong>{r.title || r.url}</strong>
                {r.snippet && <span className="ag-result-snippet">{r.snippet}</span>}
                <span className="ag-result-open">在浏览器中打开<ArrowUpRight size={13} /></span>
              </button>
            )) : (
              <div className="ag-empty"><Search size={28} /><strong>没有找到相关网页</strong><span>试试更换关键词，或直接输入网址。</span></div>
            )}
          </div>
        ) : page ? (
          mode === "web" ? (
            <div className="ag-frame-wrap">
              {frameLoading && <div className="ag-frame-loading"><span className="ag-spinner" />正在呈现网页…</div>}
              <BrowserFrame
                key={`${page.id}:${frameKey}`}
                page={page}
                frameRef={iframeRef}
                onLoad={() => setFrameLoading(false)}
              />
              <div className="ag-frame-fallback">
                <span>网页显示不完整？</span>
                <button type="button" onClick={() => setMode("read")}>切换到阅读模式</button>
              </div>
            </div>
          ) : (
            <article className="ag-reader">
              <div className="ag-reader-source"><Globe size={14} />{domainOf(page.url)}<span>·</span>{formatDate(page.created_at)}</div>
              <h1>{page.title}</h1>
              {page.screenshot && safeImage(page.screenshot) && (
                <details className="ag-reader-screenshot">
                  <summary>查看网页截图</summary>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={safeImage(page.screenshot)} alt={`${page.title}的网页截图`} />
                </details>
              )}
              {page.content ? (
                <Markdown onLink={openLink} className="ag-reader-content">{page.content}</Markdown>
              ) : <div className="ag-empty">此网页没有可提取的正文，可切换到网页视图查看。</div>}
              {page.links.length > 0 && (
                <section className="ag-reader-links">
                  <div className="ag-section-heading"><h3><Link size={16} />页面链接 <small>{page.links.length}</small></h3></div>
                  {page.links.length > 8 && (
                    <label className="ag-search">
                      <Search size={14} />
                      <input value={linkQuery} onChange={(e) => setLinkQuery(e.target.value)}
                        placeholder="筛选页面链接" aria-label="筛选页面链接" />
                    </label>
                  )}
                  <div className="ag-link-list">
                    {filteredLinks.map((l, i) => (
                      <button type="button" key={`${l.url}-${i}`} onClick={() => openLink(l.url)}>
                        <span><strong>{l.title || l.url}</strong><small>{domainOf(l.url)}</small></span>
                        <ArrowUpRight size={15} />
                      </button>
                    ))}
                    {!filteredLinks.length && <div className="ag-muted">没有匹配的链接</div>}
                  </div>
                </section>
              )}
            </article>
          )
        ) : null}
      </div>

      {noteOpen && page && (
        <Modal title="保存网页为笔记" icon={<NotebookPen size={20} />} onClose={() => !saving && setNoteOpen(false)}
          footer={<>
            <button type="button" className="ag-btn" disabled={saving} onClick={() => setNoteOpen(false)}>取消</button>
            <button type="button" className="ag-btn ag-btn-primary" disabled={saving} onClick={saveNote}>
              {saving ? "正在保存…" : "保存笔记"}
            </button>
          </>}>
          <div className="ag-form">
            <label className="ag-field"><span>笔记标题</span>
              <input className="ag-input" value={noteTitle} onChange={(e) => setNoteTitle(e.target.value)} />
            </label>
            <label className="ag-field"><span>所属课程</span>
              <select className="ag-input" value={noteCourse} onChange={(e) => setNoteCourse(e.target.value)}>
                <option value="">不关联课程</option>
                {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <label className="ag-field"><span>笔记内容</span>
              <textarea className="ag-input ag-note-textarea" value={noteContent} onChange={(e) => setNoteContent(e.target.value)} />
            </label>
            {noteError && <div className="ag-error-box">{noteError}</div>}
          </div>
        </Modal>
      )}
    </div>
  );
}
