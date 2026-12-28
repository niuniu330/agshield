/** 行投影（ADR-0010）：事件流 → 8 种行。 */
import { describe, expect, it } from "vitest";
import { createProjection, type AssetMeta } from "../src/projection.js";
import { applyRowDeltas, type ConversationRow } from "../src/rows.js";
import type { AgentEvent } from "@agri/harness";

const now = 1700000000000;

function eventsForFullTurn(): AgentEvent[] {
  return [
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "message_start", message: { role: "assistant", content: [], timestamp: now } },
    { type: "message_update", message: { role: "assistant", content: [], timestamp: now } as never, delta: { kind: "thinking", thinking: "先看图…" } },
    { type: "message_update", message: { role: "assistant", content: [], timestamp: now } as never, delta: { kind: "text", text: "判断为" } },
    { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "判断为" }], timestamp: now } as never },
    { type: "tool_execution_start", toolCallId: "t1", toolName: "archive_search", args: { library: "pack", query: "稻飞虱" } },
    {
      type: "tool_execution_end",
      toolCallId: "t1",
      toolName: "archive_search",
      result: { content: [{ type: "text", text: "[1] 稻飞虱…" }], details: { count: 1 }, structuredContent: [{ id: "e1" }] },
      isError: false,
      durationMs: 120,
    },
    { type: "tool_execution_start", toolCallId: "t2", toolName: "get_sensor_data", args: {} },
    {
      type: "tool_execution_end",
      toolCallId: "t2",
      toolName: "get_sensor_data",
      result: { content: [{ type: "text", text: "…" }], details: {}, structuredContent: { fields: { airTempC: 26.8, airHumidityPct: 72, leafWetnessPct: 18, lightUmol: 800, soilTempC: 24, soilHumidityPct: 58 }, capturedAt: now } },
      isError: false,
    },
    { type: "tool_execution_start", toolCallId: "t3", toolName: "report_diagnosis", args: { entity: "稻飞虱" } },
    {
      type: "tool_execution_end",
      toolCallId: "t3",
      toolName: "report_diagnosis",
      result: { content: [{ type: "text", text: "诊断结论" }], details: {}, structuredContent: { entity: "稻飞虱", entityType: "insect", crop: "水稻", confidence: 0.9, evidence: [], differentials: [], citations: [], prevention: { plans: [], redLineSummary: "已核对名录" }, caveats: [], refused: false }, terminate: true },
      isError: false,
    },
    { type: "turn_end", message: { role: "assistant", content: [], timestamp: now } as never, toolResults: [] },
    { type: "agent_end", messages: [] },
  ];
}

