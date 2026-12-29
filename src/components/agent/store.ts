"use client";

import { useSyncExternalStore } from "react";
import { request } from "../shared/api";
import type { ActionCard } from "@/lib/agent/card-types";
import {
  AgentContext, AgentEvent, Artifact, Citation, Mode,
  errMsg, fileName, localId, mergeEvent, parseMaybe, post,
} from "./common";

export type Conversation = {
  id: string;
  title: string;
  course_id?: string | null;
  created_at: string;
  updated_at: string;
};

export type Message = {
  id: string;
  role: "user" | "assistant" | string;
  content: string;
  events: AgentEvent[];
  attachments: any[];
  created_at: string;
  status?: "running" | "done" | "error" | "cancelled";
  startedAt?: number;
  endedAt?: number;
  context?: AgentContext | null;
  courseId?: string;
  mode?: Mode;
  regenerated?: boolean;
};

export type Attachment = {
  key: string;
  name: string;
  size?: number;
  file?: any;
  original?: File;
  preview?: string;
  status: "uploading" | "done" | "error";
  error?: string;
};

export type PanelTab = {
  id: string;
  kind: "file" | "browser" | "artifact" | "citation" | "platform";
  card?: ActionCard;
  title: string;
  fileId?: string;
  page?: number;
  revision?: number;
  pageId?: string;
  url?: string;
  artifact?: Artifact;
  citation?: Citation;
};

export type Session = {
  key: string;
  conversationId?: string;
  title: string;
  courseId: string;
  mode: Mode;
  messages: Message[];
  loaded: boolean;
  loading: boolean;
  loadError?: string;
  running: boolean;
  remote: boolean;
  stopping: boolean;
  error?: string;
  tabs: PanelTab[];
  activeTab?: string;
  panelOpen: boolean;
  draft: string;
  attachments: Attachment[];
  resolved: Record<string, string>;
  deleted?: boolean;
  revision: number;
};

type Run = {
  controller: AbortController;
  pendingStop: boolean;
  conversationId?: string;
};

type Bucket = {
  userId: string;
  conversations: Conversation[];
  listLoading: boolean;
  listError?: string;
  sessions: Record<string, Session>;
  active: Record<string, string>;
  runs: Record<string, Run>;
  version: number;
};

const buckets = new Map<string, Bucket>();
const listeners = new Set<() => void>();
let globalVersion = 0;

