"use client";

import { useEffect, useState } from "react";
import { BookOpen, Clock, History, RefreshCw } from "lucide-react";
import {
  arr, Avatar, Badge, Button, courseColor, Empty, Field, Modal, PageHeader,
  SearchInput, State, Tabs, useActions, useData, useDebounced,
} from "../shared/ui";
import { useApp } from "./context";
import { classOptionLabel, EnrollmentBadge, fullDate, Pager, ReasonModal } from "./management-ui";

type ReasonState = {
  title: string; description?: string; action: string; params: Record<string, any>;
  required?: boolean; label?: string; confirmText?: string;
};

export default function Enrollment() {
  const { user, staff, admin, params, refreshSession } = useApp();
  const restricted = !!user.status && user.status !== "active";
  const initialCourse = params.course || params.course_id || "";
  const defaultTab = params.tab || (restricted ? "mine" : staff && initialCourse ? "review" : staff ? "review" : "catalog");
  const [tab, setTab] = useState(defaultTab);
  const [reason, setReason] = useState<ReasonState | null>(null);
  const [history, setHistory] = useState<any>(null);
  const pending = useData(staff && !restricted ? "enrollment.reviewList" : null, { status: "pending", page_size: 1 });

  useEffect(() => {
    if (params.tab) setTab(params.tab);
  }, [params.tab]);

  useEffect(() => {
    if (!restricted) return;
    const timer = setInterval(() => { void refreshSession(); }, 15000);
    return () => clearInterval(timer);
  }, [restricted, refreshSession]);

  const tabs = [
    ...(staff && !restricted ? [{ value: "review", label: "申请审核", count: pending.data?.counts?.pending || 0 }] : []),
    { value: "catalog", label: "课程目录" },
    ...(!admin ? [{ value: "mine", label: "我的申请与课程" }] : []),
    ...(staff && !restricted ? [{ value: "members", label: "课程成员" }] : []),
  ];
  const current = tabs.some((t) => t.value === tab) ? tab : "catalog";

  return (
    <div className="page">
      <PageHeader
        title={staff && !restricted ? "课程审核与选课" : "选课与申请"}
        description={admin ? "审核教师授课申请和学生选课申请，管理课程成员。" : user.role === "teacher" && !restricted ? "审核学生选课申请，申请新的授课课程。" : "浏览课程目录，提交申请并查看审核进度。"}
        actions={<button className="btn" onClick={() => void refreshSession()}><RefreshCw size={15} />刷新状态</button>}
      />
      {restricted && (
        <div className="mgmt-banner">
          <Clock size={20} />
          <div>
            <strong>{user.status === "rejected" ? "你的申请未通过审核" : "账号正在等待审核"}</strong>
            <p>{user.role === "teacher" ? "管理员审核通过后，你将获得相应课程的教学权限。" : "任课教师或管理员审核通过后，你即可进入课程学习。"}你可以在这里查看进度、取消申请或重新申请。</p>
          </div>
        </div>
      )}
      <Tabs className="page-tabs" value={current} onChange={setTab} items={tabs} />
      {current === "catalog" && <Catalog initialCourse={initialCourse} />}
      {current === "mine" && <Mine onReason={setReason} onHistory={setHistory} />}
      {current === "review" && <Reviews key={initialCourse} initialCourse={initialCourse} onReason={setReason} onHistory={setHistory} />}
      {current === "members" && <Members initialCourse={initialCourse} onReason={setReason} />}
      {reason && <ReasonModal {...reason} onClose={() => setReason(null)} onDone={refreshSession} />}
      {history && <HistoryModal item={history} onClose={() => setHistory(null)} />}
    </div>
  );
}

