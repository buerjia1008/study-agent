"use client";

import { useEffect, useState } from "react";
import {
  Archive, ArchiveRestore, ClipboardCheck, Download, Eye, KeyRound, Pencil, Plus,
  RefreshCw, Shield, Trash2, Upload, UserCheck, UserRound, Users,
} from "lucide-react";
import { rpc } from "../shared/api";
import {
  arr, Avatar, Badge, Button, CheckList, downloadBlob, Empty, Field, Modal, num,
  PageHeader, roleLabels, SearchInput, State, Stat, Tabs, textOf, toast,
  toastError, useActions, useData, useDebounced,
} from "../shared/ui";
import { useApp } from "./context";
import { CourseEditor } from "./Courses";
import { ClassEditor } from "./Classes";
import { classOptionLabel, EnrollmentBadge, fullDate, Pager } from "./management-ui";

const categories = ["本科生", "硕士研究生", "博士研究生"];
const profileKeys = ["real_name", "student_no", "department", "major", "grade", "student_category", "class_name", "title", "phone", "email"];

function RoleBadge({ role }: { role: string }) {
  return <Badge tone={role === "admin" ? "purple" : role === "teacher" ? "blue" : "default"}>{roleLabels[role] || role}</Badge>;
}

function Filter({ value, onChange, label, children }: { value: string; onChange: (v: string) => void; label: string; children: React.ReactNode }) {
  return <select className="select" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>{children}</select>;
}

function StaffOptions({ staff, exclude = [] }: { staff: any[]; exclude?: string[] }) {
  return <>{staff.filter((s) => !exclude.includes(s.id)).map((s) => (
    <option key={s.id} value={s.id}>{s.real_name}（{s.username}）{s.role === "admin" ? " · 管理员" : ""}</option>
  ))}</>;
}

export function AdminUsers() {
  const { admin, navigate, params } = useApp();
  const [tab, setTab] = useState(["users", "courses", "classes", "audit"].includes(params.tab) ? params.tab : "users");
  if (!admin) return <div className="page"><Empty title="无权访问" description="此页面仅对管理员开放。" /></div>;
  return (
    <div className="page">
      <PageHeader title="管理后台" description="管理平台用户、课程、班级，并查看系统操作记录。"
        actions={<button className="btn" onClick={() => navigate("enrollment", { tab: "review" })}><ClipboardCheck size={16} />审核申请</button>} />
      <div className="mgmt-admin-tabs">
        <Tabs value={tab} onChange={setTab} items={[
          { value: "users", label: "用户管理" },
          { value: "courses", label: "课程管理" },
          { value: "classes", label: "班级管理" },
          { value: "audit", label: "操作日志" },
        ]} />
      </div>
      {tab === "users" && <UsersPanel />}
      {tab === "courses" && <CoursesPanel />}
      {tab === "classes" && <ClassesPanel />}
      {tab === "audit" && <AuditPanel />}
    </div>
  );
}

type Dialog =
  | { type: "detail"; id: string }
  | { type: "edit"; user?: any }
  | { type: "role"; user: any }
  | { type: "password"; user: any }
  | { type: "delete"; users: any[] }
  | { type: "import" }
  | null;

const initialFilters = {
  role: "all", status: "all", department: "", grade: "", major: "", student_category: "",
  class_id: "", course_id: "", sort: "created_at", order: "asc",
};

