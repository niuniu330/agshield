/** kb 官方库替身 + 用户资料库的 FTS5 层测试（node:sqlite 在系统 Node 24 可用）。 */
import { describe, expect, it, beforeEach, afterAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { initOfficialKb } from "../src/main/kb/official.js";
import { UserArchive } from "../src/main/kb/user.js";
import { openDb, type Db } from "../src/main/db.js";
import { resolveDirs } from "../src/main/paths.js";

const tmp = mkdtempSync(join(tmpdir(), "agri-kb-test-"));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const dirs = resolveDirs(tmp, join(root, "assets"));
const db: Db = openDb(dirs);

let kb: ReturnType<typeof initOfficialKb>;
let archive: UserArchive;

beforeEach(() => {
  db.raw.exec("DELETE FROM kb_official_fts; DELETE FROM kb_user_fts; DELETE FROM user_doc; DELETE FROM kv;");
  kb = initOfficialKb(join(root, "assets/knowledge"), db);
  archive = new UserArchive(db, undefined);
});

afterAll(() => {
  db.close();
});

describe("官方知识库替身（ADR-0006/0009：接口即缝）", () => {
  it("实体卡进 pack 分区，禁限用名录进 shared 分区", () => {
    const packHits = kb.search({ library: "pack", query: "稻瘟病", limit: 5 });
    expect(packHits.length).toBeGreaterThan(0);
    expect(packHits[0]?.library).toBe("pack");
    const banHits = kb.search({ library: "shared", query: "六六六", limit: 5 });
    expect(banHits.length).toBeGreaterThan(0);
    expect(banHits[0]?.ref).toContain("公告");
  });

  it("检索结果带版本日期（票 29：UI 必须显示名录数据版本）", () => {
    const hits = kb.search({ library: "shared", query: "禁限用农药名录", limit: 3 });
    expect(hits.some((h) => h.versionDate && /^\d{4}-\d{2}-\d{2}$/.test(h.versionDate))).toBe(true);
  });

  it("机理分组可检索", () => {
    const hits = kb.search({ library: "shared", query: "三环唑", limit: 5 });
    expect(hits.length).toBeGreaterThan(0);
  });

  it("实体清单可枚举（右栏知识库页）：23 个实体", () => {
    expect(kb.entities().length).toBe(23);
    expect(kb.entityById("rice-blast")?.name).toBe("稻瘟病");
    expect(kb.entityById("rice-planthopper")?.name).toBe("稻飞虱");
  });

  it("L0 入口词表 / L1 非病害排除层 / 权威源目录可检索", () => {
    const l0 = kb.search({ library: "pack", query: "冒穿", limit: 5 });
    expect(l0.length).toBeGreaterThan(0);
    const l1 = kb.search({ library: "pack", query: "药害", limit: 5 });
    expect(l1.length).toBeGreaterThan(0);
    const auth = kb.search({ library: "shared", query: "农药登记", limit: 5 });
    expect(auth.length).toBeGreaterThan(0);
  });

  it("法律禁止性条款进 shared 分区（红线扩展）", () => {
    const hits = kb.search({ library: "shared", query: "安全间隔期", limit: 5 });
    expect(hits.length).toBeGreaterThan(0);
  });

  it("短查询回退 LIKE 不炸", () => {
    const hits = kb.search({ library: "pack", query: "螟", limit: 5 });
    expect(Array.isArray(hits)).toBe(true);
  });

  it("多词查询按 OR 召回（长句不再因全词 AND 命中 0）", () => {
    const hits = kb.search({ library: "pack", query: "稻瘟病 叶瘟 梭形病斑 症状 鉴别要点", limit: 5 });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((h) => h.title.includes("稻瘟病") || h.snippet.includes("稻瘟病"))).toBe(true);
  });
});

describe("用户资料库（ADR-0013）", () => {
  it("TXT/MD 原地索引 + 检索", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const dir = join(tmp, "docs");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "稻瘟病笔记.md"), "# 稻瘟病\n破口前 3-5 天预防穗颈瘟，可选三环唑。本地试验记录：2025 年穗瘟偏重。");
    const r = archive.scanDir(dir);
    expect(r.added).toBe(1);
    const hits = archive.search("穗颈瘟", 3);
    expect(hits.length).toBe(1);
    expect(hits[0]?.ref).toContain("稻瘟病笔记.md");
  });

  it("文件被删后显式失效（不静默当作没命中）", async () => {
    const { mkdirSync, writeFileSync, rmSync } = await import("node:fs");
    const dir = join(tmp, "docs2");
    mkdirSync(dir, { recursive: true });
    const f = join(dir, "x.md");
    writeFileSync(f, "纹枯病防治指标：病丛率 20%。");
    archive.scanDir(dir);
    rmSync(f);
    const r = archive.scanDir(dir);
    expect(r.messages.some((m) => m.includes("失效"))).toBe(true);
    expect(archive.status().invalidCount).toBe(1);
  });

  it("扫描件 PDF 拒收并给明确原因（不做 OCR）", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const dir = join(tmp, "docs3");
    mkdirSync(dir, { recursive: true });
    // 构造一个无文字层的假 PDF（%PDF 头 + 任意流）
    writeFileSync(join(dir, "scan.pdf"), Buffer.from("%PDF-1.4\n1 0 obj\nendobj\ntrailer\n%%EOF"));
    const r = archive.scanDir(dir);
    expect(r.failed).toBe(1);
    expect(r.messages.some((m) => m.includes("文字层") || m.includes("PDF"))).toBe(true);
  });
});
