"use client";

import { useEffect, useRef, useState } from "react";
import {
  BellRing, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, ClipboardList,
  Clock, Paperclip, Pencil, Plus, Save, Send, Sparkles, Trash2, Undo2, Users,
  Lock,
} from "lucide-react";
import { formatDate, rpc } from "../shared/api";
import {
  arr, AttachmentEditor, AttachmentList, Avatar, Badge, Button, CheckList, cx,
  dueText, Empty, Field, fmt, fromLocalInput, isOverdue, Markdown, Modal, num,
  obj, PageHeader, Progress, QuestionInput, SearchInput, Section, State, Stat,
  Status, Tabs, toast, toastError, toLocalInput, Toggle, useActions, useData,
} from "../shared/ui";
import { CourseSelect, studentHomeworkDone, useApp, useCourseFilter } from "./context";
import { QuestionSetEditor } from "./QuestionEditor";
import AgentReturn, { agentOrigin } from "./AgentReturn";

function PublishDialog({ homework, onClose }: { homework: any; onClose: () => void }) {
  const course = useData("courses.get", { course_id: homework.course_id });
  const [ids, setIds] = useState<string[]>(arr(homework.classes).map((c) => c.id));
  const { busy, run } = useActions();
  return (
    <Modal title="发布作业" description={homework.title} onClose={onClose} size="sm" footer={
      <><button className="btn" onClick={onClose}>取消</button><Button className="btn-primary" loading={busy} disabled={!ids.length} onClick={async () => {
        if (await run("homework.publish", { id: homework.id, class_ids: ids }, "作业已发布")) onClose();
      }}>发布</Button></>
    }>
      <CheckList items={arr(course.data?.classes || course.data?.course?.classes)} value={ids} onChange={setIds} empty="该课程尚未分配班级，请先在课程中分配班级。" />
    </Modal>
  );
}

