/** 官方知识库数据契约（spec.md §4）最小合成夹具：三作物合法数据 + 典型坏数据定位。 */
import { describe, expect, it } from "vitest";
import {
  CROP_LABELS,
  CROPS,
  KB_SCHEMA_VERSION,
  PACK_FILE_SPECS,
  SHARED_FILE_SPECS,
  computeFilesChecksum,
  isThresholdUnit,
  recordCountFor,
  validateCropPack,
  validateKnowledgeBundle,
  validateSharedPartition,
  type Crop,
  type KnowledgeBundle,
} from "../src/main/kb/schema.js";

const ACCESSED_AT = "2026-12-25";
const VERSION = "2026.12";
const VERSION_DATE = "2026-12-25";

type Json = Record<string, unknown>;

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

const PROFILES: Record<Crop, CropProfile> = {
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

function citation(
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

function gap(reason: string, fallbackRule: string): Json {
  return { status: "not-available", reason, fallbackRule, searchNotes: ["检索农业农村部公告与全国农技中心公开资料"] };
}

function asRecord(v: unknown): Json {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("fixture: expected object");
  return v as Json;
}

function entriesOf(files: Record<string, unknown>, name: string): Json[] {
  const file = asRecord(files[name]);
  if (!Array.isArray(file.entries)) throw new Error(`fixture: ${name} has no entries`);
  return file.entries.map(asRecord);
}

function firstCitation(entry: Json): Json {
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
    doseAvailable: true,
  };
}

function makePack(p: CropProfile): Record<string, unknown> {
  const entityA = makeEntity(p, p.entityA, p.nameA);
  const entityB = makeEntity(p, p.entityB, p.nameB);
  const cropLabel = CROP_LABELS[p.crop];

  const layerFiles: Record<string, unknown> = {
    "entities.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${cropLabel}实体卡合成夹具`,
      gaps: [],
      entries: [entityA, entityB],
    },
    "l0-lexicon.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${cropLabel} L0 入口词表合成夹具`,
      gaps: [],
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
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${cropLabel} L1 非病害排除层合成夹具`,
      gaps: [],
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
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${cropLabel} L2 成对鉴别合成夹具`,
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
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${cropLabel} L3 防治阈值合成夹具`,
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
          citations: [citation(`${p.region} 2024年防控技术方案 表2 分蘖期病丛率`, { authority: "L3" })],
        },
      ],
    },
    "l3-doses.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${cropLabel} L3 GB/T 8321 剂量合成夹具`,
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
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${cropLabel} L3 MRL 合成夹具`,
      gaps: [],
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
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${cropLabel} L3 抗性合成夹具`,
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
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${cropLabel} L3 登记合成夹具`,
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
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${cropLabel} L3 邻域约束合成夹具`,
      gaps: [],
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
    "l3-tank-mix.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${cropLabel} L3 桶混结构性缺口夹具`,
      gaps: [gap("未检索到可核验的部级桶混官方依据", "不输出肯定性桶混推荐；建议分别施用并遵守标签间隔")],
      entries: [],
    },
    "l3-cultivar-resistance.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${cropLabel} L3 品种抗性结构性缺口夹具`,
      gaps: [gap("未检索到可核验的官方品种抗性名录", "不输出肯定性品种抗性结论；建议结合当地植保部门抗性监测")],
      entries: [],
    },
    "l4-phenology.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${cropLabel} L4 生育期合成夹具`,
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
          disasterTimeline: [{ event: "低温冷害", timing: "分蘖期", note: "灾后 3 天内调查" }],
          recoverability: [{ criterion: "心叶未枯死", note: "可恢复生长" }],
          citations: [citation(`${p.region} 2024年防控技术方案 表4 生育期`)],
        },
      ],
    },
    "l5-fallback.json": {
      schemaVersion: KB_SCHEMA_VERSION,
      crop: p.crop,
      version: VERSION,
      versionDate: VERSION_DATE,
      note: `${cropLabel} L5 降级输出合成夹具`,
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
    gaps: [],
    build: { checksum: computeFilesChecksum(layerFiles), generatedAt: VERSION_DATE },
  };

  return { ...layerFiles, "manifest.json": manifest };
}

