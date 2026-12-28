"use client";

import { useState } from "react";
import {
  ArrowRight, BookOpen, CheckCircle2, Eye, EyeOff, GraduationCap, Lock,
  Shield, Sparkles, UserRound,
} from "lucide-react";
import { request } from "../shared/api";
import { Button, cx, errMsg, Field } from "../shared/ui";
import { Brand } from "./Workbench";

export default function Login() {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [form, setForm] = useState({
    username: "", password: "", confirm: "", real_name: "", student_no: "", invite_code: "",
  });
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (mode === "register") {
      if (form.password.length < 6) return setError("密码至少需要 6 位");
      if (form.password !== form.confirm) return setError("两次输入的密码不一致");
    }
    setBusy(true);
    try {
      const body = mode === "login"
        ? { username: form.username.trim(), password: form.password }
        : {
            username: form.username.trim(),
            password: form.password,
            real_name: form.real_name.trim(),
            student_no: form.student_no.trim() || undefined,
            invite_code: form.invite_code.trim() || undefined,
          };
      await request(`/api/auth/${mode}`, { method: "POST", body: JSON.stringify(body) });
      window.location.href = "/?view=dashboard";
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  }

  const demos = [
    { role: "student", label: "学生", icon: UserRound },
    { role: "teacher", label: "教师", icon: GraduationCap },
    { role: "admin", label: "管理员", icon: Shield },
  ];

  return (
    <div className="auth-page">
      <div className="auth-visual">
        <Brand light />
        <div className="auth-visual-content">
          <span className="auth-kicker"><Sparkles size={14} />智慧教学与学习平台</span>
          <h1>让每一次学习<br />都清晰而有收获</h1>
          <p>从课前预习到课后复习，连接课程、资料与师生，<br />陪伴学生建立完整的知识体系。</p>
          <div className="auth-illustration" aria-hidden="true">
            <div className="auth-float-card auth-main-card">
              <div className="auth-card-top">
                <span className="auth-book"><BookOpen size={20} /></span>
                <div><strong>我的学习路径</strong><small>循序渐进，稳步提升</small></div>
                <span className="auth-percent">75%</span>
              </div>
              {[
                ["课前预习", "阅读本章导学资料", true],
                ["课程学习", "理解核心概念与知识结构", true],
                ["课后练习", "完成本章巩固练习", true],
                ["学后测评", "检验学习成果", false],
              ].map(([a, b, done], i) => (
                <div className="auth-step" key={i}>
                  <span className={cx("auth-step-icon", !!done && "done")}>{done ? <CheckCircle2 size={16} /> : <span>{i + 1}</span>}</span>
                  <div><strong>{a}</strong><small>{b}</small></div>
                </div>
              ))}
            </div>
            <div className="auth-float-card auth-side-card">
              <span className="auth-side-icon"><Sparkles size={17} /></span>
              <div><strong>学习助手</strong><small>随时解答你的疑问</small></div>
            </div>
          </div>
        </div>
        <div className="auth-footer">智学 Study Agent · 校园教学平台</div>
      </div>

      <div className="auth-panel">
        <div className="auth-mobile-brand"><Brand /></div>
        <div className="auth-form-wrap">
          <div className="auth-heading">
            <h2>{mode === "login" ? "欢迎回来" : "创建学生账号"}</h2>
            <p>{mode === "login" ? "登录智学，继续你的教学与学习。" : "注册后即可加入班级，开始课程学习。"}</p>
          </div>
          <div className="auth-tabs" role="tablist">
            <button role="tab" aria-selected={mode === "login"} className={mode === "login" ? "active" : ""} onClick={() => { setMode("login"); setError(""); }}>登录</button>
            <button role="tab" aria-selected={mode === "register"} className={mode === "register" ? "active" : ""} onClick={() => { setMode("register"); setError(""); }}>学生注册</button>
          </div>

          <form className="form-stack" method="post" onSubmit={submit}>
            {mode === "register" && (
              <div className="form-grid">
                <Field label="姓名" required><input className="input" required autoComplete="name" value={form.real_name} onChange={(e) => set("real_name", e.target.value)} placeholder="真实姓名" /></Field>
                <Field label="学号"><input className="input" value={form.student_no} onChange={(e) => set("student_no", e.target.value)} placeholder="选填" /></Field>
              </div>
            )}
            <Field label="用户名" required={mode === "register"}>
              <div className="input-icon"><UserRound size={17} /><input className="input" required autoComplete="username" value={form.username} onChange={(e) => set("username", e.target.value)} placeholder="请输入用户名" /></div>
            </Field>
            <Field label="密码" required={mode === "register"}>
              <div className="input-icon">
                <Lock size={17} />
                <input className="input" type={show ? "text" : "password"} required autoComplete={mode === "login" ? "current-password" : "new-password"} value={form.password} onChange={(e) => set("password", e.target.value)} placeholder={mode === "login" ? "请输入密码" : "至少 6 位密码"} />
                <button type="button" className="input-action" aria-label={show ? "隐藏密码" : "显示密码"} onClick={() => setShow(!show)}>{show ? <EyeOff size={16} /> : <Eye size={16} />}</button>
              </div>
            </Field>
            {mode === "register" && (
              <div className="form-grid">
                <Field label="确认密码" required><input className="input" type={show ? "text" : "password"} required autoComplete="new-password" value={form.confirm} onChange={(e) => set("confirm", e.target.value)} /></Field>
                <Field label="班级邀请码"><input className="input" value={form.invite_code} onChange={(e) => set("invite_code", e.target.value)} placeholder="选填" /></Field>
              </div>
            )}
            {error && <div className="form-error" role="alert">{error}</div>}
            <Button type="submit" className="btn-primary btn-lg full" loading={busy}>{mode === "login" ? "登录" : "注册并登录"}{!busy && <ArrowRight size={16} />}</Button>
          </form>

          {mode === "login" && (
            <div className="demo-accounts">
              <div className="demo-divider"><span>体验账号</span></div>
              <div className="demo-grid">
                {demos.map((d) => (
                  <button type="button" key={d.role} className={cx("demo-account", form.username === d.role && "active")} onClick={() => {
                    setForm((f) => ({ ...f, username: d.role, password: `${d.role}123` }));
                    setError("");
                  }}>
                    <d.icon size={17} /><span>{d.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
