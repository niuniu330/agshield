/** 会话运行时（agent 子进程）：回合流、rowId 续接与消息上下文（ADR-0010/0022）。 */
import { describe, expect, it, vi } from "vitest";
import { createFauxStreamFn, type AgentMessage, type StreamFn } from "@agri/harness";
import { sessionInitSchema, type ConversationRow, type KbSearchResult, type RowDelta, type SessionInit } from "@agri/domain";
import { SessionRuntime, type Bridge, type KbSearchBridgeParams, type SessionEvents } from "../src/agent/session.js";

function baseInit(history: ConversationRow[] = []): SessionInit {
  return sessionInitSchema.parse({
    sessionId: "s1",
    workspace: null,
    cropPack: {
      id: "builtin-rice",
      name: "水稻",
      crop: "水稻",
      version: "1.0.0",
      official: true,
      libraries: ["shared", "pack", "user-archive"],
      skills: [],
      builtin: true,
    },
    model: { baseUrl: "https://x/v1", apiKey: "k", model: "m", contextWindow: 128000, maxOutputTokens: 8192 },
    memories: [],
    mcpTools: [],
    settings: { today: "2026年11月21日 星期五" },
    history,
  });
}

const bridge: Bridge = {
  kbSearch: async () => [],
  memoryRecall: async () => null,
  mcpCall: async () => ({ content: [], isError: false }),
  assetRead: async () => null,
};

function collectEvents() {
  const rows: RowDelta[] = [];
  const statuses: Array<{ status: string; errorMessage?: string }> = [];
  const events: SessionEvents = {
    sendRows: (_sessionId, deltas) => rows.push(...deltas),
    sendStatus: (_sessionId, status, errorMessage) => statuses.push({ status, errorMessage }),
    sendUsage: () => undefined,
  };
  return { events, rows, statuses };
}

/** 记录每次调用看到的 LLM 上下文，回一条可辨识的文本。 */
function recordingStream(): { streamFn: StreamFn; seen: AgentMessage[][] } {
  const seen: AgentMessage[][] = [];
  const streamFn: StreamFn = (_model, context) => {
    // 循环会在流期间往 ctx.messages 追加本轮 assistant 消息；这里拍调用时刻的快照
    seen.push([...context.messages]);
    const reply = `回答${seen.length}`;
    return (async function* () {
      yield { type: "start" as const };
      yield { type: "text_delta" as const, text: reply };
      yield {
        type: "done" as const,
        message: {
          role: "assistant" as const,
          content: [{ type: "text" as const, text: reply }],
          stopReason: "stop" as const,
          timestamp: Date.now(),
        },
      };
    })();
  };
  return { streamFn, seen };
}

function initWithPack(pack: Partial<SessionInit["cropPack"]> = {}): SessionInit {
  const base = baseInit();
  return { ...base, cropPack: { ...base.cropPack, ...pack } };
}

