import { expect, it, vi } from "vitest";
import fc from "fast-check";
import { agentLoop, createOpenAiCompletionsStreamFn, toWireMessages, type AgentEvent, type AssistantMessage } from "../src/index.js";

const model = { id: "test", api: "openai-completions" as const, baseUrl: "http://mock.local", contextWindow: 4096, maxOutputTokens: 512 };
const context = { systemPrompt: "", messages: [], tools: [] };
const words = fc.array(fc.constantFrom("文", "字", "🌾", "a", " ", "\n", '"'), { minLength: 1, maxLength: 16 }).map((xs) => xs.join(""));

it("efd1291 · 任意 UTF-8 分片、换行和末帧边界下正文与思考各累积一次，下一轮可见全部正文", async () => {
  try {
    await fc.assert(fc.asyncProperty(fc.array(words, { minLength: 1, maxLength: 8 }), fc.integer({ min: 1, max: 40 }), fc.boolean(), fc.boolean(),
      async (pieces, width, crlf, end) => {
        const newline = crlf ? "\r\n" : "\n";
        const frames = pieces.map((content) => ({ choices: [{ delta: { content, reasoning_content: "想" } }] }));
        const data = frames.map((frame) => "data: " + JSON.stringify(frame)).join(newline.repeat(2));
        const bytes = new TextEncoder().encode(data + (end ? newline + "data: [DONE]" + newline : ""));
        vi.stubGlobal("fetch", async () => new Response(new ReadableStream({ start(c) {
          for (let i = 0; i < bytes.length; i += width) c.enqueue(bytes.subarray(i, i + width));
          c.close();
        } })));
        let final: AssistantMessage | undefined;
        for await (const e of await createOpenAiCompletionsStreamFn()(model, context, {})) if (e.type === "done") final = e.message;
        expect(final?.content).toEqual([{ type: "thinking", thinking: "想".repeat(pieces.length) }, { type: "text", text: pieces.join("") }]);
        expect(toWireMessages("", [final!])[0]).toMatchObject({ role: "assistant", content: pieces.join("") });
      }));
  } finally {
    vi.unstubAllGlobals();
  }
});

it("bb30732 · 每份流式快照只含此前的片段，并行工具参数按调用 id 归属", async () => {
  await fc.assert(fc.asyncProperty(fc.array(words, { minLength: 1, maxLength: 12 }), fc.boolean(), async (pieces, reverse) => {
    const ids = reverse ? ["b", "a"] : ["a", "b"];
    const { stream, result } = agentLoop([], context, { model }, undefined, async function* () {
      yield { type: "start" };
      for (const text of pieces) yield { type: "text_delta", text };
      for (const id of ids) yield { type: "toolcall_start", id, name: "read" };
      for (const id of ids) yield { type: "toolcall_delta", id, argsPartial: JSON.stringify({ id }) };
      yield { type: "done", message: { role: "assistant", content: [], stopReason: "aborted", timestamp: 1 } };
    });
    const saved: Extract<AgentEvent, { type: "message_update" }>[] = [];
    for await (const e of stream) if (e.type === "message_update") saved.push(e);
    expect((await result).stopReason).toBe("aborted");
    for (const [i, update] of saved.slice(0, pieces.length).entries()) {
      expect(update.delta).toEqual({ kind: "text", text: pieces[i] });
      expect(toWireMessages("", [update.message])[0]?.content).toBe(pieces.slice(0, i + 1).join(""));
    }
    const tools = saved.at(-1)!.message.content.filter((b) => b.type === "toolCall");
    expect(tools.map((tool) => tool.arguments.id)).toEqual(ids);
  }));
});
