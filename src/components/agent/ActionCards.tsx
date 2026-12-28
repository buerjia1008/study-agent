"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowRight, Bell, BookOpen, CalendarDays, CircleAlert, ClipboardCheck,
  ClipboardList, ExternalLink, FileText, GraduationCap, Megaphone,
  PanelRight, RotateCcw, Users,
} from "lucide-react";
import { navigateFromLink, rpc, type Navigate } from "../shared/api";
import type { ActionCard, CardKind, CardsData } from "@/lib/agent/card-types";
import { post } from "./common";

export const cardIcons: Record<CardKind, any> = {
  homework: ClipboardList,
  assessment: ClipboardCheck,
  course: GraduationCap,
  file: FileText,
  wrong: BookOpen,
  announcement: Megaphone,
  notification: Bell,
  class: Users,
  event: CalendarDays,
};

export const cardLabels: Record<CardKind, string> = {
  homework: "作业",
  assessment: "测评",
  course: "课程",
  file: "资料",
  wrong: "错题",
  announcement: "公告",
  notification: "通知",
  class: "班级",
  event: "日程",
};

export const CARDS_CHANGED = "zhixue:cards-changed";

export function refreshActionCards() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CARDS_CHANGED));
}

type Waiter = {
  cards: ActionCard[];
  resolve: (cards: ActionCard[]) => void;
  reject: (e: unknown) => void;
};

let queue: Waiter[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

function fetchCards(cards: ActionCard[]): Promise<ActionCard[]> {
  return new Promise((resolve, reject) => {
    queue.push({ cards, resolve, reject });
    if (!timer) timer = setTimeout(flush, 30);
  });
}

async function flush() {
  timer = null;
  const batch = queue;
  queue = [];
  const unique = new Map<string, ActionCard>();
  for (const w of batch) for (const c of w.cards) unique.set(c.key, c);
  const refs = [...unique.values()].map((c) => ({ kind: c.kind, id: c.id, ...(c.page ? { page: c.page } : {}) }));
  try {
    const result = new Map<string, ActionCard>();
    for (let i = 0; i < refs.length; i += 100) {
      const data = await post<{ cards: ActionCard[] }>("/api/agent/cards", { cards: refs.slice(i, i + 100) });
      for (const c of data.cards || []) result.set(c.key, c);
    }
    for (const w of batch) {
      w.resolve(w.cards.map((original) => {
        const fresh = result.get(original.key);
        if (!fresh) return original;
        // Preserve the page selected by this particular message.
        if (original.kind === "file" && original.page && !fresh.unavailable && fresh.page !== original.page) {
          return {
            ...fresh,
            page: original.page,
            link: original.link,
            description: original.description,
          };
        }
        return fresh;
      }));
    }
  } catch (e) {
    for (const w of batch) w.reject(e);
  }
}

function deadline(c: ActionCard): { text: string; urgent: boolean } | null {
  if (c.kind === "homework" || c.kind === "assessment") {
    if (!c.due_at) return { text: "无截止时间", urgent: false };
  } else if (!c.due_at) {
    return c.time_label ? { text: c.time_label, urgent: false } : null;
  }
  const d = new Date(c.due_at!);
  if (Number.isNaN(d.getTime())) return { text: `截止 ${c.due_at}`, urgent: false };
  const sameYear = d.getFullYear() === new Date().getFullYear();
  const text = d.toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    ...(sameYear ? {} : { year: "numeric" }),
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const remaining = d.getTime() - Date.now();
  let suffix = "";
  if (c.pending && remaining > 0) {
    if (remaining < 3600_000) suffix = `（剩 ${Math.max(1, Math.ceil(remaining / 60000))} 分钟）`;
    else if (remaining < 86400_000) suffix = `（剩 ${Math.ceil(remaining / 3600_000)} 小时）`;
  }
  return { text: `截止 ${text}${suffix}`, urgent: Boolean(c.pending && remaining < 86400_000) };
}

export type CardActions = {
  navigate: Navigate;
  onCardPanel?: (card: ActionCard) => void;
};

export function ActionCardItem({ card: c, navigate, onCardPanel }: { card: ActionCard } & CardActions) {
  const Icon = c.unavailable ? CircleAlert : cardIcons[c.kind] || FileText;
  const time = c.unavailable ? null : deadline(c);

  const openFull = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (c.kind === "notification" && c.status === "未读") {
      void rpc("notifications.read", { id: c.id }).catch(() => {});
    }
    navigateFromLink(c.link, navigate);
  };

  if (c.unavailable) {
    return (
      <div className="ag-task-card unavailable">
        <span className="ag-task-icon"><Icon size={17} /></span>
        <div className="ag-task-content"><strong className="ag-task-title">此内容已不可用</strong>
          <div className="ag-task-meta">内容可能已删除，或你当前没有访问权限。</div>
        </div>
      </div>
    );
  }

  const primary = Boolean(c.pending);
  return (
    <article className={`ag-task-card kind-${c.kind}`}>
      <span className="ag-task-icon"><Icon size={17} /></span>
      <div className="ag-task-content">
        <div className="ag-task-top">
          <span className="ag-task-course">{c.course_name || cardLabels[c.kind]}</span>
          {c.course_name && c.kind !== "course" && <span className="ag-task-kind">{cardLabels[c.kind]}</span>}
          <span className={`ag-task-status tone-${c.tone}`}>{c.status}</span>
        </div>
        <a className="ag-task-title" href={c.link} onClick={openFull} title={c.title}>{c.title}</a>
        {c.description && <div className="ag-task-description" title={c.description}>{c.description}</div>}
        {time && <div className={`ag-task-meta ${time.urgent ? "urgent" : ""}`}><CalendarDays size={12} />{time.text}</div>}
      </div>
      <div className="ag-task-actions">
        <a className={`ag-btn ag-btn-sm ${primary ? "ag-btn-primary" : "ag-btn-soft"}`} href={c.link} onClick={openFull}>
          {c.action || "打开"}<ArrowRight size={13} />
        </a>
        {onCardPanel && (
          <button type="button" className="ag-task-side" onClick={() => onCardPanel(c)}
            title="在右侧面板打开" aria-label={`在右侧面板打开：${c.title}`}>
            <PanelRight size={13} />侧栏打开
          </button>
        )}
      </div>
    </article>
  );
}

