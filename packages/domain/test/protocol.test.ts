/** 协议 schema（票 04）与行 schema 的往返校验。 */
import { describe, expect, it } from "vitest";
import { cleanModelEntry, providerDisplayName, THINK_LEVELS, upsertModelEntry, validateModelEntry } from "../src/protocol.js";
import { formatTokenCount } from "../src/format.js";
import {
  a2mBridgeCommands,
  envelopeSchema,
  installedPackSchema,
  kbEntitySchema,
  kbMetaSchema,
  kbSearchParamsSchema,
  kbSearchResultSchema,
  sessionInitSchema,
  settingsSchema,
  packInfoSchema,
  parseR2mCommand,
  parseR2mResult,
  patchSettings,
  resolveModelConfig,
  effectiveNow,
  r2mCommands,
  r2mResults,
  PROVINCES,
  redlineCheckResultSchema,
} from "../src/protocol.js";
import { conversationRowSchema } from "../src/rows.js";

describe("envelope（票 04 信封）", () => {
  it("req / res / evt 三种信封", () => {
    expect(envelopeSchema.safeParse({ t: "req", id: 1, cmd: "prompt", params: {} }).success).toBe(true);
    expect(envelopeSchema.safeParse({ t: "res", id: 1, ok: true, result: null }).success).toBe(true);
    expect(envelopeSchema.safeParse({ t: "res", id: 1, ok: false, error: { code: "x", message: "y" } }).success).toBe(true);
    expect(envelopeSchema.safeParse({ t: "evt", evt: { type: "rows" } }).success).toBe(true);
    expect(envelopeSchema.safeParse({ t: "nope" }).success).toBe(false);
  });
});

describe("sessionInit（main → agent）", () => {
  const base = {
    sessionId: "s1",
    workspace: { id: "w1", name: "东田", province: "湖南省", address: "村东头" },
    cropPack: { id: "builtin-rice", name: "水稻", crop: "水稻", version: "1.0.0", official: true, libraries: ["shared", "pack", "user-archive"], skills: [], builtin: true },
    model: { baseUrl: "https://x/v1", apiKey: "k", model: "m", contextWindow: 128000, maxOutputTokens: 8192 },
    memories: [{ id: "m1", title: "t", brief: "b", createdAt: 1 }],
    mcpTools: [],
    settings: { today: "2026年11月21日 星期五" },
    history: [],
  };
  it("完整 payload 通过", () => {
    expect(sessionInitSchema.safeParse(base).success).toBe(true);
  });
  it("默认值补齐（memoryEnabled 等）", () => {
    const parsed = sessionInitSchema.parse(base);
    expect(parsed.settings.webSearchEnabled).toBe(true);
    expect(parsed.settings.memoryEnabled).toBe(true);
  });
  it("history 校验为 ConversationRow（拒绝任意对象）", () => {
    expect(sessionInitSchema.safeParse({ ...base, history: [{ nope: 1 }] }).success).toBe(false);
    const row = { kind: "userInput", rowId: 1, turnId: "t", createdAt: 1, text: "hi", assetIds: [] };
    expect(sessionInitSchema.safeParse({ ...base, history: [row] }).success).toBe(true);
  });
});

describe("模型条目表单规则（校验 / 清洗 / 列表更新 / 展示）", () => {
  it("校验：空 ID、同名、非正整数与最大输出 >= 上下文窗口都拒绝", () => {
    const existing = [{ id: "m1" }];
    expect(validateModelEntry({ id: "  ", contextWindow: 128000, maxOutputTokens: 8192 }, existing, null)).toBe("模型 ID 不能为空");
    expect(validateModelEntry({ id: "m1", contextWindow: 128000, maxOutputTokens: 8192 }, existing, null)).toBe("该供应商已存在同名模型 ID");
    expect(validateModelEntry({ id: "m1", contextWindow: 128000, maxOutputTokens: 8192 }, existing, 0)).toBeNull();
    expect(validateModelEntry({ id: "m2", contextWindow: 0, maxOutputTokens: 8192 }, existing, null)).toBe("上下文窗口和最大输出需要填写正整数");
    expect(validateModelEntry({ id: "m2", contextWindow: 8192, maxOutputTokens: 8192 }, existing, null)).toBe("最大输出需要小于上下文窗口");
  });

  it("清洗去空白、空显示名不写字段；列表更新编辑/追加", () => {
    const clean = cleanModelEntry({ id: " m2 ", name: "   ", contextWindow: 131072, maxOutputTokens: 8192 });
    expect(clean).toEqual({ id: "m2", contextWindow: 131072, maxOutputTokens: 8192 });
    const models = [{ id: "m1", contextWindow: 1000, maxOutputTokens: 100 }];
    expect(upsertModelEntry(models, clean, null)).toEqual([...models, clean]);
    expect(upsertModelEntry(models, clean, 0)).toEqual([clean]);
  });

  it("展示名回退「未命名」；思考档位列与 token 格式化", () => {
    expect(providerDisplayName({ name: "  " })).toBe("未命名");
    expect(providerDisplayName({ name: " DeepSeek " })).toBe("DeepSeek");
    expect([...THINK_LEVELS]).toEqual(["low", "mid", "high"]);
    expect(formatTokenCount(512)).toBe("512");
    expect(formatTokenCount(128000)).toBe("128K");
    expect(formatTokenCount(1_000_000)).toBe("1M");
    expect(formatTokenCount(1_500_000)).toBe("1.5M");
  });
});

