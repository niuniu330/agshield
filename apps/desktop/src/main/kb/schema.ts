/**
 * 官方知识库数据契约（spec.md §4，2026-12-25 多作物扩展）。
 *
 * 这是 shared + rice/wheat/maize 三作物数据文件的唯一 schema：
 *   - 每个文件顶层带 schemaVersion / crop（shared 可省）/ version / versionDate / note / gaps；
 *   - 所有出处必须指向外部可核验来源，禁止自指（官方知识库·某分区）与泛引（内部整理 / 仅写标准号无表行）；
 *   - 数值类记录要求字段级可核对出处（标准号+部分+版本+表/行、证号+核准日期、公告号+生效日、报告年份+区域）；
 *   - 显式缺口允许空 entries，但必须有 gap 原因 + 降级规则，防止空表冒充完成；
 *   - 跨文件校验（validateKnowledgeBundle / validateKnowledgeDir）把错误定位到「文件 + 记录路径」。
 *
 * 加载器、内容构建脚本与测试必须复用本文件导出的 schema / 类型 / 校验函数，不得另起一套字段。
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

// ---------------------------------------------------------------------------
// 基础常量与类型
// ---------------------------------------------------------------------------

export const KB_SCHEMA_VERSION = "2.0" as const;

export const CROPS = ["rice", "wheat", "maize"] as const;
export type Crop = (typeof CROPS)[number];

export const CROP_LABELS: Record<Crop, string> = {
  rice: "水稻",
  wheat: "小麦",
  maize: "玉米",
};

export const AUTHORITY_LEVELS = ["L0", "L1", "L1'", "L2", "L3", "L4", "L5", "language-corpus"] as const;
export type AuthorityLevel = (typeof AUTHORITY_LEVELS)[number];

export const LAYERS = ["shared", "entities", "L0", "L1", "L2", "L3", "L4", "L5"] as const;
export type Layer = (typeof LAYERS)[number];

export const L3_TABLES = [
  "thresholds",
  "doses",
  "mrl",
  "resistance",
  "registrations",
  "neighborhood",
  "tank-mix",
  "cultivar-resistance",
  "recommendations",
] as const;
export type L3Table = (typeof L3_TABLES)[number];

export const COMPARATORS = [">=", "<=", ">", "<", "==", "≈"] as const;

// ---------------------------------------------------------------------------
// 单位白名单：保留原文单位，不做跨单位归一（spec §4.3）
// ---------------------------------------------------------------------------

export const DOSE_UNITS = [
  "克/亩",
  "毫升/亩",
  "千克/亩",
  "升/亩",
  "克/公顷",
  "毫升/公顷",
  "千克/公顷",
  "升/公顷",
  "克/100升",
  "毫升/100升",
  "克/100千克种子",
  "毫升/100千克种子",
  "克/千克种子",
  "毫升/千克种子",
  "克/株",
  "毫升/株",
  "克/平方米",
  "毫升/平方米",
  "倍液",
  "g/亩",
  "mL/亩",
  "kg/亩",
  "L/亩",
  "g/公顷",
  "mL/公顷",
  "kg/公顷",
  "L/公顷",
  "g/100L",
  "mL/100L",
  "g/100kg种子",
  "mL/100kg种子",
  "g/kg种子",
  "mL/kg种子",
  "g/株",
  "mL/株",
  "g/平方米",
  "mL/平方米",
  "倍",
] as const;

export const AI_DOSE_UNITS = ["g a.i./亩", "g a.i./公顷", "kg a.i./公顷", "克(有效成分)/亩", "克(有效成分)/公顷"] as const;

export const MRL_UNITS = ["mg/kg", "μg/kg"] as const;

export const RESISTANCE_UNITS = ["倍", "%", "mg/L", "μg/mL"] as const;

export const THRESHOLD_UNITS = [
  "%",
  "头/百丛",
  "个/百丛",
  "头/丛",
  "头/株",
  "头/叶",
  "头/百株",
  "头/百穴",
  "头/亩",
  "块/亩",
  "块/百株",
  "头/㎡",
  "株/㎡",
  "穗/㎡",
  "粒/穗",
  "条/叶",
  "条/株",
  "头/百穗",
  "头/33cm行长",
  "头/尺行",
  "头/10复网",
  "天",
  "小时",
  "℃",
  "mm",
  "cm",
  "级",
] as const;

function lookupKeys(keys: readonly string[]): Record<string, true> {
  return Object.fromEntries(keys.map((k) => [k, true as const]));
}

const CANONICAL_DOSE_UNITS: Record<string, true> = lookupKeys([
  "g/亩",
  "mL/亩",
  "kg/亩",
  "L/亩",
  "g/hm2",
  "mL/hm2",
  "kg/hm2",
  "L/hm2",
  "g/100L",
  "mL/100L",
  "g/100kg种子",
  "mL/100kg种子",
  "g/kg种子",
  "mL/kg种子",
  "g/株",
  "mL/株",
  "g/m2",
  "mL/m2",
  "倍",
]);
const CANONICAL_AI_UNITS: Record<string, true> = lookupKeys(["gai/亩", "gai/hm2", "kgai/hm2"]);
const CANONICAL_MRL_UNITS: Record<string, true> = lookupKeys(["mg/kg", "μg/kg"]);
const CANONICAL_RESISTANCE_UNITS: Record<string, true> = lookupKeys(["倍", "%", "mg/L", "μg/mL"]);
const CANONICAL_THRESHOLD_UNITS: Record<string, true> = lookupKeys([
  "%",
  "头/百丛",
  "个/百丛",
  "头/丛",
  "头/株",
  "头/叶",
  "头/百株",
  "头/百穴",
  "头/亩",
  "块/亩",
  "块/百株",
  "头/m2",
  "株/m2",
  "穗/m2",
  "粒/穗",
  "条/叶",
  "条/株",
  "头/百穗",
  "头/33cm行长",
  "头/尺行",
  "头/10复网",
  "天",
  "小时",
  "℃",
  "mm",
  "cm",
  "级",
]);

/** 把常见中英文单位写法归一为比较键（仅用于白名单校验，不改变入库原值）。 */
export function normalizeUnit(raw: string): string {
  return raw
    .replace(/\s+/g, "")
    .replace(/[()（）]/g, "")
    .replace(/毫升/g, "mL")
    .replace(/ml/gi, "mL")
    .replace(/毫克/g, "mg")
    .replace(/微克/g, "μg")
    .replace(/ug/gi, "μg")
    .replace(/公斤|千克/g, "kg")
    .replace(/克/g, "g")
    .replace(/升/g, "L")
    .replace(/公顷/g, "hm2")
    .replace(/hm²/gi, "hm2")
    .replace(/平方米/g, "m2")
    .replace(/m²/gi, "m2")
    .replace(/㎡/g, "m2")
    .replace(/倍液/g, "倍")
    .replace(/有效成分/g, "ai")
    .replace(/a\.i\./gi, "ai")
    .replace(/°C/g, "℃");
}

export const isDoseUnit = (u: string): boolean => CANONICAL_DOSE_UNITS[normalizeUnit(u)] === true;
export const isAiDoseUnit = (u: string): boolean => CANONICAL_AI_UNITS[normalizeUnit(u)] === true;
export const isMrlUnit = (u: string): boolean => CANONICAL_MRL_UNITS[normalizeUnit(u)] === true;
export const isResistanceUnit = (u: string): boolean => CANONICAL_RESISTANCE_UNITS[normalizeUnit(u)] === true;
export const isThresholdUnit = (u: string): boolean => CANONICAL_THRESHOLD_UNITS[normalizeUnit(u)] === true;

const finiteNumber = z.number().refine(Number.isFinite, { message: "必须是有限数值" });

const UNIT_KIND_LABEL: Record<"dose" | "ai" | "mrl" | "resistance" | "threshold", string> = {
  dose: "剂量",
  ai: "有效成分剂量",
  mrl: "MRL",
  resistance: "抗性证据",
  threshold: "阈值",
};

function unitSchema(kind: "dose" | "ai" | "mrl" | "resistance" | "threshold", allowed: readonly string[]) {
  const check =
    kind === "dose"
      ? isDoseUnit
      : kind === "ai"
        ? isAiDoseUnit
        : kind === "mrl"
          ? isMrlUnit
          : kind === "resistance"
            ? isResistanceUnit
            : isThresholdUnit;
  return z.string().min(1).superRefine((u, ctx) => {
    if (!check(u)) {
      ctx.addIssue({
        code: "custom",
        message: `非法${UNIT_KIND_LABEL[kind]}单位「${u}」；允许：${allowed.join("、")}`,
      });
    }
  });
}

const doseUnitSchema = unitSchema("dose", DOSE_UNITS);
const aiDoseUnitSchema = unitSchema("ai", AI_DOSE_UNITS);
const mrlUnitSchema = unitSchema("mrl", MRL_UNITS);
const resistanceUnitSchema = unitSchema("resistance", RESISTANCE_UNITS);
const thresholdUnitSchema = unitSchema("threshold", THRESHOLD_UNITS);

// ---------------------------------------------------------------------------
// 日期与出处
// ---------------------------------------------------------------------------

const dateSchema = z.iso.date();

