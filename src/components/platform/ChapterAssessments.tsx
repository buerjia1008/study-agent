"use client";

import { useState } from "react";
import {
  ArrowRight, Brain, CheckCircle2, ClipboardCheck, RotateCcw, TrendingDown, TrendingUp,
} from "lucide-react";
import { rpc } from "../shared/api";
import {
  arr, Badge, Button, cx, Empty, fmt, invalidate, Modal, Progress, State, toastError, useData,
} from "../shared/ui";
import { useApp } from "./context";
import { agentOrigin } from "./AgentReturn";

type Phase = "pre" | "post" | "ability";
const labels: Record<Phase, string> = { pre: "学前测评", post: "学后测评", ability: "能力测评" };

export function useChapterStart() {
  const { navigate, params } = useApp();
  const [starting, setStarting] = useState("");
  async function start(courseId: string, kind: Phase, chapter?: string, retake = false) {
    if (starting) return;
    const key = `${kind}:${chapter || ""}`;
    setStarting(key);
    try {
      const r = await rpc("assessments.chapterStart", { course_id: courseId, kind, chapter: chapter || undefined, retake });
      invalidate();
      navigate("assessment", {
        id: r.id, kind, course: courseId,
        ...(r.attempt_id && !r.completed ? { take: 1 } : {}),
        ...agentOrigin(params),
      });
    } catch (e) {
      toastError(e);
    } finally {
      setStarting("");
    }
  }
  return { starting, start };
}

function Delta({ value }: { value: number | null | undefined }) {
  if (value == null) return <span className="muted">—</span>;
  return (
    <span className={cx("bx-delta", value > 0 ? "up" : value < 0 ? "down" : "")}>
      {value > 0 ? <TrendingUp size={15} /> : value < 0 ? <TrendingDown size={15} /> : null}
      {value > 0 ? "+" : ""}{fmt(value)} 分
    </span>
  );
}

