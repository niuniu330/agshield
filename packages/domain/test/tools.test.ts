/** 设备工具消费结构化结果（C4）：不解析 asset:<id> 字符串约定，不重复 JSON.parse。 */
import { describe, expect, it, vi } from "vitest";
import { searchWeb } from "../src/web-search.js";
import type { KbSearchParams, KbSearchResult } from "../src/protocol.js";
import { createEvidenceLedger } from "../src/report.js";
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
    // 共享账本：每轮开始重置「本轮已出卡」标记（与 session 的行为一致），出处/红线判定跨轮保留
    const ledger = createEvidenceLedger();
    const tool = makeReportPreventionTool(true, "水稻", ledger);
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

    ledger.beginTurn();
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

    // 红线必须先用 check_redline 核对：未核对时即使模型自报 redLineChecked=true 也拒绝
    ledger.beginTurn();
    const unchecked = await tool.execute(
      "p3",
      {
        plans: [{ name: "三环唑", dosage: "每亩 20 克", citationIds: ["c1"], redLineChecked: true }],
        citations: [{ id: "c1", library: "pack", ref: "GB/T 8321.1 表1", title: "标准" }],
        redLineSummary: "已核对现行禁限用名录",
      },
      undefined,
    );
    expect(unchecked.isError).toBe(true);
    const uncheckedText = unchecked.content[0]?.type === "text" ? unchecked.content[0].text : "";
    expect(uncheckedText).toContain("未先用 check_redline 核对");
  });

  it("check_redline 四态判定进账本后，report_prevention 回填 redLineChecked 与红线条；PROHIBITED 拒绝", async () => {
    const ledger = createEvidenceLedger();
    const redlineCheck = async (p: { substances: string[] }) => ({
      crop: "水稻",
      effectiveFrom: "2026-07-13",
      source: "农业农村部公告第1039号",
      versionDate: "2026-12-25",
      judgements: p.substances.map((s) =>
        s === "甲胺磷"
          ? { substance: s, normalized: s, verdict: "PROHIBITED" as const, reason: "列入全面禁用名单", matched: { substance: s, prohibitedScope: "全面禁用", kind: "banned" as const, effectiveFrom: "2026-07-13", source: "公告第1039号" } }
          : { substance: s, normalized: s, verdict: "NOT_LISTED" as const, reason: "不在现行禁限用名录内" },
      ),
    });
    const base = deps({ kbSearch: async () => [], redlineCheck }, { ledger });
    const tools = buildToolset(base);
    const check = tools.find((t) => t.name === "check_redline")!;
    expect(check).toBeDefined();
    const checkRes = await check.execute("r1", { substances: ["三环唑", "甲胺磷"] }, undefined);
    expect(checkRes.isError).not.toBe(true);
    expect(ledger.redlineFor(["三环唑"])[0]?.verdict).toBe("NOT_LISTED");

    const prev = tools.find((t) => t.name === "report_prevention")!;
    // 禁用成分进方案 → 拒绝
    const banned = await prev.execute(
      "p1",
      { plans: [{ name: "甲胺磷", activeIngredient: "甲胺磷", dosage: "每亩 100 毫升", citationIds: ["c1"] }], citations: [{ id: "c1", library: "pack", ref: "x", title: "y" }] },
      undefined,
    );
    expect(banned.isError).toBe(true);
    expect(banned.content[0]?.type === "text" ? banned.content[0].text : "").toContain("PROHIBITED");

    // 已核对成分：redLineChecked 由工具回填，模型手填 false 也会被覆盖为 true
    ledger.beginTurn();
    const ok = await prev.execute(
      "p2",
      {
        plans: [
          { name: "三环唑 30% 悬浮剂", activeIngredient: "三环唑", dosage: "每亩 50 克", citationIds: ["c1"], redLineChecked: false },
          { name: "病情监测与复治", timing: "分蘖期至破口前", citationIds: ["c1"] },
        ],
        citations: [{ id: "c1", library: "pack", ref: "x", title: "y" }],
      },
      undefined,
    );
    expect(ok.isError).not.toBe(true);
    const card = ok.structuredContent as { plans: Array<{ name: string; redLineChecked: boolean }>; redLineSummary?: string };
    expect(card.plans[0]?.redLineChecked).toBe(true);
    expect(card.plans[1]?.redLineChecked).toBe(false);
    expect(card.redLineSummary).toContain("check_redline");
    expect(card.redLineSummary).toContain("NOT_LISTED");
  });

  it("只写名称的药剂方案同样参与红线核对；农艺措施不参与", async () => {
    const ledger = createEvidenceLedger();
    const redlineCheck = async (p: { substances: string[] }) => ({
      crop: "水稻",
      effectiveFrom: "2026-07-13",
      source: "农业农村部公告第1039号",
      judgements: p.substances.map((s) => ({ substance: s, normalized: s, verdict: "NOT_LISTED" as const, reason: "不在现行禁限用名录内" })),
    });
    const tools = buildToolset(deps({ kbSearch: async () => [], redlineCheck }, { ledger }));
    const check = tools.find((t) => t.name === "check_redline")!;
    await check.execute("r1", { substances: ["三环唑"] }, undefined);
    const prev = tools.find((t) => t.name === "report_prevention")!;
    const res = await prev.execute(
      "p1",
      {
        plans: [
          // 模型没填 activeIngredient、也没给剂量（库里无剂量），只写了名称：仍必须核对红线
          { name: "三环唑（保护性）", timing: "叶瘟初见病斑即施药", citationIds: ["c1"] },
          { name: "病情监测与二次施药决策（农艺措施）", timing: "施药后 7 天复查", citationIds: ["c1"] },
        ],
        citations: [{ id: "c1", library: "pack", ref: "x", title: "y" }],
      },
      undefined,
    );
    expect(res.isError).not.toBe(true);
    const card = res.structuredContent as { plans: Array<{ name: string; redLineChecked: boolean }>; redLineSummary?: string };
    expect(card.plans[0]?.redLineChecked).toBe(true);
    expect(card.plans[1]?.redLineChecked).toBe(false);
    expect(card.redLineSummary).toContain("check_redline");
    expect(card.redLineSummary).toContain("三环唑（保护性）");
  });

  it("只写名称的药剂方案未核对红线时，报告工具拒绝出卡", async () => {
    const tools = buildToolset(deps({ kbSearch: async () => [] }));
    const prev = tools.find((t) => t.name === "report_prevention")!;
    const res = await prev.execute(
      "p1",
      { plans: [{ name: "吡唑醚菌酯（治疗性）", timing: "发病初期", citationIds: ["c1"] }], citations: [{ id: "c1", library: "pack", ref: "x", title: "y" }] },
      undefined,
    );
    expect(res.isError).toBe(true);
    const text = res.content[0]?.type === "text" ? res.content[0].text : "";
    expect(text).toContain("未先用 check_redline 核对");
  });

  it("citations 只给 citeId（不给 ref/title）也能出卡并被回填；缺 ref/title 的未核验引用被剔除", async () => {
    const hit: KbSearchResult = {
      id: "entity:maize:maize-fall-armyworm",
      title: "草地贪夜蛾（秋粘虫）",
      snippet: "幼虫藏心叶内取食",
      library: "pack",
      ref: "官方知识库·玉米分区·草地贪夜蛾",
      versionDate: "2026-12-30",
      crop: "maize",
      layer: "entities",
    };
    const ledger = createEvidenceLedger();
    const tools = buildToolset(deps({ kbSearch: async () => [hit] }, { ledger }));
    const search = tools.find((t) => t.name === "archive_search")!;
    await search.execute("c1", { library: "pack", query: "草地贪夜蛾" }, undefined);
    const diag = tools.find((t) => t.name === "report_diagnosis")!;
    const ok = await diag.execute(
      "c2",
      // 只给 citeId：library/ref/title 全部省略，由工具按检索结果回填（真实会话里模型的写法）
      { entity: "草地贪夜蛾", crop: "玉米", confidence: 0.8, citations: [{ id: "c1", citeId: "entity:maize:maize-fall-armyworm" }] },
      undefined,
    );
    expect(ok.isError).not.toBe(true);
    const card = ok.structuredContent as { citations: Array<{ ref: string; title: string; library: string }> };
    expect(card.citations[0]?.ref).toBe("官方知识库·玉米分区·草地贪夜蛾");
    expect(card.citations[0]?.title).toBe("草地贪夜蛾（秋粘虫）");
    expect(card.citations[0]?.library).toBe("pack");

    // citeId 不存在且没给 ref/title → 剔除该引用（不写没有出处的引用），但卡片照常出
    ledger.beginTurn();
    const bogus = await diag.execute(
      "c3",
      { entity: "草地贪夜蛾", crop: "玉米", confidence: 0.8, citations: [{ id: "c1", citeId: "not-a-real-id", library: "pack" }] },
      undefined,
    );
    expect(bogus.isError).not.toBe(true);
    expect((bogus.structuredContent as { citations: unknown[] }).citations).toHaveLength(0);
    expect((bogus.details as { unverifiedCitations: string[] }).unverifiedCitations).toContain("not-a-real-id");
  });

  it("字段不合法被拒时不占位：模型补齐字段重试能正常出卡", async () => {
    const hit: KbSearchResult = {
      id: "entity:maize:maize-fall-armyworm",
      title: "草地贪夜蛾（秋粘虫）",
      snippet: "幼虫藏心叶内取食",
      library: "pack",
      ref: "官方知识库·玉米分区·草地贪夜蛾",
      versionDate: "2026-12-30",
      crop: "maize",
      layer: "entities",
    };
    const ledger = createEvidenceLedger();
    const tools = buildToolset(deps({ kbSearch: async () => [hit] }, { ledger }));
    const search = tools.find((t) => t.name === "archive_search")!;
    await search.execute("c1", { library: "pack", query: "草地贪夜蛾" }, undefined);
    const diag = tools.find((t) => t.name === "report_diagnosis")!;

    // 第一次：confidence 类型不对 → 被拒
    const rejected = await diag.execute(
      "c2",
      { entity: "草地贪夜蛾", crop: "玉米", confidence: "很高" as unknown as number },
      undefined,
    );
    expect(rejected.isError).toBe(true);

    // 第二次：模型补齐字段重试 —— 不应被「本轮已出诊断卡」拦下
    const retry = await diag.execute(
      "c3",
      {
        entity: "草地贪夜蛾",
        crop: "玉米",
        confidence: 0.8,
        citations: [{ id: "c1", citeId: "entity:maize:maize-fall-armyworm" }],
      },
      undefined,
    );
    expect(retry.isError).not.toBe(true);
    expect((retry.details as { skipped?: boolean }).skipped).toBeUndefined();
    expect((retry.structuredContent as { entity: string }).entity).toBe("草地贪夜蛾");

    // 第三次：卡已真的出了 → 才拦
    const third = await diag.execute("c4", { entity: "草地贪夜蛾", crop: "玉米", confidence: 0.8 }, undefined);
    expect((third.details as { skipped?: boolean }).skipped).toBe(true);
  });

  it("citations 传 citeId 时按真实检索结果回填 ref/title/library；自拼 ref 标记无法核验", async () => {
    const hit: KbSearchResult = {
      id: "l3:rice:doses:1",
      title: "剂量：三环唑",
      snippet: "防治稻瘟病",
      library: "pack",
      ref: "GB/T 8321.1 表1",
      versionDate: "2026-12-30",
      crop: "rice",
      layer: "L3",
    };
    const tools = buildToolset(deps({ kbSearch: async () => [hit] }));
    const search = tools.find((t) => t.name === "archive_search")!;
    const s = await search.execute("c1", { library: "pack", query: "三环唑" }, undefined);
    expect(s.content[0]?.type === "text" ? s.content[0].text : "").toContain("citeId=l3:rice:doses:1");

    const diag = tools.find((t) => t.name === "report_diagnosis")!;
    const r = await diag.execute(
      "c2",
      {
        entity: "稻瘟病",
        crop: "水稻",
        confidence: 0.8,
        citations: [
          { id: "c1", citeId: "l3:rice:doses:1", library: "pack", ref: "随便写的", title: "随便写的" },
          { id: "c2", library: "pack", ref: "自己编的出处", title: "编的" },
        ],
      },
      undefined,
    );
    expect(r.isError).not.toBe(true);
    const card = r.structuredContent as { citations: Array<{ id: string; ref: string; title: string }> };
    expect(card.citations[0]).toMatchObject({ ref: "GB/T 8321.1 表1", title: "剂量：三环唑" });
    expect(card.citations[1]?.ref).toBe("自己编的出处");
    expect((r.details as { unverifiedCitations: string[] }).unverifiedCitations).toContain("自己编的出处");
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
    // 自创键（旧跑测里模型写过「红线核对」「cases」）被 strict 拒绝，并提示可用字段
    const invented = await tool.execute("c4", { title: "病例", brief: "b", body: { entity: "稻瘟病", 红线核对: "未禁用", cases: [] } }, undefined);
    expect(invented.isError).toBe(true);
    const inventedText = invented.content[0]?.type === "text" ? invented.content[0].text : "";
    expect(inventedText).toContain("可用字段");
    expect(inventedText).toContain("caveats");
    const ok = await tool.execute("c3", { title: " 病例 ", brief: " 简述 ", body: { entity: "稻瘟病", confidence: 0.8 } }, undefined);
    expect(ok.isError).not.toBe(true);
    expect(ok.structuredContent).toMatchObject({ title: "病例", brief: "简述", body: { entity: "稻瘟病" } });
    // body 的 JSON Schema 真实暴露诊断卡字段（不再只是 {type:"object"}）
    const bodySchema = (tool.parameters as { properties?: { body?: { properties?: Record<string, unknown> } } }).properties?.body;
    expect(bodySchema?.properties?.entity).toBeDefined();
    expect(bodySchema?.properties?.citations).toBeDefined();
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