function HomeworkEditor({ homework, onClose }: { homework?: any; onClose: () => void }) {
  const { courses, courseId, navigate, openFile } = useApp();
  const [form, setForm] = useState(() => ({
    course_id: homework?.course_id || courseId || courses[0]?.id || "",
    title: homework?.title || "",
    description: homework?.description || "",
    due_at: toLocalInput(homework?.due_at),
    max_score: homework?.max_score ?? 100,
    allow_late: homework ? !!homework.allow_late : true,
    rubric: homework?.rubric || "",
  }));
  const [classIds, setClassIds] = useState<string[]>(arr(homework?.classes).map((c) => c.id));
  const [attachments, setAttachments] = useState<any[]>(arr(homework?.attachments));
  const [questions, setQuestions] = useState<any[]>([]);
  const [uploading, setUploading] = useState(false);
  const detail = useData(form.course_id ? "courses.get" : null, { course_id: form.course_id });
  const existing = useData(homework?.id ? "homework.get" : null, { id: homework?.id });
  const loaded = useRef(false);
  const { busy, run, confirm } = useActions();

  useEffect(() => {
    if (existing.data && !loaded.current) {
      loaded.current = true;
      setQuestions(arr(existing.data.questions));
    }
  }, [existing.data]);

  const classes = arr(detail.data?.classes || detail.data?.course?.classes);
  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));

  async function save(publish: boolean) {
    if (!form.course_id) return toast("请选择课程", "error");
    if (!form.title.trim()) return toast("请填写作业标题", "error");
    if (publish && !classIds.length) return toast("请选择要发布的班级", "error");
    if (publish && !(await confirm({
      title: "发布作业",
      message: `将「${form.title}」发布给 ${classIds.length} 个班级，学生会收到通知。`,
      confirmText: "发布", danger: false,
    }))) return;
    const r = await run("homework.save", {
      ...(homework?.id ? { id: homework.id } : {}),
      ...form,
      due_at: fromLocalInput(form.due_at),
      max_score: Number(form.max_score) || 100,
      class_ids: classIds,
      attachment_ids: attachments.map((f) => f.id),
      questions,
      publish,
    }, publish ? "作业已发布" : "作业已保存");
    if (r) {
      onClose();
      const id = homework?.id || r.id || r.homework?.id;
      if (id) navigate("homework", { id, course: form.course_id });
    }
  }

  const published = homework && homework.status !== "draft";

  return (
    <Modal title={homework ? "编辑作业" : "创建作业"} onClose={onClose} size="lg" footer={
      <>
        <button className="btn" onClick={onClose}>取消</button>
        {published ? (
          <Button className="btn-primary" loading={busy} disabled={uploading || !existing.data} onClick={() => void save(false)}>保存修改</Button>
        ) : (
          <>
            <Button loading={busy} disabled={uploading || (!!homework && !existing.data)} onClick={() => void save(false)}><Save size={15} />保存草稿</Button>
            <Button className="btn-primary" loading={busy} disabled={uploading || (!!homework && !existing.data)} onClick={() => void save(true)}><Send size={15} />发布作业</Button>
          </>
        )}
      </>
    }>
      <div className="form-stack">
        <div className="form-grid">
          <Field label="所属课程" required>
            <select className="select" value={form.course_id} disabled={!!homework} onChange={(e) => {
              set("course_id", e.target.value);
              setClassIds([]);
              setQuestions([]);
              setAttachments([]);
            }}>
              {!form.course_id && <option value="">请选择课程</option>}
              {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="作业标题" required><input className="input" value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="输入作业标题" /></Field>
        </div>
        <Field label="作业要求"><textarea className="textarea" rows={5} value={form.description} onChange={(e) => set("description", e.target.value)} placeholder="说明作业内容、完成要求和提交格式" /></Field>
        <div className="form-grid">
          <Field label="截止时间"><input className="input" type="datetime-local" value={form.due_at} onChange={(e) => set("due_at", e.target.value)} /></Field>
          <Field label="满分"><input className="input" type="number" min={1} max={1000} value={form.max_score} onChange={(e) => set("max_score", e.target.value)} /></Field>
        </div>
        <Toggle checked={form.allow_late} onChange={(v) => set("allow_late", v)} label="允许迟交" description="超过截止时间后，学生仍可提交，系统会标记为迟交。" />
        <div className="field">
          <span className="field-label">发布班级</span>
          <CheckList items={classes} value={classIds} onChange={setClassIds} empty="该课程尚未分配班级，可先保存草稿。" />
          {classes.length > 1 && <button type="button" className="text-btn align-start" onClick={() => setClassIds(classIds.length === classes.length ? [] : classes.map((c) => c.id))}>{classIds.length === classes.length ? "取消全选" : "选择全部班级"}</button>}
        </div>
        <div className="field">
          <span className="field-label">作业附件</span>
          <AttachmentEditor files={attachments} onChange={setAttachments} courseId={form.course_id} onOpen={(f) => openFile(f)} onBusy={setUploading} />
        </div>
        <div className="field">
          <span className="field-label">作业题目（可选）</span>
          {homework && existing.loading && !existing.data ? <span className="muted small">正在加载题目…</span> :
            <QuestionSetEditor courseId={form.course_id} questions={questions} onChange={setQuestions} />}
        </div>
        <Field label="评分标准"><textarea className="textarea" rows={3} value={form.rubric} onChange={(e) => set("rubric", e.target.value)} placeholder="说明各部分的评分依据，便于统一批改" /></Field>
      </div>
    </Modal>
  );
}

