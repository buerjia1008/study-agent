"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Send, Sparkles, Undo2, Wand2 } from "lucide-react";
import { formatDate, rpc } from "../shared/api";
import {
  arr, AttachmentList, Badge, Button, cx, Field, fmt, fromLocalInput, Markdown,
  Modal, QuestionInput, Section, State, toast, Toggle, toLocalInput, useActions, useData,
} from "../shared/ui";
import { useApp } from "./context";
import "./grading.css";

export const gradeLabels: Record<string, [string, string]> = {
  missing: ["未提交", "default"],
  draft: ["草稿", "default"],
  in_progress: ["作答中", "blue"],
  returned: ["已退回", "red"],
  pending_review: ["待批阅", "amber"],
  reviewed: ["已批阅，待公布", "blue"],
  released: ["已公布", "green"],
};

export function GradeBadge({ state, student = false }: { state?: string; student?: boolean }) {
  const s = student && state === "reviewed" ? "pending_review" : state || "missing";
  const [label, tone] = gradeLabels[s] || ["未知状态", "default"];
  return <Badge tone={tone}>{label}</Badge>;
}

const sourceLabels: Record<string, string> = {
  auto: "自动评分", manual: "教师评分", ai: "已采用智能参考分", pending: "待评分", legacy: "历史评分",
};
const historyLabels: Record<string, string> = {
  submit: "学生提交", resubmit: "重新提交", save: "保存批阅草稿", review: "完成批阅",
  release: "公布成绩", withdraw: "撤回成绩", return: "退回修改", auto_grade: "自动评分",
  ai_suggest: "生成智能参考分", regrade: "重新评分", appeal: "提出申诉", appeal_resolve: "处理申诉",
};

export function GradingPanel({
  taskType, recordId, onChanged, onNext,
}: {
  taskType: "homework" | "assessment"; recordId: string; onChanged?: () => void; onNext?: () => void;
}) {
  const q = useData("grading.get", { task_type: taskType, record_id: recordId });
  if (!q.data) return <State q={q}>{null}</State>;
  return <GradingEditor key={`${recordId}-${q.data.state}-${q.data.grading?.revision ?? ""}-${JSON.stringify(arr(q.data.grading?.items).map((i) => i.ai?.created_at || ""))}`}
    data={q.data} reload={q.reload} onChanged={onChanged} onNext={onNext} />;
}

