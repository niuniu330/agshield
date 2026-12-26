/**
 * 官方知识库加载器（apps/desktop/src/main/kb/official.ts）：
 * 新布局 v2（assets/knowledge/{shared,rice,wheat,maize}）的三作物隔离、层与结构化键过滤、
 * 缺口可检索、seedVersion 随内容变化、校验错误定位；以及旧资产（legacy 路径）回归。
 *
 * 夹具是合成数据（不依赖 assets/knowledge 的真实内容，也不写资产目录）。
 */
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import {
  CROPS,
  KB_SCHEMA_VERSION,
  PACK_FILE_SPECS,
  SHARED_FILE_SPECS,
  computeFilesChecksum,
  recordCountFor,
  type Crop,
} from "../src/main/kb/schema.js";
import { initOfficialKb, type OfficialKb } from "../src/main/kb/official.js";
import { openDb, type Db } from "../src/main/db.js";
import { resolveDirs } from "../src/main/paths.js";

type Json = Record<string, unknown>;

const VERSION = "2026.12";
const VERSION_DATE = "2026-12-25";
const ACCESSED_AT = "2026-12-25";

interface CropProfile {
  crop: Crop;
  entityA: string;
  entityB: string;
  nameA: string;
  nameB: string;
  foodCategory: string;
  region: string;
  label: string;
}

const PROFILES: Record<Crop, CropProfile> = {
  rice: {
    crop: "rice",
    entityA: "rice-blast",
    entityB: "rice-planthopper",
    nameA: "稻瘟病",
    nameB: "稻飞虱",
    foodCategory: "稻谷",
    region: "长江中下游稻区",
    label: "水稻",
  },
  wheat: {
    crop: "wheat",
    entityA: "wheat-stripe-rust",
    entityB: "wheat-powdery-mildew",
    nameA: "条锈病",
    nameB: "白粉病",
    foodCategory: "小麦",
    region: "黄淮海麦区",
    label: "小麦",
  },
  maize: {
    crop: "maize",
    entityA: "maize-leaf-blight",
    entityB: "maize-stalk-rot",
    nameA: "大斑病",
    nameB: "茎腐病",
    foodCategory: "玉米籽粒",
    region: "黄淮海夏玉米区",
    label: "玉米",
  },
};

function cite(
  ref: string,
  opts: { title?: string; publisher?: string; publishedAt?: string; authority?: string; url?: string } = {},
): Json {
  return {
    title: opts.title ?? "全国农技中心 农作物病虫害防控技术资料",
    ref,
    ...(opts.url ? { url: opts.url } : {}),
    publisher: opts.publisher ?? "全国农业技术推广服务中心",
    publishedAt: opts.publishedAt ?? "2024",
    accessedAt: ACCESSED_AT,
    authority: opts.authority ?? "L2",
  };
}

/** 语言事实（田间访谈语料）出处：不得冒充官方出处。 */
function corpusCite(ref: string): Json {
  return {
    title: "田间口语语料记录",
    ref,
    publisher: "田间访谈语料",
    publishedAt: "2026",
    accessedAt: ACCESSED_AT,
    authority: "language-corpus",
  };
}

function gap(reason: string, fallbackRule: string): Json {
  return {
    status: "not-available",
    reason,
    fallbackRule,
    searchNotes: ["检索农业农村部公告与全国农技中心公开资料"],
  };
}

function makeEntities(p: CropProfile): Json {
  const make = (id: string, name: string): Json => ({
    id,
    name,
    aliases: [`${name}部位别名`],
    type: "disease",
    pathogenOrTaxon: `${name}病原`,
    symptoms: `${name}的典型症状描述`,
    conditions: `${name}的发生条件描述`,
    atomicFeatures: [
      { term: `${name}典型病斑`, polarity: "present", note: "肉眼可见" },
      { term: "霉层", polarity: "absent" },
    ],
    negativeExamples: [{ name: `${name}相似症状`, reason: "缺少典型病斑与霉层" }],
    citations: [cite(`${p.region} 2024年防控技术方案 第3页 ${name}`)],
    gaps: [],
    doseAvailable: true,
  });
  return {
    schemaVersion: KB_SCHEMA_VERSION,
    crop: p.crop,
    version: VERSION,
    versionDate: VERSION_DATE,
    note: `${p.label}实体卡合成夹具`,
    gaps: [],
    entries: [make(p.entityA, p.nameA), make(p.entityB, p.nameB)],
  };
}