function emit() {
  globalVersion++;
  listeners.forEach((l) => l());
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useStore() {
  return useSyncExternalStore(
    subscribe,
    () => globalVersion,
    () => 0,
  );
}

export function getBucket(userId: string): Bucket {
  let b = buckets.get(userId);
  if (!b) {
    b = {
      userId,
      conversations: [],
      listLoading: false,
      sessions: {},
      active: {},
      runs: {},
      version: 0,
    };
    buckets.set(userId, b);
  }
  return b;
}

export function createSession(userId: string, init: Partial<Session> = {}): Session {
  const b = getBucket(userId);
  const key = init.key || localId("session");
  const s: Session = {
    key,
    title: "新对话",
    mode: "auto",
    messages: [],
    loaded: true,
    loading: false,
    running: false,
    remote: false,
    stopping: false,
    tabs: [],
    panelOpen: false,
    draft: "",
    attachments: [],
    resolved: {},
    revision: 0,
    ...init,
    courseId: "",
  };
  b.sessions = { ...b.sessions, [key]: s };
  emit();
  return s;
}

export function getSession(userId: string, key?: string): Session | undefined {
  if (!key) return undefined;
  return getBucket(userId).sessions[key];
}

export function updateSession(
  userId: string,
  key: string,
  patch: Partial<Session> | ((s: Session) => Partial<Session>),
) {
  const b = getBucket(userId);
  const s = b.sessions[key];
  if (!s || s.deleted) return;
  const p = typeof patch === "function" ? patch(s) : patch;
  b.sessions = { ...b.sessions, [key]: { ...s, ...p } };
  emit();
}

export function findConversation(userId: string, id: string): Session | undefined {
  return Object.values(getBucket(userId).sessions).find(
    (s) => !s.deleted && s.conversationId === id,
  );
}

function storageKey(userId: string, scope: string) {
  return `zhixue-agent:${userId}:${scope}`;
}

export function rememberActive(userId: string, scope: string, key: string) {
  const b = getBucket(userId);
  b.active[scope] = key;
  try {
    const s = b.sessions[key];
    if (s?.conversationId) sessionStorage.setItem(storageKey(userId, scope), s.conversationId);
    else sessionStorage.removeItem(storageKey(userId, scope));
  } catch {
    // Storage may be unavailable.
  }
}

export function rememberedConversation(userId: string, scope: string): string | null {
  try {
    return sessionStorage.getItem(storageKey(userId, scope));
  } catch {
    return null;
  }
}

export async function refreshConversations(userId: string) {
  const b = getBucket(userId);
  b.listLoading = true;
  emit();
  try {
    const data = await request<{ conversations: Conversation[] }>("/api/agent/conversations");
    b.conversations = (data.conversations || []).slice().sort(
      (a, c) => new Date(c.updated_at).getTime() - new Date(a.updated_at).getTime(),
    );
    b.listError = undefined;
  } catch (e) {
    b.listError = errMsg(e);
  } finally {
    b.listLoading = false;
    emit();
  }
}

function normalizeMessage(m: any): Message {
  let events = parseMaybe(m.events ?? m.events_json ?? []);
  if (!Array.isArray(events)) events = [];
  let attachments = parseMaybe(m.attachments ?? m.attachments_json ?? []);
  if (!Array.isArray(attachments)) attachments = [];
  const merged = events.reduce(
    (acc: AgentEvent[], e: AgentEvent) => (e && e.type ? mergeEvent(acc, e) : acc),
    [],
  );
  return {
    id: String(m.id || localId("msg")),
    role: m.role,
    content: typeof m.content === "string" ? m.content : "",
    events: merged,
    attachments,
    created_at: m.created_at || new Date().toISOString(),
    context: m.context || null,
    status: persistedStatus(merged),
  };
}

function persistedStatus(events: AgentEvent[]): Message["status"] {
  const done = [...events].reverse().find((e) => e.type === "done");
  if (done?.status === "cancelled" || done?.status === "error") return done.status;
  if (events.some((e) => e.type === "error")) return "error";
  if (events.some((e) => e.type === "status" && e.status === "cancelled")) return "cancelled";
  return undefined;
}

export function forgetConversation(userId: string, id: string) {
  const b = getBucket(userId);
  const session = findConversation(userId, id);
  if (session) {
    delete b.sessions[session.key];
    for (const [scope, key] of Object.entries(b.active)) if (key === session.key) delete b.active[scope];
  }
  try {
    for (const scope of ["full", "compact"]) {
      if (sessionStorage.getItem(storageKey(userId, scope)) === id) sessionStorage.removeItem(storageKey(userId, scope));
    }
  } catch {
    // Storage may be unavailable.
  }
  emit();
}

export async function loadConversation(
  userId: string,
  id: string,
  opts: { force?: boolean; silent?: boolean } = {},
): Promise<Session> {
  let s = findConversation(userId, id);
  if (!s) {
    const c = getBucket(userId).conversations.find((x) => x.id === id);
    s = createSession(userId, {
      conversationId: id,
      title: c?.title || "对话",
      courseId: c?.course_id || "",
      loaded: false,
    });
  }
  const key = s.key;
  if (s.running && !s.remote) return s;
  if (s.loading) return s;
  if (s.loaded && !opts.force) return s;

  const revision = s.revision;
  updateSession(userId, key, { loading: !opts.silent, loadError: undefined });
  try {
    const data = await request<any>(`/api/agent/conversations?id=${encodeURIComponent(id)}`);
    const current = getSession(userId, key);
    if (!current || current.deleted) return s;
    if (current.revision !== revision || (current.running && !current.remote)) {
      updateSession(userId, key, { loading: false });
      return current;
    }
    const messages: Message[] = (data.messages || []).map(normalizeMessage);
    const running = Boolean(data.running);
    if (running) {
      const last = messages[messages.length - 1];
      if (last?.role === "assistant") last.status = "running";
      else {
        messages.push({
          id: `pending_${id}`,
          role: "assistant",
          content: "",
          events: [],
          attachments: [],
          created_at: new Date().toISOString(),
          status: "running",
        });
      }
    }
    updateSession(userId, key, {
      title: data.conversation?.title || current.title,
      courseId: "",
      messages,
      loaded: true,
      loading: false,
      running,
      remote: running,
      stopping: running ? current.stopping : false,
      loadError: undefined,
    });
  } catch (e) {
    updateSession(userId, key, {
      loading: false,
      ...(opts.silent ? {} : { loadError: errMsg(e) }),
    });
  }
  return getSession(userId, key) || s;
}

const following = new Set<string>();

export async function followConversation(userId: string, id: string) {
  const token = `${userId}:${id}`;
  if (following.has(token)) return;
  following.add(token);
  let delay = 400;
  try {
    while (true) {
      const session = findConversation(userId, id);
      if (!session || session.deleted || !session.running || !session.remote) return;
      try {
        const res = await fetch(`/api/agent/chat?conversation_id=${encodeURIComponent(id)}`);
        if (res.status === 401) {
          window.location.href = "/login";
          return;
        }
        if (res.status === 404 || !res.body) {
          await loadConversation(userId, id, { force: true, silent: true });
          return;
        }
        if (!res.ok) throw new Error("续流失败");
        delay = 400;
        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        const apply = (line: string) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          let payload = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
          if (!payload || payload === "[DONE]") return;
          let event: AgentEvent;
          try { event = JSON.parse(payload); } catch { return; }
          if (!event?.type) return;
          if (!event.id) event = { ...event, id: localId("event") };
          updateSession(userId, session.key, (cur) => {
            const messages = cur.messages.slice();
            const last = messages[messages.length - 1];
            if (!last || last.role !== "assistant") return {};
            const events = mergeEvent(last.events, event);
            const done = event.type === "done" || event.type === "error";
            messages[messages.length - 1] = {
              ...last,
              events,
              status: done ? (event.type === "error" ? "error" : "done") : "running",
              content: event.type === "text" && !event.data?.intermediate ? (event.content || last.content) : last.content,
            };
            return {
              messages,
              running: !done,
              remote: !done,
              error: done ? undefined : cur.error,
            };
          });
        };
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl = buffer.indexOf("\n");
          while (nl >= 0) {
            apply(buffer.slice(0, nl));
            buffer = buffer.slice(nl + 1);
            nl = buffer.indexOf("\n");
          }
        }
        if (buffer.trim()) apply(buffer);
        const current = findConversation(userId, id);
        if (!current?.running || !current.remote) {
          void refreshConversations(userId);
          return;
        }
      } catch {
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay = Math.min(5000, delay * 2);
        await loadConversation(userId, id, { force: true, silent: true });
      }
    }
  } finally {
    following.delete(token);
  }
}