describe("projection（ADR-0010）", () => {
  it("beginPrompt 产出 userInput + imageAsset 行", () => {
    const p = createProjection();
    const meta: AssetMeta[] = [{ assetId: "a1", mimeType: "image/jpeg", source: "upload" }];
    p.beginPrompt({ turnId: "t1", text: "这是什么病", assetIds: ["a1"], assetMeta: meta, at: now });
    const snap = p.snapshot();
    expect(snap[0]).toMatchObject({ kind: "userInput", text: "这是什么病", assetIds: ["a1"] });
    expect(snap[1]).toMatchObject({ kind: "imageAsset", assetId: "a1", source: "upload" });
  });

  it("完整一轮产出 reasoning/assistantText/toolCall/sensorSnapshot/diagnosis 行", () => {
    const p = createProjection();
    p.beginPrompt({ turnId: "t1", text: "看图", assetIds: [], assetMeta: [], at: now });
    for (const ev of eventsForFullTurn()) p.onEvent(ev);
    const kinds = p.snapshot().map((r) => r.kind);
    expect(kinds).toEqual(["userInput", "reasoning", "assistantText", "toolCall", "toolCall", "sensorSnapshot", "toolCall", "diagnosis"]);
    const diag = p.snapshot().find((r) => r.kind === "diagnosis");
    if (diag && diag.kind === "diagnosis") expect(diag.card.entity).toBe("稻飞虱");
  });

  it("纯工具轮不产生空 assistantText 行；出错轮保留状态行", () => {
    const p = createProjection();
    p.beginPrompt({ turnId: "t1", text: "看图", assetIds: [], assetMeta: [], at: now });
    p.onEvent({ type: "message_start", message: { role: "assistant", content: [], timestamp: now } as never });
    p.onEvent({ type: "message_update", message: { role: "assistant", content: [], timestamp: now } as never, delta: { kind: "text", text: "" } });
    p.onEvent({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "archive_search", arguments: {} }], stopReason: "toolUse", timestamp: now } as never,
    });
    expect(p.snapshot().some((r) => r.kind === "assistantText")).toBe(false);

    p.onEvent({ type: "message_start", message: { role: "assistant", content: [], timestamp: now } as never });
    p.onEvent({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "boom", timestamp: now } as never });
    const rows = p.snapshot().filter((r) => r.kind === "assistantText");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind === "assistantText" ? rows[0].status : "").toBe("error");
  });

  it("中断的流式文本在 message_end(aborted) 后标 interrupted", () => {
    const p = createProjection();
    p.beginPrompt({ turnId: "t1", text: "x", assetIds: [], assetMeta: [], at: now });
    p.onEvent({ type: "message_start", message: { role: "assistant", content: [], timestamp: now } as never });
    p.onEvent({ type: "message_update", message: { role: "assistant", content: [], timestamp: now } as never, delta: { kind: "text", text: "半截" } });
    p.onEvent({ type: "message_end", message: { role: "assistant", content: [], stopReason: "aborted", timestamp: now } as never });
    const row = p.snapshot().find((r) => r.kind === "assistantText");
    if (row && row.kind === "assistantText") {
      expect(row.status).toBe("interrupted");
      expect(row.text).toBe("半截");
    }
  });

  it("增量是封闭集（appended/upserted），可 drain", () => {
    const p = createProjection();
    p.beginPrompt({ turnId: "t1", text: "x", assetIds: [], assetMeta: [], at: now });
    const d1 = p.drainDeltas();
    expect(d1.every((d) => d.op === "appended")).toBe(true);
    p.onEvent({ type: "message_start", message: { role: "assistant", content: [], timestamp: now } as never });
    p.onEvent({ type: "message_update", message: { role: "assistant", content: [], timestamp: now } as never, delta: { kind: "text", text: "y" } });
    const d2 = p.drainDeltas();
    expect(d2.some((d) => d.op === "upserted")).toBe(true);
    expect(p.drainDeltas()).toHaveLength(0);
  });

  it("rowId 单调递增永不复用", () => {
    const p = createProjection();
    p.beginPrompt({ turnId: "t1", text: "x", assetIds: [], assetMeta: [], at: now });
    const first = p.snapshot()[0]?.rowId ?? 0;
    p.beginPrompt({ turnId: "t2", text: "y", assetIds: [], assetMeta: [], at: now });
    const second = p.snapshot().find((r) => r.turnId === "t2")?.rowId ?? 0;
    expect(second).toBeGreaterThan(first);
  });

  it("流式生成工具参数时立即出现 running 行，tool_execution_start 复用同一行", () => {
    const p = createProjection();
    p.beginPrompt({ turnId: "t1", text: "稻飞虱怎么治", assetIds: [], assetMeta: [], at: now });
    p.onEvent({ type: "message_update", message: { role: "assistant", content: [], timestamp: now } as never, delta: { kind: "toolCallStart", id: "c9", name: "report_prevention" } });
    let rows = p.snapshot().filter((r) => r.kind === "toolCall");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ toolName: "report_prevention", label: "防治建议", status: "running", args: {} });
    p.onEvent({ type: "message_update", message: { role: "assistant", content: [], timestamp: now } as never, delta: { kind: "toolCallDelta", id: "c9", argsPartial: "{\"plans\":[{\"name\":\"吡蚜酮\"}]}" } });
    rows = p.snapshot().filter((r) => r.kind === "toolCall");
    expect(rows[0]).toMatchObject({ status: "running", args: { plans: [{ name: "吡蚜酮" }] } });
    p.onEvent({ type: "message_update", message: { role: "assistant", content: [], timestamp: now } as never, delta: { kind: "toolCallEnd", id: "c9" } });
    p.onEvent({ type: "tool_execution_start", toolCallId: "c9", toolName: "report_prevention", args: { plans: [{ name: "吡蚜酮" }] } });
    rows = p.snapshot().filter((r) => r.kind === "toolCall");
    expect(rows).toHaveLength(1);
    p.onEvent({
      type: "tool_execution_end",
      toolCallId: "c9",
      toolName: "report_prevention",
      result: { content: [{ type: "text", text: "防治建议" }], details: {}, structuredContent: { title: "防治建议", redLineSummary: "已核对名录", plans: [{ name: "吡蚜酮", timing: "分蘖期", citationIds: ["c1"], redLineChecked: true }], citations: [{ id: "c1", library: "pack", ref: "官方知识库·水稻分区·稻飞虱", title: "方案" }] } },
      isError: false,
    });
    const done = p.snapshot().find((r) => r.kind === "toolCall");
    expect(done).toMatchObject({ status: "done" });
    expect(p.snapshot().some((r) => r.kind === "preventionPlan")).toBe(true);
  });

  it("并行同名工具调用按 toolCallId 匹配结果", () => {
    const p = createProjection();
    p.beginPrompt({ turnId: "t1", text: "x", assetIds: [], assetMeta: [], at: now });
    p.onEvent({ type: "tool_execution_start", toolCallId: "c1", toolName: "archive_search", args: { query: "a" } });
    p.onEvent({ type: "tool_execution_start", toolCallId: "c2", toolName: "archive_search", args: { query: "b" } });
    p.onEvent({
      type: "tool_execution_end",
      toolCallId: "c2",
      toolName: "archive_search",
      result: { content: [{ type: "text", text: "second" }], details: {} },
      isError: false,
    });
    p.onEvent({
      type: "tool_execution_end",
      toolCallId: "c1",
      toolName: "archive_search",
      result: { content: [{ type: "text", text: "first" }], details: {} },
      isError: false,
    });
    const calls = p.snapshot().filter((r) => r.kind === "toolCall");
    expect(calls.map((r) => (r.kind === "toolCall" ? [r.args.query, r.output, r.status] : null))).toEqual([
      ["a", "first", "done"],
      ["b", "second", "done"],
    ]);
  });

  it("steering 用户消息产出独立 userInput 行", () => {
    const p = createProjection();
    p.beginPrompt({ turnId: "t1", text: "首问", assetIds: [], assetMeta: [], at: now });
    p.onEvent({ type: "message_start", message: { role: "user", content: [{ type: "text", text: "补充一句" }], timestamp: now } });
    p.onEvent({ type: "message_end", message: { role: "user", content: [{ type: "text", text: "补充一句" }], timestamp: now } });
    const texts = p.snapshot().filter((r) => r.kind === "userInput").map((r) => (r.kind === "userInput" ? r.text : ""));
    expect(texts).toEqual(["首问", "补充一句"]);
  });

  it("seed 历史行：snapshot 含历史，新行 rowId 从历史最大 rowId 续接", () => {
    const history: ConversationRow[] = [
      { kind: "userInput", rowId: 5, turnId: "t0", createdAt: 1, text: "旧问题", assetIds: [] },
      { kind: "assistantText", rowId: 6, turnId: "t0", createdAt: 2, text: "旧回答", status: "done" },
    ];
    const p = createProjection(history);
    p.beginPrompt({ turnId: "t1", text: "新问题", assetIds: [], assetMeta: [], at: now });
    expect(p.snapshot().map((r) => r.rowId)).toEqual([5, 6, 7]);
    const deltas = p.drainDeltas();
    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.op).toBe("appended");
    expect(deltas[0]?.row.rowId).toBe(7);
  });

  it("applyRowDeltas：appended 不重复追加已有 rowId，upserted 替换或追加", () => {
    const row = (rowId: number, text: string): ConversationRow => ({ kind: "userInput", rowId, turnId: "t1", createdAt: 1, text, assetIds: [] });
    const merged = applyRowDeltas([row(1, "a"), row(2, "b")], [
      { op: "appended", row: row(1, "stale") },
      { op: "appended", row: row(3, "c") },
      { op: "upserted", row: row(2, "b2") },
      { op: "upserted", row: row(4, "d") },
    ]);
    expect(merged.map((r) => (r.kind === "userInput" ? r.text : ""))).toEqual(["a", "b2", "c", "d"]);
  });
});