function isValidPublishedAt(s: string): boolean {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(s);
  if (!m) return false;
  const year = Number(m[1]);
  const month = m[2] === undefined ? undefined : Number(m[2]);
  const day = m[3] === undefined ? undefined : Number(m[3]);
  if (year < 1900 || year > 2100) return false;
  if (month !== undefined && (month < 1 || month > 12)) return false;
  if (day !== undefined) {
    if (month === undefined) return false;
    const d = new Date(Date.UTC(year, month - 1, day));
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return false;
  }
  return true;
}

const publishedAtSchema = z.string().superRefine((s, ctx) => {
  if (!isValidPublishedAt(s)) {
    ctx.addIssue({ code: "custom", message: "publishedAt 必须是 YYYY、YYYY-MM 或合法日期 YYYY-MM-DD" });
  }
});

const httpUrlSchema = z.string().refine(
  (s) => {
    try {
      const u = new URL(s);
      return u.protocol === "http:" || u.protocol === "https:";
    } catch {
      return false;
    }
  },
  { message: "URL 必须是 http(s) 绝对地址" },
);

const SELF_REF_RE = /官方知识库|知识库\s*[·•]|内部整理|本仓库整理|待补充|待核实|\bTODO\b|\bTBD\b/i;
const GENERIC_REF_RE = /^(官方|内部|知识库|见上|同上|略|详见)/;
const OFFICIAL_CLAIM_RE = /公告\s*第?\s*\d+\s*号|GB\/T\s*\d|GB\s*\d|农业农村部/;
const LOCATOR_RE = /(表|行|条|款|项|部分|号|证|公告|年版|版|页|章|节|日期|年|地区|区域|报告|监测|试验|标准)/;

/** 数值/规则类出处是否可字段级核对（标准号+部分+版本+表行 / 证号+核准日期 / 公告号+生效日 / 报告年份+区域）。 */
export function isConcreteRef(ref: string): boolean {
  return ref.length >= 6 && /\d/.test(ref) && LOCATOR_RE.test(ref) && !SELF_REF_RE.test(ref);
}

export const citationSchema = z
  .strictObject({
    title: z.string().min(2),
    ref: z.string().min(4),
    url: httpUrlSchema.optional(),
    publisher: z.string().min(2),
    publishedAt: publishedAtSchema,
    accessedAt: dateSchema,
    authority: z.enum(AUTHORITY_LEVELS),
  })
  .superRefine((c, ctx) => {
    if (SELF_REF_RE.test(c.ref)) {
      ctx.addIssue({
        code: "custom",
        path: ["ref"],
        message: "出处禁止自指或内部整理（不得引用「官方知识库·某分区」/内部整理）",
      });
    } else if (GENERIC_REF_RE.test(c.ref)) {
      ctx.addIssue({
        code: "custom",
        path: ["ref"],
        message: "出处禁止泛引：必须给出可核对的标准号/公告号/证号/表行/条款/年份+区域",
      });
    }
    if (SELF_REF_RE.test(c.title)) {
      ctx.addIssue({ code: "custom", path: ["title"], message: "出处标题禁止自指或内部整理" });
    }
    if (c.authority === "language-corpus" && OFFICIAL_CLAIM_RE.test(c.ref)) {
      ctx.addIssue({
        code: "custom",
        path: ["authority"],
        message: "language-corpus 出处不得冒充官方出处（ref 含公告/国标/部委字样）",
      });
    }
  });

/** 数值/规则记录专用：ref 必须可字段级核对，禁止泛引。 */
export const concreteCitationSchema = citationSchema.superRefine((c, ctx) => {
  if (!isConcreteRef(c.ref)) {
    ctx.addIssue({
      code: "custom",
      path: ["ref"],
      message:
        "数值/规则类出处必须可字段级核对（标准号+部分+版本+表/行，或登记证号+核准日期，或公告号+生效日，或报告年份+区域），禁止泛引",
    });
  }
});

// ---------------------------------------------------------------------------
// 缺口（显式缺口：原因 + 降级规则）
// ---------------------------------------------------------------------------

const PLACEHOLDER_RE = /^(无|暂无|待补充|待核实|TODO|TBD|N\/A|none)$/i;

export const gapSchema = z
  .strictObject({
    status: z.enum(["not-available", "partial", "not-applicable"]).optional(),
    reason: z.string().min(4),
    fallbackRule: z.string().min(4),
    searchNotes: z.array(z.string().min(1)).optional(),
  })
  .superRefine((g, ctx) => {
    if (PLACEHOLDER_RE.test(g.reason.trim())) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: "gap.reason 必须说明具体缺口原因，不能写占位词" });
    }
    if (PLACEHOLDER_RE.test(g.fallbackRule.trim())) {
      ctx.addIssue({ code: "custom", path: ["fallbackRule"], message: "gap.fallbackRule 必须说明可执行的降级规则，不能写占位词" });
    }
  });

function requireGapIfEmpty(entries: unknown[], gaps: unknown[], ctx: z.RefinementCtx): void {
  if (entries.length === 0 && gaps.length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["entries"],
      message: "entries 为空时必须提供至少一条 gaps（缺口原因 + 降级规则），不得用空表冒充完成",
    });
  }
}

// ---------------------------------------------------------------------------
// 通用元数据
// ---------------------------------------------------------------------------

const metaShape = {
  schemaVersion: z.literal(KB_SCHEMA_VERSION),
  version: z.string().min(1),
  versionDate: dateSchema,
  note: z.string().min(1),
  gaps: z.array(gapSchema),
};

const cropMetaShape = {
  ...metaShape,
  crop: z.enum(CROPS),
};

const idSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "id 必须是小写字母/数字/连字符");
const slugLike = idSchema;

// ---------------------------------------------------------------------------
// 实体与 L2（spec §4.2）
// ---------------------------------------------------------------------------

export const atomicFeatureSchema = z.strictObject({
  term: z.string().min(1),
  polarity: z.enum(["present", "absent"]),
  note: z.string().min(1).optional(),
});
export type AtomicFeature = z.infer<typeof atomicFeatureSchema>;

export const negativeExampleSchema = z.strictObject({
  name: z.string().min(1),
  reason: z.string().min(1),
});
export type NegativeExample = z.infer<typeof negativeExampleSchema>;

const ENTITY_FIELD_CITATION_KEYS: Record<string, true> = lookupKeys([
  "aliases",
  "pathogenOrTaxon",
  "symptoms",
  "conditions",
  "atomicFeatures",
  "negativeExamples",
]);

export const entitySchema = z
  .strictObject({
    id: slugLike,
    name: z.string().min(1),
    aliases: z.array(z.string().min(1)),
    type: z.enum(["disease", "insect", "other"]),
    pathogenOrTaxon: z.string().min(1).nullable(),
    symptoms: z.string().min(1),
    conditions: z.string().min(1),
    atomicFeatures: z.array(atomicFeatureSchema).min(1),
    negativeExamples: z.array(negativeExampleSchema).min(1),
    citations: z.array(citationSchema).min(1),
    fieldCitations: z.record(z.string(), z.array(citationSchema).min(1)).optional(),
    gaps: z.array(z.string().min(1)),
    doseAvailable: z.boolean(),
  })
  .superRefine((e, ctx) => {
    const terms = new Set<string>();
    e.atomicFeatures.forEach((f, i) => {
      if (terms.has(f.term)) {
        ctx.addIssue({
          code: "custom",
          path: ["atomicFeatures", i, "term"],
          message: `原子特征词「${f.term}」在同一实体内重复`,
        });
      }
      terms.add(f.term);
    });
    if (e.pathogenOrTaxon === null && e.gaps.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["pathogenOrTaxon"],
        message: "病原/分类未知（null）时必须在 gaps 中说明缺口",
      });
    }
    if (e.fieldCitations) {
      for (const key of Object.keys(e.fieldCitations)) {
        if (ENTITY_FIELD_CITATION_KEYS[key] !== true) {
          ctx.addIssue({
            code: "custom",
            path: ["fieldCitations", key],
            message: `fieldCitations 键「${key}」不是允许的实体字段（允许：${Object.keys(ENTITY_FIELD_CITATION_KEYS).join("、")}）`,
          });
        }
      }
    }
  });
export type Entity = z.infer<typeof entitySchema>;

export const entitiesFileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(entitySchema).min(1),
  })
  .superRefine((f, ctx) => {
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `实体 id「${e.id}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.id, i);
      }
    });
  });
export type EntitiesFile = z.infer<typeof entitiesFileSchema>;

export const l2FeatureSchema = z.strictObject({
  term: z.string().min(1),
  observations: z.record(z.string(), z.string().min(1)),
});
export type L2Feature = z.infer<typeof l2FeatureSchema>;

export const l2DifferentialSchema = z
  .strictObject({
    id: slugLike,
    entityIds: z.array(slugLike).min(2),
    features: z.array(l2FeatureSchema).min(1),
    decisionNote: z.string().min(6),
    citations: z.array(citationSchema).min(1),
  })
  .superRefine((d, ctx) => {
    const set = new Set(d.entityIds);
    if (set.size !== d.entityIds.length) {
      ctx.addIssue({ code: "custom", path: ["entityIds"], message: "L2 entityIds 不得重复" });
    }
    d.features.forEach((f, i) => {
      const keys = Object.keys(f.observations);
      for (const id of d.entityIds) {
        if (!(id in f.observations)) {
          ctx.addIssue({
            code: "custom",
            path: ["features", i, "observations", id],
            message: `鉴别特征「${f.term}」缺少实体「${id}」的观察值`,
          });
        }
      }
      for (const key of keys) {
        if (!set.has(key)) {
          ctx.addIssue({
            code: "custom",
            path: ["features", i, "observations", key],
            message: `鉴别特征「${f.term}」的 observations 含未列入 entityIds 的实体「${key}」`,
          });
        }
      }
    });
    if (/相似但不同|需进一步区分|待补充|待核实|无法区分/.test(d.decisionNote)) {
      ctx.addIssue({
        code: "custom",
        path: ["decisionNote"],
        message: "decisionNote 必须给出可观察的区分判据，不得写「相似但不同」之类空话",
      });
    }
  });
export type L2Differential = z.infer<typeof l2DifferentialSchema>;

export const l2FileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(l2DifferentialSchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `L2 id「${e.id}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.id, i);
      }
    });
  });
