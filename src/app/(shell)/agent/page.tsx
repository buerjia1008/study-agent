"use client";

import { FormEvent, useState } from "react";

type EventItem = { type: string; [key: string]: any };

export default function AgentPage() {
  const [question, setQuestion] = useState("我还有多少作业没交？");
  const [messages, setMessages] = useState<{ role: "user" | "assistant"; text: string }[]>([]);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [follow, setFollow] = useState<any>(null);
  const [slots, setSlots] = useState<Record<string, string>>({});
  const [pending, setPending] = useState("");
  const [busy, setBusy] = useState(false);

  async function ask(text: string, nextSlots: Record<string, string> = {}) {
    setBusy(true);
    setMessages((m) => [...m, { role: "user", text }]);
    const res = await fetch("/api/agent/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: text, slots: nextSlots }),
    });
    const data = await res.json();
    const ev: EventItem[] = data.events || [];
    setEvents(ev);
    const followUp = ev.find((e) => e.type === "follow_up");
    const answer = ev.find((e) => e.type === "answer")?.text || data.error || "没有返回结果";
    setMessages((m) => [...m, { role: "assistant", text: answer }]);
    if (followUp) {
      setFollow(followUp);
      setPending(text);
    } else {
      setFollow(null);
    }
    setBusy(false);
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!question.trim() || busy) return;
    ask(question.trim());
  }

  return (
    <div className="agent">
      <section className="chat">
        <div className="messages">
          <div className="bubble">我是 Study Agent。可以问作业、成绩、课程资料，也可以让我按公开题库出练习。缺参数时我会弹窗确认。</div>
          {messages.map((m, i) => <div key={i} className={`bubble ${m.role}`}>{m.text}</div>)}
        </div>
        <form className="composer" onSubmit={onSubmit}>
          <input value={question} onChange={(e) => setQuestion(e.target.value)} />
          <button disabled={busy} type="submit">{busy ? "处理中" : "发送"}</button>
        </form>
      </section>
      <aside className="trace">
        <h3>执行轨迹</h3>
        {events.map((e, i) => (
          <div key={i} className="card" style={{ marginBottom: 8 }}>
            <span className="tag">{e.type}</span>
            {e.type === "plan" ? <div>{e.plan.intent} · {e.plan.specialist}</div> : null}
            {e.type === "tool" ? <div>{e.result.tool} · {e.result.ok ? "成功" : e.result.error} · {e.result.latencyMs}ms</div> : null}
            {e.type === "fallback" ? <div>{e.message}</div> : null}
            {e.type === "answer" && e.citations?.length ? <div className="muted">{e.citations.map((c: any) => c.title).join("；")}</div> : null}
          </div>
        ))}
      </aside>
      {follow ? (
        <div className="modal">
          <form
            className="card stack"
            onSubmit={(e) => {
              e.preventDefault();
              ask(pending, slots);
            }}
          >
            <h3>{follow.title}</h3>
            {follow.fields.map((field: any) => (
              <label key={field.name}>
                {field.label}
                {field.type === "select" ? (
                  <select value={slots[field.name] || ""} onChange={(e) => setSlots({ ...slots, [field.name]: e.target.value })}>
                    <option value="">请选择</option>
                    {field.options.map((opt: string) => <option key={opt}>{opt}</option>)}
                  </select>
                ) : (
                  <input value={slots[field.name] || ""} onChange={(e) => setSlots({ ...slots, [field.name]: e.target.value })} />
                )}
              </label>
            ))}
            <button type="submit">确认并继续</button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
