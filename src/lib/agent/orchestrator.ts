import { randomUUID } from "node:crypto";
import type { SessionUser } from "../auth";
import { dbRun } from "../db";
import { chatComplete, llmAvailable } from "../llm";
import { planTurn, type Plan } from "./planner";
import { runTool, type ToolResult } from "../tools";

export type AgentEvent =
  | { type: "plan"; plan: Plan }
  | { type: "follow_up"; title: string; fields: Plan["followUp"] extends infer T ? T : never }
  | { type: "tool"; result: ToolResult }
  | { type: "fallback"; message: string }
  | { type: "answer"; text: string; citations: { title: string; source: string }[] }
  | { type: "error"; message: string };

function groundedAnswer(plan: Plan, results: ToolResult[]): { text: string; citations: { title: string; source: string }[] } {
  const citations: { title: string; source: string }[] = [];
  if (plan.intent === "homework_status") {
    const data = results[0]?.data as { missing: number; total: number; items: { title: string; course_name: string; status: string; due_at: string }[] };
    const missing = data.items.filter((i) => i.status === "missing");
    const lines = missing.map((i) => `- ${i.course_name} / ${i.title}，截止 ${i.due_at}`);
    return {
      text: missing.length
        ? `你一共有 ${data.total} 项作业，其中 ${missing.length} 项还没交：\n${lines.join("\n")}`
        : `你一共有 ${data.total} 项作业，目前没有未交作业。`,
      citations,
    };
  }
  if (plan.intent === "score_status") {
    const data = results[0]?.data as { items: { course_name: string; title: string; score: number | null; max_score: number; status: string }[] };
    const lines = data.items.map((i) =>
      i.status === "pending" ? `- ${i.course_name} / ${i.title}：尚未出分` : `- ${i.course_name} / ${i.title}：${i.score}/${i.max_score}`,
    );
    return { text: `这是你目前的测验成绩：\n${lines.join("\n")}`, citations };
  }
  if (plan.intent === "class_overview") {
    const data = results[0]?.data as { classes: { name: string; students: { real_name: string; student_no: string; missing: number; avg_score: number | null }[] }[] };
    const blocks = data.classes.map((cls) => {
      const rows = cls.students.map(
        (s) => `- ${s.real_name}（${s.student_no}）：未交 ${s.missing} 项，测验均分 ${s.avg_score == null ? "暂无" : s.avg_score.toFixed(1)}`,
      );
      return `${cls.name}\n${rows.join("\n")}`;
    });
    return { text: blocks.join("\n\n") || "没有可查看的班级。", citations };
  }
  if (plan.intent === "practice_quiz" || plan.intent === "create_assessment") {
    const data = results[0]?.data as { course?: string; title?: string; items: { stem: string; type: string }[]; status?: string };
    const lines = data.items.map((item, i) => `${i + 1}. [${item.type}] ${item.stem}`);
    const head = plan.intent === "create_assessment" ? `已生成测评草稿《${data.title}》，状态 ${data.status}。` : `已根据公开题库生成 ${data.items.length} 道练习：`;
    return { text: `${head}\n${lines.join("\n")}\n你可以在测评页面继续作答或下发。`, citations };
  }
  if (plan.intent === "knowledge_map") {
    const data = results[0]?.data as { course: string; chapters: { chapter: string; n: number }[] };
    return {
      text: `${data.course} 的章节地图：\n${data.chapters.map((c) => `- ${c.chapter}（${c.n} 份资料）`).join("\n")}`,
      citations,
    };
  }
  const search = results[0]?.data as { hits: { title: string; source: string; snippet: string; course: string }[] } | undefined;
  const hits = search?.hits || [];
  for (const hit of hits) citations.push({ title: hit.title, source: hit.source });
  if (!hits.length) {
    return { text: "资料库里没有检索到足够依据。你可以换一个课程关键词，或到资料库页面查看现有讲义。", citations };
  }
  const body = hits.map((h, i) => `${i + 1}. ${h.course} · ${h.title}\n${h.snippet}`).join("\n\n");
  return { text: `根据课程资料，相关内容如下：\n\n${body}`, citations };
}

async function maybeRewrite(question: string, draft: string, citations: { title: string; source: string }[]): Promise<string> {
  if (!llmAvailable()) return draft;
  const cite = citations.map((c) => `- ${c.title}（${c.source}）`).join("\n") || "无";
  const llm = await chatComplete(
    [
      {
        role: "system",
        content:
          "你是校园学习助手。只能依据给定草稿和引用回答，不得编造分数、作业状态或资料中没有的结论。回答用中文，简洁。",
      },
      { role: "user", content: `问题：${question}\n\n工具草稿：\n${draft}\n\n引用：\n${cite}` },
    ],
    { timeoutMs: 20000, temperature: 0.2 },
  );
  return llm.ok ? llm.text : draft;
}

export async function runAgent(
  user: SessionUser,
  question: string,
  slots: Record<string, string> = {},
): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  const plan = planTurn(user, question, slots);
  events.push({ type: "plan", plan });
  if (plan.followUp) {
    events.push({ type: "follow_up", title: plan.followUp.title, fields: plan.followUp.fields });
    events.push({ type: "answer", text: "还缺出题参数。请在弹窗里补全课程和题量后继续。", citations: [] });
    return events;
  }

  const results: ToolResult[] = [];
  for (const step of plan.steps) {
    const result = await runTool(user, step.tool, step.args);
    results.push(result);
    events.push({ type: "tool", result });
    if (!result.ok) {
      events.push({ type: "fallback", message: `${step.tool} 失败：${result.error}。已尝试重试和降级。` });
    } else if (result.fallback) {
      events.push({ type: "fallback", message: `${step.tool} 使用了兜底策略：${result.fallback}` });
    }
  }

  if (results.some((r) => !r.ok)) {
    const failed = results.filter((r) => !r.ok).map((r) => r.tool).join("、");
    events.push({
      type: "answer",
      text: `有工具没有成功（${failed}）。我不会编造结果。你可以稍后重试，或改用页面上的作业、成绩和资料库入口。`,
      citations: [],
    });
    persist(user, question, events);
    return events;
  }

  const draft = groundedAnswer(plan, results);
  const text = plan.intent === "course_qa" ? await maybeRewrite(question, draft.text, draft.citations) : draft.text;
  if (plan.intent === "course_qa" && text === draft.text && llmAvailable() === false) {
    events.push({ type: "fallback", message: "模型不可用，已返回检索原文摘要。" });
  }
  events.push({ type: "answer", text, citations: draft.citations });
  persist(user, question, events);
  return events;
}

function persist(user: SessionUser, question: string, events: AgentEvent[]) {
  dbRun("INSERT INTO agent_traces (id, user_id, question, trace_json, created_at) VALUES (?, ?, ?, ?, ?)", [
    randomUUID(),
    user.id,
    question,
    JSON.stringify(events),
    new Date().toISOString(),
  ]);
}