function GradingEditor({
  data, reload, onChanged, onNext,
}: {
  data: any; reload: () => void; onChanged?: () => void; onNext?: () => void;
}) {
  const { staff, openFile } = useApp();
  const ref = { task_type: data.task_type, record_id: data.record.id };
  const questions = arr(data.questions);
  const items = arr(data.grading?.items);
  const [scores, setScores] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((i) => [i.question_id, i.score == null ? "" : String(i.score)])),
  );
  const [comments, setComments] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((i) => [i.question_id, i.feedback || ""])),
  );
  const [adopted, setAdopted] = useState<Record<string, boolean>>({});
  const [feedback, setFeedback] = useState<string>(data.feedback || "");
  const [override, setOverride] = useState<string>(data.grading?.total_override != null ? String(data.grading.total_override) : "");
  const [useOverride, setUseOverride] = useState<boolean>(data.grading?.total_override != null);
  const [returning, setReturning] = useState(false);
  const [returnReason, setReturnReason] = useState("");
  const [aiBusy, setAiBusy] = useState("");
  const [aiError, setAiError] = useState("");
  const { busy, run, confirm } = useActions();

  if (!staff) return <StudentGrade data={data} reload={reload} />;

  const changed = () => { reload(); onChanged?.(); };
  const returned = data.state === "returned";
  const totalPoints = items.reduce((n, i) => n + Number(i.max_score || 0), 0);
  const earned = items.reduce((n, i) => n + (scores[i.question_id] === "" || scores[i.question_id] == null ? 0 : Number(scores[i.question_id])), 0);
  const calculated = totalPoints ? Math.round(earned / totalPoints * Number(data.task.max_score) * 10) / 10 : 0;
  const missing = items.filter((i) => scores[i.question_id] == null || scores[i.question_id] === "").length;

  function payload() {
    const entries: any[] = [];
    for (const i of items) {
      const value = scores[i.question_id] ?? "";
      const entry: any = { question_id: i.question_id, feedback: comments[i.question_id] || "" };
      if (value !== "") {
        const n = Number(value);
        if (!Number.isFinite(n) || n < 0 || n > Number(i.max_score)) {
          toast(`第 ${items.indexOf(i) + 1} 题分数应在 0 到 ${i.max_score} 之间`, "error");
          return null;
        }
        entry.score = n;
        if (adopted[i.question_id]) entry.adopt_ai = true;
      } else if (i.score != null) {
        entry.score = null;
      }
      entries.push(entry);
    }
    let total: number | null = null;
    if (useOverride) {
      total = Number(override);
      if (override === "" || !Number.isFinite(total) || total < 0 || total > Number(data.task.max_score)) {
        toast(`总分应在 0 到 ${data.task.max_score} 之间`, "error");
        return null;
      }
    }
    return {
      ...ref, item_scores: entries, feedback, total_score: total, allow_clear: true,
      revision: data.grading?.revision,
    };
  }

  async function save(review: boolean) {
    const p = payload();
    if (!p) return;
    if (review && !useOverride && missing) return toast(`还有 ${missing} 道题未评分`, "error");
    if (data.state === "released" && !(await confirm({
      title: "修改已公布的成绩",
      message: "保存后将撤回当前成绩，学生暂时无法查看。完成重新批阅并再次公布后，学生才能看到新成绩。",
      confirmText: "保存并撤回", danger: false,
    }))) return;
    const r = await run(review ? "grading.review" : "grading.save", p, review ? "已完成批阅，成绩尚未公布" : "批阅草稿已保存");
    if (r) changed();
  }

  async function simple(action: string, message: string, extra: any = {}) {
    const r = await run(action, { ...ref, ...extra }, message);
    if (r) changed();
  }

  async function suggest(questionId?: string) {
    setAiBusy(questionId || "all");
    setAiError("");
    try {
      const dirty = hasDirty();
      if (dirty) {
        const p = payload();
        if (!p) return;
        if (data.state === "released") {
          setAiError("请先撤回已公布的成绩，或放弃未保存的修改后再生成智能参考分。");
          return;
        }
        await rpc("grading.save", p);
      }
      const r = await rpc<any>("grading.ai", { ...ref, ...(questionId ? { question_id: questionId } : {}) });
      if (!r.ok) {
        setAiError(r.error || "智能评分暂时不可用，请手动评分。");
      } else toast(`已生成 ${arr(r.items).length} 道题的智能参考分`);
      changed();
    } catch (e: any) {
      setAiError(e?.message || "智能评分失败，请手动评分。");
    } finally {
      setAiBusy("");
    }
  }

  function hasDirty() {
    if (feedback !== (data.feedback || "")) return true;
    if (useOverride !== (data.grading?.total_override != null)) return true;
    if (useOverride && Number(override) !== Number(data.grading?.total_override)) return true;
    return items.some((i) =>
      String(scores[i.question_id] ?? "") !== String(i.score ?? "") ||
      (comments[i.question_id] || "") !== (i.feedback || ""),
    );
  }

  function adopt(i: any) {
    if (!i.ai) return;
    setScores((s) => ({ ...s, [i.question_id]: String(i.ai.score) }));
    setComments((c) => ({ ...c, [i.question_id]: c[i.question_id] || i.ai.analysis }));
    setAdopted((a) => ({ ...a, [i.question_id]: true }));
  }

  const aiAvailable = questions.some((q) => !q.manual_only && (q.type === "essay" || !["single", "multi", "judge", "fill"].includes(q.type) || (q.type === "fill" && !q.answer)));

  return (
    <div className="col gap-lg grading-scope">
      <Section
        title={<span className="row wrap">{data.record.real_name}<GradeBadge state={data.state} /></span>}
        subtitle={[data.task.title, data.record.student_no, data.record.submitted_at && `提交于 ${formatDate(data.record.submitted_at)}`].filter(Boolean).join(" · ")}
        action={!returned && <div className="row wrap gap-xs">
          <Button className="btn-sm" disabled={busy || !!aiBusy} onClick={async () => {
            if (data.state === "released" && !(await confirm({ title: "重新自动评分", message: "重新评分会撤回已公布的成绩，并保留教师手动修改的分数。", confirmText: "重新评分", danger: false }))) return;
            await simple("grading.auto", "已完成客观题自动评分", { preserve_manual: true });
          }}><Wand2 size={14} />自动评分</Button>
          {aiAvailable && <Button className="btn-sm btn-soft" loading={aiBusy === "all"} disabled={busy || !!aiBusy} onClick={() => void suggest()}><Sparkles size={14} />智能参考评分</Button>}
        </div>}
      >
        {aiError && <div className="inline-note grading-error">{aiError}</div>}
        {data.state === "released" && <div className="inline-note">成绩已于 {formatDate(data.released_at)} 公布。修改成绩后需要重新批阅并公布。</div>}
        {returned ? <div className="inline-note">已退回学生修改：{data.feedback}</div> : null}

        <div className="col gap-lg">
          {questions.map((q, index) => {
            const item = items.find((i) => i.question_id === q.id);
            const content = q.id === "__content__";
            return (
              <div className="question-block grading-question" key={q.id}>
                {content ? <h4 className="minor-title">整体作答</h4> :
                  <QuestionInput q={q} index={index} value={data.record.answers?.[q.id] || ""} disabled showAnswer />}
                {q.manual_only && <div><Badge tone="amber">仅教师人工评分</Badge></div>}
                {item && !returned && <>
                  {item.ai && (
                    <div className="ai-suggestion">
                      <div className="row between wrap">
                        <strong><Sparkles size={15} /> 智能参考分：{fmt(item.ai.score)} / {fmt(item.max_score)}</strong>
                        <button type="button" className="btn btn-sm" onClick={() => adopt(item)}>采用参考分</button>
                      </div>
                      <Markdown>{item.ai.analysis}</Markdown>
                    </div>
                  )}
                  <div className="grading-item-controls">
                    <label className="row gap-xs">
                      <span>得分</span>
                      <input className="input grading-score" type="number" min={0} max={item.max_score} step={0.5}
                        aria-label={`第 ${index + 1} 题得分`} value={scores[q.id] ?? ""} placeholder="待评分"
                        onChange={(e) => {
                          setScores((s) => ({ ...s, [q.id]: e.target.value }));
                          setAdopted((a) => ({ ...a, [q.id]: false }));
                        }} />
                      <span className="muted">/ {fmt(item.max_score)}</span>
                    </label>
                    <Badge>{sourceLabels[item.source] || "待评分"}</Badge>
                    {!q.manual_only && (q.type === "essay" || (q.type === "fill" && !q.answer)) &&
                      <button type="button" className="text-btn" disabled={!!aiBusy || busy} onClick={() => void suggest(q.id)}>
                        <Sparkles size={13} />{aiBusy === q.id ? "正在生成…" : "生成本题参考分"}
                      </button>}
                  </div>
                  <input className="input" aria-label={`第 ${index + 1} 题评语`} placeholder="本题评语（可选）"
                    value={comments[q.id] || ""} onChange={(e) => setComments((c) => ({ ...c, [q.id]: e.target.value }))} />
                </>}
              </div>
            );
          })}
          {data.task_type === "homework" && (
            <div>
              <h4 className="minor-title">{questions[0]?.id === "__content__" ? "学生作答" : "学生补充说明"}</h4>
              {data.record.content ? <Markdown>{data.record.content}</Markdown> : <p className="muted">未填写文字内容</p>}
            </div>
          )}
          {arr(data.record.attachments).length > 0 && <div>
            <h4 className="minor-title">提交附件</h4>
            <AttachmentList files={arr(data.record.attachments)} onOpen={(f) => openFile(f)} />
          </div>}
        </div>
      </Section>

      {!returned && <Section title="批阅与公布">
        <div className="form-stack">
          {data.task.rubric && <details className="details"><summary>评分标准</summary><Markdown>{data.task.rubric}</Markdown></details>}
          <div className="grading-total">
            <div><span className="muted small">{useOverride ? "教师指定总分" : "按题目分值折算"}</span>
              <div className="score-display"><strong>{fmt(useOverride ? (override === "" ? null : Number(override)) : calculated)}</strong><span>/ {fmt(data.task.max_score)}</span></div>
            </div>
            <div className="muted small">{missing ? `${missing} 道题待评分` : "所有题目均已评分"}<br />题目得分按比例换算为任务满分。</div>
          </div>
          <Toggle checked={useOverride} onChange={(v) => { setUseOverride(v); if (v && override === "") setOverride(String(calculated)); }}
            label="直接指定总分" description="适用于需要整体调整成绩的情况，最终成绩以指定总分为准。" />
          {useOverride && <Field label={`总分（满分 ${fmt(data.task.max_score)} 分）`}>
            <input className="input score-input" type="number" min={0} max={data.task.max_score} step={0.5} value={override} onChange={(e) => setOverride(e.target.value)} />
          </Field>}
          <Field label="总体评语"><textarea className="textarea" rows={3} value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="指出优点、问题和改进建议" /></Field>
          <div className="form-footer wrap">
            <Button disabled={busy || !!aiBusy} onClick={() => setReturning(true)}><Undo2 size={15} />退回修改</Button>
            <Button disabled={busy || !!aiBusy} onClick={() => void save(false)}>保存批阅草稿</Button>
            <Button className={data.state === "reviewed" && !hasDirty() ? "" : "btn-primary"} loading={busy} disabled={!!aiBusy} onClick={() => void save(true)}><CheckCircle2 size={15} />完成批阅</Button>
            {(data.state === "reviewed") && <Button className="btn-primary" disabled={busy || hasDirty()} onClick={() => void simple("grading.release", "成绩已公布")}><Send size={15} />公布成绩</Button>}
            {data.state === "released" && <Button disabled={busy} onClick={async () => {
              if (await confirm({ title: "撤回成绩", message: "撤回后学生将无法查看这份成绩，可再次公布。", confirmText: "撤回", danger: false }))
                await simple("grading.withdraw", "成绩已撤回");
            }}>撤回成绩</Button>}
            {onNext && <button className="btn" onClick={onNext}>下一份</button>}
          </div>
          {data.state === "reviewed" && hasDirty() && <p className="muted small">有未保存的修改，请先完成批阅再公布成绩。</p>}
        </div>
      </Section>}

      {arr(data.appeals).length > 0 && <Section title="成绩申诉">
        <div className="col">{arr(data.appeals).map((a) => <AppealCard key={a.id} appeal={a} onChanged={changed} />)}</div>
      </Section>}

      {arr(data.history).length > 0 && <details className="details card grading-history">
        <summary>批阅记录（{arr(data.history).length}）</summary>
        <div className="col gap-sm mt">
          {arr(data.history).map((h) => <div className="row between wrap small" key={h.id}>
            <span>{historyLabels[h.action] || h.action} · {h.actor_name || "系统"}</span>
            <span className="muted">{formatDate(h.created_at)}{h.detail?.score != null ? ` · ${fmt(h.detail.score)} 分` : ""}</span>
          </div>)}
        </div>
      </details>}

      {returning && <Modal title="退回修改" description="学生将看到退回原因，并可以修改后重新提交。" onClose={() => setReturning(false)} size="sm" footer={
        <><button className="btn" onClick={() => setReturning(false)}>取消</button>
          <Button className="btn-primary" loading={busy} disabled={!returnReason.trim()} onClick={async () => {
            const r = await run("grading.return", { ...ref, feedback: returnReason }, "已退回学生修改");
            if (r) { setReturning(false); changed(); }
          }}>退回修改</Button></>
      }>
        <Field label="退回原因" required><textarea className="textarea" rows={4} value={returnReason} onChange={(e) => setReturnReason(e.target.value)} /></Field>
      </Modal>}
    </div>
  );
}

