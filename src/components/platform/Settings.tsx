"use client";

import { useState } from "react";
import { KeyRound, LogOut, Plus, Save, Shield, UserRound } from "lucide-react";
import { formatDate, request } from "../shared/api";
import {
  arr, Avatar, Badge, Button, Empty, Field, Modal, PageHeader, roleLabels,
  SearchInput, Section, State, Stat, Tabs, toast, toastError, useActions, useData,
} from "../shared/ui";
import { useApp } from "./context";

export function SettingsView() {
  const { user, refreshSession, navigate, admin } = useApp();
  const [profile, setProfile] = useState({ real_name: user.real_name || "", department: user.department || "" });
  const [password, setPassword] = useState({ old_password: "", new_password: "", confirm: "" });
  const { busy, run } = useActions();

  return (
    <div className="page page-narrow">
      <PageHeader title="个人设置" description="管理个人资料与账号安全。" />
      <div className="card profile-card">
        <Avatar name={user.real_name} size={64} />
        <div className="grow">
          <h2>{user.real_name}</h2>
          <div className="row wrap gap-sm">
            <Badge tone="blue">{roleLabels[user.role]}</Badge>
            <span className="muted small">用户名：{user.username}</span>
            {user.student_no && <span className="muted small">学号：{user.student_no}</span>}
          </div>
        </div>
        {admin && <button className="btn" onClick={() => navigate("admin")}><Shield size={16} />用户管理</button>}
      </div>

      <div className="col gap-lg mt-lg">
        <Section title="个人资料" icon={<UserRound size={17} />}>
          <form className="form-stack" onSubmit={async (e) => {
            e.preventDefault();
            if (!profile.real_name.trim()) return toast("请填写姓名", "error");
            if (await run("session.profile", profile, "个人资料已保存")) await refreshSession();
          }}>
            <div className="form-grid">
              <Field label="姓名" required><input className="input" required value={profile.real_name} onChange={(e) => setProfile({ ...profile, real_name: e.target.value })} /></Field>
              <Field label="院系"><input className="input" value={profile.department} onChange={(e) => setProfile({ ...profile, department: e.target.value })} placeholder="所在学院或院系" /></Field>
            </div>
            <div className="form-footer"><Button type="submit" className="btn-primary" loading={busy}><Save size={15} />保存资料</Button></div>
          </form>
        </Section>

        <Section title="修改密码" icon={<KeyRound size={17} />}>
          <form className="form-stack" onSubmit={async (e) => {
            e.preventDefault();
            if (password.new_password.length < 6) return toast("新密码至少需要 6 位", "error");
            if (password.new_password !== password.confirm) return toast("两次输入的新密码不一致", "error");
            const r = await run("session.password", {
              old_password: password.old_password,
              new_password: password.new_password,
            }, "密码已修改", { silentRefresh: true });
            if (r) setPassword({ old_password: "", new_password: "", confirm: "" });
          }}>
            <Field label="当前密码"><input className="input" type="password" autoComplete="current-password" required value={password.old_password} onChange={(e) => setPassword({ ...password, old_password: e.target.value })} /></Field>
            <div className="form-grid">
              <Field label="新密码" hint="至少 6 位"><input className="input" type="password" autoComplete="new-password" required minLength={6} value={password.new_password} onChange={(e) => setPassword({ ...password, new_password: e.target.value })} /></Field>
              <Field label="确认新密码"><input className="input" type="password" autoComplete="new-password" required value={password.confirm} onChange={(e) => setPassword({ ...password, confirm: e.target.value })} /></Field>
            </div>
            <div className="form-footer"><Button type="submit" className="btn-primary" loading={busy}>更新密码</Button></div>
          </form>
        </Section>

        <Section title="账号">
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

export function AdminUsers() {
  const q = useData("admin.users");
  const [query, setQuery] = useState("");
  const [role, setRole] = useState("all");
  const [creating, setCreating] = useState(false);
  const users = arr(q.data?.users ?? q.data);
  const list = users.filter((u) =>
    (role === "all" || u.role === role) &&
    (!query || `${u.username} ${u.real_name} ${u.student_no || ""} ${u.department || ""}`.toLowerCase().includes(query.toLowerCase())),
  );

  return (
    <div className="page">
      <PageHeader title="用户管理" description="查看平台用户，创建学生、教师和管理员账号。" actions={<button className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={16} />创建用户</button>} />
      <State q={q}>
        <div className="grid-4 stats-grid">
          <Stat label="全部用户" value={users.length} unit="人" />
          <Stat label="学生" value={users.filter((u) => u.role === "student").length} unit="人" />
          <Stat label="教师" value={users.filter((u) => u.role === "teacher").length} unit="人" />
          <Stat label="管理员" value={users.filter((u) => u.role === "admin").length} unit="人" />
        </div>
        <div className="card">
          <div className="card-toolbar wrap">
            <Tabs value={role} onChange={setRole} items={[
              { value: "all", label: "全部" },
              { value: "student", label: "学生" },
              { value: "teacher", label: "教师" },
              { value: "admin", label: "管理员" },
            ]} />
            <SearchInput value={query} onChange={setQuery} placeholder="搜索姓名、用户名或学号" />
          </div>
          {list.length ? (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>用户</th><th>角色</th><th>学号</th><th>院系</th><th>创建时间</th></tr></thead>
                <tbody>{list.map((u) => (
                  <tr key={u.id}>
                    <td><div className="row"><Avatar name={u.real_name} size={32} /><div><strong>{u.real_name}</strong><div className="muted small">{u.username}</div></div></div></td>
                    <td><Badge tone={u.role === "admin" ? "purple" : u.role === "teacher" ? "blue" : "default"}>{roleLabels[u.role] || u.role}</Badge></td>
                    <td>{u.student_no || "—"}</td>
                    <td>{u.department || "—"}</td>
                    <td className="muted">{formatDate(u.created_at, false)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <Empty title="没有找到用户" />}
        </div>
      </State>
      {creating && <CreateUser onClose={() => setCreating(false)} />}
    </div>
  );
}

function CreateUser({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState({ username: "", real_name: "", role: "student", password: "", student_no: "", department: "" });
  const { busy, run } = useActions();
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  return (
    <Modal title="创建用户" onClose={onClose}>
      <form className="form-stack" onSubmit={async (e) => {
        e.preventDefault();
        if (await run("admin.createUser", form, "用户已创建")) onClose();
      }}>
        <div className="form-grid">
          <Field label="用户名" required><input className="input" required autoComplete="off" value={form.username} onChange={(e) => set("username", e.target.value)} /></Field>
          <Field label="姓名" required><input className="input" required value={form.real_name} onChange={(e) => set("real_name", e.target.value)} /></Field>
          <Field label="角色" required><select className="select" value={form.role} onChange={(e) => set("role", e.target.value)}><option value="student">学生</option><option value="teacher">教师</option><option value="admin">管理员</option></select></Field>
          <Field label="初始密码" required><input className="input" required minLength={6} type="password" autoComplete="new-password" value={form.password} onChange={(e) => set("password", e.target.value)} /></Field>
          {form.role === "student" && <Field label="学号"><input className="input" value={form.student_no} onChange={(e) => set("student_no", e.target.value)} /></Field>}
          <Field label="院系"><input className="input" value={form.department} onChange={(e) => set("department", e.target.value)} /></Field>
        </div>
        <div className="form-footer"><button type="button" className="btn" onClick={onClose}>取消</button><Button type="submit" className="btn-primary" loading={busy}>创建用户</Button></div>
      </form>
    </Modal>
  );
}
