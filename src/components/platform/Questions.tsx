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
import { Copy, Download, Upload } from "lucide-react";
import { downloadBlob, num, toastError } from "../shared/ui";
import "./grading.css";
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
        await rpc("questions.save", { ...q, course_id: form.course_id, source: "ai" });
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

const sourceLabels: Record<string, string> = {
  manual: "手动添加", ai: "智能生成", import: "批量导入", course: "课程资料",
};

function ImportQuestions({ courseId, onClose }: { courseId: string; onClose: () => void }) {
  const { courses } = useApp();
  const [cid, setCid] = useState(courseId || courses[0]?.id || "");
  const [content, setContent] = useState("");
  const [format, setFormat] = useState("");
  const [status, setStatus] = useState("draft");
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [preview, setPreview] = useState<any>(null);
  const [checking, setChecking] = useState(false);
  const { busy, run } = useActions();

  const payload = () => ({
    course_id: cid, content, ...(format ? { format } : {}), status,
    skip_duplicates: skipDuplicates, skip_invalid: skipInvalid,
  });

  async function check() {
    setChecking(true);
    try {
      setPreview(await rpc("questions.import", { ...payload(), preview: true }));
    } catch (e) { setPreview(null); toastError(e); }
    finally { setChecking(false); }
  }

  function template() {
    const rows = [
      ["题型", "题干", "选项", "答案", "其他可接受答案", "解析", "章节", "知识点", "难度", "分值", "标签", "仅人工评分"],
      ["单选题", "1 + 1 等于多少？", "A. 1|B. 2|C. 3", "B", "", "两数相加得 2。", "", "加法", "1", "2", "基础", "false"],
      ["填空题", "二分之一写成小数是____。", "", "0.5", JSON.stringify(["0.50"]), "", "", "分数与小数", "1", "2", "基础", "false"],
    ];
    downloadBlob("\uFEFF" + rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(",")).join("\r\n"), "题库导入模板.csv", "text/csv;charset=utf-8");
  }

  const errors = arr(preview?.errors);
  return <Modal title="导入题目" description="支持 CSV 和 JSON 文件，单次最多导入 1000 道题。" onClose={onClose} size="lg" footer={
    <>
      <button className="btn" onClick={onClose}>取消</button>
      <Button loading={checking} disabled={!cid || !content.trim()} onClick={() => void check()}>检查并预览</Button>
      <Button className="btn-primary" loading={busy} disabled={!preview || !preview.count || (errors.length > 0 && !skipInvalid)} onClick={async () => {
        const r = await run("questions.import", payload());
        if (r) { toast(`已导入 ${r.count} 道题${r.duplicates ? `，跳过 ${r.duplicates} 道重复题目` : ""}`); onClose(); }
      }}>确认导入</Button>
    </>
  }>
    <div className="form-stack">
      <div className="form-grid">
        <Field label="导入到课程" required><CourseSelect value={cid} all={false} onChange={(v) => { setCid(v); setPreview(null); }} /></Field>
        <Field label="导入后的状态"><select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="draft">草稿</option><option value="private">仅教师可见</option><option value="public">公开，学生可练习</option>
        </select></Field>
      </div>
      <div className="row between wrap">
        <input type="file" accept=".csv,.json,text/csv,application/json" aria-label="选择题目文件" onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          if (f.size > 5 * 1024 * 1024) return toast("文件不能超过 5 MB", "error");
          try {
            setContent(await f.text());
            setFormat(f.name.toLowerCase().endsWith(".json") ? "json" : "csv");
            setPreview(null);
          } catch (err) { toastError(err); }
        }} />
        <button className="text-btn" onClick={template}><Download size={14} />下载 CSV 模板</button>
      </div>
      <Field label="题目内容"><textarea className="textarea" rows={7} value={content} placeholder="上传文件，或在此粘贴 CSV、JSON 内容" onChange={(e) => { setContent(e.target.value); setFormat(""); setPreview(null); }} /></Field>
      <div className="row wrap gap-lg">
        <label className="row gap-xs small"><input type="checkbox" checked={skipDuplicates} onChange={(e) => { setSkipDuplicates(e.target.checked); setPreview(null); }} />跳过重复题目</label>
        <label className="row gap-xs small"><input type="checkbox" checked={skipInvalid} onChange={(e) => setSkipInvalid(e.target.checked)} />跳过有错误的题目</label>
      </div>
      {preview && <>
        <div className="inline-note">可导入 {preview.count} 道题，重复 {preview.duplicates} 道，错误 {errors.length} 道。</div>
        {errors.length > 0 && <div className="inline-note grading-error grading-scope">{errors.slice(0, 20).map((e) => <div key={e.row}>第 {e.row} 道题：{e.message}</div>)}</div>}
        {arr(preview.items).length > 0 && <div className="table-wrap"><table className="table">
          <thead><tr><th>题型</th><th>题干</th><th>答案</th><th>分值</th></tr></thead>
          <tbody>{arr(preview.items).slice(0, 20).map((item, i) => <tr key={i}><td className="nowrap">{typeLabels[item.type]}</td><td>{item.stem}</td><td>{item.answer}</td><td>{item.points}</td></tr>)}</tbody>
        </table></div>}
      </>}
    </div>
  </Modal>;
}

