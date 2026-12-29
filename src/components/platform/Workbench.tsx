"use client";

import {
  Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode,
} from "react";
import dynamic from "next/dynamic";
import { lazyView } from "../shared/lazy";
import { Brand } from "./Brand";
import {
  ArrowLeft, ArrowRight, Bell, BookOpen, BookOpenCheck, Brain, CalendarDays,
  ChartNoAxesCombined, CheckCheck, ChevronDown, ChevronRight, ClipboardCheck,
  ClipboardList, FileText, Globe, GraduationCap, Layers, LayoutDashboard, Library,
  LogOut, Maximize2, Megaphone, Menu, MessagesSquare, Network, NotebookPen,
  Search, Settings, Shield, Sparkles, Users, Wrench, X, BookMarked, ListChecks,
  PanelLeftClose, PanelLeftOpen, RefreshCw, CircleHelp, Home,
} from "lucide-react";
import {
  formatDate, hrefFor, kindLabels, navigateFromLink, request, rpc,
  type Navigate, type NavParams,
} from "../shared/api";
import {
  arr, Avatar, Badge, cx, Empty, ErrorState, errMsg, FileIcon, Highlight, Loading, loadMarkdown,
  Modal, relativeTime, roleLabels, Spinner, toastError, useDebounced,
} from "../shared/ui";
import { AppContext, type AgentContext, type AppContextValue, type AskOptions } from "./context";
import "./global-agent.css";
// Styles stay global: shared class names are used across views and the cascade order matters.
import "./management.css";
import "./grading.css";
import Dashboard from "./Dashboard";

// Every view except the dashboard is a separate chunk, fetched on intent or before navigation.
const Enrollment = lazyView(() => import("./Enrollment").then((m) => m.default), <Loading />);
const Grades = lazyView(() => import("./Grades").then((m) => m.default), <Loading />);
const CourseCenter = lazyView(() => import("./Courses").then((m) => m.CourseCenter), <Loading />);
const CourseDetail = lazyView(() => import("./Courses").then((m) => m.CourseDetail), <Loading />);
const LibraryView = lazyView(() => import("./Library").then((m) => m.default), <Loading />);
const Classes = lazyView(() => import("./Classes").then((m) => m.default), <Loading />);
const Homework = lazyView(() => import("./Homework").then((m) => m.default), <Loading />);
const Assessments = lazyView(() => import("./Assessments").then((m) => m.default), <Loading />);
const Questions = lazyView(() => import("./Questions").then((m) => m.Questions), <Loading />);
const WrongQuestions = lazyView(() => import("./Questions").then((m) => m.WrongQuestions), <Loading />);
const Analytics = lazyView(() => import("./Analytics").then((m) => m.default), <Loading />);
const Notes = lazyView(() => import("./Study").then((m) => m.Notes), <Loading />);
const CalendarView = lazyView(() => import("./Study").then((m) => m.CalendarView), <Loading />);
const Announcements = lazyView(() => import("./Community").then((m) => m.Announcements), <Loading />);
const Discussions = lazyView(() => import("./Community").then((m) => m.Discussions), <Loading />);
const SettingsView = lazyView(() => import("./Settings").then((m) => m.SettingsView), <Loading />);
const AdminUsers = lazyView(() => import("./Settings").then((m) => m.AdminUsers), <Loading />);
const FilePreview = lazyView(() => import("../shared/FilePreview").then((m) => m.default), <Spinner />);
const preloaders: Record<string, () => void> = {
  enrollment: Enrollment.preload, grades: Grades.preload, courses: CourseCenter.preload, course: CourseDetail.preload, library: LibraryView.preload, classes: Classes.preload, homework: Homework.preload, assessment: Assessments.preload, questions: Questions.preload, wrong: WrongQuestions.preload, analytics: Analytics.preload, notes: Notes.preload, calendar: CalendarView.preload, announcements: Announcements.preload, discussions: Discussions.preload, settings: SettingsView.preload, admin: AdminUsers.preload,
  agent: () => { import("../agent/AgentWorkspace").catch(() => {}); },
  browser: () => { import("../agent/BrowserPanel").catch(() => {}); },
  tools: () => { import("../agent/ToolsPanel").catch(() => {}); },
};
const richText = new Set(["course", "library", "homework", "assessment", "questions", "wrong", "notes", "discussions", "announcements", "grades"]);
const prefetchView = (view: string) => {
  preloaders[view]?.();
  if (richText.has(view)) loadMarkdown();
};
/** DOM handlers that start fetching a view when the user is about to open it. */
const intent = (view: string) => {
  const go = () => prefetchView(view);
  return { onPointerEnter: go, onFocus: go, onTouchStart: go };
};

const agentLoading = () => <Spinner label="正在打开学习助手" />;
const AgentWorkspace = dynamic(() => import("../agent/AgentWorkspace"), { ssr: false, loading: agentLoading });
const BrowserPanel = dynamic(() => import("../agent/BrowserPanel"), { ssr: false, loading: agentLoading });
const ToolsPanel = dynamic(() => import("../agent/ToolsPanel"), { ssr: false, loading: agentLoading });

