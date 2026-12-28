"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Library, Pencil, Plus, Trash2 } from "lucide-react";
import { typeLabels } from "../shared/api";
import {
  arr, Badge, Button, cx, difficultyLabels, Empty, Field, Markdown, Modal,
  Pagination, questionOptions, SearchInput, Spinner, toast, Toggle, useData, useDebounced,
} from "../shared/ui";
import { useApp } from "./context";
import { isValidKnowledge, normalizeKnowledge } from "../../lib/platform/knowledge";

export function newQuestion(): any {
  return {
    id: `q_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    type: "single", stem: "", options: { A: "", B: "", C: "", D: "" },
    answer: "", explanation: "", chapter: "", kp: "", difficulty: 2, points: 2,
  };
}

export function QuestionEditor({
  question, courseId, onSave, onClose, bank = false,
}: {
  question?: any; courseId: string; onSave: (q: any, courseId: string) => Promise<boolean | void> | void;
  onClose: () => void; bank?: boolean;
}) {
  const { courses } = useApp();
  const [cid, setCid] = useState(courseId || courses[0]?.id || "");
  const [q, setQ] = useState<any>(() => {
    const base = question ? { ...question } : newQuestion();
    if (bank && !question) delete base.id;
    base.options = Object.fromEntries(questionOptions(base));
    return base;
  });
  const [saving, setSaving] = useState(false);
  const [tags, setTags] = useState<string>(arr(question?.tags).join("、"));
  const [accepted, setAccepted] = useState<string>(arr(question?.accepted_answers).join("\n"));
  const detail = useData(cid ? "courses.get" : null, { course_id: cid });
  const chapters = arr(detail.data?.chapters);
  const set = (k: string, v: any) => setQ((p: any) => ({ ...p, [k]: v }));
  const choice = q.type === "single" || q.type === "multi";
  const options: [string, string][] = Object.entries(q.options || {});

  function changeType(type: string) {
    setQ((p: any) => ({
      ...p, type, answer: "",
      options: ["single", "multi"].includes(type)
        ? (["single", "multi"].includes(p.type) ? p.options : { A: "", B: "", C: "", D: "" })
        : type === "judge" ? { 正确: "正确", 错误: "错误" } : {},
      points: type === "essay" ? 10 : type === "multi" ? 4 : 2,
    }));
  }

  function removeOption(key: string) {
    const remaining = options.filter(([k]) => k !== key);
    const mapping: Record<string, string> = {};
    const next: Record<string, string> = {};
    remaining.forEach(([k, v], i) => {
      const nk = String.fromCharCode(65 + i);
      mapping[k] = nk;
      next[nk] = v;
    });
    const answer = String(q.answer || "").split(",").filter((a) => mapping[a]).map((a) => mapping[a]).join(",");
    setQ((p: any) => ({ ...p, options: next, answer }));
  }

  async function save() {
    if (!cid) return toast("请选择课程", "error");
    if (!String(q.stem || "").trim()) return toast("请填写题干", "error");
    if (!String(q.answer || "").trim()) return toast("请填写正确答案", "error");
    if (choice && options.some(([, v]) => !String(v).trim())) return toast("请填写所有选项内容", "error");
    const points = Number(q.points ?? 2);
    if (!Number.isFinite(points) || points <= 0 || points > 1000) return toast("题目分值应大于 0 且不超过 1000", "error");
    const kp = String(q.kp || "").trim();
    if (kp && kp !== String(question?.kp || "").trim()) {
      for (const part of kp.split(/[、,，;；]/).map((x) => x.trim()).filter(Boolean)) {
        if (!isValidKnowledge(normalizeKnowledge(part)) || /@/.test(part))
          return toast(`知识点“${part}”格式不正确，请填写课程知识点名称`, "error");
      }
    }
    setSaving(true);
    try {
      await onSave({
        ...q, difficulty: Number(q.difficulty), points,
        tags: tags.split(/[,，、;；\n]/).map((x) => x.trim()).filter(Boolean),
        accepted_answers: q.type === "fill" ? accepted.split("\n").map((x) => x.trim()).filter(Boolean) : [],
        manual_only: !!q.manual_only,
      }, cid);
    } finally {
      setSaving(false);
    }
  }

  const chapter = chapters.find((c) => c.title === q.chapter);
  const kps = arr(chapter?.knowledge_points);

  return (
    <Modal title={question ? "编辑题目" : "添加题目"} onClose={onClose} size="lg" footer={
      <><button className="btn" onClick={onClose}>取消</button><Button className="btn-primary" loading={saving} onClick={save}>保存题目</Button></>
    }>
      <div className="form-stack">
        <div className="form-grid form-grid-3">
          {bank && <Field label="所属课程" required>
            <select className="select" value={cid} disabled={!!question?.id} onChange={(e) => { setCid(e.target.value); set("chapter", ""); }}>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>}
          <Field label="题型">
            <select className="select" value={q.type} onChange={(e) => changeType(e.target.value)}>
              {Object.entries(typeLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="难度">
            <select className="select" value={q.difficulty || 2} onChange={(e) => set("difficulty", Number(e.target.value))}>
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{difficultyLabels[n]}</option>)}
            </select>
          </Field>
          <Field label="分值"><input className="input" type="number" min={0.5} step={0.5} value={q.points ?? 2} onChange={(e) => set("points", e.target.value)} /></Field>
        </div>
        <Field label="题干" required hint="支持 Markdown 和数学公式，例如 $x^2 + 1$">
          <textarea className="textarea" rows={4} value={q.stem} onChange={(e) => set("stem", e.target.value)} placeholder="输入题目内容" />
        </Field>

        {choice && (
          <div className="field">
            <span className="field-label">选项与正确答案<em>*</em></span>
            <div className="col gap-sm">
              {options.map(([k, v]) => {
                const selected = String(q.answer || "").split(",").includes(k);
                return (
                  <div className="option-editor" key={k}>
                    <label className={cx("option-answer", selected && "selected")} title="设为正确答案">
                      <input
                        type={q.type === "multi" ? "checkbox" : "radio"}
                        name="correct-answer"
                        checked={selected}
                        onChange={() => {
                          if (q.type === "single") set("answer", k);
                          else {
                            const cur = String(q.answer || "").split(",").filter(Boolean);
                            set("answer", (selected ? cur.filter((x) => x !== k) : [...cur, k]).sort().join(","));
                          }
                        }}
                      />
                      {k}
                    </label>
                    <input className="input" value={v} aria-label={`选项 ${k}`} placeholder={`选项 ${k} 的内容`} onChange={(e) => set("options", { ...q.options, [k]: e.target.value })} />
                    <button type="button" className="icon-btn" disabled={options.length <= 2} aria-label="删除选项" onClick={() => removeOption(k)}><Trash2 size={15} /></button>
                  </div>
                );
              })}
              {options.length < 8 && <button type="button" className="btn btn-sm align-start" onClick={() => set("options", { ...q.options, [String.fromCharCode(65 + options.length)]: "" })}><Plus size={14} />添加选项</button>}
            </div>
          </div>
        )}

        {q.type === "judge" && (
          <Field label="正确答案" required>
            <select className="select" value={q.answer || ""} onChange={(e) => set("answer", e.target.value)}>
              <option value="">请选择</option><option value="正确">正确</option><option value="错误">错误</option>
            </select>
          </Field>
        )}
        {(q.type === "fill" || q.type === "essay") && (
          <Field label="参考答案" required hint={q.type === "fill" ? "多个空可使用分号分隔。" : undefined}>
            <textarea className="textarea" rows={q.type === "essay" ? 4 : 2} value={q.answer || ""} onChange={(e) => set("answer", e.target.value)} />
          </Field>
        )}

        {q.type === "fill" && (
          <Field label="其他可接受答案" hint="每行填写一个完整答案。评分时会忽略大小写、全角与半角字符及空白差异，并识别等值数字。">
            <textarea className="textarea" rows={2} value={accepted} onChange={(e) => setAccepted(e.target.value)} placeholder="例如：二分之一" />
          </Field>
        )}
        {["essay", "fill"].includes(q.type) && (
          <Toggle checked={!!q.manual_only} onChange={(v) => set("manual_only", v)} label="仅由教师人工评分"
            description={q.type === "essay" ? "开启后不生成智能参考分，由教师直接评分。" : "开启后不自动评分，由教师直接评分。"} />
        )}

        <Field label="答案解析"><textarea className="textarea" rows={3} value={q.explanation || ""} onChange={(e) => set("explanation", e.target.value)} /></Field>
        <div className="form-grid">
          <Field label="所属章节">
            <select className="select" value={q.chapter || ""} onChange={(e) => set("chapter", e.target.value)}>
              <option value="">未分章节</option>
              {q.chapter && !chapters.some((c) => c.title === q.chapter) && <option value={q.chapter}>{q.chapter}</option>}
              {chapters.map((c) => <option key={c.id} value={c.title}>{c.title}</option>)}
            </select>
          </Field>
          <Field label="知识点">
            <input className="input" list="question-kps" value={q.kp || ""} onChange={(e) => set("kp", e.target.value)} />
            <datalist id="question-kps">{kps.map((k) => <option key={k.id || k.title} value={typeof k === "string" ? k : k.title} />)}</datalist>
          </Field>
        </div>
        <Field label="标签" hint="多个标签用顿号或逗号分隔。">
          <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="例如：基础、期末复习" />
        </Field>
        {bank && (
          <Field label="开放范围">
            <select className="select" value={q.status || "public"} onChange={(e) => set("status", e.target.value)}>
              <option value="public">公开，学生可练习</option>
              <option value="private">仅教师可见</option>
              <option value="draft">草稿</option>
            </select>
          </Field>
        )}
      </div>
    </Modal>
  );
}

export function QuestionPicker({
  courseId, exclude = [], onPick, onClose,
}: {
  courseId: string; exclude?: string[]; onPick: (qs: any[]) => void; onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [type, setType] = useState("");
  const [chapter, setChapter] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<any[]>([]);
  const debounced = useDebounced(query, 250);
  const q = useData("questions.list", {
    course_id: courseId, query: debounced || undefined, type: type || undefined,
    chapter: chapter || undefined, page, page_size: 10,
  });
  const detail = useData("courses.get", { course_id: courseId });
  const items = arr(q.data?.items);

  return (
    <Modal title="从题库选择题目" onClose={onClose} size="lg" footer={
      <><span className="grow muted">已选择 {selected.length} 道题</span><button className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" disabled={!selected.length} onClick={() => { onPick(selected); onClose(); }}>添加所选题目</button></>
    }>
      <div className="col">
        <div className="row wrap">
          <SearchInput value={query} onChange={(v) => { setQuery(v); setPage(1); }} placeholder="搜索题目或知识点" className="grow" />
          <select className="select select-auto" value={chapter} onChange={(e) => { setChapter(e.target.value); setPage(1); }} aria-label="章节">
            <option value="">全部章节</option>
            {arr(detail.data?.chapters).map((c) => <option key={c.id} value={c.title}>{c.title}</option>)}
          </select>
          <select className="select select-auto" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }} aria-label="题型">
            <option value="">全部题型</option>
            {Object.entries(typeLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        {q.loading && !q.data ? <Spinner /> : items.length ? (
          <div className="col gap-sm">
            {items.map((item) => {
              const exists = exclude.includes(item.id);
              const checked = exists || selected.some((s) => s.id === item.id);
              return (
                <label key={item.id} className={cx("pick-question", checked && "checked", exists && "disabled")}>
                  <input type="checkbox" checked={checked} disabled={exists} onChange={(e) => setSelected((s) => e.target.checked ? [...s, item] : s.filter((x) => x.id !== item.id))} />
                  <div className="grow">
                    <div className="row wrap gap-sm"><Badge tone="blue">{typeLabels[item.type]}</Badge><span className="muted small">{difficultyLabels[item.difficulty]}</span>{item.chapter && <span className="muted small">{item.chapter}</span>}{exists && <span className="muted small">已添加</span>}</div>
                    <Markdown>{item.stem}</Markdown>
                  </div>
                </label>
              );
            })}
          </div>
        ) : <Empty title="没有找到题目" description="请调整筛选条件，或先在题库中添加题目。" />}
        <Pagination page={page} total={Number(q.data?.total || 0)} pageSize={10} onChange={setPage} />
      </div>
    </Modal>
  );
}

export function QuestionSetEditor({
  courseId, questions, onChange,
}: {
  courseId: string; questions: any[]; onChange: (qs: any[]) => void;
}) {
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState<{ index: number; q?: any } | null>(null);
  const total = questions.reduce((s, q) => s + Number(q.points || 0), 0);

  function move(i: number, d: number) {
    const next = [...questions];
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  }

  return (
    <div className="col">
      <div className="row between wrap">
        <span className="muted small">共 {questions.length} 道题{total ? `，合计 ${Math.round(total * 10) / 10} 分` : ""}</span>
        <div className="row wrap">
          <button type="button" className="btn btn-sm" disabled={!courseId} onClick={() => setPicking(true)}><Library size={14} />从题库选择</button>
          <button type="button" className="btn btn-sm" disabled={!courseId} onClick={() => setEditing({ index: -1 })}><Plus size={14} />新建题目</button>
        </div>
      </div>
      {questions.length ? (
        <div className="question-set">
          {questions.map((q, i) => (
            <div className="question-set-item" key={q.id || i}>
              <span className="question-set-index">{i + 1}</span>
              <div className="grow">
                <div className="row wrap gap-sm">
                  <Badge tone="blue">{typeLabels[q.type] || "题目"}</Badge>
                  <span className="muted small">{difficultyLabels[q.difficulty] || ""}</span>
                  {q.kp && <span className="muted small">{q.kp}</span>}
                </div>
                <Markdown className="compact-markdown">{q.stem}</Markdown>
                {["single", "multi"].includes(q.type) && (
                  <div className="mini-options">
                    {questionOptions(q).map(([k, v]) => <span key={k} className={cx(String(q.answer || "").split(",").includes(k) && "correct")}><b>{k}.</b> {v}</span>)}
                  </div>
                )}
                <div className="small muted">答案：{q.answer || "—"}</div>
              </div>
              <div className="question-set-actions">
                <label className="points-input">
                  <input type="number" min={0.5} step={0.5} aria-label={`第 ${i + 1} 题分值`} value={q.points ?? 2} onChange={(e) => onChange(questions.map((x, j) => j === i ? { ...x, points: Number(e.target.value) } : x))} />
                  <span>分</span>
                </label>
                <div className="row gap-xs">
                  <button type="button" className="icon-btn tiny" disabled={i === 0} aria-label="上移" onClick={() => move(i, -1)}><ArrowUp size={14} /></button>
                  <button type="button" className="icon-btn tiny" disabled={i === questions.length - 1} aria-label="下移" onClick={() => move(i, 1)}><ArrowDown size={14} /></button>
                  <button type="button" className="icon-btn tiny" aria-label="编辑题目" onClick={() => setEditing({ index: i, q })}><Pencil size={14} /></button>
                  <button type="button" className="icon-btn tiny" aria-label="删除题目" onClick={() => onChange(questions.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : <div className="dashed-empty">尚未添加题目</div>}
      {picking && <QuestionPicker courseId={courseId} exclude={questions.map((q) => q.id)} onPick={(qs) => onChange([...questions, ...qs])} onClose={() => setPicking(false)} />}
      {editing && <QuestionEditor
        question={editing.q}
        courseId={courseId}
        onClose={() => setEditing(null)}
        onSave={(q) => {
          onChange(editing.index < 0 ? [...questions, q] : questions.map((x, i) => i === editing.index ? q : x));
          setEditing(null);
        }}
      />}
    </div>
  );
}