export async function renameConversation(userId: string, id: string, title: string) {
  await request("/api/agent/conversations", {
    method: "PATCH",
    body: JSON.stringify({ id, title }),
  });
  const b = getBucket(userId);
  b.conversations = b.conversations.map((c) => (c.id === id ? { ...c, title } : c));
  const s = findConversation(userId, id);
  if (s) updateSession(userId, s.key, { title });
  emit();
}

export async function deleteConversation(userId: string, id: string) {
  const b = getBucket(userId);
  const s = findConversation(userId, id);
  if (s?.running) {
    try {
      await post("/api/agent/stop", { conversation_id: id });
    } catch {
      // Deletion itself reports any server error.
    }
  }
  await request(`/api/agent/conversations?id=${encodeURIComponent(id)}`, { method: "DELETE" });
  b.conversations = b.conversations.filter((c) => c.id !== id);
  if (s) {
    b.runs[s.key]?.controller.abort();
    delete b.runs[s.key];
    const sessions = { ...b.sessions };
    delete sessions[s.key];
    b.sessions = sessions;
    for (const scope of Object.keys(b.active)) {
      if (b.active[scope] === s.key) delete b.active[scope];
    }
  }
  try {
    for (const scope of ["full", "compact"]) {
      if (sessionStorage.getItem(storageKey(userId, scope)) === id)
        sessionStorage.removeItem(storageKey(userId, scope));
    }
  } catch {
    // Ignore unavailable storage.
  }
  emit();
}