class Boundary extends Component<{ children: ReactNode; resetKey?: string }, { error: string }> {
  state = { error: "" };
  static getDerivedStateFromError(e: Error) {
    return { error: e.message || "页面出现错误" };
  }
  componentDidUpdate(prev: { resetKey?: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: "" });
  }
  render() {
    if (this.state.error)
      return <ErrorState error="页面暂时无法显示，请重试。" retry={() => this.setState({ error: "" })} />;
    return this.props.children;
  }
}

function readLocation() {
  const p = new URLSearchParams(window.location.search);
  const params: Record<string, string> = {};
  p.forEach((v, k) => {
    if (k !== "view") params[k] = v;
  });
  return { view: p.get("view") || "dashboard", params };
}

type NavItem = {
  label: string;
  view: string;
  icon: any;
  params?: NavParams;
  match?: (view: string, p: Record<string, string>) => boolean;
  count?: number;
};
type NavGroup = { title?: string; items: NavItem[] };

const viewTitles: Record<string, string> = {
  dashboard: "首页", courses: "课程中心", course: "课程学习", library: "资源库",
  homework: "作业", assessment: "测评中心", questions: "题库", classes: "班级",
  analytics: "学习分析", wrong: "错题本", notes: "笔记与卡片", calendar: "学习计划",
  discussions: "课程讨论", announcements: "公告", agent: "智能助手", browser: "学术浏览",
  tools: "学习工具", settings: "个人设置", admin: "平台管理", enrollment: "选课与审核", grades: "批阅与成绩",
};

function snippet(value: string, query: string) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  const term = query.trim().split(/\s+/)[0]?.toLowerCase() || "";
  const index = term ? text.toLowerCase().indexOf(term) : -1;
  const start = Math.max(0, index - 45);
  const end = Math.min(text.length, start + 180);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

