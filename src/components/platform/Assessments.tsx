"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft, ArrowRight, Brain, Check, CheckCircle2, ChevronRight, ClipboardCheck,
  Clock, Flag, History, Layers, Lock, Pencil, Plus, RotateCcw, Save, Send,
  Sparkles, Timer, Trash2, Users,
} from "lucide-react";
import { formatDate, kindLabels, rpc, typeLabels } from "../shared/api";
import {
  arr, Avatar, Badge, Button, CheckList, cx, difficultyLabels, dueText, Empty,
  errMsg, Field, fmt, fromLocalInput, invalidate, Markdown, Modal, num, obj,
  PageHeader, QuestionInput, SearchInput, Section, Spinner, State, Status, Tabs,
  toast, toastError, toLocalInput, useActions, useData,
} from "../shared/ui";
import {
  assessmentConfig, attemptDone, CourseSelect, timeLimitOf, useApp, useCourseFilter,
} from "./context";
import { QuestionSetEditor } from "./QuestionEditor";
import ChapterAssessments, { AssessmentFollowup, useChapterStart } from "./ChapterAssessments";
import AgentReturn, { agentOrigin } from "./AgentReturn";
import { CorrectionDialog, ExtendDialog, GradeBadge, GradingPanel, TaskGradingActions } from "./GradingPanel";
import { Toggle, isOverdue } from "../shared/ui";
import "./grading.css";

const kindDescriptions: Record<string, string> = {
  pre: "课前了解已有知识基础，找到需要重点学习的内容。",
  post: "学完课程内容后检验掌握情况，巩固所学知识。",
  ability: "通过综合性题目评估分析、应用与解决问题的能力。",
  practice: "学生自主练习，提交后立即查看解析。",
};
const kindIcons: Record<string, any> = {
  pre: ClipboardCheck, post: CheckCircle2, ability: Brain, practice: Layers,
};

function parseAnswers(a: any): Record<string, string> {
  return obj(a?.answers ?? a?.answers_json);
}
function parseResults(a: any): any[] {
  if (Array.isArray(a?.results)) return a.results;
  if (typeof a?.results_json === "string") {
    try { return JSON.parse(a.results_json); } catch { return []; }
  }
  return [];
}