export function openTab(userId: string, key: string, tab: Omit<PanelTab, "id"> & { id?: string }) {
  updateSession(userId, key, (s) => {
    let id = tab.id;
    if (!id) {
      if (tab.kind === "file") id = `file:${tab.fileId}`;
      else if (tab.kind === "browser") id = "browser:main";
      else id = localId(tab.kind);
    }
    const existing = s.tabs.find((t) => t.id === id);
    const next: PanelTab = {
      ...existing,
      ...tab,
      id,
      revision: (existing?.revision || 0) + 1,
    };
    let tabs = existing ? s.tabs.map((t) => (t.id === id ? next : t)) : [...s.tabs, next];
    if (tabs.length > 12) {
      const removable = tabs.find((t) => t.id !== id);
      tabs = tabs.filter((t) => t !== removable);
    }
    return { tabs, activeTab: id, panelOpen: true };
  });
}

export function closeTab(userId: string, key: string, id: string) {
  updateSession(userId, key, (s) => {
    const index = s.tabs.findIndex((t) => t.id === id);
    const tabs = s.tabs.filter((t) => t.id !== id);
    let activeTab = s.activeTab;
    if (activeTab === id) activeTab = tabs[Math.min(index, tabs.length - 1)]?.id;
    return { tabs, activeTab, panelOpen: tabs.length > 0 && s.panelOpen };
  });
}

export function interactionId(e: AgentEvent): string {
  return String(
    (e.type === "form" ? e.data?.form_id : e.data?.approval_id) ||
      e.data?.form_id ||
      e.data?.approval_id ||
      e.id,
  );
}

export function isPendingInteraction(s: Session, e: AgentEvent): boolean {
  if (e.type !== "form" && e.type !== "approval") return false;
  if (!s.running) return false;
  if (s.resolved[interactionId(e)]) return false;
  if (e.status && e.status !== "waiting" && e.status !== "running") return false;
  if (e.data?.resolved || e.data?.response) return false;
  return true;
}

function cleanContext(ctx?: AgentContext | null) {
  if (!ctx) return undefined;
  const out: Record<string, any> = {};
  if (ctx.file_id) out.file_id = ctx.file_id;
  if (ctx.page) out.page = ctx.page;
  if (ctx.selection) out.selection = ctx.selection;
  if (ctx.web_page_id) out.web_page_id = ctx.web_page_id;
  return Object.keys(out).length ? out : undefined;
}

export type SendInput = {
  message: string;
  attachments?: any[];
  context?: AgentContext | null;
  courseId?: string;
  mode?: Mode;
  regenerated?: boolean;
  onFailure?: () => void;
};

function finalizeEvents(events: AgentEvent[], status: "done" | "error" | "cancelled"): AgentEvent[] {
  return events.map((e) => {
    if (e.status === "running" || e.status === "waiting") {
      return {
        ...e,
        status: status === "done" ? (e.status === "waiting" ? "cancelled" : "done") : status,
      };
    }
    return e;
  });
}