function makePack(p: CropProfile): Record<string, Json> {
  const layerFiles: Record<string, Json> = {
    "entities.json": makeEntities(p),
    "l0-lexicon.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${p.label} L0 入口词表合成夹具`,
      gaps: [],
      entries: [
        {
          id: "l0-symptom-1",
          surface: `${p.nameA}症状词`,
          kind: "症状词",
          mapsToEntityIds: [p.entityA],
          note: "农户口语症状词",
          citations: [corpusCite(`2026年${p.label}区农户访谈记录 第2页`)],
        },
        {
          id: "l0-stage-tiller",
          surface: "分蘖",
          kind: "生育期词",
          mapsToStage: "分蘖期",
          note: "生育期口语词",
          citations: [corpusCite(`2026年${p.label}区农户访谈记录 第3页`)],
        },
      ],
    },
    "l1-non-disease.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${p.label} L1 非病害排除层合成夹具`,
      gaps: [],
      entries: [
        {
          id: `${p.crop}-l1-nitrogen`,
          name: "缺氮黄化（生理性）",
          kind: "缺素",
          criteria: "全田均匀黄化、老叶先黄，无病斑无霉层",
          action: "按缺素处置，不开杀菌剂",
          diagnosticGap: "缺氮与根系损伤需田间挖根确认",
          followUp: ["补拍根系照片", "询问近期施肥记录"],
          relatedEntityIds: [p.entityA],
          citations: [cite(`${p.region} 2024年防控技术方案 第5页 缺氮`, { authority: "L1" })],
        },
      ],
    },
    "l2-differentials.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${p.label} L2 成对鉴别合成夹具`,
      gaps: [],
      entries: [
        {
          id: `${p.crop}-l2-1`,
          entityIds: [p.entityA, p.entityB],
          features: [
            {
              term: "病斑形状",
              observations: { [p.entityA]: "梭形或条状", [p.entityB]: "云纹状" },
            },
          ],
          decisionNote: "病斑形状与霉层颜色两项同时吻合才判为该病",
          citations: [cite(`${p.region} 2024年防控技术方案 表2 鉴别要点`)],
        },
      ],
    },
    "l3-thresholds.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${p.label} L3 防治阈值合成夹具`,
      gaps: [],
      entries: [
        {
          id: `${p.crop}-threshold-1`,
          entityId: p.entityA,
          region: p.region,
          stage: "分蘖期",
          indicator: "病丛率",
          comparator: ">=",
          value: 20,
          unit: "%",
          action: "达标后按登记范围用药",
          version: "2024年防控技术方案",
          citations: [cite(`${p.region} 2024年防控技术方案 表2 分蘖期病丛率`, { authority: "L3" })],
        },
      ],
    },
    "l3-doses.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${p.label} L3 剂量合成夹具`,
      gaps: [],
      entries: [
        {
          id: `${p.crop}-dose-1`,
          crop: p.crop,
          activeIngredient: "三环唑",
          content: "75%",
          formulation: "可湿性粉剂",
          target: p.nameA,
          targetEntityIds: [p.entityA],
          applicationMethod: "喷雾",
          dosage: { value: 20, unit: "克/亩" },
          activeIngredientDosage: { value: 15, unit: "g a.i./亩" },
          phiDays: 21,
          maxApplicationsPerSeason: 2,
          stageOrCondition: "破口前 3-5 天",
          citations: [
            cite(`GB/T 8321.3-2020 表3 ${p.nameA}`, {
              authority: "L3",
              title: "GB/T 8321.3-2020 农药合理使用准则 第3部分",
              publisher: "国家市场监督管理总局",
              publishedAt: "2020",
            }),
          ],
        },
      ],
    },
    "l3-mrl.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${p.label} L3 MRL 合成夹具`,
      gaps: [],
      entries: [
        {
          id: `${p.crop}-mrl-1`,
          pesticide: "三环唑",
          foodCategory: p.foodCategory,
          limit: { value: 0.5, unit: "mg/kg" },
          standardVersion: "GB 2763-2021",
          citations: [
            cite(`GB 2763-2021 表1 ${p.foodCategory} 三环唑`, {
              authority: "L3",
              title: "GB 2763-2021 食品安全国家标准 食品中农药最大残留限量",
              publisher: "国家卫生健康委员会",
              publishedAt: "2021",
            }),
          ],
        },
      ],
    },
    "l3-resistance.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${p.label} L3 抗性合成夹具`,
      gaps: [],
      entries: [
        {
          id: `${p.crop}-resistance-1`,
          entityId: p.entityA,
          pesticide: "吡虫啉",
          region: p.region,
          monitorYear: 2023,
          conclusion: "轮换",
          evidenceValue: { value: 12.5, unit: "倍" },
          evidenceNote: "抗性倍数",
          citations: [
            cite(`全国农技中心 2023年${p.label}抗药性监测报告 ${p.region}`, {
              authority: "L3",
              title: `2023年全国农业有害生物抗药性监测报告（${p.label}）`,
              publisher: "全国农业技术推广服务中心",
              publishedAt: "2023",
            }),
          ],
        },
      ],
    },
    "l3-registrations.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${p.label} L3 登记合成夹具`,
      gaps: [],
      entries: [
        {
          id: `${p.crop}-registration-1`,
          crop: p.crop,
          registrationNo: "PD20101234",
          approvalDate: "2010-05-10",
          registrant: "示例农药有限公司",
          activeIngredient: "三环唑",
          content: "75%",
          formulation: "可湿性粉剂",
          target: p.nameA,
          applicationMethod: "喷雾",
          dosage: { value: 20, unit: "克/亩" },
          phiDays: 21,
          maxApplicationsPerSeason: 2,
          stageOrCondition: "破口前 3-5 天",
          citations: [
            cite(`PD20101234 标签核准日期2010-05-10 ${p.nameA}`, {
              authority: "L3",
              title: "PD20101234 农药登记标签",
              publisher: "农业农村部农药检定所",
              publishedAt: "2010-05-10",
            }),
          ],
        },
      ],
    },
    "l3-neighborhood.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${p.label} L3 邻域约束合成夹具`,
      gaps: [],
      entries: [
        {
          id: `${p.crop}-neighborhood-1`,
          scene: "邻作水源",
          risk: "施药飘移污染水源",
          constraintLevel: "warning",
          legalBasis: "none",
          guidance: "施药前核对当地植保与生态环境部门指引，避开敏感水源",
          citations: [corpusCite(`2026年${p.label}区邻域访谈记录 第2页`)],
        },
      ],
    },
    "l3-tank-mix.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${p.label} L3 桶混结构性缺口夹具`,
      gaps: [gap("未检索到可核验的部级桶混官方依据", "不输出肯定性桶混推荐；建议分别施用并遵守标签间隔")],
      entries: [],
    },
    "l3-cultivar-resistance.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${p.label} L3 品种抗性结构性缺口夹具`,
      gaps: [gap("未检索到可核验的官方品种抗性名录", "不输出肯定性品种抗性结论；建议结合当地植保部门抗性监测")],
      entries: [],
    },
    "l4-phenology.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${p.label} L4 生育期合成夹具`,
      gaps: [],
      entries: [
        {
          id: `${p.crop}-stage-tiller`,
          stage: "分蘖期",
          order: 2,
          anchors: ["分蘖数增加、群体逐渐封行"],
          regionalDifferences: [{ region: p.region, note: "不同播期下分蘖期持续时长不同" }],
          controlWindows: [
            {
              targetEntityId: p.entityA,
              startStage: "分蘖期",
              endStage: "分蘖末期",
              note: "达标即防治",
            },
          ],
          disasterTimeline: [],
          recoverability: [],
          citations: [cite(`${p.region} 2024年防控技术方案 表4 生育期`)],
        },
      ],
    },
    "l5-fallback.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${p.label} L5 降级输出合成夹具`,
      gaps: [],
      entries: [
        {
          id: `${p.crop}-fallback-1`,
          scenario: "证据不足或鉴别不吻合",
          consequenceTiers: [
            { level: 1, consequence: "仅列候选", action: "说明依据不足" },
            { level: 2, consequence: "禁止给无出处剂量", action: "给出补事实清单" },
            { level: 3, consequence: "红线不确定时拦下用药", action: "提示核对现行名录" },
          ],
          candidates: [
            {
              entityId: p.entityA,
              description: "候选 A",
              matchPoints: ["病斑形状吻合"],
              mismatchPoints: ["缺霉层证据"],
            },
          ],
          postHocAttribution: ["建议留样送检并记录用药史"],
          evidenceChecklist: ["病叶照片", "用药记录"],
          degradationRules: [
            { layer: "L3", when: "无登记范围依据", rule: "不给具体药剂与剂量，只说明需查标签" },
          ],
          citations: [],
        },
      ],
    },
  };
  return layerFiles;
}

