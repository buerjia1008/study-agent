"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight, BookOpen, ChartColumn, ChevronDown, ChevronRight, ClipboardList,
  FileText, Globe, Layers, Network, NotebookPen, RefreshCw, Search, Server,
  Sparkles, Users, Wrench, X, CalendarDays,
} from "lucide-react";
import { request, type Navigate } from "../shared/api";
import { errMsg } from "./common";
import "./agent.css";

type Tool = {
  name: string;
  title: string;
  description: string;
  write?: boolean;
};
type ToolServer = {
  name: string;
  title?: string;
  description: string;
  status: string;
  tools: Tool[];
};

const serverNames: Record<string, string> = {
  academic: "教务与课程服务",
  "smart-tools": "智能学习工具",
  management: "教学与平台管理",
};

function statusInfo(status: string): { label: string; kind: string } {
  const s = String(status || "").toLowerCase();
  if (["online", "connected", "available", "ready", "ok", "active", "running", "healthy"].includes(s))
    return { label: "可用", kind: "online" };
  if (["offline", "disconnected", "unavailable", "disabled"].includes(s))
    return { label: "不可用", kind: "offline" };
  if (["error", "failed"].includes(s)) return { label: "连接异常", kind: "offline" };
  if (["fallback", "degraded"].includes(s)) return { label: "备用模式", kind: "warning" };
  if (/[\u4e00-\u9fff]/.test(s)) return { label: status, kind: "warning" };
  return { label: "未知状态", kind: "warning" };
}

function toolIcon(t: Tool) {
  const s = `${t.name} ${t.title}`.toLowerCase();
  if (/web|browser|网页|网络/.test(s)) return Globe;
  if (/search|检索|搜索/.test(s)) return Search;
  if (/homework|assess|question|quiz|作业|测评|题/.test(s)) return ClipboardList;
  if (/note|笔记/.test(s)) return NotebookPen;
  if (/card|卡片/.test(s)) return Layers;
  if (/mind|graph|导图|图谱/.test(s)) return Network;
  if (/analytic|chart|grade|分析|图表|成绩/.test(s)) return ChartColumn;
  if (/class|student|班级|学生/.test(s)) return Users;
  if (/calendar|event|plan|计划|日程/.test(s)) return CalendarDays;
  if (/file|document|文件|文档/.test(s)) return FileText;
  if (/course|课程/.test(s)) return BookOpen;
  return Wrench;
}

