"use client";

import {
  createContext, useCallback, useContext, useEffect, useId, useRef, useState,
  type ButtonHTMLAttributes, type CSSProperties, type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { lazyModule, useLazy } from "./lazy";
import {
  AlertCircle, CheckCircle2, ChevronLeft, ChevronRight, File as FileIconBase,
  FileAudio, FileImage, FileSpreadsheet, FileText, FileVideo, Inbox,
  Presentation, RefreshCw, Search, Trash2, X, Paperclip, Upload, Download,
} from "lucide-react";
import { rpc, uploadFiles, fileUrl, formatSize, typeLabels } from "./api";

export type Any = any;

export const arr = (v: any): any[] => {
  if (Array.isArray(v)) return v;
  if (v && typeof v === "object") {
    for (const k of ["items", "list", "data", "rows"]) if (Array.isArray(v[k])) return v[k];
  }
  return [];
};
export function obj(v: any): Record<string, any> {
  if (!v) return {};
  if (typeof v === "object") return Array.isArray(v) ? {} : v;
  try {
    const p = JSON.parse(v);
    return p && typeof p === "object" && !Array.isArray(p) ? p : {};
  } catch {
    return {};
  }
}
export const cx = (...v: (string | false | null | undefined)[]) => v.filter(Boolean).join(" ");
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e || "操作失败，请重试"));
export const clamp = (n: number, a = 0, b = 100) => Math.max(a, Math.min(b, Number.isFinite(n) ? n : 0));
export const num = (v: any, fallback = 0) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? fallback : Number(v));
export function fmt(v: any): string {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  return Number.isFinite(n) ? String(Math.round(n * 10) / 10) : "—";
}
export function textOf(v: any): string {
  if (v == null) return "";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.map(textOf).filter(Boolean).join("、");
  return String(v.title ?? v.name ?? v.label ?? v.kp ?? v.chapter ?? v.content ?? v.description ?? "");
}
export const roleLabels: Record<string, string> = { student: "学生", teacher: "教师", admin: "管理员" };
export const difficultyLabels: Record<number, string> = { 1: "简单", 2: "中等", 3: "困难", 4: "较难", 5: "挑战" };
export const courseColors = ["#2563eb", "#0f766e", "#7c3aed", "#c2410c", "#0369a1", "#be185d", "#4f46e5", "#15803d"];
export const courseColor = (c: any) => (c && typeof c.color === "string" && /^#[0-9a-f]{3,8}$/i.test(c.color) ? c.color : "#2563eb");

export function toDate(v?: string | null): Date | null {
  if (!v) return null;
  let s = v;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += "T00:00:00";
  else if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s)) s = s.replace(" ", "T");
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}
const pad = (n: number) => String(n).padStart(2, "0");
export function dayKey(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function toLocalInput(v?: string | null) {
  const d = toDate(v);
  if (!d) return "";
  return `${dayKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function fromLocalInput(v?: string | null) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
export function isOverdue(v?: string | null) {
  const d = toDate(v);
  return !!d && d.getTime() < Date.now();
}
export function dueText(v?: string | null) {
  const d = toDate(v);
  if (!d) return "无截止时间";
  const diff = d.getTime() - Date.now();
  const abs = Math.abs(diff);
  const hours = Math.floor(abs / 3600000);
  if (diff < 0) return hours < 24 ? "已截止" : `已截止 ${Math.floor(hours / 24)} 天`;
  if (hours < 1) return `${Math.max(1, Math.ceil(abs / 60000))} 分钟后截止`;
  if (hours < 24) return `${hours} 小时后截止`;
  return `${Math.ceil(hours / 24)} 天后截止`;
}
export function relativeTime(v?: string | null) {
  const d = toDate(v);
  if (!d) return "";
  const m = Math.floor((Date.now() - d.getTime()) / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return `${m} 分钟前`;
  if (m < 1440) return `${Math.floor(m / 60)} 小时前`;
  if (m < 10080) return `${Math.floor(m / 1440)} 天前`;
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
export function downloadBlob(content: string, name: string, type = "application/json") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function downloadFile(id: string, format?: string) {
  const a = document.createElement("a");
  a.href = fileUrl(id, { download: true, format });
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
}
export async function copyText(text: string) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const t = document.createElement("textarea");
  t.value = text;
  t.style.position = "fixed";
  t.style.opacity = "0";
  document.body.appendChild(t);
  t.select();
  const ok = document.execCommand("copy");
  t.remove();
  if (!ok) throw new Error("复制失败，请手动复制");
}

/* ---------- notifications and confirmation ---------- */

type Toast = { id: number; message: string; type: "success" | "error" | "info" };
let toastId = 0;
export function toast(message: string, type: Toast["type"] = "success") {
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent("study:toast", { detail: { id: ++toastId, message, type } }));
}
export const toastError = (e: unknown) => toast(errMsg(e), "error");

type ConfirmOptions = {
  title: string;
  message?: string;
  confirmText?: string;
  danger?: boolean;
};
const ConfirmContext = createContext<(o: ConfirmOptions) => Promise<boolean>>(async () => false);
export const useConfirm = () => useContext(ConfirmContext);

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [confirmState, setConfirmState] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null);
  const pending = useRef<typeof confirmState>(null);
  useEffect(() => {
    const handler = (e: Event) => {
      const t = (e as CustomEvent<Toast>).detail;
      setToasts((prev) => [...prev.filter((x) => !(x.message === t.message && x.type === t.type)), t].slice(-4));
      setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== t.id)), t.type === "error" ? 6000 : 3200);
    };
    window.addEventListener("study:toast", handler);
    return () => window.removeEventListener("study:toast", handler);
  }, []);
  const confirm = useCallback((o: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      pending.current?.resolve(false);
      const s = { ...o, resolve };
      pending.current = s;
      setConfirmState(s);
    });
  }, []);
  const close = (v: boolean) => {
    pending.current?.resolve(v);
    pending.current = null;
    setConfirmState(null);
  };
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <div className="toast-stack" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.type}`} role={t.type === "error" ? "alert" : "status"}>
            {t.type === "error" ? <AlertCircle size={18} /> : <CheckCircle2 size={18} />}
            <span>{t.message}</span>
            <button className="icon-btn tiny" aria-label="关闭提示" onClick={() => setToasts((p) => p.filter((x) => x.id !== t.id))}>
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
      {confirmState && (
        <Modal
          title={confirmState.title}
          onClose={() => close(false)}
          size="sm"
          footer={
            <>
              <button className="btn" onClick={() => close(false)}>取消</button>
              <button className={`btn ${confirmState.danger === false ? "btn-primary" : "btn-danger"}`} onClick={() => close(true)} autoFocus>
                {confirmState.confirmText || "确认"}
              </button>
            </>
          }
        >
          <p className="confirm-message">{confirmState.message || "此操作无法撤销，请确认是否继续。"}</p>
        </Modal>
      )}
    </ConfirmContext.Provider>
  );
}