function UsersPanel() {
  const { user: me } = useApp();
  const [query, setQuery] = useState("");
  const search = useDebounced(query.trim());
  const [filters, setFilters] = useState(initialFilters);
  const [advanced, setAdvanced] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selected, setSelected] = useState<any[]>([]);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const params = { ...filters, query: search };
  const q = useData("admin.listUsers", { ...params, page, page_size: pageSize });
  const options = useData("admin.options");
  const [summary, setSummary] = useState<any>(null);
  const [filterOptions, setFilterOptions] = useState<any>({});
  const { busy, run, confirm } = useActions();
  const staff = arr(options.data?.staff);

  useEffect(() => {
    if (q.data) {
      setSummary(q.data.summary);
      setFilterOptions(q.data.filters || {});
    }
  }, [q.data]);
  useEffect(() => { setPage(1); setSelected([]); }, [search]);

  const setFilter = (key: keyof typeof initialFilters, value: string) => {
    setFilters((f) => ({ ...f, [key]: value }));
    setPage(1);
    setSelected([]);
  };
  const reset = () => {
    setFilters(initialFilters); setQuery(""); setPage(1); setSelected([]);
  };
  const items = arr(q.data?.items);

  function open(next: Dialog) {
    if (dialog?.type === "detail" && next?.type !== "detail") setReturnTo(dialog.id);
    else if (dialog?.type !== "detail") setReturnTo(null);
    setDialog(next);
  }
  function close() {
    if (returnTo && dialog?.type !== "detail") {
      setDialog({ type: "detail", id: returnTo });
      setReturnTo(null);
    } else {
      setDialog(null);
      setReturnTo(null);
    }
  }

  async function setStatus(users: any[], status: "active" | "disabled") {
    const targets = users.filter((u) => u.id !== me.id);
    if (!targets.length) return toast("请选择其他用户", "error");
    const name = targets.length === 1 ? `「${targets[0].real_name}」` : `选中的 ${targets.length} 个用户`;
    if (status === "disabled" && !await confirm({
      title: "停用账号", message: `停用${name}后，相关用户将立即退出登录，且无法再次登录。`, confirmText: "停用",
    })) return;
    if (status === "active" && targets.some((u) => ["pending", "rejected"].includes(u.status)) && !await confirm({
      title: "启用账号", message: `${name}中包含尚未通过审核的账号。启用后，这些账号将获得对应角色的权限；具体课程仍需另行分配。`, confirmText: "启用", danger: false,
    })) return;
    if (await run("admin.setUserStatus", { user_ids: targets.map((u) => u.id), status }, status === "disabled" ? "账号已停用" : "账号已启用"))
      setSelected([]);
  }

  async function exportUsers(onlySelected = false) {
    try {
      const r = await rpc("admin.exportUsers", onlySelected ? { user_ids: selected.map((u) => u.id) } : params);
      downloadBlob(r.csv, r.filename, "text/csv;charset=utf-8");
      toast(`已导出 ${r.count} 个用户`);
    } catch (e) { toastError(e); }
  }

  const toggle = (u: any, checked: boolean) =>
    setSelected((s) => checked ? [...s.filter((x) => x.id !== u.id), u] : s.filter((x) => x.id !== u.id));

  return (
    <div className="mgmt-stack">
      <div className="grid-4 stats-grid">
        <Stat label="全部用户" value={num(summary?.total)} unit="人" icon={<Users size={18} />} onClick={reset} />
        <Stat label="学生" value={num(summary?.student)} unit="人" icon={<UserRound size={18} />} onClick={() => setFilter("role", "student")} />
        <Stat label="教师" value={num(summary?.teacher)} unit="人" icon={<UserCheck size={18} />} tone="green" onClick={() => setFilter("role", "teacher")} />
        <Stat label="待审核账号" value={num(summary?.pending)} unit="人" icon={<Shield size={18} />} tone="amber" onClick={() => setFilter("status", "pending")} />
      </div>
      <div className="card">
        <div className="card-toolbar wrap">
          <Tabs value={filters.role} onChange={(v) => setFilter("role", v)} items={[
            { value: "all", label: "全部" }, { value: "student", label: "学生" },
            { value: "teacher", label: "教师" }, { value: "admin", label: "管理员" },
          ]} />
          <span className="grow" />
          <div className="mgmt-actions">
            <button className="btn" onClick={() => open({ type: "import" })}><Upload size={15} />批量导入</button>
            <button className="btn" onClick={() => void exportUsers()}><Download size={15} />导出</button>
            <button className="btn btn-primary" onClick={() => open({ type: "edit" })}><Plus size={16} />创建用户</button>
          </div>
        </div>
        <div className="mgmt-filters">
          <SearchInput value={query} onChange={setQuery} placeholder="搜索姓名、用户名、学号、邮箱或电话" />
          <Filter label="账号状态" value={filters.status} onChange={(v) => setFilter("status", v)}>
            <option value="all">全部状态</option><option value="active">正常</option><option value="pending">待审核</option>
            <option value="rejected">已拒绝</option><option value="disabled">已停用</option>
          </Filter>
          <Filter label="院系" value={filters.department} onChange={(v) => setFilter("department", v)}>
            <option value="">全部院系</option>
            {arr(filterOptions.departments).map((d) => <option key={d} value={d}>{d}</option>)}
          </Filter>
          <Filter label="排序字段" value={filters.sort} onChange={(v) => setFilter("sort", v)}>
            <option value="created_at">按创建时间</option><option value="last_login_at">按最近登录</option>
            <option value="updated_at">按更新时间</option><option value="real_name">按姓名</option>
            <option value="username">按用户名</option><option value="student_no">按学号或工号</option>
            <option value="role">按角色</option><option value="status">按状态</option>
            <option value="department">按院系</option><option value="grade">按年级</option>
          </Filter>
          <Filter label="排序方向" value={filters.order} onChange={(v) => setFilter("order", v)}>
            <option value="asc">升序</option><option value="desc">降序</option>
          </Filter>
          <button className="btn" onClick={() => setAdvanced(!advanced)} aria-expanded={advanced}>{advanced ? "收起筛选" : "更多筛选"}</button>
          <button className="text-btn" onClick={reset}>重置</button>
        </div>
        {advanced && <div className="mgmt-filters" style={{ paddingTop: 0 }}>
          <Filter label="年级" value={filters.grade} onChange={(v) => setFilter("grade", v)}>
            <option value="">全部年级</option>{arr(filterOptions.grades).map((d) => <option key={d} value={d}>{d}</option>)}
          </Filter>
          <Filter label="专业" value={filters.major} onChange={(v) => setFilter("major", v)}>
            <option value="">全部专业</option>{arr(filterOptions.majors).map((d) => <option key={d} value={d}>{d}</option>)}
          </Filter>
          <Filter label="学生类别" value={filters.student_category} onChange={(v) => setFilter("student_category", v)}>
            <option value="">全部学生类别</option>{categories.map((d) => <option key={d} value={d}>{d}</option>)}
          </Filter>
          <Filter label="课程" value={filters.course_id} onChange={(v) => setFilter("course_id", v)}>
            <option value="">全部课程</option>{arr(options.data?.courses).map((c) => <option key={c.id} value={c.id}>{c.name}{c.archived ? "（已归档）" : ""}</option>)}
          </Filter>
          <Filter label="班级" value={filters.class_id} onChange={(v) => setFilter("class_id", v)}>
            <option value="">全部班级</option>{arr(options.data?.classes).map((c) => <option key={c.id} value={c.id}>{c.name}{c.archived ? "（已归档）" : ""}</option>)}
          </Filter>
        </div>}
        {selected.length > 0 && <div className="mgmt-batch">
          <span>已选 {selected.length} 个用户</span><span className="grow" />
          <button className="btn btn-sm" disabled={busy} onClick={() => void setStatus(selected, "active")}>批量启用</button>
          <button className="btn btn-sm" disabled={busy} onClick={() => void setStatus(selected, "disabled")}>批量停用</button>
          <button className="btn btn-sm" onClick={() => void exportUsers(true)}>导出选中用户</button>
          <button className="btn btn-sm mgmt-danger" onClick={() => open({ type: "delete", users: selected })}>批量删除</button>
          <button className="text-btn" onClick={() => setSelected([])}>取消选择</button>
        </div>}
        <State q={q}>
          {items.length ? <div className="table-wrap">
            <table className="table">
              <thead><tr>
                <th style={{ width: 36 }}><input className="mgmt-check" type="checkbox" aria-label="全选当前页用户"
                  checked={items.every((u) => selected.some((s) => s.id === u.id))}
                  onChange={(e) => setSelected((s) => e.target.checked
                    ? [...s, ...items.filter((u) => !s.some((x) => x.id === u.id))]
                    : s.filter((s0) => !items.some((u) => u.id === s0.id)))} /></th>
                <th>用户</th><th>角色</th><th>学号或工号</th><th>院系与专业</th><th>状态</th><th>最近登录</th><th className="align-right">操作</th>
              </tr></thead>
              <tbody>{items.map((u) => (
                <tr key={u.id}>
                  <td><input className="mgmt-check" type="checkbox" aria-label={`选择${u.real_name}`} checked={selected.some((s) => s.id === u.id)} onChange={(e) => toggle(u, e.target.checked)} /></td>
                  <td><button className="mgmt-user-link" onClick={() => open({ type: "detail", id: u.id })}>
                    <Avatar name={u.real_name} size={32} />
                    <span><strong>{u.real_name}{u.id === me.id && <span className="muted small">（我）</span>}</strong><small>{u.username}</small></span>
                  </button></td>
                  <td><RoleBadge role={u.role} /></td>
                  <td>{u.student_no || "—"}</td>
                  <td>{u.department || "—"}{(u.major || u.title) && <div className="muted small">{u.role === "teacher" ? u.title || u.major : u.major}</div>}</td>
                  <td><EnrollmentBadge status={u.status} /></td>
                  <td className="muted">{fullDate(u.last_login_at)}</td>
                  <td><div className="mgmt-table-actions">
                    <button className="icon-btn" title="查看详情" aria-label={`查看${u.real_name}`} onClick={() => open({ type: "detail", id: u.id })}><Eye size={16} /></button>
                    <button className="icon-btn" title="编辑" aria-label={`编辑${u.real_name}`} onClick={() => open({ type: "edit", user: u })}><Pencil size={16} /></button>
                    <button className="icon-btn" title="重置密码" aria-label={`重置${u.real_name}的密码`} onClick={() => open({ type: "password", user: u })}><KeyRound size={16} /></button>
                    {u.id !== me.id && <button className="icon-btn mgmt-danger" title="删除" aria-label={`删除${u.real_name}`} onClick={() => open({ type: "delete", users: [u] })}><Trash2 size={16} /></button>}
                  </div></td>
                </tr>
              ))}</tbody>
            </table>
          </div> : <Empty title="没有找到用户" description="可以调整搜索条件，或创建新的用户。" />}
          <div className="mgmt-pagination">
            <span className="muted small">共 {num(q.data?.total)} 个用户</span>
            <span className="grow" />
            <select className="select" aria-label="每页显示数量" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
              {[10, 20, 50, 100].map((n) => <option key={n} value={n}>每页 {n} 条</option>)}
            </select>
            <Pager data={q.data} onChange={setPage} />
          </div>
        </State>
      </div>

      {dialog?.type === "detail" && <UserDetail id={dialog.id} onClose={() => { setDialog(null); setReturnTo(null); }}
        onOpen={open} onStatus={setStatus} busy={busy} />}
      {dialog?.type === "edit" && <UserEditor user={dialog.user} options={options.data} onClose={close} />}
      {dialog?.type === "role" && <RoleDialog user={dialog.user} staff={staff} onClose={close} />}
      {dialog?.type === "password" && <PasswordDialog user={dialog.user} onClose={close} />}
      {dialog?.type === "delete" && <DeleteDialog users={dialog.users} staff={staff} onClose={close}
        onDone={() => { setSelected([]); setDialog(null); setReturnTo(null); }} />}
      {dialog?.type === "import" && <ImportUsers classes={arr(options.data?.classes)} onClose={() => setDialog(null)} />}
    </div>
  );
}

