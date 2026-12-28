"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft, ArrowRight, Check, ChevronLeft, ChevronRight, Download, FileText,
  Layers, NotebookPen, Pencil, Plus, RotateCw, Save, Sparkles, Trash2, X,
  CalendarDays, CheckCircle2,
} from "lucide-react";
import { formatDate } from "../shared/api";
import {
  arr, Badge, Button, courseColor, cx, dayKey, downloadFile, Empty, Field,
  fromLocalInput, Markdown, Modal, PageHeader, Progress, SearchInput, Section,
  State, Tabs, toast, toDate, toLocalInput, useActions, useData,
} from "../shared/ui";
import { attemptDone, CourseSelect, studentHomeworkDone, useApp, useCourseFilter } from "./context";

export function Notes() {
  const { params, navigate, setParams, courses, ask, openFile } = useApp();
  const [course, setCourse] = useCourseFilter();
  const tab = params.tab === "cards" ? "cards" : "notes";
  const [query, setQuery] = useState("");
  const q = useData("notes.list", course ? { course_id: course } : {});
  const [draft, setDraft] = useState<any>(null);
  const [preview, setPreview] = useState(false);
  const [cardFromNote, setCardFromNote] = useState<any>(null);
  const { busy, run, remove, confirm } = useActions();

  const notes = arr(q.data);
  const filtered = notes.filter((n) => !query || `${n.title}\n${n.content}`.toLowerCase().includes(query.toLowerCase()));

  useEffect(() => {
    if (params.create === "1") {
      setDraft({ title: "", content: params.content || "", course_id: course || "", file_id: null });
      setPreview(false);
    }
  }, [params.create]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!draft && params.id && notes.length) {
      const n = notes.find((x) => x.id === params.id);
      if (n) setDraft({ ...n });
    }
  }, [params.id, q.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const original = draft?.id ? notes.find((n) => n.id === draft.id) : null;
  const dirty = !!draft && (
    original
      ? original.title !== draft.title || original.content !== draft.content || (original.course_id || "") !== (draft.course_id || "")
      : !!(draft.title || draft.content)
  );

  async function select(n: any) {
    if (dirty && !(await confirm({ title: "放弃未保存的修改", message: "当前笔记尚未保存，切换后修改将丢失。", confirmText: "放弃修改" }))) return;
    setDraft(n ? { ...n } : null);
    setPreview(false);
    setParams({ id: n?.id || null, create: null, content: null }, true);
  }

  async function save() {
    if (!draft.title.trim()) return toast("请填写笔记标题", "error");
    const r = await run("notes.save", {
      ...(draft.id ? { id: draft.id } : {}),
      title: draft.title,
      content: draft.content,
      course_id: draft.course_id || null,
      file_id: draft.file_id || null,
    }, "笔记已保存");
    if (r) {
      setDraft({ ...r });
      setParams({ id: r.id, create: null, content: null }, true);
    }
  }

  return (
    <div className="page">
      <PageHeader
        title="笔记与卡片"
        description="整理学习记录，用记忆卡片巩固重要概念。"
        actions={tab === "notes" ? <>
          <button className="btn" onClick={() => ask({ prompt: "请帮我总结最近学习的课程内容，并整理成笔记。" })}><Sparkles size={16} />协助整理笔记</button>
          <button className="btn btn-primary" onClick={() => void select({ title: "", content: "", course_id: course || "", file_id: null })}><Plus size={16} />新建笔记</button>
        </> : undefined}
      />
      <div className="toolbar">
        <Tabs value={tab} onChange={(v) => setParams({ tab: v === "cards" ? "cards" : null, id: null, create: null })} items={[
          { value: "notes", label: <><NotebookPen size={15} />学习笔记</> },
          { value: "cards", label: <><Layers size={15} />记忆卡片</> },
        ]} />
        <span className="grow" />
        <CourseSelect value={course} onChange={(v) => { setDraft(null); setCourse(v); }} className="select-auto" />
      </div>

      {tab === "cards" ? <Flashcards course={course} /> : (
        <State q={q}>
          <div className="notes-layout">
            <aside className="card notes-sidebar">
              <div className="notes-search"><SearchInput value={query} onChange={setQuery} placeholder="搜索笔记" /></div>
              <div className="notes-list">
                {filtered.map((n) => (
                  <button key={n.id} className={cx("note-list-item", draft?.id === n.id && "active")} onClick={() => void select(n)}>
                    <strong className="truncate">{n.title}</strong>
                    <p className="line-2">{String(n.content || "").replace(/[#>*`$]/g, "") || "空白笔记"}</p>
                    <small>{n.course_name || "未关联课程"} · {formatDate(n.updated_at, false)}</small>
                  </button>
                ))}
                {!filtered.length && <Empty compact title={query ? "没有找到笔记" : "还没有笔记"} description={query ? undefined : "阅读资料时可以随时记录笔记。"} />}
              </div>
            </aside>
            <section className="card note-editor">
              {draft ? (
                <>
                  <div className="note-editor-head">
                    <input className="note-title-input" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="笔记标题" aria-label="笔记标题" />
                    <div className="row wrap between">
                      <div className="row wrap">
                        <select className="select select-auto" aria-label="关联课程" value={draft.course_id || ""} onChange={(e) => {
                          const cid = e.target.value;
                          setDraft({ ...draft, course_id: cid, file_id: cid === draft.course_id ? draft.file_id : null });
                        }}>
                          <option value="">未关联课程</option>
                          {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                        {draft.file_id && <button className="text-btn" onClick={() => openFile(draft.file_id)}><FileText size={14} />{draft.file_title || "关联资料"}</button>}
                      </div>
                      <div className="segmented">
                        <button className={!preview ? "active" : ""} onClick={() => setPreview(false)}>编辑</button>
                        <button className={preview ? "active" : ""} onClick={() => setPreview(true)}>预览</button>
                      </div>
                    </div>
                  </div>
                  {preview ? (
                    <div className="note-preview">{draft.content ? <Markdown>{draft.content}</Markdown> : <p className="muted">暂无内容</p>}</div>
                  ) : (
                    <textarea className="note-content-input" value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); void save(); }
                    }} placeholder="开始记录……支持 Markdown 和数学公式" aria-label="笔记内容" />
                  )}
                  <div className="note-editor-footer">
                    <div className="row wrap gap-sm">
                      {draft.id && <>
                        <button className="icon-btn" title="删除笔记" aria-label="删除笔记" onClick={async () => {
                          if (await remove("notes.delete", { id: draft.id }, "删除笔记", `确定删除「${draft.title}」吗？`)) {
                            setDraft(null);
                            setParams({ id: null }, true);
                          }
                        }}><Trash2 size={16} /></button>
                        <Button className="btn-sm btn-ghost" disabled={busy} onClick={async () => {
                          const r = await run("notes.export", { id: draft.id }, "笔记已导出为 Word", { silentRefresh: true });
                          if (r?.id) downloadFile(r.id);
                        }}><Download size={15} />导出 Word</Button>
                        <button className="btn btn-sm btn-ghost" onClick={() => setCardFromNote(draft)}><Layers size={15} />制作卡片</button>
                      </>}
                    </div>
                    <div className="row">
                      {dirty && <span className="muted small">未保存</span>}
                      <Button className="btn-primary" loading={busy} onClick={save}><Save size={15} />保存笔记</Button>
                    </div>
                  </div>
                </>
              ) : (
                <Empty icon={<NotebookPen size={27} />} title="选择或创建一篇笔记" description="记录课堂重点、阅读摘录和自己的思考。" action={<button className="btn btn-primary" onClick={() => void select({ title: "", content: "", course_id: course || "" })}><Plus size={16} />新建笔记</button>} />
              )}
            </section>
          </div>
        </State>
      )}
      {cardFromNote && (
        <CardEditor
          initialCourse={cardFromNote.course_id || ""}
          initialCards={[{ front: cardFromNote.title, back: cardFromNote.content }]}
          onClose={() => setCardFromNote(null)}
          onSaved={() => { setCardFromNote(null); navigate("notes", { tab: "cards", course: course || undefined }); }}
        />
      )}
    </div>
  );
}

