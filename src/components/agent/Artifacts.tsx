"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight, ChartColumn, ChevronLeft, ChevronRight, ClipboardList,
  ClipboardCheck, Download, Eye, FileText, Layers, Network, NotebookPen, Save,
} from "lucide-react";
import { fileUrl, Navigate, navigateFromLink, rpc, kindLabels, typeLabels } from "../shared/api";
import {
  Artifact, asText, CopyButton, downloadText, errMsg, parseMaybe, safeImage, safeUrl,
} from "./common";
import Markdown from "./Markdown";

export const artifactMeta: Record<string, { label: string; icon: any; color: string }> = {
  file: { label: "生成文件", icon: FileText, color: "blue" },
  homework: { label: "作业", icon: ClipboardList, color: "orange" },
  assessment: { label: "测评", icon: ClipboardCheck, color: "green" },
  note: { label: "学习笔记", icon: NotebookPen, color: "amber" },
  mindmap: { label: "思维导图", icon: Network, color: "purple" },
  cards: { label: "记忆卡片", icon: Layers, color: "teal" },
  chart: { label: "数据图表", icon: ChartColumn, color: "blue" },
};

export function artifactFileId(a: Artifact): string | undefined {
  if (a.file?.id) return String(a.file.id);
  if (a.file_id) return String(a.file_id);
  if (a.kind === "file" && a.id) return String(a.id);
  return undefined;
}

export function artifactLink(a: Artifact): string {
  if (a.link && /^\/api\/files\//.test(a.link)) {
    const fid = artifactFileId(a);
    if (fid) return `/?view=library&file=${encodeURIComponent(fid)}`;
  }
  if (a.link && safeUrl(a.link)) return a.link;
  if (!a.id) return "";
  const id = encodeURIComponent(a.id);
  switch (a.kind) {
    case "homework": return `/?view=homework&id=${id}`;
    case "assessment": return `/?view=assessment&id=${id}`;
    case "note": return `/?view=notes&id=${id}`;
    case "file": return `/?view=library&file=${encodeURIComponent(artifactFileId(a) || a.id)}`;
    default: return "";
  }
}

type TreeNode = { label: string; children: TreeNode[] };

function labelOf(v: any): string {
  if (v == null) return "";
  if (typeof v !== "object") return String(v);
  return String(v.label ?? v.name ?? v.title ?? v.text ?? v.topic ?? v.value ?? "");
}

function toTree(v: any, depth = 0): TreeNode {
  if (depth > 12) return { label: "…", children: [] };
  if (Array.isArray(v)) return { label: "", children: v.map((x) => toTree(x, depth + 1)) };
  if (v && typeof v === "object") {
    const children = v.children ?? v.branches ?? v.items ?? v.nodes;
    return {
      label: labelOf(v),
      children: Array.isArray(children) ? children.map((x) => toTree(x, depth + 1)) : [],
    };
  }
  return { label: labelOf(v), children: [] };
}

