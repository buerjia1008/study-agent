"use client";

import React, { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { ExternalLink } from "lucide-react";
import { hrefFor, rpc, type Navigate, type NavParams } from "../shared/api";
import { AppContext, type AppContextValue } from "../platform/context";
import { refreshActionCards } from "./ActionCards";

const loading = () => <div className="ag-empty"><span className="ag-spinner" />正在打开…</div>;
const Homework = dynamic(() => import("../platform/Homework"), { ssr: false, loading });
const Assessments = dynamic(() => import("../platform/Assessments"), { ssr: false, loading });
const CourseDetail = dynamic(() => import("../platform/Courses").then((m) => m.CourseDetail), { ssr: false, loading });
const CourseCenter = dynamic(() => import("../platform/Courses").then((m) => m.CourseCenter), { ssr: false, loading });
const Classes = dynamic(() => import("../platform/Classes"), { ssr: false, loading });
const WrongQuestions = dynamic(() => import("../platform/Questions").then((m) => m.WrongQuestions), { ssr: false, loading });
const Announcements = dynamic(() => import("../platform/Community").then((m) => m.Announcements), { ssr: false, loading });
const Discussions = dynamic(() => import("../platform/Community").then((m) => m.Discussions), { ssr: false, loading });
const CalendarView = dynamic(() => import("../platform/Study").then((m) => m.CalendarView), { ssr: false, loading });
const Notes = dynamic(() => import("../platform/Study").then((m) => m.Notes), { ssr: false, loading });

type Route = { view: string; params: Record<string, string> };

const supported = new Set([
  "homework", "assessment", "course", "courses", "classes", "wrong",
  "announcements", "discussions", "calendar", "notes",
]);

function parseRoute(link: string): Route {
  const p = new URLSearchParams(link.includes("?") ? link.slice(link.indexOf("?") + 1) : "");
  const view = p.get("view") || "homework";
  const params: Record<string, string> = {};
  p.forEach((v, k) => { if (k !== "view") params[k] = v; });
  return { view, params };
}

function clean(params: NavParams = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") out[k] = String(v);
  }
  return out;
}

class PanelBoundary extends Component<{ children: ReactNode; onFull: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) {
      return (
        <div className="ag-empty">
          <strong>侧栏暂时无法显示此内容</strong>
          <button type="button" className="ag-btn ag-btn-primary" onClick={this.props.onFull}>打开完整页面</button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function PlatformPanel({
  user, courses, link, navigate, onFile, onAsk,
}: {
  user: any;
  courses: any[];
  link: string;
  navigate: Navigate;
  onFile: (id: string, page?: number) => void;
  onAsk: (options: { prompt?: string; context?: { file_id?: string; page?: number; selection?: string } }) => void;
}) {
  const [route, setRoute] = useState<Route>(() => parseRoute(link));
  const [classes, setClasses] = useState<any[]>([]);
  const [sessionCourses, setSessionCourses] = useState<any[] | null>(null);
  const outer = useRef({ navigate, onFile, onAsk });
  outer.current = { navigate, onFile, onAsk };

  useEffect(() => { setRoute(parseRoute(link)); }, [link]);

  const refreshSession = useCallback(async () => {
    try {
      const s = await rpc("session.me");
      setClasses(Array.isArray(s?.classes) ? s.classes : []);
      if (Array.isArray(s?.courses)) setSessionCourses(s.courses);
    } catch {
      // The embedded view reports its own loading errors.
    }
  }, []);

  useEffect(() => { void refreshSession(); }, [refreshSession]);
  useEffect(() => () => { refreshActionCards(); }, []);

  const go = useCallback<Navigate>((view, params = {}) => {
    const p = clean(params);
    if (view === "library" && p.file) {
      outer.current.onFile(p.file, Number(p.page) || 1);
      return;
    }
    if (supported.has(view)) {
      setRoute({ view, params: p });
      refreshActionCards();
      return;
    }
    outer.current.navigate(view, params);
  }, []);

  const setParams = useCallback((patch: NavParams) => {
    setRoute((r) => ({ ...r, params: clean({ ...r.params, ...patch }) }));
  }, []);

  const staff = user?.role === "teacher" || user?.role === "admin";
  const value = useMemo<AppContextValue>(() => ({
    user,
    staff,
    admin: user?.role === "admin",
    courses: sessionCourses || courses,
    classes,
    view: route.view,
    params: route.params,
    courseId: route.view === "course" ? route.params.id || "" : route.params.course || route.params.course_id || "",
    navigate: go,
    setParams,
    refreshSession,
    ask: (options) => outer.current.onAsk({ prompt: options?.prompt, context: options?.context }),
    openFile: (file, page) => {
      const id = typeof file === "string" ? file : file?.id;
      if (id) outer.current.onFile(id, page || 1);
    },
    reportContext: () => {},
  }), [user, staff, sessionCourses, courses, classes, route, go, setParams, refreshSession]);

  const full = () => navigate(route.view, route.params);
  const key = `${route.view}|${route.params.id || ""}|${route.view === "assessment" && !route.params.id ? route.params.kind || "" : ""}`;

  let content: ReactNode = null;
  switch (route.view) {
    case "homework": content = <Homework key={key} />; break;
    case "assessment": content = <Assessments key={key} />; break;
    case "course": content = <CourseDetail key={key} />; break;
    case "courses": content = <CourseCenter />; break;
    case "classes": content = <Classes key={key} />; break;
    case "wrong": content = <WrongQuestions />; break;
    case "announcements": content = <Announcements />; break;
    case "discussions": content = <Discussions />; break;
    case "calendar": content = <CalendarView />; break;
    case "notes": content = <Notes />; break;
  }

  return (
    <div className="ag-platform-panel">
      <div className="ag-file-toolbar">
        <span>在侧栏中完成任务，对话会保留在左侧</span>
        <div className="ag-grow" />
        <a className="ag-btn ag-btn-sm" href={hrefFor(route.view, route.params)} onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          full();
        }}><ExternalLink size={13} />完整页面</a>
      </div>
      <div className="ag-platform-scroll">
        <PanelBoundary key={key} onFull={full}>
          <AppContext.Provider value={value}>{content}</AppContext.Provider>
        </PanelBoundary>
      </div>
    </div>
  );
}
