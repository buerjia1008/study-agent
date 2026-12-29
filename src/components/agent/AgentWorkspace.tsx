"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown, ArrowRight, ArrowUp, ArrowUpRight, BookOpen, Brain, ChartColumn, ChevronDown, CircleX,
  ClipboardCheck, ClipboardList, Download, ExternalLink, FileText, Globe, GraduationCap, LoaderCircle, Maximize2,
  MessageSquare, Minimize2, PanelLeft, PanelRight, Paperclip, Pencil, Plus, Quote, RotateCcw,
  Search, Sparkles, Square, SquarePen, Trash, Upload, Users, Wrench, X,
  CalendarDays, FileImage,
} from "lucide-react";
import FilePreview from "../shared/FilePreview";
import {
  fileUrl, formatDate, formatSize, navigateFromLink, rpc, uploadFiles, type Navigate,
} from "../shared/api";
import BrowserPanel from "./BrowserPanel";
import PlatformPanel from "./PlatformPanel";
import { cardIcons, refreshActionCards, WelcomeTasks } from "./ActionCards";
import type { ActionCard } from "@/lib/agent/card-types";
import { ArtifactPreview, artifactFileId, artifactMeta } from "./Artifacts";
import { AssistantMessage, finalAnswer, type TimelineActions } from "./Timeline";
import { ConversationDialog, InteractionDialog, MemoryDialog } from "./Dialogs";
import Markdown from "./Markdown";
import {
  AgentContext, AgentEvent, Artifact, Citation, CopyButton, dayGroup, domainOf,
  errMsg, fileName, isImage, localId, Mode, modes, relativeTime, safeUrl,
} from "./common";
import {
  Attachment, closeTab, contextLabel, createSession, deleteConversation,
  findConversation, getBucket, getSession, interactionId, isPendingInteraction,
  followConversation, forgetConversation, loadConversation, PanelTab, rememberActive, rememberedConversation,
  refreshConversations, renameConversation, sendMessage, stopGeneration,
  openTab, updateSession, useStore,
} from "./store";
import "./agent.css";
import "./agent-work.css";

export type AgentWorkspaceProps = {
  user: any;
  courses: any[];
  navigate: Navigate;
  params?: Record<string, string>;
  compact?: boolean;
  courseId?: string;
  initialPrompt?: string;
  context?: { file_id?: string; page?: number; selection?: string };
};

type Suggestion = {
  title: string;
  description: string;
  prompt: string;
  icon: any;
  mode: Mode;
  color: string;
};

function suggestionsFor(staff: boolean): Suggestion[] {
  if (staff) {
    return [
      {
        title: "检查待批改作业", description: "汇总各课程的提交情况",
        prompt: "请查看我所有课程中待批改的作业和测评，并汇总各门课程的提交情况。",
        icon: Users, mode: "auto", color: "purple",
      },
      {
        title: "分析各班学情", description: "定位共性问题与需关注的学生",
        prompt: "请分析我教授的所有课程的班级学习情况，找出掌握程度较低的知识点和需要重点关注的学生，并给出教学建议。",
        icon: ChartColumn, mode: "research", color: "blue",
      },
      {
        title: "设计一份作业", description: "结合课程内容生成题目",
        prompt: "请帮我设计一份作业草稿，包含不同类型的题目、参考答案和评分标准，发布前请让我确认。",
        icon: ClipboardList, mode: "auto", color: "orange",
      },
      {
        title: "生成教学测评", description: "创建学前、学后或能力测评",
        prompt: "请帮我生成一份学后测评，并说明各题考查的知识点。",
        icon: ClipboardCheck, mode: "practice", color: "green",
      },
    ];
  }
  return [
    {
      title: "查看我的待办", description: "汇总所有课程的作业和测评",
      prompt: "请帮我查看所有课程中尚未完成的作业和测评，按截止时间排序，并告诉我应该优先完成哪些任务。",
      icon: ClipboardList, mode: "auto", color: "orange",
    },
    {
      title: "制定学习计划", description: "结合进度、错题和截止日期",
      prompt: "请根据我所有课程的学习进度、待办任务和错题情况，制定一份未来一周的学习计划。",
      icon: CalendarDays, mode: "auto", color: "amber",
    },
    {
      title: "生成针对性练习", description: "围绕薄弱知识点巩固所学",
      prompt: "请帮我生成一份针对性的练习测评。",
      icon: ClipboardCheck, mode: "practice", color: "green",
    },
    {
      title: "查看最新通知", description: "了解各课程的公告和消息",
      prompt: "请帮我汇总所有课程最近的公告和通知，并说明需要我注意的事项。",
      icon: BookOpen, mode: "auto", color: "blue",
    },
  ];
}

function citationPage(c: Citation): number {
  if (c.page && Number(c.page) > 0) return Number(c.page);
  const m = String(c.loc || "").match(/(?:第\s*|page\s*|p\.?\s*)(\d+)/i);
  return m ? Math.max(1, Number(m[1])) : 1;
}

function tabIcon(t: PanelTab) {
  if (t.kind === "browser") return Globe;
  if (t.kind === "platform" && t.card) return cardIcons[t.card.kind] || ClipboardList;
  if (t.kind === "artifact" && t.artifact) return artifactMeta[t.artifact.kind]?.icon || FileText;
  if (t.kind === "citation") return Quote;
  return FileText;
}

