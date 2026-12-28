import fs from "node:fs";
import path from "node:path";
import { dataDir, fail, get, insert, now, storageDir, tx, uid, type Row } from "../core/db";
import { indexFile } from "./rag";
import { standardizeCourse } from "./cleanup";
import {
  brokenQuestion, normalizeQuestion, storeQuestion, type Question,
} from "./questions";
import {
  chapterNumber, chapterTopic, cleanLabel, hash, isRestrictedMaterial, J, readJsonl,
  relativeData, safeDataPath, similarity, tokenize,
} from "./util";

export type PackFile = {
  id?: string;
  title: string;
  file_name: string;
  ext?: string;
  folder?: string;
  chapter?: string;
  units: { loc: string; text: string }[];
  stored?: string | null;
  path?: string;
  visibility?: string;
};
export type Pack = {
  id: string;
  name: string;
  code?: string;
  description?: string;
  color?: string;
  textbook?: string;
  credits?: number;
  department?: string;
  initial?: boolean;
  chapters: { title: string; sort_order?: number; knowledge_points?: { title: string; description?: string }[] }[];
  knowledge_points?: { title: string; description?: string; chapter?: string }[];
  files: PackFile[];
  questions: Row[];
};

const DEFINITIONS: Record<string, Row> = {
  dav: { name: "数据分析与可视化", color: "#2563eb", description: "学习数据采集、清洗、可视化表达与交互式数据应用开发，完成从问题分析到项目展示的完整过程。", initial: true },
  prob: { name: "概率论与数理统计", color: "#7c3aed", description: "学习随机事件、随机变量、数字特征、极限定理以及参数估计和假设检验。", initial: true },
  mgmt: { name: "管理学原理", color: "#059669", description: "学习管理职能、管理理论、决策、组织设计、领导、激励与控制，并结合实际案例进行分析。", initial: true },
  cell: { name: "细胞生物学", color: "#db2777", description: "研究细胞的结构与功能、细胞器、信号转导以及细胞生命活动的调控。", initial: false },
  eco: { name: "基础生态学", color: "#0d9488", description: "学习生物与环境的关系，以及种群、群落和生态系统的结构、功能与动态。", initial: false },
};

