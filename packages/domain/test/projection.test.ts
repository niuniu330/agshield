/** 行投影（ADR-0010）：事件流 → 8 种行。 */
import { describe, expect, it } from "vitest";
import { createProjection, type AssetMeta } from "../src/projection.js";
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
});