function Catalog({ initialCourse }: { initialCourse: string }) {
  const { user, admin, navigate, refreshSession } = useApp();
  const [query, setQuery] = useState("");
  const debounced = useDebounced(query);
  const [department, setDepartment] = useState("");
  const [term, setTerm] = useState("");
  const [type, setType] = useState("");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState("");
  const [page, setPage] = useState(1);
  const [onlyCourse, setOnlyCourse] = useState(initialCourse);
  const [applying, setApplying] = useState<any>(null);
  const [detail, setDetail] = useState<any>(null);
  const { busy, run, confirm } = useActions();

  useEffect(() => { setOnlyCourse(initialCourse); setPage(1); }, [initialCourse]);
  useEffect(() => { setPage(1); }, [debounced, department, term, type, status, sort]);

  const q = useData("enrollment.catalog", {
    query: debounced, department, term, course_type: type, status, sort, page, page_size: 9,
    ...(onlyCourse ? { course_id: onlyCourse } : {}),
  });
  const list = arr(q.data?.items);

  return (
    <div className="mgmt-stack">
      <div className="card mgmt-filters">
        <SearchInput value={query} onChange={setQuery} placeholder="搜索课程、教师或院系" />
        <select className="select" aria-label="开课院系" value={department} onChange={(e) => setDepartment(e.target.value)}>
          <option value="">全部院系</option>{arr(q.data?.filters?.departments).map((d) => <option key={d}>{d}</option>)}
        </select>
        <select className="select" aria-label="开课学期" value={term} onChange={(e) => setTerm(e.target.value)}>
          <option value="">全部学期</option>{arr(q.data?.filters?.terms).map((d) => <option key={d}>{d}</option>)}
        </select>
        <select className="select" aria-label="课程性质" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">全部性质</option><option value="required">必修课</option><option value="elective">选修课</option>
        </select>
        {!admin && <select className="select" aria-label="申请状态" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">全部状态</option><option value="available">可申请</option><option value="pending">待审核</option>
          <option value="approved">已加入</option><option value="rejected">已拒绝</option>
        </select>}
        <select className="select" aria-label="排序" value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="">默认排序</option><option value="name">按名称排序</option><option value="recent">最近开设</option><option value="credits">按学分排序</option>
        </select>
      </div>
      {onlyCourse && <div className="row"><Badge tone="blue">当前仅显示所选课程</Badge><button className="text-btn" onClick={() => setOnlyCourse("")}>显示全部课程</button></div>}
      <State q={q}>
        {list.length ? <div className="mgmt-grid">
          {list.map((c) => (
            <article className="card mgmt-course" key={c.id} style={{ "--mgmt-color": courseColor(c) } as React.CSSProperties}>
              <div className="row between">
                <span className="muted small">{c.code || c.department || "课程"}</span>
                {!admin && c.membership_status !== "none" && <EnrollmentBadge status={c.membership_status} />}
              </div>
              <h3>{c.name}</h3>
              <p>{c.description || "暂无课程简介"}</p>
              <div className="mgmt-meta">
                <span>{c.teacher_name || "待分配教师"}</span>
                {c.department && <span>{c.department}</span>}
                {c.term && <span>{c.term}</span>}
                {c.credits != null && <span>{c.credits} 学分</span>}
                {c.hours ? <span>{c.hours} 学时</span> : null}
                {c.course_type && <span>{c.course_type === "required" ? "必修课" : "选修课"}</span>}
              </div>
              {c.reject_reason && <div className="mgmt-note danger">拒绝原因：{c.reject_reason}</div>}
              <div className="mgmt-course-foot">
                <button className="text-btn" onClick={() => setDetail(c)}>课程介绍</button>
                {c.enrolled ? <button className="btn btn-sm" onClick={() => navigate("course", { id: c.id })}>进入课程</button> :
                  c.membership_status === "pending" ? <Button className="btn-sm" disabled={busy} onClick={async () => {
                    if (await confirm({ title: "取消申请", message: `确定取消《${c.name}》的申请吗？`, confirmText: "取消申请", danger: false }))
                      await run("enrollment.cancel", { course_id: c.id }, "申请已取消");
                  }}>取消申请</Button> :
                  admin ? null :
                  user.role === "student" && !c.enrollment_open ? <Button className="btn-sm" disabled>暂未开放</Button> :
                  <button className="btn btn-sm btn-primary" onClick={() => setApplying(c)}>
                    {["rejected", "cancelled", "withdrawn"].includes(c.membership_status) ? "重新申请" : user.role === "teacher" ? "申请授课" : "申请选课"}
                  </button>}
              </div>
            </article>
          ))}
        </div> : <div className="card"><Empty icon={<BookOpen size={25} />} title="没有找到课程" description="请调整搜索条件或筛选条件。" /></div>}
        <Pager data={q.data} onChange={setPage} />
      </State>
      {detail && <Modal title={detail.name} onClose={() => setDetail(null)} size="lg">
        <div className="mgmt-stack">
          <dl className="mgmt-details">
            <div><dt>授课教师</dt><dd>{arr(detail.teachers).join("、") || detail.teacher_name || "—"}</dd></div>
            <div><dt>开课院系</dt><dd>{detail.department || "—"}</dd></div>
            <div><dt>开课学期</dt><dd>{detail.term || "—"}</dd></div>
            <div><dt>学分 / 学时</dt><dd>{detail.credits ?? "—"} 学分 / {detail.hours || "—"} 学时</dd></div>
            <div><dt>上课时间与地点</dt><dd>{detail.schedule || "—"}</dd></div>
            <div><dt>参考教材</dt><dd>{detail.textbook || "—"}</dd></div>
          </dl>
          <div><h3 className="subheading">课程简介</h3><p style={{ whiteSpace: "pre-wrap" }}>{detail.description || "暂无课程简介"}</p></div>
          {detail.objectives && <div><h3 className="subheading">课程目标</h3><p style={{ whiteSpace: "pre-wrap" }}>{detail.objectives}</p></div>}
          <div><h3 className="subheading">教学班</h3>
            {arr(detail.classes).length ? <div className="col gap-sm">{arr(detail.classes).map((cl) => <div className="mgmt-note" key={cl.id}>{classOptionLabel(cl)}</div>)}</div> : <p className="muted">暂无教学班</p>}
          </div>
        </div>
      </Modal>}
      {applying && <ApplyModal course={applying} onClose={() => setApplying(null)} />}
    </div>
  );
}