/* ---------- data ---------- */

let version = 0;
const listeners = new Set<() => void>();
export function invalidate() {
  version++;
  listeners.forEach((l) => l());
}

export function useData<T = any>(action: string | null, params: Record<string, any> = {}) {
  const key = JSON.stringify(params);
  const [state, setState] = useState<{ key: string; data: T | null; error: string; loading: boolean }>({
    key: "", data: null, error: "", loading: !!action,
  });
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  const fullKey = `${action}:${key}`;
  useEffect(() => {
    const l = () => setTick((t) => t + 1);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  useEffect(() => {
    if (!action) {
      setState({ key: fullKey, data: null, error: "", loading: false });
      return;
    }
    const n = ++seq.current;
    setState((s) => ({
      key: fullKey,
      data: s.key === fullKey ? s.data : null,
      error: "",
      loading: true,
    }));
    rpc<T>(action, JSON.parse(key))
      .then((data) => {
        if (n === seq.current) setState({ key: fullKey, data, error: "", loading: false });
      })
      .catch((e) => {
        if (n === seq.current)
          setState((s) => ({ key: fullKey, data: s.key === fullKey ? s.data : null, error: errMsg(e), loading: false }));
      });
    return () => { seq.current++; };
  }, [action, key, fullKey, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const setData = useCallback((updater: T | ((prev: T | null) => T)) => {
    setState((s) => ({
      ...s,
      data: typeof updater === "function" ? (updater as (prev: T | null) => T)(s.data) : updater,
    }));
  }, []);
  const current = state.key === fullKey;
  return {
    data: current ? state.data : null,
    error: current ? state.error : "",
    loading: current ? state.loading : !!action,
    reload,
    setData,
  };
}
export const dataVersion = () => version;

export function useActions() {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const confirm = useConfirm();
  const run = useCallback(
    async <T = any,>(
      action: string | (() => Promise<T>),
      params: Record<string, any> = {},
      success?: string,
      options?: { silentRefresh?: boolean },
    ): Promise<T | undefined> => {
      if (lock.current) return undefined;
      lock.current = true;
      setBusy(true);
      try {
        const result = typeof action === "function" ? await action() : await rpc<T>(action, params);
        if (success) toast(success);
        if (!options?.silentRefresh) {
          invalidate();
          window.dispatchEvent(new Event("study:changed"));
        }
        return (result ?? true) as T;
      } catch (e) {
        toastError(e);
        return undefined;
      } finally {
        lock.current = false;
        setBusy(false);
      }
    },
    [],
  );
  const remove = useCallback(
    async (action: string, params: Record<string, any>, title: string, message?: string) => {
      const ok = await confirm({ title, message, confirmText: "删除", danger: true });
      if (!ok) return undefined;
      return run(action, params, "已删除");
    },
    [confirm, run],
  );
  return { busy, run, remove, confirm };
}

export function useDebounced<T>(value: T, delay = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return v;
}

/* ---------- basic components ---------- */

const markdownBody = lazyModule(() => import("./MarkdownBody").then((m) => m.default));
export const loadMarkdown = () => { markdownBody.load().catch(() => {}); };
// Text free of any Markdown, HTML, entity or autolink syntax renders identically as one paragraph.
const isPlain = (s: string) => !/[\n\r\t*_~`<&#\[\\$@|]|:\/\/|www\.|^(?:    |\s*(?:[-+=]|\d+[.)]))/i.test(s);

export function Markdown({ children, className }: { children?: any; className?: string }) {
  const content = typeof children === "string" ? children : children == null ? "" : String(children);
  const plain = Boolean(content.trim()) && isPlain(content);
  const Body = useLazy(markdownBody, Boolean(content) && !plain);
  if (!content) return null;
  return (
    <div className={cx("markdown", className)}>
      {plain ? <p>{content.trim()}</p> : Body ? <Body content={content} /> : <p style={{ whiteSpace: "pre-wrap" }}>{content}</p>}
    </div>
  );
}

export function Button({
  loading, children, className, disabled, type = "button", ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { loading?: boolean }) {
  return (
    <button type={type} className={cx("btn", className)} disabled={disabled || loading} {...rest}>
      {loading && <span className="spinner spinner-sm" />}
      {children}
    </button>
  );
}

export function Spinner({ label = "正在加载" }: { label?: string }) {
  return (
    <div className="loading-block" role="status">
      <span className="spinner" />
      <span>{label}</span>
    </div>
  );
}

export function Loading() {
  return (
    <div className="loading-page" role="status" aria-label="正在加载">
      <div className="skeleton skeleton-title" />
      <div className="skeleton skeleton-hero" />
      <div className="grid-3">
        <div className="skeleton skeleton-card" />
        <div className="skeleton skeleton-card" />
        <div className="skeleton skeleton-card" />
      </div>
    </div>
  );
}

export function Empty({
  title = "暂无内容", description, icon, action, compact,
}: {
  title?: string; description?: string; icon?: ReactNode; action?: ReactNode; compact?: boolean;
}) {
  return (
    <div className={cx("empty", compact && "empty-compact")}>
      <div className="empty-icon">{icon || <Inbox size={24} />}</div>
      <div className="empty-title">{title}</div>
      {description && <div className="empty-desc">{description}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: string; retry?: () => void }) {
  return (
    <div className="error-state" role="alert">
      <AlertCircle size={22} />
      <div className="grow">
        <strong>加载失败</strong>
        <p>{error}</p>
      </div>
      {retry && <button className="btn btn-sm" onClick={retry}><RefreshCw size={14} />重试</button>}
    </div>
  );
}

export function State({ q, children }: { q: { data: any; error: string; loading: boolean; reload: () => void }; children: ReactNode }) {
  if (q.data == null) {
    if (q.error) return <ErrorState error={q.error} retry={q.reload} />;
    return <Loading />;
  }
  return (
    <>
      {q.error && <ErrorState error={q.error} retry={q.reload} />}
      {children}
    </>
  );
}

const modalStack: string[] = [];
export function Modal({
  title, children, onClose, footer, size = "md", description,
}: {
  title: ReactNode; children: ReactNode; onClose: () => void; footer?: ReactNode;
  size?: "sm" | "md" | "lg" | "xl"; description?: ReactNode;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!mounted) return;
    const previous = document.activeElement as HTMLElement | null;
    modalStack.push(id);
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const el = ref.current;
    if (el && !el.contains(document.activeElement)) {
      const target = el.querySelector<HTMLElement>("[autofocus], .modal-body input:not([type=hidden]), .modal-body textarea, .modal-body select");
      (target || el).focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      if (modalStack[modalStack.length - 1] !== id) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        closeRef.current();
      }
      if (e.key === "Tab" && ref.current) {
        const items = Array.from(
          ref.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]',
          ),
        ).filter((x) => x.offsetParent !== null);
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      const i = modalStack.indexOf(id);
      if (i >= 0) modalStack.splice(i, 1);
      document.body.style.overflow = modalStack.length ? "hidden" : oldOverflow === "hidden" ? "" : oldOverflow;
      previous?.focus?.({ preventScroll: true });
    };
  }, [mounted, id]);
  if (!mounted) return null;
  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={ref} className={`modal modal-${size}`} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}>
        <div className="modal-header">
          <div className="grow">
            <h2 id={id}>{title}</h2>
            {description && <p className="muted">{description}</p>}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Field({
  label, children, hint, required, className,
}: {
  label: ReactNode; children: ReactNode; hint?: ReactNode; required?: boolean; className?: string;
}) {
  return (
    <label className={cx("field", className)}>
      <span className="field-label">{label}{required && <em>*</em>}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Badge({ children, tone = "default", className }: { children: ReactNode; tone?: string; className?: string }) {
  return <span className={cx("badge", `badge-${tone}`, className)}>{children}</span>;
}

const statusMap: Record<string, [string, string]> = {
  draft: ["草稿", "default"],
  published: ["已发布", "blue"],
  closed: ["已结束", "default"],
  submitted: ["待批改", "amber"],
  graded: ["已批改", "green"],
  completed: ["已完成", "green"],
  returned: ["需修改", "red"],
  in_progress: ["进行中", "blue"],
  pending: ["待审核", "amber"],
  pending_review: ["待批改", "amber"],
  needs_review: ["待批改", "amber"],
  active: ["正常", "green"],
  missing: ["未提交", "default"],
  rejected: ["已拒绝", "red"],
  public: ["已公开", "green"],
  expired: ["已截止", "red"],
};
export function Status({ value, label }: { value?: string | null; label?: string }) {
  const s = statusMap[value || "missing"] || ["未知状态", "default"];
  return <Badge tone={s[1]}>{label || s[0]}</Badge>;
}

export function Progress({ value, color, label }: { value?: number | null; color?: string; label?: boolean }) {
  const v = clamp(num(value));
  return (
    <div className="progress-wrap">
      <div className="progress" role="progressbar" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100}>
        <div style={{ width: `${v}%`, background: color || undefined }} />
      </div>
      {label && <span className="progress-label">{Math.round(v)}%</span>}
    </div>
  );
}

export function Avatar({ name, size = 32, color }: { name?: string; size?: number; color?: string }) {
  const n = name || "学";
  const colors = ["#2563eb", "#0d9488", "#7c3aed", "#d97706", "#db2777", "#0284c7"];
  let h = 0;
  for (const c of n) h = (h + c.charCodeAt(0)) % 997;
  const c = color || colors[h % colors.length];
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: Math.max(11, size * 0.4), color: c, background: `${c}14` } as CSSProperties}>
      {Array.from(n)[0].toUpperCase()}
    </span>
  );
}

export function PageHeader({
  title, description, actions, back,
}: {
  title: ReactNode; description?: ReactNode; actions?: ReactNode; back?: { label: string; onClick: () => void };
}) {
  return (
    <div className="page-header">
      <div className="grow">
        {back && (
          <button className="back-link" onClick={back.onClick}>
            <ChevronLeft size={15} />{back.label}
          </button>
        )}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="row wrap page-actions">{actions}</div>}
    </div>
  );
}

export function Section({
  title, children, action, className, icon, subtitle, flush,
}: {
  title?: ReactNode; children: ReactNode; action?: ReactNode; className?: string;
  icon?: ReactNode; subtitle?: ReactNode; flush?: boolean;
}) {
  return (
    <section className={cx("card section", flush && "section-flush", className)}>
      {(title || action) && (
        <div className="section-header">
          <div className="row grow">
            {icon && <span className="section-icon">{icon}</span>}
            <div className="grow">
              <h2>{title}</h2>
              {subtitle && <p className="muted small">{subtitle}</p>}
            </div>
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Tabs({
  items, value, onChange, className,
}: {
  items: { value: string; label: ReactNode; count?: number }[];
  value: string; onChange: (v: string) => void; className?: string;
}) {
  return (
    <div className={cx("tabs", className)} role="tablist">
      {items.map((i) => (
        <button
          type="button"
          role="tab"
          aria-selected={value === i.value}
          key={i.value}
          className={cx("tab", value === i.value && "active")}
          onClick={() => onChange(i.value)}
        >
          {i.label}
          {i.count !== undefined && <span className="tab-count">{i.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function SearchInput({
  value, onChange, placeholder = "搜索", onSubmit, className,
}: {
  value: string; onChange: (v: string) => void; placeholder?: string; onSubmit?: () => void; className?: string;
}) {
  return (
    <div className={cx("search-input", className)}>
      <Search size={16} />
      <input
        className="input"
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && onSubmit) {
            e.preventDefault();
            onSubmit();
          }
        }}
      />
      {value && (
        <button type="button" className="search-clear" aria-label="清除搜索" onClick={() => onChange("")}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}

export function Pagination({
  page, total, pageSize, onChange,
}: {
  page: number; total: number; pageSize: number; onChange: (p: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="pagination">
      <span className="muted small">共 {total} 条</span>
      <button className="icon-btn" disabled={page <= 1} onClick={() => onChange(page - 1)} aria-label="上一页"><ChevronLeft size={16} /></button>
      <span>{page} / {pages}</span>
      <button className="icon-btn" disabled={page >= pages} onClick={() => onChange(page + 1)} aria-label="下一页"><ChevronRight size={16} /></button>
    </div>
  );
}

export function Stat({
  label, value, unit, icon, tone = "blue", hint, onClick,
}: {
  label: string; value: ReactNode; unit?: string; icon?: ReactNode; tone?: string; hint?: ReactNode; onClick?: () => void;
}) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag className={cx("card stat", !!onClick && "stat-clickable")} onClick={onClick}>
      <div className="row between">
        <span className="stat-label">{label}</span>
        {icon && <span className={`stat-icon tone-${tone}`}>{icon}</span>}
      </div>
      <div className="stat-value">{value}{unit && <small>{unit}</small>}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </Tag>
  );
}

export function extOf(f: any): string {
  const e = String(f?.ext || String(f?.file_name || f?.title || "").split(".").pop() || "");
  return e.replace(/^\./, "").toLowerCase();
}
export function fileCategory(f: any): string {
  const e = extOf(f);
  if (e === "pdf") return "pdf";
  if (["ppt", "pptx", "key"].includes(e)) return "slides";
  if (["doc", "docx", "rtf", "odt"].includes(e)) return "doc";
  if (["xls", "xlsx", "csv", "tsv"].includes(e)) return "sheet";
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"].includes(e)) return "image";
  if (["mp4", "webm", "mov", "mkv", "avi", "mp3", "wav", "m4a", "aac", "ogg", "flac"].includes(e)) return "media";
  if (["md", "markdown", "txt", "html", "htm", "json"].includes(e)) return "text";
  return "other";
}
export const fileCategoryLabels: Record<string, string> = {
  pdf: "PDF 文档", slides: "演示文稿", doc: "文字文档", sheet: "电子表格",
  image: "图片", media: "音视频", text: "文本与讲义", other: "其他文件",
};
export function FileIcon({ file, size = 20 }: { file: any; size?: number }) {
  const c = fileCategory(file);
  const e = extOf(file);
  const Icon =
    c === "slides" ? Presentation :
    c === "sheet" ? FileSpreadsheet :
    c === "image" ? FileImage :
    c === "media" ? (["mp3", "wav", "m4a", "aac", "ogg", "flac"].includes(e) ? FileAudio : FileVideo) :
    c === "other" ? FileIconBase : FileText;
  return (
    <span className={`file-icon file-${c}`} style={{ width: size + 18, height: size + 18 }}>
      <Icon size={size} />
    </span>
  );
}

export function AttachmentList({
  files, onOpen, onRemove,
}: {
  files: any[]; onOpen?: (f: any) => void; onRemove?: (f: any) => void;
}) {
  if (!files?.length) return null;
  return (
    <div className="attachment-list">
      {files.map((f) => (
        <div className="attachment" key={f.id}>
          <FileIcon file={f} size={17} />
          <button type="button" className="attachment-main" onClick={() => onOpen?.(f)} disabled={!onOpen}>
            <strong>{f.title || f.file_name}</strong>
            <small>{extOf(f).toUpperCase()} · {formatSize(f.size)}</small>
          </button>
          <a className="icon-btn" href={fileUrl(f.id, { download: true })} download aria-label="下载附件" title="下载"><Download size={16} /></a>
          {onRemove && (
            <button type="button" className="icon-btn" onClick={() => onRemove(f)} aria-label="移除附件" title="移除"><Trash2 size={16} /></button>
          )}
        </div>
      ))}
    </div>
  );
}

export function AttachmentEditor({
  files, onChange, courseId, onOpen, disabled, onBusy,
}: {
  files: any[]; onChange: (files: any[]) => void; courseId?: string | null;
  onOpen?: (f: any) => void; disabled?: boolean; onBusy?: (b: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const latest = useRef(files);
  latest.current = files;
  async function add(list: FileList | File[] | null) {
    if (!list || !list.length || busy || disabled) return;
    setBusy(true);
    onBusy?.(true);
    try {
      const uploaded = await uploadFiles(Array.from(list), { course_id: courseId || undefined, kind: "attachment" });
      onChange([...latest.current, ...uploaded]);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
      onBusy?.(false);
      if (input.current) input.current.value = "";
    }
  }
  return (
    <div className="col gap-sm">
      <AttachmentList files={files} onOpen={onOpen} onRemove={disabled || busy ? undefined : (f) => onChange(files.filter((x) => x.id !== f.id))} />
      {!disabled && (
        <button
          type="button"
          className={cx("dropzone dropzone-sm", drag && "dragging")}
          disabled={busy}
          onClick={() => input.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); void add(e.dataTransfer.files); }}
        >
          {busy ? <span className="spinner spinner-sm" /> : <Upload size={17} />}
          <span>{busy ? "正在上传…" : "上传附件，或将文件拖到这里"}</span>
        </button>
      )}
      <input ref={input} type="file" multiple hidden onChange={(e) => void add(e.target.files)} />
    </div>
  );
}

export function CheckList({
  items, value, onChange, empty = "暂无可选项",
}: {
  items: { id: string; name: string; description?: string }[];
  value: string[]; onChange: (v: string[]) => void; empty?: string;
}) {
  if (!items.length) return <div className="inline-note">{empty}</div>;
  return (
    <div className="checklist">
      {items.map((i) => (
        <label key={i.id} className={cx("check-item", value.includes(i.id) && "checked")}>
          <input
            type="checkbox"
            checked={value.includes(i.id)}
            onChange={(e) => onChange(e.target.checked ? [...value, i.id] : value.filter((x) => x !== i.id))}
          />
          <span>{i.name}{i.description && <small>{i.description}</small>}</span>
        </label>
      ))}
    </div>
  );
}

export function Toggle({
  checked, onChange, label, description,
}: {
  checked: boolean; onChange: (v: boolean) => void; label: ReactNode; description?: ReactNode;
}) {
  return (
    <label className="toggle-row">
      <span className="grow">
        <strong>{label}</strong>
        {description && <small>{description}</small>}
      </span>
      <input type="checkbox" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function Highlight({ text, query }: { text: string; query?: string }) {
  if (!text) return null;
  if (!query?.trim()) return <>{text}</>;
  const terms = query.trim().split(/\s+/).filter(Boolean).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(${terms.join("|")})`, "gi");
  return (
    <>
      {text.split(re).map((part, i) =>
        i % 2 === 1 ? <mark key={i}>{part}</mark> : <span key={i}>{part}</span>,
      )}
    </>
  );
}

export function questionOptions(q: any): [string, string][] {
  let o = q?.options;
  if (typeof o === "string") {
    try { o = JSON.parse(o); } catch { o = {}; }
  }
  if (q?.type === "judge" && (!o || Object.keys(o).length === 0)) return [["正确", "正确"], ["错误", "错误"]];
  if (Array.isArray(o)) return o.map((v, i) => [String.fromCharCode(65 + i), textOf(v)]);
  return Object.entries(o || {}).map(([k, v]) => [k, textOf(v)]);
}

export function QuestionInput({
  q, index, value, onChange, disabled, result, showAnswer,
}: {
  q: any; index?: number; value?: string; onChange?: (v: string) => void;
  disabled?: boolean; result?: any; showAnswer?: boolean;
}) {
  const options = questionOptions(q);
  const current = value ?? "";
  const selected = q.type === "multi" ? current.split(",").map((s) => s.trim()).filter(Boolean) : [current];
  const choose = (k: string) => {
    if (disabled || !onChange) return;
    if (q.type === "multi") {
      const next = selected.includes(k) ? selected.filter((x) => x !== k) : [...selected, k];
      next.sort();
      onChange(next.join(","));
    } else onChange(k);
  };
  return (
    <div className="question">
      <div className="row wrap question-meta">
        {index !== undefined && <span className="question-index">第 {index + 1} 题</span>}
        <Badge tone="blue">{typeLabels[q.type] || "题目"}</Badge>
        {q.points != null && <span className="muted small">{q.points} 分</span>}
        {q.kp && <span className="muted small">{q.kp}</span>}
        <span className="grow" />
        {result && (
          result.correct === true || result.correct === 1 ? <Badge tone="green">回答正确</Badge> :
          result.correct === false || result.correct === 0 ? <Badge tone="red">回答错误</Badge> :
          <Badge tone="amber">待批改</Badge>
        )}
      </div>
      <Markdown className="question-stem">{q.stem}</Markdown>
      {["single", "multi", "judge"].includes(q.type) ? (
        <div className="question-options" role={q.type === "multi" ? "group" : "radiogroup"}>
          {options.map(([k, v]) => {
            const active = selected.includes(k);
            const correct = showAnswer && String(q.answer ?? "").split(",").map((s) => s.trim()).includes(k);
            return (
              <button
                type="button"
                key={k}
                role={q.type === "multi" ? "checkbox" : "radio"}
                aria-checked={active}
                disabled={disabled || !onChange}
                className={cx("option", active && "selected", correct && "correct", showAnswer && active && !correct && "incorrect")}
                onClick={() => choose(k)}
              >
                <span className={cx("option-key", q.type === "multi" && "multi")}>
                  {q.type === "judge" ? (k === "正确" ? "✓" : "×") : k}
                </span>
                <span className="option-text"><Markdown>{v}</Markdown></span>
              </button>
            );
          })}
        </div>
      ) : (
        q.type === "fill" ? (
          <input className="input" aria-label="填写答案" value={current} disabled={disabled || !onChange} placeholder="请输入答案" onChange={(e) => onChange?.(e.target.value)} />
        ) : (
          <textarea className="textarea" aria-label="作答内容" rows={5} value={current} disabled={disabled || !onChange} placeholder="请写下你的解答过程" onChange={(e) => onChange?.(e.target.value)} />
        )
      )}
      {showAnswer && (
        <div className="answer-explain">
          {q.answer !== undefined && <div><strong>参考答案：</strong><Markdown>{String(q.answer || "—")}</Markdown></div>}
          {Array.isArray(q.accepted_answers) && q.accepted_answers.length > 0 && <div><strong>其他可接受答案：</strong>{q.accepted_answers.join("；")}</div>}
          {q.explanation && <div><strong>解析</strong><Markdown>{q.explanation}</Markdown></div>}
          {result?.feedback && <div><strong>评语</strong><Markdown>{result.feedback}</Markdown></div>}
        </div>
      )}
    </div>
  );
}

export function PaperclipIcon() {
  return <Paperclip size={14} />;
}
