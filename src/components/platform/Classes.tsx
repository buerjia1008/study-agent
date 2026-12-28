"use client";

import { useState } from "react";
import {
  Archive, ArrowRight, ArrowRightLeft, BookOpen, Check, ClipboardList, Copy, GraduationCap, LogOut,
  Pencil, Plus, RefreshCw, Trash2, UserPlus, Users, UserMinus, X, ChartNoAxesCombined,
} from "lucide-react";
import { formatDate, kindLabels } from "../shared/api";
import {
  arr, Avatar, Badge, Button, CheckList, cx, Empty, Field, fmt, Modal, num,
  PageHeader, Progress, SearchInput, Section, State, Stat, Status, Tabs, textOf,
  toast, copyText, toastError,   useActions, useData, relativeTime, useDebounced,
} from "../shared/ui";
import { useApp } from "./context";
import { EnrollmentBadge, ReasonModal } from "./management-ui";
import { activityText } from "./Dashboard";

export function ClassEditor({ item, onClose }: { item?: any; onClose: () => void }) {
  const { courses, navigate, refreshSession, admin, user } = useApp();
  const options = useData(admin ? "admin.options" : null);
  const existingTerm = String(item?.term || "");
  const yearMatch = existingTerm.match(/^(\d{4}(?:[-—–]\d{4})?)\s*学年\s*(.*)$/);
  const [form, setForm] = useState({
    name: item?.name || "",
    grade: item?.grade || "",
    major: item?.major || "",
    academic_year: yearMatch ? yearMatch[1] : "",
    term: yearMatch ? yearMatch[2] : existingTerm,
    capacity: Number(item?.capacity || 0),
    owner_id: item?.owner_id || user.id,
    description: item?.description || "",
    require_approval: !!item?.require_approval,
    course_ids: arr(item?.courses).map((c) => c.id) as string[],
  });
  const { busy, run } = useActions();
  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));
  return (
    <Modal title={item ? "编辑班级" : "创建班级"} onClose={onClose}>
      <form className="form-stack" onSubmit={async (e) => {
        e.preventDefault();
        const { owner_id, ...rest } = form;
        const payload = { ...rest, capacity: Number(form.capacity || 0), ...(admin ? { owner_id } : {}) };
        const r = await run(item ? "classes.update" : "classes.create", item ? { class_id: item.id, ...payload } : payload, item ? "班级已更新" : "班级已创建");
        if (r) {
          await refreshSession();
          onClose();
          if (!item) {
            const id = r.id || r.class?.id;
            if (id) navigate("classes", { id });
          }
        }
      }}>
        <Field label="班级名称" required><input className="input" required value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="例如：计算机科学 2026 级 1 班" /></Field>
        <div className="form-grid">
          <Field label="年级"><input className="input" value={form.grade} onChange={(e) => set("grade", e.target.value)} placeholder="2026 级" /></Field>
          <Field label="专业"><input className="input" value={form.major} onChange={(e) => set("major", e.target.value)} /></Field>
          <Field label="学年"><input className="input" value={form.academic_year} onChange={(e) => set("academic_year", e.target.value)} placeholder="2026-2027" /></Field>
          <Field label="学期"><input className="input" value={form.term} onChange={(e) => set("term", e.target.value)} placeholder="第一学期" /></Field>
          <Field label="班级容量" hint="填写 0 表示不限制人数。"><input className="input" type="number" min={0} max={10000} step={1} value={form.capacity} onChange={(e) => set("capacity", e.target.value)} /></Field>
          {admin && <Field label="班级负责人"><select className="select" value={form.owner_id} onChange={(e) => set("owner_id", e.target.value)}>
            {arr(options.data?.staff).map((t) => <option key={t.id} value={t.id}>{t.real_name}（{t.username}）</option>)}
          </select></Field>}
        </div>
        <Field label="班级简介"><textarea className="textarea" rows={3} value={form.description} onChange={(e) => set("description", e.target.value)} /></Field>
        <div className="field">
          <span className="field-label">开设课程</span>
          <CheckList items={courses} value={form.course_ids} onChange={(v) => set("course_ids", v)} empty="暂无课程，可以创建班级后再添加课程。" />
        </div>
        <label className="toggle-row">
          <span className="grow"><strong>加入班级需要审核</strong><small>学生通过邀请码申请后，由教师批准加入。</small></span>
          <input type="checkbox" className="switch" checked={form.require_approval} onChange={(e) => set("require_approval", e.target.checked)} />
        </label>
        <div className="form-footer"><button type="button" className="btn" onClick={onClose}>取消</button><Button type="submit" className="btn-primary" loading={busy} disabled={!form.name.trim()}>{item ? "保存修改" : "创建班级"}</Button></div>
      </form>
    </Modal>
  );
}