export default function AgentWorkspace(props: AgentWorkspaceProps) {
  const { user, courses = [], navigate, params, compact = false, initialPrompt } = props;
  const userId = String(user?.id || user?.username || "anonymous");
  const scope = compact ? "compact" : "full";
  useStore();
  const bucket = getBucket(userId);

  const [activeKey, setActiveKey] = useState("");
  const activeRef = useRef("");
  const session = bucket.sessions[activeKey];
  const [sidebarOpen, setSidebarOpen] = useState(!compact);
  const [mobileSidebar, setMobileSidebar] = useState(false);
  const [query, setQuery] = useState("");
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [conversationDialog, setConversationDialog] = useState<{
    kind: "rename" | "delete"; id: string; title: string;
  } | null>(null);
  const [context, setContext] = useState<AgentContext | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const [showJump, setShowJump] = useState(false);
  const [panelWidth, setPanelWidth] = useState(47);
  const [panelExpanded, setPanelExpanded] = useState(false);
  const [dismissed, setDismissed] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState("");
  const [modeOpen, setModeOpen] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const stickRef = useRef(true);
  const composingRef = useRef(false);
  const modeRef = useRef<HTMLDivElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const staff = user?.role === "teacher" || user?.role === "admin";
  const prompt = params?.prompt || initialPrompt || "";
  const routeConversation = params?.conversation || "";
  const routeWeb = params?.web_page_id || "";

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 3200);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  const hasSession = Boolean(session);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || compact) return;
    const adjust = () => {
      const nav = document.querySelector<HTMLElement>(".mobile-bottom-nav");
      let overlap = 0;
      if (nav && getComputedStyle(nav).display !== "none") {
        const n = nav.getBoundingClientRect();
        const r = root.getBoundingClientRect();
        if (n.height > 0 && r.bottom > n.top && r.top < n.top) overlap = Math.min(n.height, r.bottom - n.top);
      }
      root.style.paddingBottom = overlap > 0 ? `${Math.ceil(overlap)}px` : "";
      root.style.setProperty("--ag-mobile-nav-offset", `${Math.ceil(overlap)}px`);
    };
    adjust();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(adjust) : null;
    observer?.observe(root);
    const nav = document.querySelector(".mobile-bottom-nav");
    if (nav) observer?.observe(nav);
    window.addEventListener("resize", adjust);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", adjust);
      root.style.paddingBottom = "";
    };
  }, [compact, hasSession]);

  const activate = useCallback((key: string) => {
    activeRef.current = key;
    setActiveKey(key);
    rememberActive(userId, scope, key);
    setMobileSidebar(false);
    setPanelExpanded(false);
    stickRef.current = true;
    setShowJump(false);
  }, [userId, scope]);

  const recoverMissing = useCallback((id: string, session: { loadError?: string }) => {
    if (!session.loadError?.includes("会话不存在")) return;
    forgetConversation(userId, id);
    const fresh = createSession(userId);
    activate(fresh.key);
  }, [activate, userId]);

  const selectConversation = useCallback((id: string, recover = false) => {
    const existing = findConversation(userId, id);
    if (existing) {
      activate(existing.key);
      if (!existing.running) {
        void loadConversation(userId, id, { force: true, silent: existing.loaded }).then((session) => {
          if (recover) recoverMissing(id, session);
        });
      }
    } else {
      void loadConversation(userId, id).then((session) => {
        if (recover) recoverMissing(id, session);
      });
      const created = findConversation(userId, id);
      if (created) activate(created.key);
    }
  }, [activate, recoverMissing, userId]);

  const newConversation = useCallback((draft = "") => {
    const current = getSession(userId, activeRef.current);
    if (current && !current.conversationId && !current.messages.length && !current.running) {
      updateSession(userId, current.key, { draft, courseId: "" });
      activate(current.key);
    } else {
      const s = createSession(userId, {
        mode: current?.mode || "auto",
        draft,
      });
      activate(s.key);
    }
    setTimeout(() => textareaRef.current?.focus(), 0);
  }, [activate, userId]);

  
  useEffect(() => {
    void refreshConversations(userId);
  }, [userId]);

  const appliedRoute = useRef("");
  useEffect(() => {
    const signature = JSON.stringify([userId, scope, routeConversation, prompt, routeWeb]);
    if (appliedRoute.current === signature && activeRef.current && getSession(userId, activeRef.current)) return;
    appliedRoute.current = signature;

    const b = getBucket(userId);
    if (routeConversation) {
      selectConversation(routeConversation);
      if (prompt) {
        const s = findConversation(userId, routeConversation);
        if (s) updateSession(userId, s.key, { draft: prompt });
      }
      return;
    }

    if (prompt || routeWeb) {
      const current = getSession(userId, activeRef.current || b.active[scope]);
      if (current && !current.conversationId && !current.messages.length && !current.running) {
        updateSession(userId, current.key, {
          draft: prompt || current.draft,
          courseId: "",
        });
        activate(current.key);
      } else {
        const s = createSession(userId, { draft: prompt });
        activate(s.key);
      }
      return;
    }

    const remembered = getSession(userId, b.active[scope]);
    if (remembered) {
      activate(remembered.key);
      if (remembered.conversationId && !remembered.running) {
        const id = remembered.conversationId;
        void loadConversation(userId, id, { force: true, silent: remembered.loaded }).then((session) => recoverMissing(id, session));
      }
      return;
    }
    const saved = rememberedConversation(userId, scope);
    if (saved) {
      selectConversation(saved, true);
      return;
    }
    const s = createSession(userId);
    activate(s.key);
  }, [userId, scope, routeConversation, prompt, routeWeb, activate, selectConversation, recoverMissing]);

  // Recover if the active conversation was deleted from another workspace.
  useEffect(() => {
    if (activeKey && !bucket.sessions[activeKey]) {
      const s = createSession(userId);
      activate(s.key);
    }
  }, [activeKey, bucket.sessions, userId, activate]);

  const externalContext = props.context as AgentContext | undefined;
  const contextSignature = JSON.stringify([
    externalContext?.file_id || "",
    externalContext?.page || 0,
    externalContext?.selection || "",
    externalContext?.web_page_id || "",
    routeWeb,
  ]);
  useEffect(() => {
    let alive = true;
    if (routeWeb && !externalContext?.web_page_id) {
      setContext({
        web_page_id: routeWeb,
        title: params?.web_title || "当前网页",
        url: params?.web_url,
      });
    } else if (externalContext && (externalContext.file_id || externalContext.web_page_id || externalContext.selection)) {
      setContext({ ...externalContext });
      if (externalContext.file_id) {
        void rpc("files.get", { id: externalContext.file_id }).then((d) => {
          if (!alive) return;
          const f = d?.file;
          if (f) {
            setContext((cur) => cur && cur.file_id === externalContext.file_id
              ? { ...cur, title: fileName(f) } : cur);
          }
        }).catch(() => {
          // The context chip retains a generic label if metadata is unavailable.
        });
      } else if (externalContext.web_page_id) {
        void fetch(`/api/browser?id=${encodeURIComponent(externalContext.web_page_id)}`)
          .then((r) => r.ok ? r.json() : null)
          .then((p) => {
            if (alive && p?.id) {
              setContext((cur) => cur && cur.web_page_id === externalContext.web_page_id
                ? { ...cur, title: p.title, url: p.url } : cur);
            }
          }).catch(() => {});
      }
    } else {
      setContext(null);
    }
    return () => { alive = false; };
    // The serialized signature tracks meaningful context changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextSignature]);

  // Follow the server replay stream after a reload or disconnect.
  const remoteRunning = Boolean(session?.remote && session?.running);
  const remoteId = session?.conversationId;
  useEffect(() => {
    if (!remoteRunning || !remoteId) return;
    void followConversation(userId, remoteId);
  }, [remoteRunning, remoteId, userId]);

  // Open newly received browser pages while following a remote run.
  const remoteBrowserSeen = useRef<Record<string, Set<string>>>({});
  useEffect(() => {
    if (!session || !session.remote) return;
    const seen = remoteBrowserSeen.current[session.key];
    const browserEvents = session.messages.flatMap((m) =>
      m.events.filter((e) => e.type === "browser").map((e) => ({ e, key: `${m.id}:${e.id}:${e.data?.page_id}` })));
    if (!seen) {
      remoteBrowserSeen.current[session.key] = new Set(browserEvents.map((x) => x.key));
      const last = session.messages[session.messages.length - 1];
      const latest = last?.events.filter((e) => e.type === "browser").pop();
      if (latest?.data?.page_id) {
        openTab(userId, session.key, {
          id: "browser:main", kind: "browser",
          title: latest.data.title || "内置浏览器",
          pageId: String(latest.data.page_id), url: latest.data.url,
        });
      }
      return;
    }
    for (const { e, key } of browserEvents) {
      if (!seen.has(key)) {
        seen.add(key);
        if (e.data?.page_id) {
          openTab(userId, session.key, {
            id: "browser:main", kind: "browser",
            title: e.data.title || "内置浏览器",
            pageId: String(e.data.page_id), url: e.data.url,
          });
        }
      }
    }
  }, [session, userId]);

  const [draftText, setDraftText] = useState(session?.draft || "");
  const draftRef = useRef(session?.draft || "");
  const draftKey = useRef(activeKey);
  useEffect(() => {
    if (draftKey.current && draftKey.current !== activeKey) {
      updateSession(userId, draftKey.current, { draft: draftRef.current });
    }
    draftKey.current = activeKey;
    const next = getSession(userId, activeKey)?.draft || "";
    draftRef.current = next;
    setDraftText(next);
  }, [activeKey, userId]);
  useEffect(() => {
    const next = session?.draft || "";
    if (next === draftRef.current) return;
    if (document.activeElement === textareaRef.current) return;
    draftRef.current = next;
    setDraftText(next);
  }, [session?.draft]);
  const draft = draftText;
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, compact ? 140 : 200)}px`;
    el.style.overflowY = el.scrollHeight > (compact ? 140 : 200) ? "auto" : "hidden";
  }, [draft, compact, activeKey]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (!session?.messages.length) el.scrollTop = 0;
    else if (stickRef.current) el.scrollTop = el.scrollHeight;
  }, [session?.messages, activeKey, session?.loaded]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (el.querySelector(".ag-welcome")) return;
      if (stickRef.current) el.scrollTop = el.scrollHeight;
    });
    const inner = el.firstElementChild;
    if (inner) observer.observe(inner);
    observer.observe(el);
    return () => observer.disconnect();
  }, [activeKey]);

  useEffect(() => {
    if (!modeOpen) return;
    const close = (e: MouseEvent) => {
      if (!modeRef.current?.contains(e.target as Node)) setModeOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModeOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [modeOpen]);

  const patch = useCallback((p: Parameters<typeof updateSession>[2]) => {
    if (activeRef.current) updateSession(userId, activeRef.current, p);
  }, [userId]);

  const openFile = useCallback((id: string, title?: string, page = 1, citation?: Citation) => {
    openTab(userId, activeRef.current, {
      id: `file:${id}`,
      kind: "file",
      fileId: id,
      title: title || "文件预览",
      page,
      citation,
    });
  }, [userId]);

  const handleLink = useCallback((url: string) => {
    const key = activeRef.current;
    if (!key || !url) return;
    try {
      const u = new URL(url, window.location.origin);
      if (u.origin === window.location.origin) {
        const fileMatch = u.pathname.match(/^\/api\/files\/([^/]+)$/);
        if (fileMatch) {
          const id = decodeURIComponent(fileMatch[1]);
          if (u.searchParams.get("download") === "1") {
            const a = document.createElement("a");
            a.href = u.pathname + u.search;
            a.download = "";
            document.body.appendChild(a);
            a.click();
            a.remove();
          } else openFile(id, "文件预览", Number(u.searchParams.get("page")) || 1);
          return;
        }
        const view = u.searchParams.get("view");
        if (view === "library" && u.searchParams.get("file")) {
          openFile(u.searchParams.get("file")!, "文件预览", Number(u.searchParams.get("page")) || 1);
          return;
        }
        if (view === "browser" && u.searchParams.get("url")) {
          const target = u.searchParams.get("url")!;
          openTab(userId, key, {
            id: "browser:main", kind: "browser", title: domainOf(target),
            url: target, pageId: undefined,
          });
          return;
        }
        if (view) {
          navigateFromLink(url, navigate);
          return;
        }
      }
      if (u.protocol === "http:" || u.protocol === "https:") {
        openTab(userId, key, {
          id: "browser:main", kind: "browser", title: domainOf(u.toString()),
          url: u.toString(), pageId: undefined,
        });
      }
    } catch {
      notify("无法打开此链接");
    }
  }, [navigate, notify, openFile, userId]);

  const openCardPanel = useCallback((card: ActionCard) => {
    if (card.unavailable) return;
    if (card.kind === "file") {
      openFile(card.id, card.title, card.page || 1);
      return;
    }
    openTab(userId, activeRef.current, {
      id: `platform:${card.key}`,
      kind: "platform",
      title: card.title,
      url: card.link,
      card,
    });
  }, [openFile, userId]);

  const followUp = useCallback((text: string) => {
    const key = activeRef.current;
    const s = getSession(userId, key);
    if (!s || s.running || s.loading || s.loadError) return;
    stickRef.current = true;
    setShowJump(false);
    void sendMessage(userId, key, { message: text, mode: s.mode });
  }, [userId]);

  const actions = useMemo<TimelineActions>(() => ({
    navigate,
    onLink: handleLink,
    onCardPanel: openCardPanel,
    onFollowUp: followUp,
    onCitation: (c) => {
      const key = activeRef.current;
      if (c.file_id) {
        openFile(c.file_id, c.title, citationPage(c), c);
      } else if (c.url && safeUrl(c.url)) {
        const webId = c.chunk_id?.startsWith("web:") ? c.chunk_id.slice(4) : undefined;
        openTab(userId, key, {
          id: `browser:citation:${webId || c.url}`,
          kind: "browser",
          title: c.title || domainOf(c.url),
          pageId: webId,
          url: c.url,
        });
      } else {
        openTab(userId, key, {
          id: `citation:${c.chunk_id || c.index}`,
          kind: "citation",
          title: c.title || `引用 ${c.index}`,
          citation: c,
        });
      }
    },
    onArtifact: (a: Artifact) => {
      const fid = artifactFileId(a);
      if (a.kind === "file" && fid) {
        openFile(fid, a.title, 1);
      } else {
        openTab(userId, activeRef.current, {
          id: `artifact:${a.kind}:${a.id || a.title}`,
          kind: "artifact",
          title: a.title || artifactMeta[a.kind]?.label || "生成内容",
          artifact: a,
        });
      }
    },
    onBrowser: (e: AgentEvent) => {
      if (!e.data) return;
      openTab(userId, activeRef.current, {
        id: "browser:main",
        kind: "browser",
        title: e.data.title || "内置浏览器",
        pageId: e.data.page_id ? String(e.data.page_id) : undefined,
        url: e.data.url,
      });
    },
    onInteraction: (e) => {
      setDismissed((d) => ({ ...d, [`${activeRef.current}:${interactionId(e)}`]: false }));
    },
  }), [followUp, handleLink, navigate, openCardPanel, openFile, userId]);

  const upload = useCallback(async (key: string, item: Attachment) => {
    if (!item.original) return;
    const s = getSession(userId, key);
    if (!s) return;
    updateSession(userId, key, {
      attachments: s.attachments.map((a) => a.key === item.key
        ? { ...a, status: "uploading", error: undefined } : a),
    });
    try {
      const files = await uploadFiles([item.original], {
        kind: "attachment",
        course_id: null,
      });
      if (!files?.length) throw new Error("上传失败，服务器未返回文件");
      updateSession(userId, key, (cur) => ({
        attachments: cur.attachments.map((a) => a.key === item.key
          ? { ...a, file: files[0], status: "done" } : a),
      }));
    } catch (e) {
      updateSession(userId, key, (cur) => ({
        attachments: cur.attachments.map((a) => a.key === item.key
          ? { ...a, status: "error", error: errMsg(e) } : a),
      }));
    }
  }, [userId]);

  const addFiles = useCallback((files: File[]) => {
    const key = activeRef.current;
    const s = getSession(userId, key);
    if (!s || !files.length) return;
    const available = Math.max(0, 10 - s.attachments.length);
    if (files.length > available) notify("每条消息最多添加 10 个附件");
    const items: Attachment[] = files.slice(0, available).map((f) => ({
      key: localId("attachment"),
      name: f.name || "粘贴的图片",
      size: f.size,
      original: f,
      preview: f.type.startsWith("image/") ? URL.createObjectURL(f) : undefined,
      status: "uploading",
    }));
    if (!items.length) return;
    updateSession(userId, key, { attachments: [...s.attachments, ...items] });
    items.forEach((item) => { void upload(key, item); });
  }, [notify, upload, userId]);

  const removeAttachment = (item: Attachment) => {
    patch((s) => ({ attachments: s.attachments.filter((a) => a.key !== item.key) }));
    if (item.preview) URL.revokeObjectURL(item.preview);
  };

  const send = useCallback(() => {
    const key = activeRef.current;
    const s = getSession(userId, key);
    if (!s || s.running || s.loading || s.loadError) return;
    if (s.attachments.some((a) => a.status === "uploading")) {
      notify("请等待附件上传完成");
      return;
    }
    if (s.attachments.some((a) => a.status === "error")) {
      notify("部分附件上传失败，请重试或移除");
      return;
    }
    const attachments = s.attachments.map((a) => a.file).filter(Boolean);
    const text = draftRef.current.trim() || (attachments.length ? "请分析我上传的附件，并总结主要内容。" : "");
    if (!text) return;
    const originalDraft = draftRef.current;
    const originalAttachments = s.attachments;
    draftRef.current = "";
    setDraftText("");
    updateSession(userId, key, { draft: "", attachments: [] });
    stickRef.current = true;
    setShowJump(false);
    setModeOpen(false);
    void sendMessage(userId, key, {
      message: text,
      attachments,
      context,
      mode: s.mode,
      onFailure: () => {
        const cur = getSession(userId, key);
        if (cur && !cur.draft && !cur.attachments.length) {
          draftRef.current = originalDraft;
          setDraftText(originalDraft);
          updateSession(userId, key, {
            draft: originalDraft,
            attachments: originalAttachments,
          });
        }
      },
    });
  }, [context, notify, userId]);

  const regenerate = useCallback(() => {
    const key = activeRef.current;
    const s = getSession(userId, key);
    if (!s || s.running) return;
    let index = -1;
    for (let i = s.messages.length - 1; i >= 0; i--) {
      if (s.messages[i].role === "user") {
        index = i;
        break;
      }
    }
    if (index < 0) return;
    const m = s.messages[index];
    stickRef.current = true;
    void sendMessage(userId, key, {
      message: m.content,
      attachments: m.attachments,
      context: m.context || context,
      mode: m.mode || s.mode,
      regenerated: true,
    });
  }, [context, userId]);

  const saveAnswer = useCallback(async (text: string) => {
    const s = getSession(userId, activeRef.current);
    try {
      await rpc("notes.save", {
        title: s?.title && s.title !== "新对话" ? s.title : "智学学习笔记",
        content: text,
      });
      notify("已保存到学习笔记");
    } catch (e) {
      notify(`保存失败：${errMsg(e)}`);
    }
  }, [notify, userId]);

  const focusComposer = () => {
    setPanelExpanded(false);
    if (rootRef.current && rootRef.current.clientWidth < 850) {
      patch({ panelOpen: false });
    }
    setTimeout(() => textareaRef.current?.focus(), 0);
  };

  const askBrowser = (p: { id: string; url: string; title: string }) => {
    setContext({ web_page_id: p.id, title: p.title, url: p.url });
    patch((s) => ({
      draft: s.draft || `请帮我总结并分析网页《${p.title}》的主要内容。`,
    }));
    focusComposer();
  };

  const askFile = (ctx: { file_id: string; page?: number; selection?: string }, title: string) => {
    setContext({ ...ctx, title });
    focusComposer();
  };

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const root = rootRef.current;
    if (!root) return;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const rect = root.getBoundingClientRect();
      const width = ((rect.right - ev.clientX) / rect.width) * 100;
      setPanelWidth(Math.max(30, Math.min(70, width)));
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      document.body.classList.remove("ag-resizing");
    };
    document.body.classList.add("ag-resizing");
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const filteredConversations = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return bucket.conversations;
    return bucket.conversations.filter((c) => {
      if ((c.title || "").toLowerCase().includes(q)) return true;
      const s = Object.values(bucket.sessions).find((x) => x.conversationId === c.id);
      return Boolean(s?.messages.some((m) =>
        m.content.toLowerCase().includes(q) ||
        m.events.some((e) => e.type === "text" && e.content?.toLowerCase().includes(q))));
    });
  }, [bucket.conversations, bucket.sessions, query]);

  const groups = useMemo(() => {
    const result: { name: string; items: typeof filteredConversations }[] = [];
    for (const c of filteredConversations) {
      const name = dayGroup(c.updated_at || c.created_at);
      let g = result.find((x) => x.name === name);
      if (!g) {
        g = { name, items: [] };
        result.push(g);
      }
      g.items.push(c);
    }
    return result;
  }, [filteredConversations]);

  const pending = useMemo(() => {
    if (!session?.running) return [];
    return session.messages.flatMap((m) => m.events.filter((e) => isPendingInteraction(session, e)));
  }, [session]);
  const activeInteraction = pending.find((e) => !dismissed[`${activeKey}:${interactionId(e)}`]);

  if (!session) {
    return <div className={`ag-workspace ${compact ? "compact" : ""}`}><div className="ag-empty"><span className="ag-spinner" />正在打开智学…</div></div>;
  }

  const suggestions = suggestionsFor(staff);
  const uploading = session.attachments.some((a) => a.status === "uploading");
  const failedUpload = session.attachments.some((a) => a.status === "error");
  const canSend = !session.running && !session.loading && !session.loadError &&
    !uploading && !failedUpload && Boolean(draftText.trim() || session.attachments.length);
  const lastAssistantIndex = session.messages.map((m) => m.role).lastIndexOf("assistant");
  const activeTab = session.tabs.find((t) => t.id === session.activeTab) || session.tabs[0];

  const toggleSidebar = () => {
    const width = rootRef.current?.clientWidth || 1200;
    const narrow = compact || width <= 850 || (Boolean(session?.panelOpen) && width <= 1120);
    if (narrow) setMobileSidebar(!mobileSidebar);
    else setSidebarOpen(!sidebarOpen);
  };

  const openBrowser = (newTab = false) => {
    if (!newTab) {
      const existing = session.tabs.find((t) => t.kind === "browser");
      if (existing) {
        patch({ activeTab: existing.id, panelOpen: true });
        return;
      }
    }
    openTab(userId, session.key, {
      id: newTab ? localId("browser") : "browser:main",
      kind: "browser",
      title: "内置浏览器",
    });
  };

  return (
    <div
      ref={rootRef}
      className={`ag-workspace ${compact ? "compact" : ""} ${sidebarOpen ? "sidebar-visible" : "sidebar-hidden"} ${session.panelOpen ? "panel-visible" : ""} ${panelExpanded ? "panel-expanded" : ""}`}
      onDragEnter={(e) => {
        if (Array.from(e.dataTransfer.types || []).includes("Files")) {
          e.preventDefault();
          dragDepth.current++;
          setDragging(true);
        }
      }}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types || []).includes("Files")) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }
      }}
      onDragLeave={(e) => {
        if (Array.from(e.dataTransfer.types || []).includes("Files")) {
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (!dragDepth.current) setDragging(false);
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files?.length) {
          e.preventDefault();
          addFiles(Array.from(e.dataTransfer.files));
        }
        dragDepth.current = 0;
        setDragging(false);
      }}
    >
      {mobileSidebar && <div className="ag-sidebar-scrim" onClick={() => setMobileSidebar(false)} />}
      <aside className={`ag-sidebar ${mobileSidebar ? "mobile-open" : ""}`} aria-label="对话历史">
        <div className="ag-sidebar-brand">
          <span className="ag-logo"><GraduationCap size={21} /></span>
          <div><strong>智学</strong><small>你的智能助手</small></div>
          <button type="button" className="ag-icon ag-sidebar-close" onClick={toggleSidebar} aria-label="收起对话历史">
            <PanelLeft size={17} />
          </button>
        </div>
        <div className="ag-sidebar-top">
          <button type="button" className="ag-new-chat" onClick={() => newConversation()}>
            <SquarePen size={16} />新建对话<Plus size={15} className="ag-new-plus" />
          </button>
          <label className="ag-search">
            <Search size={15} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索对话" aria-label="搜索对话" />
            {query && <button type="button" className="ag-search-clear" onClick={() => setQuery("")} aria-label="清空搜索"><X size={13} /></button>}
          </label>
        </div>
        <div className="ag-conversation-list">
          {bucket.listError && (
            <div className="ag-sidebar-error">
              {bucket.listError}
              <button type="button" className="ag-action" onClick={() => refreshConversations(userId)}>重试</button>
            </div>
          )}
          {bucket.listLoading && !bucket.conversations.length && (
            <div className="ag-sidebar-empty"><span className="ag-spinner" />正在加载对话…</div>
          )}
          {!bucket.listLoading && !bucket.listError && !filteredConversations.length && (
            <div className="ag-sidebar-empty">{query ? "没有找到匹配的对话" : "还没有对话，开始你的第一次学习吧。"}</div>
          )}
          {groups.map((g) => (
            <div className="ag-conversation-group" key={g.name}>
              <div className="ag-group-label">{g.name}</div>
              {g.items.map((c) => {
                const s = Object.values(bucket.sessions).find((x) => x.conversationId === c.id);
                const active = session.conversationId === c.id;
                return (
                  <div key={c.id} className={`ag-conversation ${active ? "active" : ""}`}>
                    <button type="button" className="ag-conversation-main" onClick={() => selectConversation(c.id)}
                      title={c.title} aria-current={active ? "true" : undefined}>
                      {s?.running ? <LoaderCircle size={15} className="ag-spin" /> : <MessageSquare size={15} />}
                      <span>
                        <strong>{c.title || "未命名对话"}</strong>
                        {s?.running && <small>正在执行任务</small>}
                      </span>
                    </button>
                    <div className="ag-conversation-actions">
                      <button type="button" className="ag-icon" title="重命名" aria-label={`重命名对话：${c.title}`}
                        onClick={() => setConversationDialog({ kind: "rename", id: c.id, title: c.title })}>
                        <Pencil size={13} />
                      </button>
                      <button type="button" className="ag-icon ag-danger-hover" title="删除" aria-label={`删除对话：${c.title}`}
                        onClick={() => setConversationDialog({ kind: "delete", id: c.id, title: c.title })}>
                        <Trash size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="ag-sidebar-bottom">
          <button type="button" onClick={() => setMemoryOpen(true)}><Brain size={16} />学习记忆</button>
          <button type="button" onClick={() => navigate("tools")}><Wrench size={16} />工具中心<ArrowUpRight size={14} /></button>
        </div>
      </aside>

      <section className="ag-main">
        <header className="ag-header">
          <div className="ag-header-left">
            <button type="button" className={`ag-icon ag-menu-toggle ${sidebarOpen ? "desktop-hidden" : ""}`}
              onClick={toggleSidebar} title="对话历史" aria-label="打开对话历史">
              <PanelLeft size={18} />
            </button>
            <div className="ag-header-title">
              <h1 title={session.title}>{session.title || "新对话"}</h1>
              {session.running && <span className="ag-running-badge"><i />{session.stopping ? "正在停止" : "执行中"}</span>}
            </div>
          </div>
          <div className="ag-header-actions">
            <button type="button" className="ag-icon ag-header-new" onClick={() => newConversation()} title="新建对话" aria-label="新建对话">
              <SquarePen size={17} />
            </button>
            <button type="button" className="ag-icon ag-header-memory" onClick={() => setMemoryOpen(true)} title="学习记忆" aria-label="学习记忆">
              <Brain size={17} />
            </button>
            <button type="button" className="ag-btn ag-header-browser" onClick={() => openBrowser(false)} title="打开内置浏览器">
              <Globe size={16} /><span>浏览器</span>
            </button>
            <button type="button" className={`ag-icon ${session.panelOpen ? "active" : ""}`}
              title={session.panelOpen ? "收起右侧面板" : "展开右侧面板"}
              aria-label={session.panelOpen ? "收起右侧面板" : "展开右侧面板"}
              onClick={() => {
                if (session.panelOpen) {
                  patch({ panelOpen: false });
                  setPanelExpanded(false);
                } else if (session.tabs.length) patch({ panelOpen: true });
                else openBrowser(false);
              }}>
              <PanelRight size={18} />
            </button>
          </div>
        </header>

        <div className="ag-scroll-area">
          <div
            className="ag-scroll"
            ref={scrollRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
              stickRef.current = nearBottom;
              setShowJump(!nearBottom && session.messages.length > 0);
            }}
          >
            <div className="ag-thread">
              {session.loading ? (
                <div className="ag-loading-conversation" role="status">
                  <span className="ag-spinner" />正在加载对话…
                </div>
              ) : session.loadError ? (
                <div className="ag-empty ag-load-error">
                  <CircleX size={30} />
                  <strong>无法加载对话</strong>
                  <span>{session.loadError}</span>
                  <div className="ag-inline">
                    {session.conversationId && (
                      <button type="button" className="ag-btn ag-btn-primary"
                        onClick={() => loadConversation(userId, session.conversationId!, { force: true })}>重新加载</button>
                    )}
                    <button type="button" className="ag-btn" onClick={() => {
                      const s = createSession(userId);
                      activate(s.key);
                    }}>新建对话</button>
                  </div>
                </div>
              ) : session.messages.length === 0 ? (
                <div className="ag-welcome">
                  <div className="ag-welcome-heading">
                    <div className="ag-welcome-emblem"><Sparkles size={22} /></div>
                    <h2>{user?.real_name ? `${user.real_name}，` : ""}{staff ? "今天想处理哪些教学工作？" : "今天想学些什么？"}</h2>
                    <p className="ag-welcome-desc">
                      {staff
                        ? "告诉我你的教学任务，我会结合你的全部课程和班级帮你完成。"
                        : "作业、测评、课程资料和学习计划，都可以直接交给我。"}
                    </p>
                  </div>
                  <WelcomeTasks staff={staff} navigate={navigate} onCardPanel={openCardPanel} />
                  <div className="ag-welcome-section-head ag-suggest-head"><h3>你可以这样问我</h3></div>
                  <div className="ag-suggestions">
                    {suggestions.map((s) => {
                      const Icon = s.icon;
                      return (
                        <button type="button" key={s.title} className="ag-suggestion"
                          onClick={() => {
                            patch({ draft: s.prompt, mode: s.mode });
                            textareaRef.current?.focus();
                          }}>
                          <span className="ag-suggestion-icon"><Icon size={17} /></span>
                          <span className="ag-suggestion-text"><strong>{s.title}</strong><small>{s.description}</small></span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <>
                  {session.messages.map((m, i) => m.role === "user" ? (
                    <div className="ag-message ag-user" key={m.id}>
                      <div className="ag-user-body">
                        {m.regenerated && <div className="ag-regenerated"><RotateCcw size={12} />重新生成</div>}
                        {m.attachments.length > 0 && (
                          <div className="ag-user-attachments">
                            {m.attachments.map((f, j) => (
                              <button type="button" key={f.id || j} className={`ag-user-file ${isImage(f) ? "image" : ""}`}
                                onClick={() => f.id && openFile(f.id, fileName(f))}>
                                {isImage(f) && f.id ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img src={fileUrl(f.id)} alt={fileName(f)} loading="lazy" />
                                ) : <FileText size={18} />}
                                <span>{fileName(f)}</span>
                              </button>
                            ))}
                          </div>
                        )}
                        {m.content && <div className="ag-user-bubble">{m.content}</div>}
                        <div className="ag-user-meta">
                          {m.context && <span className="ag-user-context"><Quote size={11} />{contextLabel(m.context)}</span>}
                          <time>{formatDate(m.created_at)}</time>
                          {m.content && <CopyButton text={m.content} />}
                          <button type="button" className="ag-action" title="编辑后重新发送" aria-label="编辑后重新发送"
                            onClick={() => {
                              patch((s) => ({
                                draft: m.content,
                                attachments: s.attachments.length ? s.attachments : m.attachments.map((f) => ({
                                  key: localId("attachment"),
                                  name: fileName(f),
                                  size: f.size,
                                  file: f,
                                  status: "done" as const,
                                })),
                              }));
                              if (m.context) setContext(m.context);
                              textareaRef.current?.focus();
                            }}>
                            <Pencil size={13} />
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : m.role === "assistant" ? (
                    <AssistantMessage
                      key={m.id}
                      message={m}
                      session={session}
                      actions={actions}
                      isLast={i === lastAssistantIndex && i === session.messages.length - 1}
                      onRegenerate={regenerate}
                      onSaveNote={saveAnswer}
                    />
                  ) : null)}
                  {!session.running && session.messages[session.messages.length - 1]?.role === "user" && (
                    <div className="ag-inline ag-retry-row">
                      <span className="ag-muted">这条消息尚未获得回答。</span>
                      <button type="button" className="ag-btn ag-btn-sm" onClick={regenerate}><RotateCcw size={14} />重新发送</button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
          {showJump && (
            <button type="button" className="ag-jump" onClick={() => {
              stickRef.current = true;
              setShowJump(false);
              scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
            }}>
              <ArrowDown size={15} />{session.running ? "查看最新进展" : "回到底部"}
            </button>
          )}
        </div>

        <div className="ag-composer-area">
          {session.error && (
            <div className="ag-composer-error" role="alert">
              <CircleX size={15} /><span>{session.error}</span>
              <button type="button" className="ag-icon" aria-label="关闭提示" onClick={() => patch({ error: undefined })}><X size={14} /></button>
            </div>
          )}
          {pending.length > 0 && !activeInteraction && (
            <button type="button" className="ag-pending-banner"
              onClick={() => setDismissed((d) => ({ ...d, [`${activeKey}:${interactionId(pending[0])}`]: false }))}>
              <ClipboardList size={15} />智学正在等待你的回复，点击继续<ArrowRight size={14} />
            </button>
          )}
          <div className="ag-composer">
            {context && (
              <div className="ag-context-row">
                <div className="ag-context-chip" title={context.selection || contextLabel(context)}>
                  <button type="button" className="ag-context-main" onClick={() => {
                    if (context.file_id) openFile(context.file_id, context.title || "当前文件", context.page || 1);
                    else if (context.web_page_id) {
                      openTab(userId, session.key, {
                        id: "browser:main", kind: "browser", title: context.title || "内置浏览器",
                        pageId: context.web_page_id, url: context.url,
                      });
                    }
                  }}>
                    {context.web_page_id ? <Globe size={13} /> : <FileText size={13} />}
                    <span>{contextLabel(context)}</span>
                    {context.selection && <em>已选片段：{context.selection}</em>}
                  </button>
                  <button type="button" className="ag-context-remove" onClick={() => setContext(null)}
                    aria-label="移除当前上下文" title="移除当前上下文"><X size={13} /></button>
                </div>
              </div>
            )}

            {session.attachments.length > 0 && (
              <div className="ag-attachments">
                {session.attachments.map((a) => (
                  <div key={a.key} className={`ag-attachment ${a.status}`} title={a.error || a.name}>
                    {a.preview || (a.file && isImage(a.file)) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={a.preview || fileUrl(a.file.id)} alt="" />
                    ) : <span className="ag-attachment-icon"><FileText size={18} /></span>}
                    <button type="button" className="ag-attachment-info"
                      onClick={() => {
                        if (a.status === "error") void upload(session.key, a);
                        else if (a.file?.id) openFile(a.file.id, a.name);
                      }}>
                      <strong>{a.name}</strong>
                      <small>
                        {a.status === "uploading" ? "正在上传…" :
                          a.status === "error" ? `${a.error || "上传失败"} · 点击重试` :
                          a.size ? formatSize(a.size) : "已上传"}
                      </small>
                    </button>
                    {a.status === "uploading" && <LoaderCircle size={14} className="ag-spin" />}
                    <button type="button" className="ag-attachment-remove" onClick={() => removeAttachment(a)}
                      aria-label={`移除附件：${a.name}`}><X size={12} /></button>
                  </div>
                ))}
              </div>
            )}

            <textarea
              ref={textareaRef}
              className="ag-composer-input"
              value={draftText}
              onChange={(e) => {
                draftRef.current = e.target.value;
                setDraftText(e.target.value);
              }}
              onBlur={() => patch({ draft: draftRef.current })}
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={() => { composingRef.current = false; }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
                  if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
                  e.preventDefault();
                  if (canSend) send();
                }
              }}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData.files || []);
                if (!files.length) {
                  for (const item of Array.from(e.clipboardData.items || [])) {
                    if (item.kind === "file") {
                      const f = item.getAsFile();
                      if (f) files.push(f);
                    }
                  }
                }
                if (files.length) {
                  e.preventDefault();
                  addFiles(files);
                }
              }}
              placeholder={session.running ? "智学正在执行任务，你可以先写下一条消息…" :
                staff ? "向智学布置教学任务，或添加文件…" : "向智学提问，或交给它一项学习任务…"}
              aria-label="发送给智学的消息"
              rows={compact ? 1 : 2}
              disabled={Boolean(session.loadError)}
            />

            <div className="ag-composer-toolbar">
              <div className="ag-composer-tools">
                <input ref={fileInputRef} type="file" multiple hidden
                  onChange={(e) => {
                    addFiles(Array.from(e.target.files || []));
                    e.target.value = "";
                  }} />
                <input ref={imageInputRef} type="file" accept="image/*" multiple hidden
                  onChange={(e) => {
                    addFiles(Array.from(e.target.files || []));
                    e.target.value = "";
                  }} />
                <button type="button" className="ag-icon" title="添加文件" aria-label="添加文件"
                  onClick={() => fileInputRef.current?.click()}><Paperclip size={18} /></button>
                <button type="button" className="ag-icon ag-image-button" title="添加图片" aria-label="添加图片"
                  onClick={() => imageInputRef.current?.click()}><FileImage size={18} /></button>
                <div className="ag-mode" ref={modeRef}>
                  <button type="button" className="ag-mode-button" onClick={() => setModeOpen(!modeOpen)}
                    aria-haspopup="listbox" aria-expanded={modeOpen} title="选择工作模式">
                    <Sparkles size={14} />
                    <span>{modes.find((m) => m.value === session.mode)?.label || "智能模式"}</span>
                    <ChevronDown size={12} />
                  </button>
                  {modeOpen && (
                    <div className="ag-mode-menu" role="listbox" aria-label="工作模式">
                      {modes.map((m) => (
                        <button type="button" key={m.value} role="option" aria-selected={session.mode === m.value}
                          className={session.mode === m.value ? "active" : ""}
                          onClick={() => { patch({ mode: m.value }); setModeOpen(false); }}>
                          <strong>{m.label}</strong><small>{m.description}</small>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              {session.running ? (
                <button type="button" className="ag-send ag-stop" onClick={() => stopGeneration(userId, session.key)}
                  disabled={session.stopping} title="停止生成" aria-label="停止生成">
                  {session.stopping ? <LoaderCircle size={16} className="ag-spin" /> : <Square size={13} fill="currentColor" />}
                </button>
              ) : (
                <button type="button" className="ag-send" onClick={send} disabled={!canSend}
                  title="发送（Enter）" aria-label="发送消息">
                  <ArrowUp size={19} />
                </button>
              )}
            </div>
          </div>
          <div className="ag-composer-hint">
            <span>Enter 发送 · Shift + Enter 换行</span>
            <span>AI 生成内容请结合课程资料核对</span>
          </div>
        </div>
      </section>

      {session.panelOpen && session.tabs.length > 0 && (
        <>
          <div className="ag-resizer" role="separator" aria-orientation="vertical" aria-label="调整右侧面板宽度"
            onPointerDown={startResize} />
          <aside className="ag-right-panel" style={{ "--ag-panel-width": `${panelWidth}%` } as React.CSSProperties}
            aria-label="资料与浏览器面板">
            <div className="ag-panel-tabs">
              <div className="ag-panel-tab-list" role="tablist" aria-label="已打开的内容">
                {session.tabs.map((t) => {
                  const Icon = tabIcon(t);
                  const active = activeTab?.id === t.id;
                  return (
                    <div key={t.id} className={`ag-panel-tab ${active ? "active" : ""}`}>
                      <button type="button" role="tab" aria-selected={active} title={t.title}
                        onClick={() => patch({ activeTab: t.id })}>
                        <Icon size={14} /><span>{t.title}</span>
                      </button>
                      <button type="button" className="ag-tab-close" aria-label={`关闭标签页：${t.title}`}
                        onClick={() => {
                          closeTab(userId, session.key, t.id);
                          if (t.kind === "platform") refreshActionCards();
                        }}><X size={12} /></button>
                    </div>
                  );
                })}
              </div>
              <button type="button" className="ag-icon" title="新建浏览器标签页" aria-label="新建浏览器标签页"
                onClick={() => openBrowser(true)}><Plus size={16} /></button>
              <button type="button" className="ag-icon ag-expand" title={panelExpanded ? "还原面板" : "展开面板"}
                aria-label={panelExpanded ? "还原面板" : "展开面板"}
                onClick={() => setPanelExpanded(!panelExpanded)}>
                {panelExpanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
              <button type="button" className="ag-icon" title="收起面板" aria-label="收起面板"
                onClick={() => { patch({ panelOpen: false }); setPanelExpanded(false); }}><X size={16} /></button>
            </div>
            <div className="ag-panel-content">
              {session.tabs.map((t) => (
                <div key={`${session.key}:${t.id}`} className="ag-panel-page" hidden={activeTab?.id !== t.id}
                  role="tabpanel">
                  {t.kind === "browser" ? (
                    <BrowserPanel
                      user={user}
                      navigate={navigate}
                      pageId={t.pageId}
                      initialUrl={t.pageId ? undefined : t.url}
                      onAskAgent={askBrowser}
                      onPageChange={(p) => {
                        updateSession(userId, session.key, (s) => ({
                          tabs: s.tabs.map((tab) => tab.id === t.id ? { ...tab, title: p.title } : tab),
                        }));
                      }}
                    />
                  ) : t.kind === "file" && t.fileId ? (
                    <div className="ag-file-panel">
                      <div className="ag-file-toolbar">
                        <FileText size={15} />
                        <span title={t.title}>{t.title}</span>
                        <div className="ag-grow" />
                        <a className="ag-icon" href={fileUrl(t.fileId, { download: true })} download
                          title="下载文件" aria-label="下载文件"><Download size={15} /></a>
                        <button type="button" className="ag-icon" title="在资料库中打开" aria-label="在资料库中打开"
                          onClick={() => navigate("library", { file: t.fileId, page: t.page || 1 })}>
                          <ExternalLink size={15} />
                        </button>
                      </div>
                      {t.citation?.text && (
                        <details className="ag-cited-excerpt">
                          <summary><Quote size={13} />引用 [{t.citation.index}] · 第 {t.page || 1} 页</summary>
                          <p>{t.citation.text}</p>
                        </details>
                      )}
                      <div className="ag-file-preview">
                        <FilePreview
                          key={`${t.fileId}:${t.page || 1}:${t.revision || 0}`}
                          fileId={t.fileId}
                          initialPage={t.page || 1}
                          compact
                          onAskAgent={(ctx) => askFile(ctx, t.title)}
                        />
                      </div>
                    </div>
                  ) : t.kind === "platform" && t.url ? (
                    <PlatformPanel
                      user={user}
                      courses={courses}
                      link={t.url}
                      navigate={navigate}
                      onFile={(id, page) => openFile(id, "文件预览", page || 1)}
                      onAsk={(options) => {
                        if (options.context) setContext(options.context);
                        if (options.prompt) patch({ draft: options.prompt });
                        focusComposer();
                      }}
                    />
                  ) : t.kind === "artifact" && t.artifact ? (
                    <ArtifactPreview artifact={t.artifact} navigate={navigate} onLink={handleLink} />
                  ) : t.kind === "citation" && t.citation ? (
                    <div className="ag-preview-scroll">
                      <h2 className="ag-preview-title">{t.citation.title}</h2>
                      <p className="ag-muted">{t.citation.loc}</p>
                      <Markdown onLink={handleLink}>{t.citation.text || "暂无引用内容"}</Markdown>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </aside>
        </>
      )}

      {dragging && (
        <div className="ag-drop-overlay">
          <div><Upload size={30} /><strong>松开鼠标，添加附件</strong><span>支持课程文档、作业文件和图片</span></div>
        </div>
      )}
      {toast && <div className="ag-toast" role="status">{toast}</div>}

      {memoryOpen && <MemoryDialog onClose={() => setMemoryOpen(false)} />}
      {conversationDialog && (
        <ConversationDialog
          kind={conversationDialog.kind}
          title={conversationDialog.title}
          onClose={() => setConversationDialog(null)}
          onConfirm={async (title) => {
            if (conversationDialog.kind === "rename") {
              await renameConversation(userId, conversationDialog.id, title);
            } else {
              const wasActive = session.conversationId === conversationDialog.id;
              await deleteConversation(userId, conversationDialog.id);
              if (wasActive) {
                const s = createSession(userId);
                activate(s.key);
              }
            }
          }}
        />
      )}
      {activeInteraction && (
        <InteractionDialog
          key={`${activeKey}:${interactionId(activeInteraction)}`}
          event={activeInteraction}
          userId={userId}
          sessionKey={activeKey}
          onDismiss={() => setDismissed((d) => ({
            ...d, [`${activeKey}:${interactionId(activeInteraction)}`]: true,
          }))}
        />
      )}
    </div>
  );
}
