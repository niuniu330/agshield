/**
 * 官方知识库加载器（apps/desktop/src/main/kb/official.ts）：
 * 新布局 v2（assets/knowledge/{shared,rice,wheat,maize}）的三作物隔离、层与结构化键过滤、
 * 缺口可检索、seedVersion 随内容变化、校验错误定位；以及旧资产（legacy 路径）回归。
 *
 * 夹具是合成数据（不依赖 assets/knowledge 的真实内容，也不写资产目录）。
 */
import fc from "fast-check";
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { KB_CROPS as CROPS } from "@agri/domain";
import { PROFILES as defaults, asRecord, gap, makePack, makeShared, resign, type Json } from "./kb-fixture.js";
import { initOfficialKb, type OfficialKb } from "../src/main/kb/official.js";
import { openDb, openOfficialDb, openUserArchiveDb, type Db } from "../src/main/db.js";
import { resolveDirs } from "../src/main/paths.js";

const PROFILES = {
  rice: { ...defaults.rice, entityB: "rice-planthopper", nameB: "稻飞虱" },
  wheat: defaults.wheat,
  maize: { ...defaults.maize, entityA: "maize-leaf-blight", entityB: "maize-stalk-rot", nameB: "茎腐病", foodCategory: "玉米籽粒" },
};

function writePartition(dir: string, files: Record<string, unknown>): void {
  mkdirSync(dir, { recursive: true });
  if (files["l3-neighborhood.json"]) {
    const area = asRecord(files["l3-neighborhood.json"]);
    area.entries = [];
    area.gaps = [gap("邻域资料暂无", "仅作提示")];
  }
  for (const [name, data] of Object.entries(resign(files))) {
    writeFileSync(join(dir, name), JSON.stringify(data, null, 2), "utf8");
  }
}

function writeBundle(dir: string): void {
  writePartition(join(dir, "shared"), makeShared());
  for (const crop of CROPS) writePartition(join(dir, crop), makePack(PROFILES[crop]));
}

const tmp = mkdtempSync(join(tmpdir(), "agri-official-loader-"));
const knowledgeDir = join(tmp, "knowledge");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const dirs = resolveDirs(join(tmp, "userdata"), join(root, "assets"));
const db: Db = openOfficialDb(dirs);
let kb: OfficialKb;

beforeAll(() => {
  writeBundle(knowledgeDir);
  kb = initOfficialKb(knowledgeDir, db);
});