describe("SessionRuntime（多作物 bridge 与 prompt）", () => {
  it("archive_search 桥透传 crop/layer/结构化键 + sessionId，结果保留 ref/versionDate/crop/layer", async () => {
    const calls: KbSearchBridgeParams[] = [];
    const hit: KbSearchResult = {
      id: "l3:wheat:doses:1",
      title: "剂量：三唑酮",
      snippet: "防治小麦锈病",
      library: "pack",
      ref: "GB/T 8321.1 表1",
      versionDate: "2026-12-25",
      crop: "wheat",
      layer: "L3",
    };
    const bridge: Bridge = {
      kbSearch: async (p) => {
        calls.push(p);
        return [hit];
      },
      memoryRecall: async () => null,
      mcpCall: async () => ({ content: [], isError: false }),
      assetRead: async () => null,
    };
    const streamFn = createFauxStreamFn([
      {
        toolCall: {
          id: "call_1",
          name: "archive_search",
          arguments: {
            library: "pack",
            query: "锈病",
            crop: "wheat",
            layer: "L3",
            entityId: "wheat-rust",
            activeIngredient: "三唑酮",
            registrationNumber: "PD20101234",
            foodCategory: "小麦",
            limit: 4,
          },
        },
      },
      { text: "完成" },
    ]);
    const { events } = collectEvents();
    const runtime = new SessionRuntime(initWithPack({ id: "builtin-wheat", name: "小麦", crop: "小麦", knowledgePointer: "wheat" }), bridge, events, { streamFn });
    await runtime.prompt({ turnId: "t1", text: "小麦叶锈怎么防", assetIds: [], assetMeta: [] });

    expect(calls).toEqual([
      {
        sessionId: "s1",
        library: "pack",
        query: "锈病",
        crop: "wheat",
        layer: "L3",
        entityId: "wheat-rust",
        activeIngredient: "三唑酮",
        registrationNumber: "PD20101234",
        foodCategory: "小麦",
        limit: 4,
      },
    ]);
    const toolRow = runtime.rowsSnapshot().find((r) => r.kind === "toolCall");
    expect(toolRow).toMatchObject({
      kind: "toolCall",
      toolName: "archive_search",
      status: "done",
      structured: [hit],
    });
    if (toolRow?.kind === "toolCall") {
      expect(toolRow.output).toContain("GB/T 8321.1 表1");
      expect(toolRow.output).toContain("分区 wheat");
      expect(toolRow.output).toContain("层 L3");
      expect(toolRow.output).toContain("数据版本 2026-12-25");
    }
  });

  it("第三方包：archive_search 仅 user-archive，官方库调用被拒绝且不触桥", async () => {
    const calls: KbSearchBridgeParams[] = [];
    const bridge: Bridge = {
      kbSearch: async (p) => {
        calls.push(p);
        return [];
      },
      memoryRecall: async () => null,
      mcpCall: async () => ({ content: [], isError: false }),
      assetRead: async () => null,
    };
    const streamFn = createFauxStreamFn([
      { toolCall: { id: "call_1", name: "archive_search", arguments: { library: "pack", query: "稻瘟病" } } },
      { toolCall: { id: "call_2", name: "archive_search", arguments: { library: "user-archive", query: "本地笔记" } } },
      { text: "完成" },
    ]);
    const { events } = collectEvents();
    const runtime = new SessionRuntime(
      initWithPack({ id: "third", name: "第三方包", crop: "小麦", official: false, libraries: ["user-archive"], knowledgePointer: undefined }),
      bridge,
      events,
      { streamFn },
    );
    await runtime.prompt({ turnId: "t1", text: "查一下", assetIds: [], assetMeta: [] });
    expect(calls).toEqual([{ sessionId: "s1", library: "user-archive", query: "本地笔记" }]);
    const toolRows = runtime.rowsSnapshot().filter((r) => r.kind === "toolCall");
    expect(toolRows).toHaveLength(2);
    if (toolRows[0]?.kind === "toolCall") expect(toolRows[0].status).toBe("error");
    if (toolRows[1]?.kind === "toolCall") expect(toolRows[1].status).toBe("done");
  });

  it("系统提示词按当前 pack/crop 装配（wheat / maize 不含硬编码水稻身份）", async () => {
    for (const [crop, pointer, label, stage] of [
      ["小麦", "wheat", "小麦", "抽穗扬花期"],
      ["玉米", "maize", "玉米", "大喇叭口期"],
    ] as const) {
      const prompts: string[] = [];
      const streamFn: StreamFn = (_model, context) => {
        prompts.push(context.systemPrompt);
        return (async function* () {
          yield { type: "start" as const };
          yield { type: "text_delta" as const, text: "ok" };
          yield {
            type: "done" as const,
            message: {
              role: "assistant" as const,
              content: [{ type: "text" as const, text: "ok" }],
              stopReason: "stop" as const,
              timestamp: Date.now(),
            },
          };
        })();
      };
      const { events } = collectEvents();
      const runtime = new SessionRuntime(
        initWithPack({ id: `builtin-${pointer}`, name: label, crop, knowledgePointer: pointer }),
        bridge,
        events,
        { streamFn },
      );
      await runtime.prompt({ turnId: "t1", text: "看看病", assetIds: [], assetMeta: [] });
      expect(prompts[0]).toContain(`你是「Agshield」的${label}病虫害诊断助手`);
      expect(prompts[0]).toContain(stage);
      expect(prompts[0]).not.toContain("你是「Agshield」的水稻病虫害诊断助手");
    }
  });
});