export default function ToolsPanel({ user, navigate }: { user: any; navigate: Navigate }) {
  const [servers, setServers] = useState<ToolServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const d = await request<{ servers: ToolServer[] }>("/api/agent/tools", { signal });
      setServers(Array.isArray(d.servers) ? d.servers : []);
    } catch (e) {
      if (!signal?.aborted) setError(errMsg(e));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const c = new AbortController();
    void load(c.signal);
    return () => c.abort();
  }, [load]);

  const total = servers.reduce((n, s) => n + (s.tools?.length || 0), 0);
  const online = servers.filter((s) => statusInfo(s.status).kind === "online").length;

  const visible = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return servers
      .filter((s) => filter === "all" || s.name === filter)
      .map((s) => {
        const serverText = `${s.name} ${s.title || ""} ${serverNames[s.name] || ""} ${s.description || ""}`.toLowerCase();
        const tools = (s.tools || []).filter((t) => {
          const text = `${t.name} ${t.title} ${t.description || ""} ${serverText}`.toLowerCase();
          return terms.every((term) => text.includes(term));
        });
        return { ...s, tools };
      })
      .filter((s) => s.tools.length > 0 || (!terms.length && filter !== "all"));
  }, [servers, query, filter]);

  const useTool = (s: ToolServer, t: Tool) => {
    const title = t.title || t.name;
    const description = (t.description || "").trim();
    const prompt = `请使用“${title}”工具帮我完成任务。${description ? `\n工具用途：${description}` : ""}\n我的具体需求：`;
    navigate("agent", { prompt });
  };

  return (
    <div className="ag-tools-page">
      <div className="ag-tools-inner">
        <header className="ag-tools-header">
          <div>
            <div className="ag-welcome-kicker">智学 · MCP 工具</div>
            <h1>工具中心</h1>
            <p>
              {user?.role === "teacher" || user?.role === "admin"
                ? "查看智学可用于教学、课程管理和内容生成的工具。"
                : "查看智学可用于学习、资料检索和内容生成的工具。"}
              选择一个工具，即可带着建议任务开始对话。
            </p>
          </div>
          <button type="button" className="ag-btn" onClick={() => load()} disabled={loading}>
            <RefreshCw size={15} className={loading ? "ag-spin" : ""} />刷新
          </button>
        </header>

        <div className="ag-tools-stats">
          <div><span className="ag-tools-stat-icon"><Server size={19} /></span><span><strong>{servers.length}</strong><small>MCP 服务</small></span></div>
          <div><span className="ag-tools-stat-icon green"><Wrench size={19} /></span><span><strong>{total}</strong><small>可用工具</small></span></div>
          <div><span className="ag-tools-stat-icon purple"><Sparkles size={19} /></span><span><strong>{online}</strong><small>在线服务</small></span></div>
        </div>

        <div className="ag-tools-filters">
          <label className="ag-search">
            <Search size={16} />
            <input value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索工具名称、功能或服务" aria-label="搜索工具" />
            {query && <button type="button" className="ag-search-clear" onClick={() => setQuery("")} aria-label="清空搜索"><X size={14} /></button>}
          </label>
          <div className="ag-tools-filter-tabs" role="group" aria-label="按服务筛选">
            <button type="button" className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>全部</button>
            {servers.map((s) => (
              <button type="button" key={s.name} className={filter === s.name ? "active" : ""}
                onClick={() => setFilter(s.name)}>
                {s.title || serverNames[s.name] || s.name}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div className="ag-error-box" role="alert">
            <span>{error}</span>
            <button type="button" className="ag-action" onClick={() => load()}>重试</button>
          </div>
        )}

        {loading && !servers.length ? (
          <div className="ag-empty"><span className="ag-spinner" />正在加载工具…</div>
        ) : visible.length ? visible.map((s) => {
          const st = statusInfo(s.status);
          const isCollapsed = Boolean(collapsed[s.name]) && !query.trim();
          return (
            <section className="ag-tool-server" key={s.name}>
              <button type="button" className="ag-tool-server-head" aria-expanded={!isCollapsed}
                onClick={() => setCollapsed((c) => ({ ...c, [s.name]: !c[s.name] }))}>
                <span className="ag-server-icon"><Server size={20} /></span>
                <span className="ag-server-info">
                  <span className="ag-server-title">
                    <strong>{s.title || serverNames[s.name] || s.name}</strong>
                    <span className="ag-mcp">MCP · {s.name}</span>
                  </span>
                  <small>{s.description}</small>
                </span>
                <span className={`ag-server-status ${st.kind}`}><i />{st.label}</span>
                <span className="ag-server-count">{s.tools.length} 个工具</span>
                {isCollapsed ? <ChevronRight size={17} /> : <ChevronDown size={17} />}
              </button>
              {!isCollapsed && (
                <div className="ag-tool-grid">
                  {s.tools.map((t) => {
                    const Icon = toolIcon(t);
                    return (
                      <article className="ag-tool-card" key={t.name}>
                        <div className="ag-tool-card-head">
                          <span className="ag-tool-card-icon"><Icon size={18} /></span>
                          <div><h3>{t.title || t.name}</h3><code>{t.name}</code></div>
                        </div>
                        <p>{t.description || "暂无工具说明"}</p>
                        <div className="ag-tool-card-foot">
                          <span>{t.write ? "可创建或修改内容" : "智能体工具"}</span>
                          <button type="button" className="ag-btn ag-btn-sm ag-btn-soft"
                            disabled={st.kind === "offline"} onClick={() => useTool(s, t)}>
                            使用工具<ArrowRight size={14} />
                          </button>
                        </div>
                      </article>
                    );
                  })}
                  {!s.tools.length && <div className="ag-empty">此服务暂无可用工具</div>}
                </div>
              )}
            </section>
          );
        }) : !error ? (
          <div className="ag-empty">
            <Search size={30} />
            <strong>{query ? "没有找到匹配的工具" : "暂无可用工具"}</strong>
            <span>{query ? "试试其他关键词，或切换服务筛选条件。" : "请稍后刷新工具列表。"}</span>
            {query && <button type="button" className="ag-btn" onClick={() => { setQuery(""); setFilter("all"); }}>清除筛选</button>}
          </div>
        ) : null}
      </div>
    </div>
  );
}
