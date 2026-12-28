"use client";

import React, { memo, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight, Ban, BookOpen, Bot, Brain, Check, ChevronDown, ChevronRight, Circle,
  CircleCheck, CircleX, Clock, FileText, Globe, Info, ListChecks, LoaderCircle, RotateCcw,
  Search, ShieldCheck, Sparkles, Wrench, ClipboardList, Network, ChartColumn, Layers, NotebookPen,
  GraduationCap,
} from "lucide-react";
import type { Navigate } from "../shared/api";
import {
  AgentEvent, Artifact, asText, Citation, CopyButton, domainOf, duration,
  getCitations, parseMaybe,
} from "./common";
import Markdown from "./Markdown";
import { ArtifactCard } from "./Artifacts";
import { ActionCards } from "./ActionCards";
import type { ActionCard, CardKind, CardsData } from "@/lib/agent/card-types";
import { interactionId, type Message, type Session } from "./store";

export type TimelineActions = {
  onCitation: (c: Citation) => void;
  onArtifact: (a: Artifact) => void;
  onBrowser: (e: AgentEvent) => void;
  onLink: (url: string) => void;
  onInteraction: (e: AgentEvent) => void;
  navigate: Navigate;
  onCardPanel?: (card: ActionCard) => void;
  onFollowUp?: (text: string) => void;
};

const toolNames: Record<string, string> = {
  search_knowledge: "检索课程资料",
  search_files: "搜索文件",
  read_file: "阅读文件",
  web_search: "搜索网络",
  web_open: "打开网页",
  open_url: "打开网页",
  browse: "浏览网页",
  list_courses: "查看课程",
  list_homework: "查看作业",
  save_note: "保存笔记",
  generate_questions: "生成题目",
  create_homework: "创建作业",
  create_assessment: "创建测评",
  get_analytics: "分析学习情况",
  knowledge_map: "生成知识图谱",
  remember: "保存记忆",
};

export function toolTitle(e: AgentEvent): string {
  if (e.title && /[\u4e00-\u9fff]/.test(e.title)) return e.title;
  const name = String(e.data?.name || e.title || "");
  if (toolNames[name]) return toolNames[name];
  const n = name.toLowerCase();
  if (/web.*search|search.*web/.test(n)) return "搜索网络";
  if (/browser|web|url/.test(n)) return "浏览网页";
  if (/search|retriev|rag/.test(n)) return "检索资料";
  if (/homework/.test(n)) return "处理作业";
  if (/assess|quiz|question/.test(n)) return "处理测评与题目";
  if (/note/.test(n)) return "处理学习笔记";
  if (/mind|graph|knowledge_map/.test(n)) return "整理知识结构";
  if (/card/.test(n)) return "处理记忆卡片";
  if (/analytic|progress|grade/.test(n)) return "分析学习数据";
  if (/file|document|read/.test(n)) return "读取学习资料";
  if (/course/.test(n)) return "查看课程信息";
  if (/class|student/.test(n)) return "查看班级信息";
  if (/memory|remember/.test(n)) return "管理学习记忆";
  if (/plan|calendar|event/.test(n)) return "安排学习计划";
  if (/chart/.test(n)) return "生成数据图表";
  return e.title && /[\u4e00-\u9fff]/.test(e.title) ? e.title : "调用学习工具";
}

function toolIcon(e: AgentEvent) {
  const n = `${e.data?.name || ""} ${e.title || ""}`.toLowerCase();
  if (/web|browser|url|网页|网络/.test(n)) return Globe;
  if (/search|检索|搜索/.test(n)) return Search;
  if (/note|笔记/.test(n)) return NotebookPen;
  if (/homework|作业|assess|测评|题/.test(n)) return ClipboardList;
  if (/mind|graph|导图|图谱/.test(n)) return Network;
  if (/chart|analytic|图表|分析/.test(n)) return ChartColumn;
  if (/card|卡片/.test(n)) return Layers;
  if (/file|read|文件|资料/.test(n)) return FileText;
  if (/course|课程/.test(n)) return GraduationCap;
  return Wrench;
}

