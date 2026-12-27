/** 会话存储（C2）：会话记录、行日志、记忆读取与删除转换，用生产 openDb 打 interface。 */
import { describe, expect, it, afterAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  settingsSchema,
  type ConversationRow,
  type InstalledPack,
  type RowDelta,
} from "@agri/domain";
import { openDb, type Db } from "../src/main/db.js";
import { resolveDirs } from "../src/main/paths.js";
import { createSessionStore } from "../src/main/session-store.js";

const tmp = mkdtempSync(join(tmpdir(), "agri-session-store-test-"));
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
  memoryEnabled: true,
});

const store = createSessionStore({
  db,
  packs: { byId: (id) => (id === pack.id ? pack : null) },
  mcp: {
    toolDeclarations: () => [{ serverId: "sensor", name: "get_current_reading", description: "" }],
    // 只有工作区 w1 配了传感器（票 43：设备按工作区解析，默认区恒无设备）
    workspaceDevices: (workspaceId) => ({ sensor: workspaceId === "w1", camera: false }),
  },
  getSettings: () => settings,
});

function resetDb(): void {
  db.raw.exec("DELETE FROM session_row; DELETE FROM asset_ref; DELETE FROM model_usage; DELETE FROM memory; DELETE FROM session; DELETE FROM workspace;");
}

function addWorkspace(id: string, name: string): void {
  db.raw.prepare("INSERT INTO workspace (id, name, province, address, created_at) VALUES (?, ?, ?, ?, ?)").run(id, name, "湖南省", null, 1);
}

const row = (rowId: number, kind: "userInput" | "assistantText", text: string): ConversationRow =>
  kind === "userInput"
    ? { kind, rowId, turnId: "t1", createdAt: rowId, text, assetIds: [] }
    : { kind, rowId, turnId: "t1", createdAt: rowId, text, status: "streaming" };

