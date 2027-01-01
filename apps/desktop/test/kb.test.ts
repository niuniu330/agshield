/** kb 官方库替身 + 用户资料库的 FTS5 层测试（node:sqlite 在系统 Node 24 可用）。 */
import fc from "fast-check";
import { describe, expect, it, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { crc32 } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { KB_CROPS, kbSearchParamsSchema } from "@agri/domain";
import { initOfficialKb, type OfficialKb } from "../src/main/kb/official.js";
import { UserArchive } from "../src/main/kb/user.js";
import { createKnowledgeRetrieval, type PackRef } from "../src/main/kb/search.js";
import { openOfficialDb, openUserArchiveDb, type Db } from "../src/main/db.js";
import { resolveDirs } from "../src/main/paths.js";

const tmp = mkdtempSync(join(tmpdir(), "agri-kb-test-"));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const dirs = resolveDirs(tmp, join(root, "assets"));
const db: Db = openOfficialDb(dirs);
const archiveDb: Db = openUserArchiveDb(dirs);

// 测试只读官方库，不需要每个用例重载（initOfficialKb 加载三作物全部文件需数秒，会撞 10s 钩子超时）。
db.raw.exec("DELETE FROM kb_official_fts; DELETE FROM kv;");
archiveDb.raw.exec("DELETE FROM kb_user_fts; DELETE FROM user_doc; DELETE FROM kv;");
const kb: OfficialKb = initOfficialKb(join(root, "assets/knowledge"), db);
const archive: UserArchive = new UserArchive(archiveDb, undefined, () => kb.lexicon());

afterAll(() => {
  db.close();
  archiveDb.close();
  rmSync(tmp, { recursive: true, force: true });
});

it("8353406 · efd1291 · 任意现有实体加无关词可回退，分区隔离、限量、排序和分隔符等价", () => {
  const entries = KB_CROPS.flatMap((crop) => kb.entities(crop));
  const separator = fc.constantFrom(" ", "，", ",", "、", "；", "\n");
  fc.assert(fc.property(fc.constantFrom(...entries), separator, fc.uuid(), fc.integer({ min: 1, max: 20 }), (entity, sep, extra, limit) => {
    const { crop, name, id } = entity;
    const p = { library: "pack" as const, crop, layer: "entities" as const };
    const hits = kb.search({ ...p, query: name + sep + extra, limit: 20 });
    expect(hits.some((h) => h.title.includes(name))).toBe(true);
    expect(hits.every((h) => h.library === p.library && h.crop === crop && h.layer === p.layer)).toBe(true);
    expect(kb.search({ ...p, query: name + " " + extra, limit })).toEqual(hits.slice(0, limit));
    expect(kb.search({ ...p, query: name, entityId: id }).some((h) => h.title.includes(name))).toBe(true);
    expect(kb.search({ library: "pack", crop, query: name, limit: 20 }).some((h) => h.title.includes(name))).toBe(true);
  }));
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

describe("检索回归：真实跑测中翻车的查询（2 字中文词 / AND 优先 / 红线可查）", () => {
  it("2 字词「缺钾/赤枯」在 L1 层命中生理性赤枯（缺钾型）", () => {
    const hits = kb.search({ library: "pack", crop: "rice", layer: "L1", query: "缺钾 赤枯 叶尖发黄发褐 非病害排除", limit: 5 });
    expect(hits[0]?.id).toBe("l1:rice:l1-physiological-blast");
  });

  it("飞虱若虫鉴别命中稻飞虱/稻叶蝉鉴别对（实体别名进 L2 文本）", () => {
    const hits = kb.search({ library: "pack", crop: "rice", layer: "L2", query: "褐飞虱 白背飞虱 灰飞虱 若虫 茎基部 鉴别", limit: 5 });
    expect(hits[0]?.id).toBe("l2:rice:l2-rice-pair-08");
  });

  it("L2 无对应鉴别对时返回该层数据缺口声明，不拿泛词凑无关条目", () => {
    const hits = kb.search({ library: "pack", crop: "maize", layer: "L2", query: "草地贪夜蛾 玉米螟 鉴别 虫粪 排孔", limit: 5 });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.id.startsWith("gap:maize:l2-differentials.json:"))).toBe(true);
  });

  it("L4 草地贪夜蛾心叶施药命中大喇叭口期（窗口文本含实体中文名）", () => {
    const hits = kb.search({ library: "pack", crop: "maize", layer: "L4", query: "草地贪夜蛾 心叶 点喷 喷雾 部位 施药方式", limit: 5 });
    expect(hits[0]?.id).toBe("l4:maize:l4-maize-bell");
  });

  it("L4 南方锈病命中含该病防控窗口的生育期（不再只返回「区域差异」）", () => {
    const hits = kb.search({ library: "pack", crop: "maize", layer: "L4", query: "南方锈病 大斑病 防治时机 推荐药剂 通用名", limit: 5 });
    expect(hits.some((h) => h.id === "l4:maize:l4-maize-bell" || h.id === "l4:maize:l4-maize-tassel")).toBe(true);
  });

  it("禁限用名录行可按 activeIngredient 查到（甲胺磷 PROHIBITED）", () => {
    const hits = kb.search({ library: "shared", query: "甲胺磷 禁用", activeIngredient: "甲胺磷", limit: 5 });
    expect(hits[0]?.title).toContain("红线判定（L1）");
    expect(hits[0]?.title).toContain("PROHIBITED");
    expect(hits.some((h) => h.id.startsWith("ban:") && h.title.includes("甲胺磷"))).toBe(true);
  });

  it("不在名录的药剂也给出红线判定卡（NOT_LISTED 不再静默缺席）", () => {
    const hits = kb.search({ library: "shared", query: "三环唑 禁限用 红线", activeIngredient: "三环唑", limit: 5 });
    expect(hits[0]?.title).toContain("红线判定（L1）");
    expect(hits[0]?.title).toContain("NOT_LISTED");
  });

  it("checkRedline 批量判定：四态 + 生效日 + 出处", () => {
    const r = kb.checkRedline(["三环唑", "甲胺磷", "1605"], "水稻", new Date("2026-12-30T12:00:00"));
    const verdictOf = (name: string): string | undefined => r.judgements.find((j) => j.substance === name)?.verdict;
    expect(verdictOf("三环唑")).toBe("NOT_LISTED");
    expect(verdictOf("甲胺磷")).toBe("PROHIBITED");
    // 别名 1605 → 对硫磷（禁用）
    expect(verdictOf("1605")).toBe("PROHIBITED");
    expect(r.effectiveFrom).toBeTruthy();
    expect(r.source).toBeTruthy();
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
    const retrievalFor = (p: PackRef) => createKnowledgeRetrieval({ officialKb: kb, userArchive: archive, packForSession: () => p });

    const red = retrievalFor(pack).searchFromBridge({
      sessionId: "s1",
      ...kbSearchParamsSchema.parse({ library: "pack", activeIngredient: "氧乐果", limit: 5 }),
    });
    expect(red.length).toBeGreaterThan(0);
    expect(red[0]?.title).toContain("红线判定（L1）");
    expect(red[0]?.title).toContain("PROHIBITED");

    const maizePack = { official: true, crop: "玉米", knowledgePointer: "maize" as const };
    const gap = retrievalFor(maizePack).searchFromBridge({
      sessionId: "s1",
      ...kbSearchParamsSchema.parse({ library: "pack", activeIngredient: "四唑虫酰胺", limit: 10 }),
    });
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
    const r = await archive.scanDir(dir);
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
    await archive.scanDir(dir);
    rmSync(f);
    const r = await archive.scanDir(dir);
    expect(r.messages.some((m) => m.includes("失效"))).toBe(true);
    expect(archive.status().invalidCount).toBe(1);
  });

  it("扫描件 PDF 拒收并给明确原因（不做 OCR）", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const dir = join(tmp, "docs3");
    mkdirSync(dir, { recursive: true });
    // 构造一个无文字层的假 PDF（%PDF 头 + 任意流）
    writeFileSync(join(dir, "scan.pdf"), Buffer.from("%PDF-1.4\n1 0 obj\nendobj\ntrailer\n%%EOF"));
    const r = await archive.scanDir(dir);
    expect(r.failed).toBe(1);
    expect(r.messages.some((m) => m.includes("文字层") || m.includes("PDF"))).toBe(true);
  });
});

