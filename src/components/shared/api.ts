"use client";

export async function request<T = any>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && typeof options.body === "string" && !headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");
  const res = await fetch(url, { ...options, headers });
  let data: any = null;
  const text = await res.text();
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text.slice(0, 200) };
  }
  if (res.status === 401 && typeof window !== "undefined" && !url.includes("/api/auth/")) {
    window.location.href = "/login";
  }
  if (!res.ok) throw new Error(data?.error || `请求失败（${res.status}）`);
  return data as T;
}

export function rpc<T = any>(action: string, params: Record<string, any> = {}): Promise<T> {
  return request<T>("/api/rpc", { method: "POST", body: JSON.stringify({ ...params, action }) });
}

export async function uploadFiles(
  files: File[] | FileList,
  meta: { course_id?: string | null; kind?: "course" | "personal" | "attachment"; folder?: string; chapter?: string } = {},
): Promise<any[]> {
  const form = new FormData();
  Array.from(files).forEach((f) => form.append("file", f));
  Object.entries(meta).forEach(([k, v]) => {
    if (v != null) form.append(k, String(v));
  });
  const data = await request<{ files: any[] }>("/api/files", { method: "POST", body: form });
  return data.files;
}

export function fileUrl(id: string, opts: { download?: boolean; format?: string; page?: number } = {}) {
  const p = new URLSearchParams();
  if (opts.download) p.set("download", "1");
  if (opts.format) p.set("format", opts.format);
  if (opts.page) p.set("page", String(opts.page));
  const q = p.toString();
  return `/api/files/${encodeURIComponent(id)}${q ? "?" + q : ""}`;
}

export function formatDate(value?: string | null, withTime = true): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    ...(withTime ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}),
  });
}

export function formatSize(n?: number): string {
  if (!n) return "0 KB";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const kindLabels: Record<string, string> = {
  pre: "学前测评",
  post: "学后测评",
  ability: "能力测评",
  practice: "自主练习",
};
export const typeLabels: Record<string, string> = {
  single: "单选题",
  multi: "多选题",
  judge: "判断题",
  fill: "填空题",
  essay: "简答题",
};

export type NavParams = Record<string, string | number | null | undefined>;
export type Navigate = (view: string, params?: NavParams) => void;

export function hrefFor(view: string, params: NavParams = {}): string {
  const p = new URLSearchParams({ view });
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  });
  return `/?${p.toString()}`;
}

export function navigateFromLink(link: string, navigate: Navigate) {
  try {
    const u = new URL(link, window.location.origin);
    const view = u.searchParams.get("view");
    if (u.origin === window.location.origin && view) {
      const params: NavParams = {};
      u.searchParams.forEach((v, k) => {
        if (k !== "view") params[k] = v;
      });
      navigate(view, params);
      return;
    }
    window.open(link, "_blank", "noopener,noreferrer");
  } catch {
    window.location.href = link;
  }
}
