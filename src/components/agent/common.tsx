"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, X } from "lucide-react";
import { request } from "../shared/api";

export type Status = "running" | "done" | "error" | "waiting" | "cancelled";
export type AgentEvent = {
  id: string;
  type:
    | "start" | "reasoning" | "text" | "tool" | "plan" | "agent"
    | "citation" | "artifact" | "cards" | "suggestions" | "browser" | "form" | "approval"
    | "status" | "error" | "done";
  delta?: string;
  content?: string;
  status?: Status;
  title?: string;
  parent_id?: string;
  data?: any;
  time?: number;
};
export type Citation = {
  index: number;
  chunk_id?: string;
  file_id?: string;
  title: string;
  loc?: string;
  page?: number;
  text?: string;
  url?: string;
  course_name?: string;
};
export type Artifact = {
  kind: "file" | "homework" | "assessment" | "note" | "mindmap" | "cards" | "chart";
  id?: string;
  title: string;
  link?: string;
  content?: any;
  file?: any;
  [key: string]: any;
};
export type WebPage = {
  id: string;
  url: string;
  title: string;
  content: string;
  links: { title: string; url: string }[];
  screenshot?: string;
  created_at: string;
};
export type AgentContext = {
  file_id?: string;
  page?: number;
  selection?: string;
  web_page_id?: string;
  title?: string;
  url?: string;
};
export type Mode = "auto" | "tutor" | "research" | "practice";

export const modes: { value: Mode; label: string; description: string }[] = [
  { value: "auto", label: "智能模式", description: "自动规划任务并调用所需工具" },
  { value: "tutor", label: "辅导模式", description: "循序渐进讲解概念，引导思考" },
  { value: "research", label: "研究模式", description: "综合课程资料与网络信息深入研究" },
  { value: "practice", label: "练习模式", description: "围绕知识点出题并检验掌握程度" },
];

let counter = 0;
export function localId(prefix = "local") {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}`;
}

export function errMsg(e: unknown): string {
  if (e instanceof Error) {
    if (e.name === "AbortError") return "操作已取消";
    if (e.message === "Failed to fetch") return "网络连接失败，请检查网络后重试";
    return e.message || "操作失败，请重试";
  }
  return typeof e === "string" ? e : "操作失败，请重试";
}

export function post<T = any>(url: string, body: any, signal?: AbortSignal): Promise<T> {
  return request<T>(url, { method: "POST", body: JSON.stringify(body), signal });
}

export function parseMaybe(value: any): any {
  if (typeof value !== "string") return value;
  const s = value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
    try {
      return JSON.parse(s);
    } catch {
      return value;
    }
  }
  return value;
}

export function asText(value: any): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function safeUrl(url?: string | null): string {
  if (!url || typeof url !== "string") return "";
  const s = url.trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith("/") && !s.startsWith("//")) return s;
  return "";
}

export function safeImage(url?: string | null): string {
  if (!url || typeof url !== "string") return "";
  if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml);/i.test(url)) return url;
  return safeUrl(url);
}

export function domainOf(url?: string): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function fileName(f: any): string {
  return f?.title || f?.file_name || f?.name || "未命名文件";
}

export function isImage(f: any): boolean {
  const ext = String(f?.ext || f?.file_name?.split(".").pop() || f?.name?.split(".").pop() || "")
    .replace(/^\./, "")
    .toLowerCase();
  return ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"].includes(ext) ||
    String(f?.type || f?.mime || "").startsWith("image/");
}

export function duration(ms?: number): string {
  if (ms == null || !Number.isFinite(Number(ms))) return "";
  const n = Math.max(0, Number(ms));
  if (n < 1000) return `${Math.round(n)} 毫秒`;
  if (n < 60000) return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)} 秒`;
  return `${Math.floor(n / 60000)} 分 ${Math.round((n % 60000) / 1000)} 秒`;
}

export function mergeEvent(events: AgentEvent[], incoming: AgentEvent): AgentEvent[] {
  const idx = events.findIndex((e) => e.id === incoming.id);
  const prev = idx >= 0 ? events[idx] : undefined;
  const next: AgentEvent = { ...prev, ...incoming };
  if (typeof incoming.delta === "string") {
    next.content = (prev?.content ?? incoming.content ?? "") + incoming.delta;
  } else if (incoming.content === undefined && prev?.content !== undefined) {
    next.content = prev.content;
  }
  if (
    prev?.data && incoming.data &&
    typeof prev.data === "object" && typeof incoming.data === "object" &&
    !Array.isArray(prev.data) && !Array.isArray(incoming.data)
  ) {
    next.data = { ...prev.data, ...incoming.data };
  }
  delete next.delta;
  if (idx < 0) return [...events, next];
  const copy = events.slice();
  copy[idx] = next;
  return copy;
}