function makeShared(): Record<string, Json> {
  return {
    "banlist.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: "禁限用名录与法律禁止性条款合成夹具",
      gaps: [],
      entries: [
        {
          substance: "六六六",
          prohibitedScope: "全面禁用",
          kind: "banned",
          effectiveFrom: "2026-07-13",
          citations: [
            cite("农业农村部公告第1039号 附件 禁用名录", {
              authority: "L3",
              title: "农业农村部公告第1039号",
              publisher: "农业农村部",
              publishedAt: "2026-07-13",
            }),
          ],
        },
      ],
      legalProhibitions: [
        {
          id: "pesticide-reg-art-34",
          law: "农药管理条例",
          article: "第三十四条",
          provision: "不得超范围使用农药",
          effectiveFrom: "2022-05-01",
          citations: [
            cite("《农药管理条例》第34条 超范围用药", {
              authority: "L3",
              title: "农药管理条例",
              publisher: "国务院",
              publishedAt: "2022",
            }),
          ],
        },
      ],
    },
    "pesticide-aliases.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: "药名归一化合成夹具",
      gaps: [],
      standardNames: ["三环唑", "吡虫啉"],
      aliases: { "比艳": "三环唑" },
    },
    "irac-frac.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: "IRAC/FRAC 机理分组合成夹具",
      gaps: [],
      entries: [
        { generic: "三环唑", group: "FRAC 16.1", family: "黑色素生物合成抑制剂" },
        { generic: "吡虫啉", group: "IRAC 4A", family: "新烟碱类" },
      ],
    },
    "authority-sources.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: "权威源目录合成夹具",
      gaps: [],
      groups: [
        {
          name: "官方标准与公告",
          sources: [{ title: "农业农村部", url: "https://www.moa.gov.cn/", usage: "查禁限用公告" }],
        },
      ],
    },
  };
}