export function StatusIcon({ status, size = 15 }: { status?: string; size?: number }) {
  switch (status) {
    case "running": return <LoaderCircle size={size} className="ag-spin ag-status-running" />;
    case "error": return <CircleX size={size} className="ag-status-error" />;
    case "waiting": return <Clock size={size} className="ag-status-waiting" />;
    case "cancelled": return <Ban size={size} className="ag-status-cancelled" />;
    case "pending": return <Circle size={size} className="ag-status-pending" />;
    default: return <CircleCheck size={size} className="ag-status-done" />;
  }
}

export const statusLabels: Record<string, string> = {
  running: "进行中",
  done: "已完成",
  error: "失败",
  waiting: "等待确认",
  cancelled: "已停止",
  pending: "待开始",
};

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

const fieldLabels: Record<string, string> = {
  query: "检索内容", course_id: "课程", course_name: "课程", title: "标题", name: "名称",
  homework_id: "作业编号", assessment_id: "测评编号", file_id: "文件编号", class_id: "班级编号",
  id: "编号", status: "状态", due_at: "截止时间", description: "说明", content: "内容",
  items: "结果", total: "总数", page: "页码", has_more: "还有更多", hits: "检索结果",
  homework: "作业", assessment: "测评", assessments: "测评", course: "课程", courses: "课程",
  file: "文件", files: "文件", submission: "提交记录", submissions: "提交记录",
  score: "得分", max_score: "满分", feedback: "反馈", stats: "统计", submitted: "已提交",
  graded: "已批改", missing: "未提交", pending: "待处理", question_count: "题目数量",
  questions: "题目", stem: "题目", text: "内容", loc: "位置", kind: "类型",
  classes: "班级", class: "班级", announcements: "公告", link: "链接", error: "错误",
  message: "说明", url: "网址", topic: "主题", chapter: "章节", count: "数量",
  difficulty: "难度", start: "起始位置", limit: "数量上限", teacher_name: "教师",
  progress: "进度", created_at: "创建时间", is_read: "已读", wrong_count: "错误次数",
  attempt: "作答记录", units: "内容", summary: "摘要", result: "结果",
};
const hiddenDetailFields = new Set([
  "citation", "chunk_id", "mode", "warnings", "user_id", "teacher_id", "created_by",
  "owner_id", "path", "answer", "answers",
]);
const valueLabels: Record<string, string> = {
  published: "已发布", draft: "草稿", closed: "已关闭", submitted: "已提交",
  graded: "已批改", returned: "已退回", in_progress: "作答中",
  pre: "学前测评", post: "学后测评", ability: "能力测评", practice: "自主练习",
  pending: "待完成", todo: "待完成", missing: "未提交", all: "全部",
  completed: "已完成", personal: "个人资料", course: "课程资料",
};

function ReadableValue({ value, depth = 0, field = "" }: { value: any; depth?: number; field?: string }) {
  if (value == null || value === "") return <span className="ag-muted">无</span>;
  if (typeof value === "boolean") return <span>{value ? "是" : "否"}</span>;
  if (typeof value !== "object") {
    let text = String(value);
    if ((field === "status" || field === "kind") && valueLabels[text]) text = valueLabels[text];
    if ((field.endsWith("_at")) && !Number.isNaN(Date.parse(text))) {
      text = new Date(text).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
    }
    if (text.length > 500) text = text.slice(0, 500) + "…";
    return <span className="ag-readable-text">{text}</span>;
  }
  if (depth >= 3) {
    if (Array.isArray(value)) return <span>{value.length} 项</span>;
    return <span>{String(value.title || value.name || value.stem || `${Object.keys(value).length} 项信息`)}</span>;
  }
  if (Array.isArray(value)) {
    if (!value.length) return <span className="ag-muted">暂无内容</span>;
    return (
      <div className="ag-readable-list">
        {value.slice(0, 8).map((v, i) => (
          <div className="ag-readable-item" key={i}><ReadableValue value={v} depth={depth + 1} /></div>
        ))}
        {value.length > 8 && <div className="ag-muted">另有 {value.length - 8} 项</div>}
      </div>
    );
  }
  const entries = Object.entries(value).filter(([k, v]) =>
    !hiddenDetailFields.has(k) && k !== "id" && !k.endsWith("_id") && k !== "link" &&
    v !== undefined && v !== null &&
    (fieldLabels[k] || /[\u4e00-\u9fff]/.test(k)) &&
    !(typeof v === "string" && !v));
  if (!entries.length) return <span className="ag-muted">{Object.keys(value).length ? "已完成" : "无"}</span>;
  return (
    <dl className="ag-readable">
      {entries.slice(0, 12).map(([k, v]) => (
        <div className="ag-readable-row" key={k}>
          <dt>{fieldLabels[k] || k}</dt>
          <dd><ReadableValue value={v} depth={depth + 1} field={k} /></dd>
        </div>
      ))}
    </dl>
  );
}

