/** 提示词装配（票 07/41）+ 历史重建（票 05/24）。 */
import { describe, expect, it } from "vitest";
import { assembleSystemPrompt, cropProfileForPack, librariesForPack } from "../src/prompt.js";
import { rowsToMessages, trimContextMessages } from "../src/messages.js";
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

  it("诊断结论与防治决策分开为两个工具（report_diagnosis / report_prevention）", () => {
    const prompt = assembleSystemPrompt(baseInit());
    expect(prompt).toContain("report_diagnosis");
    expect(prompt).toContain("report_prevention");
    expect(prompt).toContain("互不强制成对");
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

  it("设备与记忆说明不再进系统提示词（票 43/2026-12-27 精简）：工具没注册就不出现，注册了也只由工具描述说", () => {
    const none = assembleSystemPrompt(baseInit());
    const sensorOnly = assembleSystemPrompt(sessionInitSchema.parse({ ...baseInit(), workspace: { id: "w", name: "东田", province: "湖南省" }, devices: { sensor: true, camera: false } }));
    for (const p of [none, sensorOnly]) {
      expect(p).not.toContain("【设备数据】");
      expect(p).not.toContain("get_sensor_data");
      expect(p).not.toContain("get_camera_snapshot");
      expect(p).not.toContain("【记忆保存约束】");
      expect(p).not.toContain("不要提议保存记忆");
      expect(p).not.toContain("【出处格式】");
    }
    // 有记忆只拼清单（id + 标题 + 日期 + 简述），不再写使用说明
    const withMem = assembleSystemPrompt(sessionInitSchema.parse({ ...baseInit(), memories: [{ id: "m1", title: "东田稻飞虱偏重发生", brief: "8 月中旬密度偏高", createdAt: 1700000000000 }] }));
    expect(withMem).toContain("【长期记忆】");
    expect(withMem).toContain("m1｜东田稻飞虱偏重发生");
    expect(withMem).not.toContain("用户显式保存的病例记忆");
    expect(withMem).not.toContain("须核对现行禁限用名录）\n- id");
  });

  it("默认区/第三方包都不出现设备与记忆保存约束文案（由工具面决定；系统提示词保持精简）", () => {
    const third = sessionInitSchema.parse({
      ...baseInit(),
      cropPack: { id: "third-wheat", name: "我的小麦方案", crop: "小麦", version: "0.1.0", official: false, libraries: ["user-archive"], skills: [] },
    });
    for (const p of [assembleSystemPrompt(baseInit()), assembleSystemPrompt(third)]) {
      expect(p).not.toContain("【设备数据】");
      expect(p).not.toContain("【记忆保存约束】");
      expect(p).not.toContain("【出处格式】");
    }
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

describe("三作物提示词装配（2026-12-25 多作物）", () => {
  const cropCases = [
    { code: "rice", name: "水稻", official: { id: "builtin-rice", name: "水稻", crop: "水稻", knowledgePointer: "rice" }, label: "水稻", stage: "破口前 3–5 天", region: "稻区" },
    { code: "wheat", name: "小麦", official: { id: "builtin-wheat", name: "小麦", crop: "小麦", knowledgePointer: "wheat" }, label: "小麦", stage: "抽穗扬花期", region: "麦区" },
    { code: "maize", name: "玉米", official: { id: "builtin-maize", name: "玉米", crop: "玉米", knowledgePointer: "maize" }, label: "玉米", stage: "大喇叭口期", region: "玉米生态区" },
  ] as const;

  for (const c of cropCases) {
    it(`官方 ${c.name} 包：身份、生育期示例、地域提示、citation 文案按作物装配`, () => {
      const pack = sessionInitSchema.parse({
        ...baseInit(),
        workspace: { id: "w", name: "东田", province: "湖南省" },
        cropPack: { ...c.official, version: "1.0.0", official: true, libraries: ["shared", "pack", "user-archive"], skills: [] },
      }).cropPack;
      const prompt = assembleSystemPrompt({ ...baseInit(), workspace: { id: "w", name: "东田", province: "湖南省" }, cropPack: pack });
      expect(prompt).toContain(`你是「Agshield」的${c.label}病虫害诊断助手`);
      expect(prompt).toContain(c.stage);
      expect(prompt).toContain(c.region);
      expect(prompt).toContain("crop/layer");
      expect(prompt).toContain("entityId/activeIngredient/registrationNumber/foodCategory");
      expect(prompt).toContain(`pack 查询限定当前作物包（${c.label}），不跨作物`);
      // 出处写法搬到 report_diagnosis 工具 schema，不再常驻系统提示词
      expect(prompt).not.toContain(`官方知识库·${c.label}分区·实体名`);
      expect(prompt).not.toContain("【出处格式】");
      // 其它作物的身份/分区文案不得泄漏进当前会话提示词
      for (const other of cropCases.filter((o) => o.code !== c.code)) {
        expect(prompt).not.toContain(`Agshield」的${other.label}`);
        expect(prompt).not.toContain(`官方知识库·${other.label}分区`);
        expect(prompt).not.toContain(`pack（官方·作物分区：${other.label}`);
      }
    });
  }

  it("第三方包：不宣称能访问官方知识库，citation 只列本地/联网/记忆；librariesForPack 仍收窄", () => {
    const pack = sessionInitSchema.parse({
      ...baseInit(),
      cropPack: {
        id: "third-wheat",
        name: "我的小麦方案",
        crop: "小麦",
        version: "0.1.0",
        official: false,
        libraries: ["user-archive"],
        skills: [{ name: "s", description: "d", body: "本地方法论", references: [] }],
      },
    }).cropPack;
    const prompt = assembleSystemPrompt({ ...baseInit(), cropPack: pack });
    expect(prompt).toContain("你是「Agshield」的小麦病虫害诊断助手");
    expect(prompt).toContain("第三方技能包");
    expect(prompt).toContain('library:"user-archive"');
    expect(prompt).not.toContain('library:"shared"');
    expect(prompt).not.toContain("官方知识库·");
    expect(prompt).not.toContain("GB/T 8321.x 表/行");
    expect(librariesForPack(pack)).toEqual(["user-archive"]);
    // 第三方包即便带了 pointer，也忽略它并按自身 crop 展示
    expect(cropProfileForPack(pack)).toMatchObject({ code: "wheat", label: "小麦" });
    expect(cropProfileForPack({ ...pack, crop: "谷子", knowledgePointer: "maize" })).toMatchObject({ code: null, label: "谷子" });
  });

  it("未知作物包按 crop 原文展示，不泄漏水稻默认值", () => {
    const pack = sessionInitSchema.parse({
      ...baseInit(),
      cropPack: { id: "third-millet", name: "谷子", crop: "谷子", version: "0.1.0", official: false, libraries: ["user-archive"], skills: [] },
    }).cropPack;
    const profile = cropProfileForPack(pack);
    expect(profile).toMatchObject({ code: null, label: "谷子", regionHint: "谷子产区", stageExamples: "关键生育期" });
    const prompt = assembleSystemPrompt({ ...baseInit(), cropPack: pack });
    expect(prompt).toContain("你是「Agshield」的谷子病虫害诊断助手");
    expect(prompt).not.toContain("水稻");
  });

  it("knowledgePointer 优先于 crop 展示名（官方包 crop 文案与指针不一致时）", () => {
    const profile = cropProfileForPack({ ...baseInit().cropPack, crop: "作物", knowledgePointer: "maize" });
    expect(profile.code).toBe("maize");
    expect(profile.label).toBe("玉米");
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
      expect(last.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("被中断") });
    }
  });

  it("同批并行 toolCall 合并为一条 assistant + 顺序 toolResult；组件行不打断分组；interrupted 标 isError", async () => {
    const rows = [
      { kind: "userInput", rowId: 1, turnId: "t1", createdAt: 1, text: "看图查药", assetIds: [] },
      { kind: "reasoning", rowId: 2, turnId: "t1", createdAt: 2, text: "想想", status: "done" },
      { kind: "toolCall", rowId: 3, turnId: "t1", createdAt: 3, toolName: "archive_search", label: "知识库检索", args: { query: "a" }, status: "done", output: "命中A" },
      { kind: "toolCall", rowId: 4, turnId: "t1", createdAt: 4, toolName: "get_sensor_data", label: "读取传感器", args: {}, status: "done", output: "读数" },
      {
        kind: "sensorSnapshot",
        rowId: 5,
        turnId: "t1",
        createdAt: 5,
        fields: { airTempC: 20, airHumidityPct: 60, leafWetnessPct: 10, lightUmol: 100, soilTempC: 18, soilHumidityPct: 40 },
        capturedAt: 5,
      },
      { kind: "diagnosis", rowId: 6, turnId: "t1", createdAt: 6, card: {} },
      { kind: "reasoning", rowId: 7, turnId: "t1", createdAt: 7, text: "再想", status: "done" },
      { kind: "toolCall", rowId: 8, turnId: "t1", createdAt: 8, toolName: "archive_search", label: "知识库检索", args: { query: "b" }, status: "interrupted", output: "" },
      { kind: "assistantText", rowId: 9, turnId: "t1", createdAt: 9, text: "继续回答", status: "done" },
    ] as unknown as ConversationRow[];
    const msgs = await rowsToMessages(rows, async () => null);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "toolResult", "toolResult", "assistant", "toolResult", "assistant"]);
    const a1 = msgs[1];
    if (a1?.role === "assistant") {
      expect(a1.content.filter((c) => c.type === "toolCall")).toHaveLength(2);
    }
    const trOk = msgs[3];
    expect(trOk?.role === "toolResult" ? trOk.isError : null).toBe(false);
    const trInterrupt = msgs[5];
    expect(trInterrupt?.role === "toolResult" ? trInterrupt.isError : null).toBe(true);
    const aLast = msgs[6];
    if (aLast?.role === "assistant") {
      expect(aLast.content).toEqual([{ type: "text", text: "继续回答" }]);
    }
  });

  it("图片资产无法读取时写明原因（不静默丢图），正常资产按图发送", async () => {
    const rows = [
      { kind: "userInput", rowId: 1, turnId: "t1", createdAt: 1, text: "看这张", assetIds: ["a_ok", "a_bad"] },
    ] as unknown as ConversationRow[];
    const msgs = await rowsToMessages(rows, async (id) =>
      id === "a_ok" ? { data: "QUJD", mimeType: "image/jpeg" } : { error: "当前环境无法解码 image/webp 图像" },
    );
    const user = msgs[0];
    expect(user?.role).toBe("user");
    if (user?.role === "user") {
      expect(user.content.some((c) => c.type === "image")).toBe(true);
      const note = user.content.find((c) => c.type === "text" && c.text.includes("无法读取"));
      expect(note).toBeDefined();
    }
  });
});