describe("r2m 命令在 seam 处解析", () => {
  it("合法参数通过并补齐默认值", () => {
    const parsed = parseR2mCommand("session.send", { sessionId: "s1" });
    expect(parsed.cmd).toBe("session.send");
    expect(parsed.params).toMatchObject({ sessionId: "s1", text: "", assetIds: [] });
  });
  it("未知命令 / 缺参 / 多余字段都拒绝", () => {
    expect(() => parseR2mCommand("nope", {})).toThrow();
    expect(() => parseR2mCommand("session.open", {})).toThrow();
    expect(() => parseR2mCommand("session.open", { id: "s1", extra: true })).toThrow();
  });
});

describe("r2m 命令结果契约（r2mResults）", () => {
  it("每条命令都有结果 schema，结果在 seam 处校验并拒绝坏形状", () => {
    expect(Object.keys(r2mResults).sort()).toEqual(Object.keys(r2mCommands).sort());
    expect(parseR2mResult("session.export", { path: "a.md", images: 2 })).toEqual({ path: "a.md", images: 2 });
    expect(() => parseR2mResult("session.export", { path: "a.md" })).toThrow(/结果不合法/);
    expect(parseR2mResult("device.cameraFrame", { error: "未配置" })).toEqual({ error: "未配置" });
    expect(() => parseR2mResult("device.cameraFrame", { assetId: "a" })).toThrow(/结果不合法/);
  });
});

