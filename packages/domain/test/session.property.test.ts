import { expect, it } from "vitest";
import fc from "fast-check";
import type { AgentMessage, AssistantMessage } from "@agri/harness";
import {
  applyRowDeltas, createProjection, rowsToMessages, trimContextMessages, rowTransportSchema, toolPresentation,
  type ConversationRow, type RowDelta,
} from "../src/index.js";

const message: AssistantMessage = { role: "assistant", timestamp: 0, content: [] };
const input = (rowId: number, text: string): ConversationRow => ({ kind: "userInput", text, assetIds: [], rowId, createdAt: 1, turnId: "old" });

it("68462d2 · 重放、乱序插入与快照覆盖符合有序 Map 模型，输入快照保持原值", () => {
  const change = fc.record({ op: fc.constantFrom("appended" as const, "upserted" as const), rowId: fc.nat(8), text: fc.string() });
  fc.assert(fc.property(fc.array(change, { maxLength: 50 }), fc.nat(50), (ops, split) => {
    const deltas: RowDelta[] = ops.map(({ op, rowId, text }) => ({ op, row: input(rowId, text) }));
    const model = new Map<number, ConversationRow>();
    for (const { op, row } of deltas) if (op === "upserted" || !model.has(row.rowId)) model.set(row.rowId, row);
    const before = applyRowDeltas([], deltas.slice(0, split));
    const result = applyRowDeltas(before, deltas.slice(split));
    expect(result).toEqual([...model.values()]);
    expect(before).toEqual(applyRowDeltas([], deltas.slice(0, split)));
    expect(applyRowDeltas(result, deltas)).toEqual(result);
  }));
});

it("8353406 · bb30732 · 纯工具轮无空正文，任意分批回放等于最终快照，复用调用 id 不改历史行", () => {
  const turn = fc.record({ pieces: fc.array(fc.string(), { maxLength: 8 }), flush: fc.boolean(),
    reason: fc.constantFrom("aborted" as const, "error" as const, "length" as const, "stop" as const) });
  fc.assert(fc.property(fc.array(turn, { minLength: 1, maxLength: 6 }), fc.nat(1000), (turns, seed) => {
    const history = [input(seed, "old")];
    const p = createProjection(history);
    let replay = history;
    const flush = () => {
      const packet = rowTransportSchema.parse({ mode: "deltas", deltas: p.drainDeltas() });
      if (packet.mode === "deltas") replay = applyRowDeltas(replay, packet.deltas);
      expect(replay).toEqual(p.snapshot());
    };
    for (const [i, { pieces, flush: often, reason }] of turns.entries()) {
      const turnId = "t" + i;
      p.beginPrompt({ turnId, text: "hi", assetIds: [], assetMeta: [], at: i });
      p.onEvent({ type: "message_start", message: { role: "user", content: [{ type: "text", text: "steer" }], timestamp: 1 } });
      if (!i) p.onEvent({ type: "message_update", message, delta: { kind: "toolCallStart", id: "a", name: "read" } });
      p.onEvent({ type: "message_end", message: { ...message, stopReason: "toolUse" } });
      for (const id of ["a", "b"]) p.onEvent({ type: "tool_execution_start", toolName: "read", toolCallId: id, args: { id } });
      for (const id of ["b", "a"]) p.onEvent({ type: "tool_execution_end", toolName: "read", toolCallId: id,
        result: { content: [{ type: "text", text: turnId + id }], details: {} }, isError: false });
      for (const text of pieces) {
        p.onEvent({ type: "message_update", message, delta: { kind: "text", text } });
        if (often) flush();
      }
      const saved = structuredClone(replay);
      p.onEvent({ type: "message_end", message: { ...message, stopReason: reason } });
      expect(replay).toEqual(saved);
      flush();
      const rows = replay.filter((r) => r.turnId === turnId);
      expect(rows.filter((r) => r.kind === "userInput").map((r) => r.text)).toEqual(["hi", "steer"]);
      expect(rows.filter((r) => r.kind === "toolCall").map((r) => r.output)).toEqual([turnId + "a", turnId + "b"]);
      expect(rows.filter((r) => r.kind === "assistantText").map((r) => r.text)).toEqual(pieces.join("") || reason !== "stop" ? [pieces.join("")] : []);
    }
    expect(replay.map((r) => r.rowId)).toEqual(replay.map((_, i) => seed + i));
  }));
});

it("68462d2 · a194252 · 重开合并并行工具，插入展示行不改变模型消息，设备只显示一份证据", async () => {
  expect(toolPresentation("get_sensor_data")?.hiddenWhenDone).toBe(true);
  expect(toolPresentation("get_camera_snapshot")?.hiddenWhenDone).toBe(true);
  await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 8 }), async (n) => {
    const rows: ConversationRow[] = [input(0, "hi")];
    for (let i = 1; i <= n; i++) {
      const base = { rowId: 2 * i, turnId: "t", createdAt: 1 };
      rows.push({ ...base, kind: "toolCall", status: "done", toolName: "read", label: "read", args: {}, output: String(i) });
      rows.push({ ...base, rowId: base.rowId + 1, kind: "preventionPlan", title: "note", plans: [], citations: [] });
    }
    const msgs = await rowsToMessages(rows, async () => null);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", ...Array(n).fill("toolResult")]);
    const calls = msgs[1] as AssistantMessage;
    expect(calls.content.filter((b) => b.type === "toolCall").map((b) => b.id))
      .toEqual(msgs.filter((m) => m.role === "toolResult").map((m) => m.toolCallId));
  }));
});

it("f87fd49 · 截断保留预算内最长完整后缀，末轮超限也保留，工具调用与结果成对", () => {
  fc.assert(fc.property(fc.array(fc.nat(5000), { minLength: 1, maxLength: 20 }), fc.nat(12000), (lengths, contextWindow) => {
    const messages: AgentMessage[] = lengths.flatMap((n, i): AgentMessage[] => [
      { role: "user", timestamp: i, content: [{ type: "text", text: "x".repeat(n) }] },
      { role: "assistant", timestamp: i, content: [{ type: "toolCall", id: String(i), name: "r", arguments: {} }] },
      { role: "toolResult", timestamp: i, toolCallId: String(i), toolName: "r", isError: false, content: [] },
    ]);
    const costs = lengths.map((n) => Math.ceil(n / 1.5) + 62);
    const budget = Math.max(1024, Math.floor(contextWindow * 0.8));
    while (costs.length > 1 && costs.reduce((a, b) => a + b, 0) > budget) costs.shift();
    const result = trimContextMessages(messages, { contextWindow });
    expect(result.dropped).toBe((lengths.length - costs.length) * 3);
    expect(result.messages.slice(result.dropped ? 1 : 0)).toEqual(messages.slice(result.dropped));
  }));
});