function GlobalSearch({
  open, onClose, navigate, courses,
}: {
  open: boolean; onClose: () => void; navigate: Navigate; courses: any[];
}) {
  const [query, setQuery] = useState("");
  const [course, setCourse] = useState("");
  const [result, setResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const debounced = useDebounced(query.trim(), 350);

  useEffect(() => {
    if (open) {
      setQuery("");
      setResult(null);
      setError("");
      setCourse("");
    }
  }, [open]);

  useEffect(() => {
    if (!open || !debounced) {
      setResult(null);
      setLoading(false);
      setError("");
      return;
    }
    let alive = true;
    setLoading(true);
    setError("");
    Promise.allSettled([
      rpc("search.query", { query: debounced, ...(course ? { course_id: course } : {}), limit: 12 }),
      rpc("files.list", { query: debounced, ...(course ? { course_id: course } : {}) }),
      rpc("homework.list", course ? { course_id: course } : {}),
      rpc("notes.list", { query: debounced, ...(course ? { course_id: course } : {}) }),
    ]).then(([s, f, h, n]) => {
      if (!alive) return;
      const lower = debounced.toLowerCase();
      setResult({
        hits: s.status === "fulfilled" ? arr(s.value?.hits) : [],
        files: f.status === "fulfilled" ? arr(f.value).slice(0, 5) : [],
        homework: h.status === "fulfilled" ? arr(h.value).filter((x) => String(x.title || "").toLowerCase().includes(lower)).slice(0, 5) : [],
        notes: n.status === "fulfilled" ? arr(n.value).slice(0, 4) : [],
      });
      if (s.status === "rejected") setError(errMsg(s.reason));
      setLoading(false);
    });
    return () => { alive = false; };
  }, [debounced, course, open]);

  if (!open) return null;
  const go = (view: string, p?: NavParams) => {
    onClose();
    navigate(view, p);
  };
  const q = query.trim().toLowerCase();
  const matchedCourses = courses.filter((c) => (!course || c.id === course) && (!q || `${c.name} ${c.code || ""} ${c.description || ""}`.toLowerCase().includes(q))).slice(0, q ? 5 : 4);
  const quick = [
    { view: "homework", label: "作业", icon: ClipboardList },
    { view: "assessment", label: "测评中心", icon: ClipboardCheck },
    { view: "library", label: "资源库", icon: Library },
    { view: "notes", label: "笔记与卡片", icon: NotebookPen },
    { view: "wrong", label: "错题本", icon: BookMarked },
    { view: "calendar", label: "学习计划", icon: CalendarDays },
  ];
  const nothing = result && !loading && !result.hits.length && !result.files.length && !result.homework.length && !result.notes.length && !matchedCourses.length;

  return (
    <Modal title="全局搜索" onClose={onClose} size="lg">
      <div className="global-search-bar">
        <div className="search-input grow">
          <Search size={18} />
          <input autoFocus className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索课程、资料正文、作业和笔记" aria-label="搜索内容" />
        </div>
        <select className="select" value={course} onChange={(e) => setCourse(e.target.value)} aria-label="限定课程">
          <option value="">全部课程</option>
          {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      <div className="global-search-results">
        {!q && (
          <div className="search-group">
            <div className="search-group-title">快速前往</div>
            <div className="quick-search-grid">
              {quick.map((i) => (
                <button key={i.view} className="search-result" onClick={() => go(i.view)}><i.icon size={17} /><span>{i.label}</span></button>
              ))}
            </div>
          </div>
        )}
        {matchedCourses.length > 0 && (
          <div className="search-group">
            <div className="search-group-title">课程</div>
            {matchedCourses.map((c) => (
              <button key={c.id} className="search-result" onClick={() => go("course", { id: c.id })}>
                <BookOpen size={17} style={{ color: c.color }} />
                <span className="grow"><strong><Highlight text={c.name} query={query} /></strong><small>{c.teacher_name || c.code}</small></span>
                <ChevronRight size={15} />
              </button>
            ))}
          </div>
        )}
        {loading && <Spinner label="正在搜索" />}
        {error && <ErrorState error={error} />}
        {!loading && result && q && (
          <>
            {result.files.length > 0 && (
              <div className="search-group">
                <div className="search-group-title">资料</div>
                {result.files.map((f: any) => (
                  <button key={f.id} className="search-result" onClick={() => go("library", { file: f.id, course: f.course_id })}>
                    <FileText size={17} />
                    <span className="grow"><strong><Highlight text={f.title} query={query} /></strong><small>{f.course_name || "个人资料"}</small></span>
                  </button>
                ))}
              </div>
            )}
            {result.hits.length > 0 && (
              <div className="search-group">
                <div className="search-group-title">资料内容</div>
                {result.hits.map((h: any, i: number) => (
                  <button key={`${h.chunk_id}-${i}`} className="search-result search-hit" onClick={() => go("library", { file: h.file_id, page: h.page || 1, course: h.course_id })}>
                    <BookOpenCheck size={17} />
                    <span className="grow">
                      <strong>{h.title}<em>{h.course_name}{h.loc ? ` · ${h.loc}` : h.page ? ` · 第 ${h.page} 页` : ""}</em></strong>
                      <span className="search-snippet"><Highlight text={snippet(h.text, query)} query={query} /></span>
                    </span>
                  </button>
                ))}
              </div>
            )}
            {result.homework.length > 0 && (
              <div className="search-group">
                <div className="search-group-title">作业</div>
                {result.homework.map((h: any) => (
                  <button key={h.id} className="search-result" onClick={() => go("homework", { id: h.id, course: h.course_id })}>
                    <ClipboardList size={17} />
                    <span className="grow"><strong><Highlight text={h.title} query={query} /></strong><small>{h.course_name}</small></span>
                  </button>
                ))}
              </div>
            )}
            {result.notes.length > 0 && (
              <div className="search-group">
                <div className="search-group-title">笔记</div>
                {result.notes.map((n: any) => (
                  <button key={n.id} className="search-result" onClick={() => go("notes", { id: n.id, course: n.course_id })}>
                    <NotebookPen size={17} />
                    <span className="grow"><strong><Highlight text={n.title} query={query} /></strong><small>{n.course_name}</small></span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        {nothing && <Empty icon={<Search size={24} />} title="没有找到相关内容" description="试试更换关键词或搜索全部课程。" />}
      </div>
    </Modal>
  );
}

export default function Workbench() {
  const [session, setSession] = useState<any>(null);
  const [error, setError] = useState("");
  const [route, setRoute] = useState<{ view: string; params: Record<string, string> }>({ view: "dashboard", params: {} });
  const [ready, setReady] = useState(false);
  const [dropdown, setDropdown] = useState<"" | "notifications" | "user">("");
  const [notifications, setNotifications] = useState<any[]>([]);
  const [notifLoading, setNotifLoading] = useState(false);
  const [notifFilter, setNotifFilter] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [reported, setReported] = useState<{ courseId?: string; file_id?: string; page?: number; title?: string } | null>(null);
  const [assistant, setAssistant] = useState<{ open: boolean; key: number; options: AskOptions }>({ open: false, key: 0, options: {} });
  const [preview, setPreview] = useState<{ id: string; page?: number } | null>(null);
  const headerRef = useRef<HTMLElement>(null);

  const refreshSession = useCallback(async () => {
    try {
      const s = await rpc("session.me");
      setSession(s);
      setError("");
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);

  useEffect(() => {
    const first = readLocation();
    prefetchView(first.view); // overlaps with the session request
    setRoute(first);
    setReady(true);
    void refreshSession();
    try {
      setCollapsed(localStorage.getItem("study-sidebar-collapsed") === "1");
    } catch {}
    const pop = () => {
      setRoute(readLocation());
      setReported(null);
      setMobileOpen(false);
      setDropdown("");
      setPreview(null);
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, [refreshSession]);

  useEffect(() => {
    if (!session?.user) return;
    const changed = () => { void refreshSession(); };
    window.addEventListener("study:changed", changed);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refreshSession();
    }, 60000);
    return () => {
      window.removeEventListener("study:changed", changed);
      clearInterval(timer);
    };
  }, [session?.user?.id, refreshSession]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const outside = (e: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) setDropdown("");
      else if (!(e.target as HTMLElement).closest(".dropdown-anchor")) setDropdown("");
    };
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
      }
      if (e.key === "Escape") {
        setDropdown("");
        setMobileOpen(false);
      }
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", key);
    };
  }, []);

  const navigate: Navigate = useCallback((view, params = {}) => {
    const url = hrefFor(view || "dashboard", params);
    if (window.location.pathname + window.location.search !== url) window.history.pushState(null, "", url);
    const prev = readLocation();
    setRoute((old) => {
      if (old.view !== prev.view || old.params.id !== prev.params.id || old.params.file !== prev.params.file || old.params.course !== prev.params.course)
        setReported(null);
      return prev;
    });
    setMobileOpen(false);
    setDropdown("");
    setPreview(null);
    window.scrollTo({ top: 0 });
  }, []);

  const setParams = useCallback((patch: NavParams, replace = false) => {
    const current = readLocation();
    const next: NavParams = { ...current.params, ...patch };
    const url = hrefFor(current.view, next);
    if (replace) window.history.replaceState(null, "", url);
    else if (window.location.pathname + window.location.search !== url) window.history.pushState(null, "", url);
    setRoute(readLocation());
  }, []);

  const { view, params } = route;
  const user = session?.user;
  const staff = user?.role === "teacher" || user?.role === "admin";
  const admin = user?.role === "admin";
  const courses = useMemo(() => arr(session?.courses), [session]);
  const classes = useMemo(() => arr(session?.classes), [session]);

  const globalAgent = view === "agent";
  const courseId = globalAgent ? "" : view === "course" ? params.id || "" : params.course || params.course_id || reported?.courseId || "";
  const currentCourse = courses.find((c) => c.id === courseId);

  useEffect(() => {
    document.title = `${currentCourse && view === "course" ? currentCourse.name + " · " : ""}${viewTitles[view] || "首页"} - 智学`;
  }, [view, currentCourse]);

  const reportContext = useCallback((ctx: typeof reported) => {
    setReported((prev) => {
      if (JSON.stringify(prev) === JSON.stringify(ctx)) return prev;
      return ctx;
    });
  }, []);

  const ask = useCallback((options: AskOptions = {}) => {
    setPreview(null);
    setAssistant((a) => ({ open: true, key: a.key + 1, options }));
  }, []);

  const openFile = useCallback((file: any, page?: number) => {
    const id = typeof file === "string" ? file : file?.id;
    if (id) setPreview({ id, page });
  }, []);

  const loadNotifications = useCallback(async () => {
    setNotifLoading(true);
    try {
      const n = await rpc("notifications.list");
      setNotifications(arr(n?.notifications ?? n));
    } catch (e) {
      toastError(e);
    } finally {
      setNotifLoading(false);
    }
  }, []);

  async function markRead(id?: string) {
    try {
      await rpc("notifications.read", id ? { id } : {});
      setNotifications((prev) => prev.map((n) => !id || n.id === id ? { ...n, is_read: 1 } : n));
      void refreshSession();
    } catch (e) { toastError(e); }
  }

  async function logout() {
    try {
      await request("/api/auth/logout", { method: "POST" });
      window.location.href = "/login";
    } catch (e) { toastError(e); }
  }

  const context = useMemo<AppContextValue>(() => ({
    user, staff, admin, courses, classes, view, params, courseId,
    navigate, setParams, refreshSession, ask, openFile, reportContext,
  }), [user, staff, admin, courses, classes, view, params, courseId, navigate, setParams, refreshSession, ask, openFile, reportContext]);

  if (!session) {
    return (
      <div className="boot-screen">
        <Brand />
        {error ? <ErrorState error={error} retry={() => void refreshSession()} /> : <Spinner label="正在进入学习空间" />}
      </div>
    );
  }
  if (!ready) return <Loading />;

  const c = courseId ? { course: courseId } : {};
  const scoped = !!currentCourse;
  const pendingClasses = classes.reduce((s, x) => s + Number(x.pending_count || 0), 0);

  const courseGroups: NavGroup[] = scoped ? [
    {
      items: [
        { label: "课程概览", view: "course", icon: Home, params: { id: courseId }, match: (v, p) => v === "course" && !p.tab },
        { label: staff ? "课程审核" : "选课与申请", view: "enrollment", icon: CheckCheck, params: c },
      ],
    },
    {
      title: "课前",
      items: [
        { label: "学前测评", view: "assessment", icon: ClipboardCheck, params: { ...c, kind: "pre" }, match: (v, p) => v === "assessment" && p.kind === "pre" },
        { label: "课前预习", view: "course", icon: BookOpen, params: { id: courseId, tab: "preview" }, match: (v, p) => v === "course" && p.tab === "preview" },
      ],
    },
    {
      title: "课中",
      items: [
        { label: "课程内容", view: "course", icon: BookOpenCheck, params: { id: courseId, tab: "content" }, match: (v, p) => v === "course" && p.tab === "content" },
        { label: "知识结构", view: "course", icon: Network, params: { id: courseId, tab: "knowledge" }, match: (v, p) => v === "course" && p.tab === "knowledge" },
      ],
    },
    {
      title: "课后",
      items: [
        { label: staff ? "作业管理" : "课程作业", view: "homework", icon: ClipboardList, params: c },
        { label: "学后测评", view: "assessment", icon: ListChecks, params: { ...c, kind: "post" }, match: (v, p) => v === "assessment" && p.kind === "post" },
        { label: "能力测评", view: "assessment", icon: Brain, params: { ...c, kind: "ability" }, match: (v, p) => v === "assessment" && p.kind === "ability" },
        { label: "自主练习", view: "assessment", icon: Layers, params: { ...c, kind: "practice" }, match: (v, p) => v === "assessment" && p.kind === "practice" },
        { label: staff ? "批阅与成绩" : "我的成绩", view: "grades", icon: ListChecks, params: c },
        { label: "课程问答", view: "discussions", icon: MessagesSquare, params: c },
      ],
    },
    {
      title: "课程资源",
      items: [
        { label: "资源库", view: "library", icon: Library, params: c },
        { label: staff ? "题库管理" : "练习题库", view: "questions", icon: CircleHelp, params: c },
        ...(!staff ? [{ label: "错题本", view: "wrong", icon: BookMarked, params: c }] : []),
        { label: "笔记与卡片", view: "notes", icon: NotebookPen, params: c },
        { label: staff ? "教学分析" : "学习分析", view: "analytics", icon: ChartNoAxesCombined, params: c },
      ],
    },
  ] : [];

  const generalGroups: NavGroup[] = [
    {
      title: staff ? "教学工作" : "学习空间",
      items: [
        { label: staff ? "教学首页" : "学习首页", view: "dashboard", icon: LayoutDashboard },
        { label: "课程中心", view: "courses", icon: GraduationCap },
        { label: staff ? "课程审核" : "选课与申请", view: "enrollment", icon: CheckCheck },
        { label: staff ? "班级管理" : "我的班级", view: "classes", icon: Users, count: staff ? pendingClasses : 0 },
        { label: staff ? "作业管理" : "我的作业", view: "homework", icon: ClipboardList },
        { label: "测评中心", view: "assessment", icon: ClipboardCheck },
        { label: staff ? "批阅与成绩" : "我的成绩", view: "grades", icon: ListChecks },
        { label: "资源库", view: "library", icon: Library },
        { label: staff ? "题库管理" : "练习题库", view: "questions", icon: CircleHelp },
      ],
    },
    {
      title: staff ? "教学辅助" : "个人学习",
      items: [
        { label: staff ? "教学分析" : "学习分析", view: "analytics", icon: ChartNoAxesCombined },
        ...(!staff ? [{ label: "错题本", view: "wrong", icon: BookMarked }] : []),
        { label: "笔记与卡片", view: "notes", icon: NotebookPen },
        { label: staff ? "教学日历" : "学习计划", view: "calendar", icon: CalendarDays },
      ],
    },
    {
      title: "交流与智能",
      items: [
        { label: "学术浏览", view: "browser", icon: Globe },
        { label: "课程讨论", view: "discussions", icon: MessagesSquare },
        { label: "通知公告", view: "announcements", icon: Megaphone },
      ],
    },
  ];
  if (admin) {
    generalGroups[0].items[0].label = "管理首页";
    generalGroups.splice(1, 0, {
      title: "平台管理",
      items: [
        { label: "用户管理", view: "admin", icon: Shield, params: { tab: "users" }, match: (v, p) => v === "admin" && (!p.tab || p.tab === "users") },
        { label: "全平台课程", view: "admin", icon: GraduationCap, params: { tab: "courses" }, match: (v, p) => v === "admin" && p.tab === "courses" },
        { label: "全平台班级", view: "admin", icon: Users, params: { tab: "classes" }, match: (v, p) => v === "admin" && p.tab === "classes" },
        { label: "操作记录", view: "admin", icon: ClipboardList, params: { tab: "audit" }, match: (v, p) => v === "admin" && p.tab === "audit" },
      ],
    });
  }

  const restricted = Boolean(user?.status && user.status !== "active");
  const groups: NavGroup[] = restricted ? [{
    title: "账号审核",
    items: [
      { label: staff ? "授课申请" : "选课与申请", view: "enrollment", icon: CheckCheck },
      ...(!staff ? [{ label: "我的班级", view: "classes", icon: Users }] : []),
    ],
  }] : scoped ? courseGroups : generalGroups;
  const allTopNav = [
    { label: "智能助手", view: "agent", views: ["agent", "browser", "tools"] },
    { label: "首页", view: "dashboard", views: ["dashboard"] },
    { label: "课程中心", view: "courses", views: ["courses", "course"] },
    { label: "资源库", view: "library", views: ["library"] },
    { label: staff ? "教学任务" : "学习任务", view: "homework", views: ["homework", "assessment", "questions", "wrong"] },
    { label: staff ? "班级管理" : "我的班级", view: "classes", views: ["classes", "analytics"] },
  ];

  const topNav = restricted
    ? [{ label: staff ? "授课申请" : "选课与申请", view: "enrollment", views: ["enrollment", "dashboard"] }]
    : allTopNav;
  const unread = Number(session.unread || 0);
  const routeKey = `${view}|${params.id || ""}|${params.file || ""}`;
  const immersive = view === "agent" || view === "browser";

  let content: ReactNode;
  switch (view) {
    case "dashboard": content = <Dashboard />; break;
    case "courses": content = <CourseCenter />; break;
    case "course": content = <CourseDetail key={params.id} />; break;
    case "library": content = <LibraryView />; break;
    case "homework": content = <Homework key={params.id || "list"} />; break;
    case "assessment": content = <Assessments key={params.id || "list"} />; break;
    case "questions": content = <Questions />; break;
    case "classes": content = <Classes key={params.id || "list"} />; break;
    case "analytics": content = <Analytics />; break;
    case "wrong": content = <WrongQuestions />; break;
    case "notes": content = <Notes />; break;
    case "calendar": content = <CalendarView />; break;
    case "discussions": content = <Discussions />; break;
    case "announcements": content = <Announcements />; break;
    case "settings": content = <SettingsView />; break;
    case "enrollment": content = <Enrollment />; break;
    case "grades": content = <Grades />; break;
    case "admin":
      content = admin ? <AdminUsers key={params.tab || "users"} /> : <Empty title="无权访问" description="此页面仅对管理员开放。" />;
      break;
    case "agent":
      content = (
        <div className="agent-page">
          <AgentWorkspace
            key={params.conversation || `agent-${params.file || ""}`}
            user={user}
            courses={courses}
            navigate={navigate}
            params={params}
            initialPrompt={params.prompt || undefined}
            context={params.file ? { file_id: params.file, page: params.page ? Number(params.page) : undefined } : undefined}
          />
        </div>
      );
      break;
    case "browser":
      content = (
        <div className="agent-page">
          <BrowserPanel
            key={params.url || ""}
            user={user}
            navigate={navigate}
            initialUrl={params.url}
            pageId={params.page}
            onAskAgent={(p) => ask({ context: { web_page_id: p.id } })}
          />
        </div>
      );
      break;
    case "tools": content = <ToolsPanel user={user} navigate={navigate} />; break;
    default:
      content = <Empty title="页面不存在" description="请从导航中选择要访问的页面。" action={<button className="btn btn-primary" onClick={() => navigate("dashboard")}>返回首页</button>} />;
  }

  if (restricted && !["enrollment", "settings", "classes"].includes(view)) content = <Enrollment />;

  const assistantContext: AgentContext | undefined = assistant.options.context || (
    reported?.file_id ? { file_id: reported.file_id, page: reported.page } : undefined
  );
  const assistantCourse: string | undefined = undefined;

  return (
    <AppContext.Provider value={context}>
      <div className={cx("app-shell", collapsed && "sidebar-collapsed")}>
        <header className="topbar" ref={headerRef}>
          <button className="icon-btn mobile-menu" aria-label="打开导航" onClick={() => setMobileOpen(!mobileOpen)}><Menu size={21} /></button>
          <a className="brand-link" href={hrefFor("dashboard")} onClick={(e) => { e.preventDefault(); navigate("dashboard"); }}><Brand /></a>
          <nav className="topnav" aria-label="主导航">
            {topNav.map((n) => (
              <a
                key={n.view}
                href={hrefFor(n.view)}
                className={cx("topnav-link", n.view === "agent" && "topnav-agent", n.views.includes(view) && "active")}
                aria-current={n.views.includes(view) ? "page" : undefined}
                {...intent(n.view)}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  e.preventDefault();
                  navigate(n.view);
                }}
              >
                {n.view === "agent" && <Sparkles size={16} style={{ marginRight: 6 }} />}
                {n.label}
              </a>
            ))}
          </nav>
          <div className="topbar-actions">
            <button className="top-search" onClick={() => setSearchOpen(true)} aria-label="全局搜索">
              <Search size={16} /><span>搜索课程与资料</span><kbd>Ctrl K</kbd>
            </button>
            <div className="dropdown-anchor">
              <button
                className={cx("icon-btn notification-btn", dropdown === "notifications" && "active")}
                aria-label="通知"
                aria-expanded={dropdown === "notifications"}
                onClick={() => {
                  const next = dropdown === "notifications" ? "" : "notifications";
                  setDropdown(next);
                  if (next) void loadNotifications();
                }}
              >
                <Bell size={19} />
                {unread > 0 && <span className="notification-count">{unread > 99 ? "99+" : unread}</span>}
              </button>
              {dropdown === "notifications" && (
                <div className="dropdown notification-dropdown">
                  <div className="dropdown-header">
                    <strong>消息通知</strong>
                    <button className="text-btn" disabled={!unread} onClick={() => void markRead()}><CheckCheck size={15} />全部已读</button>
                  </div>
                  <div className="notification-filter">
                    <button className={cx(!notifFilter && "active")} onClick={() => setNotifFilter(false)}>全部</button>
                    <button className={cx(notifFilter && "active")} onClick={() => setNotifFilter(true)}>未读 {unread > 0 ? unread : ""}</button>
                  </div>
                  <div className="notification-list">
                    {notifLoading ? <Spinner /> : notifications.filter((n) => !notifFilter || !n.is_read).length === 0 ? (
                      <Empty compact icon={<Bell size={22} />} title={notifFilter ? "没有未读消息" : "暂无消息"} />
                    ) : notifications.filter((n) => !notifFilter || !n.is_read).map((n) => (
                      <button
                        key={n.id}
                        className={cx("notification-item", !n.is_read && "unread")}
                        onClick={() => {
                          if (!n.is_read) void markRead(n.id);
                          if (n.link) {
                            setDropdown("");
                            navigateFromLink(n.link, navigate);
                          }
                        }}
                      >
                        <span className="notification-dot" />
                        <span className="grow">
                          <strong>{n.title}</strong>
                          {n.content && <span className="notification-content">{n.content}</span>}
                          <small title={formatDate(n.created_at)}>{relativeTime(n.created_at)}</small>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <span className="topbar-divider" />
            <div className="dropdown-anchor">
              <button className="user-trigger" aria-expanded={dropdown === "user"} onClick={() => setDropdown(dropdown === "user" ? "" : "user")}>
                <Avatar name={user.real_name} size={32} />
                <span className="user-trigger-text"><strong>{user.real_name}</strong><small>{roleLabels[user.role]}</small></span>
                <ChevronDown size={14} className="user-chevron" />
              </button>
              {dropdown === "user" && (
                <div className="dropdown user-dropdown">
                  <div className="user-dropdown-head">
                    <Avatar name={user.real_name} size={42} />
                    <div><strong>{user.real_name}</strong><small>{user.username} · {roleLabels[user.role]}</small></div>
                  </div>
                  <button {...intent("settings")} onClick={() => navigate("settings")}><Settings size={16} />个人设置</button>
                  <button {...intent("notes")} onClick={() => navigate("notes")}><NotebookPen size={16} />我的笔记</button>
                  <button onClick={() => navigate("calendar")}><CalendarDays size={16} />{staff ? "教学日历" : "学习计划"}</button>
                  {admin && <button onClick={() => navigate("admin")}><Shield size={16} />用户管理</button>}
                  <div className="dropdown-sep" />
                  <button className="danger-text" onClick={() => void logout()}><LogOut size={16} />退出登录</button>
                </div>
              )}
            </div>
          </div>
        </header>

        {mobileOpen && <div className="sidebar-overlay" onClick={() => setMobileOpen(false)} />}
        <div className={cx("app-body", globalAgent && "app-body-agent")}>
          <aside className={cx("sidebar", mobileOpen && "open")} aria-label="侧边导航">
            <div className="sidebar-mobile-head">
              <strong>导航菜单</strong>
              <button className="icon-btn" onClick={() => setMobileOpen(false)} aria-label="关闭导航"><X size={18} /></button>
            </div>
            {scoped ? (
              <div className="sidebar-course">
                <button className="sidebar-back" onClick={() => navigate("courses")}><ArrowLeft size={14} />返回课程中心</button>
                <div className="sidebar-course-card">
                  <span className="sidebar-course-icon" style={{ background: currentCourse.color || "#2563eb" }}><BookOpen size={18} /></span>
                  <div className="grow">
                    <strong title={currentCourse.name}>{currentCourse.name}</strong>
                    <small>{currentCourse.teacher_name || currentCourse.code || "课程学习"}</small>
                  </div>
                </div>
                {courses.length > 1 && (
                  <select className="select sidebar-switch" aria-label="切换课程" value={courseId} onChange={(e) => navigate("course", { id: e.target.value })}>
                    {courses.map((co) => <option key={co.id} value={co.id}>{co.name}</option>)}
                  </select>
                )}
              </div>
            ) : (
              <div className="sidebar-identity">
                <span className="sidebar-identity-icon">{staff ? <GraduationCap size={18} /> : <BookOpen size={18} />}</span>
                <div><strong>{user.role === "admin" ? "管理工作台" : staff ? "教师工作台" : "学生工作台"}</strong><small>{user.department || (staff ? "教学与课程管理" : "我的学习空间")}</small></div>
              </div>
            )}
            <nav className="sidebar-nav">
              {!restricted && <div className="sidebar-group sidebar-global-agent">
                <a className="sidebar-agent-entry" {...intent("agent")} href={hrefFor("agent")} onClick={(e) => { e.preventDefault(); navigate("agent"); }}>
                  <Sparkles size={17} />
                  <span>智能助手</span>
                  <ArrowRight size={14} className="sidebar-agent-arrow" />
                </a>
              </div>}
              {groups.map((g, gi) => (
                <div className="sidebar-group" key={g.title || gi}>
                  {g.title && <div className="sidebar-group-title">{g.title}</div>}
                  {g.items.map((item) => {
                    const active = item.match ? item.match(view, params) : view === item.view;
                    const Icon = item.icon;
                    return (
                      <a
                        key={`${item.view}-${item.label}`}
                        href={hrefFor(item.view, item.params)}
                        title={collapsed ? item.label : undefined}
                        className={cx("sidebar-link", active && "active")}
                        aria-current={active ? "page" : undefined}
                        {...intent(item.view)}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                          e.preventDefault();
                          navigate(item.view, item.params);
                        }}
                      >
                        <Icon size={17} />
                        <span>{item.label}</span>
                        {!!item.count && <b className="sidebar-count">{item.count}</b>}
                      </a>
                    );
                  })}
                </div>
              ))}
              {!scoped && courses.length > 0 && (
                <div className="sidebar-group sidebar-my-courses">
                  <div className="sidebar-group-title">{user.role === "admin" ? "平台课程" : staff ? "我的授课" : "正在学习"}</div>
                  {courses.slice(0, 4).map((co) => (
                    <button key={co.id} className="sidebar-link" {...intent("course")} title={co.name} onClick={() => navigate("course", { id: co.id })}>
                      <span className="course-dot" style={{ background: co.color || "#2563eb" }} />
                      <span className="truncate">{co.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </nav>
            <div className="sidebar-footer">
              <button className={cx("sidebar-link", view === "settings" && "active")} {...intent("settings")} onClick={() => navigate("settings")} title="个人设置"><Settings size={17} /><span>个人设置</span></button>
              <button
                className="sidebar-link collapse-btn"
                onClick={() => {
                  setCollapsed((v) => {
                    try { localStorage.setItem("study-sidebar-collapsed", v ? "0" : "1"); } catch {}
                    return !v;
                  });
                }}
                title={collapsed ? "展开侧栏" : "收起侧栏"}
              >
                {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
                <span>{collapsed ? "展开侧栏" : "收起侧栏"}</span>
              </button>
            </div>
          </aside>

          <main className={cx("main-content", immersive && "main-immersive")}>
            {!immersive && (
              <div className="breadcrumbs">
                <button onClick={() => navigate("dashboard")}>首页</button>
                {currentCourse && (
                  <>
                    <ChevronRight size={13} />
                    <button onClick={() => navigate("course", { id: currentCourse.id })}>{currentCourse.name}</button>
                  </>
                )}
                {view !== "dashboard" && (
                  <>
                    <ChevronRight size={13} />
                    <span>{view === "assessment" && params.kind ? kindLabels[params.kind] || "测评中心" : view === "questions" && !staff ? "练习题库" : viewTitles[view]}</span>
                  </>
                )}
              </div>
            )}
            <Boundary resetKey={routeKey}>{content}</Boundary>
          </main>
        </div>

        <nav className="mobile-bottom-nav" aria-label="移动端导航">
          {(restricted ? [
            { view: "enrollment", label: staff ? "授课申请" : "选课与申请", icon: CheckCheck },
            ...(!staff ? [{ view: "classes", label: "我的班级", icon: Users }] : []),
            { view: "settings", label: "个人设置", icon: Settings },
          ] : [
            { view: "agent", label: "智能助手", icon: Sparkles },
            { view: "dashboard", label: "首页", icon: LayoutDashboard },
            { view: "courses", label: "课程", icon: GraduationCap },
            { view: "homework", label: "作业", icon: ClipboardList },
          ]).map((n) => (
            <button key={n.view} onTouchStart={() => prefetchView(n.view)} className={cx((view === n.view || (n.view === "courses" && view === "course")) && "active")} onClick={() => navigate(n.view)}>
              <n.icon size={19} /><span>{n.label}</span>
            </button>
          ))}
          <button onClick={() => setMobileOpen(true)}><Menu size={19} /><span>更多</span></button>
        </nav>

        {!restricted && view !== "agent" && !assistant.open && (
          <button className="assistant-fab" {...intent("agent")} onClick={() => setAssistant((a) => ({ open: true, key: a.key + 1, options: {} }))} aria-label="打开智能助手">
            <Sparkles size={20} /><span>智能助手</span>
          </button>
        )}
        {!restricted && view !== "agent" && assistant.open && (
          <aside className="assistant-panel" aria-label="智能助手">
            <div className="assistant-panel-head">
              <span className="assistant-panel-icon"><Sparkles size={17} /></span>
              <div className="grow">
                <strong>智学助手</strong>
                <small>{courses.find((x) => x.id === assistantCourse)?.name || "随时为你解答学习问题"}</small>
              </div>
              <button
                className="icon-btn"
                title="打开完整对话"
                aria-label="打开完整对话"
                onClick={() => {
                  setAssistant((a) => ({ ...a, open: false }));
                  navigate("agent", {
                    course: assistantCourse,
                    file: assistantContext?.file_id,
                    page: assistantContext?.page,
                  });
                }}
              ><Maximize2 size={16} /></button>
              <button className="icon-btn" aria-label="关闭智能助手" onClick={() => setAssistant((a) => ({ ...a, open: false }))}><X size={18} /></button>
            </div>
            <div className="assistant-panel-body">
              <Boundary resetKey={String(assistant.key)}>
                <AgentWorkspace
                  key={assistant.key}
                  compact
                  user={user}
                  courses={courses}
                  navigate={(v, p) => {
                    navigate(v, p);
                    if (v === "agent" || window.innerWidth < 768) setAssistant((a) => ({ ...a, open: false }));
                  }}
                  courseId={assistantCourse}
                  initialPrompt={assistant.options.prompt}
                  context={assistantContext}
                />
              </Boundary>
            </div>
          </aside>
        )}

        <GlobalSearch open={searchOpen} onClose={() => setSearchOpen(false)} navigate={navigate} courses={courses} />

        {preview && (
          <Modal title="资料预览" size="xl" onClose={() => setPreview(null)}>
            <FilePreview
              fileId={preview.id}
              initialPage={preview.page}
              compact
              onAskAgent={(ctx) => ask({ context: ctx })}
            />
          </Modal>
        )}
      </div>
    </AppContext.Provider>
  );
}