function UserEditor({ user, options, onClose }: { user?: any; options: any; onClose: () => void }) {
  const { user: me, refreshSession } = useApp();
  const [form, setForm] = useState<Record<string, string>>(() => ({
    username: user?.username || "", role: user?.role || "student", status: "active",
    password: "", confirm_password: "",
    ...Object.fromEntries(profileKeys.map((k) => [k, String(user?.[k] || "")])),
  }));
  const [classIds, setClassIds] = useState<string[]>([]);
  const [courseIds, setCourseIds] = useState<string[]>([]);
  const { busy, run } = useActions();
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const input = (key: string, label: string, required = false, type = "text", placeholder = "") => (
    <Field label={label} required={required}>
      <input className="input" type={type} required={required} value={form[key] || ""} onChange={(e) => set(key, e.target.value)}
        placeholder={placeholder} autoComplete={type === "password" ? "new-password" : "off"} />
    </Field>
  );

  return (
    <Modal title={user ? "编辑用户" : "创建用户"} onClose={onClose} size="lg">
      <form className="form-stack" onSubmit={async (e) => {
        e.preventDefault();
        if (!user && form.password !== form.confirm_password) return toast("两次输入的密码不一致", "error");
        if (!user && !form.username.trim() && !form.student_no.trim()) return toast("请填写用户名或学号、工号", "error");
        const profile = Object.fromEntries(profileKeys.map((k) => [k, form[k] || ""]));
        let r;
        if (user) {
          const changed: Record<string, string> = {};
          for (const [k, v] of Object.entries({ username: form.username, ...profile }))
            if (v !== String(user[k] || "")) changed[k] = v;
          r = await run("admin.updateUser", { user_id: user.id, ...changed }, "用户信息已保存");
        } else {
          r = await run("admin.createUser", {
            ...profile, username: form.username.trim(), role: form.role, status: form.status,
            password: form.password, confirm_password: form.confirm_password,
            class_ids: form.role === "student" && form.status === "active" ? classIds : [],
            course_ids: form.role !== "admin" && form.status === "active" ? courseIds : [],
          }, "用户已创建");
        }
        if (r) {
          if (user?.id === me.id) await refreshSession();
          onClose();
        }
      }}>
        <h3 className="mgmt-section-title">账号信息</h3>
        <div className="form-grid">
          <Field label="登录用户名" required={!!user} hint={user ? undefined : "留空时使用学号或工号作为用户名。"}>
            <input className="input" required={!!user} autoComplete="off" maxLength={64} value={form.username} onChange={(e) => set("username", e.target.value)} />
          </Field>
          {user ? <Field label="角色" hint="角色可在用户详情中单独更改。"><input className="input" disabled value={roleLabels[user.role] || user.role} /></Field>
            : <Field label="角色" required><select className="select" value={form.role} onChange={(e) => set("role", e.target.value)}>
              <option value="student">学生</option><option value="teacher">教师</option><option value="admin">管理员</option>
            </select></Field>}
          {!user && <>
            <Field label="初始密码" required hint="至少 6 位"><input className="input" type="password" required minLength={6} maxLength={128} autoComplete="new-password" value={form.password} onChange={(e) => set("password", e.target.value)} /></Field>
            <Field label="确认初始密码" required><input className="input" type="password" required autoComplete="new-password" value={form.confirm_password} onChange={(e) => set("confirm_password", e.target.value)} /></Field>
            <Field label="账号状态"><select className="select" value={form.status} onChange={(e) => set("status", e.target.value)}>
              <option value="active">正常</option><option value="pending">待审核</option><option value="disabled">停用</option>
            </select></Field>
          </>}
        </div>
        <h3 className="mgmt-section-title">个人资料</h3>
        <div className="form-grid">
          {input("real_name", "真实姓名", true)}
          {input("student_no", form.role === "teacher" ? "工号" : form.role === "student" ? "学号" : "学号或工号")}
          {input("department", "院系")}
          {input("major", "专业")}
          {form.role === "student" && <>
            {input("grade", "年级", false, "text", "例如：2026")}
            <Field label="学生类别"><select className="select" value={form.student_category} onChange={(e) => set("student_category", e.target.value)}>
              <option value="">未设置</option>{categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select></Field>
            {input("class_name", "行政班级")}
          </>}
          {form.role !== "student" && input("title", "职称")}
          {input("phone", "联系电话", false, "tel")}
          {input("email", "电子邮箱", false, "email")}
        </div>
        {!user && form.role !== "admin" && form.status === "active" && <>
          <h3 className="mgmt-section-title">初始课程与班级</h3>
          {form.role === "student" && <div className="field"><span className="field-label">加入班级</span>
            <CheckList items={arr(options?.classes).filter((c) => !c.archived).map((c) => ({ id: c.id, name: classOptionLabel(c) }))}
              value={classIds} onChange={setClassIds} empty="暂无班级" />
          </div>}
          <div className="field"><span className="field-label">{form.role === "teacher" ? "授课课程" : "直接加入课程"}</span>
            <CheckList items={arr(options?.courses).filter((c) => !c.archived)} value={courseIds} onChange={setCourseIds} empty="暂无课程" />
          </div>
        </>}
        <div className="form-footer"><button type="button" className="btn" onClick={onClose}>取消</button>
          <Button type="submit" className="btn-primary" loading={busy}>{user ? "保存修改" : "创建用户"}</Button></div>
      </form>
    </Modal>
  );
}

function UserDetail({ id, onClose, onOpen, onStatus, busy }: {
  id: string; onClose: () => void; onOpen: (d: Dialog) => void;
  onStatus: (users: any[], status: "active" | "disabled") => Promise<void>; busy: boolean;
}) {
  const { user: me, navigate } = useApp();
  const q = useData("admin.getUser", { user_id: id });
  const options = useData("admin.options");
  const [tab, setTab] = useState("profile");
  const [kind, setKind] = useState("course");
  const [target, setTarget] = useState("");
  const [classId, setClassId] = useState("");
  const actions = useActions();
  const u = q.data?.user;
  const self = id === me.id;

  async function membership(p: Record<string, any>, message: string) {
    return actions.run("admin.setMembership", { user_id: id, ...p }, message);
  }
  async function remove(p: Record<string, any>, name: string) {
    if (await actions.confirm({ title: "移除成员关系", message: `确定移除「${u.real_name}」与「${name}」的关联吗？`, confirmText: "移除" }))
      await membership({ ...p, operation: "remove" }, "已移除");
  }

  return (
    <Modal title="用户详情" onClose={onClose} size="xl">
      <State q={q}>
        {u && <div className="form-stack">
          <div className="profile-line">
            <Avatar name={u.real_name} size={52} />
            <div className="grow"><h3>{u.real_name}</h3>
              <div className="row wrap gap-sm"><RoleBadge role={u.role} /><EnrollmentBadge status={u.status} /><span className="muted small">{u.username}</span></div>
            </div>
          </div>
          <div className="mgmt-actions" style={{ justifyContent: "flex-start" }}>
            <button className="btn btn-sm" onClick={() => onOpen({ type: "edit", user: u })}><Pencil size={14} />编辑资料</button>
            {!self && <button className="btn btn-sm" onClick={() => onOpen({ type: "role", user: u })}><Shield size={14} />更改角色</button>}
            <button className="btn btn-sm" onClick={() => onOpen({ type: "password", user: u })}><KeyRound size={14} />重置密码</button>
            {!self && <>
              {u.status === "active"
                ? <button className="btn btn-sm" disabled={busy} onClick={() => void onStatus([u], "disabled")}>停用账号</button>
                : <button className="btn btn-sm" disabled={busy} onClick={() => void onStatus([u], "active")}>{u.status === "disabled" ? "恢复账号" : "启用账号"}</button>}
              <button className="btn btn-sm mgmt-danger" onClick={() => onOpen({ type: "delete", users: [u] })}><Trash2 size={14} />删除用户</button>
            </>}
          </div>
          <Tabs value={tab} onChange={setTab} items={[
            { value: "profile", label: "基本资料" },
            { value: "membership", label: "课程与班级" },
            { value: "activity", label: "活动记录" },
          ]} />
          {tab === "profile" && <>
            <dl className="mgmt-details">
              {[
                ["真实姓名", u.real_name], ["登录用户名", u.username],
                [u.role === "teacher" ? "工号" : u.role === "student" ? "学号" : "学号或工号", u.student_no],
                ["院系", u.department], ["专业", u.major],
                ...(u.role === "student"
                  ? [["年级", u.grade], ["学生类别", u.student_category], ["行政班级", u.class_name]]
                  : [["职称", u.title]]),
                ["联系电话", u.phone], ["电子邮箱", u.email],
                ["创建时间", fullDate(u.created_at)], ["最近登录", fullDate(u.last_login_at)], ["资料更新时间", fullDate(u.updated_at)],
              ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "—"}</dd></div>)}
            </dl>
            <div className="mgmt-details mgmt-sub">
              {[["作业提交", "submissions"], ["测评记录", "attempts"], ["笔记", "notes"], ["文件", "files"], ["讨论", "discussions"]].map(([label, key]) => (
                <div className="mgmt-note" key={key}>{label}：<strong>{num(q.data.stats?.[key])}</strong></div>
              ))}
            </div>
          </>}
          {tab === "membership" && <>
            {u.role === "admin" ? <div className="inline-note">管理员可以访问和管理平台上的全部课程与班级。</div> :
              u.status === "disabled" ? <div className="inline-note">该账号已停用，恢复账号后可以添加课程或班级。</div> :
              <div className="mgmt-add-membership">
                <select className="select" aria-label="添加类型" value={kind} onChange={(e) => { setKind(e.target.value); setTarget(""); setClassId(""); }}>
                  <option value="course">添加课程</option>
                  {u.role === "student" && <option value="class">添加班级</option>}
                </select>
                <select className="select" aria-label={kind === "course" ? "选择课程" : "选择班级"} value={target} onChange={(e) => { setTarget(e.target.value); setClassId(""); }}>
                  <option value="">{kind === "course" ? "请选择课程" : "请选择班级"}</option>
                  {kind === "course"
                    ? arr(options.data?.courses).filter((c) => !c.archived && !arr(q.data.courses).some((x) => x.id === c.id && x.status === "approved"))
                      .map((c) => <option key={c.id} value={c.id}>{c.name}</option>)
                    : arr(options.data?.classes).filter((c) => !c.archived && !arr(q.data.classes).some((x) => x.id === c.id && x.status === "active"))
                      .map((c) => <option key={c.id} value={c.id}>{classOptionLabel(c)}</option>)}
                </select>
                {kind === "course" && target && <select className="select" aria-label="分配班级" value={classId} onChange={(e) => setClassId(e.target.value)}>
                  <option value="">{u.role === "teacher" ? "整门课程" : "直接加入课程，不分配班级"}</option>
                  {arr(options.data?.classes).filter((c) => !c.archived && arr(c.course_ids).includes(target)).map((c) => <option key={c.id} value={c.id}>{classOptionLabel(c)}</option>)}
                </select>}
                <Button className="btn-primary" loading={actions.busy} disabled={!target} onClick={async () => {
                  const p = kind === "course"
                    ? { course_id: target, ...(classId ? { class_id: classId } : {}), operation: "add" }
                    : { class_id: target, operation: "add" };
                  if (await membership(p, "已添加")) { setTarget(""); setClassId(""); }
                }}><Plus size={15} />添加</Button>
              </div>}
            <h3 className="mgmt-section-title">课程（{arr(q.data.courses).length}）</h3>
            {arr(q.data.courses).length ? <div className="table-wrap bordered-table"><table className="table">
              <thead><tr><th>课程</th><th>身份</th><th>班级</th><th>状态</th><th className="align-right">操作</th></tr></thead>
              <tbody>{arr(q.data.courses).map((c) => (
                <tr key={`${c.id}:${c.membership_role}`}>
                  <td><button className="text-btn dark" disabled={!!c.archived} onClick={() => navigate("course", { id: c.id })}>{c.name}</button>
                    {!!c.archived && <span className="muted small"> 已归档</span>}
                    {c.reject_reason && <div className="muted small">拒绝原因：{c.reject_reason}</div>}</td>
                  <td>{c.membership_role === "owner" ? "课程负责人" : c.membership_role === "teacher" ? "授课教师" : "学生"}</td>
                  <td>{c.class_name || "—"}</td>
                  <td><EnrollmentBadge status={c.status} /></td>
                  <td className="align-right">{c.membership_role !== "owner" && <button className="text-btn mgmt-danger" disabled={actions.busy}
                    onClick={() => void remove({ course_id: c.id }, c.name)}>移除</button>}</td>
                </tr>
              ))}</tbody>
            </table></div> : <div className="muted small">暂无课程</div>}
            <h3 className="mgmt-section-title">班级（{arr(q.data.classes).length}）</h3>
            {arr(q.data.classes).length ? <div className="table-wrap bordered-table"><table className="table">
              <thead><tr><th>班级</th><th>学期</th><th>状态</th><th className="align-right">操作</th></tr></thead>
              <tbody>{arr(q.data.classes).map((c) => (
                <tr key={c.id}>
                  <td><button className="text-btn dark" onClick={() => navigate("classes", { id: c.id })}>{c.name}</button>{!!c.archived && <span className="muted small"> 已归档</span>}</td>
                  <td>{c.term || "—"}</td>
                  <td>{c.status === "owner" ? <Badge tone="blue">班级负责人</Badge> : <EnrollmentBadge status={c.status} />}</td>
                  <td className="align-right">{c.status !== "owner" && <button className="text-btn mgmt-danger" disabled={actions.busy}
                    onClick={() => void remove({ class_id: c.id }, c.name)}>移除</button>}</td>
                </tr>
              ))}</tbody>
            </table></div> : <div className="muted small">暂无班级</div>}
          </>}
          {tab === "activity" && (arr(q.data.activity).length ? <div className="timeline">
            {arr(q.data.activity).map((a) => <div className="timeline-item" key={a.id}><span className="timeline-dot" />
              <span className="grow">{textOf(a.detail)}</span><time>{fullDate(a.created_at)}</time></div>)}
          </div> : <Empty compact title="暂无活动记录" />)}
        </div>}
      </State>
    </Modal>
  );
}