export type L2File = z.infer<typeof l2FileSchema>;

// ---------------------------------------------------------------------------
// L0 入口词表（spec §4.4）
// ---------------------------------------------------------------------------

export const l0EntrySchema = z
  .strictObject({
    id: slugLike.optional(),
    surface: z.string().min(1),
    kind: z.enum(["土话", "症状词", "错误说法", "生育期词", "别名"]),
    mapsToEntityIds: z.array(slugLike).optional(),
    mapsToStage: z.string().min(1).optional(),
    note: z.string().min(1),
    citations: z.array(citationSchema).min(1),
  })
  .superRefine((e, ctx) => {
    if (e.kind === "生育期词") {
      if (!e.mapsToStage) {
        ctx.addIssue({ code: "custom", path: ["mapsToStage"], message: "生育期词必须通过 mapsToStage 映射到 L4 阶段" });
      }
    } else if ((!e.mapsToEntityIds || e.mapsToEntityIds.length === 0) && !e.mapsToStage) {
      ctx.addIssue({ code: "custom", path: ["mapsToEntityIds"], message: "L0 词条必须映射到至少一个标准实体或 L4 阶段" });
    }
    if (e.mapsToEntityIds) {
      const set = new Set(e.mapsToEntityIds);
      if (set.size !== e.mapsToEntityIds.length) {
        ctx.addIssue({ code: "custom", path: ["mapsToEntityIds"], message: "mapsToEntityIds 不得重复" });
      }
    }
    e.citations.forEach((c, i) => {
      if (c.authority !== "language-corpus" && !isConcreteRef(c.ref)) {
        ctx.addIssue({
          code: "custom",
          path: ["citations", i, "ref"],
          message: "L0 若标官方出处必须可字段级核对；语言事实请标 language-corpus，不得伪造官方出处",
        });
      }
    });
  });
export type L0Entry = z.infer<typeof l0EntrySchema>;

export const l0FileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(l0EntrySchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      if (!e.id) return;
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `L0 id「${e.id}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.id, i);
      }
    });
  });
export type L0File = z.infer<typeof l0FileSchema>;

// ---------------------------------------------------------------------------
// L1 非病害排除层（spec §4.4）
// ---------------------------------------------------------------------------

export const numericCriterionSchema = z.strictObject({
  indicator: z.string().min(1),
  comparator: z.enum(COMPARATORS),
  value: finiteNumber,
  unit: thresholdUnitSchema,
  citation: concreteCitationSchema,
});
export type NumericCriterion = z.infer<typeof numericCriterionSchema>;

export const l1EntrySchema = z.strictObject({
  id: slugLike,
  name: z.string().min(1),
  kind: z.enum(["缺素", "药害", "冷害", "热害", "中毒", "沤根", "肥害", "生理性", "其他"]),
  criteria: z.string().min(1),
  numericCriteria: z.array(numericCriterionSchema).default([]),
  action: z.string().min(1),
  diagnosticGap: z.string().min(1),
  followUp: z.array(z.string().min(1)).min(1),
  relatedEntityIds: z.array(slugLike).optional(),
  citations: z.array(citationSchema).min(1),
});
export type L1Entry = z.infer<typeof l1EntrySchema>;

export const l1FileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(l1EntrySchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `L1 id「${e.id}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.id, i);
      }
    });
  });
export type L1File = z.infer<typeof l1FileSchema>;

// ---------------------------------------------------------------------------
// L3 数值与规则（spec §4.3）
// ---------------------------------------------------------------------------

export const thresholdSchema = z.strictObject({
  id: slugLike,
  entityId: slugLike,
  region: z.string().min(1),
  stage: z.string().min(1),
  indicator: z.string().min(1),
  comparator: z.enum(COMPARATORS),
  value: finiteNumber,
  unit: thresholdUnitSchema,
  action: z.string().min(1),
  version: z.string().min(1),
  citations: z.array(concreteCitationSchema).min(1),
});
export type Threshold = z.infer<typeof thresholdSchema>;

export const thresholdsFileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(thresholdSchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `阈值 id「${e.id}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.id, i);
      }
    });
  });
export type ThresholdsFile = z.infer<typeof thresholdsFileSchema>;

const rangeCheck = (label: string) => (d: { value: number; valueMax?: number }, ctx: z.RefinementCtx): void => {
  if (d.valueMax !== undefined && d.valueMax < d.value) {
    ctx.addIssue({ code: "custom", path: ["valueMax"], message: `${label}区间上限 valueMax 不能小于下限 value` });
  }
};

export const dosageSchema = z
  .strictObject({
    value: finiteNumber.refine((v) => v > 0, { message: "制剂用量必须大于 0" }),
    valueMax: finiteNumber.refine((v) => v > 0, { message: "制剂用量上限必须大于 0" }).optional(),
    unit: doseUnitSchema,
  })
  .superRefine(rangeCheck("制剂用量"));
export type Dosage = z.infer<typeof dosageSchema>;

export const aiDosageSchema = z
  .strictObject({
    value: finiteNumber.refine((v) => v > 0, { message: "有效成分用量必须大于 0" }),
    valueMax: finiteNumber.refine((v) => v > 0, { message: "有效成分用量上限必须大于 0" }).optional(),
    unit: aiDoseUnitSchema,
  })
  .superRefine(rangeCheck("有效成分用量"));
export type AiDosage = z.infer<typeof aiDosageSchema>;

const GBT8321_REF_RE = /GB\/T\s*8321(\.\d+)?\s*[-—–]\s*\d{4}/;
const GBT8321_LOCATOR_RE = /(表\s*\d+|第\s*\d+\s*部分)/;
/** 省级剂量底本：江苏省地方标准 DB32/T 4715—2024 附录 B（每 667 m² 制剂用量全表）。 */
const DB32_4715_REF_RE = /DB\s*32\s*\/\s*T\s*4715\s*[—–-]\s*2024/i;
const DB32_4715_LOCATOR_RE = /(附录\s*B|表\s*B(?:\.\d+)?)/i;

export const doseSchema = z
  .strictObject({
    id: slugLike,
    crop: z.enum(CROPS),
    activeIngredient: z.string().min(1),
    content: z.string().min(1),
    formulation: z.string().min(1),
    target: z.string().min(1),
    targetEntityIds: z.array(slugLike).optional(),
    applicationMethod: z.string().min(1),
    dosage: dosageSchema,
    activeIngredientDosage: aiDosageSchema.optional(),
    phiDays: z.number().int().min(0).max(3650),
    maxApplicationsPerSeason: z.number().int().min(1).max(50),
    stageOrCondition: z.string().min(1),
    citations: z.array(concreteCitationSchema).min(1),
  })
  .superRefine((d, ctx) => {
    const gbt = d.citations.some((c) => GBT8321_REF_RE.test(c.ref) && GBT8321_LOCATOR_RE.test(c.ref));
    const db32 = d.citations.some((c) => DB32_4715_REF_RE.test(c.ref) && DB32_4715_LOCATOR_RE.test(c.ref));
    if (!gbt && !db32) {
      ctx.addIssue({
        code: "custom",
        path: ["citations"],
        message:
          "剂量记录必须引用具体出处之一：GB/T 8321 具体部分/版本+表/行，或 DB32/T 4715—2024 附录B/表B 定位（登记标签记录请放 l3-registrations）",
      });
    }
  });
export type Dose = z.infer<typeof doseSchema>;

export const dosesFileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(doseSchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `剂量 id「${e.id}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.id, i);
      }
      if (e.crop !== f.crop) {
        ctx.addIssue({
          code: "custom",
          path: ["entries", i, "crop"],
          message: `剂量记录 crop=${e.crop} 与文件 crop=${f.crop} 不一致`,
        });
      }
    });
  });
export type DosesFile = z.infer<typeof dosesFileSchema>;
export const recommendationSchema = z.strictObject({
  id: slugLike,
  entityId: slugLike,
  target: z.string().min(1),
  stageOrWindow: z.string().min(1),
  region: z.string().min(1),
  /** 方案/地方规程推荐的通用名清单（不含剂量；剂量须另查 l3-doses/l3-registrations 或核对标签）。 */
  activeIngredients: z.array(z.string().min(1)).min(1),
  applicationNote: z.string().min(1),
  schemeYear: z.string().min(1),
  citations: z.array(concreteCitationSchema).min(1),
});
export type Recommendation = z.infer<typeof recommendationSchema>;

