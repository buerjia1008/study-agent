// Model-facing view of tool results. Cards, the timeline and external MCP clients keep the full result;
// the model receives a projection that fits its budget without silently skipping content.
import { compact } from "./store";

export const OUTPUT_BUDGET = 12000;
const size = (v: any) => JSON.stringify(v ?? null).length;
const obj = (v: any) => v && typeof v === "object" && !Array.isArray(v);
const arr = (v: any): any[] => (Array.isArray(v) ? v : []);

/** Prefix of `text` from `from` whose JSON encoding fits in `budget` characters. */
export function prefixWithin(text: string, from: number, budget: number, max = Infinity): string {
  let n = Math.max(0, Math.min(max, budget, text.length - from));
  let s = text.slice(from, from + n);
  for (let i = 0; i < 6; i++) {
    const enc = size(s) - 2;
    if (enc <= budget) break;
    n = Math.max(1, Math.min(n - 1, Math.floor((n * budget) / enc)));
    s = text.slice(from, from + n);
  }
  return s;
}

const keepScore = new Set(["score", "avg_score", "mastery", "next", "next_offset"]);
function prune(v: any): any {
  if (Array.isArray(v)) return v.map(prune);
  if (!obj(v)) return v;
  const out: Record<string, any> = {};
  for (const [k, x] of Object.entries(v)) {
    if (x === undefined || x === "" || (x === null && !keepScore.has(k))) continue;
    if (Array.isArray(x) && !x.length) continue;
    out[k] = prune(x);
  }
  return out;
}
function only(v: any, keys: string[]) {
  if (!obj(v)) return v;
  const o: Record<string, any> = {};
  for (const k of keys) if (v[k] !== undefined) o[k] = v[k];
  return o;
}
function drop(v: any, ...keys: string[]) {
  if (!obj(v)) return v;
  const o = { ...v };
  for (const k of keys) delete o[k];
  return o;
}
const short = (s: any, n: number) => (typeof s === "string" && s.length > n ? s.slice(0, n) + "…" : s);
const cap = (list: any, n: number) => (arr(list).length > n ? [...list.slice(0, n), { more: list.length - n }] : arr(list));

const Q = ["id", "type", "stem", "options", "answer", "accepted_answers", "explanation", "chapter", "kp", "difficulty", "points", "manual_only"];
const ATT = ["id", "status", "grading_status", "score", "submitted_at", "expires_at", "feedback"];
const ATT_STAFF = ["id", "real_name", "student_no", ...ATT.slice(1)];
const TASK = ["id", "course_name", "title", "kind", "status", "due_at", "question_count", "stats"];
const FILE = ["id", "title", "ext", "course_name", "chapter", "folder", "kind", "completed", "last_page"];
const STEM = (q: any) => only(q, Q);
const result = (r: any) => drop(r, "user_answer");

function graphView(g: any) {
  if (!Array.isArray(g?.nodes)) return g;
  const byId = new Map<string, any>(g.nodes.map((n: any) => [n.id, n]));
  const label = (n: any) => (n.mastery == null ? n.label : `${n.label}（掌握度 ${n.mastery}）`);
  const parent = new Map<string, string>();
  const extra: string[] = [];
  for (const e of arr(g.edges)) {
    const a = byId.get(e.source), b = byId.get(e.target);
    if (!a || !b) continue;
    const tree = !e.type && !parent.has(b.id) && ((a.type === "course" && b.type === "chapter") || (a.type === "chapter" && b.type === "knowledge"));
    if (tree) parent.set(b.id, a.id);
    else if (e.type || e.label || !(a.type === "course" && b.type === "knowledge")) extra.push(`${a.label} → ${b.label}${e.type || e.label ? `（${e.label || e.type}）` : ""}`);
  }
  const kids = (id: string) => g.nodes.filter((n: any) => parent.get(n.id) === id).map(label);
  return {
    course: g.nodes.filter((n: any) => n.type === "course").map(label).join("、"),
    chapters: g.nodes.filter((n: any) => n.type === "chapter").map((n: any) => ({ chapter: label(n), knowledge_points: kids(n.id) })),
    other: g.nodes.filter((n: any) => !["course", "chapter"].includes(n.type) && !parent.has(n.id)).map(label),
    relations: extra,
    note: "未标注掌握度的节点暂无作答数据",
  };
}

