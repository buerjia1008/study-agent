import type { User } from "@/lib/core/access";

export type EventStatus = "running" | "done" | "error" | "waiting" | "cancelled";
export type AgentEvent = {
  id: string;
  type:
    | "start" | "reasoning" | "text" | "tool" | "plan" | "agent"
    | "citation" | "artifact" | "cards" | "suggestions" | "browser" | "form" | "approval"
    | "status" | "error" | "done";
  delta?: string;
  content?: string;
  status?: EventStatus;
  title?: string;
  parent_id?: string;
  data?: any;
  time?: number;
};

export type Citation = {
  index: number;
  chunk_id: string;
  file_id?: string;
  title: string;
  loc: string;
  page?: number;
  text: string;
  url?: string;
  course_name?: string;
};

export type FormField = {
  name: string;
  label: string;
  type: "select" | "multiselect" | "number" | "text" | "date";
  options?: { label: string; value: string }[];
  required?: boolean;
  default?: any;
  min?: number;
  max?: number;
};

export type Schema = {
  type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  description?: string;
  enum?: (string | number)[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
};

export type ServerName = "academic" | "smart-tools" | "management";

export type ToolContext = {
  user: User;
  courseId: string | null;
  signal: AbortSignal;
  parentId?: string;
  external?: boolean;
  emit: (event: Omit<AgentEvent, "id"> & { id?: string }) => string;
  cite: (c: Omit<Citation, "index">) => number;
  form: (title: string, fields: FormField[], description?: string) => Promise<Record<string, any>>;
  approve: (title: string, description: string, details?: any) => Promise<boolean>;
  quizParams?: () => Promise<QuizParams>;
  onUsage?: (usage: any) => void;
  rememberQuiz?: (p: QuizParams) => void;
};

export type QuizParams = {
  course_id?: string;
  count?: number;
  difficulty?: number;
  types?: string[];
  chapter?: string;
  topic?: string;
  kind?: string;
  source?: string;
  any_difficulty?: boolean;
  any_count?: boolean;
};

export type ToolDef = {
  name: string;
  title: string;
  description: string;
  server: ServerName;
  properties: Record<string, Schema>;
  required?: string[];
  staff?: boolean;
  student?: boolean;
  admin?: boolean;
  write?: boolean;
  execute: (ctx: ToolContext, args: Record<string, any>) => Promise<any> | any;
};

export class InteractionCancelled extends Error {
  constructor(message = "用户取消了此次操作") {
    super(message);
    this.name = "InteractionCancelled";
  }
}
