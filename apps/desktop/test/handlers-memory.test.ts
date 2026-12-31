/**
 * 记忆宿主命令（ADR-0021 修订）：确认卡状态持久化、就地编辑、清空某田、删会话保留记忆、开关切换即时生效。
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
import { createHandlers, type MainContext } from "../src/main/handlers.js";
import { createSettingsModule } from "../src/main/settings-module.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const tmp = mkdtempSync(path.join(tmpdir(), "agri-handlers-memory-test-"));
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

const store = createSessionStore({
  db,
  packs: { byId: (id: string) => (id === pack.id ? pack : null) } as never,
});

let refreshCalls = 0;
const settingsModule = createSettingsModule({
  file: path.join(tmp, "settings.json"),
  initial: settingsSchema.parse({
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
  }),
  mcp: {
    syncDevices: () => undefined,
    resetDevice: () => undefined,
    ensureWorkspaceDevices: async () => ({ sensor: false, camera: false }),
    upsertGeneric: () => undefined,
    remove: () => undefined,
  },
  agentHost: () => ({
    refreshOpenSessions: async () => {
      refreshCalls += 1;
    },
    refreshWorkspaceSessions: async () => undefined,
  }),
});

const handlers = createHandlers({
  db,
  sessionStore: store,
  agentHost: {
    viewSession: async (id: string) => store.rows(id),
    closeSession: async () => undefined,
  } as never,
  settings: settingsModule,
  dirs: resolveDirs(tmp, path.join(root, "assets")),
  mcp: {
    workspaceDevices: () => ({ sensor: false, camera: false }),
    ensureWorkspaceDevices: async () => ({ sensor: false, camera: false }),
    syncDevices: () => undefined,
  },
  officialKb: {},
  userArchive: {},
  packs: { list: () => [], builtins: () => [], byId: () => null },
  marketEntries: [],
  getAppVersion: () => "0.0.0-test",
} as unknown as MainContext).handle;

function resetDb(): void {
  db.raw.exec("DELETE FROM memory_card; DELETE FROM session_row; DELETE FROM asset_ref; DELETE FROM model_usage; DELETE FROM memory; DELETE FROM session; DELETE FROM workspace;");
}

function addWorkspace(id: string, name: string): void {
  db.raw.prepare("INSERT INTO workspace (id, name, province, address, created_at) VALUES (?, ?, ?, ?, ?)").run(id, name, "湖南省", null, 1);
}

describe("记忆宿主命令", () => {
  it("确认卡状态持久化：create 带 rowId 记 saved、dismiss 记 dismissed，session.open 返回", async () => {
    resetDb();
    addWorkspace("w1", "东田");
    const { id: sid } = store.create({ workspaceId: "w1", cropPackId: pack.id, modelSnapshot: null });

    const created = (await handlers("memory.create", {
      workspaceId: "w1",
      crop: "水稻",
      title: "东田稻瘟病",
      brief: "穗瘟",
      body: { entity: "稻瘟病" },
      sourceSessionId: sid,
      rowId: 5,
    })) as { id: string; createdAt: number };
    await handlers("memory.dismiss", { sessionId: sid, rowId: 6 });

    const opened = (await handlers("session.open", { id: sid })) as { memoryCards?: Record<string, string> };
    expect(opened.memoryCards).toEqual({ "5": "saved", "6": "dismissed" });
    // 同一张卡重复保存幂等，不重复落库
    const again = (await handlers("memory.create", {
      workspaceId: "w1",
      crop: "水稻",
      title: "东田稻瘟病",
      brief: "穗瘟",
      body: { entity: "稻瘟病" },
      sourceSessionId: sid,
      rowId: 5,
    })) as { id: string };
    expect(again.id).toBe(created.id);

    // 非结构化正文在 seam 处被拒
    await expect(
      handlers("memory.create", {
        workspaceId: "w1",
        crop: "水稻",
        title: "坏正文",
        brief: "b",
        body: { entity: 123 },
      }),
    ).rejects.toThrow("memory.create");
    expect(store.memoryList("w1").map((m) => m.id)).toEqual([created.id]);
  });

  it("就地编辑保留 id/创建时间；清空某田只清该田；删会话保留记忆", async () => {
    resetDb();
    addWorkspace("w1", "东田");
    addWorkspace("w2", "西田");
    const { id: sid } = store.create({ workspaceId: "w1", cropPackId: pack.id, modelSnapshot: null });
    const m1 = (await handlers("memory.create", { workspaceId: "w1", crop: "水稻", title: "旧", brief: "旧", body: { entity: "稻瘟病" }, sourceSessionId: sid })) as {
      id: string;
      createdAt: number;
    };
    await handlers("memory.create", { workspaceId: "w2", crop: "水稻", title: "西田", brief: "b", body: {} });

    const updated = (await handlers("memory.update", { id: m1.id, title: "新", brief: "新简述", body: { entity: "稻飞虱" } })) as {
      id: string;
      createdAt: number;
      title: string;
      body: unknown;
    };
    expect(updated).toMatchObject({ id: m1.id, createdAt: m1.createdAt, title: "新", body: { entity: "稻飞虱" } });

    await handlers("session.delete", { id: sid });
    expect(store.memoryList("w1").map((m) => m.id)).toEqual([m1.id]);

    await handlers("memory.clearWorkspace", { workspaceId: "w1" });
    expect(store.memoryList("w1")).toEqual([]);
    expect(store.memoryList("w2")).toHaveLength(1);
  });

  it("settings.set 切换 memoryEnabled 时重开已打开会话（值未变不触发）", async () => {
    resetDb();
    refreshCalls = 0;
    await handlers("settings.set", { patch: { memoryEnabled: false } });
    expect(refreshCalls).toBe(1);
    await handlers("settings.set", { patch: { memoryEnabled: false } });
    expect(refreshCalls).toBe(1);
    await handlers("settings.set", { patch: { memoryEnabled: true } });
    expect(refreshCalls).toBe(2);
  });
});
