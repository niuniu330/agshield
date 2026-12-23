/**
 * agent 循环：模型驱动 `while (有工具调用)`（票 06）。
 * 参照 pi agent-loop.ts:111-953 的语义重写：steering / follow-up 队列、
 * 工具批（默认并行）、before/afterToolCall 钩子、abort、maxTurns 封顶。
 */
import type {
  AfterToolCallContext,
  AfterToolCallResult,
  AgentContext,
  AgentEvent,
  AgentEventSink,
  AgentLoopConfig,
  AgentMessage,
  AgentTool,
  AgentToolResult,
  AssistantMessage,
  BeforeToolCallContext,
  StreamFn,
  ToolCallBlock,
  ToolResultMessage,
} from "./types.js";
import { PushStream } from "./push-stream.js";

const DEFAULT_MAX_TURNS = 32;

export interface LoopResult {
  newMessages: AgentMessage[];
  stopReason: "end" | "aborted" | "error" | "maxTurns";
}

/** 启动一次 run：prompt 消息加入上下文并发出事件；返回事件流与结果。 */
export function agentLoop(
  prompts: AgentMessage[],
  context: AgentContext,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  streamFn: StreamFn,
): { stream: AsyncIterable<AgentEvent>; result: Promise<LoopResult> } {
  const stream = new PushStream<AgentEvent>();
  const result = runLoop(prompts, context, config, signal, streamFn, (e) => {
    stream.push(e);
  }).then(
    (r) => {
      stream.end();
      return r;
    },
    (err) => {
      stream.fail(err);
      throw err;
    },
  );
  return { stream, result };
}

async function runLoop(
  prompts: AgentMessage[],
  context: AgentContext,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  streamFn: StreamFn,
  emit: AgentEventSink,
): Promise<LoopResult> {
  const messages = [...context.messages, ...prompts];
  const ctx: AgentContext = { ...context, messages };
  const newMessages: AgentMessage[] = [...prompts];
  const maxTurns = config.maxTurns ?? DEFAULT_MAX_TURNS;
  let stopReason: LoopResult["stopReason"] = "end";

  await emit({ type: "agent_start" });

  // 等待期间输入的 steering 消息先进队列
  let pending: AgentMessage[] = [...((await config.getSteeringMessages?.()) ?? [])];
  let turnCount = 0;

  // 外层：agent 停下来时看有没有 follow-up
  outer: while (true) {
    let hasToolCalls = true;

    // 内层：处理工具调用与 steering
    while (hasToolCalls || pending.length > 0) {
      for (const m of pending) {
        ctx.messages.push(m);
        newMessages.push(m);
        await emit({ type: "message_start", message: m });
        await emit({ type: "message_end", message: m });
      }
      pending = [];

      turnCount += 1;
      await emit({ type: "turn_start" });

      const final = await streamAssistant(ctx, config, signal, emit, streamFn);
      newMessages.push(final);

      if (final.stopReason === "error" || final.stopReason === "aborted") {
        stopReason = final.stopReason === "aborted" ? "aborted" : "error";
        await emit({ type: "turn_end", message: final, toolResults: [] });
        break outer;
      }

      const toolCalls = final.content.filter((c): c is ToolCallBlock => c.type === "toolCall");
      const toolResults: ToolResultMessage[] = [];
      let batchTerminate = false;

      if (toolCalls.length > 0 && turnCount > maxTurns) {
        // maxTurns 封顶：不执行，逐个回错误结果（模型能看到原因），run 结束。
        for (const tc of toolCalls) {
          const msg = await failToolCall(tc, emit, `已达单轮工具调用轮次上限（${maxTurns} 轮），停止执行。请直接给出结论。`);
          toolResults.push(msg);
          newMessages.push(msg);
          ctx.messages.push(msg);
        }
        stopReason = "maxTurns";
        await emit({ type: "turn_end", message: final, toolResults });
        break outer;
      }

      if (toolCalls.length > 0) {
        const batch =
          final.stopReason === "length"
            ? await failTruncatedToolCalls(toolCalls, emit)
            : await executeToolBatch(ctx, final, toolCalls, config, signal, emit);
        batchTerminate = batch.terminate;
        for (const r of batch.messages) {
          toolResults.push(r);
          newMessages.push(r);
          ctx.messages.push(r);
        }
      }

      await emit({ type: "turn_end", message: final, toolResults });

      hasToolCalls = toolCalls.length > 0 && !batchTerminate;
      // 准备下一轮前取 steering（用户在工具执行期间输入的话）
      if (pending.length === 0) {
        pending = [...((await config.getSteeringMessages?.()) ?? [])];
      }
    }

    // agent 停下来了：看 follow-up
    const followUps = [...((await config.getFollowUpMessages?.()) ?? [])];
    if (followUps.length > 0) {
      pending = followUps;
      continue outer;
    }
    break outer;
  }

  await emit({ type: "agent_end", messages: newMessages });
  return { newMessages, stopReason };
}