afterAll(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("官方知识库加载器：新布局 v2（合成三作物目录）", () => {
  it("三作物实体互不串档，显式 crop 取对应分区", () => {
    expect(kb.entities("rice").map((e) => e.id)).toEqual(["rice-blast", "rice-planthopper"]);
    expect(kb.entities("wheat").map((e) => e.id)).toEqual(["wheat-stripe-rust", "wheat-powdery-mildew"]);
    expect(kb.entities("maize").map((e) => e.id)).toEqual(["maize-leaf-blight", "maize-stalk-rot"]);
    expect(kb.entityById("wheat", "wheat-stripe-rust")?.name).toBe("条锈病");
    expect(kb.entityById("wheat", "rice-blast")).toBeNull();
  });

  it("省略 crop 的旧调用仍按 rice 解析（迁移期兼容）", () => {
    expect(kb.entities().map((e) => e.id)).toEqual(["rice-blast", "rice-planthopper"]);
    expect(kb.entityById("rice-blast")?.name).toBe("稻瘟病");
  });

  it("pack 检索按 crop 隔离：查小麦不会命中水稻内容", () => {
    const hits = kb.search({ library: "pack", crop: "wheat", query: "条锈病", limit: 10 });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.crop === "wheat")).toBe(true);
    const riceHits = kb.search({ library: "pack", crop: "rice", query: "稻瘟病", limit: 10 });
    expect(riceHits.every((h) => h.crop === "rice")).toBe(true);
    // 小麦分区查不到稻瘟病；无对应条目时只回小麦自己的缺口声明行（仍是 wheat，不泄漏水稻内容）
    const wheatMiss = kb.search({ library: "pack", crop: "wheat", query: "稻瘟病", limit: 10 });
    expect(wheatMiss.every((h) => h.crop === "wheat" && h.id.startsWith("gap:"))).toBe(true);
    expect(wheatMiss.some((h) => h.id.startsWith("gap:rice:"))).toBe(false);
  });

  it("layer 过滤：L3 层只返回剂量/阈值/登记等数值规则行", () => {
    const hits = kb.search({ library: "pack", crop: "rice", layer: "L3", query: "三环唑", limit: 20 });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.layer === "L3")).toBe(true);
    const entitiesHits = kb.search({ library: "pack", crop: "rice", layer: "entities", query: "稻瘟病", limit: 20 });
    expect(entitiesHits.every((h) => h.layer === "entities")).toBe(true);
  });

  it("结构化键过滤：entityId / activeIngredient / registrationNumber / foodCategory", () => {
    const byEntity = kb.search({ library: "pack", crop: "rice", entityId: "rice-blast", limit: 20 });
    expect(byEntity.length).toBeGreaterThan(0);
    expect(byEntity.every((h) => h.crop === "rice")).toBe(true);

    const byIngredient = kb.search({ library: "pack", crop: "rice", activeIngredient: "三环唑", limit: 20 });
    expect(byIngredient.length).toBeGreaterThan(0);

    const byAlias = kb.search({ library: "pack", crop: "rice", activeIngredient: "比艳", limit: 20 });
    expect(byAlias.length).toBeGreaterThan(0);

    const byRegistration = kb.search({ library: "pack", crop: "rice", registrationNumber: "PD20101234", limit: 20 });
    expect(byRegistration.length).toBeGreaterThan(0);
    expect(byRegistration.every((h) => h.ref.includes("PD20101234"))).toBe(true);

    const byFood = kb.search({ library: "pack", crop: "wheat", foodCategory: "小麦", limit: 20 });
    expect(byFood.length).toBeGreaterThan(0);
    expect(byFood.every((h) => h.crop === "wheat")).toBe(true);
  });

  it("shared 分区可检索并带版本日期（红线数据版本必须可见）", () => {
    const hits = kb.search({ library: "shared", query: "六六六", limit: 5 });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.ref).toContain("公告");
    expect(hits.some((h) => h.versionDate && /^\d{4}-\d{2}-\d{2}$/.test(h.versionDate))).toBe(true);
    const legal = kb.search({ library: "shared", query: "不得超范围使用农药", limit: 5 });
    expect(legal.length).toBeGreaterThan(0);
    const irac = kb.search({ library: "shared", query: "三环唑", limit: 10 });
    expect(irac.length).toBeGreaterThan(0);
  });

  it("显式缺口可检索：文件 gaps 返回缺口原因与降级规则", () => {
    const hits = kb.search({ library: "pack", crop: "rice", query: "邻域", limit: 10 });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((h) => h.snippet.includes("降级规则"))).toBe(true);
    const gapHit = hits.find((h) => h.id.startsWith("gap:rice:l3-neighborhood.json"));
    expect(gapHit).toBeDefined();
    expect(gapHit?.crop).toBe("rice");
    expect(gapHit?.layer).toBe("L3");
    expect(gapHit?.ref).toContain("l3-neighborhood.json");
  });

  it("同版本索引被截断后重开，恢复全部条目和原顺序", () => {
    const rows = db.raw.prepare("SELECT id FROM kb_official_fts ORDER BY rowid");
    const expected = rows.all();
    expect(expected.length).toBeGreaterThan(1);
    fc.assert(fc.property(fc.integer({ min: 0, max: expected.length - 1 }), (keep) => {
      db.raw.prepare("DELETE FROM kb_official_fts WHERE rowid > ?").run(keep);
      expect(initOfficialKb(knowledgeDir, db).seedVersion()).toBe(kb.seedVersion());
      expect(rows.all()).toEqual(expected);
    }), { numRuns: 10, examples: [[0], [expected.length - 1]] });
  });

  it("seedVersion 随文件内容变化（内容变了必须重建）", () => {
    const before = kb.seedVersion();
    const dir = join(knowledgeDir, "maize");
    const entitiesPath = join(dir, "entities.json");
    const entities = JSON.parse(readFileSync(entitiesPath, "utf8")) as Json;
    (entities["entries"] as Json[])[0]!["symptoms"] = "改写后的症状描述";
    writeFileSync(entitiesPath, JSON.stringify(entities, null, 2), "utf8");
    // manifest 的构建校验值随之失效 → 加载器必须报错（内容与 manifest 不一致）
    expect(() => initOfficialKb(knowledgeDir, db)).toThrow();

    const layerFiles = makePack(PROFILES.maize);
    layerFiles["entities.json"] = entities;
    writePartition(dir, layerFiles);
    const after = initOfficialKb(knowledgeDir, db).seedVersion();
    expect(after).not.toBe(before);
    kb = initOfficialKb(knowledgeDir, db);
  });

  it("校验错误定位到文件 + 记录路径", () => {
    const dir = join(tmp, "broken");
    writeBundle(dir);
    const entitiesPath = join(dir, "wheat", "entities.json");
    const entities = JSON.parse(readFileSync(entitiesPath, "utf8")) as Json;
    (entities["entries"] as Json[])[0]!["citations"] = [];
    writeFileSync(entitiesPath, JSON.stringify(entities, null, 2), "utf8");

    let message = "";
    try {
      initOfficialKb(dir, db);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("wheat/entities.json");
    expect(message).toContain("entries[0].citations");
  });
});

