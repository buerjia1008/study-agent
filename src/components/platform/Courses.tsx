"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive, ArrowDown, ArrowRight, CalendarDays, ArrowUp, BookOpen, BookOpenCheck, Brain,
  CheckCircle2, ChevronDown, ChevronRight, ClipboardCheck, ClipboardList,
  Download, FileUp, GraduationCap, Layers, Library, Lightbulb, Megaphone,
  MessagesSquare, MoreHorizontal, Network, PackageOpen, Pencil, Plus, Sparkles,
  Trash2, Upload, Users, Check, List, LayoutGrid, ZoomIn, ZoomOut,
} from "lucide-react";
import { formatDate, formatSize, kindLabels, rpc } from "../shared/api";
import {
  arr, Badge, Button, CheckList, courseColor, courseColors, cx, downloadBlob,
  Empty, ErrorState, Field, FileIcon, Markdown, Modal, PageHeader, Progress,
  SearchInput, Section, Spinner, State, Status, Tabs, textOf, toast, toastError,
  useActions, useData, num,
} from "../shared/ui";
import { useApp } from "./context";
import { CourseFlow } from "./CourseFlow";
import CourseOverview from "./CourseOverview";
import CoursePreview from "./CoursePreview";
import AgentReturn from "./AgentReturn";

export function CourseCover({ course, small = false }: { course: any; small?: boolean }) {
  const color = courseColor(course);
  const name = String(course.name || "");
  const theme = /概率|统计|数学|代数|微积分/.test(name) ? "math" :
    /管理|经济|营销|金融/.test(name) ? "management" :
    /数据|计算|程序|信息|人工智能/.test(name) ? "data" : "book";
  return (
    <div className={cx("course-cover", "bx-cover", small && "small")} style={{ background: `linear-gradient(125deg, ${color}, ${color}b8)` }}>
      <svg className="course-cover-art" viewBox="0 0 240 140" fill="none" aria-hidden="true">
        <circle cx="190" cy="30" r="80" stroke="white" strokeOpacity=".13" strokeWidth="24" />
        <circle cx="190" cy="30" r="42" stroke="white" strokeOpacity=".15" />
        {theme === "math" ? (
          <g stroke="white" strokeOpacity=".75" strokeWidth="2.2" strokeLinecap="round">
            <path d="M125 112h105M132 116V30" strokeOpacity=".45" />
            <path d="M132 108c25 0 30-70 47-70s23 70 48 70" />
            <path d="M179 40v68" strokeDasharray="3 4" strokeOpacity=".45" />
            <circle cx="179" cy="38" r="4" fill="white" />
          </g>
        ) : theme === "management" ? (
          <g stroke="white" strokeOpacity=".7" strokeWidth="2">
            <path d="M178 48v22m-35 15V70h70v15" />
            <rect x="162" y="28" width="32" height="22" rx="5" fill="white" fillOpacity=".18" />
            <rect x="127" y="85" width="32" height="25" rx="5" fill="white" fillOpacity=".18" />
            <rect x="197" y="85" width="32" height="25" rx="5" fill="white" fillOpacity=".18" />
          </g>
        ) : theme === "data" ? (
          <g>
            <rect x="132" y="78" width="17" height="34" rx="3" fill="white" fillOpacity=".3" />
            <rect x="157" y="60" width="17" height="52" rx="3" fill="white" fillOpacity=".45" />
            <rect x="182" y="68" width="17" height="44" rx="3" fill="white" fillOpacity=".35" />
            <rect x="207" y="40" width="17" height="72" rx="3" fill="white" fillOpacity=".55" />
            <path d="M130 65l29-20 27 8 34-30" stroke="white" strokeOpacity=".8" strokeWidth="2" strokeLinecap="round" />
          </g>
        ) : (
          <g>
            <path d="M130 55c20-8 35-5 48 5 13-10 28-13 48-5v53c-20-8-35-5-48 5-13-10-28-13-48-5V55z" fill="white" fillOpacity=".16" stroke="white" strokeOpacity=".65" strokeWidth="2" strokeLinejoin="round" />
            <path d="M178 60v53" stroke="white" strokeOpacity=".65" strokeWidth="2" />
            <path d="M142 70l24 2M142 81l24 2M190 72l24-2M190 83l24-2" stroke="white" strokeOpacity=".5" strokeWidth="2" strokeLinecap="round" />
          </g>
        )}
      </svg>
      <span className="course-cover-code">{course.code || course.department || "课程"}</span>
      {!small && course.enrollment && <span className="bx-cover-type">{course.enrollment === "required" ? "必修" : "选修"}</span>}
      {!small && <span className="course-cover-name">{course.name}</span>}
    </div>
  );
}

export function CourseCard({ course, compact = false }: { course: any; compact?: boolean }) {
  const { navigate, staff } = useApp();
  const enter = () => navigate("course", { id: course.id });
  const progress = Math.round(num(course.progress));
  return (
    <article className={cx("course-card", "bx-course-card", compact && "compact")}>
      <button className="bx-cover-button" onClick={enter} aria-label={`进入课程：${course.name}`}>
        <CourseCover course={course} small={compact} />
      </button>
      <div className="course-card-body">
        <div className="row between">
          <h3><button className="bx-title-button" onClick={enter}>{course.name}</button></h3>
          {!compact && course.credits != null && <span className="bx-credit">{course.credits} 学分</span>}
        </div>
        <div className="bx-course-teacher">
          <GraduationCap size={14} /><span>{course.teacher_name || "授课教师"}</span>
          {course.department && <><i /> <span className="truncate" title={course.department}>{course.department}</span></>}
        </div>
        {!compact && <p className="line-2">{course.description || "进入课程，查看章节内容与学习资料。"}</p>}
        {!compact && course.textbook && <div className="bx-course-textbook" title={course.textbook}><BookOpen size={13} /><span className="truncate">{course.textbook}</span></div>}
        <div className="course-card-meta">
          <span>{num(course.chapter_count)} 章</span>
          <span>{num(course.file_count)} 份资料</span>
          <span>{staff ? `${num(course.student_count)} 名学生` : `${num(course.question_count)} 道题目`}</span>
          {!compact && course.hours != null && <span>{course.hours} 学时</span>}
        </div>
        {!compact && arr(course.classes).length > 0 && (
          <div className="bx-course-classes"><Users size={13} /><span className="truncate">{arr(course.classes).map((c) => c.name).join("、")}</span></div>
        )}
        <div className="course-card-progress">
          <div className="row between"><span>{staff ? "课程学习进度" : "学习进度"}</span><strong>{progress}%</strong></div>
          <Progress value={course.progress} color={courseColor(course)} />
        </div>
        <div className="bx-course-actions">
          <button className="btn btn-primary btn-sm grow" onClick={enter}>{staff ? "进入课程" : progress > 0 ? "继续学习" : "开始学习"}<ArrowRight size={14} /></button>
          <button className="btn btn-sm" onClick={() => navigate("library", { course: course.id })} aria-label={`${course.name}的资源库`} title="资源库"><Library size={15} />{!compact && "资料"}</button>
        </div>
      </div>
    </article>
  );
}

