"use client";

import { useEffect, useState } from "react";

function optionsOf(q: any): Record<string, string> {
  if (q.options && typeof q.options === "object") return q.options;
  if (typeof q.options_json === "string") return JSON.parse(q.options_json);
  return {};
}

function answerValue(q: any, key: string, label: string) {
  if (q.type === "judge") return label;
  return key;
}

export default function AssessmentPage() {
  const [items, setItems] = useState<any[]>([]);
  const [current, setCurrent] = useState<any>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [result, setResult] = useState("");

  async function refresh() {
    const res = await fetch("/api/assessments");
    const data = await res.json();
    setItems((data.items || []).filter((x: any) => x.kind !== "ability"));
  }
  useEffect(() => { refresh(); }, []);

  async function open(id: string) {
    const res = await fetch(`/api/assessments/${id}`);
    setCurrent(await res.json());
    setAnswers({});
    setResult("");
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

  return (
    <div className="stack">
      <h1>学前学后测评</h1>
      <div className="grid">
        {items.map((item) => (
          <button key={item.id} className="card" onClick={() => open(item.id)} style={{ textAlign: "left", color: "inherit", background: "var(--card)" }}>
            <div className="muted">{item.course_name}</div>
            <h3>{item.title}</h3>
          </button>
        ))}
      </div>
      {current ? (
        <div className="card stack">
          <h2>{current.title}</h2>
          {current.questions.map((q: any, idx: number) => (
            <div key={q.id}>
              <p>{idx + 1}. {q.stem}</p>
              {Object.entries(optionsOf(q)).map(([k, v]) => (
                <label key={k} style={{ display: "block" }}>
                  <input
                    type="radio"
                    name={q.id}
                    onChange={() => setAnswers({ ...answers, [q.id]: answerValue(q, k, String(v)) })}
                  /> {k}. {String(v)}
                </label>
              ))}
            </div>
          ))}
          <button onClick={submit}>提交</button>
          {result ? <p>{result}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