export const recommendationsFileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(recommendationSchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `推荐药剂 id「${e.id}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.id, i);
      }
    });
  });
export type RecommendationsFile = z.infer<typeof recommendationsFileSchema>;

const GB2763_VERSION_RE = /GB\s*2763(\.\d+)?\s*[-—–]\s*\d{4}/;
const FORBIDDEN_MRL_FOOD_CATEGORIES: Record<string, true> = lookupKeys(["水稻", "rice", "wheat", "maize"]);

export const mrlSchema = z
  .strictObject({
    id: slugLike,
    pesticide: z.string().min(1),
    foodCategory: z.string().min(1),
    limit: z.strictObject({
      value: finiteNumber.refine((v) => v >= 0, { message: "MRL 限量不能为负" }),
      unit: mrlUnitSchema,
    }),
    standardVersion: z.string().regex(GB2763_VERSION_RE, "standardVersion 必须形如 GB 2763-2021 或 GB 2763.1-2022"),
    note: z.string().min(1).optional(),
    citations: z.array(concreteCitationSchema).min(1),
  })
  .superRefine((m, ctx) => {
    if (FORBIDDEN_MRL_FOOD_CATEGORIES[m.foodCategory.trim()] === true) {
      ctx.addIssue({
        code: "custom",
        path: ["foodCategory"],
        message: "MRL 必须使用食品类别（如稻谷、糙米、小麦、玉米籽粒），不能简单写作物名",
      });
    }
    if (!m.citations.some((c) => /GB\s*2763/.test(c.ref))) {
      ctx.addIssue({ code: "custom", path: ["citations"], message: "MRL 出处必须引用 GB 2763 具体版本与表/行" });
    }
    const want = m.standardVersion.replace(/\s+/g, "");
    if (!m.citations.some((c) => c.ref.replace(/\s+/g, "").includes(want))) {
      ctx.addIssue({
        code: "custom",
        path: ["citations"],
        message: "MRL 出处 ref 必须包含标准版本号（与 standardVersion 一致）",
      });
    }
  });
export type Mrl = z.infer<typeof mrlSchema>;

export const mrlFileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(mrlSchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `MRL id「${e.id}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.id, i);
      }
    });
  });
export type MrlFile = z.infer<typeof mrlFileSchema>;

export const resistanceSchema = z
  .strictObject({
    id: slugLike,
    entityId: slugLike,
    pesticide: z.string().min(1),
    region: z.string().min(1),
    monitorYear: z.number().int().min(1990).max(2100),
    conclusion: z.enum(["停用", "轮换", "监测"]),
    evidenceValue: z
      .strictObject({
        value: finiteNumber.refine((v) => v >= 0, { message: "证据数值不能为负" }),
        unit: resistanceUnitSchema,
      })
      .optional(),
    evidenceNote: z.string().min(1).optional(),
    citations: z.array(concreteCitationSchema).min(1),
  })
  .superRefine((r, ctx) => {
    const year = String(r.monitorYear);
    if (!r.citations.some((c) => c.ref.includes(year) || c.publishedAt.startsWith(year))) {
      ctx.addIssue({
        code: "custom",
        path: ["monitorYear"],
        message: "抗性记录出处必须包含监测年份（ref 或 publishedAt 含该年份）",
      });
    }
    if (!r.citations.some((c) => /监测|报告|抗药性|抗性/.test(c.ref) || /监测|报告|抗药性|抗性/.test(c.title))) {
      ctx.addIssue({ code: "custom", path: ["citations"], message: "抗性记录出处必须指向抗药性监测报告" });
    }
    if (r.evidenceValue && !r.evidenceNote) {
      ctx.addIssue({
        code: "custom",
        path: ["evidenceNote"],
        message: "填写证据数值时必须说明指标口径（如抗性倍数/死亡率）",
      });
    }
  });
export type Resistance = z.infer<typeof resistanceSchema>;

export const resistanceFileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(resistanceSchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `抗性 id「${e.id}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.id, i);
      }
    });
  });
export type ResistanceFile = z.infer<typeof resistanceFileSchema>;

const REGISTRATION_NO_RE = /^(PD|WP|LS|WL|EX)\d{4,}$/i;

export const registrationSchema = z
  .strictObject({
    id: slugLike,
    crop: z.enum(CROPS),
    registrationNo: z.string().regex(REGISTRATION_NO_RE, "登记证号格式应如 PD20101234 / WP20100001 / LS2010001"),
    approvalDate: dateSchema,
    validUntil: dateSchema.optional(),
    registrant: z.string().min(1).optional(),
    activeIngredient: z.string().min(1),
    content: z.string().min(1),
    formulation: z.string().min(1),
    target: z.string().min(1),
    applicationMethod: z.string().min(1),
    dosage: dosageSchema.optional(),
    phiDays: z.number().int().min(0).max(3650),
    maxApplicationsPerSeason: z.number().int().min(1).max(50).optional(),
    stageOrCondition: z.string().min(1).optional(),
    citations: z.array(concreteCitationSchema).min(1),
  })
  .superRefine((r, ctx) => {
    if (r.validUntil && r.validUntil < r.approvalDate) {
      ctx.addIssue({ code: "custom", path: ["validUntil"], message: "validUntil 不能早于 approvalDate" });
    }
    if (!r.citations.some((c) => c.ref.toLowerCase().includes(r.registrationNo.toLowerCase()))) {
      ctx.addIssue({ code: "custom", path: ["citations"], message: "登记记录出处 ref 必须包含登记证号" });
    }
    if (!r.citations.some((c) => c.ref.includes(r.approvalDate) || c.publishedAt === r.approvalDate)) {
      ctx.addIssue({ code: "custom", path: ["citations"], message: "登记记录出处必须包含核准日期（ref 或 publishedAt）" });
    }
  });
export type Registration = z.infer<typeof registrationSchema>;

export const registrationsFileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(registrationSchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `登记 id「${e.id}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.id, i);
      }
      if (e.crop !== f.crop) {
        ctx.addIssue({
          code: "custom",
          path: ["entries", i, "crop"],
          message: `登记记录 crop=${e.crop} 与文件 crop=${f.crop} 不一致`,
        });
      }
    });
  });
export type RegistrationsFile = z.infer<typeof registrationsFileSchema>;

const MINISTERIAL_REF_RE = /公告|条例|规定|办法|通知|法律|规章/;

export const neighborhoodSchema = z
  .strictObject({
    id: slugLike,
    scene: z.string().min(1),
    risk: z.string().min(1),
    constraintLevel: z.enum(["warning", "restricted", "prohibited"]),
    legalBasis: z.enum(["ministerial", "provincial", "none"]),
    guidance: z.string().min(1),
    citations: z.array(citationSchema).min(1),
  })
  .superRefine((n, ctx) => {
    if (n.constraintLevel !== "warning" && n.legalBasis !== "ministerial") {
      ctx.addIssue({
        code: "custom",
        path: ["constraintLevel"],
        message: "无部级明文（legalBasis=ministerial）时约束级别只能是 warning，不得冒充法定禁用/限用",
      });
    }
    if (n.legalBasis === "ministerial") {
      const ok = n.citations.some((c) => c.authority === "L3" && MINISTERIAL_REF_RE.test(c.ref) && isConcreteRef(c.ref));
      if (!ok) {
        ctx.addIssue({
          code: "custom",
          path: ["citations"],
          message: "legalBasis=ministerial 必须引用具体部级公告/法规条款作为出处",
        });
      }
    }
  });
export type Neighborhood = z.infer<typeof neighborhoodSchema>;

export const neighborhoodFileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(neighborhoodSchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `邻域 id「${e.id}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.id, i);
      }
    });
  });
export type NeighborhoodFile = z.infer<typeof neighborhoodFileSchema>;

export const tankMixSchema = z
  .strictObject({
    id: slugLike,
    entityId: slugLike,
    pesticides: z.array(z.string().min(1)).min(2),
    compatibility: z.enum(["compatible", "caution", "incompatible"]),
    condition: z.string().min(1),
    citations: z.array(concreteCitationSchema).min(1),
  })
  .superRefine((t, ctx) => {
    if (new Set(t.pesticides).size !== t.pesticides.length) {
      ctx.addIssue({ code: "custom", path: ["pesticides"], message: "桶混药剂不得重复" });
    }
  });
export type TankMix = z.infer<typeof tankMixSchema>;

export const tankMixFileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(tankMixSchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `桶混 id「${e.id}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.id, i);
      }
    });
  });
export type TankMixFile = z.infer<typeof tankMixFileSchema>;

export const cultivarResistanceSchema = z.strictObject({
  id: slugLike,
  entityId: slugLike,
  cultivar: z.string().min(1),
  resistanceLevel: z.enum(["抗", "中抗", "感", "高感"]),
  region: z.string().min(1).optional(),
  year: z.number().int().min(1990).max(2100).optional(),
  citations: z.array(concreteCitationSchema).min(1),
});
export type CultivarResistance = z.infer<typeof cultivarResistanceSchema>;

export const cultivarResistanceFileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(cultivarResistanceSchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `品种抗性 id「${e.id}」重复（首次出现于 entries[${first}]` });
      } else {
        seen.set(e.id, i);
      }
    });
  });
export type CultivarResistanceFile = z.infer<typeof cultivarResistanceFileSchema>;

// ---------------------------------------------------------------------------
// L4 生育期与窗口（spec §4.4）
// ---------------------------------------------------------------------------

