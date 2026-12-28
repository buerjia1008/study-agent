"use client";

import { useEffect, useState } from "react";
import { Award, CheckCircle2, Clock, Download, FileSpreadsheet, Send } from "lucide-react";
import { formatDate, kindLabels, navigateFromLink, rpc } from "../shared/api";
import {
  arr, Avatar, Badge, Button, downloadBlob, Empty, fmt, Modal, PageHeader, Pagination,
  SearchInput, Section, State, Stat, Tabs, toast, toastError, useActions, useData, useDebounced,
} from "../shared/ui";
import { CourseSelect, useApp, useCourseFilter } from "./context";
import { AppealCard, AppealDialog, CorrectionDialog, GradeBadge, gradeLabels, GradingPanel } from "./GradingPanel";
import "./grading.css";

type OpenRecord = { task_type: "homework" | "assessment"; record_id: string };
const typeName = (k: string) => k === "homework" ? "作业" : kindLabels[k] || "测评";

export default function Grades({ course }: { course?: string }) {
  const { staff, classes, params, navigate } = useApp();
  const [urlCourse, setUrlCourse] = useCourseFilter();
  const [initialCourse] = useState(course || "");
  const [courseId, setCourseId] = useState(urlCourse || initialCourse);
  const [tab, setTab] = useState(() => params.tab === "appeals" ? "appeals" : staff ? (params.tab || "queue") : "book");
  const [classId, setClassId] = useState(params.class || "");
  const [kind, setKind] = useState("");
  const [taskId, setTaskId] = useState(params.task || "");
  const [state, setState] = useState(params.state || "");
  const [search, setSearch] = useState("");
  const query = useDebounced(search);
  const [sort, setSort] = useState("submitted_desc");
  const [late, setLate] = useState("");
  const [minScore, setMinScore] = useState("");
  const [maxScore, setMaxScore] = useState("");
  const [allAttempts, setAllAttempts] = useState(false);
  const [includePractice, setIncludePractice] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selected, setSelected] = useState<Record<string, any>>({});
  const [opened, setOpened] = useState<OpenRecord | null>(() =>
    params.record_id && (params.task_type === "homework" || params.task_type === "assessment")
      ? { task_type: params.task_type, record_id: params.record_id } : null);
  const [appeal, setAppeal] = useState<any>(null);
  const [correcting, setCorrecting] = useState<{ taskType: "homework" | "assessment"; taskId: string; questions: any[] } | null>(null);
  const [appealStatus, setAppealStatus] = useState(staff ? "pending" : "all");
  const [appealPage, setAppealPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const { busy, run, confirm } = useActions();

  useEffect(() => { setCourseId(urlCourse || course || ""); }, [urlCourse, course]);
  useEffect(() => { if (params.tab) setTab(params.tab); }, [params.tab]);

  const effectiveState = state || (staff && tab === "queue" ? "pending_review" : "all");
  const filters = {
    ...(courseId ? { course_id: courseId } : {}),
    ...(classId ? { class_id: classId } : {}),
    ...(kind ? { kind } : {}),
    ...(taskId ? { task_id: taskId } : {}),
    state: effectiveState,
    query,
    sort,
    ...(late !== "" ? { late: late === "1" } : {}),
    ...(minScore !== "" ? { min_score: Number(minScore) } : {}),
    ...(maxScore !== "" ? { max_score: Number(maxScore) } : {}),
    all_attempts: allAttempts,
    include_practice: includePractice,
  };
  const filterKey = JSON.stringify(filters);
  const q = useData("grades.list", { ...filters, page, pageSize });
  const appeals = useData("appeals.list", {
    ...(courseId ? { course_id: courseId } : {}),
    status: tab === "appeals" ? appealStatus : "pending",
    query: tab === "appeals" ? query : "",
    page: tab === "appeals" ? appealPage : 1,
    pageSize,
  });
  const pendingAppeals = useData("appeals.list", {
    ...(courseId ? { course_id: courseId } : {}), status: "pending", page: 1, pageSize: 1,
  });

  useEffect(() => {
    setPage(1);
    setSelected({});
  }, [filterKey]);
  useEffect(() => { setAppealPage(1); }, [courseId, appealStatus, query]);
  useEffect(() => {
    if (q.data?.page && q.data.page !== page) setPage(q.data.page);
  }, [q.data, page]);

  const rows = arr(q.data?.items);
  const stats = q.data?.stats || {};
  const tasks = arr(q.data?.tasks);
  const currentTask = tasks.find((t) => t.id === taskId);
  const selectable = rows.filter((r) => r.record_id && ["pending_review", "reviewed", "released"].includes(r.state));
  const chosen = Object.values(selected);
  const allSelected = selectable.length > 0 && selectable.every((r) => selected[r.key]);

  function changeTab(v: string) {
    setTab(v);
    setState("");
    setSort(v === "queue" ? "submitted_asc" : "submitted_desc");
    setSelected({});
    setPage(1);
  }

  function reset() {
    setClassId(""); setKind(""); setTaskId(""); setState(""); setSearch("");
    setLate(""); setMinScore(""); setMaxScore(""); setAllAttempts(false); setIncludePractice(false);
  }

  async function exportCSV() {
    setExporting(true);
    try {
      const r = await rpc<any>("grades.export", filters);
      downloadBlob(r.content, r.filename, r.mime);
      toast(`已导出 ${r.count} 条成绩记录`);
    } catch (e) { toastError(e); }
    finally { setExporting(false); }
  }

  async function batch(action: string) {
    const eligible = chosen.filter((r) =>
      action === "grading.review" ? r.state === "pending_review" :
      action === "grading.release" ? r.state === "reviewed" :
      action === "grading.withdraw" ? r.state === "released" :
      ["pending_review", "reviewed", "released"].includes(r.state));
    const labels: Record<string, string> = {
      "grading.review": "完成批阅", "grading.release": "公布成绩",
      "grading.withdraw": "撤回成绩", "grading.auto": "自动评分",
    };
    if (!eligible.length) return toast(`所选记录中没有可${labels[action]}的提交`, "error");
    const messages: Record<string, string> = {
      "grading.review": "完成批阅后成绩仍不会对学生公开。尚未完成评分的提交会跳过。",
      "grading.release": "公布后学生可以查看成绩、答案和评语。",
      "grading.withdraw": "撤回后学生将暂时无法查看这些成绩。",
      "grading.auto": "将自动评阅客观题并保留教师手动评分。已公布的成绩会撤回，重新评分后需要再次批阅。",
    };
    if (!(await confirm({
      title: `批量${labels[action]}`,
      message: `将对 ${eligible.length} 份提交执行${labels[action]}。${messages[action]}`,
      confirmText: labels[action], danger: false,
    }))) return;
    const r = await run(action, {
      items: eligible.map((x) => ({ task_type: x.task_type, record_id: x.record_id })),
      skip_invalid: true,
    });
    if (r) {
      const skipped = arr(r.skipped);
      toast(`${labels[action]}：成功 ${r.count} 份${skipped.length ? `，跳过 ${skipped.length} 份（${skipped[0].reason}）` : ""}`);
      setSelected({});
    }
  }

  async function openCorrection() {
    if (!currentTask) return;
    try {
      const r = await rpc<any>(currentTask.task_type === "homework" ? "homework.get" : "assessments.get", { id: currentTask.id });
      const questions = arr(r.questions).length ? arr(r.questions) : arr(r.assessment?.questions);
      if (!questions.length) return toast("该任务没有可更正的题目", "error");
      setCorrecting({ taskType: currentTask.task_type, taskId: currentTask.id, questions });
    } catch (e) { toastError(e); }
  }

  function openTask(r: any) {
    if (r.link) navigateFromLink(r.link, navigate);
    else if (r.task_type === "homework") navigate("homework", { id: r.task_id });
    else navigate("assessment", { id: r.task_id, kind: r.kind });
  }

  const openedIndex = opened ? rows.findIndex((r) => r.record_id === opened.record_id && r.task_type === opened.task_type) : -1;
  const nextRow = openedIndex >= 0
    ? rows.slice(openedIndex + 1).find((r) => r.record_id && ["pending_review", "reviewed", "released", "returned"].includes(r.state))
    : undefined;

  return (
    <div className="page grading-scope">
      <PageHeader
        title={staff ? "批阅与成绩" : "我的成绩"}
        description={staff ? "逐题批阅作业和测评，确认后向学生公布成绩。" : "查看作业和测评成绩。教师公布前，成绩显示为待批阅。"}
        actions={<Button loading={exporting} onClick={() => void exportCSV()}><Download size={15} />导出 CSV</Button>}
      />

      <div className="grid-4">
        <Stat label={staff ? "待批阅" : "待公布"} value={q.data ? stats.pending_review ?? 0 : "—"} unit="份" icon={<Clock size={18} />} tone="amber"
          hint="当前筛选结果" />
        {staff
          ? <Stat label="已批阅，待公布" value={q.data ? stats.reviewed ?? 0 : "—"} unit="份" icon={<Send size={18} />} />
          : <Stat label="已公布" value={q.data ? stats.released ?? 0 : "—"} unit="份" icon={<CheckCircle2 size={18} />} tone="green" />}
        <Stat label="平均成绩" value={fmt(stats.average)} unit="分" icon={<Award size={18} />} tone="teal" hint="按百分制换算" />
        <Stat label="及格率" value={fmt(stats.pass_rate)} unit={stats.pass_rate != null ? "%" : undefined} icon={<FileSpreadsheet size={18} />} tone="purple"
          hint={`最高 ${fmt(stats.highest)} · 最低 ${fmt(stats.lowest)}`} />
      </div>

      <div className="card mt">
        <div className="card-top-tabs">
          <Tabs value={tab} onChange={changeTab} items={[
            ...(staff ? [{ value: "queue", label: "批阅队列" }] : []),
            { value: "book", label: staff ? "成绩册" : "成绩列表" },
            { value: "appeals", label: staff ? "成绩申诉" : "我的申诉", count: pendingAppeals.data?.total || 0 },
          ]} />
        </div>

        <div className="grading-filters">
          <CourseSelect value={courseId} onChange={(v) => { setCourseId(v); setTaskId(""); setUrlCourse(v); }} />
          {tab !== "appeals" ? <>
            <select className="select" aria-label="任务类型" value={kind} onChange={(e) => { setKind(e.target.value); setTaskId(""); }}>
              <option value="">全部类型</option><option value="homework">作业</option>
              <option value="pre">学前测评</option><option value="post">学后测评</option><option value="ability">能力测评</option>
            </select>
            <select className="select" aria-label="选择任务" value={taskId} onChange={(e) => setTaskId(e.target.value)}>
              <option value="">全部任务</option>
              {tasks.map((t) => <option key={`${t.task_type}:${t.id}`} value={t.id}>{t.title}</option>)}
            </select>
            {staff && <select className="select" aria-label="选择班级" value={classId} onChange={(e) => { setClassId(e.target.value); setTaskId(""); }}>
              <option value="">全部班级</option>
              {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              <option value="__direct__">课程直属学生</option>
            </select>}
            <select className="select" aria-label="成绩状态" value={effectiveState} onChange={(e) => setState(e.target.value)}>
              <option value="all">全部状态</option>
              {Object.entries(gradeLabels).filter(([k]) => staff || k !== "reviewed").map(([k, v]) =>
                <option key={k} value={k}>{v[0]}{q.data?.counts ? `（${q.data.counts[k] || 0}）` : ""}</option>)}
            </select>
          </> : <select className="select" aria-label="申诉状态" value={appealStatus} onChange={(e) => setAppealStatus(e.target.value)}>
            <option value="all">全部申诉</option><option value="pending">待处理</option><option value="accepted">已接受</option>
            <option value="rejected">未通过</option><option value="cancelled">已撤销</option>
          </select>}
          <SearchInput value={search} onChange={setSearch} placeholder={staff ? "搜索任务、学生或学号" : "搜索作业或测评"} />
        </div>

        {tab !== "appeals" ? <>
          <div className="card-toolbar wrap">
            <div className="row wrap">
              <select className="select select-auto" aria-label="排序" value={sort} onChange={(e) => setSort(e.target.value)}>
                <option value="submitted_desc">最近提交</option><option value="submitted_asc">最早提交</option>
                <option value="score_desc">成绩从高到低</option><option value="score_asc">成绩从低到高</option>
                {staff && <option value="student">按学号排序</option>}<option value="title">按任务名称排序</option>
              </select>
              <button className="btn btn-sm" onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced}>{advanced ? "收起筛选" : "更多筛选"}</button>
              <button className="text-btn" onClick={reset}>重置筛选</button>
            </div>
            <div className="row wrap">
              {staff && currentTask && <>
                <button className="btn btn-sm" onClick={() => void openCorrection()}>更正标准答案</button>
                {currentTask.status === "published" && <Button className="btn-sm" disabled={busy} onClick={async () => {
                  const r = await run(currentTask.task_type === "homework" ? "homework.remind" : "assessments.remind", { id: currentTask.id });
                  if (r) toast(`已提醒 ${r.count ?? 0} 名学生`);
                }}>提醒未交</Button>}
              </>}
              <span className="muted small">共 {q.data?.total ?? 0} 条</span>
            </div>
          </div>

          {advanced && <div className="grading-advanced">
            <label className="row gap-xs small">迟交<select className="select select-auto" value={late} onChange={(e) => setLate(e.target.value)}>
              <option value="">不限</option><option value="1">仅迟交</option><option value="0">未迟交</option>
            </select></label>
            <label className="row gap-xs small">百分制成绩<input className="input grading-score" type="number" min={0} max={100} value={minScore} onChange={(e) => setMinScore(e.target.value)} placeholder="最低" />至
              <input className="input grading-score" type="number" min={0} max={100} value={maxScore} onChange={(e) => setMaxScore(e.target.value)} placeholder="最高" /></label>
            <label className="row gap-xs small"><input type="checkbox" checked={allAttempts} onChange={(e) => setAllAttempts(e.target.checked)} />显示全部测评记录</label>
            {!staff && <label className="row gap-xs small"><input type="checkbox" checked={includePractice} onChange={(e) => setIncludePractice(e.target.checked)} />包含自主练习</label>}
          </div>}

          {staff && chosen.length > 0 && <div className="grading-batch">
            <strong>已选 {chosen.length} 份</strong>
            <Button className="btn-sm" disabled={busy} onClick={() => void batch("grading.auto")}>自动评分</Button>
            <Button className="btn-sm" disabled={busy} onClick={() => void batch("grading.review")}>完成批阅</Button>
            <Button className="btn-sm btn-primary" disabled={busy} onClick={() => void batch("grading.release")}>公布成绩</Button>
            <Button className="btn-sm" disabled={busy} onClick={() => void batch("grading.withdraw")}>撤回成绩</Button>
            <button className="text-btn" onClick={() => setSelected({})}>取消选择</button>
          </div>}

          <State q={q}>
            {rows.length ? <div className="table-wrap">
              <table className="table grading-table">
                <thead><tr>
                  {staff && <th className="grading-check"><input type="checkbox" aria-label="选择本页全部提交" checked={allSelected} disabled={!selectable.length}
                    onChange={(e) => setSelected((s) => {
                      const next = { ...s };
                      for (const r of selectable) { if (e.target.checked) next[r.key] = r; else delete next[r.key]; }
                      return next;
                    })} /></th>}
                  {staff && <th>学生</th>}
                  <th>任务</th><th>提交时间</th><th>状态</th><th>成绩</th><th />
                </tr></thead>
                <tbody>{rows.map((r) => {
                  const canOpen = !!r.record_id && ["pending_review", "reviewed", "released", "returned"].includes(r.state);
                  return <tr key={r.key} className={selected[r.key] ? "selected-row" : ""}>
                    {staff && <td className="grading-check"><input type="checkbox" aria-label={`选择 ${r.real_name} 的 ${r.title}`}
                      disabled={!canOpen || r.state === "returned"} checked={!!selected[r.key]}
                      onChange={(e) => setSelected((s) => {
                        const next = { ...s };
                        if (e.target.checked) next[r.key] = r; else delete next[r.key];
                        return next;
                      })} /></td>}
                    {staff && <td><div className="row"><Avatar name={r.real_name} size={30} /><div>
                      <strong>{r.real_name}</strong><div className="muted small">{[r.student_no, r.class_name].filter(Boolean).join(" · ")}</div>
                    </div></div></td>}
                    <td><button className="grading-task-link" onClick={() => openTask(r)}>{r.title}</button>
                      <div className="muted small">{r.course_name} · {typeName(r.kind)}</div></td>
                    <td className="nowrap">{r.submitted_at ? formatDate(r.submitted_at) : "—"} {r.late && <Badge tone="amber">迟交</Badge>}</td>
                    <td><div className="row wrap gap-xs"><GradeBadge state={r.state} student={!staff} />
                      {r.pending_appeals > 0 && <Badge tone="red">申诉中</Badge>}</div>
                      {staff && r.state === "pending_review" && <div className="muted small">{r.ready ? "可确认批阅" : `${r.pending_items} 道题待评分`}</div>}
                    </td>
                    <td className="nowrap">{r.score != null ? <><strong>{fmt(r.score)}</strong><span className="muted"> / {fmt(r.max_score)}</span></> : "—"}</td>
                    <td className="align-right nowrap">
                      {canOpen ? <div className="row gap-xs grading-end">
                        <button className={`btn btn-sm ${staff && r.state === "pending_review" ? "btn-soft" : ""}`}
                          onClick={() => setOpened({ task_type: r.task_type, record_id: r.record_id })}>
                          {staff && r.state === "pending_review" ? "批阅" : "查看"}
                        </button>
                        {!staff && r.state === "released" && !r.self_practice && <button className="btn btn-sm" onClick={() => setAppeal(r)}>申诉</button>}
                      </div> : <button className="btn btn-sm" onClick={() => openTask(r)}>{staff ? "查看任务" : "前往完成"}</button>}
                    </td>
                  </tr>;
                })}</tbody>
              </table>
            </div> : <Empty title={tab === "queue" && !state ? "暂无待批阅的提交" : "暂无符合条件的成绩记录"}
              description={tab === "queue" && !state ? "学生提交作业或测评后，会显示在这里。" : "可以调整课程、任务或状态筛选条件。"} />}
            <div className="grading-pagination">
              <label className="row gap-xs small muted">每页<select className="select select-auto" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
                {[10, 20, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>条</label>
              <Pagination page={q.data?.page || page} total={q.data?.total || 0} pageSize={pageSize} onChange={setPage} />
            </div>
          </State>
        </> : <div className="section-pad">
          <State q={appeals}>
            {arr(appeals.data?.items).length ? <div className="col">
              {arr(appeals.data.items).map((a) => <AppealCard key={a.id} appeal={a}
                onChanged={() => { appeals.reload(); pendingAppeals.reload(); q.reload(); }}
                onOpen={() => setOpened({ task_type: a.task_type, record_id: a.record_id })} />)}
            </div> : <Empty title="暂无成绩申诉" description={staff ? "学生对已公布成绩提出的申诉会显示在这里。" : "成绩公布后，如有疑问可以提出申诉。"} />}
            <Pagination page={appeals.data?.page || 1} total={appeals.data?.total || 0} pageSize={pageSize} onChange={setAppealPage} />
          </State>
        </div>}
      </div>

      {tab !== "appeals" && q.data && <Section className="mt" title="成绩分布" subtitle={staff ? "统计当前筛选结果中已完成评分的记录，按百分制换算。" : "统计当前筛选结果中已公布的成绩，按百分制换算。"}>
        <div className="grading-distribution">
          {arr(stats.distribution).map((b) => {
            const max = Math.max(1, ...arr(stats.distribution).map((x) => Number(x.count)));
            return <div className="grading-bar-row" key={b.label}>
              <span>{b.label}</span>
              <div className="grading-bar"><span style={{ width: `${Number(b.count) / max * 100}%` }} /></div>
              <span className="muted">{b.count}</span>
            </div>;
          })}
        </div>
        <div className="grading-summary muted small">
          <span>已提交 {stats.submitted ?? 0}</span><span>未提交 {stats.missing ?? 0}</span>
          <span>已退回 {stats.returned ?? 0}</span><span>迟交 {stats.late ?? 0}</span>
          <span>中位数 {fmt(stats.median)}</span><span>已公布 {stats.released ?? 0}</span>
        </div>
      </Section>}

      {opened && <Modal title={staff ? "批阅详情" : "成绩详情"} size="xl" onClose={() => { setOpened(null); q.reload(); }}>
        <GradingPanel key={`${opened.task_type}:${opened.record_id}`} taskType={opened.task_type} recordId={opened.record_id}
          onChanged={() => { q.reload(); appeals.reload(); pendingAppeals.reload(); }}
          onNext={staff && nextRow ? () => setOpened({ task_type: nextRow.task_type, record_id: nextRow.record_id }) : undefined} />
      </Modal>}
      {appeal && <AppealDialog taskType={appeal.task_type} recordId={appeal.record_id} onClose={() => setAppeal(null)}
        onDone={() => { q.reload(); appeals.reload(); pendingAppeals.reload(); }} />}
      {correcting && <CorrectionDialog {...correcting} onClose={() => setCorrecting(null)} onDone={q.reload} />}
    </div>
  );
}