function JoinClass({ onClose }: { onClose: () => void }) {
  const [code, setCode] = useState("");
  const { busy, run } = useActions();
  const { refreshSession, navigate } = useApp();
  return (
    <Modal title="加入班级" onClose={onClose} size="sm">
      <form className="form-stack" onSubmit={async (e) => {
        e.preventDefault();
        const r = await run("classes.join", { invite_code: code.trim() });
        if (r) {
          await refreshSession();
          onClose();
          if (r.status === "pending") toast("已提交加入申请，请等待教师审核", "info");
          else {
            toast("已成功加入班级");
            if (r.class?.id) navigate("classes", { id: r.class.id });
          }
        }
      }}>
        <p className="muted">输入教师提供的班级邀请码，加入后即可学习班级开设的课程。</p>
        <Field label="邀请码" required><input className="input invite-input" autoFocus required value={code} onChange={(e) => setCode(e.target.value)} placeholder="请输入邀请码" autoComplete="off" /></Field>
        <div className="form-footer"><button type="button" className="btn" onClick={onClose}>取消</button><Button type="submit" className="btn-primary" loading={busy} disabled={!code.trim()}>加入班级</Button></div>
      </form>
    </Modal>
  );
}

function AddStudents({ classId, onClose }: { classId: string; onClose: () => void }) {
  const [mode, setMode] = useState("search");
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search.trim());
  const [picked, setPicked] = useState<string[]>([]);
  const found = useData(mode === "search" && debounced ? "enrollment.findStudents" : null, { class_id: classId, query: debounced });
  const [single, setSingle] = useState({ username: "", real_name: "", student_no: "" });
  const [bulk, setBulk] = useState("");
  const [result, setResult] = useState<any>(null);
  const { busy, run } = useActions();

  const parsed = bulk.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const [username, real_name, student_no] = l.split(/[,，\t\s]+/);
    return { username, ...(real_name ? { real_name } : {}), ...(student_no ? { student_no } : {}) };
  });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (mode === "search") {
      if (!picked.length) return toast("请选择学生", "error");
      const r = await run("classes.addStudents", { class_id: classId, students: picked.map((user_id) => ({ user_id })), create_missing: false }, "学生已添加");
      if (r) { setResult(r); setPicked([]); }
      return;
    }
    const students = mode === "single"
      ? [{ username: single.username.trim(), ...(single.real_name.trim() ? { real_name: single.real_name.trim() } : {}), ...(single.student_no.trim() ? { student_no: single.student_no.trim() } : {}) }]
      : parsed;
    if (!students.length || students.some((s) => !s.username)) {
      toast("请填写学生用户名", "error");
      return;
    }
    const r = await run("classes.addStudents", { class_id: classId, students }, "学生已添加");
    if (r) setResult(r);
  }

  const createdCount = result && typeof result === "object"
    ? Array.isArray(result.created) ? result.created.length : typeof result.created === "number" ? result.created : null
    : null;

  return (
    <Modal title="添加学生" onClose={onClose}>
      {result ? (
        <div className="col gap-lg">
          <div className="success-panel">
            <Check size={24} />
            <div><strong>学生添加完成</strong><p>{createdCount ? `其中 ${createdCount} 名学生为新建账号。` : "班级成员列表已更新。"}</p></div>
          </div>
          <p className="muted">新创建的学生账号初始密码为 <code>student123</code>，请提醒学生登录后修改密码。</p>
          <div className="form-footer"><button className="btn" onClick={() => { setResult(null); setSingle({ username: "", real_name: "", student_no: "" }); setBulk(""); }}>继续添加</button><button className="btn btn-primary" onClick={onClose}>完成</button></div>
        </div>
      ) : (
        <form className="form-stack" onSubmit={submit}>
          <Tabs value={mode} onChange={setMode} items={[{ value: "search", label: "搜索已有学生" }, { value: "single", label: "添加单个学生" }, { value: "bulk", label: "批量添加" }]} />
          {mode === "search" ? <>
            <SearchInput value={search} onChange={setSearch} placeholder="搜索姓名、用户名、学号或行政班级" />
            <State q={found}>
              {arr(found.data?.items).length ? <div className="list bordered-table" style={{ maxHeight: 320, overflow: "auto" }}>
                {arr(found.data.items).map((s) => (
                  <label className="list-row static" key={s.id}>
                    <input type="checkbox" disabled={s.joined} checked={s.joined || picked.includes(s.id)}
                      onChange={(e) => setPicked((v) => e.target.checked ? [...v, s.id] : v.filter((x) => x !== s.id))} />
                    <span className="grow"><strong>{s.real_name}</strong><small>{[s.student_no, s.username, s.department].filter(Boolean).join(" · ")}</small></span>
                    {s.joined && <Badge>已在班级</Badge>}
                  </label>
                ))}
              </div> : <Empty compact title="没有找到学生" />}
            </State>
            <div className="muted small">已选择 {picked.length} 名学生</div>
          </> : mode === "single" ? <>
            <Field label="用户名" required><input className="input" required value={single.username} onChange={(e) => setSingle({ ...single, username: e.target.value })} placeholder="学生登录用户名" /></Field>
            <div className="form-grid">
              <Field label="姓名"><input className="input" value={single.real_name} onChange={(e) => setSingle({ ...single, real_name: e.target.value })} /></Field>
              <Field label="学号"><input className="input" value={single.student_no} onChange={(e) => setSingle({ ...single, student_no: e.target.value })} /></Field>
            </div>
          </> : <>
            <Field label="学生名单" hint={`每行一名学生，依次填写用户名、姓名、学号，用逗号或空格分隔。当前共 ${parsed.length} 名。`}>
              <textarea className="textarea" rows={8} value={bulk} onChange={(e) => setBulk(e.target.value)} placeholder={"2026001 张明 2026001\n2026002 李华 2026002"} />
            </Field>
          </>}
          <div className="inline-note">已有账号会直接加入班级；不存在的用户名将创建学生账号，初始密码为 student123。</div>
          <div className="form-footer"><button type="button" className="btn" onClick={onClose}>取消</button><Button type="submit" className="btn-primary" loading={busy}>添加学生</Button></div>
        </form>
      )}
    </Modal>
  );
}

