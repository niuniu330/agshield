/** 会话生命周期 module：用内存 transport adapter 测打开 / 重新生成原子替换 / 崩溃中断。 */
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { settingsSchema, type InstalledPack, type M2rEventMessage } from "@agri/domain";
import { openDb, type Db } from "../src/main/db.js";
import { resolveDirs } from "../src/main/paths.js";
import { createSessionStore } from "../src/main/session-store.js";
import { SessionLifecycle } from "../src/main/session-lifecycle.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const tmp = mkdtempSync(path.join(tmpdir(), "agri-lifecycle-test-"));
const db: Db = openDb(resolveDirs(tmp, path.join(root, "assets")));
const pack: InstalledPack = {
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
  installedAt: 0,
  scriptsIgnored: false,
};
const store = createSessionStore({ db, packs: { byId: (id) => (id === pack.id ? pack : null) } });
const settings = settingsSchema.parse({
  model: {
    providers: [
      {
        id: "p1",
        name: "P",
        baseUrl: "https://x/v1",
        apiKey: "k",
        status: "untested",
        enabled: true,
        models: [{ id: "m1", contextWindow: 128000, maxOutputTokens: 8192 }],
      },
    ],
    activeProviderId: "p1",
    activeModelId: "m1",
    think: "mid",
  },
});

afterAll(() => db.close());

class FakeTransport {
  ready = true;
  commands: Array<{ cmd: string; params: unknown }> = [];
  failPrompt = false;
  async send(cmd: string, params: unknown): Promise<unknown> {
    this.commands.push({ cmd, params });
    if (this.failPrompt && cmd === "prompt") throw new Error("prompt rejected");
    return {};
  }
  isReady(): boolean {
    return this.ready;
  }
}

function makeLifecycle() {
  const transport = new FakeTransport();
  const events: M2rEventMessage[] = [];
  const forgotten: string[] = [];
  const lifecycle = new SessionLifecycle({
    transport,
    store,
    mcp: {
      workspaceDevices: () => ({ sensor: false, camera: false }),
      toolDeclarations: () => [],
      ensureWorkspaceDevices: async () => ({ sensor: false, camera: false }),
    },
    bridge: {
      rememberSessionPack: () => undefined,
      forgetSession: (id: string) => forgotten.push(id),
    },
    getSettings: () => settings,
    now: () => new Date("2026-12-30T08:00:00"),
    sendToRenderer: (evt) => events.push(evt),
  });
  return { lifecycle, transport, events, forgotten };
}

function freshSession(): string {
  db.raw.exec("DELETE FROM session_row; DELETE FROM session; DELETE FROM workspace;");
  return store.create({ workspaceId: null, cropPackId: pack.id, modelSnapshot: null }).id;
}

describe("SessionLifecycle（内存 transport）", () => {
  it("open 发 session.open；prompt 发 prompt 命令", async () => {
    const id = freshSession();
    const { lifecycle, transport } = makeLifecycle();
    await lifecycle.openSession(id);
    expect(transport.commands.map((c) => c.cmd)).toEqual(["session.open"]);
    transport.commands.length = 0;
    await lifecycle.prompt(id, { turnId: "t1", text: "你好", assetIds: [], assetMeta: [] });
    expect(transport.commands.map((c) => c.cmd)).toEqual(["prompt"]);
    await lifecycle.closeSession(id);
    expect(transport.commands.at(-1)?.cmd).toBe("session.close");
  });

  it("重新生成：收到新 userInput 行后原子截断旧回合并推快照", async () => {
    const id = freshSession();
    store.persistRows(id, [
      { op: "appended", row: { kind: "userInput", rowId: 1, turnId: "t1", createdAt: 1, text: "旧问", assetIds: [] } },
      { op: "appended", row: { kind: "assistantText", rowId: 2, turnId: "t1", createdAt: 2, text: "旧答", status: "done" } },
    ]);
    const { lifecycle, transport, events } = makeLifecycle();
    await lifecycle.prompt(id, { turnId: "t_new", text: "重问", assetIds: [], assetMeta: [] }, "t1");
    const open = transport.commands.find((c) => c.cmd === "session.open");
    if (!open) throw new Error("missing session.open");
    const init = (open.params as { init: { history: unknown[]; nextRowId?: number } }).init;
    expect(init.history).toEqual([]);
    expect(init.nextRowId).toBe(3);
    lifecycle.handleEvent({
      type: "rows",
      sessionId: id,
      transport: {
        mode: "deltas",
        deltas: [{ op: "appended", row: { kind: "userInput", rowId: 3, turnId: "t_new", createdAt: 3, text: "重问", assetIds: [] } }],
      },
    });
    expect(store.rows(id)).toMatchObject([{ rowId: 3, turnId: "t_new", kind: "userInput" }]);
    expect(events.some((e) => e.type === "rows" && e.transport.mode === "snapshot")).toBe(true);
  });

  it("重新生成失败：旧历史保持不动", async () => {
    const id = freshSession();
    const original = [
      { op: "appended" as const, row: { kind: "userInput" as const, rowId: 1, turnId: "t1", createdAt: 1, text: "旧问", assetIds: [] } },
      { op: "appended" as const, row: { kind: "assistantText" as const, rowId: 2, turnId: "t1", createdAt: 2, text: "旧答", status: "done" as const } },
    ];
    store.persistRows(id, original);
    const { lifecycle, transport } = makeLifecycle();
    transport.failPrompt = true;
    await expect(
      lifecycle.prompt(id, { turnId: "t_new", text: "重问", assetIds: [], assetMeta: [] }, "t1"),
    ).rejects.toThrow("prompt rejected");
    expect(store.rows(id).map((r) => r.turnId)).toEqual(["t1", "t1"]);
  });

  it("transport 退出：中断流式会话、标记 error 并推快照", async () => {
    const id = freshSession();
    store.persistRows(id, [
      { op: "appended", row: { kind: "userInput", rowId: 1, turnId: "t1", createdAt: 1, text: "问", assetIds: [] } },
      { op: "appended", row: { kind: "assistantText", rowId: 2, turnId: "t1", createdAt: 2, text: "半截", status: "streaming" } },
    ]);
    const { lifecycle, events, forgotten } = makeLifecycle();
    await lifecycle.openSession(id);
    store.setStatus(id, "streaming");
    lifecycle.onTransportExit();
    expect(forgotten).toEqual([id]);
    expect(store.getStatus(id)).toBe("error");
    expect(store.rows(id)[1]).toMatchObject({ kind: "assistantText", status: "interrupted" });
    expect(events.some((e) => e.type === "session.status" && e.status === "error")).toBe(true);
  });
});
