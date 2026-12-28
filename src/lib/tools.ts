import { randomUUID } from "node:crypto";
import { dbAll, dbRun } from "./db";
import type { SessionUser } from "./auth";
import {
  classOverview,
  coursesForUser,
  findCourseByName,
  publicQuestions,
  studentHomework,
  studentScores,
} from "./academic";
import { keywordFallback } from "./rag";

export type ToolResult = {
  ok: boolean;
  tool: string;
  data?: unknown;
  error?: string;
  fallback?: string;
  latencyMs: number;
};

export type FollowUpField = {
  name: string;
  label: string;
  type: "text" | "select" | "number";
  required: boolean;
  options?: string[];
};

const TIMEOUT_MS = 4000;

async function withTimeout<T>(tool: string, fn: () => T | Promise<T>): Promise<ToolResult> {
  const started = Date.now();
  try {
    const data = await Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, reject) => setTimeout(() => reject(new Error("工具超时")), TIMEOUT_MS)),
    ]);
    return { ok: true, tool, data, latencyMs: Date.now() - started };
  } catch (err) {
    return {
      ok: false,
      tool,
      error: err instanceof Error ? err.message : "工具失败",
      latencyMs: Date.now() - started,
    };
  }
}

export async function runTool(
  user: SessionUser,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const first = await withTimeout(name, () => execute(user, name, args));
  if (first.ok) return first;
  const retry = await withTimeout(name, () => execute(user, name, args));
  if (retry.ok) return { ...retry, fallback: "retry" };
  if (name === "search_materials") {
    const degraded = await withTimeout(name, () =>
      execute(user, name, { ...args, query: String(args.query || "").slice(0, 12) }),
    );
    if (degraded.ok) return { ...degraded, fallback: "short-query" };
  }
  return { ...retry, fallback: "failed" };
}

function execute(user: SessionUser, name: string, args: Record<string, unknown>) {
  const courses = coursesForUser(user);
  switch (name) {
    case "get_my_profile":
      return {
        user: { name: user.real_name, role: user.role, student_no: user.student_no },
        courses,
      };
    case "list_homework": {
      if (user.role !== "student") throw new Error("只有学生可以查询自己的作业");
      const rows = studentHomework(user.id);
      const missing = rows.filter((r) => r.status === "missing");
      return { total: rows.length, missing: missing.length, items: rows };
    }
    case "list_scores": {
      if (user.role !== "student") throw new Error("只有学生可以查询自己的成绩");
      return { items: studentScores(user.id) };
    }
    case "search_materials": {
      const query = String(args.query || "");
      const courseName = String(args.course || "");
      const scoped = courseName ? courses.filter((c) => c.name.includes(courseName)) : courses;
      const ids = [...new Set(scoped.map((c) => c.id))];
      const hits = keywordFallback(query, ids, 5);
      return {
        query,
        hits: hits.map((h) => ({
          title: h.title,
          course: h.course_name,
          chapter: h.chapter,
          source: h.source,
          snippet: h.text.slice(0, 180),
          score: Number(h.score.toFixed(3)),
        })),
      };
    }
    case "knowledge_map": {
      const courseName = String(args.course || courses[0]?.name || "");
      const course = findCourseByName(courseName, courses) || courses[0];
      if (!course) throw new Error("没有可访问的课程");
      const chapters = dbAll<{ chapter: string; n: number }>(
        "SELECT chapter, COUNT(*) AS n FROM materials WHERE course_id = ? GROUP BY chapter ORDER BY chapter",
        [course.id],
      );
      return { course: course.name, chapters };
    }
    case "make_practice_quiz": {
      const courseName = String(args.course || "");
      const course = findCourseByName(courseName, courses) || courses[0];
      if (!course) throw new Error("没有可访问的课程");
      const count = Math.min(Number(args.count || 5), 8);
      const chapter = args.chapter ? String(args.chapter) : undefined;
      const items = publicQuestions(course.id, chapter, count);
      if (!items.length) throw new Error("该范围没有公开题目");
      return { course: course.name, chapter: chapter || "全部公开章节", items };
    }
    case "class_overview": {
      if (user.role === "student") throw new Error("学生不能查看全班明细");
      return { classes: classOverview(user.id, args.class_name ? String(args.class_name) : undefined) };
    }
    case "create_assessment": {
      if (user.role === "student") throw new Error("学生不能发布班级测评");
      const courseName = String(args.course || "");
      const course = findCourseByName(courseName, courses);
      if (!course) throw new Error("请指定你任教的课程");
      const count = Math.min(Number(args.count || 5), 8);
      const items = publicQuestions(course.id, args.chapter ? String(args.chapter) : undefined, count);
      if (!items.length) throw new Error("题库不足，无法组卷");
      const id = randomUUID();
      const title = String(args.title || `${course.name} · 能力测评`);
      dbRun(
        `INSERT INTO assessments (id, course_id, class_id, title, kind, status, created_by, config_json, questions_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          course.id,
          course.class_id,
          title,
          "ability",
          args.publish ? "published" : "draft",
          user.id,
          JSON.stringify(args),
          JSON.stringify(items),
          new Date().toISOString(),
        ],
      );
      return { id, title, status: args.publish ? "published" : "draft", count: items.length, items };
    }
    default:
      throw new Error(`未知工具 ${name}`);
  }
}

export const TOOL_SPECS = [
  { name: "get_my_profile", description: "查看当前登录用户和可访问课程" },
  { name: "list_homework", description: "学生查询自己的作业提交情况" },
  { name: "list_scores", description: "学生查询自己的测验成绩" },
  { name: "search_materials", description: "按课程检索资料并返回引用片段" },
  { name: "knowledge_map", description: "查看课程章节知识点地图" },
  { name: "make_practice_quiz", description: "根据公开题库生成练习题" },
  { name: "class_overview", description: "教师查看班级学生作业和成绩概况" },
  { name: "create_assessment", description: "教师按课程和题量生成能力测评" },
];