function RoleDialog({ user, staff, onClose }: { user: any; staff: any[]; onClose: () => void }) {
  const { user: me } = useApp();
  const [role, setRole] = useState(user.role);
  const [transfer, setTransfer] = useState(me.id);
  const { busy, run } = useActions();
  return (
    <Modal title="更改用户角色" description={`${user.real_name}（${user.username}）`} onClose={onClose} size="sm">
      <div className="form-stack">
        <Field label="新角色" required><select className="select" value={role} onChange={(e) => setRole(e.target.value)}>
          {Object.entries(roleLabels).map(([k, v]) => <option key={k} value={k}>{v}{k === user.role ? "（当前）" : ""}</option>)}
        </select></Field>
        {role !== user.role && <div className="mgmt-note warn">
          更改后，该用户需要重新登录。
          {user.role === "student" && "原有的学生课程和班级成员关系将被移除，历史学习记录会保留。"}
          {user.role !== "student" && role === "student" && "该用户负责的课程、班级和教学内容将交接给指定人员。"}
          {["pending", "rejected"].includes(user.status) && "更改角色后，该账号将同时启用。"}
        </div>}
        {user.role !== "student" && role === "student" && <Field label="教学内容交接给">
          <select className="select" value={transfer} onChange={(e) => setTransfer(e.target.value)}><StaffOptions staff={staff} exclude={[user.id]} /></select>
        </Field>}
        <div className="form-footer"><button className="btn" onClick={onClose}>取消</button>
          <Button className="btn-primary" loading={busy} disabled={role === user.role} onClick={async () => {
            if (await run("admin.changeRole", { user_id: user.id, role, transfer_to: transfer }, "用户角色已更改")) onClose();
          }}>确认更改</Button></div>
      </div>
    </Modal>
  );
}

