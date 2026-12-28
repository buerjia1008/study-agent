"use client";

import { useState } from "react";
import { KeyRound, LogOut, Save, Shield, UserRound } from "lucide-react";
import { request } from "../shared/api";
import {
  Avatar, Badge, Button, Field, PageHeader, roleLabels,
  Section, toast, toastError, useActions,
} from "../shared/ui";
import { useApp } from "./context";
import { EnrollmentBadge, fullDate } from "./management-ui";

export { AdminUsers } from "./Admin";

export function SettingsView() {
  const { user, refreshSession, navigate, admin } = useApp();
  const [profile, setProfile] = useState<Record<string, string>>(() => {
    const keys = ["real_name", "department", "major", "grade", "phone", "email"];
    if (user.role === "student") keys.push("student_category", "class_name");
    else keys.push("title");
    return Object.fromEntries(keys.map((k) => [k, String(user[k] || "")]));
  });
  const [password, setPassword] = useState({ old_password: "", new_password: "", confirm: "" });
  const { busy, run } = useActions();
  const input = (key: string, label: string, options: { required?: boolean; type?: string; placeholder?: string; max?: number } = {}) => (
    <Field label={label} required={options.required}>
      <input className="input" type={options.type || "text"} required={options.required} maxLength={options.max || 120}
        value={profile[key] || ""} onChange={(e) => setProfile({ ...profile, [key]: e.target.value })} placeholder={options.placeholder} />
    </Field>
  );

  return (
    <div className="page page-narrow">
      <PageHeader title="个人设置" description="管理个人资料与账号安全。" />
      <div className="card profile-card">
        <Avatar name={user.real_name} size={64} />
        <div className="grow">
          <h2>{user.real_name}</h2>
          <div className="row wrap gap-sm">
            <Badge tone="blue">{roleLabels[user.role]}</Badge>
            <EnrollmentBadge status={user.status || "active"} />
            <span className="muted small">用户名：{user.username}</span>
            {user.student_no && <span className="muted small">{user.role === "teacher" ? "工号" : "学号或工号"}：{user.student_no}</span>}
          </div>
        </div>
        {admin && <button className="btn" onClick={() => navigate("admin")}><Shield size={16} />管理后台</button>}
      </div>

      <div className="col gap-lg mt-lg">
        <Section title="个人资料" icon={<UserRound size={17} />}>
          <form className="form-stack" onSubmit={async (e) => {
            e.preventDefault();
            if (!profile.real_name.trim()) return toast("请填写姓名", "error");
            if (await run("session.profile", profile, "个人资料已保存")) await refreshSession();
          }}>
            <div className="form-grid">
              <Field label="登录用户名"><input className="input" value={user.username || ""} disabled readOnly /></Field>
              {user.role !== "admin" && <Field label={user.role === "teacher" ? "工号" : "学号"} hint="如需更正，请联系管理员。"><input className="input" value={user.student_no || ""} disabled readOnly /></Field>}
              {input("real_name", "姓名", { required: true, max: 80 })}
              {input("department", "院系", { placeholder: "所在学院或院系", max: 200 })}
              {input("major", user.role === "student" ? "专业" : "专业方向")}
              {user.role === "student" ? <>
                {input("grade", "年级", { placeholder: "例如：2026", max: 64 })}
                <Field label="学生类别">
                  <select className="select" value={profile.student_category || ""} onChange={(e) => setProfile({ ...profile, student_category: e.target.value })}>
                    <option value="">未设置</option>
                    {["本科生", "硕士研究生", "博士研究生"].map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </Field>
                {input("class_name", "行政班级")}
              </> : input("title", "职称", { placeholder: "例如：讲师、副教授", max: 64 })}
              {input("phone", "联系电话", { type: "tel", max: 32 })}
              {input("email", "电子邮箱", { type: "email", max: 200 })}
            </div>
            <div className="form-footer"><Button type="submit" className="btn-primary" loading={busy}><Save size={15} />保存资料</Button></div>
          </form>
        </Section>

        <Section title="修改密码" icon={<KeyRound size={17} />} subtitle="修改密码后，所有已登录的会话都会退出，需要使用新密码重新登录。">
          <form className="form-stack" onSubmit={async (e) => {
            e.preventDefault();
            if (password.new_password.length < 6) return toast("新密码至少需要 6 位", "error");
            if (password.new_password !== password.confirm) return toast("两次输入的新密码不一致", "error");
            const r = await run("session.password", {
              old_password: password.old_password,
              new_password: password.new_password,
              confirm_password: password.confirm,
            }, "密码已修改，请重新登录", { silentRefresh: true });
            if (r) {
              setPassword({ old_password: "", new_password: "", confirm: "" });
              if (r.relogin) {
                try { await request("/api/auth/logout", { method: "POST" }); } catch {}
                window.location.href = "/login";
              }
            }
          }}>
            <Field label="当前密码"><input className="input" type="password" autoComplete="current-password" required value={password.old_password} onChange={(e) => setPassword({ ...password, old_password: e.target.value })} /></Field>
            <div className="form-grid">
              <Field label="新密码" hint="至少 6 位"><input className="input" type="password" autoComplete="new-password" required minLength={6} maxLength={128} value={password.new_password} onChange={(e) => setPassword({ ...password, new_password: e.target.value })} /></Field>
              <Field label="确认新密码"><input className="input" type="password" autoComplete="new-password" required value={password.confirm} onChange={(e) => setPassword({ ...password, confirm: e.target.value })} /></Field>
            </div>
            <div className="form-footer"><Button type="submit" className="btn-primary" loading={busy}>更新密码</Button></div>
          </form>
        </Section>

        <Section title="账号">
          <dl className="mgmt-details mgmt-sub" style={{ marginTop: 0, marginBottom: 18 }}>
            <div><dt>注册时间</dt><dd>{fullDate(user.created_at)}</dd></div>
            <div><dt>最近登录</dt><dd>{fullDate(user.last_login_at)}</dd></div>
            <div><dt>资料更新时间</dt><dd>{fullDate(user.updated_at)}</dd></div>
          </dl>
          <div className="row between wrap">
            <span className="muted">退出后需要重新登录才能继续使用。</span>
            <button className="btn" onClick={async () => {
              try {
                await request("/api/auth/logout", { method: "POST" });
                window.location.href = "/login";
              } catch (e) { toastError(e); }
            }}><LogOut size={15} />退出登录</button>
          </div>
        </Section>
      </div>
    </div>
  );
}
