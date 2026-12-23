/** 提示词装配（票 07/41）+ 历史重建（票 05/24）。 */
import { describe, expect, it } from "vitest";
import { assembleSystemPrompt, librariesForPack } from "../src/prompt.js";
import { rowsToMessages } from "../src/messages.js";
import { sessionInitSchema, type SessionInit } from "../src/protocol.js";
import type { ConversationRow } from "../src/rows.js";

function baseInit(): SessionInit {
  return sessionInitSchema.parse({
    sessionId: "s1",
    workspace: null,
    cropPack: { id: "builtin-rice", name: "水稻", crop: "水稻", version: "1.0.0", official: true, libraries: ["shared", "pack", "user-archive"], skills: [], builtin: true },
    model: { baseUrl: "https://x/v1", apiKey: "k", model: "m", contextWindow: 128000, maxOutputTokens: 8192 },
    memories: [],
    mcpTools: [],
    settings: { today: "2026年11月21日 星期五" },
    history: [],
  });
}

describe("系统提示词分段（票 07/41，2026-12-22 新框架）", () => {
  it("身份段 = 多源信息整合者 + 官方红线校验者；无 12316、无外部转介", () => {
    const prompt = assembleSystemPrompt(baseInit());
    expect(prompt).toContain("多源信息整合者");
    expect(prompt).toContain("官方红线校验者");
    expect(prompt).not.toContain("12316");
    expect(prompt).toContain("不转人工");
  });

  it("通用诊断流程含排除非病害；联网为主渠道；本地资料须核对名录", () => {
    const prompt = assembleSystemPrompt(baseInit());
    expect(prompt).toContain("排除非病害");
    expect(prompt).toContain("L1 非病害排除层");
    expect(prompt).toContain("联网");
    expect(prompt).toContain("主渠道");
    expect(prompt).toContain("user-archive");
    expect(prompt).toContain("禁限用名录");
    expect(prompt).toContain("2026年11月21日");
  });

  it("诊断结论与防治决策分块（prevention 块）", () => {
    const prompt = assembleSystemPrompt(baseInit());
    expect(prompt).toContain("prevention");
    expect(prompt).toContain("分块");
  });

  it("工作区段带省份与田址；默认区声明无地域", () => {
    const withWs = assembleSystemPrompt(
      sessionInitSchema.parse({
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
  });

  it("无检测器段（YOLO 为 v2 可选扩展，v1 不含）", () => {
    const prompt = assembleSystemPrompt(baseInit());
    expect(prompt).not.toContain("近景单叶");
    expect(prompt).not.toContain("检测器");
  });

  it("检索面收窄（ADR-0006）", () => {
    expect(librariesForPack({ ...baseInit().cropPack, official: true })).toEqual(["shared", "pack", "user-archive"]);
    expect(librariesForPack({ ...baseInit().cropPack, official: false })).toEqual(["user-archive"]);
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