export function StudentGrade({ data, reload }: { data: any; reload?: () => void }) {
  const [appealing, setAppealing] = useState(false);
  const released = data.state === "released";
  const results = arr(data.results);
  return (
    <div className="col gap-lg grading-scope">
      <section className={cx("card feedback-card", data.state === "returned" && "returned")}>
        <div className="row between wrap">
          <div><h2>{data.task.title}</h2><div className="mt"><GradeBadge state={data.state} student /></div></div>
          <div className="score-display"><strong>{released ? fmt(data.score) : "—"}</strong><span>/ {fmt(data.task.max_score)}</span></div>
        </div>
        {released ? (data.feedback ? <Markdown>{data.feedback}</Markdown> : <p className="muted">教师未填写总体评语。</p>) :
          data.state === "returned" ? <Markdown>{data.feedback}</Markdown> :
          <p className="muted">待批阅。教师完成批阅并公布成绩后，可查看得分、答案和评语。</p>}
        {released && <div className="mt"><button className="btn btn-sm" onClick={() => setAppealing(true)}>申诉成绩</button></div>}
      </section>
      {arr(data.questions).map((q, i) => {
        const r = results.find((x) => x.question_id === q.id);
        return <div className="card question-card" key={q.id}>
          {q.id === "__content__" ? <Markdown>{data.record.content || "未填写文字内容"}</Markdown> :
            <QuestionInput q={q} index={i} value={data.record.answers?.[q.id] || ""} disabled result={released ? r : undefined} showAnswer={released && q.answer !== undefined} />}
          {released && r && <div className="question-score">得分 {fmt(r.score)} / {fmt(r.max_score)}</div>}
        </div>;
      })}
      {arr(data.appeals).length > 0 && <Section title="我的申诉"><div className="col">{arr(data.appeals).map((a) => <AppealCard key={a.id} appeal={a} onChanged={reload} />)}</div></Section>}
      {appealing && <AppealDialog taskType={data.task_type} recordId={data.record.id} questions={arr(data.questions)} onClose={() => setAppealing(false)} onDone={reload} />}
    </div>
  );
}