function ApplyModal({ course, onClose }: { course: any; onClose: () => void }) {
  const { user, refreshSession } = useApp();
  const [classId, setClassId] = useState("");
  const [reason, setReason] = useState("");
  const { busy, run } = useActions();
  const teacher = user.role === "teacher";
  return (
    <Modal title={teacher ? "申请授课" : "申请选课"} description={course.name} onClose={onClose} size="sm">
      <form className="form-stack" onSubmit={async (e) => {
        e.preventDefault();
        if (await run("enrollment.apply", { course_id: course.id, class_id: classId || null, reason }, "申请已提交")) {
          await refreshSession();
          onClose();
        }
      }}>
        {course.reject_reason && <div className="mgmt-note danger">上次拒绝原因：{course.reject_reason}</div>}
        {arr(course.classes).length > 0 && <Field label="教学班" hint={teacher ? "可不指定班级，由管理员审核。" : "未选择班级时，审核教师会尽量为你分配班级。"}>
          <select className="select" value={classId} onChange={(e) => setClassId(e.target.value)}>
            <option value="">{teacher ? "不指定班级" : "由教师分配班级"}</option>
            {arr(course.classes).map((c) => <option key={c.id} value={c.id} disabled={!teacher && c.full}>{classOptionLabel(c)}</option>)}
          </select>
        </Field>}
        <Field label="申请说明"><textarea className="textarea" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="选填" /></Field>
        <div className="form-footer"><button type="button" className="btn" onClick={onClose}>取消</button><Button type="submit" className="btn-primary" loading={busy}>提交申请</Button></div>
      </form>
    </Modal>
  );
}