/** 写分区文件并生成/重算 manifest（记录数 + 构建校验值）。 */
function writePartition(dir: string, partition: "shared" | Crop, layerFiles: Record<string, Json>): void {
  mkdirSync(dir, { recursive: true });
  const specs = partition === "shared" ? SHARED_FILE_SPECS : PACK_FILE_SPECS;
  const files = specs.map((spec) => {
    const data = layerFiles[spec.path];
    if (data === undefined) throw new Error(`fixture: 缺少 ${partition}/${spec.path}`);
    const entry: Json = { path: spec.path, layer: spec.layer, records: recordCountFor(spec.path, data) ?? 0 };
    if ("table" in spec) entry.table = spec.table;
    return entry;
  });
  const manifest: Json = {
    schemaVersion: KB_SCHEMA_VERSION,
    partition: partition === "shared" ? "shared" : "pack",
    ...(partition === "shared" ? {} : { crop: partition }),
    version: VERSION,
    versionDate: VERSION_DATE,
    note: `${partition} 合成夹具 manifest`,
    files,
    sources: [cite("农业农村部公告第1039号 附件", { authority: "L3", title: "农业农村部公告第1039号", publisher: "农业农村部", publishedAt: "2026-07-13" })],
    gaps: [],
    build: { checksum: computeFilesChecksum(layerFiles), generatedAt: VERSION_DATE },
  };
  for (const [name, data] of Object.entries(layerFiles)) {
    writeFileSync(join(dir, name), JSON.stringify(data, null, 2), "utf8");
  }
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
}

const tmp = mkdtempSync(join(tmpdir(), "agri-official-loader-"));
const knowledgeDir = join(tmp, "knowledge");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const dirs = resolveDirs(join(tmp, "userdata"), join(root, "assets"));
const db: Db = openDb(dirs);
let kb: OfficialKb;