export const l4ControlWindowSchema = z
  .strictObject({
    targetEntityId: slugLike.optional(),
    target: z.string().min(1).optional(),
    startStage: z.string().min(1),
    endStage: z.string().min(1),
    note: z.string().min(1),
  })
  .superRefine((w, ctx) => {
    if (!w.targetEntityId && !w.target) {
      ctx.addIssue({ code: "custom", path: ["target"], message: "防治窗口必须指定 targetEntityId 或 target" });
    }
  });
export type L4ControlWindow = z.infer<typeof l4ControlWindowSchema>;

export const l4EntrySchema = z.strictObject({
  id: slugLike,
  stage: z.string().min(1),
  order: z.number().int().min(0),
  anchors: z.array(z.string().min(1)).min(1),
  regionalDifferences: z.array(z.strictObject({ region: z.string().min(1), note: z.string().min(1) })).default([]),
  controlWindows: z.array(l4ControlWindowSchema).default([]),
  disasterTimeline: z.array(z.strictObject({ event: z.string().min(1), timing: z.string().min(1), note: z.string().min(1) })).default([]),
  recoverability: z.array(z.strictObject({ criterion: z.string().min(1), note: z.string().min(1) })).default([]),
  citations: z.array(citationSchema).min(1),
});
export type L4Entry = z.infer<typeof l4EntrySchema>;

export const l4FileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(l4EntrySchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seenIds = new Map<string, number>();
    const seenStages = new Map<string, number>();
    const seenOrders = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const firstId = seenIds.get(e.id);
      if (firstId !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `L4 id「${e.id}」重复（首次出现于 entries[${firstId}]）` });
      } else {
        seenIds.set(e.id, i);
      }
      const firstStage = seenStages.get(e.stage);
      if (firstStage !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "stage"], message: `L4 生育期「${e.stage}」重复（首次出现于 entries[${firstStage}]）` });
      } else {
        seenStages.set(e.stage, i);
      }
      const orderKey = String(e.order);
      const firstOrder = seenOrders.get(orderKey);
      if (firstOrder !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "order"], message: `L4 order=${e.order} 重复（首次出现于 entries[${firstOrder}]）` });
      } else {
        seenOrders.set(orderKey, i);
      }
    });
  });
export type L4File = z.infer<typeof l4FileSchema>;

// ---------------------------------------------------------------------------
// L5 降级输出（spec §4.4）
// ---------------------------------------------------------------------------

export const l5TierSchema = z.strictObject({
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  consequence: z.string().min(1),
  action: z.string().min(1),
});
export type L5Tier = z.infer<typeof l5TierSchema>;

export const l5CandidateSchema = z.strictObject({
  entityId: slugLike.optional(),
  description: z.string().min(1),
  matchPoints: z.array(z.string().min(1)).min(1),
  mismatchPoints: z.array(z.string().min(1)).min(1),
});
export type L5Candidate = z.infer<typeof l5CandidateSchema>;

export const l5DegradationSchema = z.strictObject({
  layer: z.enum(["L0", "L1", "L2", "L3", "L4", "L5"]),
  when: z.string().min(1),
  rule: z.string().min(1),
});
export type L5Degradation = z.infer<typeof l5DegradationSchema>;

export const l5EntrySchema = z
  .strictObject({
    id: slugLike,
    scenario: z.string().min(1),
    consequenceTiers: z.array(l5TierSchema).length(3),
    candidates: z.array(l5CandidateSchema).min(1),
    postHocAttribution: z.array(z.string().min(1)).min(1),
    evidenceChecklist: z.array(z.string().min(1)).min(1),
    degradationRules: z.array(l5DegradationSchema).min(1),
    citations: z.array(citationSchema).default([]),
  })
  .superRefine((e, ctx) => {
    const levels = new Set(e.consequenceTiers.map((t) => t.level));
    if (levels.size !== 3 || !levels.has(1) || !levels.has(2) || !levels.has(3)) {
      ctx.addIssue({
        code: "custom",
        path: ["consequenceTiers"],
        message: "三级后果必须恰好包含 level 1、2、3 各一条",
      });
    }
  });
export type L5Entry = z.infer<typeof l5EntrySchema>;

export const l5FileSchema = z
  .strictObject({
    ...cropMetaShape,
    entries: z.array(l5EntrySchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `L5 id「${e.id}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.id, i);
      }
    });
  });
export type L5File = z.infer<typeof l5FileSchema>;

// ---------------------------------------------------------------------------
// 共享分区文件（spec §4）
// ---------------------------------------------------------------------------

export const banlistEntrySchema = z
  .strictObject({
    substance: z.string().min(1),
    prohibitedScope: z.string().min(1),
    kind: z.enum(["banned", "restricted"]),
    effectiveFrom: dateSchema,
    citations: z.array(concreteCitationSchema).min(1),
  })
  .superRefine((e, ctx) => {
    if (!e.citations.some((c) => /公告|条例|法|办法|规定|通知|名录/.test(c.ref) && isConcreteRef(c.ref))) {
      ctx.addIssue({ code: "custom", path: ["citations"], message: "禁限用条目出处必须指向具体公告/法规条款" });
    }
  });
export type BanlistEntry = z.infer<typeof banlistEntrySchema>;

export const legalProhibitionSchema = z.strictObject({
  id: slugLike,
  law: z.string().min(1),
  article: z.string().min(1),
  provision: z.string().min(1),
  effectiveFrom: dateSchema.optional(),
  citations: z.array(concreteCitationSchema).min(1),
});
export type LegalProhibition = z.infer<typeof legalProhibitionSchema>;

export const banlistFileSchema = z
  .strictObject({
    ...metaShape,
    entries: z.array(banlistEntrySchema).min(1),
    legalProhibitions: z.array(legalProhibitionSchema).optional(),
  })
  .superRefine((f, ctx) => {
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.substance);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "substance"], message: `禁用物质「${e.substance}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.substance, i);
      }
    });
  });
export type BanlistFile = z.infer<typeof banlistFileSchema>;

