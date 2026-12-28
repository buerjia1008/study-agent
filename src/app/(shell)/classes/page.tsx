"use client";

import { useEffect, useState } from "react";

export default function ClassesPage() {
  const [data, setData] = useState<any>(null);
  useEffect(() => { fetch("/api/dashboard").then((r) => r.json()).then(setData); }, []);
  if (!data) return <p>加载中…</p>;
  return (
    <div className="stack">
      <h1>班级学情</h1>
      {(data.classes || []).map((cls: any) => (
        <div className="card" key={cls.id}>
          <h3>{cls.name}</h3>
          <table>
            <thead><tr><th>学号</th><th>姓名</th><th>未交作业</th><th>测验均分</th></tr></thead>
            <tbody>
              {cls.students.map((s: any) => (
                <tr key={s.id}><td>{s.student_no}</td><td>{s.real_name}</td><td>{s.missing}</td><td>{s.avg_score == null ? "-" : Number(s.avg_score).toFixed(1)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
