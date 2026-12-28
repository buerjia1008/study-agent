"use client";

import { useEffect, useState } from "react";

export default function LibraryPage() {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<any[]>([]);
  async function load(query = "") {
    const res = await fetch(`/api/library${query ? `?q=${encodeURIComponent(query)}` : ""}`);
    const data = await res.json();
    setItems(data.hits || data.items || []);
  }
  useEffect(() => { load(); }, []);
  return (
    <div className="stack">
      <h1>资料库</h1>
      <div className="composer">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="检索讲义、概念或章节" />
        <button onClick={() => load(q)}>检索</button>
      </div>
      {items.map((item) => (
        <article className="card" key={item.id}>
          <div className="muted">{item.course_name} · {item.chapter}</div>
          <h3>{item.title}</h3>
          <p>{item.snippet || item.text}</p>
          <div className="muted">{item.source}</div>
        </article>
      ))}
    </div>
  );
}
