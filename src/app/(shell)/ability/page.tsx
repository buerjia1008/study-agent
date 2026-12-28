"use client";

import { useEffect, useState } from "react";

export default function AbilityPage() {
  const [me, setMe] = useState<any>(null);
  const [items, setItems] = useState<any[]>([]);
  const [current, setCurrent] = useState<any>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [result, setResult] = useState("");
  const [course, setCourse] = useState("数据分析与可视化");
  const [count, setCount] = useState("5");

  async function refresh() {
    const [meRes, listRes] = await Promise.all([fetch("/api/auth/me"), fetch("/api/assessments")]);
    setMe(await meRes.json());
    const data = await listRes.json();
    setItems((data.items || []).filter((x: any) => x.kind === "ability"));
  }
  useEffect(() => { refresh(); }, []);

  async function generate() {
    const res = await fetch("/api/agent/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question: `请为${course}出${count}道能力测评并先保存草稿`,
        slots: { course, count },
      }),
    });
    const data = await res.json();
    const answer = data.events?.find((e: any) => e.type === "answer")?.text;
    setResult(answer || "已提交生成请求");
    refresh();
  }

  async function open(id: string) {
    const res = await fetch(`/api/assessments/${id}`);
    setCurrent(await res.json());
    setAnswers({});
  }

  async function publish(id: string) {
    await fetch("/api/assessments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ publishId: id }),
    });
    refresh();
  }

  async function submit() {
    const res = await fetch("/api/assessments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assessmentId: current.id, answers }),
    });
    const data = await res.json();
    setResult(`得分 ${data.score}（${data.correct}/${data.total}）`);
  }

  const teacher = me?.user?.role && me.user.role !== "student";

  return (
    <div className="stack">
      <h1>能力测评</h1>
      {teacher ? (
        <div className="card stack">
          <h3>教师组卷</h3>
          <select value={course} onChange={(e) => setCourse(e.target.value)}>
            <option>数据分析与可视化</option>
            <option>管理学原理</option>
            <option>概率论与数理统计</option>
            <option>细胞生物学</option>
          </select>
          <select value={count} onChange={(e) => setCount(e.target.value)}>
            <option value="3">3 道</option>
            <option value="5">5 道</option>
            <option value="8">8 道</option>
          </select>
          <button onClick={generate}>生成草稿</button>
        </div>
      ) : (
        <p className="muted">学生可直接作答已发布测评。也可以在 Study Agent 里说“给我出一套模拟题”。</p>
      )}
      {items.map((item) => (
        <div className="card" key={item.id}>
          <div className="muted">{item.course_name} · {item.status === "published" ? "已发布" : "草稿"}</div>
          <h3>{item.title}</h3>
          <button onClick={() => open(item.id)}>查看 / 作答</button>
          {teacher && item.status !== "published" ? <button className="secondary" onClick={() => publish(item.id)}>下发给学生</button> : null}
        </div>
      ))}
      {current ? (
        <div className="card stack">
          <h2>{current.title}</h2>
          {current.questions.map((q: any, idx: number) => (
            <div key={q.id}>
              <p>{idx + 1}. {q.stem}</p>
              {teacher && q.answer ? <p className="muted">答案 {q.answer} · {q.explanation}</p> : null}
            </div>
          ))}
          {!teacher ? <button onClick={submit}>提交作答</button> : null}
        </div>
      ) : null}
      {result ? <p>{result}</p> : null}
    </div>
  );
}
