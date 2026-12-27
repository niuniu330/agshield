/** kb 官方库替身 + 用户资料库的 FTS5 层测试（node:sqlite 在系统 Node 24 可用）。 */
import { describe, expect, it, afterAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { kbSearchParamsSchema } from "@agri/domain";
import { initOfficialKb, type OfficialKb } from "../src/main/kb/official.js";
import { UserArchive } from "../src/main/kb/user.js";
import { executeKbSearch } from "../src/main/bridge-router.js";
import { openDb, type Db } from "../src/main/db.js";
import { resolveDirs } from "../src/main/paths.js";

const tmp = mkdtempSync(join(tmpdir(), "agri-kb-test-"));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const dirs = resolveDirs(tmp, join(root, "assets"));
const db: Db = openDb(dirs);

// 测试只读官方库，不需要每个用例重载（initOfficialKb 加载三作物全部文件需数秒，会撞 10s 钩子超时）。
db.raw.exec("DELETE FROM kb_official_fts; DELETE FROM kb_user_fts; DELETE FROM user_doc; DELETE FROM kv;");
const kb: OfficialKb = initOfficialKb(join(root, "assets/knowledge"), db);
const archive: UserArchive = new UserArchive(db, undefined);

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

  it("实体清单可枚举（右栏知识库页）：水稻 35 个实体", () => {
    expect(kb.entities().length).toBe(35);
    expect(kb.entityById("rice-blast")?.name).toBe("稻瘟病");
    expect(kb.entityById("rice-planthopper")?.name).toBe("稻飞虱");
  });

  it("三作物分区按 manifest 加载：wheat/maize 不再为空", () => {
    expect(kb.entityById("rice", "rice-blast")?.name).toBe("稻瘟病");
    expect(kb.entityById("wheat", "rice-blast")).toBeNull();
    expect(kb.entities("rice").length).toBe(35);
    expect(kb.entities("wheat").length).toBe(19);
    expect(kb.entities("maize").length).toBe(20);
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

describe("官方知识库质量修复回归（真实 assets/knowledge）", () => {
  it("玉米/小麦 MRL 数值准确且标明非剂量；类别继承专行优先", () => {
    const acetochlor = kb.search({ library: "pack", crop: "maize", activeIngredient: "乙草胺", foodCategory: "玉米", limit: 20 });
    const acMrl = acetochlor.filter((h) => h.title.startsWith("MRL："));
    expect(acMrl.length).toBeGreaterThan(0);
    expect(acMrl.every((h) => h.title.includes("在 玉米 限量 0.05mg/kg"))).toBe(true);
    expect(acMrl.every((h) => h.snippet.includes("非用药剂量"))).toBe(true);

    // 甲基对硫磷无玉米专行，仅旱粮类继承行 0.02：按 foodCategory=玉米 查询应带回并标注继承
    const pt = kb.search({ library: "pack", crop: "maize", activeIngredient: "甲基对硫磷", foodCategory: "玉米", limit: 20 });
    expect(pt.some((h) => h.title.startsWith("MRL：") && h.title.includes("旱粮类") && h.title.includes("0.02mg/kg") && h.snippet.includes("类别继承行"))).toBe(true);

    // 敌敌畏同时有玉米专行(0.2)与旱粮类(0.1)：查玉米只回专行
    const ddv = kb.search({ library: "pack", crop: "maize", activeIngredient: "敌敌畏", foodCategory: "玉米", limit: 20 });
    const ddvMrl = ddv.filter((h) => h.title.startsWith("MRL："));
    expect(ddvMrl.length).toBeGreaterThan(0);
    expect(ddvMrl.every((h) => h.title.includes("在 玉米 限量 0.2mg/kg"))).toBe(true);

    // 小麦丙环唑为 0.05（不被旧跨表污染的 0.02 替代）
    const prop = kb.search({ library: "pack", crop: "wheat", activeIngredient: "丙环唑", foodCategory: "小麦", limit: 20 });
    const propMrl = prop.filter((h) => h.title.startsWith("MRL：丙环唑 在 小麦"));
    expect(propMrl.length).toBe(1);
    expect(propMrl[0]?.title).toContain("0.05mg/kg");
  });

  it("doseAvailable 由 l3-doses / l3-registrations 实算而非静态虚标", () => {
    // GB/T 8321 十册入库后：小麦条锈病有粉唑醇/氟环唑/戊唑醇+肟菌酯等标准剂量 → true
    for (const id of ["wheat-head-blight", "wheat-powdery-mildew", "wheat-crown-rot", "wheat-stripe-rust"]) {
      expect(kb.entityById("wheat", id)?.doseAvailable).toBe(true);
    }
    for (const id of ["maize-fall-armyworm", "maize-asian-corn-borer", "maize-northern-leaf-blight"]) {
      expect(kb.entityById("maize", id)?.doseAvailable).toBe(true);
    }
    expect(kb.entityById("maize", "maize-cotton-bollworm")?.doseAvailable).toBe(false);
  });

  it("登记区间与单靶标拆分准确（丙硫唑条斑病 90~100、氰烯菌酯浸种不套小麦 PHI）", () => {
    const regs = kb.search({ library: "pack", crop: "rice", registrationNumber: "PD20120238", limit: 20 })
      .filter((h) => h.title.startsWith("登记："));
    const bls = regs.filter((h) => h.title.includes("细菌性条斑病"));
    expect(bls.length).toBe(1);
    expect(bls[0]?.title).toContain("90~100毫升/亩");
    expect(regs.filter((h) => h.title.includes("细菌性条斑病") && h.title.includes("70~80"))).toHaveLength(0);

    const bakanae = kb.search({ library: "pack", crop: "rice", registrationNumber: "PD20121670", limit: 10 })
      .filter((h) => h.title.startsWith("登记："));
    expect(bakanae.length).toBe(1);
    expect(bakanae[0]?.snippet).toContain("phiDays：0");
    expect(bakanae[0]?.snippet).toContain("未规定水稻浸种的收获安全间隔期");
  });

  it("方案推荐通用名可按 entityId 检索且不含剂量，含量剂型输入可归一命中", () => {
    const recHits = kb.search({ library: "pack", crop: "wheat", entityId: "wheat-stripe-rust", limit: 20 })
      .filter((h) => h.title.startsWith("推荐通用名药剂"));
    expect(recHits.length).toBeGreaterThan(0);
    expect(recHits.every((h) => h.snippet.includes("不含具体用量与PHI"))).toBe(true);

    const byFormulated = kb.search({ library: "pack", crop: "wheat", activeIngredient: "430克/升戊唑醇悬浮剂", limit: 20 });
    expect(byFormulated.some((h) => h.ref.includes("PD20170759"))).toBe(true);
  });

  it("红线卡与剂量缺口卡前置且不破坏桥层 kbSearchResultSchema 过滤", () => {
    const pack = { official: true, crop: "水稻", knowledgePointer: "rice" as const };

    const red = executeKbSearch(
      kbSearchParamsSchema.parse({ library: "pack", activeIngredient: "氧乐果", limit: 5 }),
      pack,
      kb,
      archive,
    );
    expect(red.length).toBeGreaterThan(0);
    expect(red[0]?.title).toContain("红线判定（L1）");
    expect(red[0]?.title).toContain("PROHIBITED");

    const maizePack = { official: true, crop: "玉米", knowledgePointer: "maize" as const };
    const gap = executeKbSearch(
      kbSearchParamsSchema.parse({ library: "pack", activeIngredient: "四唑虫酰胺", limit: 10 }),
      maizePack,
      kb,
      archive,
    );
    expect(gap.some((h) => h.title.includes("剂量缺口提示") || h.title.startsWith("数据缺口"))).toBe(true);
    expect(gap.some((h) => h.title.startsWith("推荐通用名药剂"))).toBe(true);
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