export function CourseEditor({ course, onClose }: { course?: any; onClose: () => void }) {
  const { classes, navigate, refreshSession, admin, user } = useApp();
  const options = useData(admin ? "admin.options" : null);
  const members = useData(admin && course ? "enrollment.members" : null, { course_id: course?.id, page_size: 1 });
  const [staffing, setStaffing] = useState<{ owner_id?: string; teacher_ids?: string[] }>({});
  const [form, setForm] = useState({
    term: course?.term || "",
    objectives: course?.objectives || "",
    enrollment_open: course ? !!Number(course.enrollment_open ?? 1) : true,
    name: course?.name || "",
    code: course?.code || "",
    description: course?.description || "",
    textbook: course?.textbook || "",
    credits: course?.credits ?? 2,
    department: course?.department || "",
    hours: course?.hours ?? "",
    enrollment: course?.enrollment || "",
    schedule: course?.schedule || "",
    color: courseColor(course),
    class_ids: arr(course?.classes).map((c) => c.id) as string[],
  });
  const { busy, run } = useActions();
  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const payload = {
      ...form,
      credits: Number(form.credits),
      class_ids: form.class_ids.filter((id) => !classes.some((c) => c.id === id && c.archived)),
      ...(admin ? staffing : {}),
    };
    const result = await run(course ? "courses.update" : "courses.create", course ? { course_id: course.id, ...payload } : payload, course ? "课程已更新" : "课程已创建");
    if (result) {
      await refreshSession();
      onClose();
      if (!course) {
        const id = result.id || result.course?.id;
        if (id) navigate("course", { id });
      }
    }
  }

  return (
    <Modal title={course ? "编辑课程" : "创建课程"} onClose={onClose} size="lg">
      <form className="form-stack" onSubmit={save}>
        <div className="form-grid">
          <Field label="课程名称" required><input className="input" required value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="例如：数据结构" /></Field>
          <Field label="课程代码"><input className="input" value={form.code} onChange={(e) => set("code", e.target.value)} placeholder="例如：CS101" /></Field>
        </div>
        <Field label="课程简介"><textarea className="textarea" rows={4} value={form.description} onChange={(e) => set("description", e.target.value)} placeholder="介绍课程内容、学习目标与教学安排" /></Field>
        <div className="form-grid form-grid-wide">
          <Field label="参考教材"><input className="input" value={form.textbook} onChange={(e) => set("textbook", e.target.value)} placeholder="教材名称" /></Field>
          <Field label="学分"><input className="input" type="number" min={0} max={30} step={0.5} value={form.credits} onChange={(e) => set("credits", e.target.value)} /></Field>
        </div>
        <div className="form-grid">
          <Field label="开课院系"><input className="input" maxLength={200} value={form.department} onChange={(e) => set("department", e.target.value)} placeholder="例如：计算机学院" /></Field>
          <Field label="课程性质"><select className="select" value={form.enrollment} onChange={(e) => set("enrollment", e.target.value)}><option value="">未设置</option><option value="required">必修课</option><option value="elective">选修课</option></select></Field>
          <Field label="学时"><input className="input" type="number" min={0} max={2000} step={1} value={form.hours} onChange={(e) => set("hours", e.target.value)} placeholder="例如：32" /></Field>
          <Field label="开课学期"><input className="input" maxLength={120} value={form.term} onChange={(e) => set("term", e.target.value)} placeholder="例如：2026—2027 学年第一学期" /></Field>
          <Field label="上课时间与地点"><input className="input" maxLength={200} value={form.schedule} onChange={(e) => set("schedule", e.target.value)} placeholder="例如：周一 1–2 节，教学楼 301" /></Field>
        </div>
        <Field label="课程目标"><textarea className="textarea" rows={3} maxLength={5000} value={form.objectives} onChange={(e) => set("objectives", e.target.value)} placeholder="描述学生完成本课程后应掌握的知识和能力" /></Field>
        <label className="toggle-row">
          <span className="grow"><strong>开放选课</strong><small>开放后，学生可以在课程目录中申请学习本课程。</small></span>
          <input type="checkbox" className="switch" checked={form.enrollment_open} onChange={(e) => set("enrollment_open", e.target.checked)} />
        </label>
        {admin && <div className="form-stack">
          <Field label="课程负责人">
            <select className="select" value={staffing.owner_id ?? course?.owner_id ?? user.id} onChange={(e) => setStaffing({ ...staffing, owner_id: e.target.value })}>
              {arr(options.data?.staff).map((t) => <option key={t.id} value={t.id}>{t.real_name}（{t.username}）</option>)}
            </select>
          </Field>
          <div className="field">
            <span className="field-label">协同授课教师</span>
            <CheckList
              items={arr(options.data?.staff).filter((t) => t.role === "teacher" && t.id !== (staffing.owner_id ?? course?.owner_id ?? user.id)).map((t) => ({ id: t.id, name: `${t.real_name}（${t.username}）` }))}
              value={staffing.teacher_ids ?? arr(members.data?.teachers).filter((t) => !t.is_owner && t.role === "teacher").map((t) => t.id)}
              onChange={(v) => setStaffing({ ...staffing, teacher_ids: v })}
              empty="暂无其他教师"
            />
          </div>
        </div>}
        <div className="field">
          <span className="field-label">课程主题色</span>
          <div className="color-options">
            {courseColors.map((c) => (
              <button type="button" key={c} aria-label={`选择颜色 ${c}`} aria-pressed={form.color === c} className={cx("color-option", form.color === c && "active")} style={{ background: c }} onClick={() => set("color", c)}>
                {form.color === c && <Check size={15} />}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="field-label">授课班级</span>
          <CheckList
            items={classes.filter((c) => !c.archived && (admin || c.owner_id === user.id || arr(course?.classes).some((x) => x.id === c.id)))}
            value={form.class_ids}
            onChange={(v) => set("class_ids", v)}
            empty="暂无班级，可以先创建课程，稍后分配班级。"
          />
        </div>
        <div className="form-footer">
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <Button type="submit" className="btn-primary" loading={busy} disabled={!form.name.trim()}>{course ? "保存修改" : "创建课程"}</Button>
        </div>
      </form>
    </Modal>
  );
}

function ImportCourses({ onClose }: { onClose: () => void }) {
  const { classes, navigate, refreshSession } = useApp();
  const packs = useData("courses.packs");
  const [selected, setSelected] = useState("");
  const [classIds, setClassIds] = useState<string[]>([]);
  const [tab, setTab] = useState("packs");
  const [json, setJson] = useState<any>(null);
  const [fileName, setFileName] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const { busy, run } = useActions();

  async function read(file?: File) {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      setJson(parsed);
      setFileName(file.name);
    } catch {
      setJson(null);
      setFileName("");
      toast("无法读取课程包，请选择有效的 JSON 文件", "error");
    }
  }

  async function submit() {
    const result = tab === "packs"
      ? await run("courses.import", { pack_id: selected, class_ids: classIds }, "课程包已导入")
      : await run("courses.importData", { data: json, class_ids: classIds }, "课程包已导入");
    if (result) {
      await refreshSession();
      onClose();
      const id = result.id || result.course?.id;
      if (id) navigate("course", { id });
    }
  }

  return (
    <Modal
      title="导入课程包"
      description="一次导入课程章节、知识点和学习资料。"
      onClose={onClose}
      size="lg"
      footer={<><button className="btn" onClick={onClose}>取消</button><Button className="btn-primary" loading={busy} disabled={tab === "packs" ? !selected : !json} onClick={submit}>导入课程</Button></>}
    >
      <div className="form-stack">
        <Tabs value={tab} onChange={setTab} items={[{ value: "packs", label: "可选课程包" }, { value: "file", label: "上传课程包" }]} />
        {tab === "packs" ? (
          packs.error ? <ErrorState error={packs.error} retry={packs.reload} /> :
          !packs.data ? <Spinner /> :
          arr(packs.data).length ? (
            <div className="pack-list">
              {arr(packs.data).map((p) => (
                <button type="button" key={p.id} className={cx("pack-item", selected === p.id && "selected")} onClick={() => setSelected(p.id)} disabled={!!p.imported}>
                  <span className="list-icon tone-blue"><PackageOpen size={21} /></span>
                  <span className="grow">
                    <strong>{p.name}</strong>
                    <span className="pack-desc">{p.description}</span>
                    <small>{num(p.file_count)} 份资料 · {num(p.question_count)} 道题目</small>
                  </span>
                  {p.imported ? <Badge tone="green">已导入</Badge> : <span className={cx("radio-dot", selected === p.id && "active")} />}
                </button>
              ))}
            </div>
          ) : <Empty title="暂无可导入的课程包" description="可以上传已导出的课程包文件。" />
        ) : (
          <>
            <button type="button" className="dropzone" onClick={() => input.current?.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void read(e.dataTransfer.files[0]); }}>
              <FileUp size={28} />
              <strong>{fileName || "选择课程包文件"}</strong>
              <span className="muted small">支持从课程中导出的 JSON 文件</span>
            </button>
            <input ref={input} type="file" accept=".json,application/json" hidden onChange={(e) => void read(e.target.files?.[0])} />
          </>
        )}
        <div className="field">
          <span className="field-label">分配到班级</span>
          <CheckList items={classes} value={classIds} onChange={setClassIds} empty="暂无班级，导入后仍可分配。" />
        </div>
      </div>
    </Modal>
  );
}