export function AppealDialog({
  taskType, recordId, questions = [], onClose, onDone,
}: {
  taskType: "homework" | "assessment"; recordId: string; questions?: any[]; onClose: () => void; onDone?: () => void;
}) {
  const [question, setQuestion] = useState("");
  const [content, setContent] = useState("");
  const { busy, run } = useActions();
  return <Modal title="申诉成绩" description="说明需要复核的内容，教师处理后会通知你。" onClose={onClose} footer={
    <><button className="btn" onClick={onClose}>取消</button><Button className="btn-primary" loading={busy} disabled={!content.trim()} onClick={async () => {
      const r = await run("appeals.create", { task_type: taskType, record_id: recordId, question_id: question, content }, "申诉已提交");
      if (r) { onDone?.(); onClose(); }
    }}>提交申诉</Button></>
  }>
    <div className="form-stack">
      <Field label="申诉范围"><select className="select" value={question} onChange={(e) => setQuestion(e.target.value)}>
        <option value="">整体成绩</option>
        {questions.map((q, i) => <option key={q.id} value={q.id}>{q.id === "__content__" ? "整体作答" : `第 ${i + 1} 题：${String(q.stem || "").slice(0, 40)}`}</option>)}
      </select></Field>
      <Field label="申诉理由" required><textarea className="textarea" rows={5} value={content} onChange={(e) => setContent(e.target.value)} placeholder="请说明你的理由" /></Field>
    </div>
  </Modal>;
}