function BatchQuestions({ ids, items, onClose, onDone }: { ids: string[]; items: any[]; onClose: () => void; onDone: () => void }) {
  const [operation, setOperation] = useState("difficulty");
  const [difficulty, setDifficulty] = useState(2);
  const [points, setPoints] = useState("2");
  const [enabled, setEnabled] = useState({ chapter: false, kp: false, tags: true });
  const [chapter, setChapter] = useState("");
  const [kp, setKp] = useState("");
  const [tags, setTags] = useState("");
  const [tagMode, setTagMode] = useState("add");
  const { busy, run } = useActions();
  const courseIds = [...new Set(items.filter((i) => ids.includes(i.id)).map((i) => i.course_id))];
  const detail = useData(courseIds.length === 1 ? "courses.get" : null, { course_id: courseIds[0] });

  async function save() {
    const p: any = { ids, operation };
    if (operation === "difficulty") p.difficulty = Number(difficulty);
    if (operation === "points") p.points = Number(points);
    if (operation === "classify") {
      if (!enabled.chapter && !enabled.kp && !enabled.tags) return toast("请选择要修改的分类信息", "error");
      if (enabled.chapter) p.chapter = chapter;
      if (enabled.kp) p.kp = kp;
      if (enabled.tags) {
        p.tags = tags.split(/[,，、;；\n]/).map((x) => x.trim()).filter(Boolean);
        p.tag_mode = tagMode;
      }
    }
    const r = await run("questions.batch", p, `已更新 ${ids.length} 道题`);
    if (r) { onDone(); onClose(); }
  }

  return <Modal title={`批量修改 ${ids.length} 道题`} onClose={onClose} footer={
    <><button className="btn" onClick={onClose}>取消</button><Button className="btn-primary" loading={busy} onClick={() => void save()}>保存修改</Button></>
  }>
    <div className="form-stack">
      <Field label="修改内容"><select className="select" value={operation} onChange={(e) => setOperation(e.target.value)}>
        <option value="difficulty">设置难度</option><option value="points">设置分值</option><option value="classify">设置章节、知识点或标签</option>
      </select></Field>
      {operation === "difficulty" && <Field label="难度"><select className="select" value={difficulty} onChange={(e) => setDifficulty(Number(e.target.value))}>
        {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{difficultyLabels[n]}</option>)}
      </select></Field>}
      {operation === "points" && <Field label="分值"><input className="input" type="number" min={0.5} max={1000} step={0.5} value={points} onChange={(e) => setPoints(e.target.value)} /></Field>}
      {operation === "classify" && <>
        <label className="row gap-xs"><input type="checkbox" checked={enabled.chapter} onChange={(e) => setEnabled({ ...enabled, chapter: e.target.checked })} />修改章节</label>
        {enabled.chapter && <><input className="input" list="batch-chapters" aria-label="章节" value={chapter} onChange={(e) => setChapter(e.target.value)} placeholder="输入章节，留空表示清除" />
          <datalist id="batch-chapters">{arr(detail.data?.chapters).map((c) => <option key={c.id} value={c.title} />)}</datalist></>}
        <label className="row gap-xs"><input type="checkbox" checked={enabled.kp} onChange={(e) => setEnabled({ ...enabled, kp: e.target.checked })} />修改知识点</label>
        {enabled.kp && <><input className="input" list="batch-kps" aria-label="知识点" value={kp} onChange={(e) => setKp(e.target.value)} placeholder="输入知识点，多个知识点用顿号分隔" />
          <datalist id="batch-kps">{arr(detail.data?.chapters).flatMap((c) => arr(c.knowledge_points)).map((k, i) => <option key={k.id || i} value={typeof k === "string" ? k : k.title} />)}</datalist></>}
        <label className="row gap-xs"><input type="checkbox" checked={enabled.tags} onChange={(e) => setEnabled({ ...enabled, tags: e.target.checked })} />修改标签</label>
        {enabled.tags && <div className="form-grid">
          <select className="select" aria-label="标签修改方式" value={tagMode} onChange={(e) => setTagMode(e.target.value)}>
            <option value="add">添加标签</option><option value="remove">移除指定标签</option><option value="replace">替换全部标签</option>
          </select>
          <input className="input" aria-label="标签" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="多个标签用顿号分隔" />
        </div>}
      </>}
    </div>
  </Modal>;
}

