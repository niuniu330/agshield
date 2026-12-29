/** 工具呈现契约：label/verb/glyph/摘要集中在 domain；projection 用同一份 structuredContent 收窄。 */
import { describe, expect, it } from "vitest";
import { TOOL_PRESENTATION, createProjection, isToolHiddenWhenDone, toolLabel, toolPresentation, toolResultCard, type ToolCallRow } from "../src/index.js";

const row = (over: Partial<ToolCallRow>): ToolCallRow => ({
  kind: "toolCall",
  rowId: 1,
  turnId: "t1",
  createdAt: 0,
  toolName: "get_sensor_data",
  label: "",
  args: {},
  status: "done",
  ...over,
});

const sensorFields = { airTempC: 26.8, airHumidityPct: 72, leafWetnessPct: 18, lightUmol: 800, soilTempC: 24, soilHumidityPct: 58 };

describe("工具呈现契约", () => {
  it("label 与 projection 写入的 row.label 同源；未登记工具退回原名", () => {
    expect(toolLabel("archive_search")).toBe("知识库检索");
    expect(toolLabel("custom_mcp_tool")).toBe("custom_mcp_tool");
  });

  it("传感器读数条数由 structuredContent 字段数派生，坏数据退回文本首行", () => {
    const p = toolPresentation("get_sensor_data");
    expect(p?.resultDetail(row({ structured: { fields: sensorFields, capturedAt: 1 } }))).toBe("6 项读数");
    expect(p?.resultDetail(row({ structured: { fields: { airTempC: 1 } }, output: "无设备" }))).toBe("无设备");
  });

  it("诊断结论摘要用结构化卡，坏数据退回文本首行", () => {
    const p = toolPresentation("report_diagnosis");
    expect(p?.resultDetail(row({ toolName: "report_diagnosis", structured: { entity: "稻飞虱", confidence: 0.912, crop: "水稻" } }))).toBe("稻飞虱 · 置信度 0.91");
    expect(p?.resultDetail(row({ toolName: "report_diagnosis", structured: { entity: "稻飞虱" }, output: "诊断结论：稻飞虱" }))).toBe("诊断结论：稻飞虱");
    const prev = toolPresentation("report_prevention");
    expect(prev?.hiddenWhenDone).toBeUndefined();
    expect(prev?.resultDetail(row({ toolName: "report_prevention", structured: { plans: [{ name: "吡蚜酮" }] } }))).toBe("1 条建议");
  });

  it("历史旧工具仍可呈现；完成后是否隐藏工具行由契约声明", () => {
    expect(toolPresentation("show_sources")?.hiddenWhenDone).toBe(true);
    expect(toolPresentation("show_sources")?.resultDetail(row({ toolName: "show_sources", structured: { items: [1, 2] } }))).toBe("2 条来源");
    expect(TOOL_PRESENTATION.get_sensor_data?.hiddenWhenDone).toBe(true);
    expect(TOOL_PRESENTATION.get_camera_snapshot?.hiddenWhenDone).toBe(true);
    expect(TOOL_PRESENTATION.propose_memory?.hiddenWhenDone).toBeUndefined();
    expect(TOOL_PRESENTATION.report_diagnosis?.hiddenWhenDone).toBeUndefined();
    expect(TOOL_PRESENTATION.report_prevention?.hiddenWhenDone).toBeUndefined();
  });

  it("projection 只把通过 schema 的结构化结果落成专用行", () => {
    const p = createProjection();
    p.beginPrompt({ turnId: "t1", text: "看图", assetIds: [], assetMeta: [], at: 1 });
    p.onEvent({ type: "tool_execution_start", toolCallId: "c1", toolName: "report_diagnosis", args: {} });
    p.onEvent({
      type: "tool_execution_end",
      toolCallId: "c1",
      toolName: "report_diagnosis",
      result: { content: [{ type: "text", text: "诊断结论：稻飞虱" }], details: {}, structuredContent: { entity: "稻飞虱" } },
      isError: false,
    });
    p.onEvent({ type: "tool_execution_start", toolCallId: "c2", toolName: "get_sensor_data", args: {} });
    p.onEvent({
      type: "tool_execution_end",
      toolCallId: "c2",
      toolName: "get_sensor_data",
      result: { content: [{ type: "text", text: "读数" }], details: {}, structuredContent: { fields: { airTempC: 1 } } },
      isError: false,
    });
    p.onEvent({ type: "tool_execution_start", toolCallId: "c3", toolName: "report_prevention", args: {} });
    p.onEvent({
      type: "tool_execution_end",
      toolCallId: "c3",
      toolName: "report_prevention",
      result: {
        content: [{ type: "text", text: "防治建议" }],
        details: {},
        structuredContent: {
          title: "防治建议",
          redLineSummary: "已核对名录",
          plans: [{ name: "吡蚜酮", timing: "分蘖期", citationIds: ["c1"], redLineChecked: true }],
          citations: [{ id: "c1", library: "pack", ref: "官方知识库·水稻分区·稻飞虱", title: "方案" }],
        },
      },
      isError: false,
    });
    expect(p.snapshot().map((r) => r.kind)).toEqual(["userInput", "toolCall", "toolCall", "toolCall", "preventionPlan"]);
    const calls = p.snapshot().filter((r) => r.kind === "toolCall");
    expect(isToolHiddenWhenDone(calls[0]!)).toBe(false);
    // 报告工具完成后保留「诊断报告 / 防治建议」行，不被卡片行替代
    expect(isToolHiddenWhenDone(calls[2]!)).toBe(false);
    const prev = p.snapshot().find((r) => r.kind === "preventionPlan");
    if (prev && prev.kind === "preventionPlan") {
      expect(prev.plans[0]?.name).toBe("吡蚜酮");
      expect(prev.citations[0]?.id).toBe("c1");
    }
  });

  it("结果卡与完成后隐藏由呈现契约声明（renderer 不按 toolName 分派）", () => {
    expect(toolResultCard(row({ toolName: "propose_memory", status: "done" }))).toBe("memoryProposal");
    expect(toolResultCard(row({ toolName: "propose_memory", status: "error" }))).toBeNull();
    expect(toolResultCard(row({ toolName: "get_sensor_data", status: "done" }))).toBeNull();
    expect(isToolHiddenWhenDone(row({ toolName: "show_sources", status: "done" }))).toBe(true);
    expect(isToolHiddenWhenDone(row({ toolName: "show_sources", status: "streaming" }))).toBe(false);
    expect(isToolHiddenWhenDone(row({ toolName: "propose_memory", status: "done" }))).toBe(false);
  });
});