function PasswordDialog({ user, onClose }: { user: any; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [generated, setGenerated] = useState("");
  const { busy, run } = useActions();
  return (
    <Modal title="重置密码" description={`${user.real_name}（${user.username}）`} onClose={onClose} size="sm">
      {generated ? <div className="form-stack">
        <div className="inline-note">密码已重置，请将新密码告知用户。关闭此窗口后无法再次查看。</div>
        <div className="mgmt-password"><code>{generated}</code></div>
        <div className="form-footer">
          <button className="btn" onClick={async () => {
            try { await navigator.clipboard.writeText(generated); toast("已复制新密码"); } catch (e) { toastError(e); }
          }}>复制密码</button>
          <button className="btn btn-primary" onClick={onClose}>完成</button>
        </div>
      </div> : <form className="form-stack" onSubmit={async (e) => {
        e.preventDefault();
        if (password !== confirmPassword) return toast("两次输入的密码不一致", "error");
        const r = await run("admin.resetPassword", { user_id: user.id, ...(password ? { password, confirm_password: confirmPassword } : {}) }, "密码已重置");
        if (r) {
          if (r.relogin) { window.location.href = "/login"; return; }
          if (r.password) setGenerated(r.password);
          else onClose();
        }
      }}>
        <div className="mgmt-note">重置后，该用户的所有登录会话都会失效。留空可自动生成随机密码。</div>
        <Field label="新密码"><input className="input" type="password" autoComplete="new-password" minLength={6} maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="留空则自动生成" /></Field>
        {password && <Field label="确认新密码" required><input className="input" type="password" autoComplete="new-password" required value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} /></Field>}
        <div className="form-footer"><button type="button" className="btn" onClick={onClose}>取消</button>
          <Button type="submit" className="btn-primary" loading={busy}>{password ? "重置密码" : "生成随机密码"}</Button></div>
      </form>}
    </Modal>
  );
}

function DeleteDialog({ users, staff, onClose, onDone }: { users: any[]; staff: any[]; onClose: () => void; onDone: () => void }) {
  const { user: me, refreshSession } = useApp();
  const [transfer, setTransfer] = useState(me.id);
  const [confirmation, setConfirmation] = useState("");
  const { busy, run } = useActions();
  const single = users.length === 1;
  const expected = single ? users[0].username : "删除";
  const includesSelf = users.some((u) => u.id === me.id);
  return (
    <Modal title={single ? "删除用户" : `批量删除 ${users.length} 个用户`} onClose={onClose} size="sm">
      <form className="form-stack" onSubmit={async (e) => {
        e.preventDefault();
        if (confirmation !== expected || includesSelf) return;
        const r = await run("admin.deleteUser", {
          user_ids: users.map((u) => u.id), transfer_to: transfer,
          ...(single ? { confirm_username: confirmation } : {}),
        }, "用户已删除");
        if (r) { await refreshSession(); onDone(); }
      }}>
        <div className="mgmt-note danger">
          将永久删除 {users.slice(0, 8).map((u) => `${u.real_name}（${u.username}）`).join("、")}{users.length > 8 ? ` 等 ${users.length} 个用户` : ""}。
          这些用户的课程与班级关系、作业提交、测评记录和个人文件也会删除，且无法恢复。
        </div>
        {includesSelf && <div className="mgmt-note warn">选中的用户包含当前登录账号，请取消选择后再删除。</div>}
        <Field label="共享教学内容交接给" hint="被删除用户负责的课程、班级和公共教学资料将转交给此人。">
          <select className="select" value={transfer} onChange={(e) => setTransfer(e.target.value)}>
            <StaffOptions staff={staff} exclude={users.map((u) => u.id)} />
          </select>
        </Field>
        <Field label={single ? `输入用户名 ${expected} 以确认` : "输入“删除”以确认"} required>
          <input className="input" required autoComplete="off" value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
        </Field>
        <div className="form-footer"><button type="button" className="btn" onClick={onClose}>取消</button>
          <Button type="submit" className="btn-danger" loading={busy} disabled={includesSelf || confirmation !== expected || users.some((u) => u.id === transfer)}>永久删除</Button></div>
      </form>
    </Modal>
  );
}

