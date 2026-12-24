/** 会话运行时（agent 子进程）：回合流、rowId 续接与消息上下文（ADR-0010/0022）。 */
import { describe, expect, it } from "vitest";
import type { AgentMessage, StreamFn } from "@agri/harness";
import { sessionInitSchema, type ConversationRow, type RowDelta, type SessionInit } from "@agri/domain";
import { SessionRuntime, type Bridge, type SessionEvents } from "../src/agent/session.js";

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

describe("SessionRuntime（回合流）", () => {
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
});
