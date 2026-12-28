"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

export default function LoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState("student");
  const [password, setPassword] = useState("student123");
  const [error, setError] = useState("");

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) {
      setError("用户名或密码不正确");
      return;
    }
    router.push("/agent");
    router.refresh();
  }

  return (
    <div className="login-wrap">
      <form className="login-card stack" onSubmit={onSubmit}>
        <h1>Study Agent</h1>
        <p className="muted">校园学习工作台。学生可查作业、成绩、资料并自测；教师可看班级并组卷。</p>
        <label>
          用户名
          <input value={username} onChange={(e) => setUsername(e.target.value)} />
        </label>
        <label>
          密码
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error ? <p>{error}</p> : null}
        <button type="submit">进入工作台</button>
        <p className="muted">演示账号：student / student123，teacher / teacher123</p>
      </form>
    </div>
  );
}