function parseMindmap(content: any, title: string): TreeNode | null {
  const c = parseMaybe(content);
  if (!c) return null;
  if (typeof c === "object") {
    if (c.root) return toTree(c.root);
    if (c.mindmap) return parseMindmap(c.mindmap, title);
    if (Array.isArray(c.nodes) && Array.isArray(c.edges)) {
      const nodes = new Map<string, any>(c.nodes.map((n: any) => [String(n.id), n]));
      const children = new Map<string, string[]>();
      const incoming = new Set<string>();
      for (const e of c.edges) {
        const from = String(e.source ?? e.from);
        const to = String(e.target ?? e.to);
        children.set(from, [...(children.get(from) || []), to]);
        incoming.add(to);
      }
      const visited = new Set<string>();
      const build = (id: string): TreeNode => {
        visited.add(id);
        const out: TreeNode = { label: labelOf(nodes.get(id)), children: [] };
        for (const child of children.get(id) || []) {
          if (!visited.has(child) && nodes.has(child)) out.children.push(build(child));
        }
        return out;
      };
      const roots: TreeNode[] = [];
      for (const id of nodes.keys()) if (!incoming.has(id) && !visited.has(id)) roots.push(build(id));
      for (const id of nodes.keys()) if (!visited.has(id)) roots.push(build(id));
      return roots.length === 1 ? roots[0] : { label: title, children: roots };
    }
    if (Array.isArray(c)) return { label: title, children: c.map((x) => toTree(x)) };
    const tree = toTree(c);
    if (tree.label || tree.children.length) return tree;
    return null;
  }
  if (typeof c !== "string") return null;

  const lines = c.replace(/```(?:mermaid|markdown|md)?/g, "").split(/\r?\n/);
  const root: TreeNode = { label: "", children: [] };
  const stack: { level: number; node: TreeNode }[] = [{ level: -1, node: root }];
  let count = 0;
  const mermaid = lines.some((l) => l.trim() === "mindmap");
  const hasHeadings = lines.some((l) => /^#{1,6}\s/.test(l.trim()));
  let headingLevel = -1;

  for (const raw of lines) {
    if (!raw.trim() || raw.trim() === "mindmap" || raw.trim().startsWith("%%")) continue;
    const indent = raw.match(/^\s*/)?.[0].replace(/\t/g, "  ").length || 0;
    const text = raw.trim();
    let level: number;
    let label: string;
    const heading = text.match(/^(#{1,6})\s+(.*)$/);
    const bullet = text.match(/^(?:[-*+]|\d+[.)、])\s+(.*)$/);
    if (heading && !mermaid) {
      level = heading[1].length * 100;
      headingLevel = level;
      label = heading[2];
    } else if (bullet) {
      level = (hasHeadings ? headingLevel + 1 : 0) + indent + 1;
      label = bullet[1];
    } else if (mermaid) {
      level = indent;
      label = text
        .replace(/^root\s*/i, "")
        .replace(/^\(\((.*)\)\)$/, "$1")
        .replace(/^\[(.*)\]$/, "$1")
        .replace(/^\((.*)\)$/, "$1");
    } else {
      continue;
    }
    label = label.replace(/\*\*/g, "").replace(/`/g, "").trim();
    if (!label) continue;
    while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
    const node = { label, children: [] };
    stack[stack.length - 1].node.children.push(node);
    stack.push({ level, node });
    count++;
  }
  if (!count) return null;
  if (root.children.length === 1) return root.children[0];
  return { label: title, children: root.children };
}

function MindBranch({ node, depth, color }: { node: TreeNode; depth: number; color: number }) {
  const [open, setOpen] = useState(true);
  return (
    <li className={`ag-mind-node ag-mind-c${color % 6}`}>
      <button
        type="button"
        className={`ag-mind-label ${node.children.length ? "has-children" : ""}`}
        onClick={() => setOpen(!open)}
        aria-expanded={node.children.length ? open : undefined}
      >
        {node.children.length ? (open ? <ChevronDownIcon /> : <ChevronRight size={13} />) : <i />}
        <span>{node.label}</span>
      </button>
      {open && node.children.length > 0 && (
        <ul>
          {node.children.map((child, i) => (
            <MindBranch key={i} node={child} depth={depth + 1} color={depth === 0 ? i : color} />
          ))}
        </ul>
      )}
    </li>
  );
}
function ChevronDownIcon() {
  return <ChevronRight size={13} style={{ transform: "rotate(90deg)" }} />;
}

function treeMarkdown(node: TreeNode, depth = 0): string {
  return `${"  ".repeat(depth)}- ${node.label}\n` +
    node.children.map((c) => treeMarkdown(c, depth + 1)).join("");
}

