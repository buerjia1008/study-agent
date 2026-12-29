import fs from "node:fs";
import path from "node:path";
import { fail } from "@/lib/core/db";
import { managementTool } from "./management";
import { S } from "./schema";

export type Skill = {
  name: string;
  title: string;
  description: string;
  roles: string[];
  content: string;
};

// Skill files change only with deployments or edits; a short cache avoids disk reads on every turn.
let cache: { root: string; at: number; skills: Skill[] } | undefined;
export function listSkills(role: string): Skill[] {
  const root = path.join(process.cwd(), "skills");
  const ttl = 30000;
  if (!cache || cache.root !== root || Date.now() - cache.at >= ttl) cache = { root, at: Date.now(), skills: readSkills(root) };
  return cache.skills.filter((s) => s.roles.includes(role));
}

function readSkills(root: string): Skill[] {
  if (!fs.existsSync(root)) return [];
  const out: Skill[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(root, entry.name, "SKILL.md");
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
    if (!m) continue;
    const meta: Record<string, string> = {};
    for (const line of m[1].split(/\r?\n/)) {
      const i = line.indexOf(":");
      if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    const roles = (meta.roles || "").split(",").map((s) => s.trim()).filter(Boolean);
    out.push({
      name: meta.name || entry.name,
      title: meta.title || entry.name,
      description: meta.description || "",
      roles,
      content: m[2].trim(),
    });
  }
  return out;
}

export function skillContext(role: string, inline: string[] = []): string {
  const skills = listSkills(role).filter((s) => !inline.includes(s.name));
  if (!skills.length) return "";
  return "当前角色可用的业务技能（处理相关任务前，先调用 load_skill 读取流程）：\n" +
    skills.map((s) => `- ${s.name}：${s.title}。${s.description}`).join("\n");
}

export const skillTools = [
  managementTool("load_skill", "读取业务技能", "读取当前角色可用的业务流程说明。省略 skill 时列出全部可用技能。", {
    skill: S("技能名称，来自系统提示中的技能列表"),
  }, [], (ctx, a) => {
    const skills = listSkills(ctx.user.role);
    if (!a.skill) return skills.map(({ content: _content, roles: _roles, ...s }) => s);
    const skill = skills.find((s) => s.name === a.skill || s.title === a.skill);
    if (!skill) return fail("该技能不存在或当前角色无权使用", 403);
    return { name: skill.name, title: skill.title, instructions: skill.content };
  }),
];