function effectiveStatus(e: AgentEvent, running: boolean): string {
  if (e.status) {
    if (!running && (e.status === "running" || e.status === "waiting")) return "cancelled";
    return e.status;
  }
  return "done";
}

function ToolCall({ e, running, now }: { e: AgentEvent; running: boolean; now: number }) {
  const [open, setOpen] = useState(false);
  const d = e.data || {};
  const status = effectiveStatus(e, running);
  const Icon = toolIcon(e);
  let elapsed: number | undefined = typeof d.duration_ms === "number" ? d.duration_ms : undefined;
  if (elapsed === undefined && status === "running" && e.time) {
    const start = e.time < 1e12 ? e.time * 1000 : e.time;
    if (now >= start && now - start < 3_600_000) elapsed = now - start;
  }
  const args = parseMaybe(d.args);
  let argSummary = "";
  if (args && typeof args === "object") {
    const preferred = args.query ?? args.url ?? args.title ?? args.topic ?? args.chapter ?? args.keyword;
    if (typeof preferred === "string" || typeof preferred === "number") argSummary = String(preferred);
    else {
      const result = parseMaybe(d.result);
      const title = result && typeof result === "object"
        ? result.homework?.title || result.assessment?.title || result.course?.title || result.course?.name || result.file?.title || result.class?.name
        : "";
      if (typeof title === "string" && title) argSummary = title;
      else {
        const entry = Object.entries(args).find(([k, v]) =>
          !k.endsWith("_id") && typeof v === "string" && v.length < 120 && /[\u4e00-\u9fff]/.test(v));
        if (entry) argSummary = String(entry[1]);
      }
    }
  } else if (typeof args === "string") argSummary = args;

  return (
    <div className={`ag-tool ag-tool-${status} ${open ? "open" : ""}`}>
      <button type="button" className="ag-tool-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="ag-tool-icon"><Icon size={15} /></span>
        <span className="ag-tool-title">{toolTitle(e)}</span>
        <span className="ag-tool-summary" title={[argSummary, d.summary ? asText(d.summary) : ""].filter(Boolean).join(" · ")}>
          {[argSummary, d.summary ? asText(d.summary) : ""].filter(Boolean).join(" · ")}
        </span>
        <span className="ag-tool-meta">
          {elapsed !== undefined && <span className="ag-duration">{duration(elapsed)}</span>}
          <span className="ag-tool-status" title={statusLabels[status]}>
            <StatusIcon status={status} size={14} />
            {status !== "done" && <span>{statusLabels[status] || ""}</span>}
          </span>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </span>
      </button>
      {open && (
        <div className="ag-tool-body">
          <div className="ag-tool-details">
            <span>状态：{statusLabels[status] || status}</span>
            {d.fallback && <span className="ag-fallback">已使用备用执行方式</span>}
          </div>
          {d.args && typeof d.args === "object" && Object.keys(d.args).some((k) =>
            k !== "id" && !k.endsWith("_id") && !hiddenDetailFields.has(k) &&
            (fieldLabels[k] || /[\u4e00-\u9fff]/.test(k)) && d.args[k] != null && d.args[k] !== "") && (
            <div className="ag-readable-block">
              <div className="ag-readable-title">查询与操作内容</div>
              <ReadableValue value={d.args} />
            </div>
          )}
          {d.result !== undefined ? (
            <div className="ag-readable-block">
              <div className="ag-readable-title">{status === "error" ? "错误信息" : "执行结果"}</div>
              <ReadableValue value={parseMaybe(d.result)} />
            </div>
          ) : (
            <div className="ag-tool-pending">
              {status === "running" ? "正在等待工具返回结果…" :
                status === "waiting" ? "等待你的确认…" :
                status === "cancelled" ? "此次调用已停止。" : e.content || "此工具未返回额外内容。"}
            </div>
          )}
          {e.content && d.result !== undefined && <div className="ag-tool-note">{e.content}</div>}
        </div>
      )}
    </div>
  );
}