function ImportUsers({ classes, onClose }: { classes: any[]; onClose: () => void }) {
  const [content, setContent] = useState("");
  const [password, setPassword] = useState("");
  const [classId, setClassId] = useState("");
  const [skip, setSkip] = useState(false);
  const [preview, setPreview] = useState<any>(null);
  const [done, setDone] = useState<any>(null);
  const { busy, run } = useActions();
  const { refreshSession } = useApp();

  function change(value: string) { setContent(value); setPreview(null); }
  async function submit(dry: boolean) {
    try {
      const trimmed = content.trim().replace(/^\uFEFF/, "");
      if (!trimmed) return toast("请上传文件或粘贴用户数据", "error");
      const data = trimmed.startsWith("[") ? { users: JSON.parse(trimmed) } : { csv: content };
      const r = await run("admin.importUsers", {
        ...data, default_password: password || undefined, ...(classId ? { class_id: classId } : {}),
        on_error: skip ? "skip" : "abort", dry_run: dry,
      }, dry ? undefined : "用户导入完成", dry ? { silentRefresh: true } : undefined);
      if (r) {
        if (dry) setPreview(r);
        else { setDone(r); await refreshSession(); }
      }
    } catch (e) { toastError(e); }
  }

  const result = done || preview;
  return (
    <Modal title="批量导入用户" description="支持 CSV 和 JSON 数组，单次最多导入 500 个用户。" onClose={onClose} size="lg">
      <div className="form-stack">
        {!done && <>
          <div className="row wrap between">
            <input type="file" accept=".csv,.json,text/csv,application/json" aria-label="选择导入文件" onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              if (file.size > 2 * 1024 * 1024) return toast("文件不能超过 2 MB", "error");
              try { change(await file.text()); } catch (err) { toastError(err); }
            }} />
            <button type="button" className="btn btn-sm" onClick={() => downloadBlob(
              "\uFEFF用户名,姓名,角色,学号或工号,院系,专业,年级,学生类别,行政班级,职称,手机号,邮箱,初始密码,班级邀请码\r\n",
              "用户导入模板.csv", "text/csv;charset=utf-8",
            )}><Download size={14} />下载 CSV 模板</button>
          </div>
          <Field label="用户数据" hint="第一行为表头。角色可填写学生、教师或管理员，留空默认为学生。">
            <textarea className="textarea mgmt-code" rows={7} value={content} onChange={(e) => change(e.target.value)}
              placeholder={"用户名,姓名,角色,学号或工号,院系\n2026001,张明,学生,2026001,计算机学院"} />
          </Field>
          <div className="form-grid">
            <Field label="统一初始密码" hint="用于未单独填写密码的用户，至少 6 位。">
              <input className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => { setPassword(e.target.value); setPreview(null); }} />
            </Field>
            <Field label="导入后加入班级">
              <select className="select" value={classId} onChange={(e) => { setClassId(e.target.value); setPreview(null); }}>
                <option value="">不统一分配</option>
                {classes.filter((c) => !c.archived).map((c) => <option key={c.id} value={c.id}>{classOptionLabel(c)}</option>)}
              </select>
            </Field>
          </div>
          <label className="toggle-row"><span className="grow"><strong>跳过有错误的记录</strong><small>关闭时，只要存在错误记录，整批数据都不会导入。</small></span>
            <input type="checkbox" className="switch" checked={skip} onChange={(e) => setSkip(e.target.checked)} /></label>
        </>}
        {result && <>
          <div className={`mgmt-note ${result.errors?.length ? "warn" : ""}`}>
            {done ? `成功导入 ${result.created} 个用户，跳过 ${result.skipped} 条。` : `检查完成：${result.valid} 条可导入，${result.skipped} 条有错误。`}
          </div>
          {arr(result.errors).length > 0 && <div className="table-wrap bordered-table"><table className="table">
            <thead><tr><th>序号</th><th>用户名</th><th>错误原因</th></tr></thead>
            <tbody>{arr(result.errors).map((e, i) => <tr key={i}><td>{e.row}</td><td>{e.username || "—"}</td><td className="mgmt-danger">{e.error}</td></tr>)}</tbody>
          </table></div>}
          {arr(result.items).length > 0 && <div className="table-wrap bordered-table" style={{ maxHeight: 260, overflow: "auto" }}><table className="table">
            <thead><tr><th>序号</th><th>用户名</th><th>姓名</th><th>角色</th></tr></thead>
            <tbody>{arr(result.items).map((r) => <tr key={r.row}><td>{r.row}</td><td>{r.username}</td><td>{r.real_name}</td><td><RoleBadge role={r.role} /></td></tr>)}</tbody>
          </table></div>}
        </>}
        <div className="form-footer">
          {done ? <button className="btn btn-primary" onClick={onClose}>完成</button> : <>
            <button className="btn" onClick={onClose}>取消</button>
            <Button loading={busy} disabled={!content.trim()} onClick={() => void submit(true)}>检查数据</Button>
            <Button className="btn-primary" loading={busy}
              disabled={!preview || !preview.valid || (!skip && arr(preview.errors).length > 0)}
              onClick={() => void submit(false)}>确认导入</Button>
          </>}
        </div>
      </div>
    </Modal>
  );
}