function StudentHomework({ data, reload }: { data: any; reload: () => void }) {
  const { openFile, ask } = useApp();
  const h = data.homework;
  const sub = data.submission || null;
  const questions = arr(data.questions);
  const [content, setContent] = useState(sub?.content || "");
  const [answers, setAnswers] = useState<Record<string, string>>(obj(sub?.answers || sub?.answers_json));
  const [attachments, setAttachments] = useState<any[]>(arr(sub?.attachments));
  const [uploading, setUploading] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState("");
  const { busy, run, confirm } = useActions();

  const status = sub?.status || "missing";
  const overdue = isOverdue(h.due_at);
  const editable =
    ["missing", "draft", "returned"].includes(status) &&
    h.status !== "closed" &&
    (!overdue || !!h.allow_late);

  const latest = useRef({ content, answers, attachments, dirty });
  latest.current = { content, answers, attachments, dirty };
  const autosave = useRef<Promise<void>>(Promise.resolve());
  const manualSaving = useRef(false);

  // Autosave drafts for unsubmitted homework.
  useEffect(() => {
    if (!dirty || !editable || uploading) return;
    const t = setTimeout(() => {
      if (manualSaving.current) return;
      autosave.current = autosave.current.then(async () => {
        if (manualSaving.current) return;
        try {
          const cur = latest.current;
          await rpc("homework.submit", {
            id: h.id, content: cur.content, answers: cur.answers,
            attachment_ids: cur.attachments.map((f) => f.id), draft: true,
          });
          if (latest.current === cur) setDirty(false);
          setSavedAt(new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }));
        } catch (e) {
          toastError(e);
        }
      });
    }, 2500);
    return () => clearTimeout(t);
  }, [content, answers, attachments, dirty, editable, uploading, h.id]);

  async function save(draft: boolean) {
    if (!draft) {
      const unanswered = questions.filter((q) => !String(answers[q.id] || "").trim()).length;
      if (!content.trim() && !attachments.length && questions.every((q) => !String(answers[q.id] || "").trim())) {
        return toast("请填写作业内容或上传附件", "error");
      }
      const ok = await confirm({
        title: "提交作业",
        message: unanswered ? `还有 ${unanswered} 道题未作答，确定提交吗？` : "提交后将等待教师批改，请确认内容无误。",
        confirmText: "提交作业", danger: false,
      });
      if (!ok) return;
    }
    if (manualSaving.current) return;
    manualSaving.current = true;
    setDirty(false);
    try {
      await autosave.current;
      const cur = latest.current;
      const r = await run("homework.submit", {
        id: h.id, content: cur.content, answers: cur.answers,
        attachment_ids: cur.attachments.map((f) => f.id), draft,
      }, draft ? "草稿已保存" : "作业已提交");
      if (r) reload();
      else setDirty(true);
    } finally {
      manualSaving.current = false;
    }
  }

  return (
    <div className="detail-grid">
      <div className="col gap-lg">
        <Section title="作业要求">
          {h.description ? <Markdown>{h.description}</Markdown> : <p className="muted">请按照教师要求完成作业。</p>}
          {arr(h.attachments).length > 0 && <div className="mt"><h4 className="minor-title">参考附件</h4><AttachmentList files={arr(h.attachments)} onOpen={(f) => openFile(f)} /></div>}
        </Section>

        {sub && (status === "graded" || status === "returned") && (
          <section className={cx("card feedback-card", status === "returned" && "returned")}>
            <div className="row between">
              <h2>{status === "returned" ? "教师退回，请修改后重新提交" : "教师批改"}</h2>
              {status === "graded" && <div className="score-display"><strong>{fmt(sub.score)}</strong><span>/ {h.max_score ?? 100}</span></div>}
            </div>
            {sub.feedback ? <Markdown>{sub.feedback}</Markdown> : <p className="muted">教师未填写评语。</p>}
          </section>
        )}

        <Section
          title={editable ? "我的作答" : "提交内容"}
          action={editable && <span className="muted small">{dirty ? "有未保存的修改" : savedAt ? `已自动保存 ${savedAt}` : ""}</span>}
        >
          <div className="form-stack">
            {questions.map((q, i) => (
              <div className="question-block" key={q.id}>
                <QuestionInput
                  q={q}
                  index={i}
                  value={answers[q.id] || ""}
                  disabled={!editable}
                  onChange={(v) => { setAnswers((a) => ({ ...a, [q.id]: v })); setDirty(true); }}
                  showAnswer={status === "graded" && q.answer !== undefined}
                />
              </div>
            ))}
            <Field label={questions.length ? "补充说明" : "作业内容"}>
              {editable ? (
                <textarea className="textarea" rows={questions.length ? 4 : 10} value={content} onChange={(e) => { setContent(e.target.value); setDirty(true); }} placeholder="在这里写下你的作业，支持 Markdown 格式" />
              ) : content ? <Markdown>{content}</Markdown> : <div className="muted">未填写文字内容</div>}
            </Field>
            <div className="field">
              <span className="field-label">作业附件</span>
              {editable ? (
                <AttachmentEditor files={attachments} onChange={(f) => { setAttachments(f); setDirty(true); }} courseId={h.course_id} onOpen={(f) => openFile(f)} onBusy={setUploading} />
              ) : attachments.length ? <AttachmentList files={attachments} onOpen={(f) => openFile(f)} /> : <span className="muted small">无附件</span>}
            </div>
            {editable && (
              <div className="form-footer">
                <Button disabled={busy || uploading} onClick={() => void save(true)}><Save size={15} />保存草稿</Button>
                <Button className="btn-primary" loading={busy} disabled={uploading} onClick={() => void save(false)}><Send size={15} />{status === "returned" ? "重新提交" : "提交作业"}</Button>
              </div>
            )}
          </div>
        </Section>
      </div>
      <HomeworkInfo h={h}>
        <div className="info-row"><span>完成状态</span><Status value={status} /></div>
        {sub?.submitted_at && <div className="info-row"><span>提交时间</span><span>{formatDate(sub.submitted_at)}</span></div>}
        {!!sub?.late && <div className="info-row"><span>提交情况</span><Badge tone="amber">迟交</Badge></div>}
        <button className="btn full mt" onClick={() => ask({ prompt: `请帮我理解作业「${h.title}」的要求，并给出解题思路。` })}><Sparkles size={15} />询问作业思路</button>
      </HomeworkInfo>
    </div>
  );
}

