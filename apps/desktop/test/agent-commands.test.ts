import { afterEach, describe, expect, it } from "vitest";
import type { SessionInit } from "@agri/domain";
import { createAgentCommandHandler } from "../src/agent/commands.js";

function makeInit(sessionId: string): SessionInit {
  return {
    sessionId,
    workspace: null,
    cropPack: {
      id: "builtin-rice",
      name: "水稻",
      crop: "水稻",
      version: "1.0.0",
      official: true,
      license: "",
      description: "",
      libraries: ["shared", "pack", "user-archive"],
      skills: [],
      builtin: true,
    },
    model: { baseUrl: "http://localhost:9", apiKey: "", model: "faux", contextWindow: 128000, maxOutputTokens: 4096 },
    memories: [],
    devices: { sensor: false, camera: false },
    mcpTools: [],
    settings: { webSearchEnabled: false, memoryEnabled: true, today: "2026年12月26日" },
    history: [],
  };
}

describe("agent 命令面（execute 返回值必须产生回执）", () => {
  afterEach(() => {
    delete process.env.AGRI_FAUX_STREAM;
  });

  it("hello / session.open / prompt / session.close 全部成功 resolve，未知命令与未开会话抛错", async () => {
    process.env.AGRI_FAUX_STREAM = "1";
    const events: Array<Record<string, unknown>> = [];
    const handler = createAgentCommandHandler({
      sendBridgeRequest: () => undefined,
      sendEvent: (e) => events.push(e),
      fail: () => undefined,
    });

    await expect(handler.execute("hello", { protocolVersion: 1, settings: {}, mcpTools: [] })).resolves.toBeDefined();
    await expect(handler.execute("session.open", { init: makeInit("s1") })).resolves.toBeDefined();
    expect(handler.hasSession("s1")).toBe(true);

    await expect(
      handler.execute("prompt", { sessionId: "s1", turnId: "t1", text: "叶子发黄", assetIds: [], assetMeta: [] }),
    ).resolves.toEqual({ accepted: true });
    if (events.some((e) => e.type === "session.status" && e.status === "streaming")) {
      await expect(
        handler.execute("prompt", { sessionId: "s1", turnId: "t2", text: "再问", assetIds: [], assetMeta: [] }),
      ).rejects.toThrow("仍在生成");
    }
    await expect(handler.execute("session.close", { sessionId: "s1" })).resolves.toBeDefined();
    expect(handler.hasSession("s1")).toBe(false);

    await expect(handler.execute("unknown.cmd", {})).rejects.toThrow("未知命令");
    await expect(
      handler.execute("prompt", { sessionId: "s_missing", turnId: "t1", text: "x", assetIds: [], assetMeta: [] }),
    ).rejects.toThrow("会话未打开");
  });

  it("重复 session.open 先等旧 runtime 关闭，不并行跑两个循环", async () => {
    process.env.AGRI_FAUX_STREAM = "1";
    const handler = createAgentCommandHandler({
      sendBridgeRequest: () => undefined,
      sendEvent: () => undefined,
      fail: () => undefined,
    });
    await handler.execute("hello", { protocolVersion: 1, settings: {}, mcpTools: [] });
    await handler.execute("session.open", { init: makeInit("s_dup") });
    await handler.execute("prompt", { sessionId: "s_dup", turnId: "t1", text: "hi", assetIds: [], assetMeta: [] });
    await expect(handler.execute("session.open", { init: makeInit("s_dup") })).resolves.toBeDefined();
    expect(handler.hasSession("s_dup")).toBe(true);
    await handler.execute("session.close", { sessionId: "s_dup" });
  });
});
