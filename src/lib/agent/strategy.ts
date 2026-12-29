// Context strategies evaluated in interleaved A/B runs (docs/OPTIMIZATIONS.md). Only those with a
// clear gain are on by default; the rest stay available for experiments.
// AGENT_STRATEGY="name,-other" overrides the defaults without a code change.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Row } from "@/lib/core/db";
import { CORE_TOOLS, TOOL_GROUPS, type RoutableTool } from "./tool-router";
import { listSkills, type Skill } from "./skills";
import type { AgentEvent, QuizParams } from "./types";
import type { ActionCard } from "./card-types";

export const STRATEGIES = [
  "cache_layout",   // shared prompt first, per-turn context after the history
  "stable_tools",   // constant tools first, then core tools, then variable ones
  "tool_bundles",   // snap routed tools to a few fixed bundles
  "inline_skills",  // put the matched skill text straight into the context
  "prefetch_search",// run retrieval before the first model call on knowledge questions
  "early_quiz",     // start quiz-parameter extraction alongside the first model call
  "rule_quiz",      // read unambiguous quiz parameters with rules
  "entity_memory",  // carry entity IDs used in earlier turns
] as const;
export type StrategyName = (typeof STRATEGIES)[number];
export type Strategy = Record<StrategyName, boolean>;

const DEFAULTS: StrategyName[] = ["prefetch_search"];
const g = globalThis as unknown as { __agentStrategy?: AsyncLocalStorage<string> };
const override = (g.__agentStrategy ||= new AsyncLocalStorage<string>());

/** Run `fn` so that chats started inside it use `spec`; used for interleaved experiments. */
export function withStrategy<T>(spec: string, fn: () => T): T {
  return override.run(spec, fn);
}

export function activeStrategy(): Strategy {
  const spec = override.getStore() ?? process.env.AGENT_STRATEGY ?? "";
  const on = new Set<string>(DEFAULTS);
  for (const raw of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (raw === "none") on.clear();
    else if (raw.startsWith("-")) on.delete(raw.slice(1));
    else on.add(raw);
  }
  return Object.fromEntries(STRATEGIES.map((s) => [s, on.has(s)])) as Strategy;
}

/* ---------- tools ---------- */

const BUNDLES: string[][] = [
  ["assessment", "analysis", "grades"],
  ["todo", "calendar", "notes", "cards", "memory"],
  ["generate", "compute", "web"],
  ["community", "class", "enrollment"],
  ["homework_write", "grading", "task_admin", "bank_admin"],
  ["course_admin", "member_admin", "platform_admin"],
];
const groupOf = (name: string) => TOOL_GROUPS.filter((x) => x.tools.includes(name) && name !== "load_skill");

export function bundleTools(tools: RoutableTool[], active: Set<string>): Set<string> {
  const out = new Set<string>(CORE_TOOLS);
  for (const b of BUNDLES) {
    const members = TOOL_GROUPS.filter((x) => b.includes(x.key)).flatMap((x) => x.tools);
    // A tool shared between bundles should not open all of them.
    if (members.some((t) => active.has(t) && b.includes(groupOf(t)[0]?.key))) members.forEach((t) => out.add(t));
  }
  for (const t of active) out.add(t);
  return new Set(tools.filter((t) => out.has(t.name)).map((t) => t.name));
}

export function stableOrder<T extends { name: string }>(tools: T[], added: string[] = []): T[] {
  const rank = (t: T) => {
    const i = added.indexOf(t.name);
    return i >= 0 ? 100 + i : CORE_TOOLS.includes(t.name) ? 0 : 1;
  };
  return [...tools].sort((a, b) => rank(a) - rank(b));
}

/* ---------- skills ---------- */

const SKILL_GROUPS: Record<string, string[]> = {
  "course-and-class-setup": ["course_admin", "member_admin"],
  "enrollment-review": ["enrollment"],
  "homework-grading": ["grading", "grades"],
  "platform-administration": ["platform_admin"],
  "student-enrollment": ["enrollment"],
  "student-grades": ["grades"],
};
// Extra cues for conversational phrasing; only consulted when inlining.
const SKILL_CUES: Record<string, RegExp> = {
  "course-and-class-setup": /(开|建|办).{0,3}一(门|个).{0,20}(课|班)/,
  "student-enrollment": /报哪|还能.{0,3}(报|选|上)|想上|想报|还有.{0,8}课/,
  "student-grades": /分.{0,4}(低|少|不对|有误)|重新看|重新批|改卷|给.{0,3}分/,
  "homework-grading": /打\s*\d+\s*分/,
};