function HomeworkInfo({ h, children }: { h: any; children?: React.ReactNode }) {
  const { navigate } = useApp();
  return (
    <aside className="col gap-lg">
      <Section title="作业信息">
        <div className="info-list">
          <div className="info-row"><span>所属课程</span><button className="text-btn" onClick={() => navigate("course", { id: h.course_id })}>{h.course_name}</button></div>
          <div className="info-row"><span>截止时间</span><span className={cx(isOverdue(h.due_at) && "danger-text")}>{h.due_at ? formatDate(h.due_at) : "无截止时间"}</span></div>
          <div className="info-row"><span>满分</span><span>{h.max_score ?? 100} 分</span></div>
          <div className="info-row"><span>迟交</span><span>{h.allow_late ? "允许" : "不允许"}</span></div>
          {arr(h.classes).length > 0 && <div className="info-row"><span>班级</span><span>{arr(h.classes).map((c) => c.name).join("、")}</span></div>}
          {children}
        </div>
      </Section>
      {h.rubric && <Section title="评分标准"><Markdown>{h.rubric}</Markdown></Section>}
    </aside>
  );
}

function GradingPanel({
  h, questions, submission, onDone, onNext, onPrev,
}: {
  h: any; questions: any[]; submission: any; onDone: () => void; onNext?: () => void; onPrev?: () => void;
}) {
  const { openFile } = useApp();
  const [score, setScore] = useState<string>(submission.score != null ? String(submission.score) : "");
  const [feedback, setFeedback] = useState(submission.feedback || "");
  const [ai, setAi] = useState<any>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const { busy, run, confirm } = useActions();
  const answers = obj(submission.answers || submission.answers_json);
  const max = num(h.max_score, 100);

  async function suggest() {
    setAiBusy(true);
    try {
      const r = await rpc("homework.aiGrade", { submission_id: submission.id });
      setAi(r);
    } catch (e) { toastError(e); }
    finally { setAiBusy(false); }
  }

  async function grade(ret: boolean) {
    if (!ret) {
      if (score === "" || !Number.isFinite(Number(score)) || Number(score) < 0 || Number(score) > max) {
        return toast(`请输入 0 到 ${max} 之间的分数`, "error");
      }
    } else {
      if (!feedback.trim()) return toast("请填写退回修改的原因", "error");
      if (!(await confirm({ title: "退回作业", message: `将作业退回给 ${submission.real_name}，请其修改后重新提交。`, confirmText: "退回修改", danger: false }))) return;
    }
    const r = await run("homework.grade", {
      submission_id: submission.id,
      score: score === "" ? 0 : Number(score),
      feedback,
      return: ret,
    }, ret ? "作业已退回" : "成绩已发布");
    if (r) onDone();
  }

  return (
    <div className="col gap-lg">
      <Section
        title={<span className="row"><Avatar name={submission.real_name} size={30} />{submission.real_name}</span>}
        subtitle={[submission.student_no, submission.class_name, submission.submitted_at && `提交于 ${formatDate(submission.submitted_at)}`].filter(Boolean).join(" · ")}
        action={<div className="row gap-xs">
          <button className="icon-btn" disabled={!onPrev} onClick={onPrev} aria-label="上一份"><ChevronLeft size={17} /></button>
          <button className="icon-btn" disabled={!onNext} onClick={onNext} aria-label="下一份"><ChevronRight size={17} /></button>
        </div>}
      >
        <div className="col gap-lg">
          {questions.map((q, i) => (
            <div className="question-block" key={q.id}>
              <QuestionInput q={q} index={i} value={answers[q.id] || ""} disabled showAnswer={q.answer !== undefined} />
            </div>
          ))}
          <div>
            <h4 className="minor-title">学生作答</h4>
            {submission.content ? <Markdown>{submission.content}</Markdown> : <p className="muted">未填写文字内容</p>}
          </div>
          {arr(submission.attachments).length > 0 && <div><h4 className="minor-title">提交附件</h4><AttachmentList files={arr(submission.attachments)} onOpen={(f) => openFile(f)} /></div>}
        </div>
      </Section>

      <Section title="批改作业" action={<Button className="btn-sm btn-soft" loading={aiBusy} onClick={suggest}><Sparkles size={15} />{aiBusy ? "正在生成建议" : "智能批改建议"}</Button>}>
        <div className="form-stack">
          {ai && (
            <div className="ai-suggestion">
              <div className="row between">
                <strong><Sparkles size={15} /> 建议得分：{fmt(ai.score)} / {max}</strong>
                <button className="btn btn-sm" onClick={() => { setScore(String(ai.score)); setFeedback(ai.feedback || ""); }}>采用建议</button>
              </div>
              <Markdown>{ai.feedback}</Markdown>
            </div>
          )}
          <Field label={`评分（满分 ${max} 分）`}>
            <input className="input score-input" type="number" min={0} max={max} step={0.5} value={score} onChange={(e) => setScore(e.target.value)} placeholder="输入分数" />
          </Field>
          <Field label="评语"><textarea className="textarea" rows={4} value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="指出优点、问题和改进建议" /></Field>
          <div className="form-footer">
            <Button disabled={busy} onClick={() => void grade(true)}><Undo2 size={15} />退回修改</Button>
            <Button className="btn-primary" loading={busy} onClick={() => void grade(false)}><CheckCircle2 size={15} />发布成绩</Button>
          </div>
        </div>
      </Section>
    </div>
  );
}