beforeAll(() => {
  writePartition(join(knowledgeDir, "shared"), "shared", makeShared());
  for (const crop of CROPS) {
    writePartition(join(knowledgeDir, crop), crop, makePack(PROFILES[crop]));
  }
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
    expect(kb.search({ library: "pack", crop: "wheat", query: "稻瘟病", limit: 10 }).length).toBe(0);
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

  it("显式缺口可检索：桶混/品种抗性空表返回缺口原因与降级规则", () => {
    const hits = kb.search({ library: "pack", crop: "rice", query: "桶混", limit: 10 });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((h) => h.snippet.includes("降级规则"))).toBe(true);
    const gapHit = hits.find((h) => h.id.startsWith("gap:rice:l3-tank-mix.json"));
    expect(gapHit).toBeDefined();
    expect(gapHit?.crop).toBe("rice");
    expect(gapHit?.layer).toBe("L3");
    expect(gapHit?.ref).toContain("l3-tank-mix.json");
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
    writePartition(dir, "maize", layerFiles);
    const after = initOfficialKb(knowledgeDir, db).seedVersion();
    expect(after).not.toBe(before);
    kb = initOfficialKb(knowledgeDir, db);
  });

  it("校验错误定位到文件 + 记录路径", () => {
    const dir = join(tmp, "broken");
    writePartition(join(dir, "shared"), "shared", makeShared());
    for (const crop of CROPS) writePartition(join(dir, crop), crop, makePack(PROFILES[crop]));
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
    expect(repo.entities().length).toBe(36);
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

describe("官方知识库数据库迁移：kb_official_fts 增列不动用户表", () => {
  it("旧库（无结构化列）打开后补齐列，用户表数据保留", () => {
    const legacyRoot = mkdtempSync(join(tmpdir(), "agri-kb-legacy-db-"));
    try {
      const legacyDirs = resolveDirs(legacyRoot, join(root, "assets"));
      const raw = new DatabaseSync(legacyDirs.db);
      raw.exec(`
        CREATE TABLE schema_migration (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL);
        CREATE TABLE workspace (id TEXT PRIMARY KEY, name TEXT NOT NULL, province TEXT NOT NULL, address TEXT, created_at INTEGER NOT NULL);
        CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT);
        CREATE VIRTUAL TABLE kb_official_fts USING fts5(
          id UNINDEXED, title, text, ref UNINDEXED, library UNINDEXED, partition UNINDEXED, version_date UNINDEXED, entity UNINDEXED,
          tokenize='trigram'
        );
      `);
      raw.prepare("INSERT INTO schema_migration (version, checksum, applied_at) VALUES (1, 'x', 0)").run();
      raw.prepare("INSERT INTO schema_migration (version, checksum, applied_at) VALUES (2, 'y', 0)").run();
      raw.prepare("INSERT INTO workspace (id, name, province, created_at) VALUES ('w1', '测试田块', '江苏省', 0)").run();
      raw.prepare("INSERT INTO kv (key, value) VALUES ('kb_official_seed_version', 'legacy:oldhash')").run();
      raw.prepare("INSERT INTO kb_official_fts (id, title, text) VALUES ('old:1', '旧行', '旧内容')").run();
      raw.close();

      const migrated = openDb(legacyDirs);
      const cols = (migrated.raw.prepare("PRAGMA table_info(kb_official_fts)").all() as Array<{ name: string }>).map((c) => c.name);
      expect(cols).toContain("crop");
      expect(cols).toContain("layer");
      expect(cols).toContain("entity_id");
      expect(cols).toContain("active_ingredient");
      expect(cols).toContain("registration_number");
      expect(cols).toContain("food_category");
      const workspaces = migrated.raw.prepare("SELECT COUNT(*) AS n FROM workspace").get() as { n: number };
      expect(workspaces.n).toBe(1);
      const staleRows = migrated.raw.prepare("SELECT COUNT(*) AS n FROM kb_official_fts").get() as { n: number };
      expect(staleRows.n).toBe(0);
      migrated.close();
    } finally {
      rmSync(legacyRoot, { recursive: true, force: true });
    }
  });
});

