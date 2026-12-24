/** 协议 schema（票 04）与行 schema 的往返校验。 */
import { describe, expect, it } from "vitest";
import { envelopeSchema, sessionInitSchema, settingsSchema, packInfoSchema, parseR2mCommand, PROVINCES } from "../src/protocol.js";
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

describe("settings / pack（票 08/21）", () => {
  it("settings 默认值 + 检索面枚举", () => {
    const s = settingsSchema.parse({});
    expect(s.webSearch.mode).toBe("default");
    expect(s.memoryEnabled).toBe(true);
    expect(s.sensorPollSeconds).toBe(2.5);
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
});

describe("conversationRow（7 种行）", () => {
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
  it("diagnosis 卡与防治决策分块（2026-12-22 新框架）", () => {
    const r = conversationRowSchema.parse({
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
    if (r.kind === "diagnosis") {
      expect(r.card.prevention?.plans[0]?.redLineChecked).toBe(true);
      // 诊断结论与防治方案是两个独立结构（分块）
      expect(r.card.prevention?.plans[0]?.name).toBe("吡蚜酮");
    }
  });
  it("未知 kind 拒绝（封闭增量集）", () => {
    expect(conversationRowSchema.safeParse({ ...base, kind: "unicorn" }).success).toBe(false);
  });
  it("consultation 行已移除（删多专家会诊）", () => {
    expect(conversationRowSchema.safeParse({ ...base, kind: "consultation", state: { status: "running" } }).success).toBe(false);
  });
});
