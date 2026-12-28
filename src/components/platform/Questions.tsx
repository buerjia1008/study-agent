"use client";

import { useEffect, useState } from "react";
import {
  BookMarked, Check, ChevronDown, Layers, Pencil, Plus, Sparkles, Trash2,
  RotateCcw,
} from "lucide-react";
import { formatDate, rpc, typeLabels } from "../shared/api";
import {
  arr, Badge, Button, cx, difficultyLabels, Empty, Field, Markdown, Modal,
  PageHeader, Pagination, questionOptions, QuestionInput, SearchInput, Section,
  State, Tabs, toast, useActions, useData, useDebounced,
} from "../shared/ui";
import { CourseSelect, useApp, useCourseFilter } from "./context";
import { QuestionEditor } from "./QuestionEditor";
import { GenerateAssessment } from "./Assessments";

function GenerateQuestions({ courseId, onClose }: { courseId: string; onClose: () => void }) {
  const { courses } = useApp();
  const [form, setForm] = useState({
    course_id: courseId || courses[0]?.id || "",
    chapter: "", topic: "", count: 5, difficulty: "",
    types: ["single", "multi", "judge", "fill"] as string[],
  });
  const [generated, setGenerated] = useState<any[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [editing, setEditing] = useState<number | null>(null);
  const detail = useData(form.course_id ? "courses.get" : null, { course_id: form.course_id });
  const { busy, run } = useActions();

  async function generate() {
    const r = await run("questions.generate", {
      ...form,
      chapter: form.chapter || undefined,
      topic: form.topic || undefined,
      difficulty: form.difficulty ? Number(form.difficulty) : undefined,
      count: Number(form.count),
      save: false,
    }, undefined, { silentRefresh: true });
    if (r) {
      const items = arr(r.items);
      setGenerated(items);
      setSelected(items.map((_, i) => i));
    }
  }

  async function save() {
    const r = await run(async () => {
      for (const i of selected) {
        const { id, ...q } = generated[i];
        await rpc("questions.save", { ...q, course_id: form.course_id });
      }
      return true;
    }, {}, `已保存 ${selected.length} 道题`);
    if (r) onClose();
  }

  return (
    <>
      <Modal title="智能生成题目" description="生成后可逐题检查，再保存到题库。" onClose={busy ? () => {} : onClose} size="lg" footer={
        generated.length ? <>
          <Button disabled={busy} onClick={generate}><RotateCcw size={14} />重新生成</Button>
          <Button className="btn-primary" loading={busy} disabled={!selected.length} onClick={save}>保存所选 {selected.length} 道题</Button>
        </> : <>
          <button className="btn" onClick={onClose}>取消</button>
          <Button className="btn-primary" loading={busy} disabled={!form.course_id || !form.types.length} onClick={generate}><Sparkles size={15} />生成题目</Button>
        </>
      }>
        {generated.length ? (
          <div className="col gap-sm">
            {generated.map((q, i) => (
              <div key={i} className={cx("pick-question", selected.includes(i) && "checked")}>
                <input type="checkbox" aria-label={`选择第 ${i + 1} 题`} checked={selected.includes(i)} onChange={(e) => setSelected((s) => e.target.checked ? [...s, i] : s.filter((x) => x !== i))} />
                <div className="grow">
                  <div className="row between">
                    <div className="row gap-sm"><Badge tone="blue">{typeLabels[q.type]}</Badge><span className="muted small">{difficultyLabels[q.difficulty]}</span></div>
                    <button className="icon-btn tiny" aria-label="编辑题目" onClick={() => setEditing(i)}><Pencil size={14} /></button>
                  </div>
                  <Markdown>{q.stem}</Markdown>
                  <div className="mini-options">{questionOptions(q).map(([k, v]) => <span key={k}><b>{k}.</b> {v}</span>)}</div>
                  <div className="small muted">答案：{q.answer}</div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="form-stack">
            <div className="form-grid">
              <Field label="所属课程" required><select className="select" value={form.course_id} onChange={(e) => setForm({ ...form, course_id: e.target.value, chapter: "" })}>{courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
              <Field label="章节"><select className="select" value={form.chapter} onChange={(e) => setForm({ ...form, chapter: e.target.value })}><option value="">全部章节</option>{arr(detail.data?.chapters).map((c) => <option key={c.id} value={c.title}>{c.title}</option>)}</select></Field>
              <Field label="题目数量"><input className="input" type="number" min={1} max={20} value={form.count} onChange={(e) => setForm({ ...form, count: Math.max(1, Math.min(20, Number(e.target.value) || 1)) })} /></Field>
              <Field label="难度"><select className="select" value={form.difficulty} onChange={(e) => setForm({ ...form, difficulty: e.target.value })}><option value="">混合难度</option>{[1, 2, 3].map((n) => <option key={n} value={n}>{difficultyLabels[n]}</option>)}</select></Field>
            </div>
            <Field label="主题"><input className="input" value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} placeholder="输入要考查的知识点" /></Field>
            <div className="field"><span className="field-label">题型</span><div className="row wrap gap-sm">
              {Object.entries(typeLabels).map(([k, v]) => (
                <button type="button" key={k} className={cx("filter-chip", form.types.includes(k) && "active")} onClick={() => setForm({ ...form, types: form.types.includes(k) ? form.types.filter((t) => t !== k) : [...form.types, k] })}>{v}</button>
              ))}
            </div></div>
          </div>
        )}
      </Modal>
      {editing !== null && (
        <QuestionEditor
          question={generated[editing]}
          courseId={form.course_id}
          onClose={() => setEditing(null)}
          onSave={(q) => { setGenerated((g) => g.map((x, i) => i === editing ? q : x)); setEditing(null); }}
        />
      )}
    </>
  );
}

export function Questions() {
  const { staff, courses, navigate } = useApp();
  const [course, setCourse] = useCourseFilter();
  const [query, setQuery] = useState("");
  const [chapter, setChapter] = useState("");
  const [type, setType] = useState("");
  const [difficulty, setDifficulty] = useState("");
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ q?: any } | null>(null);
  const [generating, setGenerating] = useState(false);
  const debounced = useDebounced(query.trim(), 300);
  const { run, remove } = useActions();

  useEffect(() => { setPage(1); }, [course, debounced, chapter, type, difficulty]);
  useEffect(() => { setChapter(""); }, [course]);

  const q = useData("questions.list", {
    course_id: course || undefined,
    query: debounced || undefined,
    chapter: chapter || undefined,
    type: type || undefined,
    difficulty: difficulty ? Number(difficulty) : undefined,
    page, page_size: 15,
  });
  const detail = useData(course ? "courses.get" : null, { course_id: course });
  const items = arr(q.data?.items);

  return (
    <div className="page">
      <PageHeader
        title={staff ? "题库管理" : "练习题库"}
        description={staff ? "维护课程题目，为作业和测评准备丰富的练习。" : "浏览公开练习题，选择章节开始自主练习。"}
        actions={staff ? <>
          <button className="btn" onClick={() => setGenerating(true)}><Sparkles size={16} />智能出题</button>
          <button className="btn btn-primary" onClick={() => courses.length ? setEditing({}) : toast("请先创建课程", "error")}><Plus size={16} />添加题目</button>
        </> : <>
          <button className="btn" onClick={() => navigate("wrong", { course: course || undefined })}><BookMarked size={16} />错题本</button>
          <button className="btn btn-primary" onClick={() => navigate("assessment", { kind: "practice", course: course || undefined, create: 1, chapter: chapter || undefined })}><Layers size={16} />开始练习</button>
        </>}
      />
      <div className="card">
        <div className="card-toolbar wrap">
          <div className="row wrap">
            <CourseSelect value={course} onChange={setCourse} className="select-auto" />
            <select className="select select-auto" value={chapter} onChange={(e) => setChapter(e.target.value)} disabled={!course} aria-label="筛选章节">
              <option value="">全部章节</option>
              {arr(detail.data?.chapters).map((c) => <option key={c.id} value={c.title}>{c.title}</option>)}
            </select>
            <select className="select select-auto" value={type} onChange={(e) => setType(e.target.value)} aria-label="筛选题型">
              <option value="">全部题型</option>
              {Object.entries(typeLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <select className="select select-auto" value={difficulty} onChange={(e) => setDifficulty(e.target.value)} aria-label="筛选难度">
              <option value="">全部难度</option>
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{difficultyLabels[n]}</option>)}
            </select>
          </div>
          <SearchInput value={query} onChange={setQuery} placeholder="搜索题目或知识点" />
        </div>
        <State q={q}>
          {items.length ? (
            <div className="bank-list">
              {items.map((item, i) => {
                const open = expanded.includes(item.id);
                return (
                  <div className="bank-item" key={item.id}>
                    <div className="row between wrap">
                      <div className="row wrap gap-sm">
                        <span className="bank-index">{(page - 1) * 15 + i + 1}</span>
                        <Badge tone="blue">{typeLabels[item.type] || "题目"}</Badge>
                        <Badge tone={item.difficulty <= 1 ? "green" : item.difficulty >= 3 ? "amber" : "default"}>{difficultyLabels[item.difficulty] || "中等"}</Badge>
                        <span className="muted small">{[item.course_name, item.chapter, item.kp].filter(Boolean).join(" · ")}</span>
                        {staff && item.status && item.status !== "public" && <Badge>{item.status === "private" ? "仅教师可见" : "草稿"}</Badge>}
                      </div>
                      <div className="row gap-xs">
                        {staff && <>
                          <button className="icon-btn tiny" aria-label="编辑题目" onClick={() => setEditing({ q: item })}><Pencil size={14} /></button>
                          <button className="icon-btn tiny" aria-label="删除题目" onClick={() => void remove("questions.delete", { id: item.id }, "删除题目", "确定从题库中删除这道题吗？")}><Trash2 size={14} /></button>
                        </>}
                      </div>
                    </div>
                    <Markdown className="bank-stem">{item.stem}</Markdown>
                    {["single", "multi", "judge"].includes(item.type) && (
                      <div className="bank-options">
                        {questionOptions(item).map(([k, v]) => (
                          <div key={k} className={cx(staff && open && String(item.answer || "").split(",").includes(k) && "correct")}>
                            <b>{item.type === "judge" ? "" : `${k}. `}</b>{v}
                          </div>
                        ))}
                      </div>
                    )}
                    {staff && (
                      <>
                        <button className="text-btn" onClick={() => setExpanded((e) => open ? e.filter((x) => x !== item.id) : [...e, item.id])}>
                          {open ? "收起答案" : "查看答案与解析"}<ChevronDown size={14} className={cx("chevron", open && "rotated")} />
                        </button>
                        {open && <div className="answer-explain">
                          <div><strong>参考答案：</strong><Markdown>{item.answer}</Markdown></div>
                          {item.explanation && <div><strong>解析</strong><Markdown>{item.explanation}</Markdown></div>}
                        </div>}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ) : <Empty icon={<Layers size={25} />} title="没有找到题目" description={staff ? "添加题目或使用智能出题丰富题库。" : "请调整筛选条件，或选择其他课程。"} />}
          <div className="card-pagination"><Pagination page={page} total={Number(q.data?.total || 0)} pageSize={15} onChange={setPage} /></div>
        </State>
      </div>

      {editing && (
        <QuestionEditor
          bank
          question={editing.q}
          courseId={editing.q?.course_id || course}
          onClose={() => setEditing(null)}
          onSave={async (question, cid) => {
            const payload = { ...question, course_id: cid };
            if (!editing.q) delete payload.id;
            const r = await run("questions.save", payload, "题目已保存");
            if (r) setEditing(null);
          }}
        />
      )}
      {generating && <GenerateQuestions courseId={course} onClose={() => setGenerating(false)} />}
    </div>
  );
}

export function WrongQuestions() {
  const { navigate, courses } = useApp();
  const [course, setCourse] = useCourseFilter();
  const [tab, setTab] = useState("active");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string[]>([]);
  const [practice, setPractice] = useState(false);
  const q = useData("wrong.list", course ? { course_id: course } : {});
  const { run, remove } = useActions();

  const all = arr(q.data).map((w) => {
    let question = w.question ?? w.question_json;
    if (typeof question === "string") {
      try { question = JSON.parse(question); } catch { question = {}; }
    }
    return { ...w, question: question || {} };
  });
  const list = all.filter((w) =>
    (tab === "all" || (tab === "mastered" ? !!w.mastered : !w.mastered)) &&
    (!query || `${w.question.stem || ""} ${w.question.kp || ""}`.toLowerCase().includes(query.toLowerCase())),
  );

  return (
    <div className="page">
      <PageHeader
        title="错题本"
        description="回顾错误原因，反复练习，直到真正掌握。"
        actions={<button className="btn btn-primary" disabled={!all.some((w) => !w.mastered)} onClick={() => setPractice(true)}><RotateCcw size={16} />重练错题</button>}
      />
      <div className="toolbar">
        <Tabs value={tab} onChange={setTab} items={[
          { value: "active", label: "待复习", count: all.filter((w) => !w.mastered).length },
          { value: "mastered", label: "已掌握", count: all.filter((w) => w.mastered).length },
          { value: "all", label: "全部", count: all.length },
        ]} />
        <span className="grow" />
        <CourseSelect value={course} onChange={setCourse} className="select-auto" />
        <SearchInput value={query} onChange={setQuery} placeholder="搜索错题" />
      </div>
      <State q={q}>
        {list.length ? (
          <div className="col">
            {list.map((w) => {
              const open = expanded.includes(w.id);
              return (
                <div className="card wrong-card" key={w.id}>
                  <div className="row between wrap">
                    <div className="row wrap gap-sm">
                      <Badge tone="blue">{typeLabels[w.question.type] || "题目"}</Badge>
                      <span className="muted small">{w.course_name || courses.find((c) => c.id === w.course_id)?.name}</span>
                      {w.question.kp && <span className="chip">{w.question.kp}</span>}
                      <Badge tone={w.mastered ? "green" : "red"}>{w.mastered ? "已掌握" : `错误 ${w.wrong_count || 1} 次`}</Badge>
                    </div>
                    <span className="muted small">{formatDate(w.updated_at, false)}</span>
                  </div>
                  {open ? (
                    <QuestionInput q={w.question} value={w.user_answer || ""} disabled showAnswer />
                  ) : (
                    <Markdown className="bank-stem">{w.question.stem}</Markdown>
                  )}
                  <div className="row between wrap wrong-footer">
                    <button className="text-btn" onClick={() => setExpanded((e) => open ? e.filter((x) => x !== w.id) : [...e, w.id])}>
                      {open ? "收起解析" : "查看答案与解析"}<ChevronDown size={14} className={cx("chevron", open && "rotated")} />
                    </button>
                    <div className="row gap-sm">
                      <button className="btn btn-sm btn-ghost" onClick={() => navigate("notes", { course: w.course_id, create: 1, content: `${w.question.stem}\n\n正确答案：${w.question.answer || ""}\n\n${w.question.explanation || ""}` })}>记为笔记</button>
                      <button className="btn btn-sm" onClick={() => void run("wrong.update", { id: w.id, mastered: !w.mastered }, w.mastered ? "已移回待复习" : "已标记为掌握")}>
                        {w.mastered ? <><RotateCcw size={14} />重新复习</> : <><Check size={14} />标记已掌握</>}
                      </button>
                      <button className="icon-btn" aria-label="删除错题" onClick={() => void remove("wrong.delete", { id: w.id }, "删除错题", "确定从错题本中删除这道题吗？")}><Trash2 size={15} /></button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="card"><Empty icon={<BookMarked size={26} />} title={tab === "mastered" ? "还没有已掌握的错题" : "暂无待复习错题"} description="完成测评或练习后，做错的题目会自动收录到这里。" action={<button className="btn" onClick={() => navigate("assessment", { kind: "practice", course: course || undefined })}>前往自主练习</button>} /></div>
        )}
      </State>
      {practice && <GenerateAssessment initialKind="practice" initialSource="wrong" onClose={() => setPractice(false)} />}
    </div>
  );
}
