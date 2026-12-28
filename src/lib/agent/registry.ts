import { fail } from "@/lib/core/db";
import { userById } from "@/lib/core/access";
import { academicTools } from "./academic";
import { smartTools } from "./smart";
import { canUse, inputSchema, validateArgs } from "./schema";
import type { ServerName, ToolContext, ToolDef } from "./types";

export const allTools: ToolDef[] = [...academicTools, ...smartTools];
const byName = new Map(allTools.map((t) => [t.name, t]));

export const serverInfo: Record<ServerName, { description: string; file: string }> = {
  academic: { description: "课程、资料、作业、测评、班级与学习记录", file: "academic.mjs" },
  "smart-tools": { description: "文档、思维导图、图表、计算、总结与网络浏览", file: "smart-tools.mjs" },
};

export function isServerName(s: unknown): s is ServerName {
  return s === "academic" || s === "smart-tools";
}

export function getTool(name: string): ToolDef | undefined {
  return byName.get(name);
}

export function toolCatalog(server: ServerName, role: string) {
  return allTools
    .filter((t) => t.server === server && canUse(t, role))
    .map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: inputSchema(t),
      annotations: { title: t.title, readOnlyHint: !t.write, destructiveHint: false, openWorldHint: server === "smart-tools" },
    }));
}

export async function executeTool(ctx: ToolContext, name: string, args: any, server?: ServerName) {
  ctx.signal.throwIfAborted();
  const t = byName.get(name);
  if (!t) return fail(`未知工具：${name}`, 404);
  if (server && t.server !== server) return fail("该工具不属于此 MCP 服务", 403);
  const current = userById(ctx.user.id);
  if (!current) return fail("用户不存在", 401);
  if (!canUse(t, current.role)) return fail("当前角色无权使用此工具", 403);
  const validated = validateArgs(t, args);
  return await t.execute({ ...ctx, user: current }, validated);
}
