/**
 * 工作区删除（P1 补充）：预览计数与实际删除范围一致；
 * 关闭 agent 运行时失败（超时/崩溃）不应阻塞本地数据删除；连带清理会话、行、记忆。
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { settingsSchema, type InstalledPack } from "@agri/domain";

vi.mock("electron", () => ({
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  shell: { openPath: vi.fn() },
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
}));

import { openDb, type Db } from "../src/main/db.js";
import { resolveDirs } from "../src/main/paths.js";
import { createSessionStore } from "../src/main/session-store.js";
import { createWorkspaceLifecycle } from "../src/main/workspace-lifecycle.js";
import { createHandlers, type MainContext } from "../src/main/handlers.js";
import { createSettingsModule } from "../src/main/settings-module.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const tmp = mkdtempSync(path.join(tmpdir(), "agri-handlers-ws-test-"));
const db: Db = openDb(resolveDirs(tmp, path.join(root, "assets")));

afterAll(() => {
  db.close();
});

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

const store = createSessionStore({
  db,
  packs: { byId: (id: string) => (id === pack.id ? pack : null) } as never,
});

let closeCalls = 0;
const settingsModule = createSettingsModule({
  file: path.join(tmp, "settings-workspace.json"),
  initial: settings,
  mcp: {
    syncDevices: () => undefined,
    resetDevice: () => undefined,
    ensureWorkspaceDevices: async () => ({ sensor: false, camera: false }),
    upsertGeneric: () => undefined,
    remove: () => undefined,
  },
});

const handlers = createHandlers({
  db,
  sessionStore: store,
  agentHost: {
    closeSession: async () => {
      closeCalls += 1;
      throw new Error("agent 命令超时：session.close");
    },
  } as never,
  settings: settingsModule,
  workspaces: createWorkspaceLifecycle({
    store,
    settings: settingsModule,
    closeSession: async () => {
      closeCalls += 1;
      throw new Error("agent 命令超时：session.close");
    },
  }),
  dirs: resolveDirs(tmp, path.join(root, "assets")),
  mcp: { removeWorkspace: () => undefined, workspaceDevices: () => ({ sensor: false, camera: false }), ensureWorkspaceDevices: async () => ({ sensor: false, camera: false }), syncDevices: () => undefined, sensorLive: async () => ({ error: "未配置" }), cameraFrame: async () => ({ error: "未配置" }) },
  officialKb: {},
  userArchive: {},
  packs: { list: () => [], builtins: () => [], byId: () => null },
  marketEntries: [],
  getAppVersion: () => "0.0.0-test",
} as unknown as MainContext).handle;

describe("workspace.delete（连带删除 + 关闭失败不阻塞）", () => {
  it("预览计数与实际删除范围一致（含以工作区会话为来源的残留记忆），并连带删除会话/行/记忆", async () => {
    db.raw.exec("DELETE FROM memory_card; DELETE FROM session_row; DELETE FROM asset_ref; DELETE FROM model_usage; DELETE FROM memory; DELETE FROM session; DELETE FROM workspace;");
    const addWs = (id: string, name: string) =>
      db.raw.prepare("INSERT INTO workspace (id, name, province, address, created_at) VALUES (?, ?, ?, ?, ?)").run(id, name, "湖南省", null, 1);
    addWs("w1", "东田");
    addWs("w2", "西田");
    const a = store.create({ workspaceId: "w1", cropPackId: "builtin-rice", modelSnapshot: null }).id;
    const b = store.create({ workspaceId: "w2", cropPackId: "builtin-rice", modelSnapshot: null }).id;
    store.persistRows(a, [{ op: "appended", row: { rowId: 1, turnId: "t1", kind: "userInput", text: "x", assetIds: [], createdAt: 1 } }]);
    const insMem = db.raw.prepare("INSERT INTO memory (id, workspace_id, crop, created_at, title, brief, body, source_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    insMem.run("m_ws", "w1", "水稻", 1, "工作区记忆", "b", "{}", null);
    insMem.run("m_src", "w2", "水稻", 2, "来源残留", "b", "{}", a);

    const preview = (await handlers("workspace.deletePreview", { id: "w1" })) as { sessions: number; memories: number };
    expect(preview).toEqual({ sessions: 1, memories: 2 });

    closeCalls = 0;
    await expect(handlers("workspace.delete", { id: "w1" })).resolves.toEqual({});
    expect(closeCalls).toBe(1);
    expect(db.raw.prepare("SELECT COUNT(*) AS c FROM workspace WHERE id = 'w1'").get()).toEqual({ c: 0 });
    expect(db.raw.prepare("SELECT COUNT(*) AS c FROM workspace WHERE id = 'w2'").get()).toEqual({ c: 1 });
    expect(db.raw.prepare("SELECT COUNT(*) AS c FROM session WHERE id = ?").get(a)).toEqual({ c: 0 });
    expect(db.raw.prepare("SELECT COUNT(*) AS c FROM session_row WHERE session_id = ?").get(a)).toEqual({ c: 0 });
    expect(db.raw.prepare("SELECT COUNT(*) AS c FROM memory").get()).toEqual({ c: 0 });
    // 其他工作区的会话不受影响
    expect(store.meta(b).id).toBe(b);

    await expect(handlers("workspace.delete", { id: "w1" })).rejects.toThrow("工作区不存在");
  });

  it("删除工作区连带删除其设备 MCP 配置（票 43），其他工作区的设备配置保留", async () => {
    let doc = settingsSchema.parse({
      model: settings.model,
      mcpServers: [
        { id: "sensor", name: "传感器 MCP", kind: "device", workspaceId: "w1", transport: "stdio", args: [], env: {}, headers: {}, timeoutMs: 15000, exposure: "direct", enabled: true },
        { id: "camera", name: "摄像头 MCP", kind: "device", workspaceId: "w2", transport: "http", url: "http://x/mcp", args: [], env: {}, headers: {}, timeoutMs: 15000, exposure: "direct", enabled: true },
        { id: "u_weather", name: "天气", transport: "http", url: "http://y/mcp", args: [], env: {}, headers: {}, timeoutMs: 30000, exposure: "direct", enabled: true },
      ],
    });
    const settingsModule = createSettingsModule({
      file: path.join(tmp, "settings-workspace-delete.json"),
      initial: doc,
      mcp: {
        syncDevices: () => undefined,
        resetDevice: () => undefined,
        ensureWorkspaceDevices: async () => ({ sensor: false, camera: false }),
        upsertGeneric: () => undefined,
        remove: () => undefined,
      },
    });
    const h = createHandlers({
      db,
      sessionStore: store,
      agentHost: { closeSession: async () => undefined, refreshWorkspaceSessions: async () => undefined } as never,
      settings: settingsModule,
      workspaces: createWorkspaceLifecycle({ store, settings: settingsModule, closeSession: async () => undefined }),
      dirs: resolveDirs(tmp, path.join(root, "assets")),
      mcp: { syncDevices: () => undefined, workspaceDevices: () => ({ sensor: false, camera: false }) },
      officialKb: {},
      userArchive: {},
      packs: { list: () => [], builtins: () => [], byId: () => null },
      marketEntries: [],
      getAppVersion: () => "0.0.0-test",
    } as unknown as MainContext).handle;
    db.raw.exec("DELETE FROM session_row; DELETE FROM session; DELETE FROM workspace;");
    db.raw.prepare("INSERT INTO workspace (id, name, province, address, created_at) VALUES (?, ?, ?, ?, ?)").run("w1", "东田", "湖南省", null, 1);
    db.raw.prepare("INSERT INTO workspace (id, name, province, address, created_at) VALUES (?, ?, ?, ?, ?)").run("w2", "西田", "湖南省", null, 2);

    await h("workspace.delete", { id: "w1" });
    expect(settingsModule.get().mcpServers.map((s) => s.id)).toEqual(["camera", "u_weather"]);
  });
});
