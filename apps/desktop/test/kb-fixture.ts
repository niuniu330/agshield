import { CROP_LABELS } from "@agri/domain";
import {
  KB_SCHEMA_VERSION,
  PACK_FILE_SPECS,
  SHARED_FILE_SPECS,
  computeFilesChecksum,
  recordCountFor,
  type Crop,
  type KnowledgeBundle,
} from "../src/main/kb/schema.js";

const ACCESSED_AT = "2026-12-25";
const VERSION = "2026.12";
const VERSION_DATE = "2026-12-25";

export type Json = Record<string, unknown>;

interface CropProfile {
  crop: Crop;
  entityA: string;
  entityB: string;
  nameA: string;
  nameB: string;
  foodCategory: string;
  region: string;
  corpusRef: string;
}

export const PROFILES: Record<Crop, CropProfile> = {
  rice: {
    crop: "rice",
    entityA: "rice-blast",
    entityB: "rice-sheath-blight",
    nameA: "稻瘟病",
    nameB: "纹枯病",
    foodCategory: "稻谷",
    region: "长江中下游稻区",
    corpusRef: "2026年稻区农户访谈记录 第2页",
  },
  wheat: {
    crop: "wheat",
    entityA: "wheat-stripe-rust",
    entityB: "wheat-powdery-mildew",
    nameA: "条锈病",
    nameB: "白粉病",
    foodCategory: "小麦",
    region: "黄淮海麦区",
    corpusRef: "2026年麦区农户访谈记录 第2页",
  },
  maize: {
    crop: "maize",
    entityA: "maize-northern-leaf-blight",
    entityB: "maize-southern-rust",
    nameA: "大斑病",
    nameB: "南方锈病",
    foodCategory: "玉米",
    region: "黄淮海夏玉米区",
    corpusRef: "2026年玉米区农户访谈记录 第2页",
  },
};