type Card = { front: string; back: string };
function parseCards(content: any): Card[] {
  const c = parseMaybe(content);
  if (!c) return [];
  if (typeof c === "object") {
    const list = Array.isArray(c) ? c : c.cards || c.items || c.flashcards || [];
    if (!Array.isArray(list)) return [];
    return list.map((x: any) => ({
      front: asText(x?.front ?? x?.question ?? x?.q ?? x?.term ?? ""),
      back: asText(x?.back ?? x?.answer ?? x?.a ?? x?.definition ?? ""),
    })).filter((x: Card) => x.front || x.back);
  }
  if (typeof c === "string") {
    const cards: Card[] = [];
    const re = /(?:^|\n)\s*(?:[-*]\s*)?(?:\*\*)?(?:Q|问|问题|正面)\s*\d*\s*[:：.、]\s*(?:\*\*)?\s*([\s\S]*?)\n\s*(?:[-*]\s*)?(?:\*\*)?(?:A|答|答案|背面)\s*\d*\s*[:：.、]\s*(?:\*\*)?\s*([\s\S]*?)(?=\n\s*(?:[-*]\s*)?(?:\*\*)?(?:Q|问|问题|正面)\s*\d*\s*[:：.、]|$)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(c))) cards.push({ front: m[1].trim(), back: m[2].trim() });
    return cards;
  }
  return [];
}

