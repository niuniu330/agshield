import { describe, expect, it } from "vitest";
import { createOpenAiCompletionsStreamFn } from "../src/llm.js";
import { parseSkillMarkdown } from "../src/skills.js";
import { toWireMessages } from "../src/llm.js";
import type { AgentMessage, AssistantMessage } from "../src/types.js";

describe("skills frontmatter（票 11）", () => {
  it("解析 name/description 与正文", () => {
    const md = `---\nname: rice-diagnosis\ndescription: 水稻诊断方法论\n---\n\n# 正文\n方法论内容。`;
    const meta = parseSkillMarkdown(md, "packs/rice/SKILL.md");
    expect(meta.name).toBe("rice-diagnosis");
    expect(meta.description).toBe("水稻诊断方法论");
    expect(meta.body).toContain("方法论内容");
    expect(meta.location).toBe("packs/rice/SKILL.md");
  });

  it("无 frontmatter 时正文原样", () => {
    const meta = parseSkillMarkdown("# 直接正文", "x.md");
    expect(meta.body).toBe("# 直接正文");
  });
});

describe("OpenAI wire 转换（票 08）", () => {
  it("system + user 文本/图像 + assistant + toolResult", () => {
    const messages: AgentMessage[] = [
      { role: "user", content: [{ type: "text", text: "看图" }, { type: "image", data: "AAAA", mimeType: "image/jpeg" }], timestamp: 1 },
      { role: "assistant", content: [{ type: "text", text: "好的" }, { type: "toolCall", id: "c1", name: "t", arguments: { a: 1 } }], timestamp: 2 },
      { role: "toolResult", toolCallId: "c1", toolName: "t", content: [{ type: "text", text: "结果" }], isError: false, timestamp: 3 },
    ];
    const wire = toWireMessages("SYS", messages);
    expect(wire[0]).toEqual({ role: "system", content: "SYS" });
    expect((wire[1] as { role: string }).role).toBe("user");
    expect(Array.isArray((wire[1] as { content: unknown }).content)).toBe(true);
    const assistant = wire[2] as { role: string; tool_calls?: Array<{ id: string }> };
    expect(assistant.tool_calls?.[0]?.id).toBe("c1");
    expect((wire[3] as { role: string }).role).toBe("tool");
  });

  it("toolResult 图像降级为跟随 user 消息", () => {
    const messages: AgentMessage[] = [
      { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "camera", arguments: {} }], timestamp: 1 },
      { role: "toolResult", toolCallId: "c1", toolName: "camera", content: [{ type: "image", data: "BBB", mimeType: "image/jpeg" }], isError: false, timestamp: 2 },
    ];
    const wire = toWireMessages("", messages);
    const last = wire[wire.length - 1] as { role: string; content: Array<{ type: string }> };
    expect(last.role).toBe("user");
    expect(last.content[0]?.type).toBe("image_url");
  });
});

describe("streamOpenAiCompletions 请求参数", () => {
  it("think 档位透传 reasoning_effort；未设时不发该字段", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const originalFetch = globalThis.fetch;
    const fakeFetch = (async (_url: string, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? "{}") as Record<string, unknown>);
      const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }), { status: 200 });
    }) as typeof fetch;
    globalThis.fetch = fakeFetch;
    try {
      const run = async (model: { reasoningEffort?: "low" | "mid" | "high" }): Promise<void> => {
        const stream = createOpenAiCompletionsStreamFn()(
          { id: "m", api: "openai-completions", baseUrl: "http://mock.local/v1", contextWindow: 1000, maxOutputTokens: 100, ...model },
          { systemPrompt: "", messages: [], tools: [] },
          {},
        );
        for await (const ev of stream) void ev;
      };
      await run({ reasoningEffort: "high" });
      await run({});
      expect(bodies[0]?.reasoning_effort).toBe("high");
      expect("reasoning_effort" in (bodies[1] ?? {})).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("streamOpenAiCompletions 流式累积", () => {
  it("text/thinking delta 累积进 done.message，工具调用块一并保留", async () => {
    const chunks: Array<Record<string, unknown>> = [
      { choices: [{ delta: { reasoning_content: "先看" } }] },
      { choices: [{ delta: { reasoning_content: "症状，" } }] },
      { choices: [{ delta: { content: "这是" } }] },
      { choices: [{ delta: { content: "稻瘟病。" } }] },
      { choices: [{ delta: { content: "建议先查药剂。" } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "report", arguments: "{\"a\":1}" } }] } }] },
      { choices: [{ finish_reason: "tool_calls" }] },
    ];
    const sse = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
    const originalFetch = globalThis.fetch;
    const fakeFetch = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sse));
            controller.close();
          },
        }),
        { status: 200 },
      )) as typeof fetch;
    globalThis.fetch = fakeFetch;
    try {
      const stream = createOpenAiCompletionsStreamFn()(
        { id: "m", api: "openai-completions", baseUrl: "http://mock.local/v1", contextWindow: 1000, maxOutputTokens: 100 },
        { systemPrompt: "", messages: [], tools: [] },
        {},
      );
      let done: AssistantMessage | undefined;
      for await (const ev of stream) {
        if (ev.type === "done") done = ev.message;
      }
      expect(done).toBeDefined();
      expect(done?.stopReason).toBe("toolUse");
      expect(done?.content).toEqual([
        { type: "thinking", thinking: "先看症状，" },
        { type: "text", text: "这是稻瘟病。建议先查药剂。" },
        { type: "toolCall", id: "c1", name: "report", arguments: { a: 1 } },
      ]);
      // 下一轮请求里 assistant 的 content 必须带正文（模型才能看到自己刚说过的话）
      const wire = toWireMessages("", [done!]);
      const assistant = wire[0] as { role: string; content: string | null };
      expect(assistant.role).toBe("assistant");
      expect(assistant.content).toBe("这是稻瘟病。建议先查药剂。");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