function analyticsView(d: any) {
  const single = arr(d.courses).length <= 1;
  const row = (x: any) => (single ? drop(x, "course_id", "course_name") : drop(x, "course_id"));
  const asc = (l: any) => [...arr(l)].sort((a, b) => a.mastery - b.mastery);
  const students = [...arr(d.students)].sort((a, b) => (a.avg_score ?? 101) - (b.avg_score ?? 101));
  return {
    summary: d.summary,
    weak: arr(d.weak).map(row),
    courses: arr(d.courses).map((c) => drop(c, "course_id", "course_name", "color")),
    chapters: asc(d.chapters).slice(0, 40).map(row),
    knowledge: asc(d.knowledge).slice(0, 40).map(row),
    ...(arr(d.knowledge).length > 40 ? { knowledge_note: `共 ${d.knowledge.length} 个知识点，按掌握度从低到高列出前 40 个` } : {}),
    trend: arr(d.trend).slice(-15).map(row),
    students: students.slice(0, 25).map((s) => drop(s, "username")),
    ...(students.length > 25 ? { students_note: `共 ${students.length} 名学生，按平均分从低到高列出前 25 名` } : {}),
  };
}

type Projection = (r: any, staff: boolean, args: any) => any;
const attempt = (a: any, staff: boolean) => (a ? only(a, staff ? ATT_STAFF : ATT) : a);
const assessmentItem = (x: any, staff: boolean, keys = TASK) => ({
  ...only(x, keys),
  ...(staff ? {} : { attempt: attempt(x.attempt, false) }),
});

/** Aggregate that survives truncation when a roster is too long to list. */
function roster(list: any[]) {
  if (list.length <= 30) return {};
  const scores = list.map((x) => x.score).filter((s) => typeof s === "number").sort((a, b) => a - b);
  const status: Record<string, number> = {};
  for (const x of list) status[x.grading_status || x.status] = (status[x.grading_status || x.status] || 0) + 1;
  return {
    roster_summary: {
      total: list.length, status, scored: scores.length,
      ...(scores.length ? {
        min: scores[0], median: scores[Math.floor(scores.length / 2)], max: scores[scores.length - 1],
        avg: Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10,
      } : {}),
    },
  };
}

const projections: Record<string, Projection> = {
  get_knowledge_graph: (r) => graphView(r),
  get_analytics: (r) => analyticsView(r),
  list_courses: (r) => arr(r).map((c) => ({ ...c, description: short(c.description, 150) })),
  get_course: (r, staff) => ({
    ...r,
    chapters: arr(r.chapters).map((c) => ({
      ...(staff ? { id: c.id } : {}),
      title: c.title,
      knowledge_points: arr(c.knowledge_points).map((k) => (typeof k === "string" ? k : staff ? k : k.title)),
      files: arr(c.files).map((f) => only(f, ["id", "title", "completed"])),
    })),
    announcements: arr(r.announcements).map((x) => ({ ...x, content: short(x.content, 200) })),
    recent_files: arr(r.recent_files).map((f) => only(f, ["id", "title"])),
  }),
  get_dashboard: (r, staff) => ({
    stats: r.stats,
    wrong_count: r.wrong_count,
    workflow: arr(r.workflow).map((w) => only(w, ["label", "count"])),
    courses: arr(r.courses).map((c) => only(c, ["id", "name", "progress", "student_count"])),
    homework: cap(arr(r.homework).map((h) => ({ ...only(h, TASK), ...(staff ? {} : { submission: h.submission && only(h.submission, ["status", "grading_status", "score"]) }) })), 12),
    assessments: cap(arr(r.assessments).map((x) => assessmentItem(x, staff, [...TASK, "not_started"])), 12),
    announcements: cap(arr(r.announcements).map((x) => ({ ...only(x, ["course_name", "title", "created_at"]), content: short(x.content, 150) })), 5),
    events: cap(arr(r.events).map((e) => only(e, ["id", "title", "start_at", "done"])), 6),
    recent_files: cap(arr(r.recent_files).map((f) => only(f, ["id", "title", "course_name"])), 5),
    activity: arr(r.activity).slice(0, 5).map((x) => only(x, ["real_name", "type", "detail", "created_at"])),
  }),
  list_files: (r) => ({ ...r, items: arr(r.items).map((f) => only(f, FILE)) }),
  list_homework: (r) => ({ ...r, items: arr(r.items).map((h) => ({ ...drop(h, "allow_late", "course_id"), description: short(h.description, 100) })) }),
  list_assessments: (r, staff) => ({ ...r, items: arr(r.items).map((x) => assessmentItem(x, staff, staff ? [...TASK, "classes"] : [...TASK, "created_at"])) }),
  get_assessment: (r, staff, a) => {
    const full = (t: any) => t && { ...attempt(t, staff), total_points: t.total_points, answers: t.answers, results: arr(t.results).map(result) };
    const many = arr(r.attempts);
    return {
      assessment: drop(r.assessment, "attempt", "created_by"),
      questions: arr(r.questions).map(STEM),
      attempt: full(r.attempt),
      ...(many.length > 1 || (staff && many.length && (!a.attempt_id || !r.attempt)) ? { ...roster(many), attempts: many.map((t) => attempt(t, staff)) } : {}),
      ...(staff && many.length && !a.attempt_id ? { note: "传入 attempt_id 可查看某位学生的逐题作答" } : {}),
      link: r.link,
    };
  },
  get_homework: (r) => {
    const subs = r.submissions && arr(r.submissions);
    const brief = subs && subs.length > 3;
    return {
      ...r,
      questions: arr(r.questions).map(STEM),
      ...(brief ? {
        ...roster(subs),
        submissions: subs.map((s: any) => ({ ...drop(s, "answers", "attachments", "user_id", "content"), ...(s.attachments?.length ? { attachment_count: s.attachments.length } : {}) })),
        note: "传入 submission_id 可查看某位学生的作答内容",
      } : {}),
    };
  },
  search_questions: (r) => ({
    ...drop(r, "pageSize", "totalPages"),
    items: arr(r.items).map((q) => only(q, [...Q, "course_name", "status", "tags", "usage_count", "locked"])),
  }),
  list_wrong_questions: (r) => ({ ...r, items: arr(r.items).map((w) => ({ ...w, question: STEM(w.question) })) }),
  get_class: (r) => (r.class ? {
    ...r,
    class: drop(r.class, "owner_id", "courses"),
    courses: arr(r.courses).map((c) => only(c, ["id", "name", "teacher_name"])),
    students: arr(r.students).map((s) => drop(s, "department", "major", "grade", "joined_at", "username")),
    homework: arr(r.homework).map((h) => ({ ...only(h, TASK), ...(h.submission ? { submission: h.submission } : {}) })),
  } : r),
  get_grading_detail: (r) => (arr(r.questions).length ? {
    ...r,
    record: drop(r.record, "answers", "results", "grading"),
    questions: r.questions.map((q: any) => (q.result ? { ...q, result: result(q.result) } : q)),
  } : r),
};