function readJson(file: string): any {
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

function privatePackPath(): string | null {
  const candidates = [
    path.join(dataDir(), "private", "course-pack.json"),
    path.join(dataDir(), "private", "course-meta.json"),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function rawPath(name: string): string {
  const local = path.join(dataDir(), "raw", `${name}.jsonl`);
  if (fs.existsSync(local)) return local;
  return path.join(process.cwd(), "data", "raw", `${name}.jsonl`);
}

function demoPath(name: string): string {
  const local = path.join(dataDir(), "demo", name);
  if (fs.existsSync(local)) return local;
  return path.join(process.cwd(), "data", "demo", name);
}

export function normalizeChapterTitle(s: string): string {
  return cleanLabel(s)
    .replace(/\s+/g, " ")
    .replace(/^(第\s*[0-9一二两三四五六七八九十零]+\s*章)\s*/, "$1 ")
    .trim();
}

function generalMaterial(title: string, folder: string): boolean {
  return /大纲|教学计划|平台公共资源|主教材|辅助教材|学习辅导|教案|课程介绍|课程思政/.test(title) ||
    /大纲与教学计划|教材与教参/.test(folder);
}

export function mapChapter(
  file: { title: string; file_name?: string; folder?: string; units?: { loc: string; text: string }[] },
  chapters: string[],
): string {
  const title = String(file.title || file.file_name || "");
  if (generalMaterial(title, file.folder || "")) return "";
  if (!chapters.length) return "";

  const compact = (s: string) => s.toLowerCase().replace(/[\s《》()（）_\-—:：,，。]/g, "");
  const cleanTitle = title
    .replace(/^《[^》]+》/, "")
    .replace(/（第[一二三四五六七八九十\d]+版）|\(第[一二三四五六七八九十\d]+版\)/g, "")
    .replace(/^.*?_(课件|讲义)_/, "");
  let topic = chapterTopic(cleanTitle)
    .replace(/第\s*[0-9一二两三四五六七八九十零]+\s*讲/g, "")
    .replace(/\d{4}-\d{1,2}-\d{1,2}/g, "")
    .replace(/\(\d+\)|（\d+）/g, "")
    .trim();

  const intro = (file.units || []).slice(0, 3).map((u) => u.text || "").join("\n").slice(0, 700);
  const first = (file.units || []).slice(0, 1).map((u) => u.text || "").join("").slice(0, 180);
  if (!topic || /^[\d\s._-]+$/.test(topic)) topic = chapterTopic(first);

  const lecture = /第\s*[0-9一二两三四五六七八九十零]+\s*讲/.test(cleanTitle);
  let number = chapterNumber(cleanTitle);
  if (number == null && !lecture) {
    const m = cleanTitle.match(/^\s*(\d{1,2})(?:\s*[-.、_]\s*\d+)?\s*[-.、_\s]*/);
    if (m) number = Number(m[1]);
  }

  let best = "";
  let bestScore = 0;
  for (const ch of chapters) {
    const ct = chapterTopic(ch);
    const n = chapterNumber(ch);
    let score = 0;
    if (ct && topic) {
      if (compact(topic) === compact(ct)) score += 10;
      else if (compact(topic).includes(compact(ct)) || (compact(ct).includes(compact(topic)) && compact(topic).length >= 2))
        score += 6;
      score += similarity(topic, ct) * 5;
    }
    if (ct && ct.length >= 2) {
      if (compact(first).includes(compact(ct))) score += 2;
      const content = first + "\n" + intro;
      score += Math.min(1.5, similarity(ct, content) * 2);
    }
    if (number != null && n === number) score += lecture ? 0 : 2.5;
    if (score > bestScore) {
      bestScore = score;
      best = ch;
    }
  }

  // Course slides may use a different chapter numbering from the course outline.
  // Prefer a clear semantic match when the numbered chapter has a different subject.
  // If the opening slide names a different topic, compare that topic with chapter subjects.
  const opening = first
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line && chapterNumber(line) == null)
    .join(" ");
  if (opening && number != null && chapters.some((c) => /streamlit/i.test(c))) {
    const aliases: [RegExp, RegExp][] = [
      [/用户输入|交互|输入类组件/, /交互/],
      [/布局|容器|状态/, /布局|状态/],
      [/多媒体|文本类|数据类展示|可视化/, /内容展示|可视化/],
      [/分类项目|预测/, /模型部署|预测/],
      [/仪表板/, /仪表板/],
    ];
    const numbered = chapters.find((c) => chapterNumber(c) === number);
    const numberedTopic = numbered ? chapterTopic(numbered) : "";
    const semantic = similarity(opening, numberedTopic);
    if (semantic < 0.15) {
      for (const [from, to] of aliases) {
        if (from.test(opening)) {
          const match = chapters.find((c) => to.test(chapterTopic(c)));
          if (match) return match;
        }
      }
    }
  }

  if (bestScore >= 2.4) return best;
  if (number != null && !lecture) {
    const byNumber = chapters.find((c) => chapterNumber(c) === number);
    if (byNumber) return byNumber;
  }
  return "";
}

function folderName(folder: string, title: string): string {
  if (/管理学学习辅导/.test(title)) return "参考资料";
  const f = String(folder || "");
  if (/教材|教参/.test(f)) return "教材与参考";
  if (/大纲|教学计划/.test(f)) return "课程大纲";
  if (/平台公共资源/.test(f)) return "课程指南";
  if (/案例/.test(title)) return "教学案例";
  if (/课件/.test(f)) return "课程课件";
  const cleaned = cleanLabel(f).replace(/^\d+[_-]/, "");
  if (!cleaned || /[/\\]/.test(cleaned)) return "课程资料";
  // Imported collection folders may include personal names; use a neutral course category.
  if (/基础生态学-/.test(cleaned)) return "课程课件";
  return cleaned;
}

function cleanTitle(title: string, course: string): string {
  let t = cleanLabel(title);
  t = t.replace(new RegExp(`^${course.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(技术)?_`), "");
  t = t.replace(/^(课件|主教材|辅助教材|讲义)_/, "");
  t = t.replace(/^概率论与数理统计_(?=刘旭华)/, "概率论与数理统计 ");
  t = t.replace(/\(1\)$/, "").replace(/\]$/, (m) => (t.includes("[") ? m : ")"));
  if (t.includes("(组成和结构)")) t = t.replace("(组成和结构)", "（组成和结构）");
  t = t.replace(/_/g, " · ").trim();
  return t || cleanLabel(title);
}

function mapKnowledge(
  kp: Row,
  chapters: Row[],
  questions: Row[],
  files: PackFile[],
): string {
  const direct = chapters.find((c) => c.chapter_key && c.chapter_key === kp.chapter_key);
  if (direct) return normalizeChapterTitle(direct.label);
  const votes = new Map<string, number>();
  for (const q of questions) {
    if ((kp.kp_key && q.kp_id === kp.kp_key) || (q.kp_name && q.kp_name === kp.label)) {
      const c = normalizeChapterTitle(q.chapter_name || "");
      if (c) votes.set(c, (votes.get(c) || 0) + 1);
    }
  }
  if (votes.size) return [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0];

  let best = "";
  let score = 0;
  const label = String(kp.label || "");
  const terms = [...new Set(tokenize(label))];
  for (const ch of chapters) {
    const title = normalizeChapterTitle(ch.label);
    let s = similarity(label, chapterTopic(title)) * 3;
    const related = files.filter((f) => f.chapter === title);
    if (related.length && terms.length) {
      let hits = 0;
      for (const f of related) {
        const content = (f as any).__content || "";
        for (const t of terms) if (content.includes(t)) hits++;
      }
      s += (hits / terms.length) * 0.8;
    }
    if (s > score) {
      score = s;
      best = title;
    }
  }
  return best || (chapters[0] ? normalizeChapterTitle(chapters[0].label) : "");
}

function chineseChapter(n: number): string {
  const d = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
  if (n <= 10) return `第${d[n]}章`;
  if (n < 20) return `第十${d[n - 10]}章`;
  return `第${n}章`;
}

function buildPrivatePacks(): Pack[] {
  const source = privatePackPath();
  if (!source) return [];
  const materials: Row[] = readJson(source);
  if (!Array.isArray(materials)) return [];
  const courses = readJsonl(rawPath("courses"));
  const allChapters = readJsonl(rawPath("chapters"));
  const allKps = readJsonl(rawPath("knowledge_points"));
  const allQuestions = readJsonl(rawPath("questions"));
  const packs: Pack[] = [];

  for (const [id, def] of Object.entries(DEFINITIONS)) {
    const name = def.name as string;
    const own = materials.filter((m) => m.course === name || m.course === id);
    if (!own.length) continue;
    const meta = courses.find((c) => c.course_name === name) || {};
    const chapterRows: Row[] = [];
    const seen = new Set<string>();
    for (const c of allChapters.filter((c) => c.course_name === name).sort((a, b) => Number(a.sort_order) - Number(b.sort_order))) {
      const title = normalizeChapterTitle(c.label);
      const key = title.replace(/\s/g, "");
      if (!seen.has(key)) {
        seen.add(key);
        chapterRows.push({ ...c, label: title });
      }
    }
    let chapters = chapterRows.map((c) => c.label as string);

    // Add chapters represented by lecture files but absent from exported metadata.
    for (const m of own) {
      const title = String(m.title || m.file_name || "");
      const n = chapterNumber(title);
      if (n == null || generalMaterial(title, m.folder || "")) continue;
      if (!chapters.some((c) => chapterNumber(c) === n)) {
        const topic = chapterTopic(cleanTitle(title, name).replace(/^《[^》]+》\s*(?:（第[^）]+版）)?/, "")).replace(/^[-—·\s]+/, "");
        if (topic) {
          const added = `${chineseChapter(n)} ${topic}`;
          chapters.push(added);
          chapterRows.push({ label: added, chapter_key: null });
        }
      }
    }
    chapters = chapters
      .map((c, i) => ({ c, i, n: chapterNumber(c) }))
      .sort((a, b) => {
        if (a.n == null && b.n == null) return a.i - b.i;
        if (a.n == null) return -1;
        if (b.n == null) return 1;
        return a.n - b.n || a.i - b.i;
      })
      .map((x) => x.c);

    const files: PackFile[] = own.map((m) => {
      const originalTitle = String(m.title || m.file_name || "课程资料");
      const units = (Array.isArray(m.units) ? m.units : []).map((u: Row, i: number) => ({
        loc: String(u.loc || `第${i + 1}页`),
        text: cleanLabel(u.text || ""),
      }));
      const restricted =
        isRestrictedMaterial(`${originalTitle} ${m.file_name || ""}`, String(m.folder || ""));
      return {
        id: String(m.id || uid("file")),
          title: (() => {
            const cleaned = cleanTitle(originalTitle, name);
            if (/^第\s*[0-9一二两三四五六七八九十零]+\s*章$/.test(cleaned)) {
              const subtitle = String(units[0]?.text || "")
                .split(/\n+/)
                .map((line: string) => line.trim())
                .filter((line: string) => line && chapterNumber(line) == null)
                .join(" ");
              if (subtitle && subtitle.length <= 40) return `${cleaned} ${subtitle}`;
            }
            return cleaned;
          })(),
        file_name: path.basename(String(m.file_name || `${originalTitle}${m.ext || ".txt"}`)),
        ext: String(m.ext || path.extname(m.file_name || "")).replace(/^\./, "").toLowerCase(),
        folder: folderName(String(m.folder || ""), originalTitle),
        chapter: mapChapter({ title: originalTitle, file_name: m.file_name, folder: m.folder, units }, chapters),
        units,
        stored: m.stored ? String(m.stored) : null,
        visibility: restricted ? "teacher" : "course",
      };
    });

    const rawQs = allQuestions.filter((q) => q.course_name === name);
    const questions: Question[] = [];
    const seenQ = new Set<string>();
    for (const raw of rawQs) {
      if (raw.status && !["active", "public", "published"].includes(String(raw.status))) continue;
      try {
        const chapter = normalizeChapterTitle(raw.chapter_name || "");
        const canonical = chapters.find((c) => c.replace(/\s/g, "") === chapter.replace(/\s/g, "")) || chapter;
        const q = normalizeQuestion({ ...raw, chapter, id: undefined }, null, { keepId: false });
        if (brokenQuestion(q)) continue;
        const key = `${q.type}:${q.stem}:${JSON.stringify(q.options)}`;
        if (seenQ.has(key)) continue;
        seenQ.add(key);
        q.id = `q_${id}_${hash(key).slice(0, 16)}`;
        questions.push(q);
      } catch {}
    }

    const kps = allKps.filter((k) => k.course_name === name);
    for (const f of files) {
      (f as any).__content = f.units.map((u) => u.text).join("\n");
    }
    const knowledge_points: NonNullable<Pack["knowledge_points"]> = [];
    const seenKp = new Set<string>();
    for (const k of kps) {
      const title = cleanLabel(k.label);
      if (!title || seenKp.has(title)) continue;
      seenKp.add(title);
      knowledge_points.push({
        title,
        description: cleanLabel(k.description || ""),
        chapter: mapKnowledge(k, chapterRows, rawQs, files),
      });
    }
    for (const f of files) delete (f as any).__content;

    // Some courses have no exported questions. Create practice questions from their knowledge points only
    // when a public original equivalent is unavailable; leave the bank empty rather than inventing answers.
    if (!questions.length && id === "eco") questions.push(...ecologyQuestions(chapters));

    packs.push({
      id,
      name,
      code: String(meta.course_code || ""),
      description: def.description,
      color: def.color,
      textbook: String(meta.textbook || ""),
      credits: Number(meta.credits || 2),
      department: String(meta.department || ""),
      initial: Boolean(def.initial),
      chapters: chapters.map((title, i) => ({ title, sort_order: i })),
      knowledge_points,
      files,
      questions,
    });
  }
  return packs;
}

function ecologyQuestions(chapters: string[]): Question[] {
  const find = (s: string) => chapters.find((c) => c.includes(s)) || chapters[0] || "";
  const data: [string, string, string, string, string][] = [
    ["个体生态学", "生态因子", "生物的生长受到数量最少或供应最不足的必需因子限制，这一规律称为？", "李比希最小因子定律", "最小因子定律指出，生物生长受供应最少的必需生态因子限制。"],
    ["群落生态学", "群落演替", "在从未有过生物群落的裸岩上开始发生的演替称为？", "原生演替", "原生演替起始于从未存在过生物群落的原生裸地。"],
    ["种群生态学", "种群动态", "在资源有限的环境中，种群增长达到环境容纳量后趋于稳定，这种增长模型称为？", "Logistic增长模型", "Logistic 模型描述受环境容纳量限制的种群增长。"],
    ["生态系统生态学", "能量流动", "生态系统中能量流动的基本特点是？", "单向流动、逐级递减", "能量沿食物链单向传递，并在各营养级因呼吸等过程而减少。"],
  ];
  const options = [
    { A: "李比希最小因子定律", B: "竞争排斥原理", C: "边缘效应", D: "岛屿效应" },
    { A: "次生演替", B: "原生演替", C: "季节变化", D: "种群迁移" },
    { A: "指数增长模型", B: "Logistic增长模型", C: "线性模型", D: "随机游走模型" },
    { A: "循环流动、逐级增加", B: "单向流动、逐级递减", C: "双向循环、总量增加", D: "静止不变" },
  ];
  return data.map((d, i) => {
    const opts = options[i] as Record<string, string>;
    return normalizeQuestion(
      {
        id: `q_eco_${i + 1}`,
        type: "single",
        stem: d[2],
        options: opts,
        answer: Object.keys(opts).find((k) => opts[k] === d[3]),
        explanation: d[4],
        chapter: find(d[0]),
        kp: d[1],
        difficulty: 1,
      },
      null,
    );
  });
}

function buildDemoPacks(): Pack[] {
  const file = demoPath("courses.json");
  if (fs.existsSync(file)) {
    const data = readJson(file);
    return (data.courses || []).map((c: Row) => {
      const files: PackFile[] = [];
      const questions: Question[] = [];
      const chapters = (c.lessons || []).map((l: Row, i: number) => {
        const chapter = `第${i + 1}章 ${l.title}`;
        const units = (l.sections || []).map((s: string[], j: number) => ({
          loc: `第${j + 1}页`,
          text: `${j === 0 ? `# ${l.title}\n\n` : ""}## ${s[0]}\n\n${s[1]}`,
        }));
        files.push({
          id: `demo_${c.id}_${i + 1}`,
          title: l.title,
          file_name: `${l.title}.md`,
          ext: "md",
          folder: "课程讲义",
          chapter,
          units,
        });
        (l.questions || []).forEach((q: Row, j: number) => {
          questions.push(
            normalizeQuestion(
              { ...q, id: `demo_q_${c.id}_${i + 1}_${j + 1}`, chapter, kp: q.kp || l.kp },
              null,
            ),
          );
        });
        return {
          title: chapter,
          sort_order: i,
          knowledge_points: [
            { title: l.kp, description: (l.sections || [])[0]?.[1]?.slice(0, 160) || "" },
            ...(l.sections || []).slice(1).map((s: string[]) => ({ title: s[0], description: s[1].slice(0, 160) })),
          ],
        };
      });
      return {
        id: c.id,
        name: c.name,
        code: c.code,
        description: c.description,
        color: c.color,
        credits: c.credits || 2,
        textbook: "",
        department: "",
        initial: c.initial !== false,
        chapters,
        files,
        questions,
      } as Pack;
    });
  }

  // Compatibility with the earlier public demo format.
  const corpusFile = demoPath("corpus.json");
  if (!fs.existsSync(corpusFile)) return [];
  const corpus: Row[] = readJson(corpusFile);
  const qs: Row[] = fs.existsSync(demoPath("questions.json")) ? readJson(demoPath("questions.json")) : [];
  return Object.entries(DEFINITIONS)
    .filter(([, d]) => corpus.some((c) => c.course === d.name))
    .map(([id, d]) => {
      const own = corpus.filter((c) => c.course === d.name);
      const chapters = [...new Set(own.map((c) => String(c.chapter)))];
      return {
        id,
        name: d.name,
        description: d.description,
        color: d.color,
        initial: d.initial,
        chapters: chapters.map((title, i) => ({ title, sort_order: i })),
        files: own.map((c) => ({
          id: String(c.id),
          title: c.title,
          file_name: `${c.title}.md`,
          ext: "md",
          folder: "课程讲义",
          chapter: c.chapter,
          units: [{ loc: "第1页", text: c.text }],
        })),
        questions: qs.filter((q) => q.course === d.name).map((q) => normalizeQuestion(q, null)),
      };
    });
}

let cache: { key: string; packs: Pack[] } | null = null;
export function loadPacks(): Pack[] {
  const priv = privatePackPath();
  const key = `${dataDir()}:${priv || "demo"}`;
  if (cache?.key === key) return cache.packs;
  const packs = priv ? buildPrivatePacks() : buildDemoPacks();
  cache = { key, packs };
  return packs;
}

export function clearPackCache() {
  cache = null;
}

function writeGenerated(id: string, ext: string, content: string): { path: string; size: number } {
  const abs = path.join(storageDir("generated"), `${id}.${ext}`);
  fs.writeFileSync(abs, content, "utf8");
  return { path: relativeData(abs), size: Buffer.byteLength(content) };
}

export function installPack(
  pack: Pack,
  ownerId: string,
  opts: { preferredId?: string; teacherOnlyAnswers?: boolean } = {},
): Row {
  const created: string[] = [];
  try {
    return tx(() => {
      const preferred = opts.preferredId || pack.id;
      const courseId =
        preferred && /^[a-zA-Z0-9_-]{1,64}$/.test(preferred) && !get("SELECT id FROM courses WHERE id=?", [preferred])
          ? preferred
          : uid("course");
      const at = now();
      insert("courses", {
        id: courseId,
        name: cleanLabel(pack.name),
        code: String(pack.code || ""),
        description: cleanLabel(pack.description || ""),
        color: /^#[0-9a-f]{6}$/i.test(String(pack.color || "")) ? pack.color : "#2563eb",
        owner_id: ownerId,
        textbook: String(pack.textbook || ""),
        credits: Number.isFinite(Number(pack.credits)) ? Number(pack.credits) : 2,
        department: String(pack.department || ""),
        archived: 0,
        created_at: at,
      });

      const chapterMap = new Map<string, string>();
      (pack.chapters || []).forEach((c, i) => {
        const title = cleanLabel(typeof c === "string" ? c : c.title);
        if (!title || chapterMap.has(title)) return;
        const id = uid("ch");
        insert("chapters", { id, course_id: courseId, title, sort_order: Number(c.sort_order ?? i) || i });
        chapterMap.set(title, id);
        (c.knowledge_points || []).forEach((k: any, j: number) => {
          const kt = cleanLabel(typeof k === "string" ? k : k.title);
          if (kt)
            insert("knowledge_points", {
              id: uid("kp"),
              course_id: courseId,
              chapter_id: id,
              title: kt,
              description: typeof k === "string" ? "" : cleanLabel(k.description || ""),
              sort_order: j,
            });
        });
      });
      (pack.knowledge_points || []).forEach((k, i) => {
        if (!k?.title) return;
        insert("knowledge_points", {
          id: uid("kp"),
          course_id: courseId,
          chapter_id: k.chapter ? chapterMap.get(k.chapter) || null : null,
          title: cleanLabel(k.title),
          description: cleanLabel(k.description || ""),
          sort_order: i,
        });
      });

      for (const f of pack.files || []) {
        const title = cleanLabel(f.title || f.file_name || "课程资料");
        let id = f.id && /^[a-zA-Z0-9_-]{1,100}$/.test(f.id) && !get("SELECT id FROM files WHERE id=?", [f.id]) ? f.id : uid("file");
        let ext = String(f.ext || path.extname(f.file_name || "").slice(1) || "md").replace(/^\./, "").toLowerCase();
        let fileName = path.basename(String(f.file_name || `${title}.${ext}`));
        let rel = "";
        let size = 0;
        const units = (Array.isArray(f.units) ? f.units : []).map((u, i) => ({
          loc: String(u?.loc || `第${i + 1}页`),
          text: cleanLabel(u?.text || ""),
        }));

        if (f.stored) {
          const stored = String(f.stored);
          if (path.basename(stored) !== stored) fail("课程包文件路径无效");
          const candidate = `private/files/${stored}`;
          const abs = safeDataPath(candidate);
          if (fs.existsSync(abs)) {
            rel = candidate;
            size = fs.statSync(abs).size;
          }
        }
        if (!rel) {
          ext = "md";
          fileName = `${title.replace(/[\\/:*?"<>|]/g, "_")}.md`;
          const content = units.map((u) => u.text).join("\n\n");
          const written = writeGenerated(id, ext, content);
          rel = written.path;
          size = written.size;
          created.push(safeDataPath(rel));
        }
        const restricted =
          f.visibility === "teacher" ||
          isRestrictedMaterial(`${title} ${fileName}`, String(f.folder || ""));
        insert("files", {
          id,
          owner_id: ownerId,
          course_id: courseId,
          title,
          file_name: fileName,
          ext,
          size,
          path: rel,
          folder: cleanLabel(f.folder || "") || "课程资料",
          chapter: cleanLabel(f.chapter || ""),
          kind: "course",
          visibility: restricted ? "teacher" : "course",
          ref_id: null,
          units_json: J(units),
          created_at: at,
        });
        indexFile(id, units);
      }

      for (const raw of pack.questions || []) {
        const q = normalizeQuestion(raw, courseId);
        if (brokenQuestion(q)) continue;
        if (get("SELECT id FROM questions WHERE id=?", [q.id])) q.id = uid("q");
        const status = raw.status === "private" || raw.status === "draft" ? raw.status : "public";
        storeQuestion(courseId, q, ownerId, status, "course");
      }
      standardizeCourse(courseId, pack.id);
      return get("SELECT * FROM courses WHERE id=?", [courseId])!;
    });
  } catch (e) {
    for (const p of created) {
      try {
        fs.unlinkSync(p);
      } catch {}
    }
    throw e;
  }
}
