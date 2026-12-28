"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check, CheckCircle2, ChevronLeft, ChevronRight, Download, FileText, Image as ImageIcon,
  Maximize, Minimize, NotebookPen, PanelLeft, Pencil, Quote, Sparkles, Star, Trash2,
  ZoomIn, ZoomOut, Search, Music,
} from "lucide-react";
import { rpc, fileUrl, formatDate, formatSize } from "./api";
import {
  arr, Button, cx, Empty, ErrorState, errMsg, extOf, FileIcon, Highlight, Markdown,
  Spinner, toast, toastError, useConfirm,
} from "./ui";
import { useOptionalApp } from "../platform/context";

type Props = {
  fileId: string;
  initialPage?: number;
  compact?: boolean;
  onAskAgent?: (ctx: { file_id: string; page?: number; selection?: string }) => void;
};

export default function FilePreview(props: Props) {
  return <PreviewInner key={props.fileId} {...props} />;
}

function PreviewInner({ fileId, initialPage, compact, onAskAgent }: Props) {
  const app = useOptionalApp();
  const confirm = useConfirm();
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const iframe = useRef<HTMLIFrameElement>(null);

  const [data, setData] = useState<any>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState(initialPage || 1);
  const [pageInput, setPageInput] = useState(String(initialPage || 1));
  const [zoom, setZoom] = useState(100);
  const [mode, setMode] = useState<"original" | "text">("original");
  const [outline, setOutline] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [imageState, setImageState] = useState<"loading" | "done" | "error">("loading");
  const [imageRetry, setImageRetry] = useState(0);
  const [selection, setSelection] = useState("");
  const [notes, setNotes] = useState<any[]>([]);
  const [noteText, setNoteText] = useState("");
  const [editingNote, setEditingNote] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [find, setFind] = useState("");
  const [findOpen, setFindOpen] = useState(false);
  const [html, setHtml] = useState("");
  const [htmlError, setHtmlError] = useState("");
  const [favorite, setFavorite] = useState(false);
  const [completed, setCompleted] = useState(false);

  const initialRef = useRef(initialPage);
  initialRef.current = initialPage;

  useEffect(() => {
    let alive = true;
    setError("");
    rpc("files.get", { id: fileId, progressive: true })
      .then((d) => {
        if (!alive) return;
        setData(d);
        const count = Math.max(1, Number(d.preview?.page_count) || arr(d.units).length || 1);
        const start = Number(initialRef.current || d.file?.last_page || 1);
        setPage(Math.min(count, Math.max(1, start)));
        setNotes(arr(d.notes));
        setFavorite(!!d.file?.favorite);
        setCompleted(!!d.file?.completed);
      })
      .catch((e) => alive && setError(errMsg(e)));
    return () => { alive = false; };
  }, [fileId, retry]);

  const pendingPreview = !!data?.preview?.pending;
  useEffect(() => {
    if (!pendingPreview) return;
    let alive = true;
    rpc("files.get", { id: fileId })
      .then((d) => {
        if (!alive) return;
        setData((prev: any) => ({ ...prev, preview: d.preview }));
        const count = Math.max(1, Number(d.preview?.page_count) || 1);
        setPage((p) => Math.min(p, count));
      })
      .catch(() => {
        if (alive) setData((prev: any) => ({ ...prev, preview: { ...prev.preview, pending: false, warning: "页面预览生成失败，当前显示文档内容。" } }));
      });
    return () => { alive = false; };
  }, [pendingPreview, fileId]);

  const file = data?.file;
  const units: { loc: string; text: string }[] = useMemo(() => arr(data?.units), [data]);
  const type: string = data?.preview?.type || "text";
  const count = Math.max(1, Number(data?.preview?.page_count) || units.length || 1);
  const ext = extOf(file);

  useEffect(() => {
    if (data && initialPage) setPage(Math.min(count, Math.max(1, Number(initialPage) || 1)));
  }, [initialPage]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setPageInput(String(page));
    setSelection("");
    setImageState("loading");
    if (stage.current) stage.current.scrollTop = 0;
  }, [page]);

  const report = app?.reportContext;
  useEffect(() => {
    if (!file || !report) return;
    report({ courseId: file.course_id || undefined, file_id: file.id, page, title: file.title });
  }, [file, page, report]);

  useEffect(() => {
    if (!data) return;
    const t = setTimeout(() => {
      rpc("files.progress", { id: fileId, page }).catch(() => {});
    }, 600);
    return () => clearTimeout(t);
  }, [data, fileId, page]);

  useEffect(() => {
    if (!data || type !== "html") return;
    let alive = true;
    setHtmlError("");
    fetch(fileUrl(fileId, { format: "html" }))
      .then(async (r) => {
        if (!r.ok) {
          const t = await r.text();
          let msg = "文档预览加载失败";
          try { msg = JSON.parse(t).error || msg; } catch {}
          throw new Error(msg);
        }
        return r.text();
      })
      .then((t) => alive && setHtml(t))
      .catch((e) => alive && setHtmlError(errMsg(e)));
    return () => { alive = false; };
  }, [data, fileId, type, retry]);

  useEffect(() => {
    const fn = () => setFullscreen(document.fullscreenElement === root.current && !!root.current);
    document.addEventListener("fullscreenchange", fn);
    return () => document.removeEventListener("fullscreenchange", fn);
  }, []);

  useEffect(() => {
    if (!data || type !== "pages") return;
    for (const p of [page - 1, page + 1]) {
      if (p >= 1 && p <= count) {
        const img = new window.Image();
        img.src = fileUrl(fileId, { format: "page", page: p });
      }
    }
  }, [data, type, page, count, fileId]);

  const go = useCallback((p: number) => {
    if (!Number.isFinite(p)) return;
    setPage(Math.max(1, Math.min(count, Math.round(p))));
  }, [count]);

  // Map the current rendered page to extracted text.
  const unitIndexes = useMemo(() => {
    if (!units.length) return [] as number[];
    if (units.length === count) return [page - 1];
    const exact: number[] = [];
    units.forEach((u, i) => {
      const m = String(u.loc || "").match(/(?:第\s*|page\s*|p\.?\s*|slide\s*)(\d+)/i) || String(u.loc || "").match(/^(\d+)$/);
      if (m && Number(m[1]) === page) exact.push(i);
    });
    if (exact.length) return exact;
    if (type === "html" || type === "audio" || type === "video" || type === "image") {
      if (count === 1) return units.map((_, i) => i);
    }
    if (units.length > count) {
      const start = Math.floor(((page - 1) * units.length) / count);
      const end = Math.floor((page * units.length) / count);
      return Array.from({ length: Math.max(1, end - start) }, (_, i) => start + i);
    }
    return [Math.min(units.length - 1, Math.floor(((page - 1) * units.length) / count))];
  }, [units, count, page, type]);

  const currentText = unitIndexes.map((i) => units[i]?.text || "").filter(Boolean).join("\n\n");
  const currentLoc = units[unitIndexes[0]]?.loc;

  function captureSelection() {
    let s = window.getSelection();
    let text = "";
    if (s && !s.isCollapsed && s.anchorNode && contentRef.current?.contains(s.anchorNode)) text = s.toString();
    try {
      const inner = iframe.current?.contentWindow?.getSelection();
      if (inner && !inner.isCollapsed) text = inner.toString();
    } catch {}
    text = text.trim();
    if (text) setSelection(text.slice(0, 4000));
  }

  useEffect(() => {
    const fn = () => captureSelection();
    document.addEventListener("selectionchange", fn);
    return () => document.removeEventListener("selectionchange", fn);
  }, []);

  function ask(withSelection = false) {
    const ctx = {
      file_id: fileId,
      page,
      ...(withSelection && selection ? { selection } : {}),
    };
    if (onAskAgent) onAskAgent(ctx);
    else if (app) app.ask({ context: ctx });
  }

  async function toggleFavorite() {
    try {
      await rpc("files.progress", { id: fileId, favorite: !favorite });
      setFavorite(!favorite);
      toast(!favorite ? "已收藏" : "已取消收藏");
    } catch (e) { toastError(e); }
  }
  async function toggleCompleted() {
    try {
      await rpc("files.progress", { id: fileId, completed: !completed });
      setCompleted(!completed);
      toast(!completed ? "已标记为学完" : "已标记为未学完");
    } catch (e) { toastError(e); }
  }
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (fullscreen) setFullscreen(false);
      else if (root.current?.requestFullscreen) await root.current.requestFullscreen();
      else setFullscreen(true);
    } catch {
      setFullscreen((v) => !v);
    }
  }

  async function saveNote() {
    if (!noteText.trim()) return;
    setSaving(true);
    try {
      const n = await rpc("notes.save", {
        ...(editingNote ? { id: editingNote.id } : {}),
        course_id: file.course_id || undefined,
        file_id: fileId,
        title: editingNote?.title || `${file.title} · 第 ${page} 页`,
        content: noteText,
      });
      const saved = n?.note || n;
      if (saved?.id) {
        setNotes((prev) => editingNote ? prev.map((x) => x.id === saved.id ? saved : x) : [saved, ...prev]);
      } else {
        const d = await rpc("files.get", { id: fileId });
        setNotes(arr(d.notes));
      }
      setNoteText("");
      setEditingNote(null);
      toast("笔记已保存");
    } catch (e) {
      toastError(e);
    } finally {
      setSaving(false);
    }
  }

  async function deleteNote(n: any) {
    if (!(await confirm({ title: "删除笔记", message: `确定删除「${n.title}」吗？`, confirmText: "删除" }))) return;
    try {
      await rpc("notes.delete", { id: n.id });
      setNotes((prev) => prev.filter((x) => x.id !== n.id));
      if (editingNote?.id === n.id) {
        setEditingNote(null);
        setNoteText("");
      }
      toast("笔记已删除");
    } catch (e) { toastError(e); }
  }

  function quoteToNote() {
    const text = selection || currentText.slice(0, 500);
    if (text) {
      const quoted = text.split("\n").map((l) => `> ${l}`).join("\n");
      setNoteText((prev) => `${prev ? prev + "\n\n" : ""}${quoted}\n\n`);
    }
    setNotesOpen(true);
  }

  const htmlDoc = useMemo(() => {
    if (!html) return "";
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
      body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;color:#1e293b;line-height:1.85;margin:0;padding:40px 48px;font-size:15px;overflow-wrap:anywhere;background:#fff}
      img{max-width:100%;height:auto}table{border-collapse:collapse;max-width:100%;width:100%;margin:16px 0}td,th{border:1px solid #dbe2ea;padding:8px 10px}h1,h2,h3{line-height:1.4;color:#0f172a}
      @media(max-width:600px){body{padding:20px}}
    </style></head><body>${html}</body></html>`;
  }, [html]);

  if (error) return <div className="fp-error"><ErrorState error={error} retry={() => setRetry((r) => r + 1)} /></div>;
  if (!data) return <div className="fp fp-loading"><Spinner label="正在打开资料" /></div>;

  const isMarkdown = ["md", "markdown"].includes(ext);
  const showOriginal = mode === "original" && type !== "text";
  const canAsk = !!onAskAgent || !!app;
  const matches = find.trim()
    ? units.map((u, i) => ({ u, i })).filter(({ u }) => String(u.text || "").toLowerCase().includes(find.trim().toLowerCase()))
    : [];

  function unitToPage(i: number) {
    if (units.length === count) return i + 1;
    const loc = String(units[i]?.loc || "");
    const m = loc.match(/(?:第\s*|page\s*|p\.?\s*|slide\s*)(\d+)/i);
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= count) return Number(m[1]);
    return Math.min(count, Math.floor((i * count) / Math.max(1, units.length)) + 1);
  }

  return (
    <div
      ref={root}
      className={cx("fp", compact && "fp-compact", fullscreen && "fp-fullscreen")}
      tabIndex={0}
      onKeyDown={(e) => {
        const target = e.target as HTMLElement;
        if (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable) return;
        if (e.key === "ArrowLeft") { e.preventDefault(); go(page - 1); }
        if (e.key === "ArrowRight") { e.preventDefault(); go(page + 1); }
      }}
    >
      <div className="fp-header">
        <FileIcon file={file} size={compact ? 16 : 20} />
        <div className="grow fp-title">
          <h2 title={file.title}>{file.title || file.file_name}</h2>
          <div className="muted small">
            {[file.course_name, file.chapter, ext.toUpperCase(), formatSize(file.size)].filter(Boolean).join(" · ")}
          </div>
        </div>
        <div className="row fp-header-actions">
          <button className={cx("icon-btn", favorite && "is-star")} onClick={toggleFavorite} title={favorite ? "取消收藏" : "收藏"} aria-label={favorite ? "取消收藏" : "收藏"}>
            <Star size={18} fill={favorite ? "currentColor" : "none"} />
          </button>
          <button className={cx("btn btn-sm", completed ? "btn-success" : "btn-ghost")} onClick={toggleCompleted} title={completed ? "标记为未学完" : "标记为学完"}>
            {completed ? <CheckCircle2 size={16} /> : <Check size={16} />}
            <span className="fp-label">{completed ? "已学完" : "标记学完"}</span>
          </button>
          <a className="icon-btn" href={fileUrl(fileId, { download: true })} download title="下载原文件" aria-label="下载原文件"><Download size={18} /></a>
          <button className="icon-btn" onClick={toggleFullscreen} title={fullscreen ? "退出全屏" : "全屏阅读"} aria-label={fullscreen ? "退出全屏" : "全屏阅读"}>
            {fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
          </button>
        </div>
      </div>

      <div className="fp-toolbar">
        <div className="row fp-group">
          <button className={cx("icon-btn", outline && "active")} onClick={() => setOutline(!outline)} title="目录" aria-label="目录" aria-pressed={outline}><PanelLeft size={17} /></button>
          <div className="fp-pager">
            <button className="icon-btn" disabled={page <= 1} onClick={() => go(page - 1)} aria-label="上一页"><ChevronLeft size={17} /></button>
            <input
              aria-label="页码"
              value={pageInput}
              inputMode="numeric"
              onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ""))}
              onBlur={() => { if (pageInput) go(Number(pageInput)); setPageInput(String(pageInput ? Math.max(1, Math.min(count, Number(pageInput))) : page)); }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  if (pageInput) go(Number(pageInput));
                  (e.target as HTMLInputElement).blur();
                }
              }}
            />
            <span>/ {count}</span>
            <button className="icon-btn" disabled={page >= count} onClick={() => go(page + 1)} aria-label="下一页"><ChevronRight size={17} /></button>
          </div>
        </div>

        <div className="row fp-group">
          <button className="icon-btn" disabled={zoom <= 50} onClick={() => setZoom((z) => Math.max(50, z - 10))} aria-label="缩小"><ZoomOut size={17} /></button>
          <button className="fp-zoom" onClick={() => setZoom(100)} title="适应宽度">{zoom}%</button>
          <button className="icon-btn" disabled={zoom >= 250} onClick={() => setZoom((z) => Math.min(250, z + 10))} aria-label="放大"><ZoomIn size={17} /></button>
        </div>

        <div className="row fp-group">
          {type !== "text" && (
            <div className="segmented">
              <button className={mode === "original" ? "active" : ""} onClick={() => setMode("original")}><ImageIcon size={14} />原文</button>
              <button className={mode === "text" ? "active" : ""} onClick={() => setMode("text")}><FileText size={14} />文本</button>
            </div>
          )}
          <button className={cx("icon-btn", findOpen && "active")} onClick={() => { setFindOpen(!findOpen); if (findOpen) setFind(""); }} title="在资料中查找" aria-label="在资料中查找"><Search size={17} /></button>
          <button className={cx("btn btn-sm btn-ghost", notesOpen && "active")} onClick={() => setNotesOpen(!notesOpen)} aria-pressed={notesOpen}>
            <NotebookPen size={16} /><span className="fp-label">笔记</span>{notes.length > 0 && <span className="count-dot">{notes.length}</span>}
          </button>
        </div>
      </div>

      {findOpen && (
        <div className="fp-find">
          <div className="search-input">
            <Search size={15} />
            <input autoFocus className="input" placeholder="查找资料中的文字" value={find} onChange={(e) => setFind(e.target.value)} />
          </div>
          {find.trim() && <span className="muted small">{matches.length} 处匹配</span>}
          <div className="fp-find-results">
            {matches.slice(0, 30).map(({ u, i }) => (
              <button key={i} className="btn btn-sm" onClick={() => { go(unitToPage(i)); setMode("text"); }}>
                {u.loc || `第 ${unitToPage(i)} 页`}
              </button>
            ))}
          </div>
        </div>
      )}

      {(data.preview?.pending || data.preview?.warning) && (
        <div role="status" style={{ padding: "8px 16px", background: "#eff6ff", color: "#1d4ed8", fontSize: 13 }}>
          {data.preview.pending ? "当前显示文档文字，原版页面正在生成，完成后会自动切换。" : data.preview.warning}
        </div>
      )}
      <div className="fp-body">
        {outline && (
          <aside className="fp-outline">
            <div className="fp-side-title">内容目录</div>
            {Array.from({ length: count }, (_, i) => i + 1).map((p) => {
              const u = units.length === count ? units[p - 1] : units[Math.min(units.length - 1, Math.floor(((p - 1) * units.length) / count))];
              return (
                <button key={p} className={cx("fp-outline-item", p === page && "active")} onClick={() => go(p)}>
                  {type === "pages" && Math.abs(p - page) <= 12 ? (
                    <img loading="lazy" src={fileUrl(fileId, { format: "page", page: p })} alt="" />
                  ) : null}
                  <span>
                    <strong>第 {p} 页</strong>
                    <small>{String(u?.text || "").replace(/[#*`>]/g, "").slice(0, 64) || u?.loc || ""}</small>
                  </span>
                </button>
              );
            })}
          </aside>
        )}

        <div className="fp-stage" ref={stage}>
          <div ref={contentRef} className="fp-content" onMouseUp={captureSelection} onKeyUp={captureSelection}>
            {showOriginal && type === "pages" && (
              <div className="fp-paper fp-image-paper" style={{ width: `${zoom}%`, maxWidth: zoom <= 100 ? 1000 : undefined }}>
                {imageState === "loading" && <div className="fp-image-loading"><Spinner label="正在加载页面" /></div>}
                {imageState === "error" ? (
                  <Empty
                    title="这一页暂时无法显示"
                    description="可以重试，或切换到文本模式继续阅读。"
                    action={
                      <div className="row">
                        <button className="btn btn-sm" onClick={() => { setImageState("loading"); setImageRetry((r) => r + 1); }}>重试</button>
                        <button className="btn btn-sm btn-primary" onClick={() => setMode("text")}>查看文本</button>
                      </div>
                    }
                  />
                ) : (
                  <img
                    key={`${page}-${imageRetry}`}
                    className={cx("fp-page-image", imageState !== "done" && "is-loading")}
                    src={fileUrl(fileId, { format: "page", page })}
                    alt={`${file.title} 第 ${page} 页`}
                    onLoad={() => setImageState("done")}
                    onError={() => setImageState("error")}
                    draggable={false}
                  />
                )}
              </div>
            )}

            {showOriginal && type === "image" && (
              <div className="fp-image-wrap" style={{ width: `${zoom}%` }}>
                <img src={fileUrl(fileId)} alt={file.title} />
              </div>
            )}

            {showOriginal && type === "html" && (
              htmlError ? <ErrorState error={htmlError} retry={() => setRetry((r) => r + 1)} /> :
              !html ? <Spinner label="正在加载文档" /> :
              <iframe
                ref={iframe}
                className="fp-html"
                title={file.title}
                srcDoc={htmlDoc}
                sandbox="allow-same-origin"
                style={{ width: `${10000 / zoom}%`, height: `${100 / (zoom / 100)}%`, transform: `scale(${zoom / 100})`, transformOrigin: "top left" }}
                onLoad={() => {
                  try {
                    const doc = iframe.current?.contentDocument;
                    doc?.addEventListener("selectionchange", captureSelection);
                    doc?.addEventListener("mouseup", captureSelection);
                  } catch {}
                }}
              />
            )}

            {showOriginal && type === "video" && (
              <div className="fp-media" style={{ width: `${zoom}%` }}>
                <video controls preload="metadata" src={fileUrl(fileId)} />
                {currentText && <div className="fp-paper fp-transcript"><Markdown>{currentText}</Markdown></div>}
              </div>
            )}

            {showOriginal && type === "audio" && (
              <div className="fp-media">
                <div className="fp-audio">
                  <span className="fp-audio-icon"><Music size={28} /></span>
                  <h3>{file.title}</h3>
                  <audio controls preload="metadata" src={fileUrl(fileId)} />
                </div>
                {currentText && <div className="fp-paper fp-transcript"><Markdown>{currentText}</Markdown></div>}
              </div>
            )}

            {!showOriginal && (
              <div className="fp-paper fp-text" style={{ width: `${zoom}%`, maxWidth: zoom <= 100 ? 900 : undefined, fontSize: `${15 * Math.max(0.75, Math.min(zoom, 160) / 100)}px` }}>
                <div className="fp-text-loc">{currentLoc || `第 ${page} 页`}</div>
                {currentText ? (
                  find.trim() ? <div className="prewrap"><Highlight text={currentText} query={find} /></div> :
                  isMarkdown || /(^|\n)#{1,4}\s|\n\|.*\|/.test(currentText) ? <Markdown>{currentText}</Markdown> :
                  <Markdown className="preserve-lines">{currentText}</Markdown>
                ) : (
                  <Empty title="这一页没有可提取的文字" description="可以查看原文或下载文件阅读。" compact />
                )}
              </div>
            )}
          </div>
        </div>

        {notesOpen && (
          <aside className="fp-notes">
            <div className="fp-side-title row between">
              <span>阅读笔记</span>
              <button className="text-btn" onClick={() => setNotesOpen(false)}>收起</button>
            </div>
            <div className="fp-note-editor">
              <div className="row between small muted">
                <span>{editingNote ? "编辑笔记" : `第 ${page} 页`}</span>
                <button className="text-btn" onClick={quoteToNote} disabled={!selection && !currentText}><Quote size={13} />{selection ? "引用所选内容" : "引用本页"}</button>
              </div>
              <textarea className="textarea" rows={5} value={noteText} onChange={(e) => setNoteText(e.target.value)} placeholder="记录重点、疑问或自己的理解…" />
              <div className="row end">
                {editingNote && <button className="btn btn-sm" onClick={() => { setEditingNote(null); setNoteText(""); }}>取消</button>}
                <Button className="btn-primary btn-sm" loading={saving} disabled={!noteText.trim()} onClick={saveNote}>保存笔记</Button>
              </div>
            </div>
            <div className="fp-note-list">
              {notes.length === 0 && <Empty compact title="还没有笔记" description="选中文字即可摘录到笔记中。" />}
              {notes.map((n) => {
                const m = String(n.title || "").match(/第\s*(\d+)\s*页/);
                return (
                  <div className="fp-note" key={n.id}>
                    <button className="fp-note-title" onClick={() => m && go(Number(m[1]))}>{m ? `第 ${m[1]} 页` : n.title}</button>
                    <Markdown>{n.content}</Markdown>
                    <div className="row between">
                      <small className="muted">{formatDate(n.updated_at || n.created_at)}</small>
                      <div className="row gap-xs">
                        <button className="icon-btn tiny" aria-label="编辑笔记" onClick={() => { setEditingNote(n); setNoteText(n.content); }}><Pencil size={13} /></button>
                        <button className="icon-btn tiny" aria-label="删除笔记" onClick={() => deleteNote(n)}><Trash2 size={13} /></button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </aside>
        )}
      </div>

      <div className="fp-footer">
        <div className="fp-selection grow">
          {selection ? (
            <>
              <span className="fp-selected-text" title={selection}>已选：{selection}</span>
              <button className="text-btn" onClick={() => setSelection("")}>清除</button>
            </>
          ) : (
            <div className="fp-reading">
              <div className="progress"><div style={{ width: `${(page / count) * 100}%` }} /></div>
              <span className="muted small">{page} / {count}</span>
            </div>
          )}
        </div>
        {selection && <button className="btn btn-sm" onClick={quoteToNote}><NotebookPen size={15} /><span className="fp-label">摘录</span></button>}
        {canAsk && (
          <>
            {selection && <button className="btn btn-sm btn-primary" onClick={() => ask(true)}><Sparkles size={15} />询问所选内容</button>}
            <button className={cx("btn btn-sm", selection ? "" : "btn-primary")} onClick={() => ask(false)}><Sparkles size={15} />询问本页</button>
          </>
        )}
      </div>
    </div>
  );
}
