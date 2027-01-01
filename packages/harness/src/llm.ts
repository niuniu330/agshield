/**
 * OpenAI Chat Completions 流式适配器（票 08：唯一适配面，自实现、零 SDK 依赖）。
 * 职责：把 AgentMessage → wire 格式，POST {baseUrl}/chat/completions 并解析 SSE，
 * 产出 StreamEvent 流；失败折叠为 stopReason=error 的最终消息（契约：不 throw）。
 */
import type {
  AgentMessage,
  AssistantMessage,
  AgentTool,
  Model,
  StreamEvent,
  StreamFn,
  ToolResultMessage,
} from "./types.js";

const IDLE_TIMEOUT_MS = 120_000;

type WireMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | Array<Record<string, unknown>> }
  | { role: "assistant"; content: string | null; tool_calls?: Array<Record<string, unknown>> }
  | { role: "tool"; tool_call_id: string; content: string };

/** AgentMessage → OpenAI wire 消息。图像内容走 data URI；工具结果里的图像降级为跟随的 user 消息。 */
export function toWireMessages(systemPrompt: string, messages: AgentMessage[]): WireMessage[] {
  const out: WireMessage[] = [];
  if (systemPrompt.trim().length > 0) {
    out.push({ role: "system", content: systemPrompt });
  }
  for (const m of messages) {
    if (m.role === "system") {
      out.push({ role: "system", content: m.content });
    } else if (m.role === "user") {
      const parts: Array<Record<string, unknown>> = [];
      for (const c of m.content) {
        if (c.type === "text") parts.push({ type: "text", text: c.text });
        else parts.push({ type: "image_url", image_url: { url: `data:${c.mimeType};base64,${c.data}` } });
      }
      out.push({ role: "user", content: parts.length === 1 && parts[0] && (parts[0] as { type: string }).type === "text" ? (parts[0] as { text: string }).text : parts });
    } else if (m.role === "assistant") {
      let text = "";
      for (const c of m.content) {
        if (c.type === "text") text += c.text;
      }
      const toolCalls = m.content
        .filter((c) => c.type === "toolCall")
        .map((c) => ({
          type: "function",
          id: c.id,
          function: { name: c.name, arguments: JSON.stringify(c.arguments) },
        }));
      const wire: { role: "assistant"; content: string | null; tool_calls?: Array<Record<string, unknown>> } = {
        role: "assistant",
        content: text.length > 0 ? text : null,
      };
      if (toolCalls.length > 0) wire.tool_calls = toolCalls;
      out.push(wire);
    } else {
      const tr = m as ToolResultMessage;
      const text = tr.content
        .filter((c) => c.type === "text")
        .map((c) => (c.type === "text" ? c.text : ""))
        .join("\n");
      out.push({ role: "tool", tool_call_id: tr.toolCallId, content: text || "(空结果)" });
      // 图像型工具结果（摄像头快照）→ 跟随一条 user 消息（Chat Completions 的 tool 消息只收文本）
      const images = tr.content.filter((c) => c.type === "image");
      if (images.length > 0) {
        out.push({
          role: "user",
          content: images.map((c) =>
            c.type === "image" ? { type: "image_url", image_url: { url: `data:${c.mimeType};base64,${c.data}` } } : { type: "text", text: "" },
          ),
        });
      }
    }
  }
  return out;
}