export function matchedSkills(role: string, text: string): Skill[] {
  const groups = new Set(TOOL_GROUPS.filter((x) => x.pattern.test(text)).map((x) => x.key));
  return listSkills(role)
    .filter((s) => SKILL_GROUPS[s.name]?.some((k) => groups.has(k)) || SKILL_CUES[s.name]?.test(text))
    .slice(0, 2);
}
export function inlineSkillText(skills: Skill[]) {
  if (!skills.length) return "";
  return "以下是与本轮请求可能相关的业务流程，已直接提供，无需再调用 load_skill 读取：\n" +
    skills.map((s) => `【${s.title}】\n${s.content}`).join("\n\n");
}

/* ---------- retrieval ---------- */

const ASKS = /什么|是啥|为什么|为何|怎么|怎样|如何|哪[些个种类几]|多少|区别|差异|比较|对比|解释|讲解|讲讲|介绍|含义|定义|原理|作用|特点|条件|依据|理解|聊聊|是否/;
const GROUNDED = /课程资料|课件|教材|课本|讲义|讲稿|资料[中里]|出处|标注引用|第.{1,3}[章讲].{0,12}(讲|内容)/;
const PLATFORM = /作业|成绩|分数|多少分|几分|测评|测验|考试|错题|薄弱|掌握得|掌握情况|学情|笔记|日程|通知|公告|讨论区|帖|班级|选课|账号|你好|谢谢|提交|发布|批改|批阅|删除|出.{0,8}题|练习题|做做题|卡片|思维导图|导图|图表|柱状图|折线图|饼图|word|文档|https?:|网上|联网|记住我|章节名|第.{1,3}章讲什么|《[^》]+》/i;

// Course administration, even when phrased as a question that names a course.
const ADMIN = /多少学分|几个?学分|学分为|什么时候上|上课时间|上课地点|哪位老师|哪个老师|老师(是|叫)谁|任课|授课教师|(有|哪些|多少)(哪些|什么|多少|些)?(资料|课件|文件|章节)|学习计划|复习计划|待办|学习进度|申诉/;

/** Decide whether a message is clearly a question about course content. */
export function searchIntent(message: string, courses: Row[], mode: string, hasHistory: boolean): { query: string; course_id?: string } | null {
  const m = message.trim();
  if (m.length < 8 || m.length > 300 || mode === "practice" || mode === "research") return null;
  const mentioned = courses.filter((c) => m.includes(c.name));
  let body = m;
  for (const c of mentioned) body = body.split(c.name).join(" ");
  if (PLATFORM.test(body) || ADMIN.test(body) || /我(的|还|现在|这|在)|[\d)]\s*[-+*/×÷]\s*[\d(]/.test(body)) return null;
  const grounded = GROUNDED.test(body);
  if (!ASKS.test(body) && !grounded) return null;
  if (!grounded && !mentioned.length && mode !== "tutor") return null;
  if (hasHistory && !grounded && /^(那|它|这|还有|继续|再)/.test(m)) return null;
  const query = body.replace(/[，,。\s]*请?(结合|根据|依据|参考)(课程)?(资料|课件|教材|内容)[^。？?]*[。？?]?/g, " ").replace(/^[\s:：《》，,]+/, "").replace(/\s+/g, " ").trim();
  if (query.length < 4) return null;
  return { query, ...(mentioned.length === 1 ? { course_id: mentioned[0].id } : {}) };
}

/* ---------- quiz parameters ---------- */

export const quizIntent = (m: string) =>
  /(生成|出|来|做|整|组|设计|创建|给我|提供).{0,24}(练习|题库|测验|测评|习题|试卷|[道个][^，。]{0,10}题|套[^，。]{0,10}题)|刷题|组卷|来.{0,4}[道个][^，。]{0,8}(单选|多选|选择|判断|填空|简答)|考考我/.test(m);