function CoursesPanel() {
  const { navigate, refreshSession } = useApp();
  const [query, setQuery] = useState("");
  const search = useDebounced(query.trim());
  const [archived, setArchived] = useState("active");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<any>(null);
  const [staffing, setStaffing] = useState<any>(null);
  const q = useData("admin.listCourses", { query: search, archived, page, page_size: 20 });
  const { busy, run, confirm } = useActions();

  return (
    <div className="card">
      <div className="mgmt-filters">
        <SearchInput value={query} onChange={(v) => { setQuery(v); setPage(1); }} placeholder="搜索课程名称、代码或教师" />
        <Filter label="课程状态" value={archived} onChange={(v) => { setArchived(v); setPage(1); }}>
          <option value="active">进行中</option><option value="archived">已归档</option><option value="all">全部课程</option>
        </Filter>
        <span className="grow" />
        <button className="btn btn-primary" onClick={() => setEditing({})}><Plus size={16} />创建课程</button>
      </div>
      <State q={q}>
        {arr(q.data?.items).length ? <div className="table-wrap"><table className="table">
          <thead><tr><th>课程</th><th>院系与学期</th><th>课程负责人</th><th>协同教师</th><th>学生</th><th>班级</th><th>状态</th><th className="align-right">操作</th></tr></thead>
          <tbody>{arr(q.data.items).map((c) => (
            <tr key={c.id}>
              <td>{c.archived ? <strong>{c.name}</strong> : <button className="text-btn dark" onClick={() => navigate("course", { id: c.id })}>{c.name}</button>}
                <div className="muted small">{c.code || "—"}</div></td>
              <td>{c.department || "—"}<div className="muted small">{c.term || ""}</div></td>
              <td>{c.owner_name || "—"}</td>
              <td>{arr(c.teachers).map((t) => t.real_name).join("、") || "—"}</td>
              <td>{num(c.student_count)}</td><td>{arr(c.classes).length}</td>
              <td>{c.archived ? <Badge>已归档</Badge> : <Badge tone={Number(c.enrollment_open ?? 1) ? "green" : "default"}>{Number(c.enrollment_open ?? 1) ? "开放选课" : "停止选课"}</Badge>}</td>
              <td><div className="mgmt-table-actions">
                {!c.archived && <>
                  <button className="btn btn-sm" onClick={() => setEditing(c)}>编辑</button>
                  <button className="btn btn-sm" onClick={() => setStaffing(c)}>分配教师</button>
                </>}
                <button className="btn btn-sm" disabled={busy} onClick={async () => {
                  if (!c.archived && !await confirm({ title: "归档课程", message: `确定归档课程《${c.name}》吗？归档后可以随时恢复。`, confirmText: "归档", danger: false })) return;
                  if (await run("admin.archiveCourse", { course_id: c.id, archived: !c.archived }, c.archived ? "课程已恢复" : "课程已归档")) await refreshSession();
                }}>{c.archived ? <><ArchiveRestore size={14} />恢复</> : <><Archive size={14} />归档</>}</button>
              </div></td>
            </tr>
          ))}</tbody>
        </table></div> : <Empty title="没有找到课程" />}
        <Pager data={q.data} onChange={setPage} />
      </State>
      {editing && <CourseEditor course={editing.id ? editing : undefined} onClose={() => setEditing(null)} />}
      {staffing && <StaffDialog course={staffing} onClose={() => setStaffing(null)} />}
    </div>
  );
}

function StaffDialog({ course, onClose }: { course: any; onClose: () => void }) {
  const options = useData("admin.options");
  const [owner, setOwner] = useState(course.owner_id);
  const [teachers, setTeachers] = useState<string[]>(arr(course.teachers).map((t) => t.id));
  const { busy, run } = useActions();
  const { refreshSession } = useApp();
  const staff = arr(options.data?.staff);
  return (
    <Modal title="分配授课教师" description={course.name} onClose={onClose}>
      <div className="form-stack">
        <Field label="课程负责人" required><select className="select" value={owner} onChange={(e) => setOwner(e.target.value)}>
          {!staff.some((s) => s.id === owner) && <option value={owner}>{course.owner_name || "请选择"}</option>}
          <StaffOptions staff={staff} />
        </select></Field>
        <div className="field"><span className="field-label">协同授课教师</span>
          <CheckList items={staff.filter((s) => s.role === "teacher" && s.id !== owner).map((s) => ({ id: s.id, name: `${s.real_name}（${s.username}）`, description: s.department || undefined }))}
            value={teachers.filter((id) => id !== owner)} onChange={setTeachers} empty="暂无其他教师" />
        </div>
        <div className="form-footer"><button className="btn" onClick={onClose}>取消</button>
          <Button className="btn-primary" loading={busy} disabled={!options.data} onClick={async () => {
            const valid = teachers.filter((id) => id !== owner && staff.some((s) => s.id === id && s.role === "teacher"));
            if (await run("admin.setCourseTeachers", { course_id: course.id, owner_id: owner, teacher_ids: valid }, "授课教师已更新")) {
              await refreshSession(); onClose();
            }
          }}>保存</Button></div>
      </div>
    </Modal>
  );
}

function ClassesPanel() {
  const { navigate, refreshSession } = useApp();
  const [query, setQuery] = useState("");
  const search = useDebounced(query.trim());
  const [archived, setArchived] = useState("active");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<any>(null);
  const q = useData("admin.listClasses", { query: search, archived, page, page_size: 20 });
  const { busy, run, confirm, remove } = useActions();

  return (
    <div className="card">
      <div className="mgmt-filters">
        <SearchInput value={query} onChange={(v) => { setQuery(v); setPage(1); }} placeholder="搜索班级、专业或负责人" />
        <Filter label="班级状态" value={archived} onChange={(v) => { setArchived(v); setPage(1); }}>
          <option value="active">进行中</option><option value="archived">已归档</option><option value="all">全部班级</option>
        </Filter>
        <span className="grow" />
        <button className="btn btn-primary" onClick={() => setEditing({})}><Plus size={16} />创建班级</button>
      </div>
      <State q={q}>
        {arr(q.data?.items).length ? <div className="table-wrap"><table className="table">
          <thead><tr><th>班级</th><th>负责人</th><th>开设课程</th><th>学生人数</th><th>邀请码</th><th className="align-right">操作</th></tr></thead>
          <tbody>{arr(q.data.items).map((c) => (
            <tr key={c.id}>
              <td><button className="text-btn dark" onClick={() => navigate("classes", { id: c.id })}>{c.name}</button>
                <div className="muted small">{[c.grade, c.major, c.term].filter(Boolean).join(" · ") || "—"}</div></td>
              <td>{c.owner_name || "—"}</td>
              <td>{arr(c.courses).map((co) => co.name).join("、") || "—"}</td>
              <td>{num(c.student_count)}{Number(c.capacity) ? ` / ${c.capacity}` : ""}
                {num(c.pending_count) > 0 && <div><button className="text-btn small" onClick={() => navigate("classes", { id: c.id, tab: "pending" })}>{c.pending_count} 人待审核</button></div>}</td>
              <td>{c.archived ? <Badge>已归档</Badge> : <div className="row gap-sm"><code>{c.invite_code}</code>
                <button className="icon-btn" title="重新生成邀请码" aria-label={`重新生成${c.name}的邀请码`} disabled={busy} onClick={async () => {
                  if (await confirm({ title: "重新生成邀请码", message: `「${c.name}」的原邀请码将立即失效。`, confirmText: "重新生成", danger: false }))
                    await run("classes.regenerateCode", { class_id: c.id }, "邀请码已更新");
                }}><RefreshCw size={14} /></button></div>}</td>
              <td><div className="mgmt-table-actions">
                {!c.archived && <button className="btn btn-sm" onClick={() => setEditing(c)}>编辑</button>}
                <button className="btn btn-sm" disabled={busy} onClick={async () => {
                  if (!c.archived && !await confirm({ title: "归档班级", message: `确定归档「${c.name}」吗？学生仍保留已有课程的学习权限。`, confirmText: "归档", danger: false })) return;
                  if (await run("admin.archiveClass", { class_id: c.id, archived: !c.archived }, c.archived ? "班级已恢复" : "班级已归档")) await refreshSession();
                }}>{c.archived ? "恢复" : "归档"}</button>
                <button className="icon-btn mgmt-danger" title="删除班级" aria-label={`删除${c.name}`} disabled={busy} onClick={async () => {
                  if (await remove("classes.delete", { class_id: c.id }, "删除班级", `确定删除「${c.name}」吗？学生将退出该班级及其相关课程。`)) await refreshSession();
                }}><Trash2 size={15} /></button>
              </div></td>
            </tr>
          ))}</tbody>
        </table></div> : <Empty title="没有找到班级" />}
        <Pager data={q.data} onChange={setPage} />
      </State>
      {editing && <ClassEditor item={editing.id ? editing : undefined} onClose={() => setEditing(null)} />}
    </div>
  );
}