export function GenerateAssessment({
  initialKind = "practice", initialSource, onClose,
}: {
  initialKind?: string; initialSource?: string; onClose: () => void;
}) {
  const { courses, courseId, staff, params, navigate } = useApp();
  const [form, setForm] = useState({
    course_id: courseId || courses[0]?.id || "",
    kind: staff ? initialKind : "practice",
    title: "",
    chapter: params.chapter || "",
    topic: params.topic || "",
    count: 10,
    types: ["single", "multi", "judge", "fill"] as string[],
    difficulty: "",
    source: initialSource || "bank",
    time_limit: 0,
  });
  const [classIds, setClassIds] = useState<string[]>([]);
  const detail = useData(form.course_id ? "courses.get" : null, { course_id: form.course_id });
  const { busy, run } = useActions();
  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));

  async function generate() {
    if (!form.course_id) return toast("请选择课程", "error");
    if (!form.types.length) return toast("请至少选择一种题型", "error");
    const r = await run("assessments.generate", {
      course_id: form.course_id,
      kind: form.kind,
      title: form.title.trim() || undefined,
      chapter: form.chapter || undefined,
      topic: form.topic.trim() || undefined,
      count: Number(form.count),
      types: form.types,
      difficulty: form.difficulty ? Number(form.difficulty) : undefined,
      source: form.source,
      time_limit: Number(form.time_limit) || 0,
      ...(staff ? { class_ids: classIds } : {}),
    }, staff ? "测评草稿已生成" : "练习已生成");
    if (r) {
      onClose();
      navigate("assessment", { id: r.id || r.assessment?.id, kind: form.kind, course: form.course_id });
    }
  }

  const maxCount = form.source === "ai" ? 20 : 100;

  return (
    <Modal
      title={staff ? "生成测评" : "创建自主练习"}
      description={staff ? "生成后可审核和编辑题目，再发布给班级。" : "选择练习范围，开始针对性练习。"}
      onClose={busy ? () => {} : onClose}
      size="lg"
      footer={<>
        <button className="btn" disabled={busy} onClick={onClose}>取消</button>
        <Button className="btn-primary" loading={busy} disabled={!form.course_id} onClick={generate}><Sparkles size={15} />{busy ? "正在生成…" : staff ? "生成测评" : "开始练习"}</Button>
      </>}
    >
      <div className="form-stack">
        <div className="form-grid">
          <Field label="所属课程" required>
            <select className="select" value={form.course_id} onChange={(e) => { set("course_id", e.target.value); set("chapter", ""); setClassIds([]); }}>
              {!form.course_id && <option value="">请选择课程</option>}
              {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          {staff ? (
            <Field label="测评类型">
              <select className="select" value={form.kind} onChange={(e) => set("kind", e.target.value)}>
                {Object.entries(kindLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
          ) : (
            <Field label="练习章节">
              <select className="select" value={form.chapter} onChange={(e) => set("chapter", e.target.value)}>
                <option value="">全部章节</option>
                {arr(detail.data?.chapters).map((c) => <option key={c.id} value={c.title}>{c.title}</option>)}
              </select>
            </Field>
          )}
        </div>
        {staff && <div className="form-grid">
          <Field label="测评标题"><input className="input" value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="留空则自动生成标题" /></Field>
          <Field label="章节范围">
            <select className="select" value={form.chapter} onChange={(e) => set("chapter", e.target.value)}>
              <option value="">全部章节</option>
              {arr(detail.data?.chapters).map((c) => <option key={c.id} value={c.title}>{c.title}</option>)}
            </select>
          </Field>
        </div>}
        <div className="field">
          <span className="field-label">题目来源</span>
          <div className="choice-grid">
            {[
              { value: "bank", label: "课程题库", desc: "从已有题目中抽取" },
              { value: "ai", label: "智能出题", desc: "根据课程内容生成新题" },
              { value: "mixed", label: "混合组题", desc: "结合题库与智能出题" },
              { value: "wrong", label: "错题巩固", desc: "针对做错的题目练习" },
            ].map((s) => (
              <button type="button" key={s.value} className={cx("choice-card", form.source === s.value && "active")} onClick={() => {
                set("source", s.value);
                if (s.value === "ai" && form.count > 20) set("count", 20);
              }}>
                <strong>{s.label}</strong><small>{s.desc}</small>
              </button>
            ))}
          </div>
        </div>
        <div className="form-grid form-grid-3">
          <Field label="题目数量"><input className="input" type="number" min={1} max={maxCount} value={form.count} onChange={(e) => set("count", Math.max(1, Math.min(maxCount, Number(e.target.value) || 1)))} /></Field>
          <Field label="难度">
            <select className="select" value={form.difficulty} onChange={(e) => set("difficulty", e.target.value)}>
              <option value="">不限难度</option>
              {[1, 2, 3].map((n) => <option key={n} value={n}>{difficultyLabels[n]}</option>)}
            </select>
          </Field>
          <Field label="时间限制（分钟）"><input className="input" type="number" min={0} max={300} value={form.time_limit} onChange={(e) => set("time_limit", Math.max(0, Number(e.target.value) || 0))} /><span className="sr-only">0 表示不限时</span></Field>
        </div>
        <Field label="知识点或主题"><input className="input" value={form.topic} onChange={(e) => set("topic", e.target.value)} placeholder="可选，例如：条件概率" /></Field>
        <div className="field">
          <span className="field-label">题型</span>
          <div className="row wrap gap-sm">
            {Object.entries(typeLabels).map(([k, v]) => (
              <button type="button" key={k} aria-pressed={form.types.includes(k)} className={cx("filter-chip", form.types.includes(k) && "active")} onClick={() => set("types", form.types.includes(k) ? form.types.filter((t) => t !== k) : [...form.types, k])}>
                {form.types.includes(k) && <Check size={13} />}{v}
              </button>
            ))}
          </div>
        </div>
        {staff && (
          <div className="field">
            <span className="field-label">目标班级（可在发布时选择）</span>
            <CheckList items={arr(detail.data?.classes || detail.data?.course?.classes)} value={classIds} onChange={setClassIds} empty="该课程尚未分配班级。" />
          </div>
        )}
      </div>
    </Modal>
  );
}

function PublishAssessment({ assessment, onClose }: { assessment: any; onClose: () => void }) {
  const course = useData("courses.get", { course_id: assessment.course_id });
  const audience = useData("tasks.audience", { course_id: assessment.course_id });
  const direct = num(audience.data?.direct_count);
  const [ids, setIds] = useState<string[]>(arr(assessment.classes).map((c) => c.id));
  const [due, setDue] = useState(toLocalInput(assessment.due_at));
  const [start, setStart] = useState(toLocalInput(assessment.start_at || assessmentConfig(assessment).start_at));
  const [auto, setAuto] = useState(assessmentConfig(assessment).auto_grade !== false && assessmentConfig(assessment).auto_grade !== 0);
  const { busy, run } = useActions();
  return (
    <Modal title="发布测评" description={assessment.title} onClose={onClose} size="sm" footer={
      <><button className="btn" onClick={onClose}>取消</button><Button className="btn-primary" loading={busy} disabled={!ids.length && !direct} onClick={async () => {
        if (await run("assessments.publish", { id: assessment.id, class_ids: ids, due_at: fromLocalInput(due), start_at: fromLocalInput(start), auto_grade: auto }, "测评已发布")) onClose();
      }}>发布测评</Button></>
    }>
      <div className="form-stack">
        <div className="field"><span className="field-label">发布班级</span><CheckList items={arr(course.data?.classes || course.data?.course?.classes)} value={ids} onChange={setIds} empty="该课程尚未分配班级。" /></div>
        {direct > 0 && <div className="inline-note">测评将同时发布给 {direct} 名直接加入课程的学生。</div>}
        <Field label="开始时间"><input className="input" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="截止时间"><input className="input" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        <Toggle checked={auto} onChange={setAuto} label="自动评阅客观题" description="所有正式测评都需要教师批阅，并由教师公布成绩。" />
      </div>
    </Modal>
  );
}

function formatClock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h ? String(h).padStart(2, "0") + ":" : ""}${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function TakeAssessment({
  assessment, questions, attempt, onFinished,
}: {
  assessment: any; questions: any[]; attempt: any; onFinished: () => void;
}) {
  const { confirm } = useAppConfirm();
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    const saved = parseAnswers(attempt);
    try {
      const local = localStorage.getItem(`study-attempt-${attempt.id}`);
      if (local) {
        const parsed = JSON.parse(local);
        if (parsed?.dirty && parsed.answers) return { ...saved, ...parsed.answers };
      }
    } catch {}
    return saved;
  });
  const [index, setIndex] = useState(0);
  const [flagged, setFlagged] = useState<string[]>([]);
  const [saveState, setSaveState] = useState<"saved" | "pending" | "saving" | "error">("saved");
  const [now, setNow] = useState(Date.now());
  const [submitting, setSubmitting] = useState(false);
  const answersRef = useRef(answers);
  const dirtyRef = useRef(false);
  const finishedRef = useRef(false);
  const saveChain = useRef<Promise<any>>(Promise.resolve());
  const limit = timeLimitOf(assessment);
  const skew = useRef(attempt.server_now ? Date.parse(attempt.server_now) - Date.now() : 0);
  const clock = now + skew.current;
  const started = new Date(attempt.started_at || clock).getTime();
  const elapsed = Math.max(0, Math.floor((clock - started) / 1000));
  const expires = attempt.expires_at ? Date.parse(attempt.expires_at) : 0;
  const remaining = limit ? (expires ? Math.ceil((expires - clock) / 1000) : limit * 60 - elapsed) : 0;
  const retryAt = useRef(0);
  const submitFails = useRef(0);

  const persist = useCallback(() => {
    if (!dirtyRef.current || finishedRef.current) return saveChain.current;
    const snapshot = { ...answersRef.current };
    dirtyRef.current = false;
    setSaveState("saving");
    saveChain.current = saveChain.current
      .catch(() => {})
      .then(() => rpc("assessments.draft", { id: assessment.id, attempt_id: attempt.id, answers: snapshot }))
      .then(() => {
        if (!dirtyRef.current) {
          setSaveState("saved");
          try { localStorage.removeItem(`study-attempt-${attempt.id}`); } catch {}
        }
      })
      .catch((e) => {
        dirtyRef.current = true;
        setSaveState("error");
        throw e;
      });
    return saveChain.current;
  }, [assessment.id, attempt.id]);

  const submit = useCallback(async (auto = false) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    setSubmitting(true);
    try {
      await saveChain.current.catch(() => {});
      await rpc("assessments.submit", { id: assessment.id, attempt_id: attempt.id, answers: answersRef.current });
      try { localStorage.removeItem(`study-attempt-${attempt.id}`); } catch {}
      submitFails.current = 0;
      toast(auto ? "时间已到，试卷已自动提交" : "测评已提交");
      invalidate();
      onFinished();
    } catch (e) {
      finishedRef.current = false;
      setSubmitting(false);
      submitFails.current++;
      retryAt.current = Date.now() + Math.min(8000, 500 * 2 ** submitFails.current);
      toastError(e);
    }
  }, [assessment.id, attempt.id, onFinished]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (saveState !== "pending") return;
    const t = setTimeout(() => { void persist().catch(() => {}); }, 1000);
    return () => clearTimeout(t);
  }, [answers, saveState, persist]);

  useEffect(() => {
    const t = setInterval(() => {
      if (dirtyRef.current) void persist().catch(() => {});
    }, 10000);
    return () => clearInterval(t);
  }, [persist]);

  useEffect(() => {
    if (limit && remaining <= 0 && !finishedRef.current && Date.now() >= retryAt.current) void submit(true);
  }, [limit, remaining, submit]);

  useEffect(() => {
    return () => {
      if (dirtyRef.current && !finishedRef.current) void persist().catch(() => {});
    };
  }, [persist]);

  function change(qid: string, value: string) {
    const next = { ...answersRef.current, [qid]: value };
    answersRef.current = next;
    dirtyRef.current = true;
    setAnswers(next);
    setSaveState("pending");
    try {
      localStorage.setItem(`study-attempt-${attempt.id}`, JSON.stringify({ dirty: true, answers: next }));
    } catch {}
  }

  const answered = questions.filter((q) => String(answers[q.id] || "").trim()).length;
  const q = questions[index];

  async function manualSubmit() {
    const ok = await confirm({
      title: "提交测评",
      message: answered < questions.length
        ? `还有 ${questions.length - answered} 道题未作答，确定提交吗？`
        : "所有题目均已作答，确定提交吗？",
      confirmText: "提交", danger: false,
    });
    if (ok) await submit(false);
  }

  if (!q) return <Empty title="这份测评没有题目" />;

  return (
    <div className="exam-layout">
      <div className="card exam-paper">
        <div className="exam-progress">
          <div className="row between small"><span>第 {index + 1} 题，共 {questions.length} 题</span><span className="muted">已答 {answered} 题</span></div>
          <div className="progress"><div style={{ width: `${answered / questions.length * 100}%` }} /></div>
        </div>
        <QuestionInput q={q} index={index} value={answers[q.id] || ""} onChange={(v) => change(q.id, v)} disabled={submitting} />
        <div className="exam-controls">
          <button className="btn" disabled={index === 0} onClick={() => setIndex(index - 1)}><ArrowLeft size={15} />上一题</button>
          <button className={cx("btn btn-ghost", flagged.includes(q.id) && "warning-text")} onClick={() => setFlagged((f) => f.includes(q.id) ? f.filter((x) => x !== q.id) : [...f, q.id])}>
            <Flag size={15} fill={flagged.includes(q.id) ? "currentColor" : "none"} />{flagged.includes(q.id) ? "已标记" : "标记待查"}
          </button>
          {index < questions.length - 1
            ? <button className="btn btn-primary" onClick={() => setIndex(index + 1)}>下一题<ArrowRight size={15} /></button>
            : <Button className="btn-primary" loading={submitting} onClick={manualSubmit}><Send size={15} />提交试卷</Button>}
        </div>
      </div>
      <aside className="card exam-side">
        <div className={cx("exam-timer", limit > 0 && remaining < 300 && "urgent")}>
          <Timer size={20} />
          <div><small>{limit ? "剩余时间" : "已用时间"}</small><strong>{formatClock(limit ? remaining : elapsed)}</strong></div>
        </div>
        <h3>答题卡</h3>
        <div className="exam-nav">
          {questions.map((item, i) => (
            <button key={item.id} className={cx(String(answers[item.id] || "").trim() && "answered", i === index && "current", flagged.includes(item.id) && "flagged")} onClick={() => setIndex(i)} aria-label={`第 ${i + 1} 题`} aria-current={i === index ? "step" : undefined}>
              {i + 1}
            </button>
          ))}
        </div>
        <div className="exam-legend">
          <span><i className="answered" />已答</span><span><i />未答</span><span><i className="flagged" />标记</span>
        </div>
        <div className="save-indicator">
          {saveState === "saving" ? <><span className="spinner spinner-sm" />正在保存</> :
            saveState === "pending" ? <><Save size={14} />等待保存</> :
            saveState === "error" ? <button className="text-btn danger-text" onClick={() => void persist().catch(toastError)}>保存失败，点击重试</button> :
            <><CheckCircle2 size={14} />答案已自动保存</>}
        </div>
        <Button className="btn-primary full" loading={submitting} onClick={manualSubmit}>提交试卷</Button>
      </aside>
    </div>
  );
}