export async function sendMessage(userId: string, key: string, input: SendInput): Promise<boolean> {
  const b = getBucket(userId);
  const s = b.sessions[key];
  if (!s || s.running || s.loading) return false;

  const now = Date.now();
  const courseId = "";
  const mode = input.mode ?? s.mode;
  const attachments = input.attachments || [];
  const userMsgId = localId("user");
  const assistantId = localId("assistant");
  const userMessage: Message = {
    id: userMsgId,
    role: "user",
    content: input.message,
    events: [],
    attachments,
    created_at: new Date(now).toISOString(),
    context: input.context || null,
    courseId,
    mode,
    regenerated: input.regenerated,
  };
  const assistant: Message = {
    id: assistantId,
    role: "assistant",
    content: "",
    events: [],
    attachments: [],
    created_at: new Date(now).toISOString(),
    status: "running",
    startedAt: now,
  };

  const run: Run = {
    controller: new AbortController(),
    pendingStop: false,
    conversationId: s.conversationId,
  };
  b.runs[key] = run;
  updateSession(userId, key, {
    messages: [...s.messages, userMessage, assistant],
    running: true,
    remote: false,
    stopping: false,
    error: undefined,
    revision: s.revision + 1,
    title: s.messages.length ? s.title : input.message.slice(0, 40) || "附件分析",
  });

  let events: AgentEvent[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let finished = false;
  let userCancelled = false;
  let serverError = false;
  let receivedStart = false;
  let accepted = false;
  const seenBrowser = new Set<string>();

  const patchAssistant = (fn: (m: Message) => Message) => {
    updateSession(userId, key, (cur) => ({
      messages: cur.messages.map((m) => (m.id === assistantId ? fn(m) : m)),
    }));
  };
  const flush = () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    patchAssistant((m) => ({ ...m, events }));
  };

  const bindConversation = (id: string) => {
    if (!id) return;
    const cur = getSession(userId, key);
    if (!cur) return;
    const isNew = cur.conversationId !== id;
    run.conversationId = id;
    if (isNew) {
      updateSession(userId, key, { conversationId: id });
      const timestamp = new Date().toISOString();
      if (!b.conversations.some((c) => c.id === id)) {
        b.conversations = [
          {
            id,
            title: cur.title,
            course_id: courseId || null,
            created_at: timestamp,
            updated_at: timestamp,
          },
          ...b.conversations,
        ];
        emit();
      }
      for (const scope of Object.keys(b.active)) {
        if (b.active[scope] === key) rememberActive(userId, scope, key);
      }
    }
    if (run.pendingStop) {
      run.pendingStop = false;
      void requestStop(userId, key);
    }
  };

  const handle = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let payload = trimmed;
    if (payload.startsWith("data:")) payload = payload.slice(5).trim();
    if (!payload || payload === "[DONE]") return;
    let e: AgentEvent;
    try {
      e = JSON.parse(payload);
    } catch {
      return;
    }
    if (!e || typeof e !== "object" || !e.type) return;
    if (!e.id) e = { ...e, id: localId("event") };
    events = mergeEvent(events, e);

    if (e.type === "start") {
      receivedStart = true;
      bindConversation(String(e.data?.conversation_id || ""));
    }
    if (e.type === "browser" && e.data?.page_id) {
      const browserKey = `${e.id}:${e.data.page_id}`;
      if (!seenBrowser.has(browserKey)) {
        seenBrowser.add(browserKey);
        openTab(userId, key, {
          id: "browser:main",
          kind: "browser",
          title: e.data.title || "内置浏览器",
          pageId: String(e.data.page_id),
          url: e.data.url,
        });
      }
    }
    if (e.type === "done") {
      finished = true;
      if (e.data?.conversation_id) bindConversation(String(e.data.conversation_id));
    }
    if (e.type === "error") serverError = true;
    if (e.type === "status" && e.status === "cancelled") userCancelled = true;

    if (e.type === "form" || e.type === "approval" || e.type === "done" || e.type === "error") {
      flush();
    } else if (!flushTimer) {
      flushTimer = setTimeout(flush, 40);
    }
  };

  let failed = false;
  let connectionLost = false;
  try {
    const res = await fetch("/api/agent/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(s.conversationId ? { conversation_id: s.conversationId } : {}),
        message: input.message,
        attachment_ids: attachments.map((a) => a.id).filter(Boolean),
        context: cleanContext(input.context),
        mode,
      }),
      signal: run.controller.signal,
    });
    if (res.status === 401) {
      window.location.href = "/login";
      throw new Error("登录已过期，请重新登录");
    }
    if (!res.ok) {
      const text = await res.text();
      let message = `发送失败（${res.status}）`;
      try {
        message = JSON.parse(text).error || message;
      } catch {
        // Keep the generic error for non-JSON responses.
      }
      throw new Error(message);
    }
    accepted = true;
    if (!res.body) throw new Error("服务器未返回可读取的响应");
    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl = buffer.indexOf("\n");
        while (nl >= 0) {
          handle(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
          nl = buffer.indexOf("\n");
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) handle(buffer);
    } catch (e) {
      connectionLost = true;
      throw e;
    }
    if (!finished) connectionLost = true;
  } catch (e) {
    if (!run.controller.signal.aborted) {
      failed = true;
      if (!connectionLost) {
        events = mergeEvent(events, {
          id: localId("error"),
          type: "error",
          content: errMsg(e),
          status: "error",
        });
      }
    }
  } finally {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
  }

  const current = getSession(userId, key);
  if (!current || current.deleted) {
    delete b.runs[key];
    return false;
  }

  const cancelled = current.stopping || userCancelled || run.controller.signal.aborted;
  delete b.runs[key];

  if (accepted && !finished && run.conversationId && !run.controller.signal.aborted) {
    try {
      const data = await request<any>(
        `/api/agent/conversations?id=${encodeURIComponent(run.conversationId)}`,
      );
      if (data.running) {
        patchAssistant((m) => ({ ...m, events, status: "running" }));
        updateSession(userId, key, {
          running: true,
          remote: true,
          stopping: false,
          error: "连接暂时中断，正在同步任务进度",
        });
        void refreshConversations(userId);
        return true;
      }
      if (Array.isArray(data.messages) && data.messages.length) {
        const persisted = data.messages.map(normalizeMessage);
        const last = persisted[persisted.length - 1];
        if (last?.role === "assistant") {
          updateSession(userId, key, {
            messages: persisted,
            running: false,
            remote: false,
            stopping: false,
            error: undefined,
          });
          void refreshConversations(userId);
          return true;
        }
      }
    } catch {
      // Preserve the locally received content below.
    }
  }

  if (!finished && !cancelled && connectionLost) {
    events = mergeEvent(events, {
      id: localId("error"),
      type: "error",
      content: "连接已中断，回答可能不完整。你可以重新生成此回答。",
      status: "error",
    });
    failed = true;
  }

  const status: Message["status"] = cancelled
    ? "cancelled"
    : failed || serverError
      ? "error"
      : "done";
  patchAssistant((m) => ({
    ...m,
    events: finalizeEvents(events, status === "error" ? "error" : status === "cancelled" ? "cancelled" : "done"),
    status,
    endedAt: Date.now(),
  }));
  updateSession(userId, key, { running: false, remote: false, stopping: false });

  if (!accepted && !receivedStart) input.onFailure?.();
  void refreshConversations(userId);
  return accepted;
}

