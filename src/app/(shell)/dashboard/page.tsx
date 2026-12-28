"use client";

import { useEffect, useState } from "react";

export default function DashboardPage() {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    fetch("/api/dashboard").then((r) => r.json()).then(setData);
  }, []);
  if (!data) return <p>加载中…</p>;
  if (data.user.role === "student") {
    return (
      <div className="stack">
        <h1>学习台</h1>
        <div className="grid">
          <div className="card"><div className="muted">未交作业</div><div className="kpi">{data.missing}</div></div>
          <div className="card"><div className="muted">在修课程</div><div className="kpi">{data.courses.length}</div></div>
          <div className="card"><div className="muted">已出分测验</div><div className="kpi">{data.scores.filter((s: any) => s.status === "graded").length}</div></div>
        </div>
        <div className="card">
          <h3>我的课程</h3>
          {data.courses.map((c: any) => <div key={c.id + c.class_id}>{c.name} · {c.class_name}</div>)}
        </div>
      </div>
    );
  }
  return (
    <div className="stack">
      <h1>教学台</h1>
      <div className="grid">
        {data.classes.map((cls: any) => (
          <div className="card" key={cls.id}>
            <h3>{cls.name}</h3>
            <div className="kpi">{cls.students.length}</div>
            <div className="muted">在班学生</div>
          </div>
        ))}
      </div>
    </div>
  );
}