describe("settings / pack（票 08/21）", () => {
  it("settings 默认值 + 检索面枚举", () => {
    const s = settingsSchema.parse({});
    expect(s.webSearch.mode).toBe("default");
    expect(s.memoryEnabled).toBe(true);
    expect(s.sensorPollSeconds).toBe(2.5);
  });
  it("情境日期：simulatedToday 可设置/清除，effectiveNow 按它算「今天」，非法格式被拒", () => {
    const base = settingsSchema.parse({});
    const withDate = patchSettings(base, { simulatedToday: "2026-08-06" });
    expect(withDate.simulatedToday).toBe("2026-08-06");
    expect(effectiveNow(withDate, new Date("2026-12-30T08:00:00")).getMonth()).toBe(7);
    const cleared = patchSettings(withDate, { simulatedToday: null });
    expect(cleared.simulatedToday).toBeUndefined();
    expect(effectiveNow(cleared, new Date("2026-12-30T08:00:00")).getMonth()).toBe(11);
    expect(() => patchSettings(base, { simulatedToday: "2026/08/06" })).toThrow();
  });
  it("思考档位经 ModelConfig.think 透传（resolveModelConfig）", () => {
    const s = settingsSchema.parse({
      model: {
        providers: [{ id: "p1", name: "P", baseUrl: "https://x/v1", apiKey: "k", models: [{ id: "m1", contextWindow: 1000, maxOutputTokens: 100 }] }],
        activeProviderId: "p1",
        activeModelId: "m1",
        think: "high",
      },
    });
    const cfg = resolveModelConfig(s);
    expect(cfg?.think).toBe("high");
    expect(cfg?.temperature).toBe(0.7);
  });
  it("ModelEntry 可选显示名 name 经 resolveModelConfig 透传", () => {
    const s = settingsSchema.parse({
      model: {
        providers: [{ id: "p1", name: "P", baseUrl: "https://x/v1", apiKey: "k", models: [{ id: "vendor/glm-5.3-flash", name: "GLM 5.3 Flash", contextWindow: 200000, maxOutputTokens: 16384 }] }],
        activeProviderId: "p1",
        activeModelId: "vendor/glm-5.3-flash",
      },
    });
    expect(resolveModelConfig(s)?.name).toBe("GLM 5.3 Flash");
  });
  it("redline.check 桥命令与结果形状（四态 + 名录元数据）", () => {
    const cmd = a2mBridgeCommands["redline.check"].parse({ sessionId: "s1", substances: ["甲胺磷", "三环唑"], crop: "水稻" });
    expect(cmd.substances).toEqual(["甲胺磷", "三环唑"]);
    expect(() => a2mBridgeCommands["redline.check"].parse({ sessionId: "s1", substances: [] })).toThrow();
    const r = redlineCheckResultSchema.parse({
      crop: "水稻",
      effectiveFrom: "2026-07-13",
      source: "公告第1039号",
      judgements: [
        { substance: "甲胺磷", normalized: "甲胺磷", verdict: "PROHIBITED", reason: "禁用", matched: { substance: "甲胺磷", prohibitedScope: "全面禁用", kind: "banned", effectiveFrom: "2026-07-13", source: "公告第1039号" } },
        { substance: "三环唑", normalized: "三环唑", verdict: "NOT_LISTED", reason: "不在名录" },
      ],
    });
    expect(r.judgements.map((j) => j.verdict)).toEqual(["PROHIBITED", "NOT_LISTED"]);
  });
  it("libraries 字段可表达收窄（结构性收窄在包装载与装配层实施，见 librariesForPack）", () => {
    const third = packInfoSchema.parse({ id: "x", name: "x", crop: "x", version: "0.1.0", official: false, libraries: ["user-archive"] });
    expect(third.libraries).toEqual(["user-archive"]);
    const official = packInfoSchema.parse({ id: "y", name: "y", crop: "y", version: "1.0.0", official: true, libraries: ["shared", "pack", "user-archive"] });
    expect(official.libraries).toEqual(["shared", "pack", "user-archive"]);
  });
  it("省份枚举 34 项（ADR-0020）", () => {
    expect(PROVINCES.length).toBe(34);
  });
  it("设备 MCP 配置必须绑定工作区且 id 只能 sensor/camera；通用 MCP 不能绑定工作区（票 43）", () => {
    const base = { id: "sensor", name: "传感器 MCP", transport: "stdio" as const };
    expect(settingsSchema.parse({ mcpServers: [{ ...base, kind: "device", workspaceId: "w1" }] }).mcpServers[0]).toMatchObject({ kind: "device", workspaceId: "w1" });
    expect(() => settingsSchema.parse({ mcpServers: [{ ...base, kind: "device" }] })).toThrow();
    expect(() => settingsSchema.parse({ mcpServers: [{ ...base, kind: "device", workspaceId: "w1", id: "other" }] })).toThrow();
    expect(() => settingsSchema.parse({ mcpServers: [{ ...base, workspaceId: "w1" }] })).toThrow();
    expect(settingsSchema.parse({ mcpServers: [{ ...base }] }).mcpServers[0]).toMatchObject({ kind: "generic", workspaceId: null });
  });
});