async function requestStop(userId: string, key: string) {
  const b = getBucket(userId);
  const s = b.sessions[key];
  const id = b.runs[key]?.conversationId || s?.conversationId;
  if (!s || !id) return;
  try {
    await post("/api/agent/stop", { conversation_id: id });
    const run = b.runs[key];
    if (run) {
      // Give the server a moment to flush its final events.
      setTimeout(() => {
        if (b.runs[key] === run) run.controller.abort();
      }, 2500);
    } else if (s.remote) {
      setTimeout(() => {
        void loadConversation(userId, id, { force: true, silent: true });
      }, 400);
    }
  } catch (e) {
    updateSession(userId, key, { stopping: false, error: `停止失败：${errMsg(e)}` });
  }
}

export async function stopGeneration(userId: string, key: string) {
  const b = getBucket(userId);
  const s = b.sessions[key];
  if (!s?.running || s.stopping) return;
  updateSession(userId, key, { stopping: true });
  const run = b.runs[key];
  if (run && !run.conversationId) {
    run.pendingStop = true;
    setTimeout(() => {
      if (b.runs[key] === run && run.pendingStop) run.controller.abort();
    }, 8000);
    return;
  }
  await requestStop(userId, key);
}

export async function respondInteraction(
  userId: string,
  key: string,
  e: AgentEvent,
  response: { values?: Record<string, any>; approved?: boolean; cancelled?: boolean },
) {
  const id = interactionId(e);
  await post("/api/agent/respond", { id, ...response });
  const label = response.cancelled
    ? "已取消"
    : e.type === "approval"
      ? response.approved
        ? "已批准"
        : "已拒绝"
      : "已提交";
  updateSession(userId, key, (s) => ({ resolved: { ...s.resolved, [id]: label } }));
}

export function contextLabel(ctx: AgentContext | null | undefined): string {
  if (!ctx) return "";
  if (ctx.web_page_id) return ctx.title || ctx.url || "当前网页";
  const name = ctx.title || "当前文件";
  return `${name}${ctx.page ? ` · 第 ${ctx.page} 页` : ""}`;
}

export { fileName };