describe("SessionStore（会话生命周期）", () => {
  it("create / list / meta / init 组装工作区、记忆、模型与 MCP 工具", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const { id } = store.create({ workspaceId: "w1", cropPackId: "builtin-rice" });
    expect(store.list().map((s) => s.id)).toEqual([id]);
    expect(store.meta(id)).toMatchObject({ workspaceName: "东田", cropPackName: "水稻" });

    db.raw
      .prepare("INSERT INTO memory (id, workspace_id, crop, created_at, title, brief, body, source_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run("m1", "w1", "水稻", 10, "稻瘟病史", "去年穗瘟", JSON.stringify({ entity: "稻瘟病" }), null);
    db.raw
      .prepare("INSERT INTO memory (id, workspace_id, crop, created_at, title, brief, body, source_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run("m2", "w1", "油菜", 11, "油菜菌核", "其他作物", "{}", null);

    const init = store.init(id);
    expect(init.workspace).toMatchObject({ id: "w1", name: "东田" });
    expect(init.cropPack.id).toBe("builtin-rice");
    expect(init.model.model).toBe("m1");
    expect(init.mcpTools).toHaveLength(1);
    expect(init.devices).toEqual({ sensor: true, camera: false });
    expect(init.memories.map((m) => m.id)).toEqual(["m1"]);
    expect(init.history).toEqual([]);

    // 默认区（无工作区）没有设备：模型看不到设备工具（票 43）
    const def = store.create({ workspaceId: null, cropPackId: "builtin-rice" });
    expect(store.init(def.id).devices).toEqual({ sensor: false, camera: false });
  });

  it("读取行时校验 schema：旧版/坏行跳过，不让整个会话打不开", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const { id } = store.create({ workspaceId: "w1", cropPackId: "builtin-rice" });
    db.raw
      .prepare("INSERT INTO session_row (session_id, row_id, turn_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, 1, "t0", "consultation", JSON.stringify({ kind: "consultation", rowId: 1 }), 1);
    store.persistRows(id, [{ op: "appended", row: row(2, "userInput", "有效行") }]);
    expect(store.rows(id).map((r) => r.rowId)).toEqual([2]);
  });

  it("persistRows / markInterrupted / autoTitle / status / usage", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const { id } = store.create({ workspaceId: "w1", cropPackId: "builtin-rice" });
    const deltas: RowDelta[] = [
      { op: "appended", row: row(1, "userInput", "第一问") },
      { op: "appended", row: row(2, "assistantText", "半截回答") },
    ];
    store.persistRows(id, deltas);
    expect(store.rows(id)).toHaveLength(2);

    const interrupted = store.markInterrupted(id);
    const assistant = interrupted.find((r) => r.kind === "assistantText");
    expect(assistant?.kind === "assistantText" ? assistant.status : "").toBe("interrupted");

    store.autoTitle(id, "这是一个超过二十四字的长标题用来验证截断行为是否正确");
    expect(store.meta(id).title).toHaveLength(24);
    store.rename(id, "手改标题");
    store.autoTitle(id, "不应覆盖");
    expect(store.meta(id).title).toBe("手改标题");

    store.setStatus(id, "streaming");
    expect((db.raw.prepare("SELECT status FROM session WHERE id = ?").get(id) as { status: string }).status).toBe("streaming");

    store.persistUsage(id, "t1", { promptTokens: 10, completionTokens: 5 });
    const usage = db.raw.prepare("SELECT model, prompt_tokens, completion_tokens FROM model_usage WHERE session_id = ?").get(id) as {
      model: string;
      prompt_tokens: number;
      completion_tokens: number;
    };
    expect(usage).toEqual({ model: "m1", prompt_tokens: 10, completion_tokens: 5 });
  });

  it("truncateFromTurn 删除该回合及之后行并清理对应 model_usage；getStatus 返回真实状态", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const { id } = store.create({ workspaceId: "w1", cropPackId: "builtin-rice" });
    const t = (rowId: number, turnId: string): ConversationRow => ({
      kind: "userInput",
      rowId,
      turnId,
      createdAt: rowId,
      text: `m${rowId}`,
      assetIds: [],
    });
    store.persistRows(id, [
      { op: "appended", row: t(1, "t1") },
      { op: "appended", row: t(2, "t1") },
      { op: "appended", row: t(3, "t2") },
      { op: "appended", row: t(4, "t3") },
    ]);
    store.persistUsage(id, "t1", { promptTokens: 10, completionTokens: 5 });
    store.persistUsage(id, "t2", { promptTokens: 20, completionTokens: 5 });
    store.persistUsage(id, "t3", { promptTokens: 30, completionTokens: 5 });
    store.setStatus(id, "streaming");
    expect(store.getStatus(id)).toBe("streaming");

    store.truncateFromTurn(id, "t2");
    expect(store.rows(id).map((r) => r.rowId)).toEqual([1, 2]);
    const usages = db.raw.prepare("SELECT turn_id FROM model_usage WHERE session_id = ? ORDER BY turn_id").all(id) as Array<{ turn_id: string }>;
    expect(usages.map((u) => u.turn_id)).toEqual(["t1"]);
  });

  it("recallMemory 按工作区隔离；默认区没有记忆", () => {
    resetDb();
    addWorkspace("w1", "东田");
    addWorkspace("w2", "西田");
    const a = store.create({ workspaceId: "w1", cropPackId: "builtin-rice" }).id;
    const b = store.create({ workspaceId: "w2", cropPackId: "builtin-rice" }).id;
    const d = store.create({ workspaceId: null, cropPackId: "builtin-rice" }).id;
    db.raw
      .prepare("INSERT INTO memory (id, workspace_id, crop, created_at, title, brief, body, source_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run("m1", "w1", "水稻", 10, "稻瘟病史", "去年穗瘟", JSON.stringify({ entity: "稻瘟病" }), null);

    expect(store.recallMemory(a, "m1")).toMatchObject({ title: "稻瘟病史", body: { entity: "稻瘟病" } });
    expect(store.recallMemory(b, "m1")).toBeNull();
    expect(store.recallMemory(d, "m1")).toBeNull();
  });

  it("recentDiagnoses 读诊断行并带会话/工作区归属", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const { id } = store.create({ workspaceId: "w1", cropPackId: "builtin-rice" });
    store.rename(id, "稻瘟病会话");
    const diagnosis: ConversationRow = {
      kind: "diagnosis",
      rowId: 3,
      turnId: "t1",
      createdAt: 100,
      card: { entity: "稻瘟病", entityType: "disease", crop: "水稻", confidence: 0.9, evidence: [], differentials: [], citations: [], caveats: [], refused: false },
    };
    store.persistRows(id, [{ op: "appended", row: diagnosis }]);
    expect(store.recentDiagnoses()).toEqual([
      {
        sessionId: id,
        sessionTitle: "稻瘟病会话",
        workspaceId: "w1",
        workspaceName: "东田",
        entity: "稻瘟病",
        severity: undefined,
        confidence: 0.9,
        refused: false,
        createdAt: 100,
      },
    ]);
  });

  it("delete 与 deleteWorkspace 连带删除行、资产引用、用量、记忆与工作区", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const a = store.create({ workspaceId: "w1", cropPackId: "builtin-rice" }).id;
    const b = store.create({ workspaceId: "w1", cropPackId: "builtin-rice" }).id;
    store.persistRows(a, [{ op: "appended", row: row(1, "userInput", "a") }]);
    store.persistRows(b, [{ op: "appended", row: row(1, "userInput", "b") }]);
    db.raw
      .prepare("INSERT INTO memory (id, workspace_id, crop, created_at, title, brief, body, source_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run("m1", "w1", "水稻", 10, "t", "b", "{}", a);

    store.delete(a);
    expect(store.rows(a)).toEqual([]);
    expect(store.meta(b).id).toBe(b);

    store.deleteWorkspace("w1");
    expect(store.workspaceSessionIds("w1")).toEqual([]);
    expect(db.raw.prepare("SELECT COUNT(*) AS c FROM memory").get()).toEqual({ c: 0 });
    expect(db.raw.prepare("SELECT COUNT(*) AS c FROM workspace").get()).toEqual({ c: 0 });
  });
});