function Comparison({ chapter, onClose }: { chapter: any; onClose: () => void }) {
  const { navigate, params } = useApp();
  const course = chapter.courseId;
  const open = (r: any) => navigate("assessment", { id: r.assessment_id, kind: r.kind, course, ...agentOrigin(params) });
  return (
    <Modal title={`${chapter.title} · 前后对比`} onClose={onClose} size="lg">
      <div className="col gap-lg">
        <div className="bx-compare-summary">
          {(["pre", "post"] as const).map((k) => {
            const p = chapter[k];
            const score = p.result ? p.result.score : p.score;
            return (
              <div key={k} className="bx-compare-score">
                <span>{labels[k]}</span>
                <strong>{fmt(score)}<small> 分</small></strong>
                {p.result && <>
                  <small className="muted">{p.result.derived ? "根据课程综合测评中的本章题目计算" : p.result.title}</small>
                  <button className="text-btn" onClick={() => open(p.result)}>查看答卷<ArrowRight size={13} /></button>
                </>}
              </div>
            );
          })}
          <div className="bx-compare-score"><span>成绩变化</span><Delta value={chapter.comparison?.delta} /></div>
        </div>
        {arr(chapter.comparison?.knowledge).length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>知识点</th><th>学前</th><th>学后</th><th>变化</th></tr></thead>
              <tbody>
                {arr(chapter.comparison.knowledge).map((k) => (
                  <tr key={k.kp}>
                    <td>{k.kp}</td>
                    <td>{k.pre == null ? "—" : `${fmt(k.pre)}%`}</td>
                    <td>{k.post == null ? "—" : `${fmt(k.post)}%`}</td>
                    <td>{k.pre != null && k.post != null ? <Delta value={Math.round((k.post - k.pre) * 10) / 10} /> : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {chapter.comparison?.delta != null && (
          <div className="inline-note">
            {chapter.comparison.delta > 0
              ? "学后成绩有所提升。可以结合错题继续巩固尚未掌握的知识点。"
              : chapter.comparison.delta === 0
                ? "两次测评成绩相同。建议回顾本章重点，再进行针对性练习。"
                : "学后成绩低于学前成绩。建议重新阅读本章资料，复习错题后再进行测评。"}
          </div>
        )}
        <div className="form-footer">
          <button className="btn" onClick={onClose}>关闭</button>
          {chapter.id && <button className="btn btn-primary" onClick={() => navigate("course", { id: course, tab: "content", chapter: chapter.id })}>复习本章内容</button>}
        </div>
      </div>
    </Modal>
  );
}

function PhaseCell({
  courseId, chapter, phase, active, data, starter,
}: {
  courseId: string; chapter?: any; phase: Phase; active: boolean; data: any; starter: ReturnType<typeof useChapterStart>;
}) {
  const { staff, navigate, params } = useApp();
  const key = `${phase}:${chapter?.id || ""}`;
  const open = (id: string) => navigate("assessment", { id, kind: phase, course: courseId, ...agentOrigin(params) });
  if (!data) return null;

  if (staff) {
    return (
      <div className={cx("bx-phase-cell", active && "current")}>
        <div className="row between"><span>{labels[phase]}</span><strong>{data.score != null ? `${fmt(data.score)} 分` : "—"}</strong></div>
        <small>{data.completed_count || 0} / {data.student_count || 0} 名学生已完成</small>
        <div className="row wrap gap-xs">
          <button className="text-btn" onClick={() => navigate("assessment", {
            course: courseId, kind: phase, create: 1, chapter: chapter?.title || undefined,
          })}>{chapter ? "创建本章测评" : "创建综合测评"}</button>
        </div>
      </div>
    );
  }

  const result = data.result;
  const inProgress = data.active;
  const available = chapter ? chapter.available : data.available;
  const assignedPending = arr(data.assigned).some((a) => a.status === "published" && (!a.attempt || a.attempt.status === "in_progress"));
  return (
    <div className={cx("bx-phase-cell", active && "current")}>
      <div className="row between">
        <span>{labels[phase]}</span>
        {result ? (
          <strong>{result.score != null ? `${fmt(result.score)} 分` : "待批改"}</strong>
        ) : <small>{inProgress ? "作答中" : "未完成"}</small>}
      </div>
      {result && <Progress value={result.score ?? 0} color={phase === "pre" ? "#3b82f6" : "#0d9488"} />}
      {result?.derived && <small>来自课程综合测评</small>}
      <div className="row wrap gap-xs">
        {inProgress ? (
          <button className="btn btn-primary btn-sm" onClick={() => navigate("assessment", {
            id: inProgress.assessment_id, kind: phase, course: courseId, take: 1, ...agentOrigin(params),
          })}>继续作答</button>
        ) : result && !result.derived ? (
          <>
            <button className="btn btn-sm" onClick={() => open(result.assessment_id)}>查看结果</button>
            <Button className="btn-sm btn-ghost" disabled={!!starter.starting} loading={starter.starting === key}
              onClick={() => void starter.start(courseId, phase, chapter?.id, true)}>
              <RotateCcw size={13} />再测一次
            </Button>
          </>
        ) : (
          <>
            <Button
              className={cx("btn-sm", active ? "btn-primary" : "")}
              disabled={!!starter.starting || (!available && !assignedPending && !chapter?.ai_available && !data.ai_available)}
              loading={starter.starting === key}
              onClick={() => void starter.start(courseId, phase, chapter?.id)}
            >开始{labels[phase]}</Button>
            {result && <button className="text-btn" onClick={() => open(result.assessment_id)}>查看结果</button>}
          </>
        )}
      </div>
      {!available && !result && !inProgress && !assignedPending && !chapter?.ai_available && !data.ai_available &&
        <small>暂无可用题目</small>}
    </div>
  );
}

export default function ChapterAssessments({ courseId, phase }: { courseId: string; phase: Phase }) {
  const { navigate, params, staff } = useApp();
  const q = useData("assessments.chapters", { course_id: courseId });
  const starter = useChapterStart();
  const [compare, setCompare] = useState<any>(null);
  const [filter, setFilter] = useState("all");

  return (
    <State q={q}>
      {q.data && (() => {
        const d = q.data;
        const chapters = arr(d.chapters).map((c) => ({ ...c, courseId, ai_available: d.ai_available }));
        const completed = (c: any, k: Phase) => staff ? Number(c[k]?.completed_count || 0) > 0 : !!c[k]?.result;
        const compared = chapters.filter((c) => c.comparison?.delta != null);
        const average = compared.length ? compared.reduce((s, c) => s + Number(c.comparison.delta), 0) / compared.length : null;
        const focus = params.chapter;
        let visible = chapters;
        if (phase !== "ability" && !staff && filter !== "all") {
          visible = chapters.filter((c) => filter === "done" ? completed(c, phase) : !completed(c, phase));
        }

        if (phase === "ability") {
          const a = { ...d.ability, ai_available: d.ai_available };
          return (
            <section className="card bx-hub">
              <div className="bx-hub-head">
                <div>
                  <h2><Brain size={19} />课程综合能力测评</h2>
                  <p>从各章节抽取题目，综合评估对整门课程的理解与应用。</p>
                </div>
              </div>
              <div className="bx-ability">
                <PhaseCell courseId={courseId} phase="ability" active data={a} starter={starter} />
                <div className="bx-hub-metrics">
                  <div><strong>{chapters.length}</strong><span>课程章节</span></div>
                  <div><strong>{a.available}</strong><span>{staff ? "可用题目" : "可抽取题目"}</span></div>
                  <div><strong>{compared.length}</strong><span>已完成前后对比的章节</span></div>
                </div>
              </div>
            </section>
          );
        }

        return (
          <section className="card bx-hub">
            <div className="bx-hub-head">
              <div>
                <h2>{phase === "pre" ? <ClipboardCheck size={19} /> : <CheckCircle2 size={19} />}分章节{labels[phase]}</h2>
                <p>{phase === "pre"
                  ? "学习每章之前先进行学前测评，了解已有基础；随后进入课前预习。"
                  : "完成章节学习后进行学后测评，并与同一章节的学前成绩对比。"}</p>
              </div>
              <div className="row wrap gap-sm">
                <div className="segmented">
                  <button className={phase === "pre" ? "active" : ""} onClick={() => navigate("assessment", { course: courseId, kind: "pre", ...agentOrigin(params) })}>学前测评</button>
                  <button className={phase === "post" ? "active" : ""} onClick={() => navigate("assessment", { course: courseId, kind: "post", ...agentOrigin(params) })}>学后测评</button>
                </div>
              </div>
            </div>
            <div className="bx-hub-metrics">
              <div><strong>{chapters.filter((c) => completed(c, "pre")).length}<small> / {chapters.length}</small></strong><span>{staff ? "已有学前记录的章节" : "已完成学前测评"}</span></div>
              <div><strong>{chapters.filter((c) => completed(c, "post")).length}<small> / {chapters.length}</small></strong><span>{staff ? "已有学后记录的章节" : "已完成学后测评"}</span></div>
              <div><strong>{compared.length}</strong><span>可对比章节</span></div>
              <div><strong><Delta value={average == null ? null : Math.round(average * 10) / 10} /></strong><span>平均成绩变化</span></div>
            </div>
            {!staff && chapters.length > 0 && (
              <div className="bx-hub-filter">
                {[["all", "全部章节"], ["todo", "未完成"], ["done", "已完成"]].map(([v, l]) => (
                  <button key={v} className={cx("filter-chip", filter === v && "active")} onClick={() => setFilter(v)}>{l}</button>
                ))}
              </div>
            )}
            <div className="bx-hub-list">
              {visible.map((c) => (
                <div key={c.id} className={cx("bx-hub-row", (focus === c.id || focus === c.title) && "focused")}>
                  <div className="bx-hub-chapter">
                    <span className="chapter-index small-index">{c.index}</span>
                    <div className="grow">
                      <strong>{c.title}</strong>
                      <small>{c.knowledge_count} 个知识点 · {c.available} 道可用题目</small>
                      <div className="row wrap gap-sm">
                        <button className="text-btn" onClick={() => navigate("course", { id: courseId, tab: phase === "pre" ? "preview" : "content", chapter: c.id })}>
                          {phase === "pre" ? (c.preview_completed ? "复习预习内容" : "课前预习") : "学习本章内容"}<ArrowRight size={12} />
                        </button>
                        {c.comparison && <button className="text-btn" onClick={() => setCompare(c)}>前后对比</button>}
                      </div>
                      {arr(c[phase]?.assigned).map((a: any) => (
                        <button key={a.id} className="bx-assigned" onClick={() => navigate("assessment", { id: a.id, kind: phase, course: courseId, ...agentOrigin(params) })}>
                          <Badge tone="blue">{staff ? "教师测评" : "教师发布"}</Badge><span className="truncate">{a.title}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <PhaseCell courseId={courseId} chapter={c} phase="pre" active={phase === "pre"} data={c.pre} starter={starter} />
                  <PhaseCell courseId={courseId} chapter={c} phase="post" active={phase === "post"} data={c.post} starter={starter} />
                  <div className="bx-hub-delta">
                    <small>成绩变化</small>
                    <Delta value={c.comparison?.delta} />
                  </div>
                </div>
              ))}
              {!visible.length && <Empty compact title={chapters.length ? "没有符合条件的章节" : "本课程暂无章节"} description={chapters.length ? "可以切换筛选条件查看其他章节。" : "添加课程章节后，可以按章节进行测评。"} />}
            </div>
          </section>
        );
      })()}
      {compare && <Comparison chapter={compare} onClose={() => setCompare(null)} />}
    </State>
  );
}

export function AssessmentFollowup({ assessment }: { assessment: any }) {
  const { navigate, params, staff } = useApp();
  const cfg = assessment.config || {};
  const enabled = !staff && ["pre", "post"].includes(assessment.kind);
  const q = useData(enabled ? "assessments.chapters" : null, { course_id: assessment.course_id });
  const starter = useChapterStart();
  const [compare, setCompare] = useState(false);
  if (!enabled || !q.data) return null;
  const ch = arr(q.data.chapters).find((c) =>
    (cfg.chapter_id && c.id === cfg.chapter_id) ||
    (cfg.chapter && (c.title === cfg.chapter || c.id === cfg.chapter)) ||
    c.pre?.result?.assessment_id === assessment.id ||
    c.post?.result?.assessment_id === assessment.id,
  );
  if (!ch) return null;
  const course = assessment.course_id;
  return (
    <section className="card bx-followup">
      <div className="grow">
        <strong>{ch.title}</strong>
        <div className="row wrap gap-sm small">
          <span>学前：{ch.pre?.result ? (ch.pre.result.score != null ? `${fmt(ch.pre.result.score)} 分` : "待批改") : "未完成"}</span>
          <span>学后：{ch.post?.result ? (ch.post.result.score != null ? `${fmt(ch.post.result.score)} 分` : "待批改") : "未完成"}</span>
          {ch.comparison && <Delta value={ch.comparison.delta} />}
        </div>
      </div>
      <div className="row wrap gap-sm">
        {ch.comparison && <button className="btn btn-sm" onClick={() => setCompare(true)}>查看前后对比</button>}
        {assessment.kind === "pre" ? (
          <>
            <button className="btn btn-sm btn-primary" onClick={() => navigate("course", { id: course, tab: "preview", chapter: ch.id, ...agentOrigin(params) })}>进入课前预习<ArrowRight size={14} /></button>
            {!ch.post?.result && <Button className="btn-sm" loading={!!starter.starting} onClick={() => void starter.start(course, "post", ch.id)}>开始学后测评</Button>}
          </>
        ) : (
          <>
            {!ch.pre?.result && <Button className="btn-sm" loading={!!starter.starting} onClick={() => void starter.start(course, "pre", ch.id)}>补做学前测评</Button>}
            <button className="btn btn-sm btn-primary" onClick={() => navigate("assessment", { course, kind: "post", ...agentOrigin(params) })}>返回章节测评</button>
          </>
        )}
      </div>
      {compare && <Comparison chapter={{ ...ch, courseId: course }} onClose={() => setCompare(false)} />}
    </section>
  );
}
