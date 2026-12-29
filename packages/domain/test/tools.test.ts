/** 设备工具消费结构化结果（C4）：不解析 asset:<id> 字符串约定，不重复 JSON.parse。 */
import { describe, expect, it, vi } from "vitest";
import { searchWeb } from "../src/web-search.js";
import type { KbSearchParams, KbSearchResult } from "../src/protocol.js";
import {
  buildToolset,
  makeArchiveSearchTool,
  makeGetCameraSnapshotTool,
  makeGetSensorDataTool,
  makeReportDiagnosisTool,
  makeReportPreventionTool,
  type AgentBridge,
  type ToolDeps,
} from "../src/tools.js";

function deps(overrides: Partial<AgentBridge> = {}, extra: Partial<ToolDeps> = {}): ToolDeps {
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
    devices: { sensor: false, camera: false },
    memoryAvailable: false,
    memoryWritable: false,
    official: true,
    cropLabel: "水稻",
    ...extra,
  };
}

const fields = { airTempC: 26.8, airHumidityPct: 72.5, leafWetnessPct: 18.3, lightUmol: 842, soilTempC: 24.1, soilHumidityPct: 58 };

it("自建搜索失败或配置缺失时，查询词只发往指定服务", async () => {
  const fetch = vi.fn().mockRejectedValue(new Error("离线"));
  vi.stubGlobal("fetch", fetch);
  try {
    const options = { query: "叶片", limit: 3, mode: "custom" as const };
    await searchWeb(options);
    expect(fetch).not.toHaveBeenCalled();
    const outcome = await searchWeb({ ...options, customSearxngUrl: "https://example.test" });
    expect(outcome.failures).toEqual(["离线"]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toMatch(/^https:\/\/example\.test\/search/);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("archive_search 多作物检索契约", () => {
  it("crop / layer / 结构化键全链路透传到 bridge，结果保留 ref/versionDate/crop/layer", async () => {
    const calls: KbSearchParams[] = [];
    const hit: KbSearchResult = {
      id: "l3:rice:doses:1",
      title: "剂量：三环唑",
      snippet: "防治稻瘟病",
      library: "pack",
      ref: "GB/T 8321.1 表1",
      versionDate: "2026-12-25",
      crop: "rice",
      layer: "L3",
    };
    const tool = makeArchiveSearchTool(
      deps({
        kbSearch: async (p) => {
          calls.push(p);
          return [hit];
        },
      }),
    );
    const r = await tool.execute(
      "c1",
      {
        library: "pack",
        query: "三环唑",
        crop: "rice",
        layer: "L3",
        entityId: "rice-blast",
        activeIngredient: "三环唑",
        registrationNumber: "PD20101234",
        foodCategory: "稻谷",
        limit: 6,
      },
      undefined,
    );
    expect(r.isError).not.toBe(true);
    expect(calls).toEqual([
      {
        library: "pack",
        query: "三环唑",
        limit: 6,
        crop: "rice",
        layer: "L3",
        entityId: "rice-blast",
        activeIngredient: "三环唑",
        registrationNumber: "PD20101234",
        foodCategory: "稻谷",
      },
    ]);
    const text = r.content[0]?.type === "text" ? r.content[0].text : "";
    expect(text).toContain("GB/T 8321.1 表1");
    expect(text).toContain("分区 rice");
    expect(text).toContain("层 L3");
    expect(text).toContain("数据版本 2026-12-25");
    expect(r.structuredContent).toEqual([hit]);
  });

  it("纯结构化键（无 query）可检索；JSON schema 只要求 library 且暴露 crop/layer 枚举", async () => {
    const calls: KbSearchParams[] = [];
    const tool = makeArchiveSearchTool(
      deps({
        kbSearch: async (p) => {
          calls.push(p);
          return [];
        },
      }),
    );
    const params = tool.parameters as {
      required?: string[];
      properties?: Record<string, { enum?: string[] }>;
    };
    expect(params.required).toEqual(["library"]);
    expect(params.properties?.crop?.enum).toEqual(["rice", "wheat", "maize"]);
    expect(params.properties?.layer?.enum).toEqual(["entities", "L0", "L1", "L2", "L3", "L4"]);
    expect(params.properties?.entityId).toBeDefined();
    expect(params.properties?.activeIngredient).toBeDefined();
    expect(params.properties?.registrationNumber).toBeDefined();
    expect(params.properties?.foodCategory).toBeDefined();

    const r = await tool.execute("c2", { library: "shared", entityId: "rice-blast" }, undefined);
    expect(r.isError).not.toBe(true);
    expect(calls).toEqual([{ library: "shared", query: "", entityId: "rice-blast" }]);
  });

  it("严格 schema 拒绝未知键 / 非法 crop / 无检索条件，不调用 bridge", async () => {
    const calls: KbSearchParams[] = [];
    const tool = makeArchiveSearchTool(
      deps({
        kbSearch: async (p) => {
          calls.push(p);
          return [];
        },
      }),
    );
    const bad1 = await tool.execute("c3", { library: "pack", query: "x", unknownKey: 1 }, undefined);
    const bad2 = await tool.execute("c4", { library: "pack", query: "x", crop: "barley" }, undefined);
    const bad3 = await tool.execute("c5", { library: "pack" }, undefined);
    expect(bad1.isError).toBe(true);
    expect(bad2.isError).toBe(true);
    expect(bad3.isError).toBe(true);
    expect(calls).toEqual([]);

    // 模型常见的两种参数混淆给出可操作提示
    const missingLibrary = await tool.execute("c6", { crop: "rice", layer: "L2", query: "稻瘟病" }, undefined);
    const missingText = missingLibrary.content[0]?.type === "text" ? missingLibrary.content[0].text : "";
    expect(missingLibrary.isError).toBe(true);
    expect(missingText).toContain("缺少必填参数 library");
    const layerShared = await tool.execute("c7", { library: "pack", query: "x", layer: "shared" }, undefined);
    const layerText = layerShared.content[0]?.type === "text" ? layerShared.content[0].text : "";
    expect(layerShared.isError).toBe(true);
    expect(layerText).toContain('layer 不包含 "shared"');
    expect(calls).toEqual([]);
  });

  it("第三方包（libraries 仅 user-archive）拒绝官方库；user-archive 必须给 query", async () => {
    const calls: KbSearchParams[] = [];
    const tool = makeArchiveSearchTool(
      deps(
        {
          kbSearch: async (p) => {
            calls.push(p);
            return [];
          },
        },
        { libraries: ["user-archive"] },
      ),
    );
    const denied = await tool.execute("c6", { library: "pack", query: "稻瘟病" }, undefined);
    expect(denied.isError).toBe(true);
    expect(calls).toEqual([]);

    const userOnlyKey = await tool.execute("c7", { library: "user-archive", entityId: "rice-blast" }, undefined);
    expect(userOnlyKey.isError).toBe(true);
    expect(calls).toEqual([]);

    const ok = await tool.execute("c8", { library: "user-archive", query: "本地笔记" }, undefined);
    expect(ok.isError).not.toBe(true);
    expect(calls).toEqual([{ library: "user-archive", query: "本地笔记" }]);
  });
});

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

  it("report_diagnosis 只产出诊断结论，不含 prevention，并兼容网关把嵌套参数序列化为字符串", async () => {
    const tool = makeReportDiagnosisTool();
    const params = tool.parameters as { type?: string; properties?: Record<string, { type?: string }>; required?: string[] };
    expect(params.type).toBe("object");
    expect(params.properties?.confidence?.type).toBe("number");
    expect(params.properties?.evidence?.type).toBe("array");
    expect(params.properties?.prevention).toBeUndefined();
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
        caveats: "[\"照片模糊\"]",
        refused: "false",
      },
      undefined,
    );
    expect(r.isError).not.toBe(true);
    expect(r.structuredContent).toMatchObject({ entity: "稻瘟病", confidence: 0.75, refused: false });
  });

  it("report_prevention 单独暴露 JSON Schema，校验 citationIds 必须指向 citations[].id 且带剂量必须有出处", async () => {
    const tool = makeReportPreventionTool();
    const params = tool.parameters as { type?: string; properties?: Record<string, { type?: string; default?: unknown }> };
    expect(params.properties?.plans?.type).toBe("array");
    expect(params.properties?.citations?.type).toBe("array");
    expect((params.properties?.plans as { default?: unknown } | undefined)?.default).toEqual([]);

    const dangling = await tool.execute(
      "p1",
      {
        plans: [{ name: "三环唑", dosage: "每亩 20 克", citationIds: ["c4"], redLineChecked: true }],
        citations: [],
      },
      undefined,
    );
    expect(dangling.isError).toBe(true);
    const danglingText = dangling.content[0]?.type === "text" ? dangling.content[0].text : "";
    expect(danglingText).toContain("citations 中不存在的 id");

    const noSource = await tool.execute(
      "p2",
      {
        plans: [{ name: "三环唑", dosage: "每亩 20 克", citationIds: [], redLineChecked: true }],
      },
      undefined,
    );
    expect(noSource.isError).toBe(true);
    const noSourceText = noSource.content[0]?.type === "text" ? noSource.content[0].text : "";
    expect(noSourceText).toContain("带剂量的方案未标注出处");

    const ok = await tool.execute(
      "p3",
      {
        plans: [{ name: "三环唑", dosage: "每亩 20 克", citationIds: ["c1"], redLineChecked: true }],
        citations: [{ id: "c1", library: "pack", ref: "GB/T 8321.1 表1", title: "标准" }],
        redLineSummary: "已核对现行禁限用名录",
      },
      undefined,
    );
    expect(ok.isError).not.toBe(true);
    expect(ok.structuredContent).toMatchObject({ plans: [{ name: "三环唑" }], redLineSummary: "已核对现行禁限用名录" });
  });

  it("默认区/关闭记忆时不暴露 propose_memory；有工作区时可提议记忆", () => {
    const namesWithout = buildToolset(deps()).map((t) => t.name);
    expect(namesWithout).not.toContain("propose_memory");
    expect(namesWithout).not.toContain("recall_memory");
    const namesWith = buildToolset(deps({}, { memoryAvailable: true, memoryWritable: true })).map((t) => t.name);
    expect(namesWith).toContain("propose_memory");
    expect(namesWith).toContain("recall_memory");
  });

  it("propose_memory 校验结构化正文：拒绝空标题与非对象/字段类型错误", async () => {
    const tool = buildToolset(deps({}, { memoryWritable: true })).find((t) => t.name === "propose_memory")!;
    const badBody = await tool.execute("c1", { title: "病例", brief: "b", body: { entity: 123 } }, undefined);
    expect(badBody.isError).toBe(true);
    const badTitle = await tool.execute("c2", { title: "  ", brief: "b", body: {} }, undefined);
    expect(badTitle.isError).toBe(true);
    const ok = await tool.execute("c3", { title: " 病例 ", brief: " 简述 ", body: { entity: "稻瘟病", confidence: 0.8 } }, undefined);
    expect(ok.isError).not.toBe(true);
    expect(ok.structuredContent).toMatchObject({ title: "病例", brief: "简述", body: { entity: "稻瘟病" } });
  });

  it("出处规则搬到 report_diagnosis 工具（2026-12-27 精简）：官方包列出 shared/pack 写法，第三方包只列本地/联网/记忆，字段说明在 schema", () => {
    const official = buildToolset(deps()).find((t) => t.name === "report_diagnosis")!;
    expect(official.description).toContain("官方·作物分区：水稻最小诊断框架");
    expect(official.description).toContain("GB/T 8321.x 表/行");
    expect(official.description).toContain("citationIds");
    const schema = official.parameters as {
      properties: Record<string, { description?: string; items?: { properties: Record<string, { description?: string }> } }>;
    };
    expect(schema.properties["citations"]?.items?.properties["library"]?.description).toContain("shared");
    const third = buildToolset(deps({}, { official: false, cropLabel: "小麦", libraries: ["user-archive"] })).find((t) => t.name === "report_diagnosis")!;
    expect(third.description).not.toContain("官方·作物分区");
    expect(third.description).toContain("只能取 user-archive");
  });

  it("设备工具按会话所属工作区的设备配置注册（票 43）：没配不注册，只配传感器只注册 get_sensor_data", () => {
    const none = buildToolset(deps()).map((t) => t.name);
    expect(none).not.toContain("get_sensor_data");
    expect(none).not.toContain("get_camera_snapshot");

    const sensorOnly = buildToolset(deps({}, { devices: { sensor: true, camera: false } })).map((t) => t.name);
    expect(sensorOnly).toContain("get_sensor_data");
    expect(sensorOnly).not.toContain("get_camera_snapshot");

    const both = buildToolset(deps({}, { devices: { sensor: true, camera: true } })).map((t) => t.name);
    expect(both).toContain("get_sensor_data");
    expect(both).toContain("get_camera_snapshot");
  });
});