function toolDeclarations(tools: AgentTool[]): Array<Record<string, unknown>> {
  return tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

export function createOpenAiCompletionsStreamFn(): StreamFn {
  return (model, context, options) => streamOpenAiCompletions(model, context, options);
}

async function* streamOpenAiCompletions(
  model: Model,
  context: { systemPrompt: string; messages: AgentMessage[]; tools: AgentTool[] },
  options: { signal?: AbortSignal },
): AsyncGenerator<StreamEvent> {
  const { signal } = options;
  yield { type: "start" };

  const partial: AssistantMessage = { role: "assistant", content: [], timestamp: Date.now() };
  // 正文/思考流按块累积进 partial.content：done 的 message 会原样进入下一轮上下文。
  // 连续 delta 合并到同一个块，避免每 token 一个 content 元素。
  let thinkingBlock: Extract<AssistantMessage["content"][number], { type: "thinking" }> | null = null;
  let textBlock: Extract<AssistantMessage["content"][number], { type: "text" }> | null = null;
  // 工具调用增量按 index 累计
  const tcAcc = new Map<number, { id: string; name: string; args: string; emitted: boolean }>();

  const body: Record<string, unknown> = {
    model: model.id,
    messages: toWireMessages(context.systemPrompt, context.messages),
    stream: true,
    stream_options: { include_usage: true },
  };
  if (context.tools.length > 0) {
    body.tools = toolDeclarations(context.tools);
    body.tool_choice = "auto";
  }
  if (typeof model.temperature === "number") body.temperature = model.temperature;
  if (model.maxOutputTokens > 0) body.max_tokens = model.maxOutputTokens;
  // 思考档位 → reasoning_effort（OpenAI Chat Completions 兼容参数；不支持的端点会忽略）
  if (model.reasoningEffort) body.reasoning_effort = model.reasoningEffort;

  let includeUsage = true;

  // 空闲超时：每收到一个 chunk 重置
  const idle = new AbortController();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => idle.abort(new Error("响应空闲超时")), IDLE_TIMEOUT_MS);
  };
  const onExternalAbort = () => idle.abort(signal?.reason ?? new Error("aborted"));
  signal?.addEventListener("abort", onExternalAbort, { once: true });

  try {
    let res = await doFetch(model, body, idle.signal);
    // 少数兼容端点不支持 stream_options —— 摘掉重试一次
    if (res.status === 400 && includeUsage) {
      const text = await res.text();
      if (/stream_options/i.test(text)) {
        includeUsage = false;
        delete (body as { stream_options?: unknown }).stream_options;
        res = await doFetch(model, body, idle.signal);
      } else {
        yield* finishWithError(partial, await errorMessageFrom(res.status, text, signal));
        return;
      }
    }
    if (!res.ok) {
      yield* finishWithError(partial, await errorMessageFrom(res.status, await res.text(), signal));
      return;
    }
    if (!res.body) {
      yield* finishWithError(partial, "模型响应为空");
      return;
    }

    resetIdle();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let finishReason: string | null = null;
    let usage: { promptTokens: number; completionTokens: number } | undefined;

    while (true) {
      const { done, value } = await reader.read();
      if (!done) resetIdle();
      // 有些兼容端点在最后一个 data 帧后直接关流，仍要消费缓冲区。
      buf += done ? decoder.decode() + "\n" : decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;
        let chunk: Record<string, unknown>;
        try {
          chunk = JSON.parse(payload) as Record<string, unknown>;
        } catch {
          continue;
        }
        const errObj = chunk.error as { message?: string } | undefined;
        if (errObj?.message) {
          yield* finishWithError(partial, String(errObj.message));
          return;
        }
        const usageObj = chunk.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
        if (usageObj) {
          usage = { promptTokens: usageObj.prompt_tokens ?? 0, completionTokens: usageObj.completion_tokens ?? 0 };
        }
        const choices = (chunk.choices as Array<Record<string, unknown>> | undefined) ?? [];
        const choice = choices[0];
        if (!choice) continue;
        const delta = choice.delta as Record<string, unknown> | undefined;
        if (delta) {
          const reasoning = (delta.reasoning_content ?? delta.reasoning) as string | undefined;
          if (typeof reasoning === "string" && reasoning.length > 0) {
            if (!thinkingBlock) {
              thinkingBlock = { type: "thinking", thinking: "" };
              partial.content.push(thinkingBlock);
            }
            thinkingBlock.thinking += reasoning;
            yield { type: "thinking_delta", thinking: reasoning };
          }
          const content = delta.content as string | undefined;
          if (typeof content === "string" && content.length > 0) {
            if (!textBlock) {
              textBlock = { type: "text", text: "" };
              partial.content.push(textBlock);
            }
            textBlock.text += content;
            yield { type: "text_delta", text: content };
          }
          const toolCalls = delta.tool_calls as Array<Record<string, unknown>> | undefined;
          if (Array.isArray(toolCalls)) {
            for (const t of toolCalls) {
              const index = (t.index as number | undefined) ?? 0;
              let acc = tcAcc.get(index);
              if (!acc) {
                acc = { id: (t.id as string | undefined) ?? `call_${index}`, name: "", args: "", emitted: false };
                tcAcc.set(index, acc);
              }
              const fn = t.function as { name?: string; arguments?: string } | undefined;
              if (fn?.name && !acc.name) {
                acc.name = fn.name;
              }
              if (t.id && !acc.emitted) {
                acc.id = t.id as string;
              }
              if (acc.name && !acc.emitted) {
                acc.emitted = true;
                yield { type: "toolcall_start", id: acc.id, name: acc.name };
              }
              if (typeof fn?.arguments === "string" && fn.arguments.length > 0) {
                acc.args += fn.arguments;
                yield { type: "toolcall_delta", id: acc.id, argsPartial: fn.arguments };
              }
            }
          }
        }
        const fr = choice.finish_reason as string | null | undefined;
        if (typeof fr === "string" && fr.length > 0) finishReason = fr;
      }
      if (done) break;
    }

    // 关闭残留的工具调用块
    for (const [, acc] of tcAcc) {
      if (acc.emitted) yield { type: "toolcall_end", id: acc.id };
      const args = parseArgs(acc.args);
      if (acc.emitted) {
        partial.content.push({ type: "toolCall", id: acc.id, name: acc.name, arguments: args });
      }
    }

    const stopReason = mapFinishReason(finishReason, signal?.aborted === true);
    const message: AssistantMessage = { ...partial, stopReason, usage };
    if (signal?.aborted) message.errorMessage = "已取消";
    yield { type: "done", message };
  } catch (err) {
    const aborted = signal?.aborted === true;
    const message: AssistantMessage = {
      ...partial,
      stopReason: aborted ? "aborted" : "error",
      errorMessage: err instanceof Error ? err.message : String(err),
    };
    yield { type: "done", message };
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    signal?.removeEventListener("abort", onExternalAbort);
  }
}

