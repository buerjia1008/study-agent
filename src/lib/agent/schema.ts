import { fail } from "@/lib/core/db";
import type { Schema, ToolDef } from "./types";

export const S = (description: string, values?: string[]): Schema => ({
  type: "string", description, ...(values ? { enum: values } : {}),
});
export const N = (description: string, minimum?: number, maximum?: number): Schema => ({
  type: "number", description,
  ...(minimum !== undefined ? { minimum } : {}),
  ...(maximum !== undefined ? { maximum } : {}),
});
export const I = (description: string, minimum?: number, maximum?: number): Schema => ({
  ...N(description, minimum, maximum), type: "integer",
});
export const B = (description: string): Schema => ({ type: "boolean", description });
export const A = (items: Schema, description: string, maxItems = 100): Schema => ({
  type: "array", items, description, maxItems,
});
export const O = (properties: Record<string, Schema>, description = "", required: string[] = []): Schema => ({
  type: "object", properties, description, ...(required.length ? { required } : {}),
});
export const MAP = (description: string): Schema => ({
  type: "object", description, additionalProperties: { type: "string" },
});

export function inputSchema(t: ToolDef) {
  return {
    type: "object" as const,
    properties: t.properties,
    required: t.required || [],
    additionalProperties: false,
  };
}

function validate(v: any, s: Schema, path: string, depth = 0): any {
  if (depth > 12) return fail(`参数 ${path} 嵌套过深`);
  let value = v;
  switch (s.type) {
    case "string":
      if (typeof value === "number" || typeof value === "boolean") value = String(value);
      if (typeof value !== "string") return fail(`参数 ${path} 必须是文本`);
      if (value.length > 100000) return fail(`参数 ${path} 过长`);
      break;
    case "integer":
    case "number":
      if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) value = Number(value);
      if (typeof value !== "number" || !Number.isFinite(value)) return fail(`参数 ${path} 必须是数字`);
      if (s.type === "integer" && !Number.isInteger(value)) return fail(`参数 ${path} 必须是整数`);
      if (s.minimum !== undefined && value < s.minimum) return fail(`参数 ${path} 不能小于 ${s.minimum}`);
      if (s.maximum !== undefined && value > s.maximum) return fail(`参数 ${path} 不能大于 ${s.maximum}`);
      break;
    case "boolean":
      if (value === "true") value = true;
      if (value === "false") value = false;
      if (typeof value !== "boolean") return fail(`参数 ${path} 必须是布尔值`);
      break;
    case "array":
      if (typeof value === "string") {
        try {
          const parsed = JSON.parse(value);
          if (Array.isArray(parsed)) value = parsed;
        } catch {}
      }
      if (!Array.isArray(value)) return fail(`参数 ${path} 必须是数组`);
      if (s.maxItems !== undefined && value.length > s.maxItems) return fail(`参数 ${path} 最多包含 ${s.maxItems} 项`);
      if (s.minItems !== undefined && value.length < s.minItems) return fail(`参数 ${path} 至少包含 ${s.minItems} 项`);
      value = value.map((x: any, i: number) => validate(x, s.items || { type: "string" }, `${path}[${i}]`, depth + 1));
      break;
    case "object":
      if (typeof value === "string") {
        try {
          const parsed = JSON.parse(value);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) value = parsed;
        } catch {}
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) return fail(`参数 ${path} 必须是对象`);
      {
        const out: Record<string, any> = {};
        for (const k of s.required || []) {
          if (value[k] === undefined || value[k] === null || value[k] === "") return fail(`缺少参数 ${path ? path + "." : ""}${k}`);
        }
        for (const [k, x] of Object.entries(value)) {
          if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
          if (x === null || x === undefined) continue;
          if (s.properties && Object.prototype.hasOwnProperty.call(s.properties, k)) {
            out[k] = validate(x, s.properties[k], path ? `${path}.${k}` : k, depth + 1);
          } else if (s.additionalProperties && typeof s.additionalProperties === "object") {
            out[k] = validate(x, s.additionalProperties, `${path}.${k}`, depth + 1);
          } else if (s.additionalProperties === true) {
            out[k] = x;
          } else {
            return fail(`未知参数 ${path ? path + "." : ""}${k}`);
          }
        }
        value = out;
      }
      break;
  }
  if (s.enum && !s.enum.includes(value)) return fail(`参数 ${path} 必须是以下值之一：${s.enum.join("、")}`);
  return value;
}

export function validateArgs(t: ToolDef, args: any): Record<string, any> {
  return validate(args ?? {}, { type: "object", properties: t.properties, required: t.required || [] }, "");
}

export function canUse(t: ToolDef, role: string) {
  if (t.staff && role !== "teacher" && role !== "admin") return false;
  if (t.student && role !== "student") return false;
  if (t.admin && role !== "admin") return false;
  return true;
}
