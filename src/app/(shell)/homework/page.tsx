"use client";

import { useEffect, useState } from "react";

export default function HomeworkPage() {
  const [data, setData] = useState<any>(null);
  useEffect(() => { fetch("/api/dashboard").then((r) => r.json()).then(setData); }, []);
  if (!data) return <p>加载中…</p>;
  if (data.user.role !== "student") return <p>请到班级学情查看学生作业和成绩。</p>;
  return (
    <div className="stack">
      <h1>作业与成绩</h1>
      <div className="card">
        <h3>作业</h3>
        <table>
          <thead><tr><th>课程</th><th>作业</th><th>截止</th><th>状态</th><th>分数</th></tr></thead>
          <tbody>
            {data.homework.map((h: any) => (
              <tr key={h.id}><td>{h.course_name}</td><td>{h.title}</td><td>{h.due_at}</td><td>{h.status === "missing" ? "未交" : "已交"}</td><td>{h.score ?? "-"}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card">
        <h3>测验</h3>
        <table>
          <thead><tr><th>课程</th><th>测验</th><th>成绩</th></tr></thead>
          <tbody>
            {data.scores.map((s: any, i: number) => (
              <tr key={i}><td>{s.course_name}</td><td>{s.title}</td><td>{s.status === "pending" ? "未出分" : `${s.score}/${s.max_score}`}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