function useAppConfirm() {
  const { confirm } = useActions();
  return { confirm };
}

type AttemptResultProps = {
  assessment: any; questions: any[]; attempt: any; teacher?: boolean; onGraded?: () => void;
};
function AttemptResult(props: AttemptResultProps) {
  const { assessment, attempt, teacher, onGraded } = props;
  if (teacher && !assessment.self_practice) {
    if (attempt.status === "in_progress") return <div className="inline-note">学生正在作答，提交后可进行批阅。</div>;
    return <GradingPanel taskType="assessment" recordId={attempt.id} onChanged={onGraded} />;
  }
  if (!teacher && !assessment.self_practice && !attempt.self_practice)
    return <GradingPanel taskType="assessment" recordId={attempt.id} />;
  return <PracticeResult {...props} />;
}

function PracticeResult({
  assessment, questions, attempt, teacher = false, onGraded,
}: {
  assessment: any; questions: any[]; attempt: any; teacher?: boolean; onGraded?: () => void;
}) {
  const { navigate, ask } = useApp();
  const results = parseResults(attempt);
  const answers = parseAnswers(attempt);
  const [filter, setFilter] = useState("all");
  const [grading, setGrading] = useState(false);
  const [scores, setScores] = useState<Record<string, number>>(() =>
    Object.fromEntries(questions.map((q) => [q.id, num(results.find((r) => r.question_id === q.id)?.score)])),
  );
  const [feedback, setFeedback] = useState(attempt.feedback || "");
  const { busy, run } = useActions();

  const correct = results.filter((r) => r.correct === true || r.correct === 1).length;
  const pending = results.some((r) => r.correct === null || r.correct === undefined);
  const totalScore = attempt.score;

  const visible = questions.map((q, i) => ({ q, i, r: results.find((r) => r.question_id === q.id) }))
    .filter(({ r }) => filter === "all" || (filter === "wrong" ? r && (r.correct === false || r.correct === 0) : !r || r.correct == null));

  return (
    <div className="col gap-lg">
      <div className="inline-note">自主练习：提交后立即显示练习结果，不计入正式成绩。</div>
      <section className="card result-summary">
        <div className="result-score">
          <strong>{fmt(totalScore)}</strong>
          <span>/ 100 分</span>
        </div>
        <div className="result-metrics">
          <div><strong>{questions.length}</strong><span>题目总数</span></div>
          <div><strong className="success-text">{correct}</strong><span>回答正确</span></div>
          <div><strong className="danger-text">{results.filter((r) => r.correct === false || r.correct === 0).length}</strong><span>回答错误</span></div>
          <div><strong>{attempt.started_at && attempt.submitted_at ? Math.max(1, Math.round((+new Date(attempt.submitted_at) - +new Date(attempt.started_at)) / 60000)) : "—"}</strong><span>用时（分钟）</span></div>
        </div>
        <div className="result-actions">
          {teacher ? (
            <button className={cx("btn", grading ? "" : "btn-primary")} onClick={() => setGrading(!grading)}>{grading ? "取消批改" : pending ? "批改主观题" : "调整评分"}</button>
          ) : (
            <>
              <button className="btn" onClick={() => navigate("wrong", { course: assessment.course_id })}>查看错题本</button>
              <button className="btn btn-primary" onClick={() => ask({ prompt: `请分析我在「${assessment.title}」中的答题情况，并给出复习建议。` })}><Sparkles size={15} />分析答题情况</button>
            </>
          )}
        </div>
      </section>
      {pending && !teacher && <div className="inline-note">部分主观题正在等待教师批改，最终成绩以批改结果为准。</div>}
      {attempt.feedback && !grading && <Section title="教师评语"><Markdown>{attempt.feedback}</Markdown></Section>}

      <div className="toolbar">
        <Tabs value={filter} onChange={setFilter} items={[
          { value: "all", label: "全部题目" },
          { value: "wrong", label: "错题" },
          ...(pending ? [{ value: "pending", label: "待批改" }] : []),
        ]} />
      </div>
      {visible.length ? visible.map(({ q, i, r }) => (
        <div className="card question-card" key={q.id}>
          <QuestionInput
            q={q}
            index={i}
            value={answers[q.id] ?? r?.user_answer ?? ""}
            disabled
            result={r}
            showAnswer={q.answer !== undefined}
          />
          {r && <div className="question-score">得分 {fmt(r.score)} / {fmt(r.max_score)}</div>}
          {grading && (
            <div className="grade-inline">
              <label>评分</label>
              <input className="input" type="number" min={0} max={r?.max_score ?? q.points ?? 0} step={0.5} value={scores[q.id] ?? 0} onChange={(e) => setScores((s) => ({ ...s, [q.id]: Number(e.target.value) }))} />
              <span className="muted">/ {fmt(r?.max_score ?? q.points ?? 0)} 分</span>
            </div>
          )}
        </div>
      )) : <div className="card"><Empty compact title="没有符合条件的题目" /></div>}

      {grading && (
        <Section title="提交批改结果">
          <div className="form-stack">
            <Field label="总体评语"><textarea className="textarea" rows={3} value={feedback} onChange={(e) => setFeedback(e.target.value)} /></Field>
            <div className="form-footer">
              <Button className="btn-primary" loading={busy} onClick={async () => {
                for (const q of questions) {
                  const maxScore = num(results.find((r) => r.question_id === q.id)?.max_score, num(q.points, 0));
                  if (scores[q.id] < 0 || scores[q.id] > maxScore) return toast(`第 ${questions.indexOf(q) + 1} 题分数应在 0 到 ${maxScore} 之间`, "error");
                }
                const r = await run("assessments.grade", { attempt_id: attempt.id, scores, feedback }, "评分已保存");
                if (r) { setGrading(false); onGraded?.(); }
              }}>保存评分</Button>
            </div>
          </div>
        </Section>
      )}
    </div>
  );
}

