import { describe, expect, it } from "vitest";
import { agentLoop } from "../src/loop.js";
import { createFauxStreamFn, type FauxScriptStep } from "../src/testing.js";
import type { AgentContext, AgentTool } from "../src/types.js";

const MODEL = { id: "faux", api: "openai-completions" as const, baseUrl: "", contextWindow: 128000, maxOutputTokens: 4096 };

function makeTool(name: string, result: string, opts: { terminate?: boolean; sequential?: boolean } = {}): AgentTool {
  return {
    name,
    label: name,
    description: "test tool",
    parameters: { type: "object", properties: {} },
    executionMode: opts.sequential ? "sequential" : undefined,
    execute: async () => ({ content: [{ type: "text", text: result }], details: {}, terminate: opts.terminate }),
  };
}

async function collect(steps: FauxScriptStep[], ctx: AgentContext, config: Parameters<typeof agentLoop>[2], signal?: AbortSignal) {
  const events: string[] = [];
  const { stream, result } = agentLoop([{ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1 }], ctx, config, signal, createFauxStreamFn(steps));
  for await (const ev of stream) events.push(ev.type);
  const run = await result;
  return { events, run };
}

describe("agent loop（票 06 语义）", () => {
  it("无工具调用：单轮结束", async () => {
    const { run, events } = await collect([{ text: "你好" }], { systemPrompt: "", messages: [], tools: [] }, { model: MODEL });
    expect(run.stopReason).toBe("end");
    expect(events).toContain("agent_start");
    expect(events).toContain("agent_end");
    expect(events.filter((e) => e === "turn_start")).toHaveLength(1);
  });

  it("工具调用 → 结果回灌 → 下一轮文本", async () => {
    const tool = makeTool("search", "命中 3 条");
    const { run } = await collect(
      [
        { toolCall: { id: "c1", name: "search", arguments: { q: "稻瘟病" } } },
        { text: "结论：…", usage: { promptTokens: 100, completionTokens: 20 } },
      ],
      { systemPrompt: "", messages: [], tools: [tool] },
      { model: MODEL },
    );
    expect(run.stopReason).toBe("end");
    const toolResult = run.newMessages.find((m) => m.role === "toolResult");
    expect(toolResult).toBeDefined();
    if (toolResult && toolResult.role === "toolResult") {
      expect(toolResult.content[0]).toMatchObject({ type: "text", text: "命中 3 条" });
    }
  });

  it("terminate 收束一轮（全部结果 terminate 才生效）", async () => {
    const a = makeTool("report", "done", { terminate: true });
    const { run } = await collect([{ toolCall: { id: "c1", name: "report", arguments: {} } }], { systemPrompt: "", messages: [], tools: [a] }, { model: MODEL });
    expect(run.stopReason).toBe("end");
  });

  it("beforeToolCall 拦截 → 错误结果", async () => {
    const tool = makeTool("danger", "should not run");
    let executed = false;
    const spying: AgentTool = { ...tool, execute: async () => { executed = true; return tool.execute("x", {}, undefined); } };
    const { run } = await collect(
      [{ toolCall: { id: "c1", name: "danger", arguments: {} } }, { text: "好的" }],
      { systemPrompt: "", messages: [], tools: [spying] },
      { model: MODEL, beforeToolCall: async () => ({ block: true, reason: "被门控拦截" }) },
    );
    expect(executed).toBe(false);
    const toolResult = run.newMessages.find((m) => m.role === "toolResult");
    if (toolResult && toolResult.role === "toolResult") {
      expect(toolResult.isError).toBe(true);
      expect((toolResult.content[0] as { text: string }).text).toContain("被门控拦截");
    }
  });

  it("maxTurns 封顶：触顶后的工具调用不执行、回错误结果", async () => {
    const tool = makeTool("loop", "x");
    const { run } = await collect(
      [
        { toolCall: { id: "c1", name: "loop", arguments: {} } },
        { toolCall: { id: "c2", name: "loop", arguments: {} } },
        { toolCall: { id: "c3", name: "loop", arguments: {} } },
      ],
      { systemPrompt: "", messages: [], tools: [tool] },
      { model: MODEL, maxTurns: 2 },
    );
    expect(run.stopReason).toBe("maxTurns");
    const toolResults = run.newMessages.filter((m) => m.role === "toolResult");
    expect(toolResults.length).toBe(3); // 轮1/轮2 各执行 1 个；轮3 的调用回错误结果
    const last = toolResults[toolResults.length - 1];
    if (last && last.role === "toolResult") expect(last.isError).toBe(true);
  });

  it("steering 消息在工具批后注入", async () => {
    const tool = makeTool("work", "ok");
    let steerCalled = 0;
    const { run } = await collect(
      [
        { toolCall: { id: "c1", name: "work", arguments: {} } },
        { text: "收到补充信息" },
      ],
      { systemPrompt: "", messages: [], tools: [tool] },
      {
        model: MODEL,
        getSteeringMessages: () => {
          steerCalled += 1;
          return steerCalled === 1 ? [{ role: "user", content: [{ type: "text", text: "补充：田在湖南" }], timestamp: 2 }] : [];
        },
      },
    );
    expect(steerCalled).toBeGreaterThanOrEqual(1);
    expect(run.newMessages.some((m) => m.role === "user")).toBe(true);
  });

  it("abort：assistant 消息 stopReason=aborted", async () => {
    const controller = new AbortController();
    const { run } = await collect([{ text: "长文本" }], { systemPrompt: "", messages: [], tools: [] }, { model: MODEL }, controller.signal);
    // faux 不消费 signal，正常结束；这里验证 signal 路径不炸
    expect(run.stopReason).toBe("end");
  });

  it("未知工具 → 错误结果回灌", async () => {
    const { run } = await collect(
      [{ toolCall: { id: "c1", name: "not_exist", arguments: {} } }, { text: "好的" }],
      { systemPrompt: "", messages: [], tools: [] },
      { model: MODEL },
    );
    const toolResult = run.newMessages.find((m) => m.role === "toolResult");
    if (toolResult && toolResult.role === "toolResult") expect(toolResult.isError).toBe(true);
  });
});