/** 流式取一条 assistant 消息；永不 throw（错误折叠为 stopReason=error 的消息）。 */
async function streamAssistant(
  ctx: AgentContext,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: AgentEventSink,
  streamFn: StreamFn,
): Promise<AssistantMessage> {
  let messages = ctx.messages;
  if (config.transformContext) {
    try {
      messages = await config.transformContext(messages, signal);
    } catch {
      // 契约：transformContext 不抛错；万一抛了按原上下文继续
      messages = ctx.messages;
    }
  }
  const converted = config.convertToLlm ? config.convertToLlm(messages) : messages;

  const assistantStart = (): AssistantMessage => ({
    role: "assistant",
    content: [],
    timestamp: Date.now(),
  });
  let partial: AssistantMessage | null = null;
  let added = false;

  try {
    const events = await streamFn(config.model, { systemPrompt: ctx.systemPrompt, messages: converted, tools: ctx.tools }, { signal });
    for await (const ev of events) {
      switch (ev.type) {
        case "start":
          if (!partial) {
            partial = assistantStart();
            ctx.messages.push(partial);
            added = true;
            await emit({ type: "message_start", message: cloneMessage(partial) });
          }
          break;
        case "text_delta":
          if (partial) {
            partial.content.push({ type: "text", text: ev.text });
            await emit({ type: "message_update", message: cloneMessage(partial), delta: { kind: "text", text: ev.text } });
          }
          break;
        case "thinking_delta":
          if (partial) {
            partial.content.push({ type: "thinking", thinking: ev.thinking });
            await emit({ type: "message_update", message: cloneMessage(partial), delta: { kind: "thinking", thinking: ev.thinking } });
          }
          break;
        case "toolcall_start":
          if (partial) {
            partial.content.push({ type: "toolCall", id: ev.id, name: ev.name, arguments: {} });
            await emit({ type: "message_update", message: cloneMessage(partial), delta: { kind: "toolCallStart", id: ev.id, name: ev.name } });
          }
          break;
        case "toolcall_delta":
          if (partial) {
            const tc = lastToolCall(partial);
            if (tc) {
              tc.arguments = appendArgs(tc.arguments, ev.argsPartial);
              await emit({ type: "message_update", message: cloneMessage(partial), delta: { kind: "toolCallDelta", id: ev.id, argsPartial: ev.argsPartial } });
            }
          }
          break;
        case "toolcall_end":
          if (partial) {
            await emit({ type: "message_update", message: cloneMessage(partial), delta: { kind: "toolCallEnd", id: ev.id } });
          }
          break;
        case "done":
          return await finishAssistant(ctx, ev.message, added, emit);
      }
    }
    // 流异常收束（无 done）
    return await finishAssistant(
      ctx,
      { ...assistantStart(), stopReason: "error", errorMessage: "模型响应流意外中断" },
      added,
      emit,
    );
  } catch (err) {
    const aborted = signal?.aborted ?? false;
    const message: AssistantMessage = {
      ...assistantStart(),
      stopReason: aborted ? "aborted" : "error",
      errorMessage: err instanceof Error ? err.message : String(err),
    };
    return await finishAssistant(ctx, message, added, emit);
  }
}

