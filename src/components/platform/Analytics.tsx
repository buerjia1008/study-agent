"use client";

import { useState } from "react";
import {
  Award, BookMarked, ChartNoAxesCombined, ClipboardList, Sparkles, Target,
} from "lucide-react";
import { formatDate, kindLabels } from "../shared/api";
import {
  arr, Avatar, clamp, courseColor, Empty, fmt, num, PageHeader, Progress,
  SearchInput, Section, State, Stat, textOf, useData,
} from "../shared/ui";
import { CourseSelect, useApp, useCourseFilter } from "./context";

function TrendChart({ data }: { data: any[] }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <Empty compact icon={<ChartNoAxesCombined size={23} />} title="暂无成绩趋势" description="完成作业或测评后，这里会展示成绩变化。" />;
  const points = data.slice(-16);
  const W = 720, H = 260, L = 42, R = 20, T = 18, B = 38;
  const x = (i: number) => points.length === 1 ? (L + W - R) / 2 : L + (i * (W - L - R)) / (points.length - 1);
  const y = (v: number) => T + (1 - clamp(v) / 100) * (H - T - B);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i)},${y(num(p.score))}`).join(" ");
  const area = `${line} L${x(points.length - 1)},${y(0)} L${x(0)},${y(0)} Z`;
  const active = hover !== null ? points[hover] : null;

  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img" aria-label="成绩趋势图" onMouseLeave={() => setHover(null)}>
        <defs>
          <linearGradient id="trend-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#2563eb" stopOpacity=".2" />
            <stop offset="100%" stopColor="#2563eb" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 25, 50, 75, 100].map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="#e8edf4" strokeDasharray={v === 0 ? undefined : "4 4"} />
            <text x={L - 10} y={y(v) + 4} textAnchor="end" className="chart-axis">{v}</text>
          </g>
        ))}
        {points.length > 1 && <path d={area} fill="url(#trend-fill)" />}
        <path d={line} fill="none" stroke="#2563eb" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        {points.map((p, i) => (
          <g key={i}>
            {(points.length <= 8 || i % Math.ceil(points.length / 8) === 0 || i === points.length - 1) && (
              <text x={x(i)} y={H - 12} textAnchor="middle" className="chart-axis">{formatDate(p.date, false)}</text>
            )}
            {hover === i && <line x1={x(i)} x2={x(i)} y1={T} y2={H - B} stroke="#93c5fd" />}
            <circle cx={x(i)} cy={y(num(p.score))} r={hover === i ? 5.5 : 3.5} fill="#fff" stroke="#2563eb" strokeWidth="2" />
            <rect x={x(i) - 18} y={T} width={36} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)} onClick={() => setHover(i)} />
          </g>
        ))}
      </svg>
      <div className="chart-tooltip">
        {active ? (
          <><strong>{active.title}</strong><span>{active.course_name}</span><span>{active.kind === "homework" ? "作业" : kindLabels[active.kind] || "测评"}</span><b>{fmt(active.score)} 分</b></>
        ) : <span className="muted">将鼠标移到数据点上查看详情</span>}
      </div>
    </div>
  );
}

function Distribution({ scores }: { scores: number[] }) {
  if (!scores.length) return <Empty compact title="暂无成绩分布" />;
  const bins = [
    { label: "90–100", min: 90, max: 101, color: "#2563eb" },
    { label: "80–89", min: 80, max: 90, color: "#3b82f6" },
    { label: "70–79", min: 70, max: 80, color: "#60a5fa" },
    { label: "60–69", min: 60, max: 70, color: "#fbbf24" },
    { label: "60 以下", min: -Infinity, max: 60, color: "#f87171" },
  ].map((b) => ({ ...b, count: scores.filter((s) => s >= b.min && s < b.max).length }));
  const max = Math.max(1, ...bins.map((b) => b.count));
  return (
    <div className="bar-chart">
      {bins.map((b) => (
        <div className="bar-row" key={b.label}>
          <span>{b.label}</span>
          <div className="bar-track"><div style={{ width: `${b.count / max * 100}%`, background: b.color }} /></div>
          <b>{b.count}</b>
        </div>
      ))}
    </div>
  );
}

export default function Analytics() {
  const { staff, classes, params, setParams, navigate, ask, courses } = useApp();
  const [course, setCourse] = useCourseFilter();
  const classId = params.class || "";
  const q = useData("analytics.get", {
    ...(course ? { course_id: course } : {}),
    ...(classId ? { class_id: classId } : {}),
  });
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("name");
  const d = q.data || {};
  const s = d.summary || {};
  const trend = arr(d.trend).filter((t) => t.score != null);
  const chapters = arr(d.chapters);
  const knowledge = arr(d.knowledge);
  const weak = arr(d.weak);
  const students = arr(d.students);
  const courseName = (id: string) => courses.find((c) => c.id === id)?.name || "";

  const filteredStudents = students.filter((st) => `${st.real_name} ${st.student_no || ""}`.toLowerCase().includes(query.toLowerCase()));
  filteredStudents.sort((a, b) => {
    if (sort === "high") return num(b.avg_score, -1) - num(a.avg_score, -1);
    if (sort === "low") return num(a.avg_score, 101) - num(b.avg_score, 101);
    return String(a.real_name || "").localeCompare(String(b.real_name || ""), "zh-CN");
  });

  const distribution = staff && students.length
    ? students.filter((st) => st.avg_score != null).map((st) => Number(st.avg_score))
    : trend.map((t) => Number(t.score));

  return (
    <div className="page">
      <PageHeader
        title={staff ? "教学分析" : "学习分析"}
        description={staff ? "了解课程与班级的整体表现，及时发现需要帮助的学生。" : "查看学习进展与知识掌握情况，合理安排复习。"}
        actions={<button className="btn" onClick={() => ask({ prompt: staff ? "请分析当前教学情况，并给出教学改进建议。" : "请分析我的学习情况，并给出针对性的复习建议。" })}><Sparkles size={16} />获取分析建议</button>}
      />
      <div className="toolbar">
        <CourseSelect value={course} onChange={setCourse} className="select-auto" />
        {staff && (
          <select className="select select-auto" value={classId} onChange={(e) => setParams({ class: e.target.value || null })} aria-label="筛选班级">
            <option value="">全部班级</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
      </div>
      <State q={q}>
        <div className="grid-4 stats-grid">
          <Stat label="平均成绩" value={fmt(s.avg_score)} unit="分" icon={<Award size={19} />} hint={`作业 ${fmt(s.homework_avg)} · 测评 ${fmt(s.assessment_avg)}`} />
          <Stat label="知识掌握度" value={fmt(s.mastery)} unit="%" icon={<Target size={19} />} tone="teal" hint={`累计分析 ${knowledge.reduce((n, k) => n + num(k.total), 0)} 次作答`} />
          <Stat label="作业提交率" value={fmt(s.submission_rate ?? 0)} unit="%" icon={<ClipboardList size={19} />} tone="purple" hint={`${num(s.homework_submitted)} / ${num(s.homework_total)} 份作业`} />
          <Stat label="待复习错题" value={num(s.wrong_count)} unit="道" icon={<BookMarked size={19} />} tone="amber" onClick={staff ? undefined : () => navigate("wrong", { course: course || undefined })} />
        </div>

        <div className="analytics-grid">
          <Section title="成绩趋势" subtitle="按百分制展示最近的作业与测评成绩">
            <TrendChart data={trend} />
          </Section>
          <Section title="成绩分布" subtitle={staff ? "按学生平均成绩统计" : "按已完成的作业与测评统计"}>
            <Distribution scores={distribution} />
          </Section>
        </div>

        <div className="analytics-grid">
          <Section title="章节掌握情况">
            {chapters.length ? (
              <div className="mastery-list">
                {chapters.slice(0, 15).map((c, i) => (
                  <div className="mastery-item" key={`${c.course_id}-${c.chapter}-${i}`}>
                    <div className="row between">
                      <span className="truncate">{c.chapter}</span>
                      <span className="muted small nowrap">{num(c.correct)}/{num(c.total)} 题正确</span>
                    </div>
                    <Progress value={c.mastery} label color={num(c.mastery) < 60 ? "#e58b38" : num(c.mastery) < 80 ? "#3b82f6" : "#0f9f8f"} />
                  </div>
                ))}
              </div>
            ) : <Empty compact title="暂无章节数据" />}
          </Section>
          <Section title="需要加强的知识点" subtitle="掌握度低于 70% 的知识点">
            {weak.length ? (
              <div className="list">
                {weak.map((w, i) => {
                  const name = textOf(w.kp || w);
                  return (
                    <div className="list-row static" key={i}>
                      <span className="weak-rank">{i + 1}</span>
                      <span className="grow"><strong>{name}</strong><small>{w.course_name || courseName(w.course_id)}</small></span>
                      <span className="warning-text small">{fmt(w.mastery)}%</span>
                      {!staff && <button className="btn btn-sm" onClick={() => navigate("assessment", { kind: "practice", course: w.course_id, create: 1, topic: name })}>练习</button>}
                    </div>
                  );
                })}
              </div>
            ) : <Empty compact icon={<Target size={23} />} title="暂无明显薄弱知识点" />}
          </Section>
        </div>

        <Section title="课程对比" className="mt-lg">
          {arr(d.courses).length ? (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>课程</th><th>学习进度</th><th>知识掌握度</th><th>平均成绩</th>{staff && <th>学生</th>}</tr></thead>
                <tbody>
                  {arr(d.courses).map((c) => (
                    <tr key={c.id || c.course_id} className="clickable" onClick={() => setCourse(c.id || c.course_id)}>
                      <td><span className="row"><span className="course-dot" style={{ background: courseColor(c) }} /><strong>{c.name || c.course_name}</strong></span></td>
                      <td style={{ minWidth: 150 }}><Progress value={c.progress} label /></td>
                      <td style={{ minWidth: 150 }}>{c.mastery == null ? <span className="muted">—</span> : <Progress value={c.mastery} label />}</td>
                      <td>{fmt(c.avg_score)}</td>
                      {staff && <td>{num(c.student_count)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <Empty compact title="暂无课程数据" />}
        </Section>

        {knowledge.length > 0 && (
          <Section title="知识点概览" className="mt-lg">
            <div className="knowledge-heat">
              {[...knowledge].sort((a, b) => num(b.mastery) - num(a.mastery)).slice(0, 30).map((k, i) => {
                const v = clamp(num(k.mastery));
                return (
                  <div key={i} className="heat-cell" style={{ background: `rgba(37,99,235,${0.06 + v / 100 * 0.22})` }} title={`${k.course_name || courseName(k.course_id)} · ${k.total} 次作答`}>
                    <span>{k.kp}</span><strong>{fmt(k.mastery)}%</strong>
                  </div>
                );
              })}
            </div>
          </Section>
        )}

        {staff && (
          <Section title="学生学习情况" className="mt-lg" action={
            <div className="row">
              <SearchInput value={query} onChange={setQuery} placeholder="搜索学生" />
              <select className="select select-auto" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="学生排序">
                <option value="name">按姓名</option><option value="high">成绩从高到低</option><option value="low">成绩从低到高</option>
              </select>
            </div>
          }>
            {filteredStudents.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>学生</th><th>学号</th><th>作业提交</th><th>作业平均分</th><th>测评平均分</th><th>知识掌握度</th></tr></thead>
                  <tbody>{filteredStudents.map((st) => (
                    <tr key={st.id}>
                      <td><span className="row"><Avatar name={st.real_name} size={28} /><strong>{st.real_name}</strong></span></td>
                      <td>{st.student_no || "—"}</td>
                      <td>{num(st.homework_submitted)} / {num(st.homework_total)}</td>
                      <td>{fmt(st.homework_avg)}</td>
                      <td>{fmt(st.assessment_avg)}</td>
                      <td style={{ minWidth: 140 }}>{st.mastery == null ? "—" : <Progress value={st.mastery} label />}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : <Empty compact title="暂无学生数据" />}
          </Section>
        )}
      </State>
    </div>
  );
}