const CN: Record<string, number> = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const toInt = (s: string) => (/^\d+$/.test(s) ? Number(s) : s.includes("十") && s.length > 1 ? (s[0] === "十" ? 10 : CN[s[0]] * 10) + (CN[s.split("十")[1]] || 0) : CN[s]);
const TYPES: [RegExp, string][] = [[/单选|单项选择/, "single"], [/多选|多项选择/, "multi"], [/判断题|判断和|判断、|道判断/, "judge"], [/填空/, "fill"], [/简答|主观题/, "essay"]];

/**
 * Returns parameters only when the message is either bare ("给我出几道题") or fully explicit.
 * Anything in between, and any follow-up in an ongoing conversation, goes to the model.
 */
export function ruleQuiz(message: string, courses: Row[], hasHistory: boolean, role: string): QuizParams | null {
  if (hasHistory || role !== "student") return null;
  let m = message.trim();
  if (m.length > 80 || /不要|别|除了|不想|随便|都行|你定|默认|各|分别|再|然后|先|最后|章|错题|薄弱|选择题|计算题|混合|不限|至少|以内|以上|以下|左右/.test(m)) return null;
  if (/^(请|麻烦)?(帮我|给我|为我|我想)?(生成|出|来|做)(一)?(套|组|些|几道|几个)?(练习|练习题|习题|题|题目|自测题)[。！!吧]?$/.test(m)) return {};
  const mentioned = courses.filter((c) => m.includes(c.name));
  if (mentioned.length !== 1) return null;
  // Words inside the course name ("数学基础") say nothing about difficulty or type.
  m = m.split(mentioned[0].name).join(" ");
  const counts = [...m.matchAll(/(?<![\d一两二三四五六七八九十百])(\d{1,2}|[一两二三四五六七八九十]{1,3})\s*[道题个]/g)];
  if (counts.length !== 1 || counts[0][0].endsWith("个") && !/个[^，。,最]{0,8}题/.test(m)) return null;
  const count = toInt(counts[0][1]);
  if (!(count >= 1 && count <= 30)) return null;
  const levels = [[/简单|容易/, 1], [/中等|适中/, 2], [/困难|较难|难一?点|高难度/, 3]].filter(([re]) => (re as RegExp).test(m));
  if (/简单(介绍|说|讲|解释)|不容易|不简单/.test(m)) return null;
  if (levels.length !== 1) return null;
  const types = TYPES.filter(([re]) => (re as RegExp).test(m)).map(([, t]) => t);
  const out: QuizParams = { course_id: mentioned[0].id, count, difficulty: levels[0][1] as number };
  if (types.length) out.types = types;
  if (/题库/.test(m) && !/混合|AI/i.test(m)) out.source = "bank";
  if (/AI|智能生成|原创/i.test(m)) return null;
  return out;
}

/* ---------- entities ---------- */

const PARAM: Record<string, string> = { homework: "homework_id", assessment: "assessment_id", file: "file_id", wrong: "wrong_id", announcement: "announcement_id", class: "class_id", event: "event_id" };

export function entityMemory(messages: { role: string; events: AgentEvent[] }[]): string {
  const seen = new Map<string, string>();
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const e of m.events) {
      if (e.type === "tool" && e.status !== "error" && e.data?.args)
        for (const [k, v] of Object.entries(e.data.args))
          if (/(^|_)id$/.test(k) && k !== "course_id" && typeof v === "string") {
            const r = e.data.result || {};
            const title = r.homework?.title || r.assessment?.title || r.file?.title || r.class?.name || r.title || r.task?.title || "";
            seen.delete(`${k}=${v}`);
            seen.set(`${k}=${v}`, String(title).slice(0, 40));
          }
      if (e.type === "cards")
        for (const c of ((e.data?.cards || []) as ActionCard[]).slice(0, 6)) {
          if (!PARAM[c.kind] || c.unavailable) continue;
          seen.set(`${PARAM[c.kind]}=${c.id}`, String(c.title).slice(0, 40));
        }
    }
  }
  const list = [...seen].slice(-12);
  if (!list.length) return "";
  return "前几轮涉及的对象（可直接使用这些 ID，无需重新查找）：\n" + list.map(([k, t]) => `- ${t ? `《${t}》 ` : ""}${k}`).join("\n");
}