const auditLabels: Record<string, string> = {
  "auth.register": "注册账号", "auth.login": "登录",
  "admin.createUser": "创建用户", "admin.updateUser": "编辑用户", "admin.changeRole": "更改角色",
  "admin.disableUser": "停用账号", "admin.setUserStatus": "更改账号状态", "admin.resetPassword": "重置密码",
  "admin.deleteUser": "删除用户", "admin.setMembership": "调整成员关系", "admin.importUsers": "批量导入用户",
  "admin.exportUsers": "导出用户", "session.profile": "修改个人资料", "session.password": "修改个人密码",
  "enrollment.pending": "提交课程申请", "enrollment.approved": "通过课程申请", "enrollment.rejected": "拒绝课程申请",
  "enrollment.cancelled": "取消课程申请", "enrollment.withdrawn": "退出课程",
  "courses.create": "创建课程", "courses.update": "编辑课程", "courses.archive": "归档课程",
  "courses.restore": "恢复课程", "courses.assign": "分配课程班级", "courses.setTeachers": "分配授课教师",
  "classes.create": "创建班级", "classes.update": "编辑班级", "classes.archive": "归档班级",
  "classes.restore": "恢复班级", "classes.delete": "删除班级", "classes.join": "加入班级",
  "classes.requestJoin": "申请加入班级", "classes.leave": "退出班级", "classes.addStudents": "添加班级学生",
  "classes.removeStudent": "移出班级学生", "classes.approve": "批准入班", "classes.reject": "拒绝入班",
  "classes.transfer": "学生转班", "classes.regenerateCode": "更新班级邀请码",
};
const targetLabels: Record<string, string> = { user: "用户", course: "课程", class: "班级", enrollment: "课程申请" };
const detailLabels: Record<string, string> = {
  username: "用户名", real_name: "姓名", role: "角色", from: "原值", to: "新值", name: "名称",
  course_name: "课程", detail: "说明", reason: "原因", count: "数量", created: "创建数量",
  skipped: "跳过数量", target_name: "目标班级", operation: "操作", fields: "修改字段", message: "内容",
};

function detailValue(key: string, value: any): string {
  if (Array.isArray(value)) return value.map((v) => typeof v === "object" ? JSON.stringify(v) : String(v)).join("、");
  if (value && typeof value === "object") return JSON.stringify(value);
  const s = String(value ?? "");
  if (key === "role" || key === "from" || key === "to")
    return roleLabels[s] || ({ active: "正常", pending: "待审核", rejected: "已拒绝", disabled: "已停用" } as Record<string, string>)[s] || s;
  if (key === "operation") return s === "add" ? "添加" : s === "remove" ? "移除" : s;
  return s;
}

function AuditPanel() {
  const [query, setQuery] = useState("");
  const search = useDebounced(query.trim());
  const [category, setCategory] = useState("");
  const [targetType, setTargetType] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<any>(null);
  const matchedActions = search ? Object.entries(auditLabels).filter(([, label]) => label.includes(search)).map(([key]) => key) : [];
  const dataQuery = useData("admin.auditLogs", {
    query: search, action_filter: category, target_type: targetType, page, page_size: 20,
    ...(matchedActions.length ? { action_list: matchedActions } : {}),
    ...(from ? { from: new Date(`${from}T00:00:00`).toISOString() } : {}),
    ...(to ? { to: new Date(`${to}T23:59:59.999`).toISOString() } : {}),
  });
  const change = (setter: (v: string) => void) => (v: string) => { setter(v); setPage(1); };

  return (
    <div className="card">
      <div className="mgmt-filters">
        <SearchInput value={query} onChange={change(setQuery)} placeholder="搜索操作、操作人或详情" />
        <Filter label="操作类别" value={category} onChange={change(setCategory)}>
          <option value="">全部类别</option><option value="auth.">注册与登录</option><option value="admin.">管理员操作</option>
          <option value="enrollment.">课程申请</option><option value="courses.">课程管理</option>
          <option value="classes.">班级管理</option><option value="session.">个人设置</option>
        </Filter>
        <Filter label="对象类型" value={targetType} onChange={change(setTargetType)}>
          <option value="">全部对象</option>{Object.entries(targetLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Filter>
        <input className="input mgmt-date" type="date" aria-label="开始日期" value={from} onChange={(e) => change(setFrom)(e.target.value)} />
        <span className="muted">至</span>
        <input className="input mgmt-date" type="date" aria-label="结束日期" value={to} onChange={(e) => change(setTo)(e.target.value)} />
        <button className="text-btn" onClick={() => { setQuery(""); setCategory(""); setTargetType(""); setFrom(""); setTo(""); setPage(1); }}>重置</button>
      </div>
      <State q={dataQuery}>
        {arr(dataQuery.data?.items).length ? <div className="table-wrap"><table className="table">
          <thead><tr><th>时间</th><th>操作人</th><th>操作</th><th>对象</th><th>详情</th></tr></thead>
          <tbody>{arr(dataQuery.data.items).map((a) => {
            const entries = Object.entries(a.data && typeof a.data === "object" ? a.data : {})
              .filter(([k, v]) => detailLabels[k] && v !== "" && v != null);
            return <tr key={a.id} className="clickable" onClick={() => setDetail(a)}>
              <td className="muted" style={{ whiteSpace: "nowrap" }}>{fullDate(a.created_at)}</td>
              <td>{a.actor_name}{a.actor_username && <div className="muted small">{a.actor_username}</div>}</td>
              <td>{auditLabels[a.action] || a.action}</td>
              <td>{targetLabels[a.target_type] || a.target_type || "—"}</td>
              <td><div className="mgmt-ellipsis">{entries.map(([k, v]) => `${detailLabels[k]}：${detailValue(k, v)}`).join("；") || "—"}</div></td>
            </tr>;
          })}</tbody>
        </table></div> : <Empty title="没有找到操作日志" />}
        <Pager data={dataQuery.data} onChange={setPage} />
      </State>
      {detail && <Modal title="操作日志详情" onClose={() => setDetail(null)}>
        <div className="form-stack">
          <dl className="mgmt-details">
            <div><dt>操作</dt><dd>{auditLabels[detail.action] || detail.action}</dd></div>
            <div><dt>操作人</dt><dd>{detail.actor_name}</dd></div>
            <div><dt>时间</dt><dd>{fullDate(detail.created_at)}</dd></div>
            <div><dt>对象类型</dt><dd>{targetLabels[detail.target_type] || detail.target_type || "—"}</dd></div>
            <div style={{ gridColumn: "span 2" }}><dt>对象标识</dt><dd>{detail.target_id || "—"}</dd></div>
          </dl>
          <pre className="mgmt-note mgmt-code">{JSON.stringify(detail.data ?? detail.detail, null, 2)}</pre>
        </div>
      </Modal>}
    </div>
  );
}