describe("本地知识库加固（票 44）", () => {
  it("口语查询：停用词剥离 + 滑窗命中（稻飞虱用什么药）", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const dir = join(tmp, "docs4");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "防治笔记.md"), "# 稻飞虱防治\n稻飞虱用什么药？可选用三氟苯嘧啶，注意轮换用药。");
    await archive.scanDir(dir);
    const hits = archive.search("稻飞虱用什么药", 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.snippet).toContain("稻飞虱");
  });

  it("同义词扩展：土话“旋虫”命中“二化螟”", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const dir = join(tmp, "docs5");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "螟虫.md"), "二化螟在分蘖期造成枯鞘，卵孵化高峰后施药。");
    await archive.scanDir(dir);
    const hits = archive.search("旋虫", 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((h) => h.snippet.includes("二化螟"))).toBe(true);
  });

  it("2 字词走 LIKE 回退（稻瘟）", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const dir = join(tmp, "docs6");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "稻瘟.md"), "稻瘟病穗颈瘟在破口前预防。");
    await archive.scanDir(dir);
    const hits = archive.search("稻瘟", 5);
    expect(hits.length).toBeGreaterThan(0);
  });

  it(".doc 明确不收并提示另存为 .docx", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const dir = join(tmp, "docs7");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "旧资料.doc"), "legacy");
    const r = await archive.scanDir(dir);
    expect(r.messages.some((m) => m.includes(".doc") && m.includes("另存为 .docx"))).toBe(true);
  });

  it("失效/失败对 agent 可见（检索结果附状态提示）", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const dir = join(tmp, "docs8");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "可用.md"), "纹枯病防治指标：病丛率 20%。");
    writeFileSync(join(dir, "坏.pdf"), Buffer.from("%PDF-1.4\n1 0 obj\nendobj\ntrailer\n%%EOF"));
    await archive.scanDir(dir);
    const hits = archive.search("纹枯病", 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((h) => h.snippet.includes("[本地知识库状态]"))).toBe(true);
    const miss = archive.search("不存在的词条", 5);
    expect(miss.length).toBe(1);
    expect(miss[0]?.title).toContain("状态提示");
  });
});

