/**
 * 会话装配（buildSessionInit）：存储事实 + 设置 / MCP / 时钟 → SessionInit。
 * 用真实 SessionStore 打存储事实，MCP 与时钟用假件，验证装配归属与过滤规则。
 */
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { fileURLToPath } from "node:url";
import { settingsSchema, type InstalledPack } from "@agri/domain";
import { openDb, type Db } from "../src/main/db.js";
import { resolveDirs } from "../src/main/paths.js";
import { createSessionStore } from "../src/main/session-store.js";
import { buildSessionInit, type SessionInitDeps } from "../src/main/session-init.js";

const tmp = mkdtempSync(path.join(tmpdir(), "agri-session-init-test-"));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const db: Db = openDb(resolveDirs(tmp, join(root, "assets")));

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
  packs: { byId: (id) => (id === pack.id ? pack : null) },
});

const baseSettings = settingsSchema.parse({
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
  memoryEnabled: true,
});

function resetDb(): void {
  db.raw.exec("DELETE FROM memory_card; DELETE FROM session_row; DELETE FROM asset_ref; DELETE FROM model_usage; DELETE FROM memory; DELETE FROM session; DELETE FROM workspace;");
}

function addWorkspace(id: string, name: string): void {
  db.raw.prepare("INSERT INTO workspace (id, name, province, address, created_at) VALUES (?, ?, ?, ?, ?)").run(id, name, "湖南省", null, 1);
}

function addMemory(id: string, workspaceId: string, crop: string, createdAt: number, sourceSessionId: string | null = null): void {
  db.raw
    .prepare("INSERT INTO memory (id, workspace_id, crop, created_at, title, brief, body, source_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, workspaceId, crop, createdAt, `记忆 ${id}`, "简述", "{}", sourceSessionId);
}

function deps(overrides: Partial<SessionInitDeps> = {}): SessionInitDeps {
  return {
    store,
    mcp: {
      toolDeclarations: () => [{ serverId: "sensor", name: "get_current_reading", description: "" }],
      // 只有工作区 w1 配了传感器（票 43：设备按工作区解析，默认区恒无设备）
      workspaceDevices: (workspaceId) => ({ sensor: workspaceId === "w1", camera: false }),
    },
    getSettings: () => baseSettings,
    now: () => new Date("2026-12-27T08:00:00"),
    ...overrides,
  };
}

describe("buildSessionInit（会话装配）", () => {
  it("组装工作区、技能包、模型、MCP 工具、设备与记忆注入集", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const { id } = store.create({ workspaceId: "w1", cropPackId: "builtin-rice", modelSnapshot: null });
    addMemory("m1", "w1", "水稻", 10);
    addMemory("m2", "w1", "油菜", 11);
    addMemory("m3", "w1", "水稻", 12, id);

    const init = buildSessionInit(deps(), id);
    expect(init.workspace).toMatchObject({ id: "w1", name: "东田" });
    expect(init.cropPack.id).toBe("builtin-rice");
    expect(init.model.model).toBe("m1");
    expect(init.mcpTools).toHaveLength(1);
    expect(init.devices).toEqual({ sensor: true, camera: false });
    // 注入按工作区、不限作物；本会话保存的记忆不回灌本会话（m3 的 source_session_id = 当前会话）
    expect(init.memories.map((m) => m.id)).toEqual(["m2", "m1"]);
    expect(init.settings.today).toBe("2026年12月27日星期日");
    expect(init.history).toEqual([]);
    // 同田的其他会话能注入 m3（含跨作物记忆）
    const other = store.create({ workspaceId: "w1", cropPackId: "builtin-rice", modelSnapshot: null });
    expect(buildSessionInit(deps(), other.id).memories.map((m) => m.id)).toEqual(["m3", "m2", "m1"]);

    // 默认区（无工作区）没有设备：模型看不到设备工具（票 43）
    const def = store.create({ workspaceId: null, cropPackId: "builtin-rice", modelSnapshot: null });
    expect(buildSessionInit(deps(), def.id).devices).toEqual({ sensor: false, camera: false });
  });

  it("simulatedToday 设置后系统提示词的「今天」按情境日期（与红线判定同口径）", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const { id } = store.create({ workspaceId: "w1", cropPackId: "builtin-rice", modelSnapshot: null });
    const simulated = { ...baseSettings, simulatedToday: "2026-08-06" };
    const init = buildSessionInit(deps({ getSettings: () => simulated }), id);
    expect(init.settings.today).toBe("2026年8月6日星期四");
  });

  it("memoryEnabled=false 时不注入任何记忆", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const { id } = store.create({ workspaceId: "w1", cropPackId: "builtin-rice", modelSnapshot: null });
    addMemory("m1", "w1", "水稻", 10);
    const off = { ...baseSettings, memoryEnabled: false };
    expect(buildSessionInit(deps({ getSettings: () => off }), id).memories).toEqual([]);
  });

  it("会话或技能包不存在时显式报错", () => {
    resetDb();
    expect(() => buildSessionInit(deps(), "missing")).toThrow("会话不存在");
    const { id } = store.create({ workspaceId: null, cropPackId: "builtin-rice", modelSnapshot: null });
    const orphan = createSessionStore({ db, packs: { byId: () => null } });
    expect(() => buildSessionInit(deps({ store: orphan }), id)).toThrow("作物技能包不存在");
  });
});