export function getCitations(events: AgentEvent[]): Citation[] {
  const map = new Map<number, Citation>();
  for (const e of events) {
    if (e.type !== "citation") continue;
    const list = Array.isArray(e.data?.citations)
      ? e.data.citations
      : e.data && (e.data.file_id || e.data.url)
        ? [e.data]
        : [];
    for (const c of list) {
      if (!c) continue;
      const index = Number(c.index ?? map.size + 1);
      map.set(index, { ...c, index });
    }
  }
  return Array.from(map.values()).sort((a, b) => a.index - b.index);
}

export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall back to the selection-based copy method.
    }
  }
  const el = document.createElement("textarea");
  el.value = text;
  el.style.position = "fixed";
  el.style.opacity = "0";
  document.body.appendChild(el);
  el.select();
  const ok = document.execCommand("copy");
  el.remove();
  if (!ok) throw new Error("复制失败，请手动选择文本复制");
}

export function downloadText(name: string, content: string, type = "text/markdown;charset=utf-8") {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name.replace(/[\\/:*?"<>|]/g, "_");
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CopyButton({
  text,
  label,
  className = "",
}: {
  text: string | (() => string);
  label?: string;
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "done" | "error">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const title = state === "done" ? "已复制" : state === "error" ? "复制失败" : label || "复制";
  return (
    <button
      type="button"
      className={`ag-action ${className}`}
      title={title}
      aria-label={title}
      onClick={async (e) => {
        e.stopPropagation();
        try {
          await copyText(typeof text === "function" ? text() : text);
          setState("done");
        } catch {
          setState("error");
        }
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setState("idle"), 1600);
      }}
    >
      {state === "done" ? <Check size={14} /> : <Copy size={14} />}
      {label ? <span>{state === "idle" ? label : title}</span> : null}
    </button>
  );
}

export function Modal({
  title,
  children,
  onClose,
  footer,
  icon,
  wide = false,
  dismissible = true,
  description,
}: {
  title: React.ReactNode;
  children: React.ReactNode;
  onClose?: () => void;
  footer?: React.ReactNode;
  icon?: React.ReactNode;
  wide?: boolean;
  dismissible?: boolean;
  description?: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!mounted) return;
    const previous = document.activeElement as HTMLElement | null;
    const root = ref.current;
    const first = root?.querySelector<HTMLElement>(
      "[data-autofocus], input:not([type=hidden]), textarea, select, button",
    );
    (first || root)?.focus();
    return () => {
      if (previous && document.contains(previous)) previous.focus({ preventScroll: true });
    };
  }, [mounted]);

  if (!mounted) return null;
  return createPortal(
    <div
      className="ag-modal-backdrop modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && dismissible) closeRef.current?.();
      }}
    >
      <div
        ref={ref}
        className={`ag-modal ${wide ? "ag-modal-wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape" && dismissible && onClose) {
            e.preventDefault();
            onClose();
          }
          if (e.key === "Tab") {
            const items = Array.from(
              ref.current?.querySelectorAll<HTMLElement>(
                'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]',
              ) || [],
            ).filter((el) => el.offsetParent !== null);
            if (!items.length) {
              e.preventDefault();
              return;
            }
            const first = items[0];
            const last = items[items.length - 1];
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault();
              last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <div className="ag-modal-head">
          {icon ? <div className="ag-modal-icon">{icon}</div> : null}
          <div className="ag-modal-heading">
            <h2 id={titleId}>{title}</h2>
            {description ? <div className="ag-modal-desc">{description}</div> : null}
          </div>
          {onClose ? (
            <button type="button" className="ag-icon" onClick={onClose} aria-label="关闭" title="关闭">
              <X size={18} />
            </button>
          ) : null}
        </div>
        <div className="ag-modal-body">{children}</div>
        {footer ? <div className="ag-modal-foot">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

export function relativeTime(value?: string): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const diff = Date.now() - d.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

export function dayGroup(value?: string): string {
  const d = value ? new Date(value) : new Date();
  if (Number.isNaN(d.getTime())) return "更早";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const t = today.getTime();
  if (d.getTime() >= t) return "今天";
  if (d.getTime() >= t - 86_400_000) return "昨天";
  if (d.getTime() >= t - 6 * 86_400_000) return "过去 7 天";
  return "更早";
}