function Reasoning({ e, active }: { e: AgentEvent; active: boolean }) {
  const [manual, setManual] = useState<boolean | null>(null);
  const open = manual ?? active;
  const text = e.content || "";
  const ms = e.data?.duration_ms;
  return (
    <div className={`ag-reasoning ${active ? "active" : ""}`}>
      <button type="button" className="ag-reasoning-head" onClick={() => setManual(!open)} aria-expanded={open}>
        <Brain size={15} />
        <span className={active ? "ag-shimmer" : ""}>{active ? "正在思考…" : e.title || "思考过程"}</span>
        {typeof ms === "number" && <small>{duration(ms)}</small>}
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {open && (
        <div className="ag-reasoning-body">
          {text ? <div className="ag-preserve">{text}</div> : <span className="ag-muted">正在分析问题…</span>}
        </div>
      )}
    </div>
  );
}

function Plan({ e, running }: { e: AgentEvent; running: boolean }) {
  const [open, setOpen] = useState(true);
  const steps: any[] = Array.isArray(e.data?.steps) ? e.data.steps : [];
  const done = steps.filter((s) => s.status === "done").length;
  return (
    <div className="ag-plan">
      <button type="button" className="ag-plan-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ListChecks size={16} />
        <strong>{e.title || "执行计划"}</strong>
        <span className="ag-plan-count">{done}/{steps.length}</span>
        <span className="ag-plan-progress"><i style={{ width: `${steps.length ? (done / steps.length) * 100 : 0}%` }} /></span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {open && (
        <ol className="ag-plan-list">
          {steps.map((s, i) => (
            <li key={i} className={`ag-plan-${s.status || "pending"}`}>
              <span className="ag-plan-check">
                {s.status === "done" ? <Check size={12} /> :
                  s.status === "running" && running ? <LoaderCircle size={13} className="ag-spin" /> :
                  s.status === "error" ? <CircleX size={13} /> : <i />}
              </span>
              <span>{typeof s === "string" ? s : asText(s.title)}</span>
              {s.status === "running" && <small>{running ? "进行中" : "未完成"}</small>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Subagent({
  e, children, running, now, actions, session,
}: {
  e: AgentEvent;
  children: AgentEvent[];
  running: boolean;
  now: number;
  actions: TimelineActions;
  session: Session;
}) {
  const [open, setOpen] = useState(true);
  const status = effectiveStatus(e, running);
  const all = session.messages.find((m) => m.events.some((x) => x === e))?.events || [];
  const childEvents = all.filter((x) => x.parent_id === e.id);
  const toolCount = childEvents.filter((x) => x.type === "tool").length;
  return (
    <div className={`ag-subagent ag-subagent-${status}`}>
      <button type="button" className="ag-subagent-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="ag-subagent-icon"><Bot size={16} /></span>
        <strong>{e.title || "协作智能体"}</strong>
        <span className="ag-subagent-badge">子智能体</span>
        <span className="ag-grow" />
        {toolCount > 0 && <small>{toolCount} 次工具调用</small>}
        {typeof e.data?.duration_ms === "number" && <small>{duration(e.data.duration_ms)}</small>}
        <span className="ag-tool-status"><StatusIcon status={status} size={14} /><span>{statusLabels[status]}</span></span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {open && (
        <div className="ag-subagent-body">
          {e.data?.task && <div className="ag-subagent-task">{asText(e.data.task)}</div>}
          {children.length > 0 && <EventList events={children} all={all} running={running} now={now} actions={actions} session={session} />}
          {e.content && e.content !== e.data?.task && !children.some((x) => x.type === "text" && x.content === e.content) && (
            <div className="ag-subagent-content">
              <Markdown citations={getCitations(all)} onCitation={actions.onCitation} onLink={actions.onLink}>
                {e.content}
              </Markdown>
            </div>
          )}
          {!e.content && !children.length && (
            <div className="ag-muted">{status === "running" ? "子智能体正在处理任务…" : "子智能体已结束任务。"}</div>
          )}
        </div>
      )}
    </div>
  );
}

function EventList({
  events, all, running, now, actions, session, depth = 0,
}: {
  events: AgentEvent[];
  all: AgentEvent[];
  running: boolean;
  now: number;
  actions: TimelineActions;
  session: Session;
  depth?: number;
}) {
  const citations = useMemo(() => getCitations(all), [all]);
  return (
    <>
      {events.map((e) => {
        switch (e.type) {
          case "reasoning": {
            const index = all.indexOf(e);
            const later = all.slice(index + 1).some((x) =>
              (x.parent_id || "") === (e.parent_id || "") &&
              !["citation", "status"].includes(x.type));
            const active = running && (e.status ? e.status === "running" : !later);
            return <Reasoning key={e.id} e={e} active={active} />;
          }
          case "tool":
            return <ToolCall key={e.id} e={e} running={running} now={now} />;
          case "plan":
            return <Plan key={e.id} e={e} running={running} />;
          case "agent":
            return (
              <Subagent key={e.id} e={e} running={running} now={now} actions={actions} session={session}
                children={depth < 8 ? all.filter((x) => x.parent_id === e.id && x.id !== e.id) : []} />
            );
          case "text":
            return e.content ? (
              <div key={e.id} className="ag-intermediate">
                <Markdown citations={citations} onCitation={actions.onCitation} onLink={actions.onLink}>{e.content}</Markdown>
              </div>
            ) : null;
          case "browser":
            return (
              <button type="button" key={e.id} className="ag-browser-event" onClick={() => actions.onBrowser(e)}>
                <Globe size={15} />
                <span><b>{e.data?.title || e.title || "打开网页"}</b><small>{domainOf(e.data?.url)}</small></span>
                <span className="ag-browser-event-action">查看网页<ArrowUpRight size={13} /></span>
              </button>
            );
          case "form":
          case "approval": {
            const resolved = session.resolved[interactionId(e)];
            const waiting = running && !resolved && (!e.status || e.status === "waiting" || e.status === "running");
            return (
              <div key={e.id} className={`ag-interaction ${waiting ? "waiting" : ""}`}>
                {e.type === "approval" ? <ShieldCheck size={16} /> : <ClipboardList size={16} />}
                <span>{e.data?.title || e.title || (e.type === "approval" ? "操作确认" : "补充信息")}</span>
                {waiting ? (
                  <button type="button" className="ag-btn ag-btn-sm" onClick={() => actions.onInteraction(e)}>
                    {e.type === "approval" ? "查看并确认" : "填写信息"}
                  </button>
                ) : (
                  <small>{resolved || (e.status === "cancelled" ? "已取消" : e.status === "error" ? "未完成" : e.content || "已处理")}</small>
                )}
              </div>
            );
          }
          case "status":
            return (
              <div key={e.id} className={`ag-status-line ${e.data?.fallback ? "fallback" : ""} ${e.status === "error" ? "error" : ""}`}>
                {e.status === "running" && running ? <LoaderCircle size={14} className="ag-spin" /> : <Info size={14} />}
                <span>{e.content || e.title || asText(e.data?.message)}</span>
                {e.data?.fallback && <span className="ag-fallback">备用方式</span>}
              </div>
            );
          case "error":
            return (
              <div key={e.id} className="ag-error-box" role="alert">
                <CircleX size={16} /><span>{e.content || e.title || "执行过程中出现错误"}</span>
              </div>
            );
          default:
            return null;
        }
      })}
    </>
  );
}

export function finalAnswer(m: Message): string {
  const texts = m.events.filter((e) => e.type === "text" && !e.parent_id);
  if (!texts.length) return m.content || "";
  const final = selectFinalTexts(m.events);
  if (final.size) {
    return texts.filter((e) => final.has(e.id)).map((e) => e.content || "").join("\n\n").trim();
  }
  return m.content || "";
}

function selectFinalTexts(events: AgentEvent[]): Set<string> {
  const result = new Set<string>();
  let lastAction = -1;
  events.forEach((e, i) => {
    if (!e.parent_id && ["tool", "agent", "plan", "browser", "form", "approval"].includes(e.type)) {
      lastAction = i;
    }
  });
  events.forEach((e, i) => {
    if (e.type === "text" && !e.parent_id && !e.data?.intermediate && i > lastAction) result.add(e.id);
  });
  return result;
}

// Older conversations stored tool results before action cards were introduced.
function legacyCards(events: AgentEvent[]): CardsData | null {
  const cards: ActionCard[] = [];
  const seen = new Set<string>();
  const add = (kind: CardKind, id: any, title: any, courseName?: any, page?: number) => {
    if (!id || typeof id !== "string") return;
    const key = `${kind}:${id}`;
    if (seen.has(key)) return;
    seen.add(key);
    const enc = encodeURIComponent(id);
    const links: Partial<Record<CardKind, string>> = {
      homework: `/?view=homework&id=${enc}`,
      assessment: `/?view=assessment&id=${enc}`,
      course: `/?view=course&id=${enc}`,
      file: `/?view=library&file=${enc}${page ? `&page=${page}` : ""}`,
      wrong: `/?view=wrong&course=${enc}`,
      announcement: `/?view=announcements&id=${enc}`,
      notification: "/?view=announcements",
    };
    cards.push({
      key, kind, id, title: String(title || "相关内容"), course_name: courseName || "",
      status: "正在更新", tone: "neutral", action: "打开", link: links[kind] || "/?view=dashboard", page,
    });
  };
  for (const e of events) {
    if (e.type !== "tool" || e.status !== "done") continue;
    const r = parseMaybe(e.data?.result);
    if (!r || r.error || r.cancelled) continue;
    const items = Array.isArray(r) ? r : Array.isArray(r.items) ? r.items : [];
    switch (e.data?.name) {
      case "list_homework": items.forEach((x: any) => add("homework", x.id, x.title, x.course_name)); break;
      case "get_homework": if (r.homework) add("homework", r.homework.id, r.homework.title, r.homework.course_name); break;
      case "list_assessments": items.forEach((x: any) => add("assessment", x.id, x.title, x.course_name)); break;
      case "get_assessment": if (r.assessment) add("assessment", r.assessment.id, r.assessment.title, r.assessment.course_name); break;
      case "list_courses": items.forEach((x: any) => add("course", x.id, x.name, x.name)); break;
      case "get_course": if (r.course) add("course", r.course.id, r.course.name, r.course.name); break;
      case "list_files": items.slice(0, 4).forEach((x: any) => add("file", x.id, x.title, x.course_name)); break;
      case "list_wrong_questions": items.forEach((x: any) => add("wrong", x.course_id, "错题", x.course_name)); break;
      case "list_announcements": items.slice(0, 4).forEach((x: any) => add("announcement", x.id, x.title, x.course_name)); break;
      case "list_notifications": items.slice(0, 4).forEach((x: any) => add("notification", x.id, x.title)); break;
    }
  }
  if (!cards.length) return null;
  const lists = [];
  if (cards.length > 8) {
    const kinds = new Set(cards.map((c) => c.kind));
    if (kinds.has("homework")) lists.push({ label: "全部作业", link: "/?view=homework" });
    if (kinds.has("assessment")) lists.push({ label: "全部测评", link: "/?view=assessment" });
    if (kinds.has("course")) lists.push({ label: "全部课程", link: "/?view=courses" });
  }
  return { cards: cards.slice(0, 8), total: cards.length, lists };
}

function AssistantMessageImpl({
  message: m,
  session,
  actions,
  isLast,
  onRegenerate,
  onSaveNote,
}: {
  message: Message;
  session: Session;
  actions: TimelineActions;
  isLast: boolean;
  onRegenerate?: () => void;
  onSaveNote?: (text: string) => void;
}) {
  const running = m.status === "running";
  const now = useNow(running);
  const [collapsed, setCollapsed] = useState(false);
  const [showAllCitations, setShowAllCitations] = useState<boolean | null>(null);
  const citations = useMemo(() => getCitations(m.events), [m.events]);
  const finalIds = useMemo(() => selectFinalTexts(m.events), [m.events]);

  const roots = useMemo(() => {
    const ids = new Set(m.events.filter((e) => e.type === "agent").map((e) => e.id));
    return m.events.filter((e) =>
      (!e.parent_id || !ids.has(e.parent_id)) &&
      !finalIds.has(e.id) &&
      !["start", "done", "citation", "artifact", "cards", "suggestions"].includes(e.type));
  }, [m.events, finalIds]);

  const cardsData = useMemo<CardsData | null>(() => {
    const event = m.events.find((e) => e.type === "cards");
    if (event?.data) return event.data as CardsData;
    return running ? null : legacyCards(m.events);
  }, [m.events, running]);
  const artifacts = m.events.filter((e) => {
    if (e.type !== "artifact" || !e.data) return false;
    return !cardsData?.cards?.some((c) => c.kind === e.data.kind && c.id === e.data.id);
  });
  const suggestions: string[] = m.events.find((e) => e.type === "suggestions")?.data?.suggestions || [];
  const answer = finalIds.size
    ? m.events.filter((e) => finalIds.has(e.id)).map((e) => e.content || "").join("\n\n")
    : m.content && !m.events.some((e) => e.type === "text" && !e.parent_id) ? m.content : "";

  const referenced = new Set([...answer.matchAll(/\[(\d+)\]/g)].map((x) => Number(x[1])));
  const preferredCitations = referenced.size ? citations.filter((c) => referenced.has(c.index)) : citations;
  const visibleCitations = showAllCitations
    ? citations
    : running ? [] : (preferredCitations.length ? preferredCitations : citations).slice(0, 4);

  const tools = m.events.filter((e) => e.type === "tool");
  const agents = m.events.filter((e) => e.type === "agent");
  const failures = tools.filter((e) => e.status === "error").length;
  const waiting = m.events.some((e) =>
    (e.type === "form" || e.type === "approval") && running &&
    !session.resolved[interactionId(e)] && (!e.status || e.status === "waiting" || e.status === "running"));

  let elapsed: number | undefined;
  if (m.startedAt) elapsed = (m.endedAt || now) - m.startedAt;
  else {
    const times = m.events.map((e) => e.time).filter((t): t is number => typeof t === "number");
    if (times.length > 1) elapsed = Math.max(...times) - Math.min(...times);
  }

  const last = [...m.events].reverse().find((e) => !["citation", "artifact", "cards", "suggestions", "start"].includes(e.type));
  const showActivity = running && (!last || (
    last.type !== "reasoning" && last.type !== "text" &&
    !(last.type === "tool" && last.status === "running")
  ));

  return (
    <div className="ag-message ag-assistant">
      <div className="ag-assistant-main">

        {(roots.length > 0 || running) && (
          <div className={`ag-execution ${running ? "running" : ""}`}>
            <button type="button" className="ag-execution-head" onClick={() => setCollapsed(!collapsed)} aria-expanded={!collapsed}>
              {running ? (
                waiting ? <Clock size={15} className="ag-status-waiting" /> : <LoaderCircle size={15} className="ag-spin ag-status-running" />
              ) : m.status === "error" ? <CircleX size={15} className="ag-status-error" /> :
                m.status === "cancelled" ? <Ban size={15} className="ag-status-cancelled" /> :
                <Sparkles size={15} className="ag-status-running" />}
              <strong className={running && !waiting ? "ag-shimmer" : ""}>
                {running ? (waiting ? "等待你的回复" : "正在执行任务") :
                  m.status === "cancelled" ? "任务已停止" :
                  m.status === "error" ? "执行过程" : "已完成执行"}
              </strong>
              <span className="ag-execution-meta">
                {[
                  tools.length ? `${tools.length} 次工具调用` : "",
                  agents.length ? `${agents.length} 个子智能体` : "",
                  failures ? `${failures} 次失败` : "",
                  elapsed !== undefined && elapsed >= 1000 ? duration(elapsed) : "",
                ].filter(Boolean).join(" · ")}
              </span>
              <span className="ag-grow" />
              {collapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
            </button>
            {!collapsed && (
              <div className="ag-execution-body">
                <EventList events={roots} all={m.events} running={running} now={now} actions={actions} session={session} />
                {showActivity && !waiting && (
                  <div className="ag-working" role="status">
                    <span className="ag-dots"><i /><i /><i /></span>
                    {m.events.length ? "正在继续处理…" : "正在理解你的问题…"}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {answer && (
          <div className={`ag-answer ${running ? "streaming" : ""}`}>
            <Markdown citations={citations} onCitation={actions.onCitation} onLink={actions.onLink}>{answer}</Markdown>
            {running && <span className="ag-cursor" aria-hidden="true" />}
          </div>
        )}

        {!running && m.status === "cancelled" && (
          <div className="ag-cancelled-note"><Ban size={14} />你已停止本次生成</div>
        )}
        {!running && !answer && !roots.length && !artifacts.length && m.status !== "cancelled" && (
          <div className="ag-muted">本次任务没有返回文本内容。</div>
        )}

        {cardsData && cardsData.cards?.length > 0 && (
          <ActionCards data={cardsData} navigate={actions.navigate} onCardPanel={actions.onCardPanel} />
        )}

        {artifacts.length > 0 && (
          <div className="ag-artifacts">
            {artifacts.map((e) => (
              <ArtifactCard key={e.id} artifact={e.data} onPreview={actions.onArtifact} navigate={actions.navigate} />
            ))}
          </div>
        )}

        {citations.length > 0 && (
          <div className="ag-citations">
            <button type="button" className="ag-citations-head" style={{ border: 0, background: "none", padding: 0, cursor: "pointer", color: "inherit" }}
              onClick={() => setShowAllCitations(!showAllCitations)} aria-expanded={!!showAllCitations}>
              <BookOpen size={14} />参考来源<span>{citations.length}</span>
              {showAllCitations ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <span style={{ marginLeft: 4 }}>{showAllCitations ? "收起" : "查看全部"}</span>
            </button>
            <div className="ag-citation-grid">
              {visibleCitations.map((c) => (
                <button type="button" key={c.index} className="ag-citation-card" onClick={() => actions.onCitation(c)}>
                  <span className="ag-citation-top">
                    <b>{c.index}</b>
                    {c.file_id ? <FileText size={14} /> : <Globe size={14} />}
                    <strong>{c.title || "参考资料"}</strong>
                  </span>
                  {c.text && <span className="ag-citation-text">{c.text}</span>}
                  <span className="ag-citation-meta">
                    {[c.course_name, c.loc || (c.page ? `第 ${c.page} 页` : ""), !c.file_id && c.url ? domainOf(c.url) : ""]
                      .filter(Boolean).join(" · ") || "查看来源"}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {!running && (
          <div className="ag-message-actions">
            {answer && <CopyButton text={answer} label="复制" />}
            {isLast && onRegenerate && (
              <button type="button" className="ag-action" onClick={onRegenerate} disabled={session.running}>
                <RotateCcw size={14} />重新生成
              </button>
            )}
            {answer && onSaveNote && (
              <button type="button" className="ag-action" onClick={() => onSaveNote(answer)}>
                <NotebookPen size={14} />保存为笔记
              </button>
            )}
          </div>
        )}

        {!running && isLast && !session.running && m.status !== "error" && m.status !== "cancelled" &&
          suggestions.length > 0 && actions.onFollowUp && (
          <div className="ag-followups" aria-label="继续提问">
            {suggestions.map((text) => (
              <button type="button" key={text} onClick={() => actions.onFollowUp?.(text)}>
                <span>{text}</span><ArrowUpRight size={13} />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export const AssistantMessage = memo(AssistantMessageImpl);