describe("官方知识库加载器：真实仓库分区（legacy 已删除，严格 v2）", () => {
  it("三作物分区齐全：实体枚举 + 单参兼容 + shared 检索", () => {
    const repo = initOfficialKb(join(root, "assets/knowledge"), db);
    expect(repo.entities().length).toBe(35);
    expect(repo.entities("wheat").length).toBe(19);
    expect(repo.entities("maize").length).toBe(20);
    expect(repo.entityById("rice-blast")?.name).toBe("稻瘟病");
    expect(repo.entityById("rice", "rice-blast")?.name).toBe("稻瘟病");
    const hits = repo.search({ library: "shared", query: "六六六", limit: 5 });
    expect(hits.length).toBeGreaterThan(0);
  });

  it("缺少新布局 manifest 的目录直接抛错，不再回退旧根文件", () => {
    const empty = mkdtempSync(join(tmpdir(), "agri-kb-no-layout-"));
    try {
      expect(() => initOfficialKb(empty, db)).toThrow(/manifest/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("知识库物理拆分迁移（票 44）：旧主库三表移除、用户表保留，独立库可重建", () => {
  it("旧 agri.db 打开后丢弃 kb_official_fts/kb_user_fts/user_doc；独立 official/user-archive 库各自建表", () => {
    const legacyRoot = mkdtempSync(join(tmpdir(), "agri-kb-legacy-db-"));
    try {
      const legacyDirs = resolveDirs(legacyRoot, join(root, "assets"));
      const raw = new DatabaseSync(legacyDirs.db);
      raw.exec(`
        CREATE TABLE schema_migration (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL);
        CREATE TABLE workspace (id TEXT PRIMARY KEY, name TEXT NOT NULL, province TEXT NOT NULL, address TEXT, created_at INTEGER NOT NULL);
        CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE user_doc (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, title TEXT NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL, chunk_count INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'ok', reason TEXT, indexed_at INTEGER NOT NULL);
        CREATE VIRTUAL TABLE kb_official_fts USING fts5(
          id UNINDEXED, title, text, ref UNINDEXED, library UNINDEXED, partition UNINDEXED, version_date UNINDEXED, entity UNINDEXED,
          tokenize='trigram'
        );
        CREATE VIRTUAL TABLE kb_user_fts USING fts5(id UNINDEXED, doc_id UNINDEXED, title, text, ref UNINDEXED, path UNINDEXED, tokenize='trigram');
      `);
      raw.prepare("INSERT INTO schema_migration (version, checksum, applied_at) VALUES (1, 'x', 0)").run();
      raw.prepare("INSERT INTO schema_migration (version, checksum, applied_at) VALUES (2, 'y', 0)").run();
      raw.prepare("INSERT INTO workspace (id, name, province, created_at) VALUES ('w1', '测试田块', '江苏省', 0)").run();
      raw.prepare("INSERT INTO kv (key, value) VALUES ('kb_official_seed_version', 'legacy:oldhash')").run();
      raw.prepare("INSERT INTO kv (key, value) VALUES ('archive_last_scan', '123')").run();
      raw.prepare("INSERT INTO kb_official_fts (id, title, text) VALUES ('old:1', '旧行', '旧内容')").run();
      raw.prepare("INSERT INTO user_doc (id, path, title, size, mtime, chunk_count, status, indexed_at) VALUES ('u1', 'C:/x.md', 'x', 1, 1, 1, 'ok', 0)").run();
      raw.close();

      const migrated = openDb(legacyDirs);
      const legacyTables = migrated.raw
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('kb_official_fts','kb_user_fts','user_doc')")
        .all() as Array<{ name: string }>;
      expect(legacyTables).toHaveLength(0);
      const workspaces = migrated.raw.prepare("SELECT COUNT(*) AS n FROM workspace").get() as { n: number };
      expect(workspaces.n).toBe(1);
      const legacyKv = migrated.raw
        .prepare("SELECT key FROM kv WHERE key IN ('kb_official_seed_version','archive_last_scan','archive_index_version')")
        .all() as Array<{ key: string }>;
      expect(legacyKv).toHaveLength(0);
      migrated.close();

      const official = openOfficialDb(legacyDirs);
      const officialCols = (official.raw.prepare("PRAGMA table_info(kb_official_fts)").all() as Array<{ name: string }>).map((c) => c.name);
      for (const col of ["crop", "layer", "entity_id", "active_ingredient", "registration_number", "food_category"]) {
        expect(officialCols).toContain(col);
      }
      expect((official.raw.prepare("SELECT COUNT(*) AS n FROM kb_official_fts").get() as { n: number }).n).toBe(0);
      official.close();

      const archive = openUserArchiveDb(legacyDirs);
      const docCols = (archive.raw.prepare("PRAGMA table_info(user_doc)").all() as Array<{ name: string }>).map((c) => c.name);
      expect(docCols).toContain("index_version");
      expect(archive.raw.prepare("SELECT COUNT(*) AS n FROM kb_user_fts").get()).toEqual({ n: 0 });
      archive.close();
    } finally {
      rmSync(legacyRoot, { recursive: true, force: true });
    }
  });
});