function StudentDetail({ classId, student, onClose }: { classId: string; student: any; onClose: () => void }) {
  const { navigate } = useApp();
  const q = useData("classes.student", { class_id: classId, user_id: student.id || student.user_id });
  const d = q.data || {};
  const s = { ...student, ...(d.student || d.user || {}) };
  const summary = d.summary || d.stats || {};
  const homework = arr(d.homework || d.submissions);
  const assessments = arr(d.assessments || d.attempts);
  const courses = arr(d.courses);
  const wrong = arr(d.wrong || d.wrong_questions);
  const activity = arr(d.activity);
  const knowledge = arr(d.knowledge || d.weak);

  return (
    <Modal title="学生学习情况" onClose={onClose} size="lg">
      <State q={q}>
        <div className="col gap-lg">
          <div className="profile-line">
            <Avatar name={s.real_name} size={52} />
            <div className="grow"><h3>{s.real_name}</h3><p className="muted">{[s.student_no && `学号 ${s.student_no}`, s.username, s.department].filter(Boolean).join(" · ")}</p></div>
          </div>
          <div className="grid-3">
            <Stat label="已提交作业" value={`${num(summary.homework_submitted ?? s.homework_submitted)}/${num(summary.homework_total ?? s.homework_total)}`} />
            <Stat label="平均成绩" value={fmt(summary.avg_score ?? s.avg_score)} unit="分" />
            <Stat label="待复习错题" value={num(summary.wrong_count ?? d.wrong_count ?? s.wrong_count ?? wrong.length)} unit="道" />
          </div>
          {courses.length > 0 && (
            <div>
              <h3 className="subheading">课程进度</h3>
              <div className="col gap-sm">
                {courses.map((c, i) => (
                  <div className="metric-row" key={c.id || c.course_id || i}>
                    <span>{c.name || c.course_name}</span>
                    <Progress value={c.progress ?? c.mastery ?? 0} label />
                  </div>
                ))}
              </div>
            </div>
          )}
          <div>
            <h3 className="subheading">作业记录</h3>
            {homework.length ? (
              <div className="table-wrap bordered-table">
                <table className="table">
                  <thead><tr><th>作业</th><th>状态</th><th>成绩</th><th>提交时间</th></tr></thead>
                  <tbody>{homework.map((h, i) => {
                    const sub = h.submission || h;
                    const hid = h.homework_id || h.id;
                    return (
                      <tr key={h.id || i}>
                        <td><button className="text-btn dark" onClick={() => { onClose(); navigate("homework", { id: hid, course: h.course_id }); }}>{h.title || h.homework_title || "作业"}</button></td>
                        <td><Status value={h.submission !== undefined ? h.submission?.status || "missing" : h.status || "missing"} /></td>
                        <td>{fmt(sub.score)}</td>
                        <td className="muted">{formatDate(sub.submitted_at)}</td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              </div>
            ) : <p className="muted small">暂无作业记录</p>}
          </div>
          <div>
            <h3 className="subheading">测评记录</h3>
            {assessments.length ? (
              <div className="table-wrap bordered-table">
                <table className="table">
                  <thead><tr><th>测评</th><th>类型</th><th>状态</th><th>成绩</th></tr></thead>
                  <tbody>{assessments.map((a, i) => {
                    const at = a.attempt || a;
                    return (
                      <tr key={a.id || i}>
                        <td>{a.title || a.assessment_title || "测评"}</td>
                        <td>{kindLabels[a.kind] || "—"}</td>
                        <td><Status value={a.attempt !== undefined ? a.attempt?.status || "missing" : a.status || "missing"} /></td>
                        <td>{fmt(at.score)}</td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              </div>
            ) : <p className="muted small">暂无测评记录</p>}
          </div>
          {knowledge.length > 0 && (
            <div>
              <h3 className="subheading">知识点掌握情况</h3>
              <div className="col gap-sm">
                {knowledge.slice(0, 8).map((k, i) => (
                  <div className="metric-row" key={i}><span>{textOf(k.kp || k)}</span><Progress value={k.mastery} label /></div>
                ))}
              </div>
            </div>
          )}
          {activity.length > 0 && (
            <div>
              <h3 className="subheading">最近学习动态</h3>
              <div className="timeline">
                {activity.slice(0, 8).map((a, i) => {
                  const t = activityText(a);
                  return <div className="timeline-item" key={a.id || i}><span className="timeline-dot" /><div className="grow">{t.title}{t.detail && <span className="muted"> · {t.detail}</span>}</div><time>{relativeTime(a.created_at)}</time></div>;
                })}
              </div>
            </div>
          )}
        </div>
      </State>
    </Modal>
  );
}

function ClassDetail({ id }: { id: string }) {
  const { staff, user, navigate, refreshSession, params, setParams } = useApp();
  const q = useData("classes.get", { class_id: id });
  const [tab, setTab] = useState(params.tab || "students");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [student, setStudent] = useState<any>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [transfer, setTransfer] = useState<string[] | null>(null);
  const [rejecting, setRejecting] = useState<string[] | null>(null);
  const { busy, run, confirm } = useActions();

  if (!q.data) return <State q={q}>{null}</State>;
  const d = q.data;
  const cl = d.class;
  const students = arr(d.students);
  const pending = [...students.filter((s) => s.status === "pending"), ...arr(d.pending).filter((p) => !students.some((s) => s.id === p.id))];
  const active = students.filter((s) => s.status !== "pending" && s.status !== "rejected");
  const owns = staff && (user.role === "admin" || cl.owner_id === user.id);
  const canManage = owns && !cl.archived;
  const filtered = active.filter((s) => `${s.real_name} ${s.username} ${s.student_no || ""}`.toLowerCase().includes(query.toLowerCase()));
  const courses = arr(d.courses).length ? arr(d.courses) : arr(cl.courses);
  const homework = arr(d.homework);
  const assessments = arr(d.assessments);
  const scores = active.map((s) => s.avg_score).filter((s) => s != null).map(Number);
  const avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;

  const copy = async () => {
    try { await copyText(cl.invite_code); toast("邀请码已复制"); } catch (e) { toastError(e); }
  };

  const tabs = staff
    ? [
        { value: "students", label: "学生名单", count: active.length },
        { value: "pending", label: "待审核", count: pending.length },
        { value: "courses", label: "开设课程", count: courses.length },
        { value: "tasks", label: "班级任务", count: homework.length + assessments.length },
      ]
    : [
        { value: "students", label: "班级概况" },
        { value: "courses", label: "开设课程", count: courses.length },
        { value: "tasks", label: "班级任务", count: homework.length + assessments.length },
      ];

  return (
    <div className="page">
      <PageHeader
        back={{ label: "返回班级列表", onClick: () => navigate("classes") }}
        title={cl.name}
        description={[cl.grade && (/^\d+$/.test(cl.grade) ? `${cl.grade} 级` : cl.grade), cl.major, cl.term, cl.owner_name && `负责人 ${cl.owner_name}`].filter(Boolean).join(" · ")}
        actions={<>
          {staff && <button className="btn" onClick={() => navigate("analytics", { class: id })}><ChartNoAxesCombined size={16} />班级学情</button>}
          {owns && <button className="btn" disabled={busy} onClick={async () => {
            if (cl.archived) {
              if (await run("classes.restore", { class_id: id }, "班级已恢复")) await refreshSession();
            } else if (await confirm({ title: "归档班级", message: `归档「${cl.name}」后，班级将停止接收新成员，学生仍保留已有课程的学习权限。`, confirmText: "归档", danger: false })) {
              if (await run("classes.archive", { class_id: id }, "班级已归档")) await refreshSession();
            }
          }}><Archive size={15} />{cl.archived ? "恢复班级" : "归档班级"}</button>}
          {canManage && <>
            <button className="btn" onClick={() => setEditing(true)}><Pencil size={15} />编辑班级</button>
            <button className="btn btn-primary" onClick={() => setAdding(true)}><UserPlus size={16} />添加学生</button>
          </>}
          {!staff && <button className="btn" onClick={async () => {
            if (await confirm({ title: "退出班级", message: `退出「${cl.name}」后，将无法继续访问该班级的课程。`, confirmText: "退出班级" })) {
              if (await run("classes.leave", { class_id: id }, "已退出班级")) {
                await refreshSession();
                navigate("classes");
              }
            }
          }}><LogOut size={15} />退出班级</button>}
        </>}
      />

      <div className={cx("class-overview", !staff && "no-invite")}>
        <div className="card class-description">
          <h3>班级简介</h3>
          <p>{cl.description || "暂无班级简介。"}</p>
          <div className="row wrap class-facts">
            <span><Users size={15} />{num(cl.student_count, active.length)}{Number(cl.capacity) ? ` / ${cl.capacity}` : ""} 名学生</span>
            {!!cl.archived && <Badge>已归档</Badge>}
            <span><BookOpen size={15} />{courses.length} 门课程</span>
            {staff && <span><GraduationCap size={15} />平均成绩 {avg == null ? "—" : fmt(avg)}</span>}
            {staff && <Badge tone={cl.require_approval ? "amber" : "green"}>{cl.require_approval ? "加入需审核" : "可直接加入"}</Badge>}
          </div>
        </div>
        {staff && cl.invite_code && (
          <div className="card invite-card">
            <span className="muted small">班级邀请码</span>
            <div className="row">
              <strong>{cl.invite_code}</strong>
              <button className="icon-btn" onClick={copy} aria-label="复制邀请码" title="复制邀请码"><Copy size={17} /></button>
            </div>
            {canManage && <button className="text-btn" disabled={busy} onClick={async () => {
              if (await confirm({ title: "重新生成邀请码", message: "原邀请码将立即失效，已加入班级的学生不受影响。", confirmText: "重新生成", danger: false }))
                await run("classes.regenerateCode", { class_id: id }, "邀请码已更新");
            }}><RefreshCw size={13} />重新生成</button>}
          </div>
        )}
      </div>

      <Tabs className="page-tabs" value={tab} onChange={(v) => { setTab(v); if (params.tab) setParams({ tab: null }, true); }} items={tabs} />

      {tab === "students" && (
        staff ? (
          <div className="card">
            <div className="card-toolbar">
              <SearchInput value={query} onChange={setQuery} placeholder="搜索姓名、用户名或学号" />
              <span className="muted small">共 {filtered.length} 名学生</span>
            </div>
            {canManage && selected.length > 0 && <div className="mgmt-batch">
              <span>已选 {selected.length} 名学生</span><span className="grow" />
              <button className="btn btn-sm" onClick={() => setTransfer(selected)}><ArrowRightLeft size={14} />批量转班</button>
              <button className="btn btn-sm" disabled={busy} onClick={async () => {
                if (await confirm({ title: "批量移出班级", message: `确定将选中的 ${selected.length} 名学生移出「${cl.name}」吗？`, confirmText: "移出" })) {
                  if (await run("classes.removeStudent", { class_id: id, user_ids: selected }, "学生已移出班级")) setSelected([]);
                }
              }}><UserMinus size={14} />批量移出</button>
            </div>}
            {filtered.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr>
                    {canManage && <th style={{ width: 36 }}><input type="checkbox" aria-label="全选学生" checked={filtered.length > 0 && filtered.every((s) => selected.includes(s.id))}
                      onChange={(e) => setSelected(e.target.checked ? filtered.map((s) => s.id) : [])} /></th>}
                    <th>学生</th><th>学号</th><th>作业完成情况</th><th>平均成绩</th><th className="align-right">操作</th></tr></thead>
                  <tbody>
                    {filtered.map((s) => (
                      <tr key={s.id || s.user_id} className="clickable" onClick={() => setStudent({ ...s, id: s.id || s.user_id })}>
                        {canManage && <td onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`选择${s.real_name}`} checked={selected.includes(s.id)}
                          onChange={(e) => setSelected((v) => e.target.checked ? [...v, s.id] : v.filter((x) => x !== s.id))} /></td>}
                        <td><div className="row"><Avatar name={s.real_name} size={32} /><div><strong>{s.real_name}</strong><div className="muted small">{s.username}</div></div></div></td>
                        <td>{s.student_no || "—"}</td>
                        <td><div className="table-progress"><Progress value={num(s.homework_total) ? num(s.homework_submitted) / num(s.homework_total) * 100 : 0} /><span>{num(s.homework_submitted)}/{num(s.homework_total)}</span></div></td>
                        <td><strong>{fmt(s.avg_score)}</strong></td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <div className="row end gap-xs">
                            <button className="btn btn-sm btn-ghost" onClick={() => setStudent({ ...s, id: s.id || s.user_id })}>查看学情</button>
                            {canManage && <button className="icon-btn" title="转班" aria-label="转班" onClick={() => setTransfer([s.id])}><ArrowRightLeft size={16} /></button>}
                            {canManage && <button className="icon-btn" title="移出班级" aria-label="移出班级" onClick={async () => {
                              if (await confirm({ title: "移出班级", message: `确定将 ${s.real_name} 移出「${cl.name}」吗？`, confirmText: "移出" }))
                                await run("classes.removeStudent", { class_id: id, user_id: s.id || s.user_id }, "学生已移出班级");
                            }}><UserMinus size={16} /></button>}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <Empty icon={<Users size={25} />} title={query ? "没有找到学生" : "班级中还没有学生"} description={query ? "请更换搜索关键词。" : "添加学生，或将邀请码分享给学生。"} action={!query && canManage && <button className="btn btn-primary" onClick={() => setAdding(true)}><UserPlus size={15} />添加学生</button>} />}
          </div>
        ) : (
          <div className="grid-2">
            <Section title="我的学习情况">
              {active.length ? active.map((s) => (
                <div className="col gap-lg" key={s.id || s.user_id}>
                  <div className="profile-line"><Avatar name={s.real_name || user.real_name} size={44} /><div><h3>{s.real_name || user.real_name}</h3><p className="muted small">{s.student_no || user.student_no}</p></div></div>
                  <div className="metric-row"><span>作业完成</span><Progress value={num(s.homework_total) ? num(s.homework_submitted) / num(s.homework_total) * 100 : 0} label /></div>
                  <div className="row between"><span className="muted">已提交作业</span><strong>{num(s.homework_submitted)} / {num(s.homework_total)}</strong></div>
                  <div className="row between"><span className="muted">平均成绩</span><strong>{fmt(s.avg_score)}</strong></div>
                </div>
              )) : <Empty compact title="已加入班级" description="进入课程开始学习。" />}
            </Section>
            <Section title="开设课程">
              <CourseLinks courses={courses} />
            </Section>
          </div>
        )
      )}

      {tab === "pending" && (
        <div className="card">
          {canManage && pending.length > 1 && <div className="card-toolbar">
            <span className="grow muted small">共 {pending.length} 条待审核申请</span>
            <button className="btn btn-sm" onClick={() => setRejecting(pending.map((s) => s.id))}>全部拒绝</button>
            <Button className="btn-sm btn-primary" disabled={busy} onClick={() => void run("classes.approve", { class_id: id, user_ids: pending.map((s) => s.id), approve: true }, "已批准全部申请")}>全部批准</Button>
          </div>}
          {pending.length ? <div className="list padded-list">
            {pending.map((s) => (
              <div className="list-row static" key={s.id || s.user_id}>
                <Avatar name={s.real_name} size={36} />
                <div className="grow"><strong>{s.real_name}</strong><small>{[s.username, s.student_no, s.joined_at && `申请于 ${formatDate(s.joined_at)}`].filter(Boolean).join(" · ")}</small></div>
                {canManage && <div className="row">
                  <Button className="btn-sm" disabled={busy} onClick={() => setRejecting([s.id || s.user_id])}><X size={14} />拒绝</Button>
                  <Button className="btn-sm btn-primary" disabled={busy} onClick={() => void run("classes.approve", { class_id: id, user_id: s.id || s.user_id, approve: true }, "已批准加入")}><Check size={14} />批准</Button>
                </div>}
              </div>
            ))}
          </div> : <Empty icon={<Check size={25} />} title="没有待审核的申请" />}
        </div>
      )}

      {tab === "courses" && <div className="card section"><CourseLinks courses={courses} /></div>}

      {tab === "tasks" && (
        <div className="col gap-lg">
          <Section title="作业">
            {homework.length ? <div className="list">{homework.map((h) => (
              <button className="list-row" key={h.id} onClick={() => navigate("homework", { id: h.id, course: h.course_id })}>
                <span className="list-icon tone-blue"><ClipboardList size={17} /></span>
                <span className="grow"><strong>{h.title}</strong><small>{h.course_name} · {h.due_at ? `截止 ${formatDate(h.due_at)}` : "无截止时间"}</small></span>
                <Status value={staff ? h.status : h.submission?.status || "missing"} />
              </button>
            ))}</div> : <Empty compact title="暂无作业" />}
          </Section>
          <Section title="测评">
            {assessments.length ? <div className="list">{assessments.map((a) => (
              <button className="list-row" key={a.id} onClick={() => navigate("assessment", { id: a.id, kind: a.kind, course: a.course_id })}>
                <span className="list-icon tone-purple"><GraduationCap size={17} /></span>
                <span className="grow"><strong>{a.title}</strong><small>{a.course_name} · {kindLabels[a.kind]}</small></span>
                <Status value={staff ? a.status : a.attempt?.status || "missing"} />
              </button>
            ))}</div> : <Empty compact title="暂无测评" />}
          </Section>
        </div>
      )}

      {owns && (
        <div className="danger-zone">
          <button className="text-btn danger-text" onClick={async () => {
            if (await confirm({ title: "删除班级", message: `确定删除「${cl.name}」吗？班级成员将失去通过该班级获得的课程访问权限。`, confirmText: "删除班级" })) {
              if (await run("classes.delete", { class_id: id }, "班级已删除")) {
                await refreshSession();
                navigate("classes");
              }
            }
          }}><Trash2 size={14} />删除班级</button>
        </div>
      )}

      {editing && <ClassEditor item={{ ...cl, courses }} onClose={() => setEditing(false)} />}
      {adding && <AddStudents classId={id} onClose={() => setAdding(false)} />}
      {student && <StudentDetail classId={id} student={student} onClose={() => setStudent(null)} />}
      {rejecting && <ReasonModal title="拒绝入班申请" description={`共 ${rejecting.length} 条申请，拒绝原因将通知学生。`}
        action="classes.approve" params={{ class_id: id, user_ids: rejecting, approve: false }}
        label="拒绝原因" confirmText="拒绝申请" onClose={() => setRejecting(null)} />}
      {transfer && <TransferStudents classId={id} userIds={transfer} onClose={() => setTransfer(null)} onDone={() => setSelected([])} />}
    </div>
  );
}

function TransferStudents({ classId, userIds, onClose, onDone }: { classId: string; userIds: string[]; onClose: () => void; onDone: () => void }) {
  const { classes, user, refreshSession } = useApp();
  const [target, setTarget] = useState("");
  const { busy, run } = useActions();
  const options = classes.filter((c) => c.id !== classId && !c.archived && (user.role === "admin" || c.owner_id === user.id));
  return (
    <Modal title="学生转班" description={`将 ${userIds.length} 名学生转入其他班级。共同开设的课程会保留。`} onClose={onClose} size="sm">
      <div className="form-stack">
        <Field label="目标班级" required>
          <select className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">请选择班级</option>
            {options.map((c) => <option key={c.id} value={c.id}>{c.name}（{num(c.student_count)}{Number(c.capacity) ? `/${c.capacity}` : ""} 人）</option>)}
          </select>
        </Field>
        {!options.length && <div className="inline-note">暂无可转入的其他班级。</div>}
        <div className="form-footer"><button className="btn" onClick={onClose}>取消</button>
          <Button className="btn-primary" loading={busy} disabled={!target} onClick={async () => {
            if (await run("enrollment.transfer", { class_id: classId, target_class_id: target, user_ids: userIds }, "转班已完成")) {
              onDone(); await refreshSession(); onClose();
            }
          }}>确认转班</Button>
        </div>
      </div>
    </Modal>
  );
}

function CourseLinks({ courses }: { courses: any[] }) {
  const { navigate } = useApp();
  if (!courses.length) return <Empty compact icon={<BookOpen size={22} />} title="暂未开设课程" />;
  return (
    <div className="list">
      {courses.map((c) => (
        <button className="list-row" key={c.id} onClick={() => navigate("course", { id: c.id })}>
          <span className="list-icon tone-blue"><BookOpen size={17} /></span>
          <span className="grow"><strong>{c.name}</strong>{c.teacher_name && <small>{c.teacher_name}</small>}</span>
          <ArrowRight size={15} className="muted" />
        </button>
      ))}
    </div>
  );
}

export default function Classes() {
  const { params, staff, navigate, refreshSession } = useApp();
  const q = useData(params.id ? null : "classes.list");
  const [create, setCreate] = useState(false);
  const [join, setJoin] = useState(false);
  const [archived, setArchived] = useState(false);
  const [query, setQuery] = useState("");
  const archivedData = useData(!params.id && staff && archived ? "enrollment.archived" : null);
  const mine = useData(!params.id && !staff ? "enrollment.mine" : null, { page_size: 1 });
  const { busy, run, confirm } = useActions();

  if (params.id) return <ClassDetail id={params.id} />;
  const list = arr(q.data).filter((c) => `${c.name} ${c.major || ""} ${c.grade || ""}`.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="page">
      <PageHeader
        title={staff ? "班级管理" : "我的班级"}
        description={staff ? "管理班级成员，了解每位学生的学习情况。" : "查看所在班级，或使用邀请码加入新的班级。"}
        actions={staff
          ? <>
            <button className="btn" onClick={() => setArchived(true)}><Archive size={16} />已归档班级</button>
            <button className="btn btn-primary" onClick={() => setCreate(true)}><Plus size={16} />创建班级</button>
          </>
          : <button className="btn btn-primary" onClick={() => setJoin(true)}><UserPlus size={16} />加入班级</button>}
      />
      {!staff && arr(mine.data?.classes).some((c) => c.status === "pending" || c.status === "rejected") && (
        <Section title="入班申请">
          <div className="card list">
            {arr(mine.data?.classes).filter((c) => c.status === "pending" || c.status === "rejected").map((c) => (
              <div className="list-row static" key={c.id}>
                <span className="grow"><strong>{c.name}</strong><small>{c.status === "rejected" ? `拒绝原因：${c.reject_reason || "未说明"}` : `等待 ${c.owner_name || "教师"} 审核`}</small></span>
                <EnrollmentBadge status={c.status} />
                <button className="btn btn-sm" disabled={busy} onClick={async () => {
                  if (c.status === "pending" && !await confirm({ title: "取消入班申请", message: `确定取消加入「${c.name}」的申请吗？`, confirmText: "取消申请" })) return;
                  if (await run("classes.leave", { class_id: c.id }, "已处理")) await refreshSession();
                }}>{c.status === "pending" ? "取消申请" : "移除记录"}</button>
              </div>
            ))}
          </div>
        </Section>
      )}
      <div className="toolbar">
        <SearchInput value={query} onChange={setQuery} placeholder="搜索班级名称或专业" />
        <span className="muted small">共 {list.length} 个班级</span>
      </div>
      <State q={q}>
        {list.length ? (
          <div className="grid-3">
            {list.map((c) => (
              <div className="card class-card" key={c.id}>
                <button className="class-card-main" onClick={() => navigate("classes", { id: c.id })}>
                  <div className="row between">
                    <span className="list-icon tone-blue large"><Users size={22} /></span>
                    {staff && num(c.pending_count) > 0 && <Badge tone="amber">{c.pending_count} 人待审核</Badge>}
                  </div>
                  <h3>{c.name}</h3>
                  <p className="muted small">{[c.grade && (/^\d+$/.test(c.grade) ? `${c.grade} 级` : c.grade), c.major, c.term].filter(Boolean).join(" · ") || c.owner_name}</p>
                  <div className="row wrap gap-sm class-course-chips">
                    {arr(c.courses).slice(0, 3).map((co) => <span className="chip" key={co.id}>{co.name}</span>)}
                    {arr(c.courses).length > 3 && <span className="chip">+{arr(c.courses).length - 3}</span>}
                    {!arr(c.courses).length && <span className="muted small">暂未开设课程</span>}
                  </div>
                </button>
                <div className="class-card-footer">
                  <span><Users size={14} />{num(c.student_count)}{Number(c.capacity) ? ` / ${c.capacity}` : ""} 名学生</span>
                  {staff && c.invite_code ? (
                    <button className="text-btn" onClick={async () => {
                      try { await copyText(c.invite_code); toast("邀请码已复制"); } catch (e) { toastError(e); }
                    }}>邀请码 <b>{c.invite_code}</b><Copy size={13} /></button>
                  ) : <button className="text-btn" onClick={() => navigate("classes", { id: c.id })}>进入班级<ArrowRight size={14} /></button>}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="card"><Empty icon={<Users size={26} />} title={query ? "没有找到班级" : "暂无班级"} description={staff ? "创建班级并邀请学生加入。" : "向教师获取邀请码，加入班级开始学习。"} action={!query && <button className="btn btn-primary" onClick={() => staff ? setCreate(true) : setJoin(true)}>{staff ? "创建班级" : "加入班级"}</button>} /></div>
        )}
      </State>
      {create && <ClassEditor onClose={() => setCreate(false)} />}
      {join && <JoinClass onClose={() => setJoin(false)} />}
      {archived && <Modal title="已归档班级" onClose={() => setArchived(false)}>
        <State q={archivedData}>
          {arr(archivedData.data?.classes).length ? <div className="list">
            {arr(archivedData.data.classes).map((c) => (
              <div className="list-row static" key={c.id}>
                <span className="list-icon tone-blue"><Archive size={17} /></span>
                <span className="grow"><strong>{c.name}</strong><small>{[c.term, c.owner_name, `${num(c.student_count)} 名学生`].filter(Boolean).join(" · ")}</small></span>
                <button className="btn btn-sm" onClick={() => navigate("classes", { id: c.id })}>查看</button>
                {c.can_manage && <Button className="btn-sm" disabled={busy} onClick={async () => {
                  if (await run("classes.restore", { class_id: c.id }, "班级已恢复")) await refreshSession();
                }}>恢复班级</Button>}
              </div>
            ))}
          </div> : <Empty title="没有已归档的班级" />}
        </State>
      </Modal>}
    </div>
  );
}