async function finishAssistant(
  ctx: AgentContext,
  message: AssistantMessage,
  added: boolean,
  emit: AgentEventSink,
): Promise<AssistantMessage> {
  if (added) {
    ctx.messages[ctx.messages.length - 1] = message;
  } else {
    ctx.messages.push(message);
    await emit({ type: "message_start", message: cloneMessage(message) });
  }
  await emit({ type: "message_end", message: cloneMessage(message) });
  return message;
}

function lastToolCall(m: AssistantMessage): ToolCallBlock | undefined {
  for (let i = m.content.length - 1; i >= 0; i--) {
    const c = m.content[i];
    if (c && c.type === "toolCall") return c;
  }
  return undefined;
}

/** args 以 JSON 字符串增量到达，逐段累计、结束时一次解析。 */
function appendArgs(current: Record<string, unknown>, chunk: string): Record<string, unknown> {
  const acc = (current as { __raw?: string }).__raw ?? "";
  const raw = acc + chunk;
  try {
    return { ...(JSON.parse(raw) as Record<string, unknown>), __raw: raw };
  } catch {
    return { __raw: raw };
  }
}

function stripRawArgs(args: Record<string, unknown>): Record<string, unknown> {
  const { __raw: _raw, ...rest } = args as { __raw?: string };
  return rest;
}

function cloneMessage(m: AssistantMessage): AssistantMessage {
  return { ...m, content: m.content.map((c) => (c.type === "toolCall" ? { ...c, arguments: { ...c.arguments } } : { ...c })) };
}

// ---------------------------------------------------------------------------
// 工具批执行
// ---------------------------------------------------------------------------

interface ToolBatch {
  messages: ToolResultMessage[];
  terminate: boolean;
}

async function failTruncatedToolCalls(toolCalls: ToolCallBlock[], emit: AgentEventSink): Promise<ToolBatch> {
  const messages: ToolResultMessage[] = [];
  for (const tc of toolCalls) {
    const msg = await failToolCall(
      tc,
      emit,
      `工具调用 "${tc.name}" 未执行：响应触达输出 token 上限，参数可能被截断。请补全参数后重新调用。`,
    );
    messages.push(msg);
  }
  return { messages, terminate: false };
}

async function failToolCall(tc: ToolCallBlock, emit: AgentEventSink, reason: string): Promise<ToolResultMessage> {
  await emit({ type: "tool_execution_start", toolCallId: tc.id, toolName: tc.name, args: stripRawArgs(tc.arguments) });
  const result = errorResult(reason);
  await emit({ type: "tool_execution_end", toolCallId: tc.id, toolName: tc.name, result, isError: true });
  return toolResultMessage(tc, result, true);
}

function errorResult(message: string): AgentToolResult {
  return { content: [{ type: "text", text: message }], details: {}, isError: true };
}

function toolResultMessage(tc: ToolCallBlock, result: AgentToolResult, isError: boolean): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: tc.id,
    toolName: tc.name,
    content: result.content ?? [],
    isError,
    timestamp: Date.now(),
  };
}

async function executeToolBatch(
  ctx: AgentContext,
  assistantMessage: AssistantMessage,
  toolCalls: ToolCallBlock[],
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: AgentEventSink,
): Promise<ToolBatch> {
  if (config.toolExecution === "sequential") {
    const finalized = [];
    for (const tc of toolCalls) {
      const one = await runOneToolCall(ctx, assistantMessage, tc, config, signal, emit);
      finalized.push(one);
    }
    return toBatch(finalized);
  }

  // 并行：按发起顺序发 start，再并发执行；结果按发起顺序回灌
  const started: Array<Promise<{ tc: ToolCallBlock; result: AgentToolResult; isError: boolean }>> = [];
  for (const tc of toolCalls) {
    await emit({ type: "tool_execution_start", toolCallId: tc.id, toolName: tc.name, args: stripRawArgs(tc.arguments) });
    started.push(runOneToolCall(ctx, assistantMessage, tc, config, signal, emit, { skipStart: true }));
  }
  const finalized = await Promise.all(started);
  return toBatch(finalized);
}