export function ActionCards({
  data, navigate, onCardPanel, title = "相关内容",
}: { data: CardsData; title?: string } & CardActions) {
  const initial = useMemo(() => Array.isArray(data?.cards) ? data.cards : [], [data]);
  const signature = JSON.stringify(initial);
  const [cards, setCards] = useState<ActionCard[]>(initial);

  useEffect(() => {
    setCards(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  useEffect(() => {
    let alive = true;
    let sequence = 0;
    const refresh = () => {
      if (!initial.length) return;
      const seq = ++sequence;
      void fetchCards(initial).then((fresh) => {
        if (alive && seq === sequence) setCards(fresh);
      }).catch(() => {
        // Keep the last known state if refreshing temporarily fails.
      });
    };
    refresh();
    const visible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", visible);
    window.addEventListener("pageshow", visible);
    window.addEventListener("study:changed", visible);
    window.addEventListener(CARDS_CHANGED, visible);
    document.addEventListener("visibilitychange", visible);
    const interval = setInterval(visible, 30000);
    return () => {
      alive = false;
      window.removeEventListener("focus", visible);
      window.removeEventListener("pageshow", visible);
      window.removeEventListener("study:changed", visible);
      window.removeEventListener(CARDS_CHANGED, visible);
      document.removeEventListener("visibilitychange", visible);
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  if (!cards.length) return null;
  const lists = Array.isArray(data.lists) ? data.lists : [];
  return (
    <section className="ag-task-section" aria-label={title}>
      <div className="ag-task-section-head">
        <strong>{title}</strong>
        <span>{data.total > cards.length ? `显示 ${cards.length} 项，共 ${data.total} 项` : `${cards.length} 项`}</span>
      </div>
      <div className="ag-task-list">
        {cards.map((c) => <ActionCardItem key={c.key} card={c} navigate={navigate} onCardPanel={onCardPanel} />)}
      </div>
      {lists.length > 0 && (
        <div className="ag-task-more">
          {lists.map((l) => (
            <a key={l.link} href={l.link} onClick={(e) => {
              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              navigateFromLink(l.link, navigate);
            }}>{l.label}<ExternalLink size={12} /></a>
          ))}
        </div>
      )}
    </section>
  );
}

type WelcomeData = {
  cards: ActionCard[];
  total: number;
  homework_total: number;
  assessment_total: number;
  unread: number;
  news: ActionCard[];
};

export function WelcomeTasks({ staff, navigate, onCardPanel }: { staff: boolean } & CardActions) {
  const [data, setData] = useState<WelcomeData | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);



  useEffect(() => {
    let alive = true;
    let sequence = 0;
    const load = async () => {
      const seq = ++sequence;
      try {
        const res = await fetch("/api/agent/cards", { cache: "no-store" });
        if (!res.ok) throw new Error("加载失败");
        const next = await res.json();
        if (alive && seq === sequence) {
          setData(next);
          setError(false);
        }
      } catch {
        if (alive && seq === sequence) setError(true);
      }
    };
    void load();
    const visible = () => { if (document.visibilityState === "visible") void load(); };
    window.addEventListener("focus", visible);
    window.addEventListener("pageshow", visible);
    window.addEventListener("study:changed", visible);
    window.addEventListener(CARDS_CHANGED, visible);
    document.addEventListener("visibilitychange", visible);
    const interval = setInterval(visible, 30000);
    return () => {
      alive = false;
      window.removeEventListener("focus", visible);
      window.removeEventListener("pageshow", visible);
      window.removeEventListener("study:changed", visible);
      window.removeEventListener(CARDS_CHANGED, visible);
      document.removeEventListener("visibilitychange", visible);
      clearInterval(interval);
    };
  }, [retry]);

  return (
    <section className="ag-welcome-tasks" aria-label={staff ? "待处理教学任务" : "待完成任务"}>
      <div className="ag-welcome-section-head">
        <h3>{staff ? "待处理的教学任务" : "待完成的学习任务"}</h3>
        {data && data.total > 0 && <span className="ag-count">{data.total}</span>}
        <span className="ag-grow" />
        <button type="button" className="ag-action" onClick={() => navigate("homework", staff ? {} : { status: "todo" })}>
          {staff ? "作业管理" : "全部作业"}<ArrowRight size={13} />
        </button>
        <button type="button" className="ag-action" onClick={() => {
          const assessment = data?.cards.find((c) => c.kind === "assessment");
          const kind = assessment ? new URL(assessment.link, window.location.origin).searchParams.get("kind") : null;
          navigate("assessment", kind ? { kind } : {});
        }}>
          测评中心<ArrowRight size={13} />
        </button>
      </div>
      {!data && !error && (
        <div className="ag-task-loading" role="status"><span className="ag-spinner" />正在获取各课程的最新任务…</div>
      )}
      {error && (
        <div className="ag-task-loading">
          暂时无法获取最新任务
          <button type="button" className="ag-action" onClick={() => setRetry((n) => n + 1)}><RotateCcw size={13} />重试</button>
        </div>
      )}
      {data && data.cards.length > 0 && (
        <div className="ag-task-list">
          {data.cards.map((c) => <ActionCardItem key={c.key} card={c} navigate={navigate} onCardPanel={onCardPanel} />)}
        </div>
      )}
      {data && !data.cards.length && !error && (
        <div className="ag-task-empty">
          <ClipboardCheck size={18} />
          <span>{staff ? "目前没有待批改或待发布的教学任务。" : "目前没有待完成的作业或测评。"}</span>
        </div>
      )}
      {data && data.total > data.cards.length && (
        <div className="ag-welcome-task-summary">
          共 {data.homework_total} 项作业、{data.assessment_total} 项测评待处理
        </div>
      )}
      {data && data.news.length > 0 && (
        <div className="ag-welcome-news">
          <Megaphone size={14} />
          <a href={data.news[0].link} onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            navigateFromLink(data.news[0].link, navigate);
          }} title={data.news[0].description}>
            {data.news[0].title}
          </a>
          <button type="button" className="ag-action" onClick={() => navigate("announcements")}>
            {data.unread > 0 ? `${data.unread} 条未读通知` : "全部公告"}<ArrowRight size={13} />
          </button>
        </div>
      )}
    </section>
  );
}
