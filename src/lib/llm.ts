export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type LlmResult = {
  ok: boolean;
  text: string;
  error?: string;
  latencyMs: number;
};

function configured(): boolean {
  return Boolean(process.env.LLM_API_BASE && process.env.LLM_API_KEY && process.env.LLM_MODEL);
}

export function llmAvailable(): boolean {
  return configured();
}

export async function chatComplete(
  messages: ChatMessage[],
  opts: { timeoutMs?: number; temperature?: number } = {},
): Promise<LlmResult> {
  const started = Date.now();
  if (!configured()) {
    return { ok: false, text: "", error: "LLM 未配置", latencyMs: 0 };
  }
  const timeoutMs = opts.timeoutMs ?? 25000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const base = process.env.LLM_API_BASE!.replace(/\/$/, "");
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.LLM_API_KEY}`,
      },
      body: JSON.stringify({
        model: process.env.LLM_MODEL,
        temperature: opts.temperature ?? 0.2,
        messages,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, text: "", error: `LLM HTTP ${res.status}`, latencyMs: Date.now() - started };
    }
    const data = (await res.json()) as {
      choices?: { message?: { content?: string; reasoning_content?: string } }[];
    };
    const text = data.choices?.[0]?.message?.content?.trim() || "";
    if (!text) return { ok: false, text: "", error: "LLM 返回空内容", latencyMs: Date.now() - started };
    return { ok: true, text, latencyMs: Date.now() - started };
  } catch (err) {
    const message = err instanceof Error ? err.message : "LLM 调用失败";
    return { ok: false, text: "", error: message, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}
