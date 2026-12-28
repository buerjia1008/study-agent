"use client";

import { createContext, useContext } from "react";
import type { Navigate, NavParams } from "../shared/api";

export type AgentContext = {
  file_id?: string;
  page?: number;
  selection?: string;
  web_page_id?: string;
};
export type AskOptions = {
  prompt?: string;
  courseId?: string;
  context?: AgentContext;
};

export type AppContextValue = {
  user: any;
  staff: boolean;
  admin: boolean;
  courses: any[];
  classes: any[];
  view: string;
  params: Record<string, string>;
  courseId: string;
  navigate: Navigate;
  setParams: (params: NavParams, replace?: boolean) => void;
  refreshSession: () => Promise<void>;
  ask: (o?: AskOptions) => void;
  openFile: (file: any, page?: number) => void;
  reportContext: (ctx: { courseId?: string; file_id?: string; page?: number; title?: string } | null) => void;
};

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const c = useContext(AppContext);
  if (!c) throw new Error("页面上下文不可用");
  return c;
}
export const useOptionalApp = () => useContext(AppContext);

export function courseFilter(courseId?: string) {
  return courseId ? { course_id: courseId } : {};
}

export function CourseSelect({
  value, onChange, all = true, className = "", courses: custom,
}: {
  value: string; onChange: (v: string) => void; all?: boolean; className?: string; courses?: any[];
}) {
  const { courses } = useApp();
  const list = custom || courses;
  return (
    <select className={`select ${className}`} value={value || ""} onChange={(e) => onChange(e.target.value)} aria-label="选择课程" required={!all}>
      {all ? <option value="">全部课程</option> : !value ? <option value="">请选择课程</option> : null}
      {list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
  );
}

export function useCourseFilter(): [string, (v: string) => void] {
  const { params, setParams } = useApp();
  return [params.course || "", (v: string) => setParams({ course: v || null })];
}

export function homeworkStatus(h: any): string {
  if (!h) return "missing";
  return h.submission?.status || "missing";
}
export function studentHomeworkDone(h: any) {
  return ["submitted", "graded", "completed"].includes(h?.submission?.status);
}
export function attemptDone(a: any) {
  return !!a && a.status !== "in_progress" && a.status !== "not_started";
}
export function assessmentConfig(a: any): Record<string, any> {
  if (!a) return {};
  let c = a.config ?? a.config_json ?? {};
  if (typeof c === "string") {
    try { c = JSON.parse(c); } catch { c = {}; }
  }
  return c && typeof c === "object" ? c : {};
}
export function timeLimitOf(a: any): number {
  const c = assessmentConfig(a);
  return Number(c.time_limit ?? c.timeLimit ?? c.duration ?? a?.time_limit ?? 0) || 0;
}

export function normalizeMastery(values: any[]): (v: any) => number | null {
  const nums = values.filter((v) => v !== null && v !== undefined && v !== "").map(Number).filter(Number.isFinite);
  const fractional = nums.length > 0 && nums.some((n) => n > 0) && nums.every((n) => n <= 1) && nums.some((n) => !Number.isInteger(n));
  return (v: any) => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    return Math.max(0, Math.min(100, fractional ? n * 100 : n));
  };
}
