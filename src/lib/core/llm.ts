import { AsyncLocalStorage } from "node:async_hooks";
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

/** Ambient context for model calls made deep inside tools and platform services. */
export type LLMScope = { userId?: string; signal?: AbortSignal; onUsage?: (usage: any) => void };
const g = globalThis as unknown as { __llmScope?: AsyncLocalStorage<LLMScope>; __llmTotals?: Record<string, number> };
const scopes = (g.__llmScope ||= new AsyncLocalStorage<LLMScope>());
const totals = (g.__llmTotals ||= { calls: 0, retries: 0, failures: 0, prompt_tokens: 0, completion_tokens: 0 });

export function withLLMScope<T>(scope: LLMScope, fn: () => T): T {
  const outer = scopes.getStore();
  return scopes.run(outer ? { ...outer, ...scope, onUsage: scope.onUsage || outer.onUsage } : scope, fn);
}
export function checkCancelled() {
  scopes.getStore()?.signal?.throwIfAborted();
}
/** Process-wide totals of non-streaming calls. */
export const llmTotals = () => ({ ...totals });

function mergedSignal(a?: AbortSignal, b?: AbortSignal) {
  return a && b && a !== b ? AbortSignal.any([a, b]) : a || b;
}
export function isTransient(e: any): boolean {
  if (!e || e.busy || e.name === "TimeoutError" || e.name === "AbortError") return false;
  const msg = `${e.message || e} ${e.cause?.code || ""} ${e.cause?.message || ""}`;
  const status = Number(msg.match(/HTTP (\d{3})/)?.[1] || 0);
  if (status) return [408, 425, 429, 500, 502, 503, 504].includes(status);
  return /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|UND_ERR|socket|network|terminated/i.test(msg);
}
function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => { clearTimeout(timer); reject(signal!.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/** Take the user's share first, so one user cannot fill the shared queue. */
async function acquireAux(userId: string | undefined, signal?: AbortSignal) {
  const mine = userId
    ? await acquire(`llm:user:${userId}`, Number(process.env.LLM_USER_CONCURRENCY || 4), signal, 16)
    : () => {};
  try {
    const shared = await acquire("llm", Number(process.env.LLM_MAX_CONCURRENCY || 24), signal, Number(process.env.LLM_MAX_QUEUE || 200));
    return () => { shared(); mine(); };
  } catch (e) {
    mine();
    throw e;
  }
}

export async function complete(
  messages: LLMMessage[],
  opts: { temperature?: number; timeoutMs?: number; maxTokens?: number; signal?: AbortSignal; retries?: number } = {},
): Promise<string> {
  if (!llmAvailable()) throw new Error("尚未配置语言模型");
  const scope = scopes.getStore();
  const signal = mergedSignal(opts.signal, scope?.signal);
  const body = JSON.stringify({
    model: process.env.LLM_MODEL,
    messages,
    temperature: opts.temperature ?? 0.2,
    ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
  });
  const retries = opts.retries ?? 1;
  for (let attempt = 0; ; attempt++) {
    const release = await acquireAux(scope?.userId, signal);
    let wait = 0;
    try {
      signal?.throwIfAborted();
      const res = await fetch(`${base()}/chat/completions`, {
        method: "POST", headers: headers(), body, signal: signalFor(opts.timeoutMs ?? 90000, signal),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        wait = Math.min(5000, (Number(res.headers?.get?.("retry-after")) || 0) * 1000);
        throw new Error(`模型请求失败（HTTP ${res.status}）`);
      }
      const data = await res.json();
      totals.calls++;
      totals.prompt_tokens += Number(data.usage?.prompt_tokens || 0);
      totals.completion_tokens += Number(data.usage?.completion_tokens || 0);
      scope?.onUsage?.(data.usage || {});
      const text = String(data.choices?.[0]?.message?.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      if (!text) throw new Error("模型返回了空内容");
      // A response that races with cancellation must not lead to a write.
      signal?.throwIfAborted();
      return text;
    } catch (e) {
      if (signal?.aborted || attempt >= retries || !isTransient(e)) {
        totals.failures++;
        throw e instanceof Error ? e : new Error("模型调用失败");
      }
    } finally {
      release(); // never hold a slot while backing off
    }
    totals.retries++;
    const backoff = Number(process.env.LLM_RETRY_MS ?? 600) * 2 ** attempt;
    await sleep(Math.max(wait, backoff * (1 + Math.random() * 0.5)), signal);
  }
}

/** Index just past the JSON value opening at `start`, honouring brackets inside strings. */
function valueEnd(s: string, start: number): number {
  let depth = 0, inString = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth++;
    else if ((ch === "}" || ch === "]") && --depth === 0) return i + 1;
  }
  return -1;
}
/** Repair common slips without touching valid content: raw control characters in strings, trailing commas. */
function repairJSON(s: string): string {
  let out = "", inString = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (ch === "\\") { out += ch + (s[++i] ?? ""); continue; }
      if (ch === '"') inString = false;
      out += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : ch === "\t" ? "\\t" : ch;
      continue;
    }
    if (ch === '"') inString = true;
    if (ch === "," && /^\s*[}\]]/.test(s.slice(i + 1, i + 40))) continue;
    out += ch;
  }
  return out;
}
const tryParse = (s: string): { v: any } | null => {
  try { return { v: JSON.parse(s) }; } catch {}
  try { return { v: JSON.parse(repairJSON(s)) }; } catch { return null; }
};

export function extractJSON<T = any>(text: string): T {
  const s = String(text).trim();
  const whole = /^[{\[]/.test(s) ? tryParse(s) : null;
  if (whole) return whole.v;
  // Fences and prose around the value are skipped; the same characters inside strings are preserved.
  let fallback: { v: any } | null = null;
  let tried = 0;
  for (let i = 0; i < s.length && tried < 20; i++) {
    if (s[i] !== "{" && s[i] !== "[") continue;
    const next = s.slice(i + 1).match(/^\s*(.)/)?.[1] || "";
    if (s[i] === "{" ? !'"}'.includes(next || "x") : !/[{\[\d"\]-]/.test(next)) continue;
    tried++;
    const end = valueEnd(s, i);
    if (end < 0) continue;
    const parsed = tryParse(s.slice(i, end));
    if (!parsed) continue;
    // Citation-like "[1]" in the preamble should not hide the real payload.
    if (Array.isArray(parsed.v) && parsed.v.every((x: any) => typeof x === "number")) { fallback ||= parsed; i = end - 1; continue; }
    return parsed.v;
  }
  if (fallback) return fallback.v;
  throw new Error("模型未返回有效的结构化数据");
}

export async function completeJSON<T = any>(system: string, user: string, opts: { timeoutMs?: number; signal?: AbortSignal; retries?: number } = {}): Promise<T> {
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
