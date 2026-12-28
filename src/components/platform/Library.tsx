"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, CheckCircle2, Download, Folder, FolderOpen, FolderPlus, LayoutGrid,
  Library as LibraryIcon, List, Pencil, Search, Sparkles, Star, Trash2, Upload,
  UserRound, X, FileText, ChevronDown, ChevronRight, Clock, Home, BookOpen,
} from "lucide-react";
import { fileUrl, formatDate, formatSize, rpc, uploadFiles, type NavParams } from "../shared/api";
import FilePreview from "../shared/FilePreview";
import {
  arr, Badge, Button, courseColor, cx, Empty, ErrorState, Field, fileCategory, fileCategoryLabels,
  FileIcon, Highlight, Modal, PageHeader, Pagination, SearchInput, Spinner, State,
  toast, toastError, useActions, useData, useDebounced,
} from "../shared/ui";
import { CourseSelect, useApp } from "./context";
import AgentReturn, { agentOrigin } from "./AgentReturn";
import { CourseFlow } from "./CourseFlow";

function UploadDialog({
  initialCourse, initialKind, initialFolder, initialChapter, folders, onClose,
}: {
  initialCourse: string; initialKind?: "course" | "personal"; initialFolder: string; initialChapter: string; folders: string[]; onClose: () => void;
}) {
  const { staff, courses } = useApp();
  const [kind, setKind] = useState<"course" | "personal">(staff ? (initialKind || "course") : "personal");
  const [course, setCourse] = useState(initialCourse || (staff ? courses[0]?.id || "" : ""));
  const [folder, setFolder] = useState(initialFolder || (staff && initialKind !== "personal" ? "课程资料" : "个人资料"));
  const [chapter, setChapter] = useState(initialChapter);
  const [files, setFiles] = useState<File[]>([]);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const detail = useData(course ? "courses.get" : null, { course_id: course });
  const folderData = useData(kind === "course" ? (course ? "folders.list" : null) : "folders.list", kind === "course" ? { course_id: course } : {});
  const folderFiles = useData(kind === "course" ? (course ? "files.list" : null) : "files.list", kind === "course" ? { course_id: course } : {});
  const folderOptions = Array.from(new Set([
    ...folders,
    ...arr(folderData.data).filter((f) => kind === "personal" ? f.scope === "personal" : f.scope === "course").map((f) => String(f.path)),
    ...arr(folderFiles.data).filter((f) => kind === "personal" ? ["personal", "artifact"].includes(f.kind) : f.kind === "course").map((f) => String(f.folder || "未分类")),
  ]));
  const { busy, run } = useActions();

  function add(list: FileList | null) {
    if (!list) return;
    const incoming = Array.from(list);
    const tooBig = incoming.filter((f) => f.size > 100 * 1024 * 1024);
    if (tooBig.length) toast(`文件超过 100 MB：${tooBig.map((f) => f.name).join("、")}`, "error");
    setFiles((prev) => [...prev, ...incoming.filter((f) => f.size <= 100 * 1024 * 1024)]);
  }

  async function submit() {
    if (kind === "course" && !course) {
      toast("请选择课程", "error");
      return;
    }
    const result = await run(() => uploadFiles(files, {
      course_id: course || undefined, kind, folder: folder.trim() || undefined, chapter: chapter || undefined,
    }), {}, `已上传 ${files.length} 个文件`);
    if (result) onClose();
  }

  return (
    <Modal title="上传资料" onClose={busy ? () => {} : onClose} footer={
      <><button className="btn" disabled={busy} onClick={onClose}>取消</button><Button className="btn-primary" loading={busy} disabled={!files.length} onClick={submit}>开始上传{files.length ? `（${files.length}）` : ""}</Button></>
    }>
      <div className="form-stack">
        <button type="button" className={cx("dropzone", drag && "dragging")} onClick={() => input.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}>
          <span className="dropzone-icon"><Upload size={24} /></span>
          <strong>点击选择文件，或将文件拖拽到此处</strong>
          <span className="muted small">支持文档、演示文稿、图片、音频和视频，单个文件不超过 100 MB</span>
        </button>
        <input ref={input} type="file" multiple hidden onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
        {files.length > 0 && (
          <div className="upload-queue">
            {files.map((f, i) => (
              <div className="row" key={`${f.name}-${i}`}>
                <FileIcon file={{ file_name: f.name }} size={15} />
                <span className="grow truncate">{f.name}</span>
                <small className="muted">{formatSize(f.size)}</small>
                <button className="icon-btn tiny" disabled={busy} aria-label="移除文件" onClick={() => setFiles((p) => p.filter((_, j) => j !== i))}><X size={14} /></button>
              </div>
            ))}
          </div>
        )}
        <div className="form-grid">
          {staff && (
            <Field label="资料归属">
              <select className="select" value={kind} onChange={(e) => {
                const k = e.target.value as "course" | "personal";
                setKind(k);
                if (k === "course" && !course) setCourse(courses[0]?.id || "");
              }}>
                <option value="course">课程资料（课程成员可见）</option>
                <option value="personal">个人资料（仅自己可见）</option>
              </select>
            </Field>
          )}
          <Field label="所属课程" required={kind === "course"}>
            <select className="select" value={course} onChange={(e) => { setCourse(e.target.value); setChapter(""); }}>
              {kind === "personal" && <option value="">不关联课程</option>}
              {kind === "course" && !course && <option value="">请选择课程</option>}
              {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="文件夹">
            <input className="input" list="upload-folders" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="选择或输入新文件夹" />
            <datalist id="upload-folders">{folderOptions.map((f) => <option key={f} value={f} />)}</datalist>
          </Field>
          <Field label="所属章节">
            <select className="select" value={chapter} onChange={(e) => setChapter(e.target.value)} disabled={!course}>
              <option value="">未分章节</option>
              {arr(detail.data?.chapters).map((c) => <option key={c.id} value={c.title}>{c.title}</option>)}
            </select>
          </Field>
        </div>
      </div>
    </Modal>
  );
}

function EditFile({ file, folders, onClose }: { file: any; folders: string[]; onClose: () => void }) {
  const [title, setTitle] = useState(file.title || "");
  const [folder, setFolder] = useState(file.folder || "");
  const [chapter, setChapter] = useState(file.chapter || "");
  const [visibility, setVisibility] = useState(file.visibility || "course");
  const detail = useData(file.course_id ? "courses.get" : null, { course_id: file.course_id });
  const { busy, run } = useActions();
  return (
    <Modal title="编辑资料信息" onClose={onClose}>
      <form className="form-stack" onSubmit={async (e) => {
        e.preventDefault();
        const r = await run("files.update", {
          id: file.id, title, folder, chapter,
          ...(file.kind === "course" ? { visibility } : {}),
        }, "资料信息已保存");
        if (r) onClose();
      }}>
        <Field label="资料名称" required><input className="input" required value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="文件夹">
          <input className="input" list="edit-folders" value={folder} onChange={(e) => setFolder(e.target.value)} />
          <datalist id="edit-folders">{folders.map((f) => <option key={f} value={f} />)}</datalist>
        </Field>
        {file.course_id && <Field label="所属章节">
          <select className="select" value={chapter} onChange={(e) => setChapter(e.target.value)}>
            <option value="">未分章节</option>
            {chapter && !arr(detail.data?.chapters).some((c) => c.title === chapter) && <option value={chapter}>{chapter}</option>}
            {arr(detail.data?.chapters).map((c) => <option key={c.id} value={c.title}>{c.title}</option>)}
          </select>
        </Field>}
        {file.kind === "course" && <Field label="可见范围">
          <select className="select" value={visibility} onChange={(e) => setVisibility(e.target.value)}>
            <option value="course">课程成员可见</option>
            <option value="teacher">仅教师可见</option>
          </select>
        </Field>}
        <div className="form-footer"><button type="button" className="btn" onClick={onClose}>取消</button><Button type="submit" className="btn-primary" loading={busy}>保存</Button></div>
      </form>
    </Modal>
  );
}

type FolderScope = { course: string; personal: boolean };
type FolderEdit = { mode: "create" | "rename"; course: string; personal: boolean; path: string; name: string };

const isPersonal = (f: any) => ["personal", "artifact"].includes(f.kind);
const folderOf = (f: any) => String(f.folder || "未分类");
const parentOf = (p: string) => p.split("/").slice(0, -1).join("/");
const leafOf = (p: string) => p.split("/").pop() || p;
const displayFolder = (p: string) => leafOf(p).replace(/^\d{1,2}[_\-]\s*/, "") || leafOf(p);
const inside = (p: string, parent: string) => !parent || p === parent || p.startsWith(parent + "/");
const sortFolders = (a: string, b: string) => a.localeCompare(b, "zh-CN", { numeric: true });

export default function LibraryView() {
  const { params, navigate, setParams, staff, user, ask, courses } = useApp();
  const course = params.course || "";
  const personal = params.scope === "personal" || params.folder === "__personal";
  const folder = params.folder === "__personal" ? "" : params.folder || "";
  const chapter = params.chapter || "";
  const browse = params.browse || "";
  const [query, setQuery] = useState("");
  const debounced = useDebounced(query.trim(), 300);
  const [searchMode, setSearchMode] = useState("files");
  const [category, setCategory] = useState("");
  const [sort, setSort] = useState("recent");
  const [layout, setLayout] = useState<"list" | "grid">("list");
  const [page, setPage] = useState(1);
  const [uploading, setUploading] = useState(params.upload === "1");
  const [editing, setEditing] = useState<any>(null);
  const [folderEdit, setFolderEdit] = useState<FolderEdit | null>(null);
  const [legacyFolders, setLegacyFolders] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [dropTarget, setDropTarget] = useState("");
  const q = useData("files.list", {});
  const fq = useData("folders.list", {});
  const detail = useData(course ? "courses.get" : null, { course_id: course });
  const { busy, run, remove } = useActions();
  const [hits, setHits] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [matchedIds, setMatchedIds] = useState<Set<string> | null>(null);

  useEffect(() => {
    if (params.upload === "1") setUploading(true);
  }, [params.upload]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(`study-folders-${user.id}`) || "[]");
      setLegacyFolders(Array.isArray(saved) ? saved.filter((x) => typeof x === "string" && x.trim()) : []);
    } catch {}
  }, [user.id]);

  useEffect(() => { setPage(1); }, [course, personal, debounced, category, folder, chapter, sort, browse]);

  useEffect(() => {
    let alive = true;
    setSearchError("");
    if (!debounced) {
      setHits([]);
      setMatchedIds(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const scope = course ? { course_id: course } : {};
    Promise.allSettled([
      rpc("files.list", { ...scope, query: debounced }),
      rpc("search.query", { query: debounced, ...scope, limit: 30 }),
    ]).then(([f, s]) => {
      if (!alive) return;
      if (f.status === "fulfilled") setMatchedIds(new Set(arr(f.value).map((x) => x.id)));
      else setSearchError(f.reason?.message || "搜索失败");
      if (s.status === "fulfilled") setHits(arr(s.value?.hits));
      else {
        setHits([]);
        if (searchMode === "content") setSearchError(s.reason?.message || "内容搜索失败");
      }
      setSearching(false);
    });
    return () => { alive = false; };
  }, [debounced, course, searchMode]);

  const all = useMemo(() => arr(q.data), [q.data]);
  const savedFolders = useMemo(() => arr(fq.data), [fq.data]);

  const tree = useMemo(() => {
    const map = new Map<string, Set<string>>();
    const add = (key: string, path: string) => {
      if (!map.has(key)) map.set(key, new Set());
      const parts = path.split("/");
      for (let i = 1; i <= parts.length; i++) map.get(key)!.add(parts.slice(0, i).join("/"));
    };
    for (const c of courses) if (!map.has(`c:${c.id}`)) map.set(`c:${c.id}`, new Set());
    map.set("personal", new Set());
    for (const f of all) add(isPersonal(f) ? "personal" : `c:${f.course_id}`, folderOf(f));
    for (const f of savedFolders) add(f.scope === "personal" ? "personal" : `c:${f.course_id}`, f.path);
    for (const f of legacyFolders) add("personal", f);
    return map;
  }, [all, savedFolders, courses, legacyFolders]);

  const keyOf = (s: FolderScope) => s.personal ? "personal" : `c:${s.course}`;
  const pathsOf = (s: FolderScope) => Array.from(tree.get(keyOf(s)) || []).sort(sortFolders);
  const filesOf = (s: FolderScope) => all.filter((f) => s.personal ? isPersonal(f) : !isPersonal(f) && f.course_id === s.course);
  const canManage = (s: FolderScope) => s.personal || (staff && !!s.course);
  const current: FolderScope = { course, personal };
  const favorites = folder === "__favorites";
  const actualFolder = favorites ? "" : folder;
  const legacyCrossCourse = !!actualFolder && !course && !personal;
  const scoped = personal || !!course;
  const isRoot = !scoped && !favorites && !browse && !legacyCrossCourse;
  const filtering = !!(debounced || category || chapter);
  const flat = favorites || browse === "all" || browse === "recent" || legacyCrossCourse;

  const location: NavParams = {
    course: course || undefined,
    scope: personal ? "personal" : undefined,
    folder: folder || undefined,
    chapter: chapter || undefined,
    browse: browse || undefined,
    ...agentOrigin(params),
  };

  function go(s: FolderScope | null, path = "", extra: NavParams = {}) {
    setQuery("");
    setCategory("");
    navigate("library", {
      ...(s ? { course: !s.personal && s.course ? s.course : undefined, scope: s.personal ? "personal" : undefined } : {}),
      folder: path || undefined,
      ...agentOrigin(params),
      ...extra,
    });
  }

  const canEdit = (f: any) => user.role === "admin" || f.owner_id === user.id || (staff && f.kind === "course");

  if (params.file) {
    return (
      <div className="page page-preview">
        <AgentReturn />
        <div className="preview-back">
          <button className="back-link" onClick={() => {
            if (params.back) {
              try {
                const back = JSON.parse(params.back);
                if (back && typeof back === "object" && !Array.isArray(back)) {
                  navigate("library", { ...back, ...agentOrigin(params) });
                  return;
                }
              } catch {}
            }
            if (params.return_preview) {
              navigate("course", { id: course, tab: "preview", chapter: params.return_preview, ...agentOrigin(params) });
              return;
            }
            navigate("library", location);
          }}>
            <ArrowLeft size={15} />{params.return_preview ? "返回课前预习" : "返回资源库"}
          </button>
        </div>
        <FilePreview
          key={params.file}
          fileId={params.file}
          initialPage={params.page ? Number(params.page) : undefined}
          onAskAgent={(ctx) => ask({ context: ctx })}
        />
      </div>
    );
  }

  const scopedFiles = personal ? all.filter(isPersonal) :
    course ? all.filter((f) => f.course_id === course && (flat || filtering || !isPersonal(f))) :
    all;

  const filtered = scopedFiles.filter((f) => {
    if (favorites && !f.favorite) return false;
    if (browse === "recent" && !f.read_at) return false;
    if (actualFolder) {
      const p = folderOf(f);
      if (flat || filtering) { if (!inside(p, actualFolder)) return false; }
      else if (p !== actualFolder) return false;
    }
    if (chapter && f.chapter !== chapter) return false;
    if (category && fileCategory(f) !== category) return false;
    if (debounced) {
      const local = `${f.title} ${f.file_name} ${f.chapter || ""} ${f.folder || ""}`.toLowerCase().includes(debounced.toLowerCase());
      if (!local && !matchedIds?.has(f.id)) return false;
    }
    if (isRoot && !filtering) return !!f.read_at;
    return true;
  });
  filtered.sort((a, b) => {
    if (browse === "recent" || (isRoot && !filtering)) return String(b.read_at || "").localeCompare(String(a.read_at || ""));
    if (sort === "name") return String(a.title).localeCompare(String(b.title), "zh-CN", { numeric: true });
    if (sort === "size") return Number(b.size || 0) - Number(a.size || 0);
    if (sort === "read") return String(b.read_at || "").localeCompare(String(a.read_at || ""));
    return String(b.created_at || "").localeCompare(String(a.created_at || ""));
  });
  const pageSize = layout === "grid" ? 12 : 15;
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  const visible = isRoot && !filtering ? filtered.slice(0, 5) : filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const open = (f: any, p?: number) => navigate("library", {
    file: f.id, course: f.course_id || course || undefined, page: p,
    folder: folder || undefined,
    back: JSON.stringify(Object.fromEntries(Object.entries(location).filter(([k, v]) => v != null && v !== "" && k !== "from" && k !== "conversation"))),
    ...agentOrigin(params),
  });
  const favorite = (f: any) => void run("files.progress", { id: f.id, favorite: !f.favorite }, f.favorite ? "已取消收藏" : "已收藏");

  const contentHits = hits.filter((h) => {
    const f = all.find((x) => x.id === h.file_id);
    if (!f) return !folder && !chapter && !category && !personal;
    return filtered.some((x) => x.id === f.id);
  });

  async function moveFile(fileId: string, target: FolderScope, path: string) {
    const f = all.find((x) => x.id === fileId);
    if (!f || !canEdit(f)) return;
    if (isPersonal(f) !== target.personal || (!target.personal && f.course_id !== target.course)) {
      toast("资料只能移动到同一课程或个人资源库内的文件夹", "error");
      return;
    }
    if (folderOf(f) === path) return;
    await run("files.update", { id: f.id, folder: path }, `已移动到「${displayFolder(path)}」`);
  }

  function dropProps(target: FolderScope, path: string) {
    const key = `${keyOf(target)}:${path}`;
    return {
      onDragOver: (e: React.DragEvent) => {
        if (e.dataTransfer.types.includes("application/x-study-file")) {
          e.preventDefault();
          setDropTarget(key);
        }
      },
      onDragLeave: () => setDropTarget((t) => t === key ? "" : t),
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        setDropTarget("");
        const id = e.dataTransfer.getData("application/x-study-file");
        if (id) void moveFile(id, target, path);
      },
    };
  }

  const actions = (f: any) => (
    <div className="row gap-xs file-actions" onClick={(e) => e.stopPropagation()}>
      <button className={cx("icon-btn", f.favorite && "is-star")} title={f.favorite ? "取消收藏" : "收藏"} aria-label={f.favorite ? "取消收藏" : "收藏"} onClick={() => favorite(f)}>
        <Star size={16} fill={f.favorite ? "currentColor" : "none"} />
      </button>
      <a className="icon-btn" href={fileUrl(f.id, { download: true })} download title="下载" aria-label="下载"><Download size={16} /></a>
      {canEdit(f) && <>
        <button className="icon-btn" title="编辑或移动" aria-label="编辑资料" onClick={() => setEditing(f)}><Pencil size={15} /></button>
        <button className="icon-btn" title="删除" aria-label="删除资料" onClick={() => void remove("files.delete", { id: f.id }, "删除资料", `确定删除「${f.title}」吗？删除后无法恢复。`)}><Trash2 size={15} /></button>
      </>}
    </div>
  );

  const dragProps = (f: any) => ({
    draggable: canEdit(f),
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData("application/x-study-file", f.id);
      e.dataTransfer.effectAllowed = "move";
    },
  });

  const newFolder = (s: FolderScope = current, parent = actualFolder) => {
    const target = s.personal || s.course ? s : staff && courses[0] ? { course: courses[0].id, personal: false } : { course: "", personal: true };
    setFolderEdit({ mode: "create", ...target, path: s.personal || s.course ? parent : "", name: "" });
  };

  async function saveFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!folderEdit) return;
    const name = folderEdit.name.trim();
    if (!name) return;
    if (/[\/\\]/.test(name) || name === "." || name === "..") {
      toast("文件夹名称不能包含斜杠，也不能使用 . 或 ..", "error");
      return;
    }
    const s = { course: folderEdit.course, personal: folderEdit.personal };
    const parent = folderEdit.mode === "create" ? folderEdit.path : parentOf(folderEdit.path);
    const path = parent ? `${parent}/${name}` : name;
    const scope = s.personal ? { scope: "personal" } : { course_id: s.course };
    if (folderEdit.mode === "create" && pathsOf(s).includes(path)) {
      toast("同名文件夹已存在", "error");
      return;
    }
    let r: any;
    if (folderEdit.mode === "create") {
      r = await run("folders.create", { ...scope, path }, "文件夹已创建");
    } else if (s.personal && legacyFolders.includes(folderEdit.path) && !savedFolders.some((f) => f.scope === "personal" && f.path === folderEdit.path) && !filesOf(s).some((f) => inside(folderOf(f), folderEdit.path))) {
      r = await run("folders.create", { ...scope, path }, "文件夹已重命名");
    } else {
      r = await run("folders.rename", { ...scope, path: folderEdit.path, new_path: path }, "文件夹已重命名");
    }
    if (r) {
      if (folderEdit.mode === "rename" && s.personal) forgetLegacy(folderEdit.path);
      setFolderEdit(null);
      go(s, path);
    }
  }

  function forgetLegacy(path: string) {
    const next = legacyFolders.filter((f) => !inside(f, path));
    if (next.length === legacyFolders.length) return;
    setLegacyFolders(next);
    try { localStorage.setItem(`study-folders-${user.id}`, JSON.stringify(next)); } catch (err) { toastError(err); }
  }

  async function deleteFolder(s: FolderScope, path: string) {
    const count = filesOf(s).filter((f) => inside(folderOf(f), path)).length;
    if (count) {
      toast(`该文件夹中还有 ${count} 份资料，请先移动或删除这些资料`, "error");
      return;
    }
    const scope = s.personal ? { scope: "personal" } : { course_id: s.course };
    const r = await remove("folders.delete", { ...scope, path }, "删除文件夹", `确定删除「${displayFolder(path)}」及其空的子文件夹吗？`);
    if (r) {
      if (s.personal) forgetLegacy(path);
      go(s, parentOf(path));
    }
  }

  function renderTree(s: FolderScope, parent = "", depth = 1): React.ReactNode {
    return pathsOf(s).filter((p) => parentOf(p) === parent).map((p) => {
      const key = `${keyOf(s)}:${p}`;
      const children = pathsOf(s).some((x) => parentOf(x) === p);
      const active = !flat && !browse && scoped && keyOf(current) === keyOf(s) && actualFolder === p;
      const ancestor = scoped && keyOf(current) === keyOf(s) && actualFolder.startsWith(p + "/");
      const isOpen = expanded[key] ?? ancestor;
      return (
        <div key={key}>
          <div className={cx("bx-tree-row", active && "active", dropTarget === key && "drop")} style={{ paddingLeft: depth * 12 }} {...dropProps(s, p)}>
            {children ? (
              <button className="bx-tree-toggle" aria-label={isOpen ? "收起文件夹" : "展开文件夹"} aria-expanded={isOpen} onClick={() => setExpanded((e) => ({ ...e, [key]: !isOpen }))}>
                {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button>
            ) : <span className="bx-tree-toggle" />}
            <button className="bx-tree-label" title={p} onClick={() => go(s, p)}>
              {active ? <FolderOpen size={15} /> : <Folder size={15} />}
              <span className="truncate">{displayFolder(p)}</span>
              <b>{filesOf(s).filter((f) => inside(folderOf(f), p)).length}</b>
            </button>
          </div>
          {children && isOpen && renderTree(s, p, depth + 1)}
        </div>
      );
    });
  }

  function renderRoot(s: FolderScope) {
    const key = keyOf(s);
    const c = courses.find((x) => x.id === s.course);
    const activeHere = scoped && keyOf(current) === key;
    const isOpen = expanded[key] ?? activeHere;
    return (
      <div key={key}>
        <div className={cx("bx-tree-row bx-tree-root", activeHere && !actualFolder && !flat && !browse && "active")}>
          <button className="bx-tree-toggle" aria-label={isOpen ? "收起目录" : "展开目录"} aria-expanded={isOpen} onClick={() => setExpanded((e) => ({ ...e, [key]: !isOpen }))}>
            {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
          <button className="bx-tree-label" onClick={() => { setExpanded((e) => ({ ...e, [key]: true })); go(s); }}>
            {s.personal ? <UserRound size={15} /> : <span className="course-dot" style={{ background: courseColor(c) }} />}
            <span className="truncate">{s.personal ? "个人资料" : c?.name}</span>
            <b>{filesOf(s).length}</b>
          </button>
        </div>
        {isOpen && renderTree(s)}
      </div>
    );
  }

  const currentCourse = courses.find((c) => c.id === course);
  const childFolders = scoped && !flat && !filtering ? pathsOf(current).filter((p) => parentOf(p) === actualFolder) : [];
  const matchingFolders = debounced && !flat ? Array.from(tree.entries()).flatMap(([key, paths]) => {
    const s: FolderScope = key === "personal" ? { course: "", personal: true } : { course: key.slice(2), personal: false };
    if (scoped && key !== keyOf(current)) return [];
    return Array.from(paths).filter((p) => p !== actualFolder && inside(p, actualFolder) && p.toLowerCase().includes(debounced.toLowerCase())).map((p) => ({ s, p }));
  }).slice(0, 12) : [];

  const folderCard = (s: FolderScope, p: string, showScope = false) => {
    const fs = filesOf(s).filter((f) => inside(folderOf(f), p));
    const sub = pathsOf(s).filter((x) => parentOf(x) === p).length;
    const done = fs.filter((f) => f.completed).length;
    const key = `${keyOf(s)}:${p}`;
    return (
      <div className={cx("bx-folder-card", dropTarget === key && "drop")} key={key} {...dropProps(s, p)}>
        <button className="bx-folder-main" onClick={() => go(s, p)}>
          <span className={cx("bx-folder-icon", s.personal && "personal")}><Folder size={25} fill="currentColor" fillOpacity={0.16} /></span>
          <span className="grow">
            <strong title={p}>{displayFolder(p)}</strong>
            <small>{fs.length} 份资料{sub ? ` · ${sub} 个子文件夹` : ""}{!staff && fs.length ? ` · 已学 ${done}` : ""}</small>
            {showScope && <small>{s.personal ? "个人资料" : courses.find((c) => c.id === s.course)?.name}</small>}
          </span>
        </button>
        {canManage(s) && (
          <div className="bx-folder-actions">
            <button className="icon-btn tiny" title="新建子文件夹" aria-label={`在${displayFolder(p)}中新建子文件夹`} onClick={() => newFolder(s, p)}><FolderPlus size={14} /></button>
            <button className="icon-btn tiny" title="重命名" aria-label={`重命名${displayFolder(p)}`} onClick={() => setFolderEdit({ mode: "rename", ...s, path: p, name: leafOf(p) })}><Pencil size={14} /></button>
            <button className="icon-btn tiny" title="删除文件夹" aria-label={`删除${displayFolder(p)}`} onClick={() => void deleteFolder(s, p)}><Trash2 size={14} /></button>
          </div>
        )}
      </div>
    );
  };

  const title = favorites ? "我的收藏" : browse === "recent" ? "最近阅读" : browse === "all" ? "全部文件" :
    actualFolder ? displayFolder(actualFolder) : personal ? "个人资料" : currentCourse?.name || "资源目录";

  const uploadPersonal = personal || !staff;
  const editScope: FolderScope | null = editing ? (isPersonal(editing) ? { course: "", personal: true } : { course: editing.course_id, personal: false }) : null;

  return (
    <div className="page">
      <AgentReturn />
      <PageHeader
        title="资源库"
        description={course && !personal ? `${currentCourse?.name || "课程"}的学习资料，按文件夹分类浏览。` : "按课程和文件夹管理课件、教材、参考资料与个人学习资料。"}
        actions={<>
          {course && !personal && <button className="btn" onClick={() => navigate("course", { id: course })}><BookOpen size={16} />返回课程</button>}
          {(!scoped || canManage(current)) && <button className="btn" onClick={() => newFolder()}><FolderPlus size={16} />新建文件夹</button>}
          <button className="btn btn-primary" onClick={() => setUploading(true)}><Upload size={16} />上传资料</button>
        </>}
      />
      {course && !personal && <CourseFlow courseId={course} active="library" />}
      <div className="library-layout bx-library-layout">
        <aside className="card library-folders bx-library-tree" aria-label="资源目录">
          <button className={cx("folder-item", isRoot && "active")} onClick={() => go(null)}><LibraryIcon size={16} /><span>资源目录</span></button>
          <button className={cx("folder-item", browse === "all" && "active")} onClick={() => go(scoped ? current : null, "", { browse: "all" })}><FileText size={16} /><span>全部文件</span><b>{(personal ? all.filter(isPersonal) : course ? all.filter((f) => f.course_id === course) : all).length}</b></button>
          <button className={cx("folder-item", favorites && "active")} onClick={() => go(null, "__favorites")}><Star size={16} /><span>我的收藏</span><b>{all.filter((f) => f.favorite).length}</b></button>
          <button className={cx("folder-item", browse === "recent" && "active")} onClick={() => go(null, "", { browse: "recent" })}><Clock size={16} /><span>最近阅读</span><b>{all.filter((f) => f.read_at).length}</b></button>
          <div className="folder-heading"><span>课程资料</span></div>
          {courses.map((c) => renderRoot({ course: c.id, personal: false }))}
          <div className="folder-heading"><span>我的空间</span></div>
          {renderRoot({ course: "", personal: true })}
        </aside>

        <div className="library-main">
          <div className="card library-filters">
            <div className="row wrap">
              <SearchInput value={query} onChange={setQuery} placeholder={scoped ? "在当前目录及子文件夹中搜索" : "搜索全部资料名称或正文内容"} className="grow" />
              <div className="segmented">
                <button className={searchMode === "files" ? "active" : ""} onClick={() => setSearchMode("files")}><FileText size={14} />文件</button>
                <button className={searchMode === "content" ? "active" : ""} onClick={() => setSearchMode("content")}><Search size={14} />内容检索</button>
              </div>
            </div>
            <div className="row wrap filter-row">
              <CourseSelect value={personal ? "" : course} onChange={(v) => { setQuery(""); setParams({ course: v || null, scope: null, folder: null, chapter: null, browse: null }); }} className="select-auto" />
              {course && !personal && (
                <select className="select select-auto" aria-label="筛选章节" value={chapter} onChange={(e) => setParams({ chapter: e.target.value || null })}>
                  <option value="">全部章节</option>
                  {arr(detail.data?.chapters).map((c) => <option key={c.id} value={c.title}>{c.title}</option>)}
                </select>
              )}
              <select className="select select-auto" aria-label="筛选文件类型" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">全部类型</option>
                {Object.entries(fileCategoryLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <span className="grow" />
              <select className="select select-auto" aria-label="排序方式" value={sort} onChange={(e) => setSort(e.target.value)}>
                <option value="recent">最近添加</option>
                <option value="read">最近阅读</option>
                <option value="name">按名称</option>
                <option value="size">按大小</option>
              </select>
              <div className="segmented">
                <button className={layout === "list" ? "active" : ""} aria-label="列表视图" onClick={() => setLayout("list")}><List size={16} /></button>
                <button className={layout === "grid" ? "active" : ""} aria-label="卡片视图" onClick={() => setLayout("grid")}><LayoutGrid size={16} /></button>
              </div>
            </div>
          </div>

          <nav className="bx-library-path" aria-label="当前文件夹路径">
            <button onClick={() => go(null)}><Home size={14} />资源库</button>
            {scoped && <><ChevronRight size={13} /><button onClick={() => go(current)}>{personal ? "个人资料" : currentCourse?.name || "课程"}</button></>}
            {actualFolder && actualFolder.split("/").map((part, i, parts) => {
              const path = parts.slice(0, i + 1).join("/");
              return <span className="bx-path-part" key={path}><ChevronRight size={13} /><button aria-current={i === parts.length - 1 ? "location" : undefined} onClick={() => scoped ? go(current, path) : go(null, path)}>{displayFolder(part)}</button></span>;
            })}
            {(favorites || browse) && <><ChevronRight size={13} /><span>{title}</span></>}
          </nav>

          {searchMode === "content" ? (
            <div className="card">
              {!debounced ? <Empty icon={<Search size={25} />} title="检索资料中的内容" description="输入概念、问题或关键词，直接定位到相关页面。" /> :
                searching ? <Spinner label="正在检索资料内容" /> :
                searchError ? <ErrorState error={searchError} /> :
                contentHits.length ? (
                  <div className="content-hits">
                    {contentHits.map((h, i) => (
                      <div className="content-hit" key={`${h.chunk_id}-${i}`}>
                        <button className="content-hit-main" onClick={() => {
                          const f = all.find((x) => x.id === h.file_id);
                          if (f) open(f, h.page || 1);
                          else navigate("library", { file: h.file_id, page: h.page || 1, course: h.course_id || undefined, ...agentOrigin(params) });
                        }}>
                          <div className="row wrap">
                            <strong>{h.title}</strong>
                            <Badge tone="blue">{h.loc || `第 ${h.page || 1} 页`}</Badge>
                            {h.course_name && <span className="muted small">{h.course_name}</span>}
                          </div>
                          <p><Highlight text={h.text} query={debounced} /></p>
                        </button>
                        <button className="btn btn-sm btn-ghost" onClick={() => ask({ context: { file_id: h.file_id, page: h.page || 1, selection: h.text } })}><Sparkles size={14} />问智能助手</button>
                      </div>
                    ))}
                  </div>
                ) : <Empty icon={<Search size={25} />} title="没有找到相关内容" description="试试其他关键词，或减少筛选条件。" />}
            </div>
          ) : (
            <State q={q}>
              {isRoot && !filtering && (
                <>
                  <div className="library-result-info"><strong>课程资源</strong><span>{courses.length} 门课程</span></div>
                  <div className="bx-resource-courses">
                    {courses.map((c) => {
                      const s = { course: c.id, personal: false };
                      const fs = filesOf(s);
                      const paths = pathsOf(s);
                      return (
                        <div className="card bx-resource-course" key={c.id} style={{ "--course-color": courseColor(c) } as React.CSSProperties}>
                          <button className="bx-resource-course-head" onClick={() => go(s)}>
                            <span className="bx-resource-course-icon"><LibraryIcon size={21} /></span>
                            <span className="grow"><strong>{c.name}</strong><small>{paths.length} 个文件夹 · {fs.length} 份资料</small></span>
                            <ChevronRight size={16} />
                          </button>
                          <div className="bx-resource-course-folders">
                            {paths.filter((p) => !parentOf(p)).slice(0, 4).map((p) => (
                              <button key={p} onClick={() => go(s, p)}><Folder size={14} /><span className="truncate">{displayFolder(p)}</span><small>{fs.filter((f) => inside(folderOf(f), p)).length}</small></button>
                            ))}
                            {!paths.length && <span className="muted small">暂无资料</span>}
                          </div>
                        </div>
                      );
                    })}
                    <div className="card bx-resource-course" style={{ "--course-color": "#7c3aed" } as React.CSSProperties}>
                      <button className="bx-resource-course-head" onClick={() => go({ course: "", personal: true })}>
                        <span className="bx-resource-course-icon"><UserRound size={21} /></span>
                        <span className="grow"><strong>个人资料</strong><small>仅自己可见 · {all.filter(isPersonal).length} 份资料</small></span>
                        <ChevronRight size={16} />
                      </button>
                      <div className="bx-resource-course-folders">
                        {pathsOf({ course: "", personal: true }).filter((p) => !parentOf(p)).slice(0, 4).map((p) => (
                          <button key={p} onClick={() => go({ course: "", personal: true }, p)}><Folder size={14} /><span className="truncate">{displayFolder(p)}</span><small>{all.filter((f) => isPersonal(f) && inside(folderOf(f), p)).length}</small></button>
                        ))}
                        {!pathsOf({ course: "", personal: true }).length && <span className="muted small">上传个人资料或保存智能助手生成的文件</span>}
                      </div>
                    </div>
                  </div>
                </>
              )}

              {childFolders.length > 0 && (
                <section className="bx-folder-section">
                  <div className="library-result-info"><strong>文件夹</strong><span>{childFolders.length} 个</span></div>
                  <div className="bx-folder-grid">{childFolders.map((p) => folderCard(current, p))}</div>
                </section>
              )}
              {matchingFolders.length > 0 && (
                <section className="bx-folder-section">
                  <div className="library-result-info"><strong>匹配的文件夹</strong></div>
                  <div className="bx-folder-grid">{matchingFolders.map(({ s, p }) => folderCard(s, p, !scoped))}</div>
                </section>
              )}

              {(!isRoot || filtering || visible.length > 0) && !(scoped && !flat && !filtering && !actualFolder) && (
                <div className="library-result-info">
                  <span><strong>{isRoot && !filtering ? "最近阅读" : filtering ? "筛选结果" : title}</strong> · {filtered.length} 个文件</span>
                  <span className="row gap-sm">
                    {searching && <span className="spinner spinner-sm" />}
                    {scoped && !flat && !filtering && !actualFolder && filtered.length > 0 && <button className="text-btn" onClick={() => go(current, "", { browse: "all" })}>查看全部文件</button>}
                  </span>
                </div>
              )}
              {searchError && <ErrorState error={searchError} />}
              {scoped && !flat && !filtering && !actualFolder ? (
                <div className="bx-library-bottom">
                  {!childFolders.length && <div className="card"><Empty icon={<FolderOpen size={26} />} title="暂无文件夹" description={canManage(current) ? "新建文件夹或上传资料，开始整理学习资源。" : "教师上传课程资料后会显示在这里。"} action={canManage(current) ? <button className="btn" onClick={() => setUploading(true)}><Upload size={15} />上传资料</button> : undefined} /></div>}
                  {childFolders.length > 0 && <button className="btn" onClick={() => go(current, "", { browse: "all" })}><FileText size={15} />查看此目录下的全部 {filtered.length} 份资料</button>}
                  {!personal && course && all.some((f) => isPersonal(f) && f.course_id === course) && <button className="btn" onClick={() => go({ course: "", personal: true })}><UserRound size={15} />个人资料</button>}
                </div>
              ) : visible.length ? (
                layout === "list" ? (
                  <div className="card table-wrap">
                    <table className="table library-table">
                      <thead><tr><th>名称</th><th className="hide-tablet">所属课程 / 章节</th><th className="hide-tablet">添加时间</th><th className="align-right">操作</th></tr></thead>
                      <tbody>
                        {visible.map((f) => (
                          <tr key={f.id} className="clickable" onClick={() => open(f)} {...dragProps(f)}>
                            <td>
                              <div className="row file-cell">
                                <FileIcon file={f} size={19} />
                                <div className="grow">
                                  <button className="file-name" onClick={(e) => { e.stopPropagation(); open(f); }}><Highlight text={f.title} query={debounced} /></button>
                                  <div className="file-sub">
                                    <span>{String(f.ext || "").toUpperCase()}</span><span>{formatSize(f.size)}</span>
                                    {f.completed && <span className="success-text"><CheckCircle2 size={12} />已学完</span>}
                                    {f.kind === "personal" && <span>个人</span>}
                                    {f.kind === "artifact" && <span>智能生成</span>}
                                    {f.visibility === "teacher" && staff && <span>仅教师可见</span>}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="hide-tablet"><div>{f.course_name || "个人资料"}</div><div className="muted small">{f.chapter || f.folder}</div></td>
                            <td className="hide-tablet muted nowrap">{formatDate(f.created_at, false)}</td>
                            <td>{actions(f)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="file-grid">
                    {visible.map((f) => (
                      <div className="card file-card" key={f.id} {...dragProps(f)}>
                        <button className="file-card-main" onClick={() => open(f)}>
                          <div className={`file-card-cover cover-${fileCategory(f)}`}>
                            <FileIcon file={f} size={28} />
                            <span>{String(f.ext || "").toUpperCase()}</span>
                          </div>
                          <strong className="line-2">{f.title}</strong>
                          <small>{f.course_name || "个人资料"}{f.chapter ? ` · ${f.chapter}` : ""}</small>
                          <small>{formatSize(f.size)} · {formatDate(f.created_at, false)}</small>
                        </button>
                        <div className="file-card-footer">
                          {f.completed ? <span className="success-text small">已学完</span> : <span className="muted small">{displayFolder(folderOf(f))}</span>}
                          {actions(f)}
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : (
                <div className="card">
                  <Empty
                    icon={<FolderOpen size={26} />}
                    title={filtering ? "没有符合条件的资料" : childFolders.length ? "当前文件夹没有直接存放的资料" : all.length ? "这里还没有资料" : "资源库还是空的"}
                    description={filtering ? "可以调整搜索或筛选条件。" : childFolders.length ? "打开上方的子文件夹，或上传新的资料。" : "上传学习资料后，即可在线阅读、收藏和记录笔记。"}
                    action={!favorites && browse !== "recent" ? <button className="btn" onClick={() => setUploading(true)}><Upload size={15} />上传资料</button> : undefined}
                  />
                </div>
              )}
              {!(isRoot && !filtering) && !(scoped && !flat && !filtering && !actualFolder) && <Pagination page={currentPage} total={filtered.length} pageSize={pageSize} onChange={setPage} />}
            </State>
          )}
        </div>
      </div>

      {uploading && <UploadDialog
        initialCourse={personal ? "" : course}
        initialKind={uploadPersonal ? "personal" : "course"}
        initialFolder={actualFolder && !legacyCrossCourse ? actualFolder : ""}
        initialChapter={chapter}
        folders={scoped ? pathsOf(current) : []}
        onClose={() => {
          setUploading(false);
          if (params.upload) setParams({ upload: null }, true);
        }}
      />}
      {editing && editScope && <EditFile file={editing} folders={pathsOf(editScope)} onClose={() => setEditing(null)} />}
      {folderEdit && (
        <Modal title={folderEdit.mode === "create" ? "新建文件夹" : "重命名文件夹"} size="sm" onClose={() => setFolderEdit(null)}>
          <form className="form-stack" onSubmit={saveFolder}>
            {folderEdit.mode === "create" ? (
              <>
                <Field label="所属位置">
                  <select className="select" value={folderEdit.personal ? "__personal" : folderEdit.course} onChange={(e) => {
                    const v = e.target.value;
                    setFolderEdit({ ...folderEdit, personal: v === "__personal", course: v === "__personal" ? "" : v, path: "" });
                  }}>
                    {staff && courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    <option value="__personal">个人资料（仅自己可见）</option>
                  </select>
                </Field>
                <Field label="上级文件夹">
                  <select className="select" value={folderEdit.path} onChange={(e) => setFolderEdit({ ...folderEdit, path: e.target.value })}>
                    <option value="">根目录</option>
                    {pathsOf(folderEdit).filter((p) => p.split("/").length < 5).map((p) => <option key={p} value={p}>{p.split("/").map(displayFolder).join(" / ")}</option>)}
                  </select>
                </Field>
              </>
            ) : <p className="muted small">重命名后，其中的资料和子文件夹会一并保留。</p>}
            <Field label="文件夹名称" required><input className="input" autoFocus required maxLength={100} value={folderEdit.name} onChange={(e) => setFolderEdit({ ...folderEdit, name: e.target.value })} placeholder="例如：复习资料" /></Field>
            <div className="form-footer"><button type="button" className="btn" onClick={() => setFolderEdit(null)}>取消</button><Button className="btn-primary" type="submit" loading={busy}>{folderEdit.mode === "create" ? "创建" : "保存"}</Button></div>
          </form>
        </Modal>
      )}
    </div>
  );
}