export const legalProhibitionsFileSchema = z
  .strictObject({
    ...metaShape,
    entries: z.array(legalProhibitionSchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.id);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "id"], message: `法律条款 id「${e.id}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.id, i);
      }
    });
  });
export type LegalProhibitionsFile = z.infer<typeof legalProhibitionsFileSchema>;

export const pesticideAliasesFileSchema = z
  .strictObject({
    ...metaShape,
    standardNames: z.array(z.string().min(1)).min(1),
    aliases: z.record(z.string(), z.string().min(1)),
  })
  .superRefine((f, ctx) => {
    const set = new Set(f.standardNames);
    if (set.size !== f.standardNames.length) {
      ctx.addIssue({ code: "custom", path: ["standardNames"], message: "standardNames 不得重复" });
    }
    for (const [alias, target] of Object.entries(f.aliases)) {
      if (!set.has(target)) {
        ctx.addIssue({
          code: "custom",
          path: ["aliases", alias],
          message: `别名「${alias}」指向的标准名「${target}」不在 standardNames 中`,
        });
      }
      if (alias === target) {
        ctx.addIssue({ code: "custom", path: ["aliases", alias], message: "别名不得指向自身" });
      }
    }
  });
export type PesticideAliasesFile = z.infer<typeof pesticideAliasesFileSchema>;

export const iracFracEntrySchema = z.strictObject({
  generic: z.string().min(1),
  group: z.string().regex(/^(IRAC|FRAC)\s*[A-Z]{0,3}\d+(?:\.\d+)?[A-Z]?$/, "group 应形如 IRAC 28 / IRAC 4A / FRAC 3 / FRAC 16.1 / FRAC M5"),
  family: z.string().min(1),
  aliases: z.array(z.string().min(1)).optional(),
});
export type IracFracEntry = z.infer<typeof iracFracEntrySchema>;

export const iracFracFileSchema = z
  .strictObject({
    ...metaShape,
    entries: z.array(iracFracEntrySchema),
  })
  .superRefine((f, ctx) => {
    requireGapIfEmpty(f.entries, f.gaps, ctx);
    const seen = new Map<string, number>();
    f.entries.forEach((e, i) => {
      const first = seen.get(e.generic);
      if (first !== undefined) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "generic"], message: `药剂「${e.generic}」重复（首次出现于 entries[${first}]）` });
      } else {
        seen.set(e.generic, i);
      }
    });
  });
export type IracFracFile = z.infer<typeof iracFracFileSchema>;

export const authoritySourceSchema = z.strictObject({
  title: z.string().min(2),
  url: httpUrlSchema,
  usage: z.string().min(1),
});
export type AuthoritySource = z.infer<typeof authoritySourceSchema>;

export const authoritySourcesFileSchema = z.strictObject({
  ...metaShape,
  groups: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        sources: z.array(authoritySourceSchema).min(1),
      }),
    )
    .min(1),
});
export type AuthoritySourcesFile = z.infer<typeof authoritySourcesFileSchema>;

// ---------------------------------------------------------------------------
// Manifest（spec §4.1）
// ---------------------------------------------------------------------------

export const manifestFileSchema = z.strictObject({
  path: z.string().min(1),
  layer: z.enum(LAYERS),
  table: z.enum(L3_TABLES).optional(),
  records: z.number().int().min(0),
});
export type ManifestFile = z.infer<typeof manifestFileSchema>;

export const buildInfoSchema = z.strictObject({
  checksum: z.string().regex(/^[a-f0-9]{64}$/, "checksum 必须是 64 位小写 sha256 hex"),
  generatedAt: dateSchema,
  generator: z.string().min(1).optional(),
});
export type BuildInfo = z.infer<typeof buildInfoSchema>;

const manifestBaseShape = {
  schemaVersion: z.literal(KB_SCHEMA_VERSION),
  version: z.string().min(1),
  versionDate: dateSchema,
  note: z.string().min(1),
  files: z.array(manifestFileSchema).min(1),
  sources: z.array(citationSchema).min(1),
  gaps: z.array(gapSchema),
  build: buildInfoSchema,
};

function checkManifestPaths(files: ManifestFile[], ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  files.forEach((f, i) => {
    if (seen.has(f.path)) {
      ctx.addIssue({ code: "custom", path: ["files", i, "path"], message: `manifest.files 重复列出「${f.path}」` });
    }
    seen.add(f.path);
  });
}

export const sharedManifestSchema = z
  .strictObject({
    ...manifestBaseShape,
    partition: z.literal("shared"),
  })
  .superRefine((m, ctx) => checkManifestPaths(m.files, ctx));
export type SharedManifest = z.infer<typeof sharedManifestSchema>;

export const cropManifestSchema = z
  .strictObject({
    ...manifestBaseShape,
    partition: z.literal("pack"),
    crop: z.enum(CROPS),
  })
  .superRefine((m, ctx) => checkManifestPaths(m.files, ctx));
export type CropManifest = z.infer<typeof cropManifestSchema>;

// ---------------------------------------------------------------------------
// 文件清单与 schema 映射（加载器/构建器共用的唯一文件名契约）
// ---------------------------------------------------------------------------

export const PACK_FILE_SPECS = [
  { path: "entities.json", layer: "entities" },
  { path: "l0-lexicon.json", layer: "L0" },
  { path: "l1-non-disease.json", layer: "L1" },
  { path: "l2-differentials.json", layer: "L2" },
  { path: "l3-thresholds.json", layer: "L3", table: "thresholds" },
  { path: "l3-doses.json", layer: "L3", table: "doses" },
  { path: "l3-mrl.json", layer: "L3", table: "mrl" },
  { path: "l3-resistance.json", layer: "L3", table: "resistance" },
  { path: "l3-registrations.json", layer: "L3", table: "registrations" },
  { path: "l3-neighborhood.json", layer: "L3", table: "neighborhood" },
  { path: "l3-tank-mix.json", layer: "L3", table: "tank-mix" },
  { path: "l3-cultivar-resistance.json", layer: "L3", table: "cultivar-resistance" },
  { path: "l4-phenology.json", layer: "L4" },
  { path: "l5-fallback.json", layer: "L5" },
] as const;
export type PackFilePath = (typeof PACK_FILE_SPECS)[number]["path"];
export const OPTIONAL_PACK_FILE_SPECS = [
  { path: "l3-recommendations.json", layer: "L3", table: "recommendations" },
] as const;
export type OptionalPackFilePath = (typeof OPTIONAL_PACK_FILE_SPECS)[number]["path"];

export const SHARED_FILE_SPECS = [
  { path: "banlist.json", layer: "shared" },
  { path: "pesticide-aliases.json", layer: "shared" },
  { path: "irac-frac.json", layer: "shared" },
  { path: "authority-sources.json", layer: "shared" },
] as const;
export type SharedFilePath = (typeof SHARED_FILE_SPECS)[number]["path"];

export const OPTIONAL_SHARED_FILE_SPECS = [{ path: "legal-prohibitions.json", layer: "shared" }] as const;
export type OptionalSharedFilePath = (typeof OPTIONAL_SHARED_FILE_SPECS)[number]["path"];

const PACK_SCHEMAS: Record<string, z.ZodType> = {
  "entities.json": entitiesFileSchema,
  "l0-lexicon.json": l0FileSchema,
  "l1-non-disease.json": l1FileSchema,
  "l2-differentials.json": l2FileSchema,
  "l3-thresholds.json": thresholdsFileSchema,
  "l3-doses.json": dosesFileSchema,
  "l3-recommendations.json": recommendationsFileSchema,
  "l3-mrl.json": mrlFileSchema,
  "l3-resistance.json": resistanceFileSchema,
  "l3-registrations.json": registrationsFileSchema,
  "l3-neighborhood.json": neighborhoodFileSchema,
  "l3-tank-mix.json": tankMixFileSchema,
  "l3-cultivar-resistance.json": cultivarResistanceFileSchema,
  "l4-phenology.json": l4FileSchema,
  "l5-fallback.json": l5FileSchema,
};

const SHARED_SCHEMAS: Record<string, z.ZodType> = {
  "banlist.json": banlistFileSchema,
  "legal-prohibitions.json": legalProhibitionsFileSchema,
  "pesticide-aliases.json": pesticideAliasesFileSchema,
  "irac-frac.json": iracFracFileSchema,
  "authority-sources.json": authoritySourcesFileSchema,
};

/** 每个文件的记录数口径（manifest.files[].records 必须与之一致）。 */
export function recordCountFor(pathName: string, data: unknown): number | undefined {
  if (data === null || typeof data !== "object") return undefined;
  const obj = data as Record<string, unknown>;
  if (Array.isArray(obj.entries)) {
    if (pathName === "banlist.json" && Array.isArray(obj.legalProhibitions)) {
      return obj.entries.length + obj.legalProhibitions.length;
    }
    return obj.entries.length;
  }
  if (pathName === "pesticide-aliases.json" && Array.isArray(obj.standardNames)) {
    return obj.standardNames.length;
  }
  if (pathName === "authority-sources.json" && Array.isArray(obj.groups)) {
    let n = 0;
    for (const g of obj.groups) {
      if (g !== null && typeof g === "object" && "sources" in g && Array.isArray(g.sources)) {
        n += g.sources.length;
      }
    }
    return n;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// 构建校验值（canonical JSON + sha256）
// ---------------------------------------------------------------------------

export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(",")}}`;
}