describe("SessionRuntime（回合流）", () => {
  it("回看不读取原图，继续时读取一次并使用本轮选定的模型", async () => {
    const init = baseInit([{ kind: "userInput", rowId: 1, turnId: "old", createdAt: 1, text: "照片", assetIds: ["photo"] }]);
    const reads: string[] = [];
    const models: string[] = [];
    const { streamFn } = recordingStream();
    const runtime = new SessionRuntime(init, {
      ...bridge,
      async assetRead(_session, asset) { reads.push(asset); return null; },
    }, collectEvents().events, {
      streamFn: (model, context, options) => {
        models.push(model.id);
        return streamFn(model, context, options);
      },
    });
    expect(reads).toEqual([]);
    for (const model of ["first", "second"]) {
      await runtime.prompt({ turnId: model, text: "继续", assetIds: [], assetMeta: [], model: { ...init.model, model } });
    }
    expect(reads).toEqual(["photo"]);
    expect(models).toEqual(["first", "second"]);
  });

  it("续接历史 rowId，第二回合不覆盖第一回合的行", async () => {
    const history: ConversationRow[] = [
      { kind: "userInput", rowId: 5, turnId: "t0", createdAt: 1, text: "旧问题", assetIds: [] },
      { kind: "assistantText", rowId: 6, turnId: "t0", createdAt: 2, text: "旧回答", status: "done" },
    ];
    const { streamFn } = recordingStream();
    const { events, rows } = collectEvents();
    const runtime = new SessionRuntime(baseInit(history), bridge, events, { streamFn });

    await runtime.prompt({ turnId: "t1", text: "第一问", assetIds: [], assetMeta: [] });
    await runtime.prompt({ turnId: "t2", text: "第二问", assetIds: [], assetMeta: [] });

    // 历史 5、6 → 第一回合 7、8（userInput + assistantText）→ 第二回合 9、10
    const appended = rows.filter((d) => d.op === "appended").map((d) => d.row.rowId);
    expect(appended).toEqual([7, 8, 9, 10]);
    expect(runtime.rowsSnapshot().map((r) => r.rowId)).toEqual([5, 6, 7, 8, 9, 10]);
  });

  it("设备工具按会话所属工作区的设备配置注册（票 43）：默认区没有 get_sensor_data / get_camera_snapshot", async () => {
    const captureNames: string[][] = [];
    const capture: StreamFn = (_model, context) => {
      captureNames.push(context.tools.map((t) => t.name));
      return (async function* () {
        yield { type: "start" as const };
        yield { type: "text_delta" as const, text: "ok" };
        yield {
          type: "done" as const,
          message: { role: "assistant" as const, content: [{ type: "text" as const, text: "ok" }], stopReason: "stop" as const, timestamp: Date.now() },
        };
      })();
    };
    const noDevices = new SessionRuntime(baseInit(), bridge, collectEvents().events, { streamFn: capture });
    await noDevices.prompt({ turnId: "t1", text: "你好", assetIds: [], assetMeta: [] });
    expect(captureNames[0]).not.toContain("get_sensor_data");
    expect(captureNames[0]).not.toContain("get_camera_snapshot");

    const sensorOnly = new SessionRuntime({ ...baseInit(), devices: { sensor: true, camera: false } }, bridge, collectEvents().events, { streamFn: capture });
    await sensorOnly.prompt({ turnId: "t2", text: "环境如何", assetIds: [], assetMeta: [] });
    expect(captureNames[1]).toContain("get_sensor_data");
    expect(captureNames[1]).not.toContain("get_camera_snapshot");
  });

  it("默认区（无工作区）不向模型暴露 propose_memory；有工作区且开启记忆时暴露", async () => {
    const { streamFn } = recordingStream();
    const { events } = collectEvents();
    const defaultRt = new SessionRuntime(baseInit(), bridge, events, { streamFn });
    await defaultRt.prompt({ turnId: "t1", text: "你好", assetIds: [], assetMeta: [] });
    expect(defaultRt.rowsSnapshot().some((r) => r.kind === "toolCall")).toBe(false);

    // 直接看 toolset 的工具名：默认区 / 关闭记忆不含 propose_memory
    const seenToolSets: string[][] = [];
    const capture: StreamFn = (_model, context) => {
      seenToolSets.push(context.tools.map((t) => t.name));
      return (async function* () {
        yield { type: "start" as const };
        yield { type: "text_delta" as const, text: "ok" };
        yield {
          type: "done" as const,
          message: { role: "assistant" as const, content: [{ type: "text" as const, text: "ok" }], stopReason: "stop" as const, timestamp: Date.now() },
        };
      })();
    };
    const rtDefault = new SessionRuntime(baseInit(), bridge, collectEvents().events, { streamFn: capture });
    await rtDefault.prompt({ turnId: "t2", text: "hi", assetIds: [], assetMeta: [] });
    expect(seenToolSets[0]).not.toContain("propose_memory");

    const withWs = { ...baseInit(), workspace: { id: "w1", name: "东田", province: "湖南省" } };
    const rtWs = new SessionRuntime(withWs, bridge, collectEvents().events, { streamFn: capture });
    await rtWs.prompt({ turnId: "t3", text: "hi", assetIds: [], assetMeta: [] });
    expect(seenToolSets[1]).toContain("propose_memory");
  });

  it("第二回合的 LLM 上下文包含第一回合的回答；open 时从历史重建", async () => {
    const history: ConversationRow[] = [
      { kind: "userInput", rowId: 1, turnId: "t0", createdAt: 1, text: "旧问题", assetIds: [] },
      { kind: "assistantText", rowId: 2, turnId: "t0", createdAt: 2, text: "旧回答", status: "done" },
    ];
    const { streamFn, seen } = recordingStream();
    const { events } = collectEvents();
    const runtime = new SessionRuntime(baseInit(history), bridge, events, { streamFn });

    await runtime.prompt({ turnId: "t1", text: "第一问", assetIds: [], assetMeta: [] });
    await runtime.prompt({ turnId: "t2", text: "第二问", assetIds: [], assetMeta: [] });

    // 第一回合：历史重建（旧问题 + 旧回答）+ 本轮 prompt
    expect(seen[0]?.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    // 第二回合：同一 messages 流追加了第一回合的 prompt 与回答
    expect(seen[1]?.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(JSON.stringify(seen[1])).toContain("回答1");
  });

  it("重开会话：从持久化行重建上下文并续接 rowId", async () => {
    const persisted: ConversationRow[] = [
      { kind: "userInput", rowId: 3, turnId: "t1", createdAt: 1, text: "上次问题", assetIds: [] },
      { kind: "assistantText", rowId: 4, turnId: "t1", createdAt: 2, text: "上次回答", status: "done" },
    ];
    const { streamFn, seen } = recordingStream();
    const { events, rows } = collectEvents();
    const runtime = new SessionRuntime(baseInit(persisted), bridge, events, { streamFn });

    await runtime.prompt({ turnId: "t2", text: "继续问", assetIds: [], assetMeta: [] });

    expect(rows.filter((d) => d.op === "appended").map((d) => d.row.rowId)).toEqual([5, 6]);
    expect(JSON.stringify(seen[0])).toContain("上次回答");
  });

  it("报告工具「生成中」至少停留 2 秒，卡片与后续文本保持到达顺序", async () => {
    vi.useFakeTimers();
    try {
      const streamFn = createFauxStreamFn([
        { toolCall: { id: "r1", name: "report_diagnosis", arguments: { entity: "稻瘟病", crop: "水稻", confidence: 0.8 } } },
        { text: "结论如上" },
      ]);
      const { events, rows, statuses } = collectEvents();
      const runtime = new SessionRuntime(baseInit(), bridge, events, { streamFn });
      const run = runtime.prompt({ turnId: "t1", text: "叶上有斑", assetIds: [], assetMeta: [] });
      await vi.advanceTimersByTimeAsync(1000);
      // 1 秒时：运行中行已发出，但诊断卡还没落，状态仍是 streaming
      expect(rows.some((d) => d.row.kind === "toolCall" && d.row.toolName === "report_diagnosis" && d.row.status === "running")).toBe(true);
      expect(rows.some((d) => d.row.kind === "diagnosis")).toBe(false);
      expect(statuses.map((s) => s.status)).toEqual(["streaming"]);
      await vi.advanceTimersByTimeAsync(1000);
      await run;
      const cardIdx = rows.findIndex((d) => d.row.kind === "diagnosis");
      const tailIdx = rows.findIndex((d) => d.row.kind === "assistantText" && d.row.status === "done");
      expect(cardIdx).toBeGreaterThanOrEqual(0);
      expect(tailIdx).toBeGreaterThan(cardIdx);
      expect(statuses.map((s) => s.status)).toEqual(["streaming", "idle"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("运行中重复 prompt 拒绝且不产生新行；close 中止在飞轮次且收尾增量已落盘", async () => {
    let calls = 0;
    const { promise: entered, resolve: markEntered } = Promise.withResolvers<void>();
    const slowStream: StreamFn = (_model, _context, options) =>
      (async function* () {
        calls += 1;
        yield { type: "start" as const };
        yield { type: "text_delta" as const, text: "半句" };
        markEntered();
        const { promise: aborted, reject: rejectAbort } = Promise.withResolvers<never>();
        if (options.signal?.aborted) throw new DOMException("aborted", "AbortError");
        options.signal?.addEventListener("abort", () => rejectAbort(new DOMException("aborted", "AbortError")), { once: true });
        await aborted;
      })();
    const { events, rows } = collectEvents();
    const runtime = new SessionRuntime(baseInit(), bridge, events, { streamFn: slowStream });
    const p1 = runtime.prompt({ turnId: "t1", text: "第一问", assetIds: [], assetMeta: [] });
    await entered;
    await expect(runtime.prompt({ turnId: "t2", text: "第二问", assetIds: [], assetMeta: [] })).rejects.toThrow("正在生成");
    expect(runtime.isRunning()).toBe(true);
    await runtime.close();
    await p1;
    expect(runtime.isRunning()).toBe(false);
    expect(calls).toBe(1);
    // close 返回前 finally 已同步 flushNow：assistant 行已以 interrupted 落盘，不残留 streaming
    const assistantRows = runtime.rowsSnapshot().filter((r) => r.kind === "assistantText");
    expect(assistantRows.length).toBe(1);
    expect(assistantRows[0]).toMatchObject({ kind: "assistantText", status: "interrupted", text: "半句" });
    expect(rows.some((d) => d.op === "upserted" && d.row.kind === "assistantText" && d.row.status === "interrupted")).toBe(true);
  });
});