export function Questions() {
  const { staff, courses, navigate } = useApp();
  const [course, setCourse] = useCourseFilter();
  const [query, setQuery] = useState("");
  const emptyFilters = { chapter: "", kp: "", type: "", difficulty: "", status: "", source: "", tag: "", usage: "" };
  const [filters, setFilters] = useState(emptyFilters);
  const [sort, setSort] = useState("oldest");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [selected, setSelected] = useState<Record<string, any>>({});
  const [editing, setEditing] = useState<{ q?: any } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [batching, setBatching] = useState(false);
  const [selectingAll, setSelectingAll] = useState(false);
  const debounced = useDebounced(query.trim(), 300);
  const { run, remove, busy, confirm } = useActions();

  const params = {
    course_id: course || undefined,
    query: debounced || undefined,
    ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== "")),
    ...(filters.difficulty ? { difficulty: Number(filters.difficulty) } : {}),
    sort,
  };
  const filterKey = JSON.stringify(params);
  useEffect(() => { setPage(1); setSelected({}); }, [filterKey]);
  useEffect(() => { setFilters((f) => ({ ...f, chapter: "", kp: "" })); }, [course]);

  const q = useData("questions.list", { ...params, page, pageSize });
  const facets = useData("questions.facets", { course_id: course || undefined });
  const detail = useData(course ? "courses.get" : null, { course_id: course });
  const items = arr(q.data?.items);
  const currentPage = Number(q.data?.page || page);
  const ids = Object.keys(selected);

  useEffect(() => {
    if (q.data?.page && q.data.page !== page) setPage(q.data.page);
  }, [q.data, page]);

  const setFilter = (k: keyof typeof emptyFilters, v: string) => setFilters((f) => ({ ...f, [k]: v }));
  const chapters = [...new Set<string>([...arr(detail.data?.chapters).map((c) => String(c.title)), ...arr(facets.data?.chapters).map(String)])];
  const sources = [...new Set<string>([...Object.keys(sourceLabels), ...arr(facets.data?.sources).map(String)])];
  const pageSelected = items.length > 0 && items.every((i) => selected[i.id]);

  async function exportQuestions(format: "csv" | "json", onlySelected = false) {
    try {
      const r = await rpc<any>("questions.export", { ...params, format, ...(onlySelected ? { ids } : {}) });
      downloadBlob(r.content, r.filename, r.mime);
      toast(`已导出 ${r.count} 道题`);
    } catch (e) { toastError(e); }
  }

  async function batch(operation: string) {
    if (operation === "delete" && !(await confirm({
      title: `删除 ${ids.length} 道题`,
      message: "确定从题库中删除所选题目吗？已发布作业和测评中保存的题目不受影响。",
      confirmText: "删除", danger: true,
    }))) return;
    const r = await run(operation === "duplicate" ? "questions.duplicate" : "questions.batch",
      operation === "duplicate" ? { ids } : { ids, operation });
    if (r) {
      toast(operation === "duplicate" ? `已复制 ${r.count} 道题为草稿` : `已处理 ${r.count} 道题`);
      setSelected({});
    }
  }

  async function selectAll() {
    setSelectingAll(true);
    try {
      const total = Number(q.data?.total || 0);
      if (total > 1000) { toast("单次最多选择 1000 道题，请缩小筛选范围", "error"); return; }
      const next: Record<string, any> = {};
      for (let p = 1; p <= Math.ceil(total / 200); p++) {
        const r = await rpc<any>("questions.list", { ...params, page: p, pageSize: 200 });
        for (const item of arr(r.items)) next[item.id] = item;
      }
      setSelected(next);
    } catch (e) { toastError(e); }
    finally { setSelectingAll(false); }
  }

  return (
    <div className="page grading-scope">
      <PageHeader
        title={staff ? "题库管理" : "练习题库"}
        description={staff ? "维护课程题目，为作业和测评准备丰富的练习。" : "浏览公开练习题，选择章节开始自主练习。"}
        actions={staff ? <>
          <button className="btn" onClick={() => courses.length ? setImporting(true) : toast("请先创建课程", "error")}><Upload size={16} />导入</button>
          <details className="grading-more">
            <summary className="btn"><Download size={16} />导出</summary>
            <div className="grading-menu" onClick={(e) => { const d = (e.currentTarget as HTMLElement).closest("details"); if (d) d.open = false; }}>
              <button onClick={() => void exportQuestions("csv")}>导出筛选结果为 CSV</button>
              <button onClick={() => void exportQuestions("json")}>导出筛选结果为 JSON</button>
              {ids.length > 0 && <>
                <button onClick={() => void exportQuestions("csv", true)}>导出所选题目为 CSV</button>
                <button onClick={() => void exportQuestions("json", true)}>导出所选题目为 JSON</button>
              </>}
            </div>
          </details>
          <button className="btn" onClick={() => setGenerating(true)}><Sparkles size={16} />智能出题</button>
          <button className="btn btn-primary" onClick={() => courses.length ? setEditing({}) : toast("请先创建课程", "error")}><Plus size={16} />添加题目</button>
        </> : <>
          <button className="btn" onClick={() => navigate("wrong", { course: course || undefined })}><BookMarked size={16} />错题本</button>
          <button className="btn btn-primary" onClick={() => navigate("assessment", { kind: "practice", course: course || undefined, create: 1, chapter: filters.chapter && filters.chapter !== "__none__" ? filters.chapter : undefined })}><Layers size={16} />开始练习</button>
        </>}
      />
      {!staff && num(facets.data?.locked_count) > 0 && <div className="inline-note grading-bottom">有 {facets.data.locked_count} 道题正在用于尚未公布成绩的作业或测评，公布后可在题库中练习。</div>}
      <div className="card">
        <div className="grading-filters">
          <CourseSelect value={course} onChange={setCourse} />
          <select className="select" value={filters.chapter} onChange={(e) => setFilter("chapter", e.target.value)} aria-label="筛选章节">
            <option value="">全部章节</option>
            {chapters.map((c) => <option key={c} value={c}>{c}</option>)}
            <option value="__none__">未分章节</option>
          </select>
          <select className="select" value={filters.kp} onChange={(e) => setFilter("kp", e.target.value)} aria-label="筛选知识点">
            <option value="">全部知识点</option>
            {arr(facets.data?.knowledge).map((k) => <option key={k} value={k}>{k}</option>)}
            <option value="__none__">未设置知识点</option>
          </select>
          <select className="select" value={filters.type} onChange={(e) => setFilter("type", e.target.value)} aria-label="筛选题型">
            <option value="">全部题型</option>
            {Object.entries(typeLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select className="select" value={filters.difficulty} onChange={(e) => setFilter("difficulty", e.target.value)} aria-label="筛选难度">
            <option value="">全部难度</option>
            {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{difficultyLabels[n]}</option>)}
          </select>
          <select className="select" value={filters.tag} onChange={(e) => setFilter("tag", e.target.value)} aria-label="筛选标签">
            <option value="">全部标签</option>
            {arr(facets.data?.tags).map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          {staff && <>
            <select className="select" value={filters.status} onChange={(e) => setFilter("status", e.target.value)} aria-label="筛选状态">
              <option value="">全部状态</option><option value="public">公开</option><option value="private">仅教师可见</option><option value="draft">草稿</option>
            </select>
            <select className="select" value={filters.source} onChange={(e) => setFilter("source", e.target.value)} aria-label="筛选来源">
              <option value="">全部来源</option>
              {sources.map((s) => <option key={s} value={s}>{sourceLabels[s] || s}</option>)}
            </select>
            <select className="select" value={filters.usage} onChange={(e) => setFilter("usage", e.target.value)} aria-label="筛选使用情况">
              <option value="">全部使用情况</option><option value="used">已使用</option><option value="unused">未使用</option>
              <option value="homework">用于作业</option><option value="assessment">用于测评</option><option value="active">用于进行中的任务</option>
            </select>
          </>}
        </div>
        <div className="card-toolbar wrap">
          <SearchInput value={query} onChange={setQuery} placeholder={staff ? "搜索题干、选项、知识点、解析或标签" : "搜索题干、选项、知识点或标签"} className="grow" />
          <div className="row wrap">
            <select className="select select-auto" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="题目排序">
              <option value="oldest">最早创建</option><option value="newest">最新创建</option><option value="updated">最近更新</option>
              <option value="difficulty_asc">难度从低到高</option><option value="difficulty_desc">难度从高到低</option>
              <option value="points_asc">分值从低到高</option><option value="points_desc">分值从高到低</option>
              <option value="chapter">按章节排序</option><option value="type">按题型排序</option>
              {staff && <><option value="usage_desc">使用次数从多到少</option><option value="usage_asc">使用次数从少到多</option></>}
            </select>
            <button className="text-btn" onClick={() => { setFilters(emptyFilters); setQuery(""); setSort("oldest"); }}>重置</button>
          </div>
        </div>
        {staff && items.length > 0 && <div className={ids.length ? "grading-batch" : "card-toolbar wrap"}>
          <label className="bank-select small"><input type="checkbox" checked={pageSelected} onChange={(e) => setSelected((s) => {
            const next = { ...s };
            for (const item of items) { if (e.target.checked) next[item.id] = item; else delete next[item.id]; }
            return next;
          })} />{ids.length ? `已选 ${ids.length} 道题` : "选择本页"}</label>
          {ids.length > 0 ? <>
            <Button className="btn-sm" disabled={busy} onClick={() => void batch("publish")}>公开</Button>
            <Button className="btn-sm" disabled={busy} onClick={() => void batch("unpublish")}>取消公开</Button>
            <Button className="btn-sm" disabled={busy} onClick={() => setBatching(true)}>批量修改</Button>
            <Button className="btn-sm" disabled={busy} onClick={() => void batch("duplicate")}>复制</Button>
            <Button className="btn-sm" disabled={busy} onClick={() => void batch("delete")}>删除</Button>
            {ids.length < Number(q.data?.total || 0) && <Button className="btn-sm btn-ghost" loading={selectingAll} onClick={() => void selectAll()}>选择全部 {q.data?.total} 道</Button>}
            <button className="text-btn" onClick={() => setSelected({})}>取消选择</button>
          </> : <span className="muted small">共 {q.data?.total || 0} 道题</span>}
        </div>}
        <State q={q}>
          {items.length ? (
            <div className="bank-list">
              {items.map((item, i) => {
                const open = expanded.includes(item.id);
                return (
                  <div className="bank-item" key={item.id}>
                    <div className="row between wrap">
                      <div className="row wrap gap-sm">
                        {staff && <input type="checkbox" aria-label={`选择第 ${(currentPage - 1) * pageSize + i + 1} 道题`} checked={!!selected[item.id]}
                          onChange={(e) => setSelected((s) => {
                            const next = { ...s };
                            if (e.target.checked) next[item.id] = item; else delete next[item.id];
                            return next;
                          })} />}
                        <span className="bank-index">{(currentPage - 1) * pageSize + i + 1}</span>
                        <Badge tone="blue">{typeLabels[item.type] || "题目"}</Badge>
                        <Badge tone={item.difficulty <= 1 ? "green" : item.difficulty >= 3 ? "amber" : "default"}>{difficultyLabels[item.difficulty] || "中等"}</Badge>
                        <span className="muted small">{item.points ?? 2} 分</span>
                        <span className="muted small">{[item.course_name, item.chapter, item.kp].filter(Boolean).join(" · ")}</span>
                        {staff && item.status && item.status !== "public" && <Badge>{item.status === "private" ? "仅教师可见" : "草稿"}</Badge>}
                        {item.manual_only && <Badge tone="amber">仅人工评分</Badge>}
                      </div>
                      <div className="row gap-xs">
                        {staff && <>
                          <button className="icon-btn tiny" title="编辑题目" aria-label="编辑题目" onClick={() => setEditing({ q: item })}><Pencil size={14} /></button>
                          <button className="icon-btn tiny" title="复制题目" aria-label="复制题目" disabled={busy} onClick={() => void run("questions.duplicate", { id: item.id }, "已复制为草稿")}><Copy size={14} /></button>
                          <button className="icon-btn tiny" aria-label="删除题目" title="删除题目" onClick={() => void remove("questions.delete", { id: item.id }, "删除题目", "确定从题库中删除这道题吗？")}><Trash2 size={14} /></button>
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
                    {(arr(item.tags).length > 0 || staff) && <div className="grading-tags bank-usage">
                      {arr(item.tags).map((t) => <button key={t} className="filter-chip" onClick={() => setFilter("tag", String(t))}>{String(t)}</button>)}
                      {staff && <span className="muted small">{sourceLabels[item.source] || item.source || "手动添加"} · 使用 {num(item.usage_count)} 次</span>}
                    </div>}
                    {staff && (
                      <>
                        <button className="text-btn" onClick={() => setExpanded((e) => open ? e.filter((x) => x !== item.id) : [...e, item.id])}>
                          {open ? "收起答案" : "查看答案与解析"}<ChevronDown size={14} className={cx("chevron", open && "rotated")} />
                        </button>
                        {open && <div className="answer-explain">
                          <div><strong>参考答案：</strong><Markdown>{item.answer}</Markdown></div>
                          {arr(item.accepted_answers).length > 0 && <div><strong>其他可接受答案：</strong>{arr(item.accepted_answers).join("；")}</div>}
                          {item.explanation && <div><strong>解析</strong><Markdown>{item.explanation}</Markdown></div>}
                          {arr(item.usage).length > 0 && <div><strong>使用位置</strong>
                            <div className="row wrap gap-sm mt">{arr(item.usage).map((u) => <button key={`${u.task_type}:${u.id}`} className="text-btn"
                              onClick={() => navigate(u.task_type === "homework" ? "homework" : "assessment", { id: u.id, course: item.course_id })}>
                              {u.task_type === "homework" ? "作业" : "测评"}：{u.title}
                            </button>)}</div>
                          </div>}
                        </div>}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ) : <Empty icon={<Layers size={25} />} title="没有找到题目" description={staff ? "添加题目、导入题目或使用智能出题丰富题库。" : "请调整筛选条件，或选择其他课程。"} />}
          <div className="grading-pagination">
            <div className="row wrap gap-sm">
              <span className="muted small">共 {q.data?.total || 0} 道题，第 {currentPage} / {q.data?.totalPages || 1} 页</span>
              <label className="row gap-xs small muted">每页<select className="select select-auto" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
                {[10, 15, 20, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>道</label>
            </div>
            <Pagination page={currentPage} total={Number(q.data?.total || 0)} pageSize={pageSize} onChange={setPage} />
          </div>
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
      {importing && <ImportQuestions courseId={course} onClose={() => setImporting(false)} />}
      {batching && <BatchQuestions ids={ids} items={Object.values(selected)} onClose={() => setBatching(false)} onDone={() => setSelected({})} />}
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
        description="回顾已公布成绩的作业、测评以及自主练习中的错题。"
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
                    <QuestionInput q={w.question} value={w.user_answer || ""} disabled showAnswer={w.question.answer !== undefined} />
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
