/** 提示词装配（票 07/41）+ 会诊编排的解析器 + 历史重建（票 05/24）。 */
import { describe, expect, it } from "vitest";
import { assembleSystemPrompt, librariesForPack } from "../src/prompt.js";
import { parseExpertReport, DEFAULT_EXPERTS } from "../src/consult.js";
import { rowsToMessages } from "../src/messages.js";
import type { SessionInit } from "../src/protocol.js";
import type { ConversationRow } from "../src/rows.js";

function baseInit(): SessionInit {
  return sessionInitSchemaParse({
    sessionId: "s",
    workspace: null,
    cropPack: { id: "p", name: "水稻", crop: "水稻", version: "1.0.0", official: true, libraries: ["shared", "pack", "user-archive"], skills: [], detector: null, builtin: true },
    model: { baseUrl: "", apiKey: "", model: "m", contextWindow: 100000, maxOutputTokens: 4096 },
    memories: [],
    detector: { available: false },
    mcpTools: [],
    settings: { today: "2026年11月21日 星期五" },
    history: [],
  });
}

// 局部 helper：直接用 zod schema（避免循环 import 类型工具）
import { sessionInitSchema } from "../src/protocol.js";
function sessionInitSchemaParse(v: unknown): SessionInit {
  return sessionInitSchema.parse(v);
}

describe("系统提示词分段（票 07）", () => {
  it("身份段 + 领域规则段常驻", () => {
    const prompt = assembleSystemPrompt(baseInit());
    expect(prompt).toContain("官方资料的检索与解释者");
    expect(prompt).toContain("12316");
    expect(prompt).toContain("禁限用名录");
    expect(prompt).toContain("2026年11月21日");
  });

  it("工作区段带省份与田址；默认区声明无地域", () => {
    const withWs = assembleSystemPrompt(
      sessionInitSchemaParse({
        ...baseInit(),
        workspace: { id: "w", name: "东田", province: "湖南省", address: "村东头" },
        memories: [{ id: "m1", title: "t", brief: "b", createdAt: 1700000000000 }],
      }),
    );
    expect(withWs).toContain("东田");
    expect(withWs).toContain("湖南省");
    expect(withWs).toContain("m1");
    const withoutWs = assembleSystemPrompt(baseInit());
    expect(withoutWs).toContain("默认区");
    expect(withoutWs).not.toContain("记忆清单".repeat(1));
  });

  it("检测器段按可用性切换", () => {
    const withDet = assembleSystemPrompt(
      sessionInitSchemaParse({
        ...baseInit(),
        detector: { available: true, matchesRecommended: true, classes: ["Blasst"], mapping: [], inputSize: 640 },
        cropPack: {
          ...baseInit().cropPack,
          detector: { id: "d", sha256: "x", downloadUrl: "u", inputSize: 640, opset: 12, classes: [{ classId: 10, name: "Blasst", zh: "稻瘟病", entity: "rice-blast", isHealthy: false }] },
        },
      }),
    );
    expect(withDet).toContain("近景单叶");
    const without = assembleSystemPrompt(baseInit());
    expect(without).toContain("未安装");
  });

  it("检索面收窄（ADR-0006）", () => {
    expect(librariesForPack({ ...baseInit().cropPack, official: true })).toEqual(["shared", "pack", "user-archive"]);
    expect(librariesForPack({ ...baseInit().cropPack, official: false })).toEqual(["user-archive"]);
  });
});

describe("专家报告解析（票 18）", () => {
  it("fenced json → 结构化字段", () => {
    const report = parseExpertReport('分析如下。\n```json\n{"verdict": "稻瘟病", "confidence": 0.7, "rationale": "梭形斑", "citations": ["GB/T"]}\n```');
    expect(report.verdict).toBe("稻瘟病");
    expect(report.confidence).toBe(0.7);
  });
  it("无格式 → 自由文本兜底", () => {
    const report = parseExpertReport("我觉得像纹枯病");
    expect(report.verdict).toContain("未按格式");
    expect(report.rationale).toContain("纹枯病");
  });
  it("内置三专家（GLOSSARY：病理/昆虫/栽培营养）", () => {
    expect(DEFAULT_EXPERTS.map((e) => e.name)).toEqual(["植物病理专家", "昆虫专家", "栽培营养专家"]);
  });
});

describe("历史重建（票 40：行本身就是存下来的投影结果）", () => {
  it("userInput/assistantText/toolCall → 消息序列", async () => {
    const rows = [
      { kind: "userInput", rowId: 1, turnId: "t1", createdAt: 1, text: "这是什么病", assetIds: [] },
      { kind: "assistantText", rowId: 2, turnId: "t1", createdAt: 2, text: "查一下", status: "done" },
      { kind: "toolCall", rowId: 3, turnId: "t1", createdAt: 3, toolName: "archive_search", label: "知识库检索", args: { query: "x" }, status: "done", output: "命中" },
      { kind: "assistantText", rowId: 4, turnId: "t1", createdAt: 4, text: "是稻瘟病", status: "done" },
    ] as unknown as ConversationRow[];
    const msgs = await rowsToMessages(rows, async () => null);
    const roles = msgs.map((m) => m.role);
    expect(roles).toEqual(["user", "assistant", "toolResult", "assistant"]);
  });

  it("中断轮保留半截文本并标注", async () => {
    const rows = [
      { kind: "userInput", rowId: 1, turnId: "t1", createdAt: 1, text: "hi", assetIds: [] },
      { kind: "assistantText", rowId: 2, turnId: "t1", createdAt: 2, text: "半截", status: "interrupted" },
    ] as unknown as ConversationRow[];
    const msgs = await rowsToMessages(rows, async () => null);
    const last = msgs[msgs.length - 1];
    if (last && last.role === "assistant") {
      expect(last.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("被用户中断") });
    }
  });
});