async function doFetch(model: Model, body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
  const url = `${model.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (model.apiKey) headers.authorization = `Bearer ${model.apiKey}`;
  return fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal });
}

function mapFinishReason(fr: string | null, aborted: boolean): AssistantMessage["stopReason"] {
  if (aborted) return "aborted";
  if (fr === "tool_calls" || fr === "function_call") return "toolUse";
  if (fr === "length") return "length";
  if (fr === null || fr === undefined) return "stop";
  return "stop";
}

function parseArgs(raw: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    // 截断/坏 JSON：返回空参，工具会校验失败并回错误结果
    return {};
  }
}

async function errorMessageFrom(status: number, text: string, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) return "已取消";
  let message = text;
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string; code?: string } };
    message = parsed.error?.message ?? parsed.error?.code ?? text;
  } catch {
    /* 原文即可 */
  }
  if (status === 401) return `认证失败（401）：请检查 API 密钥。${message}`;
  if (status === 429) return `请求过于频繁（429）：请稍后重试。${message}`;
  if (/context length|maximum context|context_length_exceeded/i.test(`${status} ${message}`)) {
    return `context_length_exceeded: 本会话已超出模型上下文窗口，请新开会话（历史已完整保存）。原始报错：${message}`;
  }
  return `模型请求失败（HTTP ${status}）：${message}`;
}

/** 把错误折叠成 done 事件（契约：适配层不 throw）。 */
async function* finishWithError(partial: AssistantMessage, message: string): AsyncGenerator<StreamEvent> {
  const final: AssistantMessage = { ...partial, stopReason: "error", errorMessage: message };
  yield { type: "done", message: final };
}
