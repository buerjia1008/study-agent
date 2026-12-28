"use client";

import { useState } from "react";
import {
  ArrowRight, BookOpen, CheckCircle2, Eye, EyeOff, GraduationCap, Lock,
  Shield, Sparkles, UserRound,
} from "lucide-react";
import { request } from "../shared/api";
import { Button, cx, errMsg, Field } from "../shared/ui";
import { Brand } from "./Workbench";
import RegisterForm from "./RegisterForm";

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
    setBusy(true);
    try {
      const r = await request("/api/auth/login", { method: "POST", body: JSON.stringify({ username: form.username.trim(), password: form.password }) });
      window.location.href = r.user?.status && r.user.status !== "active" ? "/?view=enrollment&tab=mine" : "/?view=dashboard";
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
        <div className={cx("auth-form-wrap", mode === "register" && "mgmt-register")}>
          <div className="auth-heading">
            <h2>{mode === "login" ? "欢迎回来" : "注册智学账号"}</h2>
            <p>{mode === "login" ? "登录智学，继续你的教学与学习。" : "选择身份并提交课程申请，审核通过后即可开始学习或教学。"}</p>
          </div>
          <div className="auth-tabs" role="tablist">
            <button role="tab" aria-selected={mode === "login"} className={mode === "login" ? "active" : ""} onClick={() => { setMode("login"); setError(""); }}>登录</button>
            <button role="tab" aria-selected={mode === "register"} className={mode === "register" ? "active" : ""} onClick={() => { setMode("register"); setError(""); }}>师生注册</button>
          </div>

          {mode === "register" ? <RegisterForm /> : (
          <form className="form-stack" method="post" onSubmit={submit}>
            <Field label="用户名">
              <div className="input-icon"><UserRound size={17} /><input className="input" required autoComplete="username" value={form.username} onChange={(e) => set("username", e.target.value)} placeholder="请输入用户名、学号或工号" /></div>
            </Field>
            <Field label="密码">
              <div className="input-icon">
                <Lock size={17} />
                <input className="input" type={show ? "text" : "password"} required autoComplete="current-password" value={form.password} onChange={(e) => set("password", e.target.value)} placeholder="请输入密码" />
                <button type="button" className="input-action" aria-label={show ? "隐藏密码" : "显示密码"} onClick={() => setShow(!show)}>{show ? <EyeOff size={16} /> : <Eye size={16} />}</button>
              </div>
            </Field>
            {error && <div className="form-error" role="alert">{error}</div>}
            <Button type="submit" className="btn-primary btn-lg full" loading={busy}>登录{!busy && <ArrowRight size={16} />}</Button>
          </form>
          )}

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