export function AppealCard({ appeal, onChanged, onOpen }: { appeal: any; onChanged?: () => void; onOpen?: () => void }) {
  const { staff } = useApp();
  const [response, setResponse] = useState("");
  const [reopen, setReopen] = useState(false);
  const { busy, run } = useActions();
  const labels: Record<string, [string, string]> = {
    pending: ["待处理", "amber"], accepted: ["已接受", "green"], rejected: ["未通过", "red"], cancelled: ["已撤销", "default"],
  };
  const label = labels[appeal.status] || [appeal.status, "default"];
  async function resolve(status: string) {
    if (!response.trim()) return toast("请填写处理回复", "error");
    const r = await run("appeals.resolve", { id: appeal.id, status, response, reopen: status === "accepted" && reopen }, "申诉已处理");
    if (r) onChanged?.();
  }
  return <div className="appeal-card">
    <div className="row between wrap">
      <div className="row wrap gap-sm"><strong>{appeal.title}</strong>{staff && <span className="muted small">{appeal.real_name}</span>}</div>
      <Badge tone={label[1]}>{label[0]}</Badge>
    </div>
    {appeal.question_stem && <div className="muted small">相关题目：{appeal.question_stem}</div>}
    <p className="grading-pre">{appeal.content}</p>
    <div className="muted small">{formatDate(appeal.created_at)}</div>
    {appeal.response && <div className="answer-explain"><strong>教师回复：</strong>{appeal.response}</div>}
    {staff && appeal.status === "pending" && <div className="form-stack">
      <textarea className="textarea" rows={2} aria-label="处理回复" placeholder="填写处理回复" value={response} onChange={(e) => setResponse(e.target.value)} />
      <label className="row gap-xs small"><input type="checkbox" checked={reopen} onChange={(e) => setReopen(e.target.checked)} />接受申诉时撤回成绩并重新批阅</label>
      <div className="row wrap">
        <Button className="btn-sm btn-primary" loading={busy} onClick={() => void resolve("accepted")}>接受申诉</Button>
        <Button className="btn-sm" disabled={busy} onClick={() => void resolve("rejected")}>驳回申诉</Button>
      </div>
    </div>}
    <div className="row wrap">
      {onOpen && <button className="btn btn-sm" onClick={onOpen}>查看答卷</button>}
      {!staff && appeal.status === "pending" && <Button className="btn-sm" disabled={busy} onClick={async () => {
        if (await run("appeals.cancel", { id: appeal.id }, "申诉已撤销")) onChanged?.();
      }}>撤销申诉</Button>}
    </div>
  </div>;
}