function Flashcards({ cards }: { cards: Card[] }) {
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const card = cards[Math.min(index, cards.length - 1)];
  if (!card) return null;
  return (
    <div className="ag-flashcards">
      <div className="ag-flash-progress">
        <span>第 {index + 1} / {cards.length} 张</span>
        <div><i style={{ width: `${((index + 1) / cards.length) * 100}%` }} /></div>
      </div>
      <button
        type="button"
        className={`ag-flashcard ${flipped ? "flipped" : ""}`}
        onClick={() => setFlipped(!flipped)}
        aria-label={flipped ? "显示卡片正面" : "显示卡片答案"}
      >
        <span className="ag-flash-side">{flipped ? "答案" : "问题"}</span>
        <span className="ag-flash-text">{flipped ? card.back : card.front}</span>
        <span className="ag-flash-hint">点击翻转卡片</span>
      </button>
      <div className="ag-flash-controls">
        <button type="button" className="ag-btn" disabled={index === 0}
          onClick={() => { setIndex(index - 1); setFlipped(false); }}>
          <ChevronLeft size={15} />上一张
        </button>
        <button type="button" className="ag-btn" disabled={index >= cards.length - 1}
          onClick={() => { setIndex(index + 1); setFlipped(false); }}>
          下一张<ChevronRight size={15} />
        </button>
      </div>
      <div className="ag-flash-list">
        {cards.map((c, i) => (
          <button type="button" key={i} className={i === index ? "active" : ""}
            onClick={() => { setIndex(i); setFlipped(false); }}>
            <b>{i + 1}</b><span>{c.front}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

type ChartData = {
  labels: string[];
  series: { name: string; values: number[] }[];
  type: string;
  unit?: string;
};

const palette = ["#2563eb", "#0d9488", "#f59e0b", "#8b5cf6", "#ec4899", "#64748b", "#06b6d4"];

function numeric(v: any): number {
  if (v && typeof v === "object") v = v.value ?? v.y ?? v.count ?? 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function parseChart(content: any): ChartData | null {
  let c = parseMaybe(content);
  if (!c) return null;
  if (typeof c === "string") {
    const lines = c.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("|"));
    if (lines.length >= 3) {
      const rows = lines
        .filter((l) => !/^\|[\s:|-]+\|?$/.test(l))
        .map((l) => l.replace(/^\||\|$/g, "").split("|").map((x) => x.trim()));
      const header = rows[0];
      const body = rows.slice(1);
      if (header.length >= 2 && body.length) {
        return {
          labels: body.map((r) => r[0]),
          series: header.slice(1).map((h, i) => ({
            name: h,
            values: body.map((r) => numeric(String(r[i + 1] || "").replace("%", ""))),
          })),
          type: "bar",
        };
      }
    }
    return null;
  }
  if (c.chart) c = parseMaybe(c.chart);
  if (c.option) c = parseMaybe(c.option);
  const type = String(c.type || c.chart_type || c.chartType || "bar").toLowerCase();
  const unit = typeof c.unit === "string" ? c.unit : undefined;

  const points = Array.isArray(c) ? c :
    Array.isArray(c.data) ? c.data :
    Array.isArray(c.items) ? c.items : null;
  if (points?.length) {
    return {
      labels: points.map((p: any, i: number) =>
        Array.isArray(p) ? String(p[0]) :
          String(p?.label ?? p?.name ?? p?.title ?? p?.chapter ?? p?.kp ?? p?.date ?? p?.x ?? i + 1)),
      series: [{
        name: c.name || c.title || "数值",
        values: points.map((p: any) =>
          Array.isArray(p) ? numeric(p[1]) :
            numeric(p?.value ?? p?.count ?? p?.score ?? p?.mastery ?? p?.y ?? 0)),
      }],
      type,
      unit,
    };
  }

  const labels = c.labels || c.data?.labels || c.categories ||
    (Array.isArray(c.xAxis) ? c.xAxis[0]?.data : c.xAxis?.data) || c.x;
  const datasets = c.datasets || c.data?.datasets || c.series;
  if (Array.isArray(datasets) && datasets.length) {
    if (!Array.isArray(labels) && Array.isArray(datasets[0]?.data) &&
      datasets[0].data[0] && typeof datasets[0].data[0] === "object") {
      const d = datasets[0].data;
      return {
        labels: d.map((p: any, i: number) => String(p.name ?? p.label ?? i + 1)),
        series: [{ name: datasets[0].name || "数值", values: d.map(numeric) }],
        type: datasets[0].type || type,
        unit,
      };
    }
    return {
      labels: Array.isArray(labels) ? labels.map(String) :
        (datasets[0].data || datasets[0].values || []).map((_: any, i: number) => String(i + 1)),
      series: datasets.map((d: any, i: number) => ({
        name: String(d.name || d.label || `系列 ${i + 1}`),
        values: (d.data || d.values || []).map(numeric),
      })),
      type: String(datasets[0].type || type),
      unit,
    };
  }
  const values = c.values || c.y;
  if (Array.isArray(labels) && Array.isArray(values)) {
    return {
      labels: labels.map(String),
      series: [{ name: c.name || "数值", values: values.map(numeric) }],
      type,
      unit,
    };
  }
  return null;
}

function ChartView({ data }: { data: ChartData }) {
  const [mode, setMode] = useState(data.type);
  const [hover, setHover] = useState<number | null>(null);
  const width = 640;
  const height = 320;
  const left = 48, right = 18, top = 22, bottom = 68;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const all = data.series.flatMap((s) => s.values);
  const min = Math.min(0, ...all);
  const maxRaw = Math.max(0, ...all);
  const max = maxRaw === min ? min + 1 : maxRaw;
  const y = (v: number) => top + ((max - v) / (max - min)) * plotH;
  const n = data.labels.length;
  const isPie = ["pie", "doughnut", "donut"].includes(mode);
  const isLine = ["line", "area", "scatter"].includes(mode);
  const total = (data.series[0]?.values || []).reduce((a, b) => a + Math.max(0, b), 0);
  let angle = -Math.PI / 2;

  return (
    <div className="ag-chart">
      <div className="ag-segmented">
        {[["bar", "柱状图"], ["line", "折线图"], ["pie", "饼图"]].map(([v, l]) => (
          <button type="button" key={v}
            className={(mode === v || (v === "line" && isLine) || (v === "pie" && isPie)) ? "active" : ""}
            onClick={() => setMode(v)}>{l}</button>
        ))}
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="数据图表">
        {isPie ? (
          <>
            {data.series[0]?.values.map((v, i) => {
              if (v <= 0 || total <= 0) return null;
              const start = angle;
              const end = angle + (v / total) * Math.PI * 2;
              angle = end;
              const cx = 220, cy = 155, r = 112;
              if (v === total) {
                return <circle key={i} cx={cx} cy={cy} r={r} fill={palette[i % palette.length]}>
                  <title>{`${data.labels[i]}：${v}${data.unit || ""}`}</title>
                </circle>;
              }
              const x1 = cx + r * Math.cos(start), y1 = cy + r * Math.sin(start);
              const x2 = cx + r * Math.cos(end), y2 = cy + r * Math.sin(end);
              return (
                <path key={i}
                  d={`M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${end - start > Math.PI ? 1 : 0} 1 ${x2} ${y2} Z`}
                  fill={palette[i % palette.length]} stroke="#fff" strokeWidth="2"
                  onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                  <title>{`${data.labels[i]}：${v}${data.unit || ""}`}</title>
                </path>
              );
            })}
            {data.labels.slice(0, 12).map((l, i) => (
              <g key={i} transform={`translate(370 ${35 + i * 23})`}>
                <rect width="10" height="10" rx="2" fill={palette[i % palette.length]} />
                <text x="17" y="10" fontSize="12" fill="#475569">
                  {l.length > 15 ? l.slice(0, 15) + "…" : l} · {data.series[0]?.values[i]}{data.unit || ""}
                </text>
              </g>
            ))}
          </>
        ) : (
          <>
            {[0, 1, 2, 3, 4].map((i) => {
              const v = min + ((max - min) * i) / 4;
              return (
                <g key={i}>
                  <line x1={left} x2={width - right} y1={y(v)} y2={y(v)} stroke="#e8edf4" />
                  <text x={left - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="#8491a5">
                    {Number.isInteger(v) ? v : v.toFixed(1)}
                  </text>
                </g>
              );
            })}
            {data.labels.map((label, i) => {
              const group = plotW / Math.max(1, n);
              const cx = left + group * (i + 0.5);
              const barW = Math.min(34, (group * 0.72) / Math.max(1, data.series.length));
              const showLabel = n <= 12 || i % Math.ceil(n / 12) === 0;
              return (
                <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                  <rect x={left + group * i} y={top} width={group} height={plotH}
                    fill={hover === i ? "#f1f5ff" : "transparent"} />
                  {!isLine && data.series.map((s, j) => {
                    const v = s.values[i] ?? 0;
                    return (
                      <rect key={j}
                        x={cx - (barW * data.series.length) / 2 + j * barW}
                        y={Math.min(y(v), y(0))}
                        width={Math.max(1, barW - 2)}
                        height={Math.max(1, Math.abs(y(v) - y(0)))}
                        rx="3" fill={palette[j % palette.length]}>
                        <title>{`${label} · ${s.name}：${v}${data.unit || ""}`}</title>
                      </rect>
                    );
                  })}
                  {showLabel && (
                    <text x={cx} y={height - bottom + 18} textAnchor={n > 6 ? "end" : "middle"}
                      fontSize="11" fill="#64748b"
                      transform={n > 6 ? `rotate(-30 ${cx} ${height - bottom + 18})` : undefined}>
                      {label.length > 10 ? label.slice(0, 10) + "…" : label}
                    </text>
                  )}
                </g>
              );
            })}
            {isLine && data.series.map((s, j) => (
              <g key={j}>
                <polyline fill="none" stroke={palette[j % palette.length]} strokeWidth="2.5"
                  strokeLinejoin="round" strokeLinecap="round"
                  points={data.labels.map((_, i) =>
                    `${left + (plotW / Math.max(1, n)) * (i + 0.5)},${y(s.values[i] ?? 0)}`).join(" ")} />
                {data.labels.map((l, i) => (
                  <circle key={i} cx={left + (plotW / Math.max(1, n)) * (i + 0.5)}
                    cy={y(s.values[i] ?? 0)} r={hover === i ? 5 : 3.5}
                    fill="#fff" stroke={palette[j % palette.length]} strokeWidth="2">
                    <title>{`${l} · ${s.name}：${s.values[i] ?? 0}${data.unit || ""}`}</title>
                  </circle>
                ))}
              </g>
            ))}
          </>
        )}
      </svg>
      {!isPie && (
        <div className="ag-chart-legend">
          {data.series.map((s, i) => (
            <span key={i}><i style={{ background: palette[i % palette.length] }} />{s.name}</span>
          ))}
        </div>
      )}
      <details className="ag-chart-data">
        <summary>查看数据表</summary>
        <div className="ag-table-wrap">
          <table>
            <thead><tr><th>项目</th>{data.series.map((s, i) => <th key={i}>{s.name}</th>)}</tr></thead>
            <tbody>
              {data.labels.map((l, i) => (
                <tr key={i}><td>{l}</td>{data.series.map((s, j) => <td key={j}>{s.values[i] ?? "—"}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

function QuestionsView({ questions }: { questions: any[] }) {
  return (
    <ol className="ag-questions">
      {questions.map((q, i) => (
        <li key={q?.id || i}>
          <div className="ag-question-type">{typeLabels[q?.type] || "题目"}</div>
          <Markdown>{asText(q?.stem ?? q?.question ?? q)}</Markdown>
          {q?.options && typeof q.options === "object" && (
            <div className="ag-question-options">
              {(Array.isArray(q.options)
                ? q.options.map((v: any, j: number) => [String.fromCharCode(65 + j), v])
                : Object.entries(q.options)
              ).map(([k, v]: any) => (
                <div key={k}><b>{k}.</b> <span>{asText(typeof v === "object" ? labelOf(v) : v)}</span></div>
              ))}
            </div>
          )}
          {q?.answer != null && q.answer !== "" && (
            <details><summary>查看参考答案</summary>
              <Markdown>{asText(q.answer)}</Markdown>
              {q.explanation && <Markdown>{asText(q.explanation)}</Markdown>}
            </details>
          )}
        </li>
      ))}
    </ol>
  );
}

function useArtifactContent(a: Artifact) {
  const [content, setContent] = useState<any>(a.content);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    setContent(a.content);
    setError("");
    if (a.content != null && a.content !== "") {
      setLoading(false);
      return;
    }
    const id = a.id;
    let task: Promise<any> | null = null;
    if (id && a.kind === "homework") {
      task = rpc("homework.get", { id }).then((d) => ({
        description: d.homework?.description,
        due_at: d.homework?.due_at,
        questions: d.questions || [],
      }));
    } else if (id && a.kind === "assessment") {
      task = rpc("assessments.get", { id }).then((d) => ({
        description: `${kindLabels[d.assessment?.kind] || "测评"} · ${(d.questions || []).length} 道题`,
        questions: d.questions || [],
      }));
    } else if (id && a.kind === "note") {
      task = rpc("notes.list").then((list) => {
        const notes = Array.isArray(list) ? list : list?.notes || [];
        return notes.find((n: any) => String(n.id) === String(id))?.content || "";
      });
    } else if (a.kind === "cards") {
      task = rpc("cards.list").then((list) => {
        const cards = Array.isArray(list) ? list : list?.cards || [];
        const matched = cards.filter((c: any) =>
          (id && String(c.id) === String(id)) || c.deck === a.title || (id && c.deck === id));
        return { cards: matched };
      });
    }
    if (task) {
      setLoading(true);
      task.then((d) => { if (alive) setContent(d); })
        .catch((e) => { if (alive) setError(errMsg(e)); })
        .finally(() => { if (alive) setLoading(false); });
    } else setLoading(false);
    return () => { alive = false; };
  }, [a]);
  return { content, loading, error };
}

export function artifactMarkdown(a: Artifact, content: any = a.content): string {
  const c = parseMaybe(content);
  if (c == null || c === "") return `# ${a.title}\n`;
  if (a.kind === "mindmap") {
    const tree = parseMindmap(c, a.title);
    if (tree) return `# ${a.title}\n\n${treeMarkdown(tree)}`;
  }
  if (a.kind === "cards") {
    const cards = parseCards(c);
    if (cards.length) return `# ${a.title}\n\n` + cards.map((x, i) =>
      `## ${i + 1}. ${x.front}\n\n${x.back}`).join("\n\n");
  }
  if (typeof c === "string") return c;
  if (typeof c === "object") {
    if (typeof c.markdown === "string") return c.markdown;
    if (typeof c.content === "string") return c.content;
    if (typeof c.text === "string") return c.text;
    if (Array.isArray(c.questions)) {
      return `# ${a.title}\n\n${c.description || ""}\n\n` + c.questions.map((q: any, i: number) => {
        const opts = q.options && typeof q.options === "object"
          ? Object.entries(q.options).map(([k, v]) => `- ${k}. ${asText(v)}`).join("\n") : "";
        return `${i + 1}. ${q.stem || ""}\n${opts}`;
      }).join("\n\n");
    }
    if (a.kind === "chart") {
      const chart = parseChart(c);
      if (chart) {
        return `# ${a.title}\n\n| 项目 | ${chart.series.map((s) => s.name).join(" | ")} |\n` +
          `| --- | ${chart.series.map(() => "---").join(" | ")} |\n` +
          chart.labels.map((l, i) => `| ${l} | ${chart.series.map((s) => s.values[i] ?? "").join(" | ")} |`).join("\n");
      }
    }
  }
  return asText(c);
}

export function downloadArtifact(a: Artifact, content: any = a.content) {
  const fid = artifactFileId(a);
  if (fid) {
    const link = document.createElement("a");
    link.href = fileUrl(fid, { download: true });
    link.download = a.file?.file_name || a.title || "文件";
    document.body.appendChild(link);
    link.click();
    link.remove();
    return;
  }
  if (a.kind === "chart") {
    const chart = parseChart(content);
    if (chart) {
      const escape = (v: any) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const csv = [
        ["项目", ...chart.series.map((s) => s.name)],
        ...chart.labels.map((l, i) => [l, ...chart.series.map((s) => s.values[i])]),
      ].map((r) => r.map(escape).join(",")).join("\r\n");
      downloadText(`${a.title || "图表"}.csv`, "\uFEFF" + csv, "text/csv;charset=utf-8");
      return;
    }
  }
  downloadText(`${a.title || "学习内容"}.md`, artifactMarkdown(a, content));
}

export function ArtifactCard({
  artifact: a,
  onPreview,
  navigate,
}: {
  artifact: Artifact;
  onPreview: (a: Artifact) => void;
  navigate: Navigate;
}) {
  const meta = artifactMeta[a.kind] || artifactMeta.file;
  const Icon = meta.icon;
  const link = artifactLink(a);
  const parsed = parseMaybe(a.content);
  let summary = meta.label;
  if (a.kind === "cards") {
    const count = parseCards(parsed).length;
    if (count) summary += ` · ${count} 张卡片`;
  } else if (parsed && typeof parsed === "object" && Array.isArray(parsed.questions)) {
    summary += ` · ${parsed.questions.length} 道题`;
  } else if (a.file?.ext) {
    summary += ` · ${String(a.file.ext).replace(/^\./, "").toUpperCase()}`;
  }
  const canDownload = Boolean(artifactFileId(a)) || (a.content != null && a.content !== "");

  return (
    <div className="ag-artifact">
      <button type="button" className="ag-artifact-main" onClick={() => onPreview(a)}>
        <span className={`ag-artifact-icon ${meta.color}`}><Icon size={21} /></span>
        <span className="ag-artifact-info">
          <strong>{a.title || meta.label}</strong>
          <small>{summary}</small>
        </span>
      </button>
      <div className="ag-artifact-actions">
        <button type="button" className="ag-action" onClick={() => onPreview(a)}><Eye size={14} />预览</button>
        {canDownload ? (
          <button type="button" className="ag-action" onClick={() => downloadArtifact(a)}><Download size={14} />下载</button>
        ) : a.kind === "note" && a.id ? (
          <NoteDownload id={a.id} />
        ) : null}
        {link && (
          <button type="button" className="ag-action ag-action-primary"
            onClick={() => navigateFromLink(link, navigate)}>
            {a.kind === "assessment" ? "进入测评" : a.kind === "homework" ? "查看作业" : "打开"}
            <ArrowUpRight size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

function NoteDownload({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <button type="button" className="ag-action" disabled={busy} title={error || "导出为 Word"}
      onClick={async () => {
        setBusy(true);
        try {
          const f = await rpc("notes.export", { id });
          const fid = f?.id || f?.file?.id;
          if (!fid) throw new Error("导出失败");
          const a = document.createElement("a");
          a.href = fileUrl(fid, { download: true });
          a.download = f.file_name || "笔记.docx";
          document.body.appendChild(a);
          a.click();
          a.remove();
          setError("");
        } catch (e) {
          setError(errMsg(e));
        } finally {
          setBusy(false);
        }
      }}>
      <Download size={14} />{busy ? "导出中" : error ? "导出失败，重试" : "下载"}
    </button>
  );
}

export function ArtifactPreview({
  artifact: a,
  navigate,
  courseId,
  onLink,
}: {
  artifact: Artifact;
  navigate: Navigate;
  courseId?: string;
  onLink?: (url: string) => void;
}) {
  const { content, loading, error } = useArtifactContent(a);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const c = useMemo(() => parseMaybe(content), [content]);
  const meta = artifactMeta[a.kind] || artifactMeta.file;
  const link = artifactLink(a);
  const tree = useMemo(() => a.kind === "mindmap" ? parseMindmap(a.root || c, a.title) : null, [a, c]);
  const cards = useMemo(() => a.kind === "cards" ? parseCards(a.cards || c) : [], [a, c]);
  const chart = useMemo(() => a.kind === "chart" ? parseChart(a.chart || c) : null, [a, c]);

  let body: React.ReactNode;
  const image = typeof c === "string" && (/^data:image\//.test(c) || /^https?:\/\/\S+\.(png|jpe?g|webp|gif)(\?\S*)?$/i.test(c))
    ? safeImage(c)
    : c && typeof c === "object" && typeof c.image === "string" ? safeImage(c.image) : "";
  const svg = typeof c === "string" && /^\s*<svg[\s>]/i.test(c) ? c :
    c && typeof c === "object" && typeof c.svg === "string" ? c.svg : "";

  if (loading) body = <div className="ag-empty"><span className="ag-spinner" />正在加载内容…</div>;
  else if (error) body = <div className="ag-error-box">{error}</div>;
  else if (tree) body = (
    <div className="ag-mindmap">
      <ul className="ag-mind-root"><MindBranch node={tree} depth={0} color={0} /></ul>
    </div>
  );
  else if (cards.length) body = <Flashcards cards={cards} />;
  else if (chart) body = <ChartView data={chart} />;
  else if (svg) body = (
    // eslint-disable-next-line @next/next/no-img-element
    <img className="ag-artifact-image" alt={a.title}
      src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} />
  );
  else if (image) body = (
    // eslint-disable-next-line @next/next/no-img-element
    <img className="ag-artifact-image" alt={a.title} src={image} />
  );
  else if (c && typeof c === "object" && Array.isArray(c.questions)) body = (
    <>
      {c.description && <Markdown onLink={onLink}>{asText(c.description)}</Markdown>}
      {c.due_at && <p className="ag-muted">截止时间：{new Date(c.due_at).toLocaleString("zh-CN")}</p>}
      <QuestionsView questions={c.questions} />
    </>
  );
  else if (c != null && c !== "") body = <Markdown onLink={onLink}>{artifactMarkdown(a, c)}</Markdown>;
  else body = <div className="ag-empty">此内容暂无内嵌预览，可通过下方入口打开。</div>;

  return (
    <div className="ag-artifact-preview">
      <div className="ag-preview-toolbar">
        <span className={`ag-tag ${meta.color}`}>{meta.label}</span>
        <div className="ag-grow" />
        {c != null && c !== "" && <CopyButton text={() => artifactMarkdown(a, c)} />}
        <button type="button" className="ag-action"
          disabled={!artifactFileId(a) && (c == null || c === "")}
          onClick={() => downloadArtifact(a, c)}>
          <Download size={14} />下载
        </button>
        {link && (
          <button type="button" className="ag-action ag-action-primary"
            onClick={() => navigateFromLink(link, navigate)}>
            打开<ArrowUpRight size={14} />
          </button>
        )}
      </div>
      <div className="ag-preview-scroll">
        <h2 className="ag-preview-title">{a.title || meta.label}</h2>
        {body}
        {a.kind !== "note" && a.kind !== "file" && c != null && c !== "" && (
          <div className="ag-preview-footer">
            <button type="button" className="ag-btn" disabled={saved || saving}
              onClick={async () => {
                setSaving(true);
                try {
                  await rpc("notes.save", {
                    course_id: courseId || undefined,
                    title: a.title || meta.label,
                    content: artifactMarkdown(a, c),
                  });
                  setSaved(true);
                  setSaveError("");
                } catch (e) {
                  setSaveError(errMsg(e));
                } finally {
                  setSaving(false);
                }
              }}>
              <Save size={14} />{saved ? "已保存到笔记" : saving ? "正在保存…" : "保存为笔记"}
            </button>
            {saveError && <span className="ag-text-error">{saveError}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