describe("kb.search 严格 schema（多作物检索参数透传）", () => {
  it("kb.search 透传 crop / layer / 结构化键，默认 query 为空串", () => {
    const parsed = a2mBridgeCommands["kb.search"].parse({
      sessionId: "s1",
      library: "pack",
      query: "锈病",
      crop: "wheat",
      layer: "L3",
      entityId: "wheat-rust",
      activeIngredient: "三唑酮",
      registrationNumber: "PD20101234",
      foodCategory: "小麦",
      limit: 8,
    });
    expect(parsed).toEqual({
      sessionId: "s1",
      library: "pack",
      query: "锈病",
      crop: "wheat",
      layer: "L3",
      entityId: "wheat-rust",
      activeIngredient: "三唑酮",
      registrationNumber: "PD20101234",
      foodCategory: "小麦",
      limit: 8,
    });
    const noQuery = a2mBridgeCommands["kb.search"].parse({ sessionId: "s1", library: "shared", entityId: "rice-blast" });
    expect(noQuery.query).toBe("");
  });

  it("kbSearchParamsSchema 接受纯结构化键、拒绝未知键/非法枚举/无检索条件", () => {
    expect(kbSearchParamsSchema.parse({ library: "pack", entityId: "rice-blast" }).query).toBe("");
    expect(kbSearchParamsSchema.safeParse({ library: "pack", query: "x", extra: 1 }).success).toBe(false);
    expect(kbSearchParamsSchema.safeParse({ library: "pack", query: "x", crop: "barley" }).success).toBe(false);
    expect(kbSearchParamsSchema.safeParse({ library: "pack", query: "x", layer: "L9" }).success).toBe(false);
    expect(kbSearchParamsSchema.safeParse({ library: "pack", query: "   " }).success).toBe(false);
    expect(kbSearchParamsSchema.safeParse({ library: "pack", query: "" }).success).toBe(false);
    expect(a2mBridgeCommands["kb.search"].safeParse({ sessionId: "s1", library: "pack", query: "" }).success).toBe(false);
  });

  it("检索 layer 枚举为 entities/L0–L4（不含 shared，避免与 library 的 shared 撞名）；结果仍可带 shared 层", () => {
    for (const layer of ["entities", "L0", "L1", "L2", "L3", "L4"]) {
      expect(kbSearchParamsSchema.safeParse({ library: "pack", query: "x", layer }).success).toBe(true);
    }
    // 共享分区由 library:"shared" 表达：layer:"shared" 被查询 schema 拒绝
    expect(kbSearchParamsSchema.safeParse({ library: "shared", query: "x", layer: "shared" }).success).toBe(false);
    // shared 库结果行仍可带 layer:"shared"
    expect(kbSearchResultSchema.parse({ id: "s1", title: "t", snippet: "s", library: "shared", ref: "r", layer: "shared" }).layer).toBe("shared");
    const hit = kbSearchResultSchema.parse({
      id: "l3:rice:doses:1",
      title: "剂量：三环唑",
      snippet: "…",
      library: "pack",
      ref: "GB/T 8321.1 表1",
      versionDate: "2026-12-25",
      crop: "rice",
      layer: "L3",
    });
    expect(hit).toMatchObject({ ref: "GB/T 8321.1 表1", versionDate: "2026-12-25", crop: "rice", layer: "L3" });
  });
});

describe("kb.entities / kb.meta 的 crop 参数与实体形状（strict schema）", () => {
  it("kb.entities 省略 crop 合法（默认 rice），三作物分别通过，非法枚举/多余键/非 strict 被拒", () => {
    expect(parseR2mCommand("kb.entities", {}).params).toEqual({});
    expect(parseR2mCommand("kb.entities", undefined).params).toEqual({});
    for (const crop of ["rice", "wheat", "maize"]) {
      expect(parseR2mCommand("kb.entities", { crop }).params).toEqual({ crop });
    }
    expect(() => parseR2mCommand("kb.entities", { crop: "barley" })).toThrow();
    expect(() => parseR2mCommand("kb.entities", { crop: "wheat", extra: 1 })).toThrow();
    expect(() => parseR2mCommand("kb.entities", { crop: 1 })).toThrow();
  });
  it("kb.meta 同样接受可选 crop 且拒绝未知键", () => {
    expect(parseR2mCommand("kb.meta", {}).params).toEqual({});
    expect(parseR2mCommand("kb.meta", { crop: "maize" }).params).toEqual({ crop: "maize" });
    expect(() => parseR2mCommand("kb.meta", { crop: "potato" })).toThrow();
    expect(() => parseR2mCommand("kb.meta", { crop: "rice", extra: true })).toThrow();
  });
  it("kbEntitySchema 透出 crop、症状/条件/鉴别/出处/缺口；旧负载缺字段默认 rice 与空值", () => {
    const e = kbEntitySchema.parse({
      id: "wheat-stripe-rust",
      name: "小麦条锈病",
      aliases: ["条锈"],
      type: "disease",
      crop: "wheat",
      symptoms: "叶片条状锈斑",
      conditions: "低温高湿",
      differentials: "与叶锈/秆锈区分",
      citations: [{ title: "NY/T 标准", ref: "§1" }],
      gaps: ["缺少田块级阈值"],
    });
    expect(e).toMatchObject({ crop: "wheat", type: "disease", aliases: ["条锈"], gaps: ["缺少田块级阈值"] });
    const legacy = kbEntitySchema.parse({ id: "rice-blast", name: "稻瘟病" });
    expect(legacy).toMatchObject({ crop: "rice", type: "other", partition: "pack", symptoms: "", citations: [], gaps: [] });
    expect(kbEntitySchema.safeParse({ id: "x", name: "x", crop: "potato" }).success).toBe(false);
  });
  it("kbMetaSchema 保留 shared 名录信息，crop 缺省为 rice", () => {
    const meta = kbMetaSchema.parse({ banlistCount: 80, banlistEffectiveFrom: "2024-01-01", banlistSource: "公告", seedVersion: "abc" });
    expect(meta.crop).toBe("rice");
    expect(kbMetaSchema.parse({ banlistCount: 80, banlistEffectiveFrom: "2024-01-01", banlistSource: "公告", seedVersion: "abc", crop: "maize" }).crop).toBe("maize");
    expect(kbMetaSchema.safeParse({ banlistCount: 80, banlistEffectiveFrom: "2024-01-01", banlistSource: "公告", seedVersion: "abc", crop: "potato" }).success).toBe(false);
  });
  it("packInfoSchema / installedPackSchema 透出 knowledgePointer：三值合法，第三方为 null 或缺省，非法值拒绝", () => {
    const base = { id: "p", name: "p", crop: "水稻", version: "1.0.0", official: true };
    for (const pointer of ["rice", "wheat", "maize"]) {
      expect(packInfoSchema.parse({ ...base, knowledgePointer: pointer }).knowledgePointer).toBe(pointer);
    }
    expect(packInfoSchema.parse({ ...base, official: false, libraries: ["user-archive"], knowledgePointer: null }).knowledgePointer).toBeNull();
    expect(packInfoSchema.parse(base).knowledgePointer).toBeUndefined();
    expect(installedPackSchema.parse({ ...base, knowledgePointer: "maize", installedAt: 1 }).knowledgePointer).toBe("maize");
    expect(packInfoSchema.safeParse({ ...base, knowledgePointer: "potato" }).success).toBe(false);
    expect(packInfoSchema.safeParse({ ...base, knowledgePointer: "shared" }).success).toBe(false);
  });
});