export function CorrectionDialog({
  taskType, taskId, questions, initialId, onClose, onDone,
}: {
  taskType: "homework" | "assessment"; taskId: string; questions: any[]; initialId?: string;
  onClose: () => void; onDone?: () => void;
}) {
  const [qid, setQid] = useState(initialId || questions[0]?.id || "");
  const q = questions.find((x) => x.id === qid);
  const [answer, setAnswer] = useState<string>(q?.answer || "");
  const [accepted, setAccepted] = useState<string>(arr(q?.accepted_answers).join("\n"));
  const [explanation, setExplanation] = useState<string>(q?.explanation || "");
  const [preserve, setPreserve] = useState(true);
  const [updateBank, setUpdateBank] = useState(false);
  const { busy, run } = useActions();

  useEffect(() => {
    setAnswer(q?.answer || "");
    setAccepted(arr(q?.accepted_answers).join("\n"));
    setExplanation(q?.explanation || "");
  }, [qid]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    if (!answer.trim()) return toast("请填写正确答案", "error");
    const r = await run("grading.correct", {
      task_type: taskType, task_id: taskId, question_id: qid, answer,
      accepted_answers: accepted.split("\n").map((s) => s.trim()).filter(Boolean),
      explanation, preserve_manual: preserve, update_bank: updateBank,
    });
    if (r) {
      toast(`答案已更正，已重新评分 ${r.count} 份提交`);
      onDone?.();
      onClose();
    }
  }

  return <Modal title="更正标准答案并重新评分" description="重新评分后的提交将回到待批阅状态，已公布的相关成绩会撤回。" onClose={onClose} size="lg" footer={
    <><button className="btn" onClick={onClose}>取消</button><Button className="btn-primary" loading={busy} disabled={!q} onClick={() => void save()}>更正并重新评分</Button></>
  }>
    <div className="form-stack">
      <Field label="选择题目"><select className="select" value={qid} onChange={(e) => setQid(e.target.value)}>
        {questions.map((x, i) => <option key={x.id} value={x.id}>第 {i + 1} 题：{String(x.stem || "").slice(0, 60)}</option>)}
      </select></Field>
      {q && <>
        <div className="question-block"><QuestionInput q={q} disabled showAnswer /></div>
        {q.type === "single" || q.type === "judge" ? (
          <Field label="更正后的答案" required><select className="select" value={answer} onChange={(e) => setAnswer(e.target.value)}>
            <option value="">请选择</option>
            {Object.entries(q.type === "judge" ? { 正确: "正确", 错误: "错误" } : q.options || {}).map(([k, v]) =>
              <option key={k} value={k}>{q.type === "judge" ? k : `${k}. ${String(v)}`}</option>)}
          </select></Field>
        ) : q.type === "multi" ? (
          <div className="field"><span className="field-label">更正后的答案</span>
            <div className="row wrap">{Object.entries(q.options || {}).map(([k, v]) => {
              const selected = answer.split(",").filter(Boolean);
              return <label key={k} className="row gap-xs"><input type="checkbox" checked={selected.includes(k)} onChange={(e) => {
                const next = e.target.checked ? [...selected, k] : selected.filter((x) => x !== k);
                setAnswer(next.sort().join(","));
              }} />{k}. {String(v)}</label>;
            })}</div>
          </div>
        ) : <Field label="更正后的答案" required><textarea className="textarea" rows={3} value={answer} onChange={(e) => setAnswer(e.target.value)} /></Field>}
        {q.type === "fill" && <Field label="其他可接受答案" hint="每行填写一个可接受的完整答案。"><textarea className="textarea" rows={3} value={accepted} onChange={(e) => setAccepted(e.target.value)} /></Field>}
        <Field label="答案解析"><textarea className="textarea" rows={3} value={explanation} onChange={(e) => setExplanation(e.target.value)} /></Field>
        <Field label="教师手动评分">
          <select className="select" value={preserve ? "keep" : "reset"} onChange={(e) => setPreserve(e.target.value === "keep")}>
            <option value="keep">保留教师手动评分</option>
            <option value="reset">不保留，按更正后的答案重新评分</option>
          </select>
        </Field>
        <label className="row gap-xs"><input type="checkbox" checked={updateBank} onChange={(e) => setUpdateBank(e.target.checked)} />同步更新题库中的同一道题</label>
      </>}
    </div>
  </Modal>;
}