/** 对一组层文件（不含 manifest 本身）计算构建校验值；键排序后做 sha256。 */
export function computeFilesChecksum(files: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalStringify(files), "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// 校验结果与错误定位
// ---------------------------------------------------------------------------

export interface ValidationError {
  /** 文件路径，如 rice/entities.json、shared/banlist.json。 */
  file: string;
  /** 记录路径，如 entries[0].citations[0].ref；根节点为 $。 */
  path: string;
  message: string;
  code: string;
}

export interface ValidationResult {
  ok: boolean;
  errors: ValidationError[];
}

function formatPath(segments: readonly PropertyKey[]): string {
  if (segments.length === 0) return "$";
  let out = "";
  for (const seg of segments) {
    if (typeof seg === "number") {
      out += `[${seg}]`;
    } else {
      const key = String(seg);
      out += out ? `.${key}` : key;
    }
  }
  return out || "$";
}

function issue(file: string, path: string, message: string, code = "cross-file"): ValidationError {
  return { file, path, message, code };
}

function zodIssues(file: string, error: z.ZodError): ValidationError[] {
  return error.issues.map((i) => ({
    file,
    path: formatPath(i.path),
    message: i.message,
    code: "schema",
  }));
}

function parseFile<T>(file: string, schema: z.ZodType<T>, data: unknown, errors: ValidationError[]): T | undefined {
  const res = schema.safeParse(data);
  if (res.success) return res.data;
  errors.push(...zodIssues(file, res.error));
  return undefined;
}

export function formatValidationErrors(errors: readonly ValidationError[]): string {
  return errors.map((e) => `${e.file}:${e.path} [${e.code}] ${e.message}`).join("\n");
}

export class KnowledgeSchemaError extends Error {
  readonly errors: ValidationError[];
  constructor(errors: ValidationError[]) {
    super(`官方知识库校验失败（${errors.length} 项）：\n${formatValidationErrors(errors)}`);
    this.name = "KnowledgeSchemaError";
    this.errors = errors;
  }
}

export function assertValid(result: ValidationResult): void {
  if (!result.ok) throw new KnowledgeSchemaError(result.errors);
}

// ---------------------------------------------------------------------------
// 跨文件校验：作物包
// ---------------------------------------------------------------------------

function requireEntity(
  entityIds: Set<string> | undefined,
  label: (file: string) => string,
  file: string,
  path: string,
  id: string,
  errors: ValidationError[],
): void {
  if (!entityIds) return; // entities.json 解析失败时已有 schema 错误，避免级联噪音
  if (!entityIds.has(id)) {
    errors.push(issue(label(file), path, `引用了不存在的实体「${id}」`, "unknown-entity"));
  }
}

export function validateCropPack(crop: Crop, files: Record<string, unknown>): ValidationResult {
  const errors: ValidationError[] = [];
  const label = (name: string) => `${crop}/${name}`;
  const parsed = new Map<string, unknown>();
  const requiredPaths = new Set<string>(PACK_FILE_SPECS.map((s) => s.path));
  const allSpecs = [...PACK_FILE_SPECS, ...OPTIONAL_PACK_FILE_SPECS];
  const knownPaths = new Set<string>(allSpecs.map((s) => s.path));

  for (const name of Object.keys(files)) {
    if (name === "manifest.json") continue;
    if (!knownPaths.has(name)) {
      errors.push(issue(label(name), "$", `未知的作物层文件「${name}」；契约文件见 PACK_FILE_SPECS / OPTIONAL_PACK_FILE_SPECS`, "unknown-file"));
    }
  }

  let manifest: CropManifest | undefined;
  const manifestRaw = files["manifest.json"];
  if (manifestRaw === undefined) {
    errors.push(issue(label("manifest.json"), "$", "缺少 manifest.json", "missing-file"));
  } else {
    manifest = parseFile(label("manifest.json"), cropManifestSchema, manifestRaw, errors);
    if (manifest && manifest.crop !== crop) {
      errors.push(issue(label("manifest.json"), "crop", `manifest.crop=${manifest.crop} 与目录作物 ${crop} 不一致`, "crop-mismatch"));
    }
  }

  for (const spec of allSpecs) {
    const raw = files[spec.path];
    if (raw === undefined) {
      if (requiredPaths.has(spec.path)) {
        errors.push(issue(label(spec.path), "$", `缺少必需层文件 ${spec.path}`, "missing-file"));
      }
      continue;
    }
    const schema = PACK_SCHEMAS[spec.path];
    if (!schema) continue;
    const data = parseFile(label(spec.path), schema, raw, errors);
    if (data !== undefined) parsed.set(spec.path, data);
  }

  if (manifest) {
    const seen = new Set<string>();
    manifest.files.forEach((mf, i) => {
      const p = `files[${i}]`;
      if (seen.has(mf.path)) {
        errors.push(issue(label("manifest.json"), `${p}.path`, `manifest.files 重复列出 ${mf.path}`, "duplicate-file"));
      }
      seen.add(mf.path);
      const spec = allSpecs.find((s) => s.path === mf.path);
      if (!spec) {
        errors.push(issue(label("manifest.json"), `${p}.path`, `manifest 列出的文件 ${mf.path} 不是合法的作物层文件`, "unknown-file"));
      } else {
        if (mf.layer !== spec.layer) {
          errors.push(issue(label("manifest.json"), `${p}.layer`, `layer 应为 ${spec.layer}（${mf.path}）`, "manifest-mismatch"));
        }
        const expectedTable = "table" in spec ? spec.table : undefined;
        if (expectedTable === undefined) {
          if (mf.table !== undefined) {
            errors.push(issue(label("manifest.json"), `${p}.table`, `${mf.path} 不属于 L3 分表，不应有 table`, "manifest-mismatch"));
          }
        } else if (mf.table !== expectedTable) {
          errors.push(issue(label("manifest.json"), `${p}.table`, `table 应为 ${expectedTable}（${mf.path}）`, "manifest-mismatch"));
        }
      }
      const raw = files[mf.path];
      if (raw !== undefined) {
        const count = recordCountFor(mf.path, raw);
        if (count !== undefined && count !== mf.records) {
          errors.push(
            issue(
              label("manifest.json"),
              `${p}.records`,
              `manifest 记录数 ${mf.records} 与实际记录数 ${count} 不一致（${mf.path}）`,
              "manifest-mismatch",
            ),
          );
        }
      }
    });
    for (const p of requiredPaths) {
      if (!seen.has(p)) {
        errors.push(issue(label("manifest.json"), "files", `manifest.files 缺少必需层文件 ${p}`, "missing-file"));
      }
    }
    for (const name of Object.keys(files)) {
      if (name === "manifest.json") continue;
      if (knownPaths.has(name) && !seen.has(name)) {
        errors.push(issue(label("manifest.json"), "files", `文件 ${name} 存在但未列入 manifest.files`, "manifest-mismatch"));
      }
    }

    for (const spec of allSpecs) {
      const data = parsed.get(spec.path);
      if (!data) continue;
      const meta = data as { version?: string; versionDate?: string; crop?: string };
      if (meta.version !== undefined && meta.version !== manifest.version) {
        errors.push(
          issue(label(spec.path), "version", `文件 version=${meta.version} 与 manifest.version=${manifest.version} 不一致`, "version-mismatch"),
        );
      }
      if (meta.versionDate !== undefined && meta.versionDate !== manifest.versionDate) {
        errors.push(
          issue(
            label(spec.path),
            "versionDate",
            `文件 versionDate=${meta.versionDate} 与 manifest.versionDate=${manifest.versionDate} 不一致`,
            "version-mismatch",
          ),
        );
      }
      if (meta.crop !== undefined && meta.crop !== crop) {
        errors.push(issue(label(spec.path), "crop", `文件 crop=${meta.crop} 与目录作物 ${crop} 不一致`, "crop-mismatch"));
      }
    }

    const listed: Record<string, unknown> = {};
    let allPresent = true;
    for (const mf of manifest.files) {
      const raw = files[mf.path];
      if (raw === undefined) {
        allPresent = false;
        continue;
      }
      listed[mf.path] = raw;
    }
    if (allPresent) {
      const actual = computeFilesChecksum(listed);
      if (actual !== manifest.build.checksum) {
        errors.push(
          issue(
            label("manifest.json"),
            "build.checksum",
            `构建校验值不匹配：manifest=${manifest.build.checksum} 实际=${actual}`,
            "checksum-mismatch",
          ),
        );
      }
    }
  }

  crossCheckCrop(crop, parsed, errors, label);
  return { ok: errors.length === 0, errors };
}

function crossCheckCrop(
  _crop: Crop,
  parsed: Map<string, unknown>,
  errors: ValidationError[],
  label: (file: string) => string,
): void {
  const entities = parsed.get("entities.json") as EntitiesFile | undefined;
  let entityIds: Set<string> | undefined;
  if (entities) {
    entityIds = new Set(entities.entries.map((e) => e.id));
  }

  const l0 = parsed.get("l0-lexicon.json") as L0File | undefined;
  if (l0) {
    l0.entries.forEach((e, i) => {
      e.mapsToEntityIds?.forEach((id, j) => {
        requireEntity(entityIds, label, "l0-lexicon.json", `entries[${i}].mapsToEntityIds[${j}]`, id, errors);
      });
    });
  }

  const l4 = parsed.get("l4-phenology.json") as L4File | undefined;
  if (l4) {
    const stages = new Set<string>();
    for (const e of l4.entries) {
      stages.add(e.stage);
      stages.add(e.id);
    }
    if (l0) {
      l0.entries.forEach((e, i) => {
        if (e.mapsToStage && !stages.has(e.mapsToStage)) {
          errors.push(
            issue(label("l0-lexicon.json"), `entries[${i}].mapsToStage`, `引用了 L4 中不存在的生育期「${e.mapsToStage}」`, "unknown-stage"),
          );
        }
      });
    }
    l4.entries.forEach((e, i) => {
      e.controlWindows.forEach((w, j) => {
        if (w.targetEntityId) {
          requireEntity(entityIds, label, "l4-phenology.json", `entries[${i}].controlWindows[${j}].targetEntityId`, w.targetEntityId, errors);
        }
      });
    });
  }

  const l1 = parsed.get("l1-non-disease.json") as L1File | undefined;
  if (l1) {
    l1.entries.forEach((e, i) => {
      e.relatedEntityIds?.forEach((id, j) => {
        requireEntity(entityIds, label, "l1-non-disease.json", `entries[${i}].relatedEntityIds[${j}]`, id, errors);
      });
    });
  }

  const l2 = parsed.get("l2-differentials.json") as L2File | undefined;
  if (l2) {
    l2.entries.forEach((e, i) => {
      e.entityIds.forEach((id, j) => {
        requireEntity(entityIds, label, "l2-differentials.json", `entries[${i}].entityIds[${j}]`, id, errors);
      });
    });
  }

  const thresholds = parsed.get("l3-thresholds.json") as ThresholdsFile | undefined;
  if (thresholds) {
    thresholds.entries.forEach((e, i) => {
      requireEntity(entityIds, label, "l3-thresholds.json", `entries[${i}].entityId`, e.entityId, errors);
    });
  }

  const doses = parsed.get("l3-doses.json") as DosesFile | undefined;
  if (doses) {
    doses.entries.forEach((e, i) => {
      e.targetEntityIds?.forEach((id, j) => {
        requireEntity(entityIds, label, "l3-doses.json", `entries[${i}].targetEntityIds[${j}]`, id, errors);
      });
    });
  }

  const recommendations = parsed.get("l3-recommendations.json") as RecommendationsFile | undefined;
  if (recommendations) {
    recommendations.entries.forEach((e, i) => {
      requireEntity(entityIds, label, "l3-recommendations.json", `entries[${i}].entityId`, e.entityId, errors);
    });
  }

  const resistance = parsed.get("l3-resistance.json") as ResistanceFile | undefined;
  if (resistance) {
    resistance.entries.forEach((e, i) => {
      requireEntity(entityIds, label, "l3-resistance.json", `entries[${i}].entityId`, e.entityId, errors);
    });
  }

  const tankMix = parsed.get("l3-tank-mix.json") as TankMixFile | undefined;
  if (tankMix) {
    tankMix.entries.forEach((e, i) => {
      requireEntity(entityIds, label, "l3-tank-mix.json", `entries[${i}].entityId`, e.entityId, errors);
    });
  }

  const cultivarResistance = parsed.get("l3-cultivar-resistance.json") as CultivarResistanceFile | undefined;
  if (cultivarResistance) {
    cultivarResistance.entries.forEach((e, i) => {
      requireEntity(entityIds, label, "l3-cultivar-resistance.json", `entries[${i}].entityId`, e.entityId, errors);
    });
  }

  const l5 = parsed.get("l5-fallback.json") as L5File | undefined;
  if (l5) {
    l5.entries.forEach((e, i) => {
      e.candidates.forEach((c, j) => {
        if (c.entityId) {
          requireEntity(entityIds, label, "l5-fallback.json", `entries[${i}].candidates[${j}].entityId`, c.entityId, errors);
        }
      });
    });
  }
}

// ---------------------------------------------------------------------------
// 跨文件校验：共享分区
// ---------------------------------------------------------------------------

export function validateSharedPartition(files: Record<string, unknown>): ValidationResult {
  const errors: ValidationError[] = [];
  const label = (name: string) => `shared/${name}`;
  const requiredPaths = new Set<string>(SHARED_FILE_SPECS.map((s) => s.path));
  const optionalPaths = new Set<string>(OPTIONAL_SHARED_FILE_SPECS.map((s) => s.path));
  const knownPaths = new Set<string>([...requiredPaths, ...optionalPaths]);

  for (const name of Object.keys(files)) {
    if (name === "manifest.json") continue;
    if (!knownPaths.has(name)) {
      errors.push(issue(label(name), "$", `未知的共享文件「${name}」；契约文件见 SHARED_FILE_SPECS`, "unknown-file"));
    }
  }

  let manifest: SharedManifest | undefined;
  const manifestRaw = files["manifest.json"];
  if (manifestRaw === undefined) {
    errors.push(issue(label("manifest.json"), "$", "缺少 manifest.json", "missing-file"));
  } else {
    manifest = parseFile(label("manifest.json"), sharedManifestSchema, manifestRaw, errors);
  }

  const parsed = new Map<string, unknown>();
  for (const spec of [...SHARED_FILE_SPECS, ...OPTIONAL_SHARED_FILE_SPECS]) {
    const raw = files[spec.path];
    if (raw === undefined) {
      if (requiredPaths.has(spec.path)) {
        errors.push(issue(label(spec.path), "$", `缺少必需共享文件 ${spec.path}`, "missing-file"));
      }
      continue;
    }
    const schema = SHARED_SCHEMAS[spec.path];
    if (!schema) continue;
    const data = parseFile(label(spec.path), schema, raw, errors);
    if (data !== undefined) parsed.set(spec.path, data);
  }

  if (manifest) {
    const seen = new Set<string>();
    manifest.files.forEach((mf, i) => {
      const p = `files[${i}]`;
      if (seen.has(mf.path)) {
        errors.push(issue(label("manifest.json"), `${p}.path`, `manifest.files 重复列出 ${mf.path}`, "duplicate-file"));
      }
      seen.add(mf.path);
      if (!knownPaths.has(mf.path)) {
        errors.push(issue(label("manifest.json"), `${p}.path`, `manifest 列出的文件 ${mf.path} 不是合法的共享文件`, "unknown-file"));
      }
      if (mf.layer !== "shared") {
        errors.push(issue(label("manifest.json"), `${p}.layer`, `共享文件 layer 应为 shared（${mf.path}）`, "manifest-mismatch"));
      }
      if (mf.table !== undefined) {
        errors.push(issue(label("manifest.json"), `${p}.table`, `共享文件不应有 table（${mf.path}）`, "manifest-mismatch"));
      }
      const raw = files[mf.path];
      if (raw !== undefined) {
        const count = recordCountFor(mf.path, raw);
        if (count !== undefined && count !== mf.records) {
          errors.push(
            issue(
              label("manifest.json"),
              `${p}.records`,
              `manifest 记录数 ${mf.records} 与实际记录数 ${count} 不一致（${mf.path}）`,
              "manifest-mismatch",
            ),
          );
        }
      }
    });
    for (const p of requiredPaths) {
      if (!seen.has(p)) {
        errors.push(issue(label("manifest.json"), "files", `manifest.files 缺少必需共享文件 ${p}`, "missing-file"));
      }
    }
    for (const name of Object.keys(files)) {
      if (name === "manifest.json") continue;
      if (knownPaths.has(name) && !seen.has(name)) {
        errors.push(issue(label("manifest.json"), "files", `文件 ${name} 存在但未列入 manifest.files`, "manifest-mismatch"));
      }
    }

    for (const spec of [...SHARED_FILE_SPECS, ...OPTIONAL_SHARED_FILE_SPECS]) {
      const data = parsed.get(spec.path);
      if (!data) continue;
      const meta = data as { version?: string; versionDate?: string };
      if (meta.version !== undefined && meta.version !== manifest.version) {
        errors.push(
          issue(label(spec.path), "version", `文件 version=${meta.version} 与 manifest.version=${manifest.version} 不一致`, "version-mismatch"),
        );
      }
      if (meta.versionDate !== undefined && meta.versionDate !== manifest.versionDate) {
        errors.push(
          issue(
            label(spec.path),
            "versionDate",
            `文件 versionDate=${meta.versionDate} 与 manifest.versionDate=${manifest.versionDate} 不一致`,
            "version-mismatch",
          ),
        );
      }
    }

    const listed: Record<string, unknown> = {};
    let allPresent = true;
    for (const mf of manifest.files) {
      const raw = files[mf.path];
      if (raw === undefined) {
        allPresent = false;
        continue;
      }
      listed[mf.path] = raw;
    }
    if (allPresent) {
      const actual = computeFilesChecksum(listed);
      if (actual !== manifest.build.checksum) {
        errors.push(
          issue(
            label("manifest.json"),
            "build.checksum",
            `构建校验值不匹配：manifest=${manifest.build.checksum} 实际=${actual}`,
            "checksum-mismatch",
          ),
        );
      }
    }
  }

  const banlist = parsed.get("banlist.json") as BanlistFile | undefined;
  const legalFile = parsed.get("legal-prohibitions.json") as LegalProhibitionsFile | undefined;
  if (banlist && legalFile) {
    const total = (banlist.legalProhibitions?.length ?? 0) + legalFile.entries.length;
    if (total === 0) {
      errors.push(
        issue(label("banlist.json"), "legalProhibitions", "共享分区必须提供至少一条法律禁止性条款（banlist.legalProhibitions 或 legal-prohibitions.json）", "missing-legal-prohibitions"),
      );
    }
  } else if (banlist) {
    if ((banlist.legalProhibitions?.length ?? 0) === 0) {
      errors.push(
        issue(label("banlist.json"), "legalProhibitions", "共享分区必须提供至少一条法律禁止性条款（banlist.legalProhibitions 或独立 legal-prohibitions.json）", "missing-legal-prohibitions"),
      );
    }
  }

  return { ok: errors.length === 0, errors };
}

// ---------------------------------------------------------------------------
// 整库校验入口（加载器 / 构建脚本 / 测试共用）
// ---------------------------------------------------------------------------

export interface KnowledgeBundle {
  shared?: Record<string, unknown>;
  packs?: Partial<Record<Crop, Record<string, unknown>>>;
}

export function validateKnowledgeBundle(bundle: KnowledgeBundle): ValidationResult {
  const errors: ValidationError[] = [];
  if (!bundle.shared) {
    errors.push(issue("shared/manifest.json", "$", "缺少共享分区（shared）", "missing-partition"));
  } else {
    errors.push(...validateSharedPartition(bundle.shared).errors);
  }
  for (const crop of CROPS) {
    const files = bundle.packs?.[crop];
    if (!files) {
      errors.push(issue(`${crop}/manifest.json`, "$", `缺少作物包（${crop}）`, "missing-partition"));
    } else {
      errors.push(...validateCropPack(crop, files).errors);
    }
  }
  return { ok: errors.length === 0, errors };
}

/** 从磁盘目录（assets/knowledge）读取 shared + 三作物并校验；JSON 解析失败也定位到文件。 */
export function validateKnowledgeDir(rootDir: string): ValidationResult {
  const errors: ValidationError[] = [];
  const readFiles = (dir: string, names: readonly string[], prefix: string): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const name of names) {
      const p = path.join(dir, name);
      if (!existsSync(p)) continue;
      try {
        out[name] = JSON.parse(readFileSync(p, "utf8")) as unknown;
      } catch (err) {
        errors.push(issue(`${prefix}/${name}`, "$", `JSON 解析失败：${(err as Error).message}`, "invalid-json"));
      }
    }
    return out;
  };

  const sharedNames = ["manifest.json", ...SHARED_FILE_SPECS.map((s) => s.path), ...OPTIONAL_SHARED_FILE_SPECS.map((s) => s.path)];
  const bundle: KnowledgeBundle = {
    shared: readFiles(path.join(rootDir, "shared"), sharedNames, "shared"),
    packs: {},
  };
  const packs: Partial<Record<Crop, Record<string, unknown>>> = {};
  for (const crop of CROPS) {
    const names = ["manifest.json", ...PACK_FILE_SPECS.map((s) => s.path), ...OPTIONAL_PACK_FILE_SPECS.map((s) => s.path)];
    packs[crop] = readFiles(path.join(rootDir, crop), names, crop);
  }
  bundle.packs = packs;

  const result = validateKnowledgeBundle(bundle);
  return { ok: errors.length === 0 && result.ok, errors: [...errors, ...result.errors] };
}
