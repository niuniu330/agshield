/** 会话存储（C2）：会话记录、行日志、记忆读取与删除转换，用生产 openDb 打 interface。 */
import fc from "fast-check";
import { describe, expect, it, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { ConversationRow, InstalledPack, RowDelta } from "@agri/domain";
import { openDb, type Db } from "../src/main/db.js";
import { resolveDirs } from "../src/main/paths.js";
import { createSessionStore } from "../src/main/session-store.js";

const tmp = mkdtempSync(join(tmpdir(), "agri-session-store-test-"));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const db: Db = openDb(resolveDirs(tmp, join(root, "assets")));

afterAll(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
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

/** 建会话的测试助手：模型快照固定为 m1（存储只落调用方给的快照，不读设置）。 */
const create = (workspaceId: string | null) => store.create({ workspaceId, cropPackId: "builtin-rice", modelSnapshot: { model: "m1" } });

function resetDb(): void {
  db.raw.exec("DELETE FROM memory_card; DELETE FROM session_row; DELETE FROM asset_ref; DELETE FROM model_usage; DELETE FROM memory; DELETE FROM session; DELETE FROM workspace;");
}

function addWorkspace(id: string, name: string): void {
  db.raw.prepare("INSERT INTO workspace (id, name, province, address, created_at) VALUES (?, ?, ?, ?, ?)").run(id, name, "湖南省", null, 1);
}

const row = (rowId: number, kind: "userInput" | "assistantText", text: string): ConversationRow =>
  kind === "userInput"
    ? { kind, rowId, turnId: "t1", createdAt: rowId, text, assetIds: [] }
    : { kind, rowId, turnId: "t1", createdAt: rowId, text, status: "streaming" };

describe("SessionStore（会话生命周期）", () => {
  it("搜索同时覆盖正文与标题/作物/田块/省份：正文命中带 turnId，元数据命中不带", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const { id: a } = create("w1");
    store.rename(a, "稻瘟病会话");
    store.persistRows(a, [{ op: "appended", row: row(1, "userInput", "发现卷叶") }]);
    const { id: b } = create(null);
    store.rename(b, "东田复查");
    expect(store.search("卷叶")).toEqual([{ sessionId: a, turnId: "t1", snippet: "发现卷叶" }]);
    // 默认区（b）没有田块：正文之外命中标题里的「东田」
    expect(store.search("东田")).toContainEqual({ sessionId: b, snippet: "东田复查" });
    addWorkspace("w2", "东田");
    const { id: c } = create("w2");
    store.rename(c, "复查");
    expect(store.search("东田")).toHaveLength(3);
    expect(store.search("东田")).toContainEqual({ sessionId: a, snippet: "东田" });
    expect(store.search("东田")).toContainEqual({ sessionId: b, snippet: "东田复查" });
    expect(store.search("东田")).toContainEqual({ sessionId: c, snippet: "东田" });
    expect(store.search("水稻")).toHaveLength(3);
    expect(store.search("水稻")).toContainEqual({ sessionId: b, snippet: "水稻" });
    expect(store.search("水稻")).toContainEqual({ sessionId: c, snippet: "水稻" });
    expect(store.search("湖南")).toHaveLength(2);
    expect(store.search("湖南")).toContainEqual({ sessionId: a, snippet: "湖南省" });
    expect(store.search("湖南")).toContainEqual({ sessionId: c, snippet: "湖南省" });
    // 正文命中优先：a 的标题也含「卷叶」时仍只返回正文命中（带 turnId）
    store.rename(a, "卷叶观察");
    expect(store.search("卷叶").find((h) => h.sessionId === a)?.turnId).toBe("t1");
  });

  it("正文搜索按会话定位最近命中，忽略坏行和思考，按字面处理通配符", () => {
    resetDb();
    const { id } = create(null);
    store.persistRows(id, [
      { op: "appended", row: row(1, "userInput", "发现卷叶") },
      { op: "appended", row: { ...row(2, "assistantText", "卷叶占比 5%"), turnId: "t2" } },
      { op: "appended", row: { kind: "reasoning", rowId: 3, turnId: "t3", text: "内部分析", status: "done", createdAt: 1 } },
    ]);
    db.raw.prepare("INSERT INTO session_row (session_id,row_id,turn_id,kind,payload,created_at) VALUES (?,4,'t4','userInput','{',1)").run(id);
    expect(store.search("卷叶")).toEqual([{ sessionId: id, turnId: "t2", snippet: "卷叶占比 5%" }]);
    expect(store.search("%")).toEqual(store.search("卷叶"));
    expect(store.search("内部分析")).toEqual([]);
    store.truncateFromTurn(id, "t2");
    expect(store.search("%")).toEqual([]);
    expect(store.search("卷叶")[0]?.turnId).toBe("t1");
  });

  it("create / list / meta / 存储事实（工作区、技能包、记忆摘要）", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const { id } = create("w1");
    expect(store.list().map((s) => s.id)).toEqual([id]);
    expect(store.meta(id)).toMatchObject({ workspaceName: "东田", cropPackName: "水稻" });

    db.raw
      .prepare("INSERT INTO memory (id, workspace_id, crop, created_at, title, brief, body, source_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run("m1", "w1", "水稻", 10, "稻瘟病史", "去年穗瘟", JSON.stringify({ entity: "稻瘟病" }), null);
    db.raw
      .prepare("INSERT INTO memory (id, workspace_id, crop, created_at, title, brief, body, source_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run("m2", "w1", "油菜", 11, "油菜菌核", "其他作物", "{}", null);

    expect(store.sessionRecord(id)).toMatchObject({ workspaceId: "w1", cropPack: { id: "builtin-rice", crop: "水稻" } });
    expect(store.sessionRecord("missing")).toBeNull();
    expect(store.workspaceGet("w1")).toEqual({ id: "w1", name: "东田", province: "湖南省", address: undefined });
    expect(store.workspaceGet("missing")).toBeNull();
    // 注入集事实按工作区隔离、不限作物，顺序为最新在前
    expect(store.memoryBriefs("w1").map((m) => m.id)).toEqual(["m2", "m1"]);

    // 默认区（无工作区）没有工作区行；会话记录照常返回
    const def = create(null);
    expect(store.sessionRecord(def.id)).toMatchObject({ workspaceId: null, cropPack: { id: "builtin-rice" } });
  });

  it("读取行时校验 schema：旧版/坏行跳过，不让整个会话打不开", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const { id } = create("w1");
    db.raw
      .prepare("INSERT INTO session_row (session_id, row_id, turn_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, 1, "t0", "consultation", JSON.stringify({ kind: "consultation", rowId: 1 }), 1);
    store.persistRows(id, [{ op: "appended", row: row(2, "userInput", "有效行") }]);
    expect(store.rows(id).map((r) => r.rowId)).toEqual([2]);
  });

  it("persistRows / markInterrupted / autoTitle / status / usage", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const { id } = create("w1");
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
    const { id } = create("w1");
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
    store.persistUsage(id, "t2", { promptTokens: 20, completionTokens: 5, modelId: "other", contextWindow: 32768 });
    expect(store.lastUsage(id)).toEqual({ promptTokens: 20, contextWindow: 32768 });
    expect(db.raw.prepare("SELECT model FROM model_usage WHERE session_id = ? AND turn_id = 't2'").get(id)).toMatchObject({ model: "other" });
    store.persistUsage(id, "t3", { promptTokens: 30, completionTokens: 5 });
    store.memoryCardSet(id, 1, "saved");
    store.memoryCardSet(id, 3, "dismissed");
    store.memoryCardSet(id, 4, "saved");
    store.setStatus(id, "streaming");
    expect(store.getStatus(id)).toBe("streaming");

    store.truncateFromTurn(id, "t2");
    expect(store.rows(id).map((r) => r.rowId)).toEqual([1, 2]);
    expect(store.memoryCards(id)).toEqual({ "1": "saved" });
    const usages = db.raw.prepare("SELECT turn_id FROM model_usage WHERE session_id = ? ORDER BY turn_id").all(id) as Array<{ turn_id: string }>;
    expect(usages.map((u) => u.turn_id)).toEqual(["t1"]);
  });

  it("recallMemory 按工作区隔离、不限作物，且不回读本会话保存的记忆；默认区没有记忆", () => {
    resetDb();
    addWorkspace("w1", "东田");
    addWorkspace("w2", "西田");
    const a = create("w1").id;
    const b = create("w2").id;
    const d = create(null).id;
    const ins = db.raw.prepare("INSERT INTO memory (id, workspace_id, crop, created_at, title, brief, body, source_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    ins.run("m1", "w1", "水稻", 10, "稻瘟病史", "去年穗瘟", JSON.stringify({ entity: "稻瘟病" }), null);
    ins.run("m2", "w1", "油菜", 11, "油菜菌核", "其他作物", JSON.stringify({ entity: "菌核病" }), null);
    ins.run("m3", "w1", "水稻", 12, "本会话病例", "来源会话是 a", "{}", a);

    expect(store.recallMemory(a, "m1")).toMatchObject({ title: "稻瘟病史", body: { entity: "稻瘟病" } });
    expect(store.recallMemory(a, "m2")).toMatchObject({ title: "油菜菌核", body: { entity: "菌核病" } });
    expect(store.recallMemory(a, "m3")).toBeNull();
    expect(store.recallMemory(b, "m1")).toBeNull();
    expect(store.recallMemory(d, "m1")).toBeNull();
  });

  it("recentDiagnoses 读诊断行并带会话/工作区归属", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const { id } = create("w1");
    store.rename(id, "稻瘟病会话");
    const diagnosis: ConversationRow = {
      kind: "diagnosis",
      rowId: 3,
      turnId: "t1",
      createdAt: 100,
      card: { entity: "稻瘟病", entityType: "disease", crop: "水稻", confidence: 0.9, evidence: [], differentials: [], citations: [], caveats: [], refused: false },
    };
    store.persistRows(id, [{ op: "appended", row: diagnosis }]);
    expect(store.search("稻瘟病")[0]).toMatchObject({ turnId: "t1", snippet: "稻瘟病" });
    expect(store.recentDiagnoses(12, null)).toEqual([]);
    expect(store.recentDiagnoses(12, "w1")).toEqual(store.recentDiagnoses());
    expect(store.recentDiagnoses()).toEqual([
      {
        sessionId: id,
        turnId: "t1",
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

  it("delete 与 deleteWorkspace 连带删除行、资产引用、用量；记忆随工作区删除", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const a = create("w1").id;
    const b = create("w1").id;
    store.persistRows(a, [{ op: "appended", row: row(1, "userInput", "a") }]);
    store.persistRows(b, [{ op: "appended", row: row(1, "userInput", "b") }]);
    db.raw
      .prepare("INSERT INTO memory (id, workspace_id, crop, created_at, title, brief, body, source_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run("m1", "w1", "水稻", 10, "t", "b", "{}", a);

    store.delete(a);
    expect(store.rows(a)).toEqual([]);
    expect(store.meta(b).id).toBe(b);
    // 删单个会话不删用户已保存的记忆（只随工作区删除）
    expect(db.raw.prepare("SELECT COUNT(*) AS c FROM memory WHERE id = 'm1'").get()).toEqual({ c: 1 });

    store.deleteWorkspace("w1");
    expect(store.workspaceSessionIds("w1")).toEqual([]);
    expect(db.raw.prepare("SELECT COUNT(*) AS c FROM memory").get()).toEqual({ c: 0 });
    expect(db.raw.prepare("SELECT COUNT(*) AS c FROM workspace").get()).toEqual({ c: 0 });
  });

  it("memoryBriefs 排除本会话保存的记忆（本会话不回灌），同田跨作物与会话可见", () => {
    resetDb();
    addWorkspace("w1", "东田");
    addWorkspace("w2", "西田");
    const a = create("w1").id;
    const b = create("w1").id;
    const ins = db.raw.prepare("INSERT INTO memory (id, workspace_id, crop, created_at, title, brief, body, source_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    ins.run("m_a", "w1", "水稻", 1, "来自 A", "b", "{}", a);
    ins.run("m_old", "w1", "油菜", 2, "旧会话", "b", "{}", null);
    ins.run("m_other", "w2", "水稻", 3, "别的田", "b", "{}", null);

    expect(store.memoryBriefs("w1", a).map((m) => m.id)).toEqual(["m_old"]);
    expect(store.memoryBriefs("w1", b).map((m) => m.id)).toEqual(["m_old", "m_a"]);
  });

  it("memoryUpdate 就地更新保留 id/创建时间/归属；memoryClearWorkspace 只清目标工作区", () => {
    resetDb();
    addWorkspace("w1", "东田");
    addWorkspace("w2", "西田");
    const sid = create("w1").id;
    const m1 = store.memoryCreate({ workspaceId: "w1", crop: "水稻", title: "旧标题", brief: "旧简述", body: { entity: "稻瘟病" }, sourceSessionId: sid });
    const m2 = store.memoryCreate({ workspaceId: "w2", crop: "水稻", title: "西田记忆", brief: "b", body: {} });
    db.raw.prepare("UPDATE memory SET created_at = 123 WHERE id = ?").run(m1.id);

    const updated = store.memoryUpdate({ id: m1.id, title: "新标题", brief: "新简述", body: { entity: "稻飞虱" } });
    expect(updated).toMatchObject({
      id: m1.id,
      workspaceId: "w1",
      crop: "水稻",
      title: "新标题",
      brief: "新简述",
      body: { entity: "稻飞虱" },
      sourceSessionId: sid,
      createdAt: 123,
    });
    expect(() => store.memoryUpdate({ id: "missing", title: "x", brief: "b", body: {} })).toThrow("记忆不存在");

    store.memoryClearWorkspace("w1");
    expect(store.memoryList("w1")).toEqual([]);
    expect(store.memoryList("w2").map((m) => m.id)).toEqual([m2.id]);
  });

  it("确认卡状态持久化：create 带 rowId 记 saved、dismiss 记 dismissed、删会话只清卡片状态不删记忆", () => {
    resetDb();
    addWorkspace("w1", "东田");
    const sid = create("w1").id;
    const m = store.memoryCreate({ workspaceId: "w1", crop: "水稻", title: "病例", brief: "b", body: { entity: "稻瘟病" }, sourceSessionId: sid, rowId: 5 });
    store.memoryCardSet(sid, 6, "dismissed");
    expect(store.memoryCards(sid)).toEqual({ "5": "saved", "6": "dismissed" });

    store.delete(sid);
    expect(store.memoryCards(sid)).toEqual({});
    expect(store.memoryList("w1").map((x) => x.id)).toEqual([m.id]);
  });
});

it("1250c84 · f87fd49 · 摘要注入与按 id 读取范围一致，重复确认只写一次，删除预览等于实际级联", () => {
  fc.assert(fc.property(fc.array(fc.tuple(fc.boolean(), fc.boolean(), fc.boolean()), { minLength: 1, maxLength: 9 }), (facts) => {
    resetDb();
    addWorkspace("w1", "东田");
    addWorkspace("w2", "西田");
    const sid = create("w1").id;
    const other = create("w2").id;
    const visible = new Set<string>();
    for (const [i, [sameField, rice, own]] of facts.entries()) {
      const workspaceId = sameField ? "w1" : "w2";
      const sourceSessionId = own ? (sameField ? sid : other) : undefined;
      const params = { workspaceId, crop: rice ? "水稻" : "玉米", title: String(i), brief: "b", body: {}, sourceSessionId, rowId: i + 1 };
      const memory = store.memoryCreate(params);
      if (sourceSessionId) expect(store.memoryCreate(params).id).toBe(memory.id);
      if (sameField && !own) visible.add(memory.id);
      expect(!!store.recallMemory(sid, memory.id)).toBe(visible.has(memory.id));
    }
    expect(new Set(store.memoryBriefs("w1", sid).map((m) => m.id))).toEqual(visible);
    const targetCount = facts.filter(([local]) => local).length;
    expect(store.workspaceDeletePreview("w1")).toEqual({ sessions: 1, memories: targetCount });
    store.deleteWorkspace("w1");
    expect(store.memoryList(null)).toHaveLength(facts.length - targetCount);
    expect(store.list().map((item) => item.id)).toEqual([other]);
  }), { numRuns: 35 });
});

it("4ff04f7 · 68462d2 · 过期追加不回滚正文，重生成失败原子回滚，崩溃修复幂等", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 9 }), fc.string(), (n, answer) => {
    resetDb();
    const { id } = create(null);
    const rows = Array.from({ length: n }, (_, i) => ({ ...row(i + 1, "assistantText", answer), turnId: "t" + i }));
    store.persistRows(id, rows.map((r) => ({ op: "appended", row: r })));
    store.persistRows(id, [{ op: "appended", row: row(1, "userInput", "过期") }]);
    expect(store.rows(id)).toEqual(rows);
    const invalid = { ...rows[0]!, rowId: n + 1, text: 1n } as unknown as ConversationRow;
    expect(() => store.persistRows(id, [{ op: "appended", row: invalid }], "t0")).toThrow();
    expect(store.rows(id)).toEqual(rows);
    const recovered = store.markInterrupted(id);
    expect(recovered.every((r) => r.kind === "assistantText" && r.status === "interrupted")).toBe(true);
    expect(store.markInterrupted(id)).toEqual(recovered);
  }), { numRuns: 30 });
});

it("957b793 · e4633e5 · 会话搜索按字面匹配，最近正文命中优先于元数据，截断后恢复上一处", () => {
  fc.assert(fc.property(fc.constantFrom("%", "_", "?", "果", "N"), fc.integer({ min: 2, max: 10 }), (symbol, n) => {
    resetDb();
    const term = "a" + symbol + "z";
    const { id } = create(null);
    store.rename(id, term);
    store.autoTitle(id, "自动标题");
    const decoy = create(null);
    store.rename(decoy.id, "aXz");
    const rows = Array.from({ length: n }, (_, i) => ({ ...row(i + 1, i % 2 ? "userInput" : "assistantText", term.toUpperCase()), turnId: "t" + i }));
    store.persistRows(id, rows.map((row) => ({ op: "appended", row })));
    for (const r of rows.reverse()) {
      expect(store.search(term)).toEqual([{ sessionId: id, turnId: r.turnId, snippet: term.toUpperCase() }]);
      store.truncateFromTurn(id, r.turnId);
    }
    expect(store.search(term)).toEqual([{ sessionId: id, snippet: term }]);
  }), { numRuns: 20 });
});
