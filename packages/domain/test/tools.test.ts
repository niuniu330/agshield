/** 设备工具消费结构化结果（C4）：不解析 asset:<id> 字符串约定，不重复 JSON.parse。 */
import { describe, expect, it } from "vitest";
import { makeGetCameraSnapshotTool, makeGetSensorDataTool, makeReportDiagnosisTool, type AgentBridge, type ToolDeps } from "../src/tools.js";

function deps(overrides: Partial<AgentBridge> = {}): ToolDeps {
  const bridge: AgentBridge = {
    kbSearch: async () => [],
    memoryRecall: async () => null,
    mcpCall: async () => ({ content: [], isError: false }),
    assetRead: async () => null,
    ...overrides,
  };
  return {
    bridge,
    libraries: ["shared", "pack", "user-archive"],
    webSearch: { enabled: false, mode: "default" },
    mcpTools: [],
    memoryAvailable: false,
  };
}

const fields = { airTempC: 26.8, airHumidityPct: 72.5, leafWetnessPct: 18.3, lightUmol: 842, soilTempC: 24.1, soilHumidityPct: 58 };

describe("设备工具消费结构化结果", () => {
  it("get_sensor_data 优先读 structuredContent", async () => {
    const tool = makeGetSensorDataTool(
      deps({ mcpCall: async () => ({ content: [], isError: false, structuredContent: { ...fields, capturedAt: 1700000000000 } }) }),
    );
    const r = await tool.execute("c1", {}, undefined);
    expect(r.isError).not.toBe(true);
    expect(r.structuredContent).toEqual({ fields, capturedAt: 1700000000000 });
    const text = r.content[0];
    expect(text?.type === "text" ? text.text : "").toContain("26.8");
  });

  it("get_sensor_data 兼容只回文本 JSON 的设备", async () => {
    const tool = makeGetSensorDataTool(
      deps({ mcpCall: async () => ({ content: [{ type: "text", text: JSON.stringify(fields) }], isError: false }) }),
    );
    const r = await tool.execute("c1", {}, undefined);
    expect(r.isError).not.toBe(true);
    expect(r.structuredContent).toMatchObject({ fields });
  });

  it("get_camera_snapshot 读 structuredContent.assetId 并取图", async () => {
    const tool = makeGetCameraSnapshotTool(
      deps({
        mcpCall: async () => ({ content: [{ type: "text", text: "已抓取摄像头帧" }], isError: false, structuredContent: { assetId: "a1" } }),
        assetRead: async () => ({ data: "QUJD", mimeType: "image/jpeg" }),
      }),
    );
    const r = await tool.execute("c2", {}, undefined);
    expect(r.isError).not.toBe(true);
    expect(r.structuredContent).toMatchObject({ assetId: "a1" });
    expect(r.content.some((c) => c.type === "image")).toBe(true);
  });

  it("get_camera_snapshot 缺 assetId 时明确失败", async () => {
    const tool = makeGetCameraSnapshotTool(deps({ mcpCall: async () => ({ content: [], isError: false }) }));
    const r = await tool.execute("c2", {}, undefined);
    expect(r.isError).toBe(true);
  });

  it("report_diagnosis 暴露合法 JSON Schema，并兼容网关把嵌套参数序列化为字符串", async () => {
    const tool = makeReportDiagnosisTool();
    const params = tool.parameters as { type?: string; properties?: Record<string, { type?: string }>; required?: string[] };
    expect(params.type).toBe("object");
    expect(params.properties?.confidence?.type).toBe("number");
    expect(params.properties?.evidence?.type).toBe("array");
    expect(params.properties?.prevention?.type).toBe("object");
    expect(params.required).toEqual(["entity", "crop", "confidence"]);

    const r = await tool.execute(
      "c3",
      {
        entity: "稻瘟病",
        crop: "水稻",
        confidence: "0.75",
        evidence: "[\"梭形病斑\"]",
        differentials: "[]",
        citations: "[]",
        prevention: "{\"plans\":[{\"name\":\"三环唑\",\"citationIds\":[],\"redLineChecked\":true}]}",
        caveats: "[\"照片模糊\"]",
        refused: "false",
      },
      undefined,
    );
    expect(r.isError).not.toBe(true);
    expect(r.structuredContent).toMatchObject({ entity: "稻瘟病", confidence: 0.75, refused: false });
  });
});
