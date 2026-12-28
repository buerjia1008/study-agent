"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft, ArrowRight, BookOpen, Check, CheckCircle2, ClipboardCheck, Clock,
  Download, Eye, Lightbulb, MessagesSquare, NotebookPen, Pencil, Plus, Save,
  Sparkles, Target,
} from "lucide-react";
import { fileUrl, formatDate, formatSize, rpc } from "../shared/api";
import {
  arr, Badge, Button, cx, Empty, Field, FileIcon, fmt, invalidate, Markdown, Modal,
  Progress, Section, State, toast, toastError, useActions, useData,
} from "../shared/ui";
import { useApp } from "./context";
import { useChapterStart } from "./ChapterAssessments";
import { agentOrigin } from "./AgentReturn";

function GuideEditor({ courseId, data, onClose }: { courseId: string; data: any; onClose: () => void }) {
  const g = data.guide || {};
  const [objectives, setObjectives] = useState(arr(g.objectives).join("\n"));
  const [points, setPoints] = useState(arr(g.key_points).join("\n"));
  const [guidance, setGuidance] = useState(g.guidance || "");
  const [custom, setCustom] = useState(Array.isArray(g.file_ids));
  const [files, setFiles] = useState<string[]>(Array.isArray(g.file_ids) ? g.file_ids : arr(data.readings).map((f) => f.id));
  const { busy, run } = useActions();
  const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

  async function save(reset = false) {
    const r = await run("preview.guide", reset
      ? { course_id: courseId, chapter_id: data.chapter.id, reset: true }
      : {
          course_id: courseId, chapter_id: data.chapter.id,
          objectives: lines(objectives), key_points: lines(points), guidance,
          file_ids: custom ? files : null,
        }, reset ? "已恢复自动生成的预习内容" : "预习指导已保存");
    if (r) onClose();
  }

  return (
    <Modal title={`编辑预习指导 · ${data.chapter.title}`} onClose={onClose} size="lg" footer={<>
      <Button className="btn-ghost" disabled={busy} onClick={() => void save(true)}>恢复自动生成</Button>
      <span className="grow" />
      <button className="btn" onClick={onClose}>取消</button>
      <Button className="btn-primary" loading={busy} onClick={() => void save()}>保存</Button>
    </>}>
      <div className="form-stack">
        <Field label="学习目标" hint="每行一条；留空则根据本章知识点自动生成。">
          <textarea className="textarea" rows={4} value={objectives} onChange={(e) => setObjectives(e.target.value)} placeholder={arr(data.objectives).join("\n")} />
        </Field>
        <Field label="预习重点" hint="每行一条，可写成“知识点：说明”；留空则从课程资料中提取。">
          <textarea className="textarea" rows={4} value={points} onChange={(e) => setPoints(e.target.value)} />
        </Field>
        <Field label="教师指导">
          <textarea className="textarea" rows={3} value={guidance} onChange={(e) => setGuidance(e.target.value)} placeholder="说明预习要求、阅读范围或需要携带的材料" />
        </Field>
        <div className="field">
          <span className="field-label">预习资料</span>
          <div className="segmented bx-fit">
            <button type="button" className={!custom ? "active" : ""} onClick={() => setCustom(false)}>使用本章资料</button>
            <button type="button" className={custom ? "active" : ""} onClick={() => setCustom(true)}>指定资料</button>
          </div>
          {custom && (
            <div className="bx-file-picker">
              {arr(data.available_files).map((f) => (
                <label key={f.id} className="bx-check">
                  <input type="checkbox" checked={files.includes(f.id)} onChange={(e) => setFiles((v) => e.target.checked ? [...v, f.id] : v.filter((x) => x !== f.id))} />
                  <span className="grow">{f.title}<small className="muted"> {f.chapter || "未分章节"}{f.visibility === "teacher" ? " · 仅教师可见" : ""}</small></span>
                </label>
              ))}
              {!arr(data.available_files).length && <p className="muted small">暂无课程资料</p>}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

function PreviewWorkspace({
  courseId, courseName, chapterId, previous, next, onSelect,
}: {
  courseId: string; courseName: string; chapterId: string;
  previous?: any; next?: any; onSelect: (id: string) => void;
}) {
  const { staff, navigate, openFile, ask, params } = useApp();
  const q = useData("preview.get", { course_id: courseId, chapter_id: chapterId });
  const hub = useData("assessments.chapters", { course_id: courseId });
  const starter = useChapterStart();
  const [notes, setNotes] = useState("");
  const [questions, setQuestions] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const draft = useRef({ notes: "", questions: "" });
  const dirty = useRef(false);
  const chain = useRef<Promise<any>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (q.data && !loaded) {
      const p = q.data.progress || {};
      setNotes(p.notes || "");
      setQuestions(p.questions || "");
      draft.current = { notes: p.notes || "", questions: p.questions || "" };
      setLoaded(true);
    }
  }, [q.data, loaded]);

  const send = useCallback((patch: Record<string, any>) => {
    const task = chain.current.catch(() => {}).then(() =>
      rpc("preview.save", { course_id: courseId, chapter_id: chapterId, ...patch }),
    );
    chain.current = task;
    return task;
  }, [courseId, chapterId]);

  const flush = useCallback(async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (!dirty.current) {
      await chain.current.catch(() => {});
      return true;
    }
    const snapshot = { ...draft.current };
    dirty.current = false;
    setSaveState("saving");
    try {
      await send(snapshot);
      setSaveState(dirty.current ? "dirty" : "saved");
      return true;
    } catch (e) {
      dirty.current = true;
      setSaveState("error");
      toastError(e);
      return false;
    }
  }, [send]);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
      if (dirty.current) {
        dirty.current = false;
        void send({ ...draft.current }).then(() => invalidate()).catch(toastError);
      }
    };
  }, [send]);

  function edit(field: "notes" | "questions", value: string) {
    draft.current = { ...draft.current, [field]: value };
    if (field === "notes") setNotes(value); else setQuestions(value);
    dirty.current = true;
    setSaveState("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, 1000);
  }

  async function change(patch: Record<string, any>, success?: string) {
    setBusy(true);
    try {
      if (!(await flush())) return;
      await send(patch);
      if (success) toast(success);
      invalidate();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }

  async function go(fn: () => void) {
    if (await flush()) fn();
  }

  if (!q.data) return <State q={q}>{null}</State>;
  const d = q.data;
  const p = d.progress || {};
  const readings = arr(d.readings);
  const points = arr(d.key_points);
  const read: string[] = arr(p.read_files);
  const understood: string[] = arr(p.understood);
  const required = readings.filter((f) => !f.supplementary);
  const readCount = required.filter((f) => read.includes(f.id)).length;
  const remaining = required.length - readCount;
  const assessment = arr(hub.data?.chapters).find((c) => c.id === chapterId);
  const steps = [
    { label: "明确目标", done: !!p.completed || read.length > 0 || understood.length > 0 },
    { label: "阅读资料", done: !!p.completed || (required.length > 0 && remaining === 0) },
    { label: "梳理重点", done: !!p.completed || (points.length > 0 && points.every((k) => understood.includes(k.id))) },
    { label: "记录笔记", done: !!(notes.trim() || questions.trim()) },
    { label: "完成预习", done: !!p.completed },
  ];

  const toggle = (list: string[], id: string) => list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

  return (
    <div className="col gap-lg bx-preview-main">
      <section className="card bx-preview-head">
        <div className="row between wrap">
          <div className="grow">
            <div className="row wrap gap-sm">
              <Badge tone="teal">课前预习</Badge>
              <span className="muted small"><Clock size={13} /> 建议用时 {d.minutes} 分钟</span>
              {p.completed && <Badge tone="green"><Check size={12} />已完成 {p.completed_at ? formatDate(p.completed_at, false) : ""}</Badge>}
            </div>
            <h2>{d.chapter.title}</h2>
          </div>
          <div className="row wrap gap-sm">
            {staff && <button className="btn btn-sm" onClick={() => setEditing(true)}><Pencil size={14} />编辑预习指导</button>}
            <button className="btn btn-sm" onClick={() => void go(() => ask({
              context: readings[0] ? { file_id: readings[0].id, page: 1 } : undefined,
              prompt: `请指导我预习《${courseName}》的「${d.chapter.title}」，说明需要掌握的重点。`,
            }))}><Sparkles size={14} />请智能助手指导</button>
          </div>
        </div>
        <ol className="bx-preview-steps">
          {steps.map((s, i) => (
            <li key={s.label} className={cx(s.done && "done")}>
              <button onClick={() => document.getElementById(`bx-preview-${i}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}>
                <span>{s.done ? <Check size={13} /> : i + 1}</span>{s.label}
              </button>
            </li>
          ))}
        </ol>
      </section>

      {!staff && assessment && (
        <div className="card bx-preview-diagnostic">
          <span className="list-icon tone-blue"><ClipboardCheck size={19} /></span>
          <div className="grow">
            <strong>学前测评</strong>
            <p className="muted small">
              {assessment.pre?.result
                ? assessment.pre.result.score != null
                  ? `本章学前测评得分 ${fmt(assessment.pre.result.score)} 分，可以结合错题确定预习重点。`
                  : "本章学前测评已提交。"
                : "建议先完成学前测评，了解自己对本章内容的已有基础。"}
            </p>
          </div>
          {assessment.pre?.result ? (
            <button className="btn btn-sm" onClick={() => void go(() => navigate("assessment", {
              id: assessment.pre.result.assessment_id, kind: "pre", course: courseId, ...agentOrigin(params),
            }))}>查看测评结果</button>
          ) : (
            <Button className="btn-sm" loading={!!starter.starting} onClick={() => void go(() => void starter.start(courseId, "pre", chapterId))}>
              {assessment.pre?.active ? "继续学前测评" : "开始学前测评"}
            </Button>
          )}
        </div>
      )}

      <div id="bx-preview-0">
        <Section title="学习目标" icon={<Target size={17} />}>
          <ol className="bx-objectives">{arr(d.objectives).map((o, i) => <li key={i}>{o}</li>)}</ol>
          {d.guidance && <div className="bx-guidance"><strong>教师指导</strong><Markdown>{d.guidance}</Markdown></div>}
        </Section>
      </div>

      <div id="bx-preview-1">
        <Section title="预习阅读" icon={<BookOpen size={17} />} subtitle={required.length ? `已阅读 ${readCount} / ${required.length} 份资料` : undefined}
          action={staff && <button className="text-btn" onClick={() => void go(() => navigate("library", { course: courseId, chapter: d.chapter.title, upload: 1 }))}><Plus size={14} />上传资料</button>}>
          {readings.length ? (
            <div className="bx-readings">
              {readings.map((f) => {
                const isRead = read.includes(f.id);
                return (
                  <article key={f.id} className={cx("bx-reading", isRead && "done")}>
                    <FileIcon file={f} size={20} />
                    <div className="grow">
                      <div className="row wrap gap-sm">
                        <button className="file-name" onClick={() => openFile(f)}>{f.title}</button>
                        {f.supplementary && <Badge>课程参考资料</Badge>}
                        {f.visibility === "teacher" && staff && <Badge tone="amber">仅教师可见</Badge>}
                      </div>
                      <small className="muted">{String(f.ext || "").toUpperCase()} · {formatSize(f.size)}{f.unit_count ? ` · ${f.unit_count} ${f.ext === "pdf" ? "页" : "节"}` : ""} · {f.folder}</small>
                      {f.excerpt && <p className="line-2">{f.excerpt}</p>}
                      <div className="row wrap gap-sm">
                        <button className="btn btn-sm" onClick={() => openFile(f)}><Eye size={14} />阅读资料</button>
                        <a className="btn btn-sm btn-ghost" href={fileUrl(f.id, { download: true })} download><Download size={14} />下载</a>
                        <button className={cx("btn btn-sm", isRead ? "btn-soft" : "btn-ghost")} disabled={busy} aria-pressed={isRead}
                          onClick={() => void change({ read_files: toggle(read, f.id) })}>
                          {isRead ? <CheckCircle2 size={14} /> : <Check size={14} />}{isRead ? "已阅读" : "标记为已读"}
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : <Empty compact icon={<BookOpen size={23} />} title="本章暂无阅读资料" description="可以先梳理下方的预习重点，并记录自己的问题。" />}
        </Section>
      </div>

      <div id="bx-preview-2">
        <Section title="本章重点" icon={<Lightbulb size={17} />} subtitle={points.length ? `已初步理解 ${points.filter((k) => understood.includes(k.id)).length} / ${points.length} 项` : undefined}>
          {points.length ? (
            <div className="bx-keypoints">
              {points.map((k) => (
                <div key={k.id} className={cx("bx-keypoint", understood.includes(k.id) && "done")}>
                  <label className="bx-check">
                    <input type="checkbox" disabled={busy} checked={understood.includes(k.id)} onChange={() => void change({ understood: toggle(understood, k.id) })} />
                    <strong>{k.title}</strong>
                  </label>
                  {k.description && <p>{k.description}</p>}
                  {k.file_id && <button className="text-btn" onClick={() => openFile(k.file_id, k.page)}>定位到资料{k.loc ? ` · ${k.loc}` : ""}<ArrowRight size={12} /></button>}
                </div>
              ))}
            </div>
          ) : <p className="muted small">本章暂无知识点，可以在预习笔记中记录自己的理解。</p>}
        </Section>
      </div>

      <div id="bx-preview-3">
        <Section title="预习笔记与疑问" icon={<NotebookPen size={17} />}
          subtitle="笔记会同步保存到“笔记与卡片”，仅自己可见。"
          action={<span className="muted small">{saveState === "saving" ? "正在保存…" : saveState === "dirty" ? "有未保存的修改" : saveState === "error" ? "保存失败" : p.updated_at ? "已保存" : ""}</span>}>
          <div className="form-stack">
            <div className="bx-reflections">
              <strong>带着这些问题阅读</strong>
              <ul>{arr(d.reflection).map((r, i) => <li key={i}>{r}</li>)}</ul>
            </div>
            <Field label="预习笔记">
              <textarea className="textarea" rows={5} maxLength={20000} value={notes} onChange={(e) => edit("notes", e.target.value)} placeholder="用自己的话记录本章的主要概念、方法和例子……" />
            </Field>
            <Field label="待解决的疑问">
              <textarea className="textarea" rows={3} maxLength={10000} value={questions} onChange={(e) => edit("questions", e.target.value)} placeholder="记录阅读中不理解、希望在课堂上解决的问题……" />
            </Field>
            <div className="row between wrap">
              <div className="row wrap gap-sm">
                {p.note_id && <button className="text-btn" onClick={() => void go(() => navigate("notes", { id: p.note_id, course: courseId }))}>在笔记中查看</button>}
                {questions.trim() && <button className="text-btn" onClick={() => void go(() => ask({
                  prompt: `我在预习《${courseName}》的「${d.chapter.title}」时有以下疑问：\n${questions}`,
                }))}><MessagesSquare size={14} />向智能助手提问</button>}
              </div>
              <Button className="btn-sm" disabled={saveState !== "dirty" && saveState !== "error"} onClick={async () => {
                if (await flush()) { toast("预习笔记已保存"); q.reload(); }
              }}><Save size={14} />保存笔记</Button>
            </div>
          </div>
        </Section>
      </div>

      <section id="bx-preview-4" className={cx("card bx-preview-finish", p.completed && "done")}>
        <div className="grow">
          <strong>{p.completed ? "本章预习已完成" : "完成预习，进入课堂学习"}</strong>
          <p className="muted small">{p.completed
            ? "接下来可以系统学习本章课程内容，完成后进行学后测评。"
            : remaining > 0 ? `还有 ${remaining} 份阅读资料未标记为已读。` : "确认已了解本章目标并完成阅读后，即可标记完成。"}</p>
        </div>
        <div className="row wrap gap-sm">
          {p.completed ? (
            <>
              <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void change({ completed: false }, "已恢复为未完成")}>重新预习</button>
              <button className="btn btn-primary" onClick={() => void go(() => navigate("course", { id: courseId, tab: "content", chapter: chapterId }))}>学习本章内容<ArrowRight size={15} /></button>
            </>
          ) : (
            <Button className="btn-primary" loading={busy} disabled={remaining > 0} onClick={() => void change({ completed: true }, "已完成本章预习")}><CheckCircle2 size={15} />完成预习</Button>
          )}
        </div>
      </section>

      <div className="row between wrap">
        {previous ? <button className="btn" onClick={() => void go(() => onSelect(previous.id))}><ArrowLeft size={15} />上一章</button> : <span />}
        {next ? <button className="btn" onClick={() => void go(() => onSelect(next.id))}>下一章：{next.title}<ArrowRight size={15} /></button> : <span />}
      </div>

      {editing && <GuideEditor courseId={courseId} data={d} onClose={() => setEditing(false)} />}
    </div>
  );
}

export default function CoursePreview({
  course, onAddChapter,
}: {
  course: any; onAddChapter?: () => void;
}) {
  const { params, setParams, staff } = useApp();
  const q = useData("preview.list", { course_id: course.id });
  const chapters = arr(q.data?.chapters);
  const selected = chapters.find((c) => c.id === params.chapter || c.title === params.chapter)
    || (!staff ? chapters.find((c) => !c.completed) : undefined)
    || chapters[0];
  const [initial, setInitial] = useState("");
  useEffect(() => {
    if (!initial && selected) setInitial(selected.id);
  }, [initial, selected]);

  // Keep the displayed chapter stable after completing it.
  const current = chapters.find((c) => c.id === params.chapter || c.title === params.chapter)
    || chapters.find((c) => c.id === initial)
    || selected;
  const index = current ? chapters.findIndex((c) => c.id === current.id) : -1;
  const done = chapters.filter((c) => c.completed).length;

  if (!q.data) return <State q={q}>{null}</State>;
  if (!chapters.length) return (
    <div className="card"><Empty icon={<BookOpen size={25} />} title="暂无章节" description={staff ? "添加章节后，可以为每章安排课前预习。" : "教师发布课程章节后，可以在这里进行预习。"}
      action={onAddChapter && <button className="btn btn-primary" onClick={onAddChapter}><Plus size={16} />添加章节</button>} /></div>
  );

  const select = (id: string) => {
    setInitial(id);
    setParams({ chapter: id });
    window.scrollTo({ top: 0 });
  };

  return (
    <div className="bx-preview-layout">
      <aside className="card bx-preview-nav">
        <div className="bx-preview-nav-head">
          <div className="row between"><strong>预习章节</strong><span className="muted small">{staff ? `${chapters.length} 章` : `${done} / ${chapters.length}`}</span></div>
          {!staff && <Progress value={chapters.length ? done / chapters.length * 100 : 0} color="#0d9488" />}
        </div>
        <div className="bx-preview-chapters">
          {chapters.map((c, i) => (
            <button key={c.id} className={cx(current?.id === c.id && "active")} aria-current={current?.id === c.id ? "true" : undefined} onClick={() => select(c.id)}>
              <span className={cx("bx-preview-num", c.completed && "done")}>{c.completed ? <Check size={13} /> : i + 1}</span>
              <span className="grow">
                <strong>{c.title}</strong>
                <small>{staff
                  ? `${c.completed_students || 0} / ${c.student_count || 0} 名学生完成`
                  : c.completed ? "已完成预习" : c.started ? "预习中" : `${c.file_count} 份资料 · 未开始`}</small>
              </span>
            </button>
          ))}
        </div>
      </aside>
      {current && (
        <PreviewWorkspace
          key={current.id}
          courseId={course.id}
          courseName={course.name}
          chapterId={current.id}
          previous={chapters[index - 1]}
          next={chapters[index + 1]}
          onSelect={select}
        />
      )}
    </div>
  );
}