/** Fit any structure into the budget by lowering one shared cap on string and array lengths. */
function fit(value: any, budget: number) {
  const levels: [number, number][] = [[6000, 150], [4000, 100], [3000, 60], [2000, 40], [1500, 30], [1000, 20], [700, 15], [500, 10], [300, 8], [180, 5]];
  let c = value;
  for (const [maxString, maxArray] of levels) {
    c = compact(value, { maxString, maxArray, depth: 8, trusted: true });
    if (size(c) <= budget) return c;
  }
  return { truncated: true, content: JSON.stringify(c).slice(0, budget - 100), note: "结果过长" };
}

const INVITE_TOOLS = new Set(["create_class", "update_class", "manage_class_members", "get_my_profile"]);
export type PreparedOutput = { output: any; full?: any };

export function prepareOutput(tool: string, raw: any, role: string, args: any = {}, budget = OUTPUT_BUDGET): PreparedOutput {
  const staff = role === "teacher" || role === "admin";
  let clean = compact(raw, { maxString: Infinity, maxArray: Infinity, depth: 12, trusted: staff && INVITE_TOOLS.has(tool) });
  const project = projections[tool];
  if (project && clean && typeof clean === "object" && !clean.cancelled) {
    clean = prune(project(clean, staff, args || {}));
    if (raw && typeof raw === "object") for (const k of ["items", "hits"]) if (Array.isArray(raw[k]) && !raw[k].length) clean[k] = [];
  }
  if (size(clean) <= budget) return { output: clean };
  return { output: fit(clean, budget - 300), full: clean };
}

/** Per-run stash of oversized results, readable by path through read_tool_result. */
export class ResultStash {
  private items = new Map<string, any>();
  put(full: any): string {
    const id = `r${this.items.size + 1}`;
    this.items.set(id, full);
    return id;
  }
  read(a: any) {
    const root = this.items.get(String(a.handle || ""));
    if (root === undefined) return { error: "结果不存在，请重新调用原工具" };
    let v = root;
    for (const k of String(a.path || "").split(/[.[\]]+/).filter(Boolean)) {
      if (v == null || typeof v !== "object" || !Object.prototype.hasOwnProperty.call(v, k))
        return { error: `路径不存在：${k}`, available: obj(v) ? Object.keys(v) : [] };
      v = v[k];
    }
    const offset = Math.max(0, Math.floor(Number(a.offset) || 0));
    if (typeof v === "string") {
      const content = prefixWithin(v, offset, 9000);
      return { content, total: v.length, next_offset: offset + content.length < v.length ? offset + content.length : null };
    }
    if (Array.isArray(v)) {
      const items: any[] = [];
      let used = 0;
      for (let i = offset; i < v.length; i++) {
        const s = size(v[i]);
        if (items.length && used + s > 9000) break;
        items.push(s > 9000 ? fit(v[i], 9000) : v[i]);
        used += s + 1;
      }
      return { items, total: v.length, next_offset: offset + items.length < v.length ? offset + items.length : null };
    }
    if (obj(v) && size(v) > 9000)
      return { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, size(x) < 300 ? x : `${Array.isArray(x) ? `数组 ${x.length} 项` : typeof x === "string" ? `文本 ${x.length} 字` : "对象"}，请指定 path 读取`])) };
    return { value: v };
  }
}