/** 最小 stored ZIP 构造器（仅测试用，生成合法 .docx）。 */
function buildStoredZip(entries: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [nameStr, content] of Object.entries(entries)) {
    const name = Buffer.from(nameStr, "utf8");
    const data = Buffer.from(content, "utf8");
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const localTotal = Buffer.concat([local, name, data]);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cd, name]));
    parts.push(localTotal);
    offset += localTotal.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(central.length, 8);
  eocd.writeUInt16LE(central.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, eocd]);
}

/** 最小中文 Identity-H + ToUnicode PDF 构造器（仅测试用）。 */
function buildCjkPdf(): Buffer {
  const chars: Array<[string, string]> = [
    ["0001", "7A3B"],
    ["0002", "761F"],
    ["0003", "75C5"],
    ["0004", "9632"],
    ["0005", "6CBB"],
    ["0006", "7A57"],
    ["0007", "9888"],
    ["0008", "7834"],
    ["0009", "53E3"],
    ["000A", "524D"],
    ["000B", "9884"],
    ["000C", "4E09"],
    ["000D", "73AF"],
    ["000E", "5511"],
  ];
  const content = `BT /F1 12 Tf 100 700 Td <${chars.map((c) => c[0]).join("").repeat(2)}> Tj ET`;
  const cmap = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
${chars.length} beginbfchar
${chars.map((c) => `<${c[0]}> <${c[1]}>`).join("\n")}
endbfchar
endcmap
CMapName currentdict /CMap defineresource pop
end
end`;
  const bodies = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /SimSun /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /SimSun /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 >>",
    `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets = [0];
  bodies.forEach((b, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${b}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= bodies.length; i++) out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

describe("本地知识库中文 PDF 解析（票 44）", () => {
  it("Identity-H + ToUnicode 中文 PDF 正常入库并可检索（不拒收）", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const dir = join(tmp, "docs10");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "水稻病虫.pdf"), buildCjkPdf());
    const r = await archive.scanDir(dir);
    expect(r.added).toBe(1);
    const st = archive.status();
    expect(st.docsList.some((d) => d.path.endsWith("水稻病虫.pdf"))).toBe(true);
    const hits = archive.search("穗颈瘟", 5);
    expect(hits.some((h) => h.ref.includes("水稻病虫.pdf"))).toBe(true);
    expect(hits.some((h) => h.ref.includes("第 1 页"))).toBe(true);
  });
});

describe("本地知识库 docx 结构解析（票 44）", () => {
  it("中文 .docx 保留标题层级与表格行，片段带章节前缀", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const dir = join(tmp, "docs9");
    mkdirSync(dir, { recursive: true });
    const xml = `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>稻瘟病防治</w:t></w:r></w:p>
<w:p><w:r><w:t>穗颈瘟在破口前预防。</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>药剂</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>用量</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>三环唑</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>20%</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>`;
    const f = join(dir, "水稻病害.docx");
    writeFileSync(f, buildStoredZip({ "word/document.xml": xml }));
    const r = await archive.scanDir(dir);
    expect(r.added).toBe(1);
    const hits = archive.search("三环唑", 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((h) => h.ref.includes("水稻病害.docx") && h.snippet.includes("三环唑 | 20%"))).toBe(true);
    const h2 = archive.search("穗颈瘟", 5);
    expect(h2.some((h) => h.ref.includes("稻瘟病防治"))).toBe(true);
  });
});
