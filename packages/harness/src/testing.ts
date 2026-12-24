/**
 * 假 provider（脚本化模型，GLOSSARY）：与真 provider 相同接口、返回预置 token 流与工具调用。
 * 单元/集成测试与冒烟不调云端 LLM 的唯一手段；插在 StreamFn 缝上（ADR-0018）。
 */
import type { AssistantMessage, StreamEvent, StreamFn, ToolCallBlock } from "./types.js";

export interface FauxScriptStep {
  text?: string;
  thinking?: string;
  toolCall?: { id: string; name: string; arguments: Record<string, unknown> };
  usage?: { promptTokens: number; completionTokens: number };
  stopReason?: AssistantMessage["stopReason"];
  errorMessage?: string;
}

/** 顺序回放脚本（每次调用从头开始；跨多次调用用 queue 实现）。 */
export function createFauxStreamFn(steps: FauxScriptStep[], options: { repeatLast?: boolean } = {}): StreamFn {
  let callIndex = 0;
  return async function* fauxStream(_model, _context, options2) {
    const step = callIndex < steps.length ? (steps[callIndex] as FauxScriptStep) : (options.repeatLast ? (steps[steps.length - 1] as FauxScriptStep) : (steps[steps.length - 1] as FauxScriptStep));
    callIndex += 1;
    void options2;
    yield { type: "start" };
    if (step?.thinking) {
      yield { type: "thinking_delta", thinking: step.thinking };
    }
    if (step?.text) {
      yield { type: "text_delta", text: step.text };
    }
    if (step?.toolCall) {
      const args = JSON.stringify(step.toolCall.arguments);
      yield { type: "toolcall_start", id: step.toolCall.id, name: step.toolCall.name };
      yield { type: "toolcall_delta", id: step.toolCall.id, argsPartial: args };
      yield { type: "toolcall_end", id: step.toolCall.id };
    }
    const blocks: AssistantMessage["content"] = [];
    if (step?.thinking) blocks.push({ type: "thinking", thinking: step.thinking });
    if (step?.text) blocks.push({ type: "text", text: step.text });
    if (step?.toolCall) blocks.push({ type: "toolCall", id: step.toolCall.id, name: step.toolCall.name, arguments: step.toolCall.arguments } satisfies ToolCallBlock);
    const message: AssistantMessage = {
      role: "assistant",
      content: blocks,
      stopReason: step?.stopReason ?? (step?.toolCall ? "toolUse" : "stop"),
      usage: step?.usage,
      errorMessage: step?.errorMessage,
      timestamp: Date.now(),
    };
    yield { type: "done", message } satisfies StreamEvent;
  };
}