export function citation(
  ref: string,
  opts: { authority?: string; title?: string; publisher?: string; publishedAt?: string; url?: string } = {},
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

function corpusCitation(ref: string): Json {
  return {
    title: "田间口语语料记录",
    ref,
    publisher: "田间访谈语料",
    publishedAt: "2026",
    accessedAt: ACCESSED_AT,
    authority: "language-corpus",
  };
}

export function gap(reason: string, fallbackRule: string): Json {
  return { status: "not-available", reason, fallbackRule, searchNotes: ["检索农业农村部公告与全国农技中心公开资料"] };
}

export function asRecord(v: unknown): Json {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("fixture: expected object");
  return v as Json;
}

export function entriesOf(files: Record<string, unknown>, name: string): Json[] {
  const file = asRecord(files[name]);
  if (!Array.isArray(file.entries)) throw new Error(`fixture: ${name} has no entries`);
  return file.entries.map(asRecord);
}

export function firstCitation(entry: Json): Json {
  const citations = entry.citations;
  if (!Array.isArray(citations) || citations.length === 0) throw new Error("fixture: expected citations");
  return asRecord(citations[0]);
}

function makeEntity(p: CropProfile, id: string, name: string): Json {
  return {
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
    citations: [citation(`${p.region} ${name} 2024年防控技术方案 第3页`)],
    gaps: [],
  };
}

function metadata(note: string, crop?: Crop) {
  return { schemaVersion: KB_SCHEMA_VERSION, version: VERSION, versionDate: VERSION_DATE, note, gaps: [], ...(crop && { crop }) };
}

export function makePack(p: CropProfile): Record<string, unknown> {
  const entityA = makeEntity(p, p.entityA, p.nameA);
  const entityB = makeEntity(p, p.entityB, p.nameB);
  const cropLabel = CROP_LABELS[p.crop];

  const layerFiles: Record<string, unknown> = {
    "entities.json": {
      ...metadata(`${cropLabel}实体卡合成夹具`, p.crop),
      entries: [entityA, entityB],
    },
    "l0-lexicon.json": {
      ...metadata(`${cropLabel} L0 入口词表合成夹具`, p.crop),
      entries: [
        {
          id: "l0-symptom-1",
          surface: `${p.nameA}症状词`,
          kind: "症状词",
          mapsToEntityIds: [p.entityA],
          note: "农户口语症状词",
          citations: [corpusCitation(p.corpusRef)],
        },
        {
          id: "l0-stage-tiller",
          surface: "分蘖",
          kind: "生育期词",
          mapsToStage: "分蘖期",
          note: "生育期口语词",
          citations: [corpusCitation(p.corpusRef)],
        },
      ],
    },
    "l1-non-disease.json": {
      ...metadata(`${cropLabel} L1 非病害排除层合成夹具`, p.crop),
      entries: [
        {
          id: `${p.crop}-l1-nitrogen`,
          name: "缺氮黄化（生理性）",
          kind: "缺素",
          criteria: "全田均匀黄化、老叶先黄，无病斑无霉层",
          numericCriteria: [
            {
              indicator: "全田黄化比例",
              comparator: ">=",
              value: 30,
              unit: "%",
              citation: citation(`${p.region} 2024年防控技术方案 表1 缺氮诊断`, { authority: "L1" }),
            },
          ],
          action: "按缺素处置，不开杀菌剂",
          diagnosticGap: "缺氮与根系损伤需田间挖根确认",
          followUp: ["补拍根系照片", "询问近期施肥记录"],
          relatedEntityIds: [p.entityA],
          citations: [citation(`${p.region} 2024年防控技术方案 第5页 缺氮`, { authority: "L1" })],
        },
      ],
    },
    "l2-differentials.json": {
      ...metadata(`${cropLabel} L2 成对鉴别合成夹具`, p.crop),
      entries: [
        {
          id: `${p.crop}-l2-1`,
          entityIds: [p.entityA, p.entityB],
          features: [
            {
              term: "病斑形状",
              observations: { [p.entityA]: "梭形或条状", [p.entityB]: "云纹状" },
            },
            {
              term: "霉层颜色",
              observations: { [p.entityA]: "灰绿色", [p.entityB]: "白色" },
            },
          ],
          decisionNote: "病斑形状与霉层颜色两项同时吻合才判为该病",
          citations: [citation(`${p.region} 2024年防控技术方案 表2 鉴别要点`)],
        },
      ],
    },
    "l3-thresholds.json": {
      ...metadata(`${cropLabel} L3 防治阈值合成夹具`, p.crop),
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
          citations: [citation(`${p.region} 2024年防控技术方案 表2 分蘖期病丛率`, { authority: "L3" })],
        },
      ],
    },
    "l3-doses.json": {
      ...metadata(`${cropLabel} L3 GB/T 8321 剂量合成夹具`, p.crop),
      entries: [
        {
          id: `${p.crop}-dose-1`,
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
            citation("GB/T 8321.3-2020 表3 水稻稻瘟病", {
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
      ...metadata(`${cropLabel} L3 MRL 合成夹具`, p.crop),
      entries: [
        {
          id: `${p.crop}-mrl-1`,
          pesticide: "三环唑",
          foodCategory: p.foodCategory,
          limit: { value: 0.5, unit: "mg/kg" },
          standardVersion: "GB 2763-2021",
          citations: [
            citation(`GB 2763-2021 表1 ${p.foodCategory} 三环唑`, {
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
      ...metadata(`${cropLabel} L3 抗性合成夹具`, p.crop),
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
            citation(`全国农技中心 2023年${cropLabel}抗药性监测报告 ${p.region}`, {
              authority: "L3",
              title: `2023年全国农业有害生物抗药性监测报告（${cropLabel}）`,
              publisher: "全国农业技术推广服务中心",
              publishedAt: "2023",
            }),
          ],
        },
      ],
    },
    "l3-registrations.json": {
      ...metadata(`${cropLabel} L3 登记合成夹具`, p.crop),
      entries: [
        {
          id: `${p.crop}-registration-1`,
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
            citation("PD20101234 标签核准日期2010-05-10 水稻稻瘟病", {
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
      ...metadata(`${cropLabel} L3 邻域约束合成夹具`, p.crop),
      entries: [
        {
          id: `${p.crop}-neighborhood-1`,
          scene: "邻作水源",
          risk: "施药飘移污染水源",
          constraintLevel: "warning",
          legalBasis: "none",
          guidance: "施药前核对当地植保与生态环境部门指引，避开敏感水源",
          citations: [corpusCitation(`${p.corpusRef} 邻域访谈`)],
        },
      ],
    },
    "l4-phenology.json": {
      ...metadata(`${cropLabel} L4 生育期合成夹具`, p.crop),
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
          disasterTimeline: [{ event: "低温冷害", timing: "分蘖期", note: "灾后 3 天内调查" }],
          recoverability: [{ criterion: "心叶未枯死", note: "可恢复生长" }],
          citations: [citation(`${p.region} 2024年防控技术方案 表4 生育期`)],
        },
      ],
    },
  };

  const files: Json[] = PACK_FILE_SPECS.map((spec) => {
    const file: Json = { path: spec.path, layer: spec.layer, records: recordCountFor(spec.path, layerFiles[spec.path]) ?? 0 };
    if ("table" in spec) file.table = spec.table;
    return file;
  });

  const manifest: Json = {
    schemaVersion: KB_SCHEMA_VERSION,
    partition: "pack",
    crop: p.crop,
    version: VERSION,
    versionDate: VERSION_DATE,
    note: `${cropLabel}合成夹具 manifest`,
    files,
    sources: [citation(`${p.region} 2024年防控技术方案 第1页`, { title: "2024年农作物病虫害防控技术方案", publishedAt: "2024" })],
    build: { checksum: computeFilesChecksum(layerFiles), generatedAt: VERSION_DATE },
  };

  return { ...layerFiles, "manifest.json": manifest };
}

export function makeShared(): Record<string, unknown> {
  const layerFiles: Record<string, unknown> = {
    "banlist.json": {
      ...metadata("禁限用名录与法律禁止性条款合成夹具"),
      entries: [
        {
          substance: "六六六",
          prohibitedScope: "全面禁用",
          kind: "banned",
          effectiveFrom: "2026-07-13",
          citations: [
            citation("农业农村部公告第1039号 附件 禁用名录", {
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
            citation("《农药管理条例》第34条 超范围用药", {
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
      ...metadata("药名归一化合成夹具"),
      standardNames: ["三环唑", "吡虫啉"],
      aliases: { "比艳": "三环唑" },
    },
    "irac-frac.json": {
      ...metadata("IRAC/FRAC 机理分组合成夹具"),
      entries: [
        { generic: "三环唑", group: "FRAC 16.1", family: "黑色素生物合成抑制剂" },
        { generic: "吡虫啉", group: "IRAC 4A", family: "新烟碱类" },
      ],
    },
    "authority-sources.json": {
      ...metadata("权威源目录合成夹具"),
      groups: [
        {
          name: "官方标准与公告",
          sources: [{ title: "农业农村部", url: "https://www.moa.gov.cn/", usage: "查禁限用公告" }],
        },
      ],
    },
  };

  const files: Json[] = SHARED_FILE_SPECS.map((spec) => ({
    path: spec.path,
    layer: spec.layer,
    records: recordCountFor(spec.path, layerFiles[spec.path]) ?? 0,
  }));

  const manifest: Json = {
    schemaVersion: KB_SCHEMA_VERSION,
    partition: "shared",
    version: VERSION,
    versionDate: VERSION_DATE,
    note: "共享分区合成夹具 manifest",
    files,
    sources: [citation("农业农村部公告第1039号 附件", { authority: "L3", title: "农业农村部公告第1039号", publisher: "农业农村部", publishedAt: "2026-07-13" })],
    build: { checksum: computeFilesChecksum(layerFiles), generatedAt: VERSION_DATE },
  };
  return { ...layerFiles, "manifest.json": manifest };
}

export function makeValidBundle(): KnowledgeBundle {
  return {
    shared: makeShared(),
    packs: {
      rice: makePack(PROFILES.rice),
      wheat: makePack(PROFILES.wheat),
      maize: makePack(PROFILES.maize),
    },
  };
}

/** 修改夹具后重算 manifest 记录数与构建校验值，避免用 manifest 错误掩盖目标错误。 */
export function resign(files: Record<string, unknown>): Record<string, unknown> {
  const next = { ...files };
  const manifest = structuredClone(files["manifest.json"]);
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return next;
  const m = manifest as Json;
  if (!Array.isArray(m.files)) return next;
  const listed: Record<string, unknown> = {};
  for (const entry of m.files) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const e = entry as Json;
    const p = typeof e.path === "string" ? e.path : undefined;
    if (!p) continue;
    const count = recordCountFor(p, next[p]);
    if (count !== undefined) e.records = count;
    listed[p] = next[p];
  }
  if (m.build && typeof m.build === "object" && !Array.isArray(m.build)) {
    const b = m.build as Json;
    b.checksum = computeFilesChecksum(listed);
  }
  next["manifest.json"] = m;
  return next;
}