function Mine({ onReason, onHistory }: { onReason: (r: ReasonState) => void; onHistory: (r: any) => void }) {
  const { user, navigate, refreshSession } = useApp();
  const [status, setStatus] = useState("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const q = useData("enrollment.mine", { status, query, page, page_size: 10 });
  const { busy, run, confirm } = useActions();
  const counts = q.data?.counts || {};
  return (
    <div className="mgmt-stack">
      <div className="card">
        <div className="mgmt-filters">
          <Tabs value={status} onChange={(v) => { setStatus(v); setPage(1); }} items={[
            { value: "all", label: "全部", count: counts.all },
            { value: "pending", label: "待审核", count: counts.pending },
            { value: "approved", label: "已通过", count: counts.approved },
            { value: "rejected", label: "已拒绝", count: counts.rejected },
            { value: "cancelled", label: "已取消", count: counts.cancelled },
            { value: "withdrawn", label: "已退出", count: counts.withdrawn },
          ]} />
          <SearchInput value={query} onChange={(v) => { setQuery(v); setPage(1); }} placeholder="搜索课程" />
        </div>
        <State q={q}>
          {arr(q.data?.items).length ? <div className="mgmt-list">{arr(q.data.items).map((r) => (
            <div className="mgmt-item" key={r.id}>
              <div className="mgmt-item-main">
                <div className="row wrap gap-sm"><h3>{r.course_name}</h3><EnrollmentBadge status={r.status} />
                  <Badge>{r.role === "teacher" ? "授课" : "学习"}</Badge>{!!r.course_archived && <Badge>课程已归档</Badge>}</div>
                <div className="mgmt-meta">
                  {r.class_name && <span>班级：{r.class_name}</span>}
                  <span>申请时间：{fullDate(r.created_at)}</span>
                  {r.reviewed_at && <span>审核：{r.reviewer_name || "—"} · {fullDate(r.reviewed_at)}</span>}
                </div>
                {r.reason && <div className="muted small">申请说明：{r.reason}</div>}
                {r.reject_reason && <div className="mgmt-note danger">拒绝原因：{r.reject_reason}</div>}
              </div>
              <div className="mgmt-actions">
                <button className="btn btn-sm btn-ghost" onClick={() => onHistory(r)}><History size={14} />记录</button>
                {r.status === "pending" && <Button className="btn-sm" disabled={busy} onClick={async () => {
                  if (await confirm({ title: "取消申请", message: `确定取消《${r.course_name}》的申请吗？`, confirmText: "取消申请", danger: false }))
                    await run("enrollment.cancel", { course_id: r.course_id }, "申请已取消");
                }}>取消申请</Button>}
                {r.status === "approved" && !r.course_archived && <>
                  <button className="btn btn-sm btn-primary" onClick={() => navigate("course", { id: r.course_id })}>进入课程</button>
                  {!r.is_owner && <button className="btn btn-sm" onClick={() => onReason({
                    title: user.role === "teacher" ? "退出授课" : "退出课程",
                    description: `退出《${r.course_name}》后将无法继续访问该课程，学习记录会保留。`,
                    action: "enrollment.withdraw", params: { course_id: r.course_id }, required: false, label: "退出原因", confirmText: "退出课程",
                  })}>退出</button>}
                </>}
                {["rejected", "cancelled", "withdrawn"].includes(r.status) && !r.course_archived &&
                  <Reapply item={r} />}
              </div>
            </div>
          ))}</div> : <Empty title="暂无课程申请记录" />}
        </State>
      </div>
      <Pager data={q.data} onChange={setPage} />
      {arr(q.data?.classes).some((c) => c.status !== "active") && (
        <div className="card">
          <div className="mgmt-list">
            {arr(q.data.classes).filter((c) => c.status !== "active").map((c) => (
              <div className="mgmt-item" key={c.id}>
                <div className="mgmt-item-main">
                  <div className="row gap-sm"><h3>{c.name}</h3><EnrollmentBadge status={c.status} /></div>
                  <div className="mgmt-meta"><span>入班申请</span><span>{c.owner_name}</span><span>{fullDate(c.joined_at)}</span></div>
                  {c.reject_reason && <div className="mgmt-note danger">拒绝原因：{c.reject_reason}</div>}
                </div>
                <button className="btn btn-sm" onClick={async () => {
                  if (await run("classes.leave", { class_id: c.id }, "已取消入班申请")) await refreshSession();
                }}>{c.status === "pending" ? "取消申请" : "移除记录"}</button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Reapply({ item }: { item: any }) {
  const { busy, run } = useActions();
  const { refreshSession } = useApp();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  return <>
    <button className="btn btn-sm btn-primary" onClick={() => setOpen(true)}>重新申请</button>
    {open && <Modal title="重新申请" description={item.course_name} onClose={() => setOpen(false)} size="sm">
      <div className="form-stack">
        {item.reject_reason && <div className="mgmt-note danger">上次拒绝原因：{item.reject_reason}</div>}
        <Field label="申请说明"><textarea className="textarea" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div className="form-footer"><button className="btn" onClick={() => setOpen(false)}>取消</button>
          <Button className="btn-primary" loading={busy} onClick={async () => {
            if (await run("enrollment.apply", { course_id: item.course_id, class_id: item.class_id || null, reason }, "已重新提交申请")) {
              await refreshSession(); setOpen(false);
            }
          }}>提交申请</Button>
        </div>
      </div>
    </Modal>}
  </>;
}

function Reviews({ initialCourse, onReason, onHistory }: {
  initialCourse: string; onReason: (r: ReasonState) => void; onHistory: (r: any) => void;
}) {
  const { admin, refreshSession } = useApp();
  const [status, setStatus] = useState("pending");
  const [course, setCourse] = useState(initialCourse);
  const [role, setRole] = useState(admin ? "all" : "student");
  const [query, setQuery] = useState("");
  const debounced = useDebounced(query);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [approving, setApproving] = useState<any>(null);
  const q = useData("enrollment.reviewList", { status, course_id: course || undefined, role, query: debounced, page, page_size: 10 });
  const { busy, run } = useActions();
  const list = arr(q.data?.items);
  const selectable = list.filter((r) => r.status === "pending");
  const chosen = selectable.filter((r) => selected.includes(r.id));
  const counts = q.data?.counts || {};

  useEffect(() => { setPage(1); setSelected([]); }, [status, course, role, debounced]);
  useEffect(() => { setCourse(initialCourse); }, [initialCourse]);

  const payload = (rows: any[]) => rows.map((r) => ({ course_id: r.course_id, user_id: r.user_id, role: r.role }));
  async function approve(r: any) {
    if (r.role === "teacher") {
      if (await run("enrollment.review", { course_id: r.course_id, user_id: r.user_id, role: r.role, decision: "approve" }, "已通过申请"))
        await refreshSession();
    } else setApproving(r);
  }

  return (
    <div className="mgmt-stack">
      <div className="card">
        <div className="mgmt-filters">
          {admin && <Tabs value={role} onChange={setRole} items={[{ value: "all", label: "全部申请" }, { value: "teacher", label: "教师授课申请" }, { value: "student", label: "学生选课申请" }]} />}
          <SearchInput value={query} onChange={setQuery} placeholder="搜索姓名、学号、工号或课程" />
          <select className="select" aria-label="筛选课程" value={course} onChange={(e) => setCourse(e.target.value)}>
            <option value="">全部课程</option>{arr(q.data?.courses).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select className="select" aria-label="审核状态" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="pending">待审核（{counts.pending || 0}）</option><option value="approved">已通过（{counts.approved || 0}）</option>
            <option value="rejected">已拒绝（{counts.rejected || 0}）</option><option value="cancelled">已取消</option>
            <option value="withdrawn">已退出</option><option value="all">全部状态</option>
          </select>
        </div>
        {selectable.length > 0 && <div className="mgmt-batch">
          <label className="row gap-sm"><input type="checkbox" className="mgmt-check" checked={chosen.length === selectable.length}
            onChange={(e) => setSelected(e.target.checked ? selectable.map((r) => r.id) : [])} />全选本页待审核申请</label>
          <span className="muted small">已选 {chosen.length} 条</span>
          <span className="grow" />
          <Button className="btn-sm" disabled={!chosen.length || busy} onClick={() => onReason({
            title: `批量拒绝 ${chosen.length} 条申请`, action: "enrollment.batchReview",
            params: { items: payload(chosen), decision: "reject" }, label: "拒绝原因", confirmText: "拒绝",
          })}>批量拒绝</Button>
          <Button className="btn-sm btn-primary" disabled={!chosen.length || busy} onClick={async () => {
            if (await run("enrollment.batchReview", { items: payload(chosen), decision: "approve" }, "已批量通过申请")) {
              setSelected([]); await refreshSession();
            }
          }}>批量通过</Button>
        </div>}
        <State q={q}>
          {list.length ? <div className="mgmt-list">{list.map((r) => (
            <div className="mgmt-item" key={r.id}>
              {r.status === "pending" && <input type="checkbox" className="mgmt-check" style={{ marginTop: 12 }} aria-label={`选择${r.real_name}的申请`}
                checked={selected.includes(r.id)} onChange={(e) => setSelected((s) => e.target.checked ? [...s, r.id] : s.filter((x) => x !== r.id))} />}
              <div className="mgmt-item-main">
                <div className="row wrap gap-sm">
                  <Avatar name={r.real_name} size={32} />
                  <h3>{r.real_name}</h3><span className="muted small">{r.student_no || r.username}</span>
                  <Badge tone={r.role === "teacher" ? "blue" : "default"}>{r.role === "teacher" ? "申请授课" : "申请选课"}</Badge>
                  <strong>{r.course_name}</strong><EnrollmentBadge status={r.status} />
                </div>
                <div className="mgmt-meta">
                  {[r.department, r.role === "teacher" ? r.title : r.major, r.role === "student" && r.grade && `${r.grade} 级`,
                    r.role === "student" && r.student_category, r.role === "student" && r.administrative_class]
                    .filter(Boolean).map((v, i) => <span key={i}>{v}</span>)}
                  {r.phone && <span>{r.phone}</span>}{r.email && <span>{r.email}</span>}
                </div>
                <div className="mgmt-meta">
                  <span>申请时间：{fullDate(r.created_at)}</span>
                  <span>{r.class_name ? `班级：${r.class_name}` : r.role === "student" ? "未指定班级" : "未指定班级"}</span>
                  {r.reviewed_at && <span>审核人：{r.reviewer_name || "—"}</span>}
                </div>
                {r.reason && <div className="mgmt-note">申请说明：{r.reason}</div>}
                {r.reject_reason && <div className="mgmt-note danger">拒绝原因：{r.reject_reason}</div>}
              </div>
              <div className="mgmt-actions">
                <button className="btn btn-sm btn-ghost" onClick={() => onHistory(r)}>记录</button>
                {r.status === "pending" && <>
                  <button className="btn btn-sm" disabled={busy} onClick={() => onReason({
                    title: "拒绝申请", description: `${r.real_name} · ${r.course_name}`, action: "enrollment.review",
                    params: { course_id: r.course_id, user_id: r.user_id, role: r.role, decision: "reject" },
                    label: "拒绝原因", confirmText: "拒绝申请",
                  })}>拒绝</button>
                  <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void approve(r)}>通过</button>
                </>}
              </div>
            </div>
          ))}</div> : <Empty title={status === "pending" ? "没有待审核的申请" : "没有符合条件的记录"} />}
        </State>
      </div>
      <Pager data={q.data} onChange={(p) => { setPage(p); setSelected([]); }} />
      {approving && <ApproveModal item={approving} onClose={() => setApproving(null)} />}
    </div>
  );
}

function ApproveModal({ item, onClose }: { item: any; onClose: () => void }) {
  const [classId, setClassId] = useState(item.class_id || "");
  const { busy, run } = useActions();
  const { refreshSession } = useApp();
  return (
    <Modal title="通过选课申请" description={`${item.real_name} · ${item.course_name}`} onClose={onClose} size="sm">
      <div className="form-stack">
        <Field label="分配教学班" hint="分配到教学班后，学生可以接收该班级发布的作业和测评。">
          <select className="select" value={classId} onChange={(e) => setClassId(e.target.value)}>
            <option value="">自动分配合适的班级</option>
            {arr(item.classes).map((c) => <option key={c.id} value={c.id} disabled={c.full}>{classOptionLabel(c)}</option>)}
            <option value="__direct">不分配班级，直接加入课程</option>
          </select>
        </Field>
        <div className="form-footer"><button className="btn" onClick={onClose}>取消</button>
          <Button className="btn-primary" loading={busy} onClick={async () => {
            const params: any = { course_id: item.course_id, user_id: item.user_id, role: item.role, decision: "approve" };
            if (classId === "__direct") params.direct = true;
            else params.class_id = classId || null;
            if (await run("enrollment.review", params, "已通过申请")) { await refreshSession(); onClose(); }
          }}>确认通过</Button>
        </div>
      </div>
    </Modal>
  );
}

function Members({ initialCourse, onReason }: { initialCourse: string; onReason: (r: ReasonState) => void }) {
  const { courses, user, admin } = useApp();
  const [course, setCourse] = useState(initialCourse || courses[0]?.id || "");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [target, setTarget] = useState("");
  const q = useData(course ? "enrollment.members" : null, { course_id: course, query, page, page_size: 20 });
  const { busy, run } = useActions();
  useEffect(() => { if (initialCourse) setCourse(initialCourse); }, [initialCourse]);
  useEffect(() => { if (!course && courses.length) setCourse(courses[0].id); }, [course, courses]);
  useEffect(() => { setSelected([]); setPage(1); setTarget(""); }, [course, query]);

  if (!courses.length) return <div className="card"><Empty title="暂无可管理的课程" /></div>;
  return (
    <div className="mgmt-stack">
      <div className="card">
        <div className="mgmt-filters">
          <select className="select" aria-label="选择课程" value={course} onChange={(e) => setCourse(e.target.value)}>
            {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <SearchInput value={query} onChange={setQuery} placeholder="搜索学生姓名或学号" />
        </div>
        {arr(q.data?.teachers).length > 0 && <div className="mgmt-filters" style={{ paddingTop: 0 }}>
          <span className="muted small">授课教师：</span>
          {arr(q.data.teachers).map((t) => <span key={t.id} className="row gap-xs">
            <Badge tone={t.is_owner ? "blue" : "default"}>{t.real_name}{t.is_owner ? "（负责人）" : ""}</Badge>
            {admin && !t.is_owner && <button className="text-btn" onClick={() => onReason({
              title: "移除授课教师", description: t.real_name, action: "enrollment.remove",
              params: { course_id: course, user_id: t.id, role: "teacher" }, label: "移除原因", confirmText: "移除",
            })}>移除</button>}
          </span>)}
        </div>}
        {selected.length > 0 && <div className="mgmt-batch">
          <span>已选 {selected.length} 名学生</span>
          <select className="select select-auto" aria-label="分配到班级" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">选择教学班</option>
            {arr(q.data?.classes).map((c) => <option key={c.id} value={c.id}>{classOptionLabel(c)}</option>)}
          </select>
          <Button className="btn-sm btn-primary" loading={busy} disabled={!target} onClick={async () => {
            if (await run("enrollment.assignClass", { course_id: course, class_id: target, user_ids: selected }, "已分配班级")) setSelected([]);
          }}>分配班级</Button>
        </div>}
        <State q={q}>
          {arr(q.data?.items).length ? <div className="table-wrap"><table className="table">
            <thead><tr><th style={{ width: 36 }}><input type="checkbox" className="mgmt-check" aria-label="全选学生"
              checked={arr(q.data.items).every((s) => selected.includes(s.id))}
              onChange={(e) => setSelected(e.target.checked ? arr(q.data.items).map((s) => s.id) : [])} /></th>
              <th>学生</th><th>学号</th><th>院系 / 专业</th><th>教学班</th><th className="align-right">操作</th></tr></thead>
            <tbody>{arr(q.data.items).map((s) => (
              <tr key={s.id}>
                <td><input type="checkbox" className="mgmt-check" aria-label={`选择${s.real_name}`} checked={selected.includes(s.id)}
                  onChange={(e) => setSelected((v) => e.target.checked ? [...v, s.id] : v.filter((x) => x !== s.id))} /></td>
                <td><strong>{s.real_name}</strong><div className="muted small">{s.username}</div></td>
                <td>{s.student_no || "—"}</td>
                <td>{[s.department, s.major].filter(Boolean).join(" / ") || "—"}</td>
                <td>{arr(s.classes).length ? arr(s.classes).map((c) => c.name).join("、") : <Badge tone="amber">未分配班级</Badge>}</td>
                <td className="align-right"><button className="btn btn-sm btn-ghost mgmt-danger" disabled={s.id === user.id} onClick={() => onReason({
                  title: "移出课程", description: `${s.real_name} · ${q.data.course.name}`, action: "enrollment.remove",
                  params: { course_id: course, user_id: s.id, role: "student" }, label: "移除原因", confirmText: "移出课程",
                })}>移出课程</button></td>
              </tr>
            ))}</tbody>
          </table></div> : <Empty title="该课程暂无学生" />}
        </State>
      </div>
      <Pager data={q.data} onChange={setPage} />
    </div>
  );
}

function HistoryModal({ item, onClose }: { item: any; onClose: () => void }) {
  const [page, setPage] = useState(1);
  const q = useData("enrollment.history", { course_id: item.course_id, user_id: item.user_id, page });
  return (
    <Modal title="申请记录" description={item.course_name} onClose={onClose}>
      <State q={q}>
        {arr(q.data?.items).length ? <div className="mgmt-list">{arr(q.data.items).map((h) => (
          <div className="mgmt-item" key={h.id}>
            <div className="mgmt-item-main">
              <div className="row gap-sm"><EnrollmentBadge status={h.status} /><span className="muted small">{fullDate(h.created_at)}</span></div>
              <div>{h.detail || "—"}</div>
              <div className="muted small">操作人：{h.actor_name || "—"}</div>
            </div>
          </div>
        ))}</div> : <Empty title="暂无详细记录" />}
        <Pager data={q.data} onChange={setPage} />
      </State>
    </Modal>
  );
}