export function ExtendDialog({
  taskType, task, onClose,
}: {
  taskType: "homework" | "assessment"; task: any; onClose: () => void;
}) {
  const [due, setDue] = useState(() => {
    const base = Math.max(Date.now(), task.due_at ? Date.parse(task.due_at) : 0);
    return toLocalInput(new Date(base + 86400000).toISOString());
  });
  const [reopen, setReopen] = useState(task.status === "closed");
  const { busy, run } = useActions();
  return <Modal title="延长截止时间" description={task.title} onClose={onClose} size="sm" footer={
    <><button className="btn" onClick={onClose}>取消</button><Button className="btn-primary" loading={busy} disabled={!due} onClick={async () => {
      if (await run("tasks.extend", { task_type: taskType, id: task.id, due_at: fromLocalInput(due), reopen }, "截止时间已延长")) onClose();
    }}>确认延长</Button></>
  }>
    <div className="form-stack">
      <div className="muted small">当前截止时间：{task.due_at ? formatDate(task.due_at) : "无截止时间"}</div>
      <Field label="新的截止时间" required><input className="input" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
      {task.status === "closed" && <label className="row gap-xs"><input type="checkbox" checked={reopen} onChange={(e) => setReopen(e.target.checked)} />同时重新开放任务</label>}
    </div>
  </Modal>;
}

export function TaskGradingActions({
  taskType, taskId, records, onChanged,
}: {
  taskType: "homework" | "assessment"; taskId: string; records: any[]; onChanged?: () => void;
}) {
  const { busy, run, confirm } = useActions();
  const pending = records.filter((r) => r.grading_status === "pending_review");
  const reviewed = records.filter((r) => r.grading_status === "reviewed");
  const released = records.filter((r) => r.grading_status === "released");
  async function runBatch(action: string, state: string, label: string) {
    if (!(await confirm({ title: label, message: action === "grading.review"
        ? "将对已完成全部评分的提交确认批阅，尚未完成评分的提交会跳过。批阅后仍需公布成绩。"
        : action === "grading.release"
          ? "将公布该任务中所有已批阅的成绩，学生随后可以查看。"
          : "将撤回该任务中所有已公布的成绩，学生将暂时无法查看。", confirmText: label, danger: false }))) return;
    const r = await run(action, { task_type: taskType, task_id: taskId, all: true, state });
    if (r) {
      toast(`${label}：成功 ${r.count} 份${arr(r.skipped).length ? `，跳过 ${arr(r.skipped).length} 份` : ""}`);
      onChanged?.();
    }
  }
  return <div className="row wrap">
    <Button className="btn-sm" disabled={busy || !pending.length} onClick={() => void runBatch("grading.review", "pending_review", "批量完成批阅")}>批量完成批阅（{pending.length}）</Button>
    <Button className="btn-sm btn-primary" disabled={busy || !reviewed.length} onClick={() => void runBatch("grading.release", "reviewed", "批量公布成绩")}>批量公布（{reviewed.length}）</Button>
    <Button className="btn-sm" disabled={busy || !released.length} onClick={() => void runBatch("grading.withdraw", "released", "批量撤回成绩")}>撤回已公布（{released.length}）</Button>
  </div>;
}