function CardEditor({
  initialCourse, initialDeck, initialCards, onClose, onSaved,
}: {
  initialCourse: string; initialDeck?: string; initialCards?: any[];
  onClose: () => void; onSaved?: () => void;
}) {
  const { courses } = useApp();
  const [course, setCourse] = useState(initialCourse);
  const [deck, setDeck] = useState(initialDeck || "默认卡片");
  const [cards, setCards] = useState<any[]>(initialCards || [{ front: "", back: "" }]);
  const { busy, run } = useActions();

  return (
    <Modal title={initialCards?.[0]?.id ? "编辑记忆卡片" : "添加记忆卡片"} onClose={onClose} size="lg" footer={
      <><button className="btn" onClick={onClose}>取消</button><Button className="btn-primary" loading={busy} onClick={async () => {
        if (cards.some((c) => !c.front.trim() || !c.back.trim())) return toast("请填写每张卡片的正面和背面", "error");
        const r = await run("cards.save", {
          course_id: course || null,
          deck: deck.trim() || "默认卡片",
          cards: cards.map((c) => ({ ...(c.id ? { id: c.id } : {}), front: c.front, back: c.back })),
        }, "记忆卡片已保存");
        if (r) { onClose(); onSaved?.(); }
      }}>保存卡片</Button></>
    }>
      <div className="form-stack">
        <div className="form-grid">
          <Field label="关联课程"><select className="select" value={course} onChange={(e) => setCourse(e.target.value)}><option value="">未关联课程</option>{courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="卡片组"><input className="input" value={deck} onChange={(e) => setDeck(e.target.value)} /></Field>
        </div>
        {cards.map((c, i) => (
          <div className="card-edit-item" key={i}>
            <div className="row between"><strong className="small">卡片 {i + 1}</strong>{cards.length > 1 && <button className="icon-btn tiny" aria-label="移除卡片" onClick={() => setCards(cards.filter((_, j) => j !== i))}><X size={14} /></button>}</div>
            <div className="form-grid">
              <Field label="正面"><textarea className="textarea" rows={3} value={c.front} onChange={(e) => setCards(cards.map((x, j) => j === i ? { ...x, front: e.target.value } : x))} placeholder="概念或问题" /></Field>
              <Field label="背面"><textarea className="textarea" rows={3} value={c.back} onChange={(e) => setCards(cards.map((x, j) => j === i ? { ...x, back: e.target.value } : x))} placeholder="解释或答案" /></Field>
            </div>
          </div>
        ))}
        {!initialCards?.[0]?.id && <button className="btn align-start" onClick={() => setCards([...cards, { front: "", back: "" }])}><Plus size={15} />再添加一张</button>}
      </div>
    </Modal>
  );
}

function Flashcards({ course }: { course: string }) {
  const q = useData("cards.list", course ? { course_id: course } : {});
  const [deck, setDeck] = useState("");
  const [editing, setEditing] = useState<any>(null);
  const [review, setReview] = useState<any[] | null>(null);
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [remembered, setRemembered] = useState(0);
  const { run, remove } = useActions();
  const { ask } = useApp();

  const cards = arr(q.data);
  const decks = Array.from(new Set(cards.map((c) => c.deck || "默认卡片")));
  const list = cards.filter((c) => !deck || (c.deck || "默认卡片") === deck);
  const due = list.filter((c) => !c.due_at || new Date(c.due_at).getTime() <= Date.now());

  function start(items: any[]) {
    setReview(items);
    setIndex(0);
    setFlipped(false);
    setRemembered(0);
  }

  async function answer(ok: boolean) {
    if (!review) return;
    const r = await run("cards.review", { id: review[index].id, remembered: ok });
    if (r) {
      if (ok) setRemembered((n) => n + 1);
      setFlipped(false);
      setIndex((i) => i + 1);
    }
  }

  return (
    <State q={q}>
      <div className="flash-summary card">
        <div className="row">
          <span className="list-icon large tone-blue"><Layers size={23} /></span>
          <div><h2>{due.length ? `有 ${due.length} 张卡片等待复习` : "当前没有待复习卡片"}</h2><p className="muted small">共 {list.length} 张卡片 · {decks.length} 个卡片组</p></div>
        </div>
        <div className="row wrap">
          <button className="btn" onClick={() => ask({ prompt: "请根据课程重点为我生成一组记忆卡片。" })}><Sparkles size={15} />生成卡片</button>
          <button className="btn" onClick={() => setEditing({})}><Plus size={15} />添加卡片</button>
          <button className="btn btn-primary" disabled={!list.length} onClick={() => start(due.length ? due : list)}>开始复习<ArrowRight size={15} /></button>
        </div>
      </div>

      {decks.length > 0 && (
        <div className="row wrap gap-sm mt">
          <button className={cx("filter-chip", !deck && "active")} onClick={() => setDeck("")}>全部卡片</button>
          {decks.map((d) => <button key={d} className={cx("filter-chip", deck === d && "active")} onClick={() => setDeck(d)}>{d}</button>)}
        </div>
      )}

      {list.length ? (
        <div className="grid-3 mt">
          {list.map((c) => {
            const isDue = !c.due_at || new Date(c.due_at).getTime() <= Date.now();
            return (
              <div className="card flash-item" key={c.id}>
                <div className="row between"><span className="muted small">{c.deck || "默认卡片"}</span>{isDue ? <Badge tone="amber">待复习</Badge> : <Badge tone="green">{formatDate(c.due_at, false)} 复习</Badge>}</div>
                <Markdown className="flash-front">{c.front}</Markdown>
                <Markdown className="flash-back">{c.back}</Markdown>
                <div className="row between flash-item-footer">
                  <span className="muted small">{c.course_name || "未关联课程"}</span>
                  <div className="row gap-xs">
                    <button className="icon-btn tiny" aria-label="编辑卡片" onClick={() => setEditing({ card: c })}><Pencil size={14} /></button>
                    <button className="icon-btn tiny" aria-label="删除卡片" onClick={() => void remove("cards.delete", { id: c.id }, "删除记忆卡片", "确定删除这张记忆卡片吗？")}><Trash2 size={14} /></button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : <div className="card mt"><Empty icon={<Layers size={26} />} title="还没有记忆卡片" description="将概念和问题制作成卡片，通过间隔复习加深记忆。" action={<button className="btn btn-primary" onClick={() => setEditing({})}><Plus size={15} />添加卡片</button>} /></div>}

      {editing && (
        <CardEditor
          initialCourse={editing.card?.course_id || course}
          initialDeck={editing.card?.deck || deck || undefined}
          initialCards={editing.card ? [editing.card] : undefined}
          onClose={() => setEditing(null)}
        />
      )}

      {review && (
        <Modal title="复习记忆卡片" onClose={() => setReview(null)}>
          {index < review.length ? (
            <div className="col gap-lg">
              <div className="row"><Progress value={index / review.length * 100} /><span className="small muted nowrap">{index + 1} / {review.length}</span></div>
              <button className={cx("flashcard", flipped && "flipped")} onClick={() => setFlipped(!flipped)} aria-label="翻转卡片">
                <span className="flashcard-label">{flipped ? "答案" : "问题"}</span>
                <span className="flashcard-body"><Markdown>{flipped ? review[index].back : review[index].front}</Markdown></span>
                <span className="flashcard-hint"><RotateCw size={14} />点击翻转</span>
              </button>
              {flipped ? (
                <div className="grid-2">
                  <button className="btn" onClick={() => void answer(false)}><RotateCw size={15} />还不熟悉</button>
                  <button className="btn btn-primary" onClick={() => void answer(true)}><Check size={15} />记住了</button>
                </div>
              ) : <button className="btn btn-primary full" onClick={() => setFlipped(true)}>显示答案</button>}
            </div>
          ) : (
            <Empty icon={<CheckCircle2 size={27} />} title="本轮复习完成" description={`共复习 ${review.length} 张卡片，记住了 ${remembered} 张。`} action={<button className="btn btn-primary" onClick={() => setReview(null)}>完成</button>} />
          )}
        </Modal>
      )}
    </State>
  );
}

type CalItem = {
  key: string; date: Date; title: string; type: "event" | "homework" | "assessment";
  course_id?: string; done?: boolean; data: any;
};

function EventEditor({ event, date, onClose }: { event?: any; date: string; onClose: () => void }) {
  const { courses, courseId } = useApp();
  const [form, setForm] = useState({
    title: event?.title || "",
    course_id: event?.course_id || courseId || "",
    start_at: event ? toLocalInput(event.start_at) : `${date}T19:00`,
    description: event?.description || "",
    done: !!event?.done,
  });
  const { busy, run, remove } = useActions();
  return (
    <Modal title={event ? "编辑计划" : "添加计划"} onClose={onClose}>
      <form className="form-stack" onSubmit={async (e) => {
        e.preventDefault();
        const r = await run("events.save", {
          ...(event ? { id: event.id } : {}),
          ...form,
          course_id: form.course_id || null,
          start_at: fromLocalInput(form.start_at),
        }, "计划已保存");
        if (r) onClose();
      }}>
        <Field label="计划标题" required><input className="input" required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="例如：复习第三章" /></Field>
        <div className="form-grid">
          <Field label="时间" required><input className="input" type="datetime-local" required value={form.start_at} onChange={(e) => setForm({ ...form, start_at: e.target.value })} /></Field>
          <Field label="关联课程"><select className="select" value={form.course_id} onChange={(e) => setForm({ ...form, course_id: e.target.value })}><option value="">未关联课程</option>{courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        </div>
        <Field label="详细说明"><textarea className="textarea" rows={4} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
        <div className="form-footer">
          {event && <button type="button" className="btn btn-ghost danger-text mr-auto" onClick={async () => {
            if (await remove("events.delete", { id: event.id }, "删除计划", `确定删除「${event.title}」吗？`)) onClose();
          }}><Trash2 size={15} />删除</button>}
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? "正在保存…" : "保存"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function CalendarView() {
  const { staff, courses, navigate, ask } = useApp();
  const [course, setCourse] = useCourseFilter();
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [selected, setSelected] = useState(dayKey(new Date()));
  const [editing, setEditing] = useState<{ event?: any } | null>(null);
  const events = useData("events.list", course ? { course_id: course } : {});
  const homework = useData("homework.list", course ? { course_id: course } : {});
  const assessments = useData("assessments.list", course ? { course_id: course } : {});
  const { run } = useActions();

  const items = useMemo(() => {
    const out: CalItem[] = [];
    arr(events.data).forEach((e) => {
      const d = toDate(e.start_at);
      if (d) out.push({ key: `e-${e.id}`, date: d, title: e.title, type: "event", course_id: e.course_id, done: !!e.done, data: e });
    });
    arr(homework.data).forEach((h) => {
      const d = toDate(h.due_at);
      if (d && h.status !== "draft") out.push({ key: `h-${h.id}`, date: d, title: h.title, type: "homework", course_id: h.course_id, done: staff ? h.status === "closed" : studentHomeworkDone(h), data: h });
    });
    arr(assessments.data).forEach((a) => {
      const d = toDate(a.due_at);
      if (d && a.status !== "draft") out.push({ key: `a-${a.id}`, date: d, title: a.title, type: "assessment", course_id: a.course_id, done: staff ? a.status === "closed" : attemptDone(a.attempt), data: a });
    });
    return out.sort((a, b) => +a.date - +b.date);
  }, [events.data, homework.data, assessments.data]);

  const days = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const offset = (first.getDay() + 6) % 7;
    return Array.from({ length: 42 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), 1 - offset + i));
  }, [month]);

  const today = dayKey(new Date());
  const selectedItems = items.filter((i) => dayKey(i.date) === selected);

  function open(i: CalItem) {
    if (i.type === "event") setEditing({ event: i.data });
    else if (i.type === "homework") navigate("homework", { id: i.data.id, course: i.course_id });
    else navigate("assessment", { id: i.data.id, kind: i.data.kind, course: i.course_id });
  }

  const color = (i: CalItem) => {
    const c = courses.find((x) => x.id === i.course_id);
    if (c) return courseColor(c);
    return i.type === "homework" ? "#d97706" : i.type === "assessment" ? "#7c3aed" : "#2563eb";
  };

  const upcoming = items.filter((i) => !i.done && dayKey(i.date) >= today).slice(0, 8);
  const typeLabel = { event: "计划", homework: "作业", assessment: "测评" };

  return (
    <div className="page">
      <PageHeader
        title={staff ? "教学日历" : "学习计划"}
        description="统一查看作业截止时间、测评安排和自定义计划。"
        actions={<>
          <button className="btn" onClick={() => ask({ prompt: staff ? "请根据近期教学任务，帮我安排本周的教学计划。" : "请根据我的课程和待完成任务，帮我制定本周学习计划。" })}><Sparkles size={16} />智能规划</button>
          <button className="btn btn-primary" onClick={() => setEditing({})}><Plus size={16} />添加计划</button>
        </>}
      />
      <div className="toolbar">
        <div className="row">
          <h2 className="calendar-title">{month.getFullYear()}年{month.getMonth() + 1}月</h2>
          <button className="icon-btn bordered" aria-label="上个月" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><ChevronLeft size={16} /></button>
          <button className="btn btn-sm" onClick={() => { const d = new Date(); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)); setSelected(dayKey(d)); }}>今天</button>
          <button className="icon-btn bordered" aria-label="下个月" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><ChevronRight size={16} /></button>
        </div>
        <span className="grow" />
        <CourseSelect value={course} onChange={setCourse} className="select-auto" />
      </div>

      <State q={events}>
        <div className="calendar-layout">
          <div className="card calendar">
            <div className="calendar-week">{["一", "二", "三", "四", "五", "六", "日"].map((d) => <div key={d}>周{d}</div>)}</div>
            <div className="calendar-grid">
              {days.map((d) => {
                const k = dayKey(d);
                const dayItems = items.filter((i) => dayKey(i.date) === k);
                return (
                  <div
                    key={k}
                    role="button"
                    tabIndex={0}
                    aria-label={`${d.getMonth() + 1}月${d.getDate()}日`}
                    aria-pressed={selected === k}
                    className={cx("calendar-day", d.getMonth() !== month.getMonth() && "other", selected === k && "selected", today === k && "today")}
                    onClick={() => setSelected(k)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSelected(k); } }}
                  >
                    <span className="calendar-date">{d.getDate()}</span>
                    <div className="calendar-events">
                      {dayItems.slice(0, 3).map((i) => (
                        <button key={i.key} className={cx("calendar-event", i.done && "done")} style={{ borderLeftColor: color(i), color: color(i), background: `${color(i)}12` }} onClick={(e) => { e.stopPropagation(); open(i); }} title={i.title}>
                          {i.title}
                        </button>
                      ))}
                      {dayItems.length > 3 && <span className="calendar-more">还有 {dayItems.length - 3} 项</span>}
                    </div>
                    {dayItems.length > 0 && <span className="calendar-dots">{dayItems.slice(0, 3).map((i) => <i key={i.key} style={{ background: color(i) }} />)}</span>}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="col gap-lg">
            <Section title={`${Number(selected.slice(5, 7))}月${Number(selected.slice(8, 10))}日`} action={<button className="icon-btn tiny" aria-label="在这一天添加计划" onClick={() => setEditing({})}><Plus size={16} /></button>}>
              {selectedItems.length ? (
                <div className="list">
                  {selectedItems.map((i) => (
                    <div className="agenda-item" key={i.key}>
                      {i.type === "event" ? (
                        <button className={cx("check-circle", i.done && "checked")} aria-label={i.done ? "标记为未完成" : "标记为完成"} onClick={() => void run("events.save", { id: i.data.id, title: i.data.title, start_at: i.data.start_at, done: !i.done })}>
                          {i.done && <Check size={13} />}
                        </button>
                      ) : <span className="course-dot" style={{ background: color(i) }} />}
                      <button className="grow agenda-main" onClick={() => open(i)}>
                        <strong className={cx(i.done && "line-through")}>{i.title}</strong>
                        <small>{i.date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })} · {typeLabel[i.type]}{i.course_id ? ` · ${courses.find((c) => c.id === i.course_id)?.name || ""}` : ""}</small>
                        {i.type === "event" && i.data.description && <p>{i.data.description}</p>}
                      </button>
                    </div>
                  ))}
                </div>
              ) : <Empty compact icon={<CalendarDays size={22} />} title="这一天没有安排" />}
            </Section>

            <Section title="接下来的安排">
              {upcoming.length ? (
                <div className="list">
                  {upcoming.map((i) => (
                    <button className="list-row compact-row" key={i.key} onClick={() => {
                      setSelected(dayKey(i.date));
                      setMonth(new Date(i.date.getFullYear(), i.date.getMonth(), 1));
                    }}>
                      <span className="course-dot" style={{ background: color(i) }} />
                      <span className="grow"><strong>{i.title}</strong><small>{formatDate(i.date.toISOString())} · {typeLabel[i.type]}</small></span>
                    </button>
                  ))}
                </div>
              ) : <Empty compact title="暂无后续安排" />}
            </Section>
          </div>
        </div>
      </State>
      {editing && <EventEditor event={editing.event} date={selected} onClose={() => setEditing(null)} />}
    </div>
  );
}