function toBatch(finalized: Array<{ tc: ToolCallBlock; result: AgentToolResult; isError: boolean }>): ToolBatch {
  const messages: ToolResultMessage[] = [];
  for (const f of finalized) {
    messages.push(toolResultMessage(f.tc, f.result, f.isError));
  }
  const terminate = finalized.length > 0 && finalized.every((f) => f.result.terminate === true);
  return { messages, terminate };
}

async function runOneToolCall(
  ctx: AgentContext,
  assistantMessage: AssistantMessage,
  tc: ToolCallBlock,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: AgentEventSink,
  opts: { skipStart?: boolean } = {},
): Promise<{ tc: ToolCallBlock; result: AgentToolResult; isError: boolean }> {
  const args = stripRawArgs(tc.arguments);
  if (!opts.skipStart) {
    await emit({ type: "tool_execution_start", toolCallId: tc.id, toolName: tc.name, args });
  }

  if (signal?.aborted) {
    const result = errorResult("操作已取消");
    await emit({ type: "tool_execution_end", toolCallId: tc.id, toolName: tc.name, result, isError: true });
    return { tc, result, isError: true };
  }

  const tool: AgentTool | undefined = ctx.tools.find((t) => t.name === tc.name);
  if (!tool) {
    const result = errorResult(`工具 ${tc.name} 不存在`);
    await emit({ type: "tool_execution_end", toolCallId: tc.id, toolName: tc.name, result, isError: true });
    return { tc, result, isError: true };
  }

  const beforeCtx: BeforeToolCallContext = { assistantMessage, toolCallId: tc.id, toolName: tc.name, args, context: ctx };
  try {
    const before = await config.beforeToolCall?.(beforeCtx, signal);
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    if (before?.block) {
      const result = errorResult(before.reason ?? "工具执行被阻止");
      await emit({ type: "tool_execution_end", toolCallId: tc.id, toolName: tc.name, result, isError: true });
      return { tc, result, isError: true };
    }
  } catch (err) {
    const aborted = (err as Error)?.name === "AbortError" || signal?.aborted === true;
    const result = errorResult(aborted ? "操作已取消" : err instanceof Error ? err.message : String(err));
    await emit({ type: "tool_execution_end", toolCallId: tc.id, toolName: tc.name, result, isError: true });
    return { tc, result, isError: true };
  }

  const startedAt = performance.now();
  let result: AgentToolResult;
  let isError = false;
  try {
    result = await tool.execute(tc.id, args as never, signal, (partial) => {
      void emit({ type: "tool_execution_update", toolCallId: tc.id, toolName: tc.name, partial });
    });
    isError = result.isError === true;
  } catch (err) {
    result = errorResult(err instanceof Error ? err.message : String(err));
    isError = true;
  }
  const durationMs = Math.round(performance.now() - startedAt);

  // afterToolCall 钩子：允许覆盖 result 的字段（结果修饰/记录用）
  try {
    const afterCtx: AfterToolCallContext = { assistantMessage, toolCallId: tc.id, toolName: tc.name, args, result, isError, context: ctx };
    const after: AfterToolCallResult | undefined = await config.afterToolCall?.(afterCtx, signal);
    if (after) {
      result = {
        ...result,
        content: after.content ?? result.content,
        details: after.details ?? result.details,
        structuredContent: after.structuredContent ?? result.structuredContent,
        isError: after.isError ?? isError,
      };
      isError = result.isError === true;
    }
  } catch {
    // 钩子失败不改结果
  }

  await emit({ type: "tool_execution_end", toolCallId: tc.id, toolName: tc.name, result, isError, durationMs });
  return { tc, result, isError };
}
