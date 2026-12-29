import { acquire } from "./limiter";

export type LLMMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: any;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
};
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

export function llmAvailable() {
  return Boolean(process.env.LLM_API_BASE && process.env.LLM_MODEL);
}
function headers() {
  return { "Content-Type": "application/json", Authorization: `Bearer ${process.env.LLM_API_KEY || ""}` };
}
function base() {
  return (process.env.LLM_API_BASE || "").replace(/\/$/, "");
}
function signalFor(timeout: number, external?: AbortSignal) {
  const s = AbortSignal.timeout(timeout);
  return external ? AbortSignal.any([s, external]) : s;
}

export async function complete(
  messages: LLMMessage[],
  opts: { temperature?: number; timeoutMs?: number; maxTokens?: number; signal?: AbortSignal } = {},
): Promise<string> {
  if (!llmAvailable()) throw new Error("尚未配置语言模型");
  let last: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${base()}/chat/completions`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          model: process.env.LLM_MODEL,
          messages,
          temperature: opts.temperature ?? 0.2,
          ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
        }),
        signal: signalFor(opts.timeoutMs ?? 90000, opts.signal),
      });
      if (!res.ok) throw new Error(`模型请求失败（HTTP ${res.status}）`);
      const data = await res.json();
      const text = String(data.choices?.[0]?.message?.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      if (!text) throw new Error("模型返回了空内容");
      return text;
    } catch (e) {
      last = e;
      if (opts.signal?.aborted) throw e;
    }
  }
  throw last instanceof Error ? last : new Error("模型调用失败");
}

export function extractJSON<T = any>(text: string): T {
  const cleaned = text.replace(/```(?:json)?/gi, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {}
  const starts = [cleaned.indexOf("{"), cleaned.indexOf("[")].filter((i) => i >= 0);
  if (!starts.length) throw new Error("模型未返回有效的结构化数据");
  const start = Math.min(...starts);
  const end = Math.max(cleaned.lastIndexOf("}"), cleaned.lastIndexOf("]"));
  return JSON.parse(cleaned.slice(start, end + 1));
}

export async function completeJSON<T = any>(system: string, user: string, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
  const text = await complete(
    [
      { role: "system", content: `${system}\n只输出合法 JSON，不要输出 Markdown 代码块。` },
      { role: "user", content: user },
    ],
    opts,
  );
  return extractJSON<T>(text);
}

export async function streamChat(messages: LLMMessage[], opts: StreamOpts = {}): Promise<StreamResult> {
  const release = await acquire("llm", Number(process.env.LLM_MAX_CONCURRENCY || 24), opts.signal);
  try {
    return await streamChatNow(messages, opts);
  } finally {
    release();
  }
}

type StreamOpts = NonNullable<Parameters<typeof streamChatNow>[1]>;
type StreamResult = Awaited<ReturnType<typeof streamChatNow>>;

async function streamChatNow(
  messages: LLMMessage[],
  opts: {
    tools?: any[];
    signal?: AbortSignal;
    temperature?: number;
    onText?: (delta: string) => void;
    onReasoning?: (delta: string) => void;
  } = {},
): Promise<{ content: string; reasoning: string; toolCalls: ToolCall[]; usage?: any; finishReason?: string }> {
  if (!llmAvailable()) throw new Error("尚未配置语言模型");
  const res = await fetch(`${base()}/chat/completions`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      model: process.env.LLM_MODEL,
      messages,
      stream: true,
      temperature: opts.temperature ?? 0.3,
      ...(opts.tools?.length ? { tools: opts.tools, tool_choice: "auto" } : {}),
    }),
    signal: signalFor(180000, opts.signal),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`模型请求失败（HTTP ${res.status}）${detail ? "：" + detail.slice(0, 200) : ""}`);
  }
  if (!res.body) throw new Error("模型没有返回数据流");

  let content = "";
  let reasoning = "";
  let usage: any;
  let finishReason: string | undefined;
  const calls = new Map<number, ToolCall>();
  let inThink = false;
  let pending = "";

  const emitText = (s: string) => {
    if (!s) return;
    content += s;
    opts.onText?.(s);
  };
  const emitReason = (s: string) => {
    if (!s) return;
    reasoning += s;
    opts.onReasoning?.(s);
  };
  // Support models that inline <think> tags in content.
  const feed = (delta: string, final = false) => {
    pending += delta;
    while (pending) {
      const tag = inThink ? "</think>" : "<think>";
      const idx = pending.indexOf(tag);
      if (idx >= 0) {
        (inThink ? emitReason : emitText)(pending.slice(0, idx));
        pending = pending.slice(idx + tag.length);
        inThink = !inThink;
        continue;
      }
      let keep = 0;
      if (!final) {
        for (let n = Math.min(tag.length - 1, pending.length); n > 0; n--) {
          if (pending.endsWith(tag.slice(0, n))) {
            keep = n;
            break;
          }
        }
      }
      (inThink ? emitReason : emitText)(pending.slice(0, pending.length - keep));
      pending = pending.slice(pending.length - keep);
      break;
    }
  };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const line = (raw: string) => {
    const l = raw.trim();
    if (!l.startsWith("data:")) return;
    const payload = l.slice(5).trim();
    if (!payload || payload === "[DONE]") return;
    let data: any;
    try {
      data = JSON.parse(payload);
    } catch {
      return;
    }
    if (data.error) throw new Error(data.error.message || "模型流式输出失败");
    if (data.usage) usage = data.usage;
    const choice = data.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const d = choice.delta || choice.message || {};
    if (d.reasoning_content || d.reasoning) emitReason(String(d.reasoning_content || d.reasoning));
    if (d.content) feed(String(d.content));
    if (Array.isArray(d.tool_calls)) {
      d.tool_calls.forEach((tc: any, i: number) => {
        const index = typeof tc.index === "number" ? tc.index : i;
        let call = calls.get(index);
        if (!call) {
          call = { id: tc.id || `call_${Date.now()}_${index}`, type: "function", function: { name: "", arguments: "" } };
          calls.set(index, call);
        }
        if (tc.id) call.id = tc.id;
        if (tc.function?.name) call.function.name += tc.function.name;
        if (tc.function?.arguments) call.function.arguments += tc.function.arguments;
      });
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        line(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 1);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) line(buffer);
    feed("", true);
  } finally {
    reader.releaseLock();
  }
  return {
    content,
    reasoning,
    toolCalls: [...calls.entries()].sort((a, b) => a[0] - b[0]).map((x) => x[1]),
    usage,
    finishReason,
  };
}

export function embeddingsAvailable() {
  return Boolean(process.env.EMBEDDING_API_BASE && process.env.EMBEDDING_MODEL);
}
export async function embed(texts: string[], signal?: AbortSignal): Promise<number[][]> {
  if (!embeddingsAvailable()) throw new Error("尚未配置向量模型");
  const res = await fetch(`${process.env.EMBEDDING_API_BASE!.replace(/\/$/, "")}/embeddings`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.EMBEDDING_API_KEY || process.env.LLM_API_KEY || ""}`,
    },
    body: JSON.stringify({ model: process.env.EMBEDDING_MODEL, input: texts }),
    signal: signalFor(30000, signal),
  });
  if (!res.ok) throw new Error(`向量模型请求失败（HTTP ${res.status}）`);
  const data = await res.json();
  return (data.data || []).sort((a: any, b: any) => a.index - b.index).map((d: any) => d.embedding as number[]);
}