describe("conversationRow（8 种行）", () => {
  const base = { rowId: 1, turnId: "t", createdAt: 1 };
  it("userInput", () => {
    expect(conversationRowSchema.safeParse({ ...base, kind: "userInput", text: "hi", assetIds: [] }).success).toBe(true);
  });
  it("diagnosis 卡缺省字段补齐", () => {
    const r = conversationRowSchema.parse({ ...base, kind: "diagnosis", card: { entity: "稻瘟病", confidence: 0.5, crop: "水稻" } });
    if (r.kind === "diagnosis") {
      expect(r.card.evidence).toEqual([]);
      expect(r.card.refused).toBe(false);
    }
  });
  it("diagnosis 卡与 preventionPlan 行是两个独立结构（diagnosis 可兼容旧卡 prevention）", () => {
    const legacy = conversationRowSchema.parse({
      ...base,
      kind: "diagnosis",
      card: {
        entity: "稻飞虱",
        confidence: 0.86,
        crop: "水稻",
        prevention: {
          plans: [{ name: "吡蚜酮", timing: "分蘖期达标防治", citationIds: ["c1"], redLineChecked: true }],
          redLineSummary: "已核对现行禁限用名录（公告第 1039 号）",
        },
      },
    });
    if (legacy.kind === "diagnosis") {
      expect(legacy.card.prevention?.plans[0]?.redLineChecked).toBe(true);
      expect(legacy.card.prevention?.plans[0]?.name).toBe("吡蚜酮");
    }
    const row = conversationRowSchema.parse({
      ...base,
      kind: "preventionPlan",
      plans: [{ name: "吡蚜酮", timing: "分蘖期达标防治", citationIds: ["c1"], redLineChecked: true }],
      redLineSummary: "已核对现行禁限用名录（公告第 1039 号）",
      citations: [{ id: "c1", library: "pack", ref: "官方知识库·水稻分区·稻飞虱", title: "方案" }],
    });
    if (row.kind === "preventionPlan") {
      expect(row.plans[0]?.name).toBe("吡蚜酮");
      expect(row.citations[0]?.id).toBe("c1");
    }
  });
  it("未知 kind 拒绝（封闭增量集）", () => {
    expect(conversationRowSchema.safeParse({ ...base, kind: "unicorn" }).success).toBe(false);
  });
  it("consultation 行已移除（删多专家会诊）", () => {
    expect(conversationRowSchema.safeParse({ ...base, kind: "consultation", state: { status: "running" } }).success).toBe(false);
  });
});