describe("上下文容量降级截断（票 05）", () => {
  const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }], timestamp: 1 });
  const assistant = (text: string) => ({
    role: "assistant" as const,
    content: [{ type: "text" as const, text }],
    timestamp: 2,
  });

  it("未超预算时不改动", () => {
    const msgs = [user("a"), assistant("b")];
    const r = trimContextMessages(msgs, { contextWindow: 128000, maxOutputTokens: 8192 });
    expect(r.dropped).toBe(0);
    expect(r.messages).toBe(msgs);
  });

  it("超预算时从最旧轮次整轮省略，保留最后一轮并插入系统说明", () => {
    // 每轮约 3000 字符 ≈ 2000 token；预算很小强制触发
    const long = "病".repeat(3000);
    const msgs = [
      user("第一问" + long),
      assistant("第一答" + long),
      user("第二问" + long),
      assistant("第二答" + long),
      user("最后一问"),
      assistant("最后一答"),
    ];
    const r = trimContextMessages(msgs, { contextWindow: 6000, maxOutputTokens: 512 });
    expect(r.dropped).toBeGreaterThan(0);
    expect(r.messages[0]?.role).toBe("system");
    const rest = r.messages.slice(1);
    // 最后一轮完整保留
    expect(rest[rest.length - 1]).toEqual(assistant("最后一答"));
    expect(rest[rest.length - 2]).toEqual(user("最后一问"));
    // 不会拆开轮次：剩余消息从 user 开始
    expect(rest[0]?.role).toBe("user");
  });
});
