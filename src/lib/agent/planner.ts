import type { SessionUser } from "../auth";
import type { FollowUpField } from "../tools";

export type PlanStep = { tool: string; args: Record<string, unknown>; why: string };

export type Plan = {
  intent: string;
  specialist: "advisor" | "retriever" | "examiner" | "analyst";
  steps: PlanStep[];
  followUp?: { title: string; fields: FollowUpField[] };
  missing: string[];
};

function extractCourse(text: string): string | undefined {
  const names = ["数据分析与可视化", "管理学原理", "概率论与数理统计", "细胞生物学"];
  return names.find((n) => text.includes(n) || text.includes(n.slice(0, 4)));
}

function extractCount(text: string): number | undefined {
  const m = text.match(/(\d+)\s*道/);
  return m ? Number(m[1]) : undefined;
}

export function planTurn(user: SessionUser, text: string, slots: Record<string, string> = {}): Plan {
  const q = text.trim();
  const course = slots.course || extractCourse(q);
  const count = slots.count || (extractCount(q) ? String(extractCount(q)) : "");

  if (user.role === "student" && /(作业|没交|未交|未提交)/.test(q)) {
    return {
      intent: "homework_status",
      specialist: "advisor",
      steps: [{ tool: "list_homework", args: {}, why: "作业状态必须以教务数据为准" }],
      missing: [],
    };
  }
  if (user.role === "student" && /(成绩|多少分|测验|小测|期中)/.test(q)) {
    return {
      intent: "score_status",
      specialist: "advisor",
      steps: [{ tool: "list_scores", args: {}, why: "分数只能来自成绩表" }],
      missing: [],
    };
  }
  if (/(班级|全班|谁没交|学生情况)/.test(q) && user.role !== "student") {
    return {
      intent: "class_overview",
      specialist: "analyst",
      steps: [{ tool: "class_overview", args: { class_name: slots.class_name || "" }, why: "教师查看班级学情" }],
      missing: [],
    };
  }
  if (/(出题|组卷|能力测评|模拟题|练习题|自测)/.test(q)) {
    const teacher = user.role !== "student";
    const missing: string[] = [];
    if (!course) missing.push("course");
    if (!count) missing.push("count");
    if (missing.length) {
      return {
        intent: teacher ? "create_assessment" : "practice_quiz",
        specialist: "examiner",
        steps: [],
        missing,
        followUp: {
          title: teacher ? "生成测评前需要确认范围" : "生成练习题前需要确认范围",
          fields: [
            {
              name: "course",
              label: "课程",
              type: "select",
              required: true,
              options: ["数据分析与可视化", "管理学原理", "概率论与数理统计", "细胞生物学"],
            },
            { name: "count", label: "题量", type: "select", required: true, options: ["3", "5", "8"] },
            { name: "chapter", label: "章节（可选）", type: "text", required: false },
          ],
        },
      };
    }
    return {
      intent: teacher ? "create_assessment" : "practice_quiz",
      specialist: "examiner",
      steps: [
        {
          tool: teacher ? "create_assessment" : "make_practice_quiz",
          args: {
            course,
            count: Number(count),
            chapter: slots.chapter || "",
            publish: /发布|下发/.test(q),
            title: slots.title || "",
          },
          why: "按公开题库组卷，避免超范围出题",
        },
      ],
      missing: [],
    };
  }
  if (/(知识点|章节|导图|图谱)/.test(q)) {
    return {
      intent: "knowledge_map",
      specialist: "retriever",
      steps: [{ tool: "knowledge_map", args: { course: course || "" }, why: "用章节地图代替独立图谱页面" }],
      missing: [],
    };
  }
  return {
    intent: "course_qa",
    specialist: "retriever",
    steps: [
      { tool: "search_materials", args: { query: q, course: course || "" }, why: "先检索再回答，避免空口讲解" },
    ],
    missing: [],
  };
}