function TeacherHomework({ data, reload }: { data: any; reload: () => void }) {
  const { openFile, params } = useApp();
  const h = data.homework;
  const submissions = arr(data.submissions).filter((s) => s.status !== "draft");
  const [filter, setFilter] = useState("all");
  const [classId, setClassId] = useState("");
  const [selected, setSelected] = useState<string>(() => params.submission || params.submission_id || "");
  const [query, setQuery] = useState("");

  const list = submissions.filter((s) => {
    if (filter !== "all" && s.status !== filter) return false;
    if (classId) {
      const cl = arr(h.classes).find((c) => c.id === classId);
      if (s.class_id ? s.class_id !== classId : s.class_name !== cl?.name) return false;
    }
    if (query && !`${s.real_name} ${s.student_no || ""}`.toLowerCase().includes(query.toLowerCase())) return false;
    return true;
  });
  const index = list.findIndex((s) => s.id === selected);
  const current = submissions.find((s) => s.id === selected);
  const graded = submissions.filter((s) => s.status === "graded" && s.score != null);
  const avg = graded.length ? graded.reduce((s, x) => s + Number(x.score), 0) / graded.length : null;

  return (
    <div className="col gap-lg">
      <div className="grid-4">
        <Stat label="已提交" value={num(h.stats?.submitted, submissions.length)} unit={`/ ${num(h.stats?.total)} 人`} icon={<Send size={18} />} />
        <Stat label="待批改" value={submissions.filter((s) => s.status === "submitted").length} unit="份" icon={<Clock size={18} />} tone="amber" />
        <Stat label="未提交" value={num(h.stats?.missing)} unit="人" icon={<Users size={18} />} tone="purple" />
        <Stat label="平均成绩" value={fmt(avg)} unit="分" icon={<CheckCircle2 size={18} />} tone="teal" />
      </div>

      <div className="grading-layout">
        <div className="col gap-lg">
          <Section title="作业要求" flush>
            <div className="section-pad">
              {h.description ? <Markdown>{h.description}</Markdown> : <p className="muted">暂无说明</p>}
              {arr(h.attachments).length > 0 && <div className="mt"><AttachmentList files={arr(h.attachments)} onOpen={(f) => openFile(f)} /></div>}
              {arr(data.questions).length > 0 && (
                <details className="details mt">
                  <summary>查看作业题目（{arr(data.questions).length} 道）</summary>
                  <div className="col mt">{arr(data.questions).map((q, i) => <QuestionInput key={q.id} q={q} index={i} disabled showAnswer />)}</div>
                </details>
              )}
            </div>
          </Section>

          <div className="card">
            <div className="card-toolbar wrap">
              <Tabs value={filter} onChange={setFilter} items={[
                { value: "all", label: "全部", count: submissions.length },
                { value: "submitted", label: "待批改", count: submissions.filter((s) => s.status === "submitted").length },
                { value: "graded", label: "已批改" },
                { value: "returned", label: "已退回" },
              ]} />
              <div className="row wrap">
                {arr(h.classes).length > 1 && <select className="select select-auto" value={classId} onChange={(e) => setClassId(e.target.value)} aria-label="筛选班级">
                  <option value="">全部班级</option>
                  {arr(h.classes).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>}
                <SearchInput value={query} onChange={setQuery} placeholder="搜索学生" />
              </div>
            </div>
            {list.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>学生</th><th>提交时间</th><th>状态</th><th>成绩</th><th /></tr></thead>
                  <tbody>
                    {list.map((s) => (
                      <tr key={s.id} className={cx("clickable", selected === s.id && "selected-row")} onClick={() => setSelected(s.id)}>
                        <td><div className="row"><Avatar name={s.real_name} size={30} /><div><strong>{s.real_name}</strong><div className="muted small">{[s.student_no, s.class_name].filter(Boolean).join(" · ")}</div></div></div></td>
                        <td className="nowrap">{formatDate(s.submitted_at)} {!!s.late && <Badge tone="amber">迟交</Badge>}</td>
                        <td><Status value={s.status} /></td>
                        <td>{s.status === "graded" ? <strong>{fmt(s.score)}</strong> : "—"}</td>
                        <td className="align-right"><button className="btn btn-sm">{s.status === "submitted" ? "批改" : "查看"}</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <Empty compact icon={<ClipboardList size={23} />} title={submissions.length ? "没有符合条件的提交" : "还没有学生提交作业"} />}
          </div>

          {current && (
            <GradingPanel
              key={current.id}
              h={h}
              questions={arr(data.questions)}
              submission={current}
              onDone={() => {
                const next = list.slice(index + 1).find((s) => s.status === "submitted");
                reload();
                if (next) setSelected(next.id);
              }}
              onPrev={index > 0 ? () => setSelected(list[index - 1].id) : undefined}
              onNext={index >= 0 && index < list.length - 1 ? () => setSelected(list[index + 1].id) : undefined}
            />
          )}
        </div>
        <HomeworkInfo h={h}>
          <div className="info-row"><span>发布状态</span><Status value={h.status} /></div>
        </HomeworkInfo>
      </div>
    </div>
  );
}

function HomeworkDetail({ id }: { id: string }) {
  const { staff, navigate, reportContext, params } = useApp();
  const q = useData("homework.get", { id });
  const [editing, setEditing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const { busy, run, remove, confirm } = useActions();
  const h = q.data?.homework;

  useEffect(() => {
    if (h?.course_id) reportContext({ courseId: h.course_id });
  }, [h?.course_id, reportContext]);

  if (!q.data) return <State q={q}>{null}</State>;

  return (
    <div className="page">
      <PageHeader
        back={{ label: "返回作业列表", onClick: () => navigate("homework", { course: h.course_id, ...agentOrigin(params) }) }}
        title={<span className="row wrap">{h.title}<Status value={staff ? h.status : h.submission?.status || q.data.submission?.status || "missing"} /></span>}
        description={`${h.course_name || ""} · ${h.due_at ? `${formatDate(h.due_at)} 截止` : "无截止时间"}`}
        actions={staff && <>
          <button className="btn" onClick={() => setEditing(true)}><Pencil size={15} />编辑</button>
          {h.status === "draft" && <button className="btn btn-primary" onClick={() => setPublishing(true)}><Send size={15} />发布</button>}
          {h.status === "published" && <>
            <Button disabled={busy} onClick={() => void run("homework.remind", { id }, "已提醒未提交的学生")}><BellRing size={15} />提醒未交</Button>
            <Button disabled={busy} onClick={async () => {
              if (await confirm({ title: "结束作业", message: "结束后学生将无法继续提交这份作业。", confirmText: "结束作业", danger: false }))
                await run("homework.close", { id }, "作业已结束");
            }}><Lock size={15} />结束</Button>
          </>}
          <button className="icon-btn bordered" aria-label="删除作业" title="删除作业" onClick={async () => {
            if (await remove("homework.delete", { id }, "删除作业", `确定删除「${h.title}」吗？相关提交记录也将被删除。`))
              navigate("homework", { course: h.course_id, ...agentOrigin(params) });
          }}><Trash2 size={16} /></button>
        </>}
      />
      {staff
        ? <TeacherHomework data={q.data} reload={q.reload} />
        : <StudentHomework key={`${id}-${q.data.submission?.status || "none"}`} data={q.data} reload={q.reload} />}
      {editing && <HomeworkEditor homework={h} onClose={() => setEditing(false)} />}
      {publishing && <PublishDialog homework={h} onClose={() => setPublishing(false)} />}
    </div>
  );
}

export default function Homework() {
  const { params } = useApp();
  const id = params.id || params.homework_id || params.homeworkId || "";
  return (
    <>
      <AgentReturn />
      {id ? <HomeworkDetail key={id} id={id} /> : <HomeworkList />}
    </>
  );
}

function HomeworkList() {
  const { params, staff, navigate, setParams, classes } = useApp();
  const [course, setCourse] = useCourseFilter();
  const [query, setQuery] = useState("");
  const [classId, setClassId] = useState(params.class || "");
  const filter = params.status || "all";
  const q = useData(params.id || params.homework_id || params.homeworkId ? null : "homework.list", {
    ...(course ? { course_id: course } : {}),
    ...(classId ? { class_id: classId } : {}),
  });

  const all = arr(q.data);
  const match = (h: any, f: string) => {
    if (f === "all") return true;
    if (staff) {
      if (f === "grading") return num(h.stats?.submitted) > num(h.stats?.graded);
      return h.status === f;
    }
    const s = h.submission?.status || "missing";
    if (f === "todo") return !studentHomeworkDone(h) && h.status !== "closed";
    if (f === "submitted") return s === "submitted";
    if (f === "graded") return s === "graded";
    if (f === "returned") return s === "returned";
    return true;
  };
  const list = all.filter((h) => match(h, filter) && (!query || `${h.title} ${h.course_name || ""}`.toLowerCase().includes(query.toLowerCase())));
  const tabs = staff
    ? [
        { value: "all", label: "全部" },
        { value: "published", label: "已发布" },
        { value: "grading", label: "待批改" },
        { value: "draft", label: "草稿" },
        { value: "closed", label: "已结束" },
      ]
    : [
        { value: "all", label: "全部" },
        { value: "todo", label: "待完成" },
        { value: "submitted", label: "待批改" },
        { value: "graded", label: "已批改" },
        { value: "returned", label: "需修改" },
      ];

  return (
    <div className="page">
      <PageHeader
        title={staff ? "作业管理" : "我的作业"}
        description={staff ? "布置作业、跟踪提交情况，并为学生提供反馈。" : "按时完成作业，查看成绩和教师反馈。"}
        actions={staff && <button className="btn btn-primary" onClick={() => setParams({ create: 1 })}><Plus size={16} />创建作业</button>}
      />
      <div className="card">
        <div className="card-top-tabs">
          <Tabs value={filter} onChange={(v) => setParams({ status: v === "all" ? null : v })} items={tabs.map((t) => ({ ...t, count: all.filter((h) => match(h, t.value)).length }))} />
        </div>
        <div className="card-toolbar wrap">
          <div className="row wrap">
            <CourseSelect value={course} onChange={setCourse} className="select-auto" />
            {staff && <select className="select select-auto" value={classId} onChange={(e) => setClassId(e.target.value)} aria-label="筛选班级">
              <option value="">全部班级</option>
              {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>}
          </div>
          <SearchInput value={query} onChange={setQuery} placeholder="搜索作业" />
        </div>
        <State q={q}>
          {list.length ? (
            <div className="task-list">
              {list.map((h) => {
                const total = num(h.stats?.total);
                const submitted = num(h.stats?.submitted);
                const graded = num(h.stats?.graded);
                return (
                  <button className="task-item" key={h.id} onClick={() => navigate("homework", { id: h.id, course: h.course_id, ...agentOrigin(params) })}>
                    <span className={cx("list-icon large", h.status === "closed" ? "tone-default" : "tone-blue")}><ClipboardList size={21} /></span>
                    <span className="grow task-main">
                      <span className="row wrap gap-sm">
                        <strong>{h.title}</strong>
                        <Status value={staff ? h.status : h.submission?.status || "missing"} />
                        {!!h.submission?.late && <Badge tone="amber">迟交</Badge>}
                      </span>
                      <span className="task-meta">
                        <span>{h.course_name}</span>
                        <span><CalendarDays size={13} />{h.due_at ? formatDate(h.due_at) : "无截止时间"}</span>
                        {num(h.question_count) > 0 && <span>{h.question_count} 道题</span>}
                        {arr(h.attachments).length > 0 && <span><Paperclip size={13} />{arr(h.attachments).length}</span>}
                        {staff && arr(h.classes).length > 0 && <span><Users size={13} />{arr(h.classes).map((c) => c.name).join("、")}</span>}
                      </span>
                    </span>
                    <span className="task-side">
                      {staff ? (
                        h.status === "draft" ? <span className="muted small">尚未发布</span> : <>
                          <span className="small">{submitted}/{total} 已提交</span>
                          <Progress value={total ? submitted / total * 100 : 0} />
                          {submitted > graded && <span className="small warning-text">{submitted - graded} 份待批改</span>}
                        </>
                      ) : h.submission?.status === "graded" ? (
                        <span className="score-display small-score"><strong>{fmt(h.submission.score)}</strong><span>/ {h.max_score ?? 100}</span></span>
                      ) : (
                        <span className={cx("small", isOverdue(h.due_at) && !studentHomeworkDone(h) ? "danger-text" : "muted")}>
                          {studentHomeworkDone(h) ? "等待教师批改" : dueText(h.due_at)}
                        </span>
                      )}
                    </span>
                    <ChevronRight size={17} className="muted" />
                  </button>
                );
              })}
            </div>
          ) : (
            <Empty icon={<ClipboardList size={26} />} title={all.length ? "没有符合条件的作业" : "暂无作业"} description={all.length ? "请调整筛选条件。" : staff ? "创建作业并发布给一个或多个班级。" : "教师发布作业后会显示在这里。"} />
          )}
        </State>
      </div>
      {params.create === "1" && staff && <HomeworkEditor onClose={() => setParams({ create: null }, true)} />}
    </div>
  );
}