function makeShared(): Record<string, unknown> {
  const layerFiles: Record<string, unknown> = {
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
    gaps: [],
    build: { checksum: computeFilesChecksum(layerFiles), generatedAt: VERSION_DATE },
  };
  return { ...layerFiles, "manifest.json": manifest };
}

function makeValidBundle(): KnowledgeBundle {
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
function resign(files: Record<string, unknown>): Record<string, unknown> {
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

describe("官方知识库 schema：三作物合法夹具", () => {
  it("shared + rice/wheat/maize 全部通过整库校验", () => {
    const bundle = makeValidBundle();
    const result = validateKnowledgeBundle(bundle);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("单分区入口与整库入口一致通过", () => {
    const shared = makeShared();
    expect(validateSharedPartition(shared).ok).toBe(true);
    for (const crop of CROPS) {
      expect(validateCropPack(crop, makePack(PROFILES[crop])).ok).toBe(true);
    }
  });

  it("显式缺口空表（桶混/品种抗性）合法", () => {
    const pack = makePack(PROFILES.rice);
    const tank = asRecord(pack["l3-tank-mix.json"]);
    const cultivar = asRecord(pack["l3-cultivar-resistance.json"]);
    expect(Array.isArray(tank.entries) && tank.entries.length === 0).toBe(true);
    expect(Array.isArray(cultivar.entries) && cultivar.entries.length === 0).toBe(true);
    expect(validateCropPack("rice", pack).ok).toBe(true);
  });

  it("剂量底本：DB32/T 4715—2024 附录B/表B 定位合法，缺附录B定位非法，ICAMA 标签不冒充剂量出处", () => {
    const ok = structuredClone(makePack(PROFILES.rice));
    const okDose = entriesOf(ok, "l3-doses.json")[0]!;
    okDose.citations = [
      citation("DB32/T 4715—2024 附录B 表B.1 稻瘟病 三环唑 每667m²用量", {
        authority: "L3",
        title: "DB32/T 4715—2024 水稻病虫害绿色防控技术规程",
        publisher: "江苏省市场监督管理局",
        publishedAt: "2024",
      }),
    ];
    expect(validateCropPack("rice", resign(ok)).ok).toBe(true);

    const noAppendix = structuredClone(makePack(PROFILES.rice));
    const badDose = entriesOf(noAppendix, "l3-doses.json")[0]!;
    badDose.citations = [
      citation("DB32/T 4715—2024 表1 稻瘟病 病穴率", {
        authority: "L3",
        title: "DB32/T 4715—2024 水稻病虫害绿色防控技术规程",
        publisher: "江苏省市场监督管理局",
        publishedAt: "2024",
      }),
    ];
    const r1 = validateCropPack("rice", resign(noAppendix));
    expect(
      r1.errors.some(
        (e) => e.file === "rice/l3-doses.json" && e.path === "entries[0].citations" && /GB\/T 8321|DB32\/T 4715/.test(e.message),
      ),
    ).toBe(true);

    const icama = structuredClone(makePack(PROFILES.rice));
    const icamaDose = entriesOf(icama, "l3-doses.json")[0]!;
    icamaDose.citations = [
      citation("PD20101234 标签核准日期2010-05-10 水稻稻瘟病", {
        authority: "L3",
        title: "PD20101234 农药登记标签",
        publisher: "农业农村部农药检定所",
        publishedAt: "2010-05-10",
      }),
    ];
    const r2 = validateCropPack("rice", resign(icama));
    expect(r2.errors.some((e) => e.file === "rice/l3-doses.json" && e.path === "entries[0].citations")).toBe(true);
  });

  it("阈值单位白名单：块/亩、头/亩、个/百丛、头/百穴 可用，非法单位仍拒收", () => {
    for (const unit of ["块/亩", "头/亩", "个/百丛", "头/百穴", "头/百丛", "株/㎡"]) {
      expect(isThresholdUnit(unit)).toBe(true);
    }
    expect(isThresholdUnit("块/公顷")).toBe(false);

    const pack = structuredClone(makePack(PROFILES.rice));
    entriesOf(pack, "l3-thresholds.json")[0]!.unit = "块/亩";
    expect(validateCropPack("rice", resign(pack)).ok).toBe(true);

    const bad = structuredClone(makePack(PROFILES.rice));
    entriesOf(bad, "l3-thresholds.json")[0]!.unit = "块/公顷";
    const err = validateCropPack("rice", resign(bad)).errors.find(
      (e) => e.file === "rice/l3-thresholds.json" && e.path === "entries[0].unit",
    );
    expect(err).toBeDefined();
    expect(err?.message).toContain("非法阈值单位");
  });
});

describe("官方知识库 schema：典型坏数据定位到文件 + 记录路径", () => {
  it("缺出处：实体 citations 为空", () => {
    const files = structuredClone(makePack(PROFILES.rice));
    entriesOf(files, "entities.json")[0]!.citations = [];
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/entities.json" && e.path === "entries[0].citations");
    expect(err).toBeDefined();
    expect(err?.code).toBe("schema");
  });

  it("自指出处：官方知识库·某分区", () => {
    const files = structuredClone(makePack(PROFILES.rice));
    const entity = entriesOf(files, "entities.json")[0]!;
    firstCitation(entity).ref = "官方知识库·水稻分区·稻瘟病";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/entities.json" && e.path === "entries[0].citations[0].ref");
    expect(err).toBeDefined();
    expect(err?.message).toContain("自指");
  });

  it("泛引出处：剂量仅写标准号无部分/表行", () => {
    const files = structuredClone(makePack(PROFILES.rice));
    const dose = entriesOf(files, "l3-doses.json")[0]!;
    firstCitation(dose).ref = "GB/T 8321";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l3-doses.json" && e.path === "entries[0].citations[0].ref");
    expect(err).toBeDefined();
    expect(err?.message).toContain("禁止泛引");
  });

  it("未知实体引用：阈值指向不存在的实体", () => {
    const files = structuredClone(makePack(PROFILES.rice));
    entriesOf(files, "l3-thresholds.json")[0]!.entityId = "rice-unknown";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l3-thresholds.json" && e.path === "entries[0].entityId");
    expect(err).toBeDefined();
    expect(err?.code).toBe("unknown-entity");
  });

  it("未知实体引用：L0 映射到不存在的实体", () => {
    const files = structuredClone(makePack(PROFILES.rice));
    entriesOf(files, "l0-lexicon.json")[0]!.mapsToEntityIds = ["rice-nope"];
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find(
      (e) => e.file === "rice/l0-lexicon.json" && e.path === "entries[0].mapsToEntityIds[0]",
    );
    expect(err?.code).toBe("unknown-entity");
  });

  it("无缺口空表：entries 为空且 gaps 为空", () => {
    const files = structuredClone(makePack(PROFILES.rice));
    const tank = asRecord(files["l3-tank-mix.json"]);
    tank.entries = [];
    tank.gaps = [];
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l3-tank-mix.json" && e.path === "entries");
    expect(err).toBeDefined();
    expect(err?.message).toContain("gaps");
  });

  it("非法剂量单位：ppm 不在剂量白名单", () => {
    const files = structuredClone(makePack(PROFILES.rice));
    const dose = entriesOf(files, "l3-doses.json")[0]!;
    asRecord(dose.dosage).unit = "ppm";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l3-doses.json" && e.path === "entries[0].dosage.unit");
    expect(err).toBeDefined();
    expect(err?.message).toContain("非法剂量单位");
  });

  it("L2 鉴别特征缺少某实体的观察值", () => {
    const files = structuredClone(makePack(PROFILES.rice));
    const l2 = entriesOf(files, "l2-differentials.json")[0]!;
    const features = l2.features;
    if (!Array.isArray(features)) throw new Error("fixture: no features");
    const observations = asRecord(asRecord(features[0]).observations);
    delete observations[PROFILES.rice.entityB];
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find(
      (e) =>
        e.file === "rice/l2-differentials.json" &&
        e.path === `entries[0].features[0].observations.${PROFILES.rice.entityB}`,
    );
    expect(err).toBeDefined();
  });

  it("L0 生育期词映射到 L4 不存在的阶段", () => {
    const files = structuredClone(makePack(PROFILES.rice));
    entriesOf(files, "l0-lexicon.json")[1]!.mapsToStage = "不存在的生育期";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l0-lexicon.json" && e.path === "entries[1].mapsToStage");
    expect(err?.code).toBe("unknown-stage");
  });

  it("MRL 食品类别不能简单写作物名", () => {
    const files = structuredClone(makePack(PROFILES.rice));
    entriesOf(files, "l3-mrl.json")[0]!.foodCategory = "水稻";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l3-mrl.json" && e.path === "entries[0].foodCategory");
    expect(err).toBeDefined();
  });

  it("邻域约束无部级明文不能冒充法定禁用", () => {
    const files = structuredClone(makePack(PROFILES.rice));
    entriesOf(files, "l3-neighborhood.json")[0]!.constraintLevel = "prohibited";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l3-neighborhood.json" && e.path === "entries[0].constraintLevel");
    expect(err).toBeDefined();
    expect(err?.message).toContain("warning");
  });

  it("抗性记录出处必须包含监测年份", () => {
    const files = structuredClone(makePack(PROFILES.rice));
    entriesOf(files, "l3-resistance.json")[0]!.monitorYear = 2019;
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l3-resistance.json" && e.path === "entries[0].monitorYear");
    expect(err).toBeDefined();
  });

  it("版本日期不一致与非法日期", () => {
    const mismatched = structuredClone(makePack(PROFILES.rice));
    asRecord(mismatched["entities.json"]).versionDate = "2026-11-01";
    const r1 = validateCropPack("rice", resign(mismatched));
    expect(
      r1.errors.some(
        (e) => e.file === "rice/entities.json" && e.path === "versionDate" && e.code === "version-mismatch",
      ),
    ).toBe(true);

    const invalid = structuredClone(makePack(PROFILES.rice));
    asRecord(invalid["manifest.json"]).versionDate = "2026-02-30";
    const r2 = validateCropPack("rice", resign(invalid));
    expect(r2.errors.some((e) => e.file === "rice/manifest.json" && e.path === "versionDate")).toBe(true);
  });

  it("manifest 记录数/构建校验值不一致", () => {
    const countBad = structuredClone(makePack(PROFILES.rice));
    const manifest = asRecord(countBad["manifest.json"]);
    const files = manifest.files;
    if (!Array.isArray(files)) throw new Error("fixture: no manifest files");
    const first = asRecord(files[0]);
    first.records = Number(first.records) + 1;
    const r1 = validateCropPack("rice", countBad);
    expect(r1.errors.some((e) => e.file === "rice/manifest.json" && e.path === "files[0].records")).toBe(true);

    const checksumBad = structuredClone(makePack(PROFILES.rice));
    asRecord(checksumBad["entities.json"]).note = "改过但未重算校验值";
    const r2 = validateCropPack("rice", checksumBad);
    expect(
      r2.errors.some((e) => e.file === "rice/manifest.json" && e.path === "build.checksum" && e.code === "checksum-mismatch"),
    ).toBe(true);
  });

  it("文件 crop 与包目录不一致", () => {
    const files = structuredClone(makePack(PROFILES.rice));
    asRecord(files["entities.json"]).crop = "wheat";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/entities.json" && e.path === "crop");
    expect(err?.code).toBe("crop-mismatch");
  });

  it("共享分区：别名指向未知标准名", () => {
    const shared = structuredClone(makeShared());
    const aliases = asRecord(shared["pesticide-aliases.json"]);
    aliases.aliases = { "不存在的别名": "不存在的标准名" };
    const result = validateSharedPartition(resign(shared));
    const err = result.errors.find(
      (e) => e.file === "shared/pesticide-aliases.json" && e.path === "aliases.不存在的别名",
    );
    expect(err).toBeDefined();
  });

  it("共享分区：缺少法律禁止性条款", () => {
    const shared = structuredClone(makeShared());
    delete asRecord(shared["banlist.json"]).legalProhibitions;
    const result = validateSharedPartition(resign(shared));
    const err = result.errors.find(
      (e) => e.file === "shared/banlist.json" && e.path === "legalProhibitions" && e.code === "missing-legal-prohibitions",
    );
    expect(err).toBeDefined();
  });
});