function TeacherAssessment({ data, reload }: { data: any; reload: () => void }) {
  const { navigate, params } = useApp();
  const a = data.assessment;
  const [tab, setTab] = useState(a.status === "draft" ? "questions" : "attempts");
  const [editing, setEditing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [title, setTitle] = useState(a.title || "");
  const [kind, setKind] = useState(a.kind || "post");
  const [questions, setQuestions] = useState<any[]>(arr(data.questions));
  const [limit, setLimit] = useState(timeLimitOf(a));
  const [due, setDue] = useState(toLocalInput(a.due_at));
  const [chapter, setChapter] = useState<string>(assessmentConfig(a).chapter || "");
  const courseDetail = useData(editing ? "courses.get" : null, { course_id: a.course_id });
  const [selectedAttempt, setSelectedAttempt] = useState<any>(null);
  const [attemptData, setAttemptData] = useState<any>(null);
  const [extending, setExtending] = useState(false);
  const [correcting, setCorrecting] = useState<string | null>(null);
  const [start, setStart] = useState(toLocalInput(assessmentConfig(a).start_at));
  const [auto, setAuto] = useState(assessmentConfig(a).auto_grade !== false && assessmentConfig(a).auto_grade !== 0);
  const [rubric, setRubric] = useState<string>(assessmentConfig(a).rubric || "");
  const [attemptFilter, setAttemptFilter] = useState("all");
  const { busy, run, remove, confirm } = useActions();

  useEffect(() => {
    if (!editing) {
      setQuestions(arr(data.questions));
      setTitle(a.title || "");
      setKind(a.kind);
      setLimit(timeLimitOf(a));
      setDue(toLocalInput(a.due_at));
      setChapter(assessmentConfig(a).chapter || "");
      setStart(toLocalInput(assessmentConfig(a).start_at));
      setAuto(assessmentConfig(a).auto_grade !== false && assessmentConfig(a).auto_grade !== 0);
      setRubric(assessmentConfig(a).rubric || "");
    }
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  async function openAttempt(at: any) {
    setSelectedAttempt(at);
    setAttemptData(null);
    try {
      const d = await rpc("assessments.get", { id: a.id, attempt_id: at.id });
      setAttemptData(d);
    } catch (e) {
      toastError(e);
      setAttemptData({ attempt: at, questions: data.questions });
    }
  }

  async function save() {
    if (!title.trim()) return toast("请填写测评标题", "error");
    if (!questions.length) return toast("请至少添加一道题", "error");
    const r = await run("assessments.save", {
      id: a.id, course_id: a.course_id, kind, title: title.trim(), questions,
      config: {
        ...assessmentConfig(a), time_limit: Number(limit) || 0,
        start_at: fromLocalInput(start), auto_grade: auto, rubric,
        ...(chapter !== (assessmentConfig(a).chapter || "") ? { chapter, chapter_id: "" } : {}),
      },
      due_at: fromLocalInput(due),
      class_ids: arr(a.classes).map((c) => c.id),
    }, "测评已保存");
    if (r) { setEditing(false); reload(); }
  }

  const attempts = arr(data.attempts);
  const completed = attempts.filter(attemptDone);
  const scored = completed.filter((x) => x.score != null);
  const avg = scored.length ? scored.reduce((s, x) => s + num(x.score), 0) / scored.length : null;

  return (
    <div className="page grading-scope">
      <PageHeader
        back={{ label: "返回测评中心", onClick: () => navigate("assessment", { kind: a.kind, course: a.course_id, ...agentOrigin(params) }) }}
        title={<span className="row wrap">{a.title}<Status value={a.status} /></span>}
        description={`${a.course_name || ""} · ${kindLabels[a.kind] || "测评"} · ${arr(data.questions).length} 道题 · ${timeLimitOf(a) ? `限时 ${timeLimitOf(a)} 分钟` : "不限时"}`}
        actions={<>
          {!editing && a.status !== "closed" && <button className="btn" onClick={() => { setEditing(true); setTab("questions"); }}><Pencil size={15} />编辑测评</button>}
          {a.status === "draft" && <button className="btn btn-primary" disabled={editing} onClick={() => setPublishing(true)}><Send size={15} />发布测评</button>}
          {a.status === "published" && <Button disabled={busy} onClick={async () => {
            if (await confirm({ title: "结束测评", message: "结束后学生将无法继续参加这份测评。", confirmText: "结束测评", danger: false }))
              await run("assessments.close", { id: a.id }, "测评已结束");
          }}><Lock size={15} />结束测评</Button>}
          <details className="grading-more">
            <summary className="btn">更多</summary>
            <div className="grading-menu" onClick={(e) => { const d = (e.currentTarget as HTMLElement).closest("details"); if (d) d.open = false; }}>
              {a.status !== "draft" && <button onClick={() => setExtending(true)}><Clock size={15} />延长截止时间</button>}
              {a.status === "published" && <button onClick={async () => {
                const r = await run("assessments.remind", { id: a.id });
                if (r) toast(r.count ? `已提醒 ${r.count} 名学生` : "所有学生均已提交");
              }}><Send size={15} />提醒未提交学生</button>}
              {a.status === "closed" && <button onClick={async () => {
                if (a.due_at && isOverdue(a.due_at)) { setExtending(true); return; }
                await run("tasks.reopen", { task_type: "assessment", id: a.id }, "测评已重新开放");
              }}><RotateCcw size={15} />重新开放</button>}
              {a.status !== "draft" && arr(data.questions).length > 0 && <button onClick={() => setCorrecting(arr(data.questions)[0].id)}><Pencil size={15} />更正答案并重新评分</button>}
              <button onClick={async () => {
                const r = await run("tasks.duplicate", { task_type: "assessment", id: a.id }, "已复制为新草稿");
                if (r) navigate("assessment", { id: r.id, kind: a.kind, course: a.course_id });
              }}><Plus size={15} />复制测评</button>
            </div>
          </details>
          <button className="icon-btn bordered" aria-label="删除测评" title="删除测评" onClick={async () => {
            if (await remove("assessments.delete", { id: a.id }, "删除测评", `确定删除「${a.title}」吗？相关答题记录也将被删除。`))
              navigate("assessment", { kind: a.kind, course: a.course_id, ...agentOrigin(params) });
          }}><Trash2 size={16} /></button>
        </>}
      />

      <Tabs className="page-tabs" value={tab} onChange={(v) => { if (!editing || v === "questions") setTab(v); }} items={[
        { value: "questions", label: "测评题目", count: arr(data.questions).length },
        { value: "attempts", label: "学生答卷", count: attempts.length },
      ]} />

      {tab === "questions" && (
        editing ? (
          <div className="card section form-stack">
            <div className="form-grid form-grid-3">
              <Field label="测评标题" required><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
              <Field label="测评类型"><select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(kindLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
              <Field label="时间限制（分钟）" hint="0 表示不限时"><input className="input" type="number" min={0} value={limit} onChange={(e) => setLimit(Number(e.target.value))} /></Field>
            </div>
            <div className="form-grid">
              <Field label="所属章节">
                <select className="select" value={chapter} onChange={(e) => setChapter(e.target.value)}>
                  <option value="">全课程综合</option>
                  {chapter && !arr(courseDetail.data?.chapters).some((c) => c.title === chapter) && <option value={chapter}>{arr(courseDetail.data?.chapters).find((c) => c.id === chapter)?.title || chapter}</option>}
                  {arr(courseDetail.data?.chapters).map((c) => <option key={c.id} value={c.title}>{c.title}</option>)}
                </select>
              </Field>
              <Field label="开始时间"><input className="input" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
              <Field label="截止时间"><input className="input" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
            </div>
            <Toggle checked={auto} onChange={setAuto} label="自动评阅客观题" description="关闭后由教师手动评分，也可在学生提交后触发自动评分。" />
            <Field label="评分标准"><textarea className="textarea" rows={2} value={rubric} onChange={(e) => setRubric(e.target.value)} placeholder="说明主观题的评分依据" /></Field>
            <QuestionSetEditor courseId={a.course_id} questions={questions} onChange={setQuestions} />
            <div className="form-footer">
              <button className="btn" onClick={() => { setEditing(false); setQuestions(arr(data.questions)); }}>取消</button>
              <Button className="btn-primary" loading={busy} onClick={save}><Save size={15} />保存测评</Button>
            </div>
          </div>
        ) : (
          <div className="col">
            {arr(data.questions).map((q, i) => (
              <div className="card question-card" key={q.id || i}><QuestionInput q={q} index={i} disabled showAnswer />
                {a.status !== "draft" && <div className="mt"><button className="text-btn" onClick={() => setCorrecting(q.id)}>更正答案并重新评分</button></div>}
              </div>
            ))}
            {!arr(data.questions).length && <div className="card"><Empty title="暂无题目" action={<button className="btn btn-primary" onClick={() => setEditing(true)}>添加题目</button>} /></div>}
          </div>
        )
      )}

      {tab === "attempts" && (
        <div className="col gap-lg">
          <div className="row wrap muted small">
            <span>发布班级：{arr(a.classes).map((c) => c.name).join("、") || (a.status === "draft" ? "尚未发布" : "课程直属学生")}</span>
            <span>·</span><span>{a.auto_grade === 0 ? "教师手动评分" : "客观题自动评分"}</span>
            <span>·</span><span>已完成 {completed.length} 人</span>
            <span>·</span><span>平均分 {fmt(avg)}</span>
            {a.due_at && <><span>·</span><span>截止 {formatDate(a.due_at)}</span></>}
          </div>
          <div className="row between wrap">
            <TaskGradingActions taskType="assessment" taskId={a.id} records={attempts} onChanged={reload} />
            <select className="select select-auto" aria-label="筛选答卷状态" value={attemptFilter} onChange={(e) => setAttemptFilter(e.target.value)}>
              <option value="all">全部状态</option><option value="pending_review">待批阅</option><option value="reviewed">已批阅，待公布</option>
              <option value="released">已公布</option><option value="returned">已退回</option>
            </select>
          </div>
          <div className="card">
            {attempts.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>学生</th><th>开始时间</th><th>提交时间</th><th>状态</th><th>成绩</th><th /></tr></thead>
                  <tbody>{attempts.filter((at) => attemptFilter === "all" || at.grading_status === attemptFilter).map((at) => (
                    <tr key={at.id} className="clickable" onClick={() => void openAttempt(at)}>
                      <td><div className="row"><Avatar name={at.real_name} size={30} /><strong>{at.real_name}</strong></div></td>
                      <td>{formatDate(at.started_at)}</td>
                      <td>{formatDate(at.submitted_at)}</td>
                      <td><GradeBadge state={at.grading_status || at.status} /></td>
                      <td><strong>{attemptDone(at) ? fmt(at.score) : "—"}</strong></td>
                      <td className="align-right"><button className="btn btn-sm">查看</button></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : <Empty title="暂无学生答卷" description={a.status === "draft" ? "发布测评后，学生即可开始作答。" : "学生开始作答后会显示在这里。"} />}
          </div>
        </div>
      )}

      {publishing && <PublishAssessment assessment={a} onClose={() => setPublishing(false)} />}
      {extending && <ExtendDialog taskType="assessment" task={a} onClose={() => setExtending(false)} />}
      {correcting && <CorrectionDialog taskType="assessment" taskId={a.id} questions={arr(data.questions)} initialId={correcting} onClose={() => setCorrecting(null)} onDone={reload} />}
      {selectedAttempt && (
        <Modal title={`${selectedAttempt.real_name || "学生"}的答卷`} onClose={() => setSelectedAttempt(null)} size="xl">
          {attemptData ? (
            <AttemptResult
              key={selectedAttempt.id}
              assessment={a}
              questions={arr(attemptData.questions)}
              attempt={
                (attemptData.attempt?.id === selectedAttempt.id ? attemptData.attempt : null) ||
                arr(attemptData.attempts).find((x) => x.id === selectedAttempt.id) ||
                selectedAttempt
              }
              teacher
              onGraded={() => { void openAttempt(selectedAttempt); reload(); }}
            />
          ) : <Spinner />}
        </Modal>
      )}
    </div>
  );
}

function StudentAssessment({ data, reload }: { data: any; reload: () => void }) {
  const { navigate, params, setParams } = useApp();
  const a = data.assessment;
  const chapterStarter = useChapterStart();
  const [active, setActive] = useState<any>(() =>
    (params.take === "1" || params.from === "agent") && data.attempt?.status === "in_progress" && a.status !== "closed" ? data.attempt : null,
  );
  const [questions, setQuestions] = useState<any[]>(arr(data.questions));
  const [viewing, setViewing] = useState<any>(null);
  const { busy, run } = useActions();

  const attempts = arr(data.attempts);
  const current = viewing || data.attempt;

  async function start() {
    const r = await run("assessments.start", { id: a.id }, undefined, { silentRefresh: true });
    if (r) {
      const at = r.attempt || r;
      try {
        const d = await rpc("assessments.get", { id: a.id, attempt_id: at.id });
        setQuestions(arr(d.questions).length ? arr(d.questions) : arr(data.questions));
      } catch (e) {
        toastError(e);
      }
      setViewing(null);
      setActive(at);
    }
  }

  const back = () => navigate("assessment", { kind: a.kind, course: a.course_id, ...agentOrigin(params) });

  if (active) {
    return (
      <div className="page">
        <PageHeader back={{ label: "暂时离开", onClick: back }} title={a.title} description={`${a.course_name || ""} · ${kindLabels[a.kind] || "测评"}`} />
        <TakeAssessment
          assessment={a}
          questions={questions}
          attempt={active}
          onFinished={() => { setActive(null); reload(); }}
        />
      </div>
    );
  }

  const returned = current?.status === "returned";
  const done = attemptDone(current) && !returned;
  const inProgress = current?.status === "in_progress";
  const closed = a.status === "closed";
  const notStarted = !!a.start_at && new Date(a.start_at).getTime() > Date.now();
  const canRetry = a.kind === "practice" || !!assessmentConfig(a).allow_retake;

  return (
    <div className="page">
      <PageHeader
        back={{ label: "返回测评中心", onClick: back }}
        title={a.title}
        description={`${a.course_name || ""} · ${kindLabels[a.kind] || "测评"}`}
        actions={done && assessmentConfig(a).self_chapter ? (
          <Button loading={!!chapterStarter.starting} onClick={() => void chapterStarter.start(a.course_id, a.kind, assessmentConfig(a).chapter_id || undefined, true)}><RotateCcw size={15} />再测一次</Button>
        ) : done && canRetry && !closed ? <Button loading={busy} onClick={start}><RotateCcw size={15} />再做一次</Button> : undefined}
      />
      {done && (a.self_practice || current?.released_at) && <div className="bx-followup-wrap"><AssessmentFollowup assessment={a} /></div>}
      {!done ? (
        <div className="assessment-intro-wrap">
          <div className="card assessment-intro">
            <span className="assessment-intro-icon"><ClipboardCheck size={30} /></span>
            <Badge tone="blue">{kindLabels[a.kind] || "测评"}</Badge>
            <h2>{a.title}</h2>
            <p className="muted">{assessmentConfig(a).description || kindDescriptions[a.kind]}</p>
            <div className="intro-facts">
              <div><strong>{arr(data.questions).length || num(a.question_count)}</strong><span>题目数量</span></div>
              <div><strong>{timeLimitOf(a) || "不限"}</strong><span>{timeLimitOf(a) ? "分钟" : "时间限制"}</span></div>
              <div><strong className="intro-date">{a.due_at ? formatDate(a.due_at, false) : "不限"}</strong><span>截止日期</span></div>
            </div>
            <div className="intro-notes">
              <p><Check size={15} />{a.self_practice ? "自主练习，提交后立即查看答案和解析。" : "正式测评，教师批阅并公布后可查看成绩和解析。"}</p>
              <p><Check size={15} />作答过程中会自动保存答案。</p>
              {timeLimitOf(a) > 0 && <p><Clock size={15} />开始后计时，时间结束将自动提交。</p>}
              <p><Flag size={15} />可以标记不确定的题目，提交前再次检查。</p>
            </div>
            {returned && <div className="inline-note"><strong>教师退回，请修改后重新提交</strong><Markdown>{current.feedback}</Markdown></div>}
            {closed ? <div className="inline-note">这份测评已结束。</div> :
              notStarted ? <div className="inline-note">测评将于 {formatDate(a.start_at)} 开始。</div> :
              <Button className="btn-primary btn-lg" loading={busy} onClick={start}>{returned ? "修改并重新提交" : inProgress ? "继续作答" : "开始作答"}<ArrowRight size={16} /></Button>}
          </div>
        </div>
      ) : (
        <AttemptResult key={current.id} assessment={a} questions={arr(data.questions)} attempt={current} />
      )}

      {attempts.filter(attemptDone).length > 1 && (
        <Section title="历史作答" className="mt-lg" icon={<History size={17} />}>
          <div className="list">
            {attempts.filter(attemptDone).map((at, i) => (
              <button className={cx("list-row", current?.id === at.id && "active")} key={at.id} onClick={() => {
                setViewing(at);
                if (params.attempt !== at.id) setParams({ attempt: at.id }, true);
              }}>
                <span className="grow"><strong>第 {attempts.filter(attemptDone).length - i} 次作答</strong><small>{formatDate(at.submitted_at || at.started_at)}</small></span>
                <strong>{fmt(at.score)} 分</strong>
              </button>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

function AssessmentDetail({ id }: { id: string }) {
  const { staff, reportContext, params } = useApp();
  const requestedAttempt = params.attempt_id || "";
  const q = useData("assessments.get", { id, ...(requestedAttempt ? { attempt_id: requestedAttempt } : {}) });
  const a = q.data?.assessment;
  useEffect(() => {
    if (a?.course_id) reportContext({ courseId: a.course_id });
  }, [a?.course_id, reportContext]);
  if (!q.data) return <State q={q}>{null}</State>;
  return staff
    ? <TeacherAssessment data={q.data} reload={q.reload} />
    : <StudentAssessment data={q.data} reload={q.reload} />;
}

function ManualAssessment({ kind, onClose }: { kind: string; onClose: () => void }) {
  const { courses, courseId, navigate, params } = useApp();
  const [cid, setCid] = useState(courseId || courses[0]?.id || "");
  const [chapter, setChapter] = useState("");
  const detail = useData(cid ? "courses.get" : null, { course_id: cid });
  const [title, setTitle] = useState("");
  const [k, setK] = useState(kind);
  const [questions, setQuestions] = useState<any[]>([]);
  const [limit, setLimit] = useState(0);
  const [auto, setAuto] = useState(true);
  const { busy, run } = useActions();
  return (
    <Modal title="手动创建测评" onClose={onClose} size="lg" footer={
      <><button className="btn" onClick={onClose}>取消</button><Button className="btn-primary" loading={busy} disabled={!cid || !title.trim() || !questions.length} onClick={async () => {
        const r = await run("assessments.save", { course_id: cid, kind: k, title: title.trim(), questions, config: { time_limit: limit, chapter, auto_grade: auto } }, "测评草稿已保存");
        if (r) { onClose(); navigate("assessment", { id: r.id, kind: k, course: cid, ...agentOrigin(params) }); }
      }}>保存草稿</Button></>
    }>
      <div className="form-stack">
        <div className="form-grid">
          <Field label="所属课程" required><select className="select" value={cid} onChange={(e) => { setCid(e.target.value); setChapter(""); setQuestions([]); }}>{courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="测评类型"><select className="select" value={k} onChange={(e) => setK(e.target.value)}>{Object.entries(kindLabels).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
          <Field label="测评标题" required><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
          <Field label="时间限制（分钟）" hint="0 表示不限时"><input className="input" type="number" min={0} value={limit} onChange={(e) => setLimit(Number(e.target.value))} /></Field>
          <Field label="所属章节">
            <select className="select" value={chapter} onChange={(e) => setChapter(e.target.value)}>
              <option value="">全课程综合</option>
              {arr(detail.data?.chapters).map((c) => <option key={c.id} value={c.title}>{c.title}</option>)}
            </select>
          </Field>
        </div>
        <Toggle checked={auto} onChange={setAuto} label="自动评阅客观题" description="教师批阅后可选择公布成绩。" />
        <QuestionSetEditor courseId={cid} questions={questions} onChange={setQuestions} />
      </div>
    </Modal>
  );
}

export default function Assessments() {
  const { params } = useApp();
  const id = params.id || params.assessment_id || params.assessmentId || "";
  return (
    <>
      <AgentReturn />
      {id ? <AssessmentDetail key={id} id={id} /> : <AssessmentList />}
    </>
  );
}

function AssessmentList() {
  const { params, navigate, setParams, staff, courses } = useApp();
  const [course, setCourse] = useCourseFilter();
  const kind = params.kind && (kindLabels[params.kind] || params.kind === "history") ? params.kind : "pre";
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [manual, setManual] = useState(false);
  const q = useData("assessments.list", course ? { course_id: course } : {});
  const hubCourse = course || courses[0]?.id || "";

  const all = arr(q.data);
  const history = all.filter((a) => attemptDone(a.attempt))
    .sort((a, b) => String(b.attempt?.submitted_at || "").localeCompare(String(a.attempt?.submitted_at || "")));
  const list = (kind === "history" ? history : all.filter((a) => a.kind === kind)).filter((a) => {
    if (query && !`${a.title} ${a.course_name || ""}`.toLowerCase().includes(query.toLowerCase())) return false;
    if (status) {
      if (staff) return a.status === status;
      if (status === "todo") return !attemptDone(a.attempt) && a.status !== "closed";
      if (status === "done") return attemptDone(a.attempt);
    }
    return true;
  });

  const closeCreate = () => setParams({ create: null, topic: null, chapter: null, source: null }, true);

  return (
    <div className="page">
      <PageHeader
        title="测评中心"
        description={staff ? "发布正式测评、批阅答卷并公布成绩。" : "正式测评由教师批阅并公布成绩；自主练习提交后立即显示解析。"}
        actions={<>
          {staff && <button className="btn" onClick={() => setManual(true)}><Plus size={16} />手动创建</button>}
          <button className="btn btn-primary" onClick={() => setParams({ create: 1 })}><Sparkles size={16} />{staff ? "生成测评" : "创建练习"}</button>
        </>}
      />

      <div className="assessment-kinds">
        {Object.entries(kindLabels).map(([k, label]) => {
          const Icon = kindIcons[k];
          const items = all.filter((a) => a.kind === k);
          return (
            <button key={k} className={cx("assessment-kind", kind === k && "active")} onClick={() => navigate("assessment", { kind: k, course: course || undefined, ...agentOrigin(params) })}>
              <span className="row between"><Icon size={20} /><span>{items.length}</span></span>
              <strong>{label}</strong>
              <small>{kindDescriptions[k]}</small>
            </button>
          );
        })}
      </div>

      {["pre", "post", "ability"].includes(kind) && hubCourse && (
        <div className="bx-hub-section">
          {!course && courses.length > 0 && (
            <div className="bx-course-switch" aria-label="选择测评课程">
              {courses.map((c) => (
                <button key={c.id} className={cx("filter-chip", hubCourse === c.id && "active")} onClick={() => setCourse(c.id)}>{c.name}</button>
              ))}
            </div>
          )}
          <ChapterAssessments key={`${hubCourse}-${kind}`} courseId={hubCourse} phase={kind as "pre" | "post" | "ability"} />
        </div>
      )}

      {["pre", "post", "ability"].includes(kind) && (
        <div className="bx-list-heading">
          <h2>{staff ? "测评发布与批阅" : "教师发布的测评与作答记录"}</h2>
          <p className="muted small">{staff ? "审核草稿、发布给班级，并批阅学生提交的答卷。" : "完成教师布置的测评，查看成绩和教师反馈。"}</p>
        </div>
      )}

      <div className="card">
        <div className="card-toolbar wrap">
          <div className="row wrap">
            <CourseSelect value={course} onChange={setCourse} className="select-auto" />
            <select className="select select-auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="筛选状态">
              <option value="">全部状态</option>
              {staff ? <><option value="draft">草稿</option><option value="published">已发布</option><option value="closed">已结束</option></> :
                <><option value="todo">待完成</option><option value="done">已完成</option></>}
            </select>
          </div>
          <div className="row wrap">
            <SearchInput value={query} onChange={setQuery} placeholder="搜索测评" />
            {!staff && <button className={cx("btn", kind === "history" && "btn-soft")} onClick={() => navigate("assessment", { kind: "history", course: course || undefined })}><History size={15} />测评历史</button>}
          </div>
        </div>
        <State q={q}>
          {list.length ? (
            <div className="task-list">
              {list.map((a) => {
                const Icon = kindIcons[a.kind] || ClipboardCheck;
                const at = a.attempt;
                const stats = obj(a.stats);
                return (
                  <button className="task-item" key={a.id} onClick={() => navigate("assessment", { id: a.id, kind: a.kind, course: a.course_id, ...agentOrigin(params) })}>
                    <span className="list-icon large tone-blue"><Icon size={21} /></span>
                    <span className="grow task-main">
                      <span className="row wrap gap-sm">
                        <strong>{a.title}</strong>
                        {assessmentConfig(a).self_chapter && <Badge tone="teal">章节自主测评</Badge>}
                        {staff ? <Status value={a.status} /> :
                          at && !a.self_practice ? <GradeBadge state={at.grading_status || at.status} student /> :
                          at ? <Status value={at.status} label={["graded", "completed", "submitted"].includes(at.status) && !parseResults(at).some((r) => r.correct == null) ? "已完成" : undefined} /> :
                          a.status === "closed" ? <Status value="closed" /> : <Badge>未开始</Badge>}
                      </span>
                      <span className="task-meta">
                        <span>{a.course_name}</span>
                        <span>{num(a.question_count)} 道题</span>
                        <span><Clock size={13} />{timeLimitOf(a) ? `${timeLimitOf(a)} 分钟` : "不限时"}</span>
                        {a.due_at && <span>{dueText(a.due_at)}</span>}
                        {staff && arr(a.classes).length > 0 && <span><Users size={13} />{arr(a.classes).map((c) => c.name).join("、")}</span>}
                      </span>
                    </span>
                    <span className="task-side">
                      {staff ? (
                        <span className="small muted">
                          {num(stats.submitted ?? stats.completed ?? stats.attempts)} 人完成
                          {stats.avg_score != null && <><br />平均 {fmt(stats.avg_score)} 分</>}
                        </span>
                      ) : attemptDone(at) ? (
                        <span className="score-display small-score"><strong>{fmt(at.score)}</strong><span>分</span></span>
                      ) : <span className="text-btn">{at?.status === "in_progress" ? "继续作答" : "开始"}</span>}
                    </span>
                    <ChevronRight size={17} className="muted" />
                  </button>
                );
              })}
            </div>
          ) : (
            <Empty
              icon={<ClipboardCheck size={26} />}
              title={kind === "history" ? "暂无测评历史" : `暂无${kindLabels[kind]}`}
              description={staff ? "生成一份测评，审核题目后发布给班级。" : kind === "practice" ? "创建一组练习，检验自己对课程内容的理解。" : "教师发布测评后会显示在这里。"}
              action={(staff || kind === "practice") && <button className="btn btn-primary" onClick={() => setParams({ create: 1 })}>{staff ? "生成测评" : "创建练习"}</button>}
            />
          )}
        </State>
      </div>

      {params.create === "1" && (
        <GenerateAssessment
          initialKind={kind === "history" ? "practice" : kind}
          initialSource={params.source}
          onClose={closeCreate}
        />
      )}
      {manual && <ManualAssessment kind={kind === "history" ? "practice" : kind} onClose={() => setManual(false)} />}
    </div>
  );
}