export function CourseCenter() {
  const { staff, navigate, params, user } = useApp();
  const [archived, setArchived] = useState(false);
  const q = useData("courses.list");
  const [query, setQuery] = useState(params.q || "");
  const [filter, setFilter] = useState("all");
  const [department, setDepartment] = useState(params.department || "");
  const [classId, setClassId] = useState("");
  const [term, setTerm] = useState("");
  const [credit, setCredit] = useState("");
  const [enrollment, setEnrollment] = useState("");
  const [sort, setSort] = useState("default");
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [create, setCreate] = useState(false);
  const [importing, setImporting] = useState(false);
  useEffect(() => { if (params.q !== undefined) setQuery(params.q); }, [params.q]);
  const courses = arr(q.data);
  const departments = Array.from(new Set(courses.map((c) => String(c.department || "未分类院系"))));
  const terms = Array.from(new Set(courses.flatMap((c) => arr(c.terms).map(String))));
  const credits = Array.from(new Set(courses.filter((c) => c.credits != null).map((c) => String(c.credits)))).sort((a, b) => Number(a) - Number(b));
  const classOptions = Array.from(new Map(courses.flatMap((c) => arr(c.classes)).map((c) => [c.id, c])).values());
  const matches = (c: any, f: string) => {
    const progress = num(c.progress);
    if (f === "active") return progress > 0 && progress < 100;
    if (f === "new") return progress <= 0;
    if (f === "done") return progress >= 100;
    if (f === "unassigned") return !arr(c.classes).length;
    return true;
  };
  const scoped = courses.filter((c) => {
    if (query.trim() && !`${c.name} ${c.code || ""} ${c.teacher_name || ""} ${c.description || ""} ${c.department || ""} ${c.textbook || ""}`.toLowerCase().includes(query.trim().toLowerCase())) return false;
    if (department && String(c.department || "未分类院系") !== department) return false;
    if (classId && !arr(c.classes).some((cl) => cl.id === classId)) return false;
    if (term && !arr(c.terms).includes(term)) return false;
    if (credit && String(c.credits) !== credit) return false;
    if (enrollment && c.enrollment !== enrollment) return false;
    return true;
  });
  const list = scoped.filter((c) => matches(c, filter));
  if (sort === "name") list.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  if (sort === "progress") list.sort((a, b) => num(b.progress) - num(a.progress));
  if (sort === "recent") list.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
  if (sort === "credits") list.sort((a, b) => num(b.credits) - num(a.credits));
  const filtered = !!(query || department || classId || term || credit || enrollment || filter !== "all");
  const reset = () => { setQuery(""); setDepartment(""); setClassId(""); setTerm(""); setCredit(""); setEnrollment(""); setFilter("all"); };
  const sum = (key: string) => courses.reduce((n, c) => n + num(c[key]), 0);

  return (
    <div className="page">
      <section className="bx-portal-hero bx-course-portal">
        <div className="bx-portal-copy">
          <span className="bx-eyebrow"><GraduationCap size={15} />课程中心</span>
          <h1>{staff ? "我的教学课程" : "探索课程，开启系统学习"}</h1>
          <p>{staff ? "组织课程内容，按照课前、课中、课后安排教学活动。" : "选择一门课程，完成课前准备、课堂学习与课后巩固。"}</p>
          <div className="bx-hero-search"><SearchInput value={query} onChange={setQuery} placeholder="搜索课程、教师、院系或教材" /></div>
        </div>
        <div className="bx-portal-side">
          <div className="bx-portal-stats">
            <div><strong>{courses.length}</strong><span>{staff ? "教学课程" : "我的课程"}</span></div>
            <div><strong>{sum("chapter_count")}</strong><span>课程章节</span></div>
            <div><strong>{sum("file_count")}</strong><span>学习资料</span></div>
            <div><strong>{Math.round(sum("credits") * 10) / 10}</strong><span>总学分</span></div>
          </div>
          <div className="row wrap">
            <button className="btn" onClick={() => navigate("enrollment")}><BookOpen size={16} />{staff ? "选课与审核" : "浏览与选课"}</button>
            {staff ? <>
              <button className="btn" onClick={() => setArchived(true)}><Archive size={16} />已归档课程</button>
              <button className="btn" onClick={() => setImporting(true)}><PackageOpen size={16} />导入课程包</button>
              {(!user.status || user.status === "active") && <button className="btn btn-primary" onClick={() => setCreate(true)}><Plus size={16} />创建课程</button>}
            </> : <>
              <button className="btn" onClick={() => navigate("classes")}><Users size={16} />加入班级</button>
              <button className="btn" onClick={() => navigate("library")}><Library size={16} />浏览资源库</button>
            </>}
          </div>
        </div>
      </section>

      <section className="card bx-course-filters" aria-label="课程筛选">
        <div className="bx-filter-row">
          <span className="bx-filter-label">开课院系</span>
          <div className="bx-filter-options">
            <button className={cx(!department && "active")} aria-pressed={!department} onClick={() => setDepartment("")}>全部 <small>{courses.length}</small></button>
            {departments.map((d) => (
              <button key={d} className={cx(department === d && "active")} aria-pressed={department === d} onClick={() => setDepartment(d)}>
                {d}<small>{courses.filter((c) => String(c.department || "未分类院系") === d).length}</small>
              </button>
            ))}
          </div>
        </div>
        <div className="bx-filter-row">
          <span className="bx-filter-label">课程筛选</span>
          <div className="bx-filter-options">
            <select className="select select-auto" aria-label="授课班级" value={classId} onChange={(e) => setClassId(e.target.value)}>
              <option value="">全部班级</option>{classOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select className="select select-auto" aria-label="开课学期" value={term} onChange={(e) => setTerm(e.target.value)}>
              <option value="">全部学期</option>{terms.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <select className="select select-auto" aria-label="课程学分" value={credit} onChange={(e) => setCredit(e.target.value)}>
              <option value="">全部学分</option>{credits.map((t) => <option key={t} value={t}>{t} 学分</option>)}
            </select>
            <select className="select select-auto" aria-label="课程性质" value={enrollment} onChange={(e) => setEnrollment(e.target.value)}>
              <option value="">必修与选修</option><option value="required">必修课</option><option value="elective">选修课</option>
            </select>
            {filtered && <button className="bx-reset" onClick={reset}>重置筛选</button>}
          </div>
        </div>
      </section>

      <div className="toolbar">
        <Tabs
          value={filter}
          onChange={setFilter}
          items={[
            { value: "all", label: "全部课程", count: scoped.length },
            { value: "active", label: "进行中", count: scoped.filter((c) => matches(c, "active")).length },
            { value: "new", label: "未开始", count: scoped.filter((c) => matches(c, "new")).length },
            { value: "done", label: "已完成", count: scoped.filter((c) => matches(c, "done")).length },
            ...(staff ? [{ value: "unassigned", label: "未分配班级", count: scoped.filter((c) => matches(c, "unassigned")).length }] : []),
          ]}
        />
        <span className="grow" />
        <span className="muted small">共 {list.length} 门课程</span>
        <select className="select select-auto" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="课程排序">
          <option value="default">默认排序</option>
          <option value="name">按名称排序</option>
          <option value="progress">按进度排序</option>
          <option value="recent">最近创建</option>
          <option value="credits">按学分排序</option>
        </select>
        <div className="segmented">
          <button className={layout === "grid" ? "active" : ""} onClick={() => setLayout("grid")} aria-label="卡片视图"><LayoutGrid size={16} /></button>
          <button className={layout === "list" ? "active" : ""} onClick={() => setLayout("list")} aria-label="列表视图"><List size={16} /></button>
        </div>
      </div>
      <State q={q}>
        {list.length ? (
          layout === "grid" ? (
            <div className="course-grid">{list.map((c) => <CourseCard key={c.id} course={c} />)}</div>
          ) : (
            <div className="card table-wrap">
              <table className="table">
                <thead><tr><th>课程</th><th>授课教师</th><th>院系</th><th>章节</th><th>资料</th><th>{staff ? "学生" : "学分"}</th><th style={{ width: 150 }}>进度</th><th>操作</th></tr></thead>
                <tbody>
                  {list.map((c) => (
                    <tr key={c.id} className="clickable" onClick={() => navigate("course", { id: c.id })}>
                      <td><div className="row"><span className="course-dot" style={{ background: courseColor(c) }} /><div><strong>{c.name}</strong><div className="muted small">{c.code}</div></div></div></td>
                      <td>{c.teacher_name || "—"}</td><td>{c.department || "—"}</td><td>{num(c.chapter_count)}</td><td>{num(c.file_count)}</td>
                      <td>{staff ? num(c.student_count) : c.credits ?? "—"}</td>
                      <td><Progress value={c.progress} color={courseColor(c)} label /></td>
                      <td><button className="btn btn-sm" onClick={(e) => { e.stopPropagation(); navigate("course", { id: c.id }); }}>进入课程</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : (
          <div className="card"><Empty icon={<GraduationCap size={26} />} title={courses.length ? "没有符合条件的课程" : "暂无课程"} description={courses.length ? "请调整搜索或筛选条件。" : staff ? "创建课程或导入课程包即可开始。" : "使用邀请码加入班级后，课程会显示在这里。"} action={courses.length ? <button className="btn" onClick={reset}>重置筛选</button> : undefined} /></div>
        )}
      </State>
      {create && <CourseEditor onClose={() => setCreate(false)} />}
      {importing && <ImportCourses onClose={() => setImporting(false)} />}
      {archived && <ArchivedCourses onClose={() => setArchived(false)} />}
    </div>
  );
}

function ArchivedCourses({ onClose }: { onClose: () => void }) {
  const q = useData("enrollment.archived");
  const { busy, run } = useActions();
  const { refreshSession } = useApp();
  return (
    <Modal title="已归档课程" onClose={onClose}>
      <State q={q}>
        {arr(q.data?.courses).length ? <div className="list">{arr(q.data.courses).map((c) => (
          <div className="list-row static" key={c.id}>
            <span className="list-icon tone-blue"><Archive size={17} /></span>
            <span className="grow"><strong>{c.name}</strong><small>{[c.code, c.term, c.teacher_name].filter(Boolean).join(" · ")}</small></span>
            <Button className="btn-sm" disabled={busy} onClick={async () => {
              if (await run("courses.restore", { course_id: c.id }, "课程已恢复")) await refreshSession();
            }}>恢复课程</Button>
          </div>
        ))}</div> : <Empty title="没有已归档的课程" />}
      </State>
    </Modal>
  );
}

function AssignClasses({ course, onClose }: { course: any; onClose: () => void }) {
  const { classes, refreshSession } = useApp();
  const [ids, setIds] = useState<string[]>(arr(course.classes).map((c) => c.id));
  const { busy, run } = useActions();
  return (
    <Modal title="分配授课班级" description={course.name} onClose={onClose} footer={
      <><button className="btn" onClick={onClose}>取消</button><Button className="btn-primary" loading={busy} onClick={async () => {
        if (await run("courses.assign", { course_id: course.id, class_ids: ids }, "授课班级已更新")) {
          await refreshSession();
          onClose();
        }
      }}>保存</Button></>
    }>
      <CheckList items={classes.map((c) => ({ ...c, description: `${num(c.student_count)} 名学生` }))} value={ids} onChange={setIds} empty="暂无班级，请先创建班级。" />
    </Modal>
  );
}

type EditTarget =
  | { type: "chapter"; item?: any }
  | { type: "knowledge"; item?: any; chapterId?: string };

function StructureEditor({ target, courseId, chapters, onClose }: { target: EditTarget; courseId: string; chapters: any[]; onClose: () => void }) {
  const [title, setTitle] = useState(target.item ? textOf(target.item) : "");
  const [description, setDescription] = useState(target.item?.description || "");
  const [chapterId, setChapterId] = useState(target.item?.chapter_id || (target.type === "knowledge" ? target.chapterId : "") || "");
  const { busy, run } = useActions();
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const result = target.type === "chapter"
      ? await run("chapters.save", {
          course_id: courseId, id: target.item?.id, title,
          sort_order: target.item?.sort_order ?? chapters.length + 1,
        }, "章节已保存")
      : await run("knowledge.save", {
          course_id: courseId, id: target.item?.id, chapter_id: chapterId || null, title, description,
        }, "知识点已保存");
    if (result) onClose();
  }
  return (
    <Modal title={`${target.item ? "编辑" : "添加"}${target.type === "chapter" ? "章节" : "知识点"}`} onClose={onClose}>
      <form className="form-stack" onSubmit={save}>
        <Field label={target.type === "chapter" ? "章节名称" : "知识点名称"} required>
          <input className="input" required value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        {target.type === "knowledge" && <>
          <Field label="所属章节">
            <select className="select" value={chapterId} onChange={(e) => setChapterId(e.target.value)}>
              <option value="">未分章节</option>
              {chapters.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          </Field>
          <Field label="知识点说明"><textarea className="textarea" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        </>}
        <div className="form-footer"><button type="button" className="btn" onClick={onClose}>取消</button><Button type="submit" className="btn-primary" loading={busy} disabled={!title.trim()}>保存</Button></div>
      </form>
    </Modal>
  );
}

function KnowledgeGraph({ courseId, chapters, onEdit }: { courseId: string; chapters: any[]; onEdit: (t: EditTarget) => void }) {
  const { staff, navigate, ask } = useApp();
  const q = useData("knowledge.graph", { course_id: courseId });
  const [selected, setSelected] = useState<string>("");
  const [zoom, setZoom] = useState(1);
  const [mode, setMode] = useState("graph");
  const [chapterFilter, setChapterFilter] = useState<string | null>(null);
  const { remove } = useActions();
  const graphChapters = arr(q.data?.nodes).filter((n) => n.type === "chapter");
  const activeChapter = chapterFilter ?? (graphChapters.length > 1 ? graphChapters[0].id : "");

  const graph = useMemo(() => {
    const nodes = arr(q.data?.nodes);
    const edges = arr(q.data?.edges);
    const root = nodes.find((n) => n.type === "course");
    const chapterNodes = nodes.filter((n) => n.type === "chapter" && (!activeChapter || n.id === activeChapter));
    const knowledge = nodes.filter((n) => n.type === "knowledge");
    const positioned: any[] = [];
    let row = 0;
    const used = new Set<string>();
    const rowH = 54;
    for (const ch of chapterNodes) {
      const children = knowledge.filter((k) =>
        !used.has(k.id) && edges.some((e) => (e.source === ch.id && e.target === k.id) || (e.target === ch.id && e.source === k.id)),
      );
      const start = row;
      for (const k of children) {
        used.add(k.id);
        positioned.push({ ...k, x: 690, y: 40 + row * rowH });
        row++;
      }
      if (!children.length) row++;
      positioned.push({ ...ch, x: 365, y: 40 + ((start + row - 1) / 2) * rowH });
    }
    for (const k of knowledge.filter((k) => !activeChapter && !used.has(k.id))) {
      positioned.push({ ...k, x: 690, y: 40 + row * rowH });
      row++;
    }
    const height = Math.max(300, 80 + (row - 1) * rowH);
    if (root) positioned.push({ ...root, x: 105, y: height / 2 });
    return { nodes: positioned, edges, height };
  }, [q.data, activeChapter]);

  const selectedNode = graph.nodes.find((n) => n.id === selected);
  const allKnowledge = chapters.flatMap((c) => arr(c.knowledge_points).filter((k) => typeof k === "object").map((k) => ({ ...k, chapter_id: k.chapter_id || c.id, chapter_title: c.title })));
  const selectedKnowledge = allKnowledge.find((k) => k.id === selected || k.title === selectedNode?.label);
  const connected = new Set<string>();
  if (selected) {
    connected.add(selected);
    graph.edges.forEach((e) => {
      if (e.source === selected) connected.add(e.target);
      if (e.target === selected) connected.add(e.source);
    });
  }

  const mastery = (v: any) => {
    if (v == null) return null;
    const n = Number(v);
    return Math.round(n);
  };

  return (
    <div className="col gap-lg">
      <div className="toolbar">
        <Tabs value={mode} onChange={setMode} items={[{ value: "graph", label: "知识图谱" }, { value: "list", label: "知识点列表", count: allKnowledge.length }]} />
        <span className="grow" />
        {mode === "graph" && graphChapters.length > 1 && (
          <select className="select select-auto" aria-label="选择图谱章节" value={activeChapter} onChange={(e) => { setChapterFilter(e.target.value); setSelected(""); }}>
            <option value="">全部章节</option>
            {graphChapters.map((ch) => <option key={ch.id} value={ch.id}>{ch.label}</option>)}
          </select>
        )}
        {staff && <button className="btn btn-primary" onClick={() => onEdit({ type: "knowledge", chapterId: chapters[0]?.id })}><Plus size={16} />添加知识点</button>}
      </div>
      {mode === "graph" ? (
        <State q={q}>
          {graph.nodes.length <= 1 ? (
            <div className="card"><Empty icon={<Network size={26} />} title="暂无知识结构" description={staff ? "添加章节和知识点后，这里会展示课程的知识关系。" : "教师添加章节和知识点后，可以在这里查看。"} /></div>
          ) : (
            <div className="knowledge-layout">
              <div className="card graph-card">
                <div className="graph-tools">
                  <span className="legend"><i style={{ background: "#1d4ed8" }} />课程</span>
                  <span className="legend"><i style={{ background: "#60a5fa" }} />章节</span>
                  <span className="legend"><i style={{ background: "#cbd5e1" }} />知识点</span>
                  <span className="grow" />
                  <button className="icon-btn" aria-label="缩小图谱" onClick={() => setZoom((z) => Math.max(.5, z - .1))}><ZoomOut size={16} /></button>
                  <button className="text-btn" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
                  <button className="icon-btn" aria-label="放大图谱" onClick={() => setZoom((z) => Math.min(2, z + .1))}><ZoomIn size={16} /></button>
                </div>
                <div className="graph-scroll">
                  <svg viewBox={`0 0 850 ${graph.height}`} style={{ width: `${zoom * 100}%`, minWidth: 620 * zoom }} role="img" aria-label="课程知识图谱">
                    {graph.edges.map((e, i) => {
                      let a = graph.nodes.find((n) => n.id === e.source);
                      let b = graph.nodes.find((n) => n.id === e.target);
                      if (!a || !b) return null;
                      if (a.x > b.x) [a, b] = [b, a];
                      const aw = a.type === "course" ? 90 : 105;
                      const bw = b.type === "knowledge" ? 135 : 105;
                      const x1 = a.x + aw, x2 = b.x - bw;
                      const active = !selected || (connected.has(a.id) && connected.has(b.id) && (a.id === selected || b.id === selected));
                      return <path key={i} d={`M${x1},${a.y} C${(x1 + x2) / 2},${a.y} ${(x1 + x2) / 2},${b.y} ${x2},${b.y}`} fill="none" stroke={active && selected ? "#3b82f6" : "#cbd5e1"} strokeWidth={active && selected ? 2 : 1.4} opacity={active ? 1 : .35} />;
                    })}
                    {graph.nodes.map((n) => {
                      const w = n.type === "course" ? 180 : n.type === "chapter" ? 210 : 270;
                      const max = n.type === "course" ? 11 : n.type === "chapter" ? 13 : 17;
                      const label = String(n.label || "");
                      return (
                        <g key={n.id} transform={`translate(${n.x},${n.y})`} className="graph-node" onClick={() => setSelected(selected === n.id ? "" : n.id)} opacity={!selected || connected.has(n.id) ? 1 : .4} tabIndex={0} role="button" aria-label={label} onKeyDown={(e) => { if (e.key === "Enter") setSelected(n.id); }}>
                          <title>{label}</title>
                          <rect x={-w / 2} y={-19} width={w} height={38} rx={n.type === "knowledge" ? 8 : 19}
                            fill={n.type === "course" ? "#1d4ed8" : n.type === "chapter" ? "#dbeafe" : "#fff"}
                            stroke={selected === n.id ? "#2563eb" : n.type === "course" ? "#1d4ed8" : n.type === "chapter" ? "#bfdbfe" : "#e2e8f0"}
                            strokeWidth={selected === n.id ? 2 : 1} />
                          <text textAnchor="middle" dominantBaseline="central" fontSize="13" fontWeight={n.type === "knowledge" ? 400 : 600} fill={n.type === "course" ? "#fff" : n.type === "chapter" ? "#1e40af" : "#334155"}>
                            {label.length > max ? label.slice(0, max - 1) + "…" : label}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>
              </div>
              <aside className="card graph-detail">
                {selectedNode ? (
                  <>
                    <Badge tone="blue">{selectedNode.type === "course" ? "课程" : selectedNode.type === "chapter" ? "章节" : "知识点"}</Badge>
                    <h3>{selectedNode.label}</h3>
                    {selectedKnowledge?.description && <Markdown>{selectedKnowledge.description}</Markdown>}
                    {selectedKnowledge?.chapter_title && <p className="muted small">所属章节：{selectedKnowledge.chapter_title}</p>}
                    {selectedNode.mastery != null && <div className="col gap-sm"><span className="small muted">掌握程度</span><Progress value={mastery(selectedNode.mastery)} label /></div>}
                    <div className="col gap-sm">
                      <button className="btn btn-primary" onClick={() => ask({ prompt: `请讲解「${selectedNode.label}」，并给出相关例子。` })}><Sparkles size={15} />讲解这个内容</button>
                      {!staff && <button className="btn" onClick={() => navigate("assessment", { course: courseId, kind: "practice", create: 1, topic: selectedNode.label })}><Layers size={15} />开始练习</button>}
                      {staff && selectedKnowledge && <button className="btn" onClick={() => onEdit({ type: "knowledge", item: selectedKnowledge })}><Pencil size={15} />编辑知识点</button>}
                    </div>
                  </>
                ) : (
                  <Empty compact icon={<Lightbulb size={23} />} title="选择一个节点" description="点击图谱中的章节或知识点，查看详细内容并进行学习。" />
                )}
              </aside>
            </div>
          )}
        </State>
      ) : (
        <div className="col">
          {chapters.map((ch, i) => (
            <Section key={ch.id} title={<><span className="chapter-number">{String(i + 1).padStart(2, "0")}</span>{ch.title}</>} action={staff && <button className="text-btn" onClick={() => onEdit({ type: "knowledge", chapterId: ch.id })}><Plus size={14} />添加</button>}>
              {arr(ch.knowledge_points).length ? (
                <div className="knowledge-list">
                  {arr(ch.knowledge_points).map((k, j) => {
                    const item = typeof k === "object" ? k : { id: `${ch.id}-${j}`, title: String(k) };
                    return (
                      <div className="knowledge-item" key={item.id || j}>
                        <Lightbulb size={17} />
                        <div className="grow"><strong>{item.title}</strong>{item.description && <p>{item.description}</p>}</div>
                        {staff && typeof k === "object" && <div className="row gap-xs">
                          <button className="icon-btn tiny" aria-label="编辑知识点" onClick={() => onEdit({ type: "knowledge", item: { ...k, chapter_id: k.chapter_id || ch.id } })}><Pencil size={14} /></button>
                          <button className="icon-btn tiny" aria-label="删除知识点" onClick={() => void remove("knowledge.delete", { id: k.id }, "删除知识点", `确定删除「${k.title}」吗？`)}><Trash2 size={14} /></button>
                        </div>}
                      </div>
                    );
                  })}
                </div>
              ) : <p className="muted small">本章暂无知识点</p>}
            </Section>
          ))}
          {!chapters.length && <div className="card"><Empty title="暂无章节" /></div>}
        </div>
      )}
    </div>
  );
}

export function CourseDetail() {
  const { params, navigate, staff, refreshSession, user } = useApp();
  const id = params.id || "";
  const tab = params.tab || "";
  const q = useData(id ? "courses.get" : null, { course_id: id });
  const hw = useData(id ? "homework.list" : null, { course_id: id });
  const [editing, setEditing] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [menu, setMenu] = useState(false);
  const [structure, setStructure] = useState<EditTarget | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const { busy, run, remove, confirm } = useActions();

  useEffect(() => { setExpanded({}); }, [id, params.chapter]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(false);
    const t = setTimeout(() => document.addEventListener("click", close), 0);
    return () => { clearTimeout(t); document.removeEventListener("click", close); };
  }, [menu]);

  if (!id) return <Empty title="未选择课程" action={<button className="btn" onClick={() => navigate("courses")}>返回课程中心</button>} />;
  if (!q.data) return <State q={q}>{null}</State>;

  const d = q.data;
  const course = d.course;
  const chapters = arr(d.chapters);
  const homework = arr(hw.data);
  const files = chapters.flatMap((c) => arr(c.files));
  const uniqueFiles = Array.from(new Map([...files, ...arr(d.recent_files)].map((f) => [f.id, f])).values());
  const nextFile = uniqueFiles.find((f) => !f.completed) || uniqueFiles[0];
  const canManage = staff;
  const canOwn = staff && (user.role === "admin" || course.owner_id === user.id);
  const c = { course: id };

  const open = (f: any) => navigate("library", { file: f.id, course: id });

  async function moveChapter(index: number, delta: number) {
    const other = chapters[index + delta];
    if (!other) return;
    const ordered = [...chapters];
    [ordered[index], ordered[index + delta]] = [ordered[index + delta], ordered[index]];
    await run(async () => {
      for (let i = 0; i < ordered.length; i++) {
        await rpc("chapters.save", { course_id: id, id: ordered[i].id, title: ordered[i].title, sort_order: i + 1 });
      }
      return true;
    });
  }

  async function exportCourse() {
    await run(async () => {
      const data = await rpc("courses.export", { course_id: id });
      downloadBlob(JSON.stringify(data, null, 2), `${course.name}-课程包.json`);
      return true;
    }, {}, "课程包已导出", { silentRefresh: true });
  }

  async function archive() {
    if (await confirm({ title: "归档课程", message: `归档「${course.name}」后，课程将不再显示在课程中心。`, confirmText: "归档" })) {
      if (await run("courses.archive", { course_id: id }, "课程已归档")) {
        await refreshSession();
        navigate("courses");
      }
    }
  }

  function chapterList(preview = false) {
    if (!chapters.length) return (
      <div className="card">
        <Empty icon={<BookOpen size={25} />} title="暂无章节" description={canManage ? "添加章节，将课程内容组织成清晰的学习路径。" : "教师发布课程内容后会显示在这里。"} action={canManage && <button className="btn btn-primary" onClick={() => setStructure({ type: "chapter" })}><Plus size={16} />添加章节</button>} />
      </div>
    );
    return (
      <div className="chapter-list">
        {chapters.map((ch, i) => {
          const isOpen = expanded[ch.id] ?? (params.chapter ? (ch.id === params.chapter || ch.title === params.chapter) : (i === 0 || preview));
          const cf = arr(ch.files);
          const done = cf.filter((f) => f.completed).length;
          return (
            <div className={cx("card chapter", isOpen && "open")} key={ch.id}>
              <div className="chapter-head">
                <button className="chapter-toggle" aria-expanded={isOpen} onClick={() => setExpanded((e) => ({ ...e, [ch.id]: !isOpen }))}>
                  <span className="chapter-index">{String(i + 1).padStart(2, "0")}</span>
                  <span className="grow">
                    <strong>{ch.title}</strong>
                    <small>{arr(ch.knowledge_points).length} 个知识点 · {cf.length} 份资料{!staff && cf.length ? ` · 已学 ${done}/${cf.length}` : ""}</small>
                  </span>
                  <ChevronDown size={18} className={cx("chevron", isOpen && "rotated")} />
                </button>
                {canManage && !preview && (
                  <div className="chapter-actions">
                    <button className="icon-btn tiny" disabled={busy || i === 0} aria-label="上移章节" onClick={() => void moveChapter(i, -1)}><ArrowUp size={14} /></button>
                    <button className="icon-btn tiny" disabled={busy || i === chapters.length - 1} aria-label="下移章节" onClick={() => void moveChapter(i, 1)}><ArrowDown size={14} /></button>
                    <button className="icon-btn tiny" aria-label="编辑章节" onClick={() => setStructure({ type: "chapter", item: ch })}><Pencil size={14} /></button>
                    <button className="icon-btn tiny" aria-label="删除章节" onClick={() => void remove("chapters.delete", { id: ch.id }, "删除章节", `确定删除「${ch.title}」吗？`)}><Trash2 size={14} /></button>
                  </div>
                )}
              </div>
              {isOpen && (
                <div className="chapter-body">
                  {arr(ch.knowledge_points).length > 0 && (
                    <div className="chapter-kps">
                      <span className="muted small">{preview ? "预习目标" : "本章知识点"}</span>
                      <div className="row wrap gap-sm">
                        {arr(ch.knowledge_points).map((k, j) => (
                          <span className="chip" key={k.id || j} title={k.description || ""}>{textOf(k)}</span>
                        ))}
                      </div>
                    </div>
                  )}
                  {cf.length > 0 ? (
                    <div className="list">
                      {cf.map((f) => (
                        <button className="list-row" key={f.id} onClick={() => open(f)}>
                          <FileIcon file={f} size={17} />
                          <span className="grow"><strong>{f.title}</strong><small>{String(f.ext || "").replace(".", "").toUpperCase()} · {formatSize(f.size)}</small></span>
                          {f.completed ? <Badge tone="green"><Check size={12} />已学完</Badge> : f.last_page > 1 ? <Badge tone="blue">读至第 {f.last_page} 页</Badge> : null}
                          <span className="text-btn">{preview ? "开始预习" : "阅读"}<ChevronRight size={14} /></span>
                        </button>
                      ))}
                    </div>
                  ) : <p className="muted small chapter-empty">本章暂无学习资料</p>}
                  <div className="chapter-footer">
                    {(
                      <>
                        <button className="text-btn" onClick={() => navigate("course", { id, tab: "preview", chapter: ch.id })}><BookOpen size={14} />课前预习</button>
                        <button className="text-btn" onClick={() => navigate("assessment", { ...c, kind: "pre", chapter: ch.id })}><ClipboardCheck size={14} />学前测评</button>
                        <button className="text-btn" onClick={() => navigate("assessment", { ...c, kind: "post", chapter: ch.id })}><CheckCircle2 size={14} />学后测评</button>
                        <button className="text-btn" onClick={() => navigate("assessment", { ...c, kind: "practice", create: 1, chapter: ch.title })}><Layers size={14} />本章练习</button>
                        {canManage && <>
                          <button className="text-btn" onClick={() => setStructure({ type: "knowledge", chapterId: ch.id })}><Plus size={14} />添加知识点</button>
                          <button className="text-btn" onClick={() => navigate("library", { ...c, chapter: ch.title, upload: 1 })}><Upload size={14} />上传资料</button>
                        </>}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="page">
      <AgentReturn />
      <section className={cx("course-hero card", tab && "bx-course-hero-compact")}>
        <div className="course-hero-accent" style={{ background: courseColor(course) }} />
        <div className="course-hero-main">
          <div className="row wrap gap-sm">
            {course.code && <Badge tone="blue">{course.code}</Badge>}
            {course.credits != null && <Badge>{course.credits} 学分</Badge>}
            {course.hours != null && <Badge>{course.hours} 学时</Badge>}
            {course.enrollment && <Badge tone="teal">{course.enrollment === "required" ? "必修课" : "选修课"}</Badge>}
            {course.department && <Badge>{course.department}</Badge>}
            {course.term && <Badge>{course.term}</Badge>}
            {staff && <Badge tone={Number(course.enrollment_open ?? 1) ? "green" : "default"}>{Number(course.enrollment_open ?? 1) ? "开放选课" : "暂停选课"}</Badge>}
            {arr(d.classes).map((cl) => <Badge key={cl.id}>{cl.name}</Badge>)}
          </div>
          <h1>{course.name}</h1>
          <p className="course-description">{course.description || "暂无课程简介"}</p>
          <div className="course-hero-meta">
            <span><GraduationCap size={15} />{course.teacher_name || "授课教师"}</span>
            <span><BookOpen size={15} />{chapters.length} 个章节</span>
            <span><Library size={15} />{num(course.file_count, uniqueFiles.length)} 份资料</span>
            {staff && <span><Users size={15} />{num(course.student_count)} 名学生</span>}
            {course.textbook && <span><BookOpenCheck size={15} />{course.textbook}</span>}
            {course.schedule && <span><CalendarDays size={15} />{course.schedule}</span>}
          </div>
        </div>
        <div className="course-hero-side">
          <ProgressRing value={num(course.progress)} color={courseColor(course)} />
          <div className="row wrap">
            {canManage ? (
              <>
                {canOwn && <>
                  <button className="btn btn-sm" onClick={() => setEditing(true)}><Pencil size={14} />编辑课程</button>
                  <button className="btn btn-sm" onClick={() => setAssigning(true)}><Users size={14} />分配班级</button>
                </>}
                <div className="dropdown-anchor">
                  <button className="icon-btn bordered" aria-label="更多课程操作" onClick={() => setMenu(!menu)}><MoreHorizontal size={17} /></button>
                  {menu && <div className="dropdown menu-dropdown">
                    <button onClick={() => navigate("enrollment", { course: id, tab: "review" })}><Users size={15} />选课审核与成员</button>
                    <button onClick={() => void exportCourse()}><Download size={15} />导出课程包</button>
                    {canOwn && <button className="danger-text" onClick={() => void archive()}><Archive size={15} />归档课程</button>}
                  </div>}
                </div>
              </>
            ) : (
              <button className="btn btn-primary" onClick={() => nextFile ? open(nextFile) : navigate("course", { id, tab: "content" })}>继续学习<ArrowRight size={15} /></button>
            )}
          </div>
        </div>
      </section>

      <CourseFlow courseId={id} active={tab} />

      {!tab && (
        <div className="dashboard-grid">
          <div className="col gap-lg">
            <CourseOverview data={d} homework={homework} onAddChapter={() => setStructure({ type: "chapter" })} />
          </div>
          <div className="col gap-lg">
            <Section title="课程公告" icon={<Megaphone size={17} />} action={<button className="text-btn" onClick={() => navigate("announcements", c)}>更多</button>}>
              {arr(d.announcements).length ? (
                <div className="announcement-mini-list">
                  {arr(d.announcements).slice(0, 4).map((a) => (
                    <button key={a.id} onClick={() => navigate("announcements", { ...c, id: a.id })}>
                      <strong>{a.title}</strong><span>{a.author_name || ""} {formatDate(a.created_at, false)}</span>
                    </button>
                  ))}
                </div>
              ) : <Empty compact title="暂无课程公告" />}
            </Section>
            <Section title="最近更新的资料" icon={<Library size={17} />} action={<button className="text-btn" onClick={() => navigate("library", c)}>资源库</button>}>
              {arr(d.recent_files).length ? (
                <div className="list">
                  {arr(d.recent_files).slice(0, 5).map((f) => (
                    <button className="list-row compact-row" key={f.id} onClick={() => open(f)}>
                      <FileIcon file={f} size={15} />
                      <span className="grow"><strong>{f.title}</strong><small>{formatDate(f.created_at, false)}</small></span>
                    </button>
                  ))}
                </div>
              ) : <Empty compact title="暂无资料" />}
            </Section>
          </div>
        </div>
      )}

      {tab === "preview" && <CoursePreview key={id} course={course} onAddChapter={canManage ? () => setStructure({ type: "chapter" }) : undefined} />}

      {tab === "content" && (
        <>
          <div className="toolbar">
            <div className="grow">
              <h2 className="subheading">课程内容</h2>
              <p className="muted small">按照章节顺序学习，阅读进度会自动保存。</p>
            </div>
            <button className="btn btn-sm" onClick={() => {
              const allOpen = chapters.every((ch, i) => expanded[ch.id] ?? (params.chapter ? (ch.id === params.chapter || ch.title === params.chapter) : i === 0));
              setExpanded(Object.fromEntries(chapters.map((ch) => [ch.id, !allOpen])));
            }}>展开 / 收起全部</button>
            {canManage && <button className="btn btn-primary btn-sm" onClick={() => setStructure({ type: "chapter" })}><Plus size={15} />添加章节</button>}
          </div>
          {chapterList()}
          {arr(d.unassigned_files).length > 0 && (
            <Section title="其他课程资料" subtitle="尚未归入具体章节的学习资料">
              <div className="list">
                {arr(d.unassigned_files).map((f) => (
                  <button className="list-row" key={f.id} onClick={() => open(f)}>
                    <FileIcon file={f} size={17} />
                    <span className="grow"><strong>{f.title}</strong><small>{formatSize(f.size)}</small></span>
                    <span className="text-btn">阅读<ChevronRight size={14} /></span>
                  </button>
                ))}
              </div>
            </Section>
          )}
        </>
      )}

      {tab === "knowledge" && <KnowledgeGraph courseId={id} chapters={chapters} onEdit={setStructure} />}

      {editing && <CourseEditor course={{ ...course, classes: arr(d.classes).length ? d.classes : course.classes }} onClose={() => setEditing(false)} />}
      {assigning && <AssignClasses course={{ ...course, classes: arr(d.classes).length ? d.classes : course.classes }} onClose={() => setAssigning(false)} />}
      {structure && <StructureEditor target={structure} courseId={id} chapters={chapters} onClose={() => setStructure(null)} />}
    </div>
  );
}

export function ProgressRing({ value, size = 76, color = "#2563eb" }: { value: number; size?: number; color?: string }) {
  const r = (size - 10) / 2;
  const circumference = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className="progress-ring" style={{ width: size, height: size }}>
      <svg width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#e8eef7" strokeWidth="7" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth="7" strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={circumference * (1 - v / 100)} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <span><strong>{Math.round(v)}</strong><small>%</small></span>
    </div>
  );
}
