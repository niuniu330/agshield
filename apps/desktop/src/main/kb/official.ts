/**
 * 官方知识库 —— 进程内本地替身（ADR-0006/0009：本质是云端服务，v1 伪装同一接口；
 * 接口即缝：不改名/不改接口/不改调用点，将来接真云端只换实现）。
 *
 * 2026-12-25 多作物（schema.ts KB_SCHEMA_VERSION = 2.0）：
 *   shared 分区 assets/knowledge/shared/ = 禁限用名录 + 法律禁止性条款 + 药名归一化 + IRAC/FRAC + 权威源目录；
 *   作物包 assets/knowledge/{rice,wheat,maize}/ = 实体卡 + L0–L4（含 L3 八张表）+ manifest.json；
 *   每个分区由 manifest 驱动，所有文件经 validateKnowledgeBundle 严格校验（错误定位到文件+记录路径），
 *   seedVersion 覆盖全部文件内容与 manifest 的 sha256。
 *
 * 2026-12-25 迁移完成：只加载新布局（shared/ + {rice,wheat,maize}/ + manifest.json），
 * 校验失败直接抛 KnowledgeSchemaError；根目录旧 rice-*.json 已删除，legacy adapter 已移除。
 */
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { z, type ZodType } from "zod";
import { CROP_LABELS, KB_CROPS as CROPS, type OfficialKbSearchRequest } from "@agri/domain";
import type { Db, KbSearchResultLike, RedlineCheckResult } from "./types.js";
import { getKv, setKv } from "../db.js";
import {
  KnowledgeSchemaError,
  OPTIONAL_PACK_FILE_SPECS,
  OPTIONAL_SHARED_FILE_SPECS,
  PACK_FILE_SPECS,
  SHARED_FILE_SPECS,
  authoritySourcesFileSchema,
  banlistFileSchema,
  canonicalStringify,
  dosesFileSchema,
  entitiesFileSchema,
  gapSchema,
  iracFracFileSchema,
  l0FileSchema,
  l1FileSchema,
  l2FileSchema,
  l4FileSchema,
  legalProhibitionsFileSchema,
  mrlFileSchema,
  neighborhoodFileSchema,
  pesticideAliasesFileSchema,
  recommendationsFileSchema,
  registrationsFileSchema,
  resistanceFileSchema,
  sharedManifestSchema,
  thresholdsFileSchema,
  validateKnowledgeBundle,
  type BanlistFile,
  type Crop,
  type Layer,
  type ValidationError,
} from "./schema.js";
import { buildAliasMap, compileBanIndex, judgeL1, normalizeSubstance, type BanIndex } from "./judge.js";

export interface KbEntity {
  id: string;
  name: string;
  aliases: string[];
  type: "disease" | "insect" | "other";
  /** 所属作物分区；legacy 根目录数据恒为 rice。 */
  crop: Crop;
  symptoms: string;
  conditions: string;
  differentials: string;
  citations: Array<{ title: string; ref: string; authority?: "L0" | "L1" | "L1'" | "L2" | "L3" | "L4" | "language-corpus" }>;
  gaps: string[];
  doseAvailable: boolean;
}

export interface BanEntry {
  substance: string;
  prohibitedScope: string;
  kind: "banned" | "restricted";
  effectiveFrom: string;
  source: string;
}

/** 检索词扩展用的官方词表事实（实体别名 / L0 土话词 / 药名别名）；本地资料库检索只消费本词表。 */
export interface KbLexiconEntry {
  /** 口语/土话/别名表面词。 */
  surface: string;
  /** L0 词条类型；实体别名不带 kind。 */
  kind?: "别名" | "土话" | "错误说法";
  /** 该表面词指向的实体（标准名）。 */
  target: string;
}

export interface OfficialKb {
  /** 指定作物的实体；省略 crop 时返回 rice（迁移期兼容旧调用）。 */
  entities(crop?: Crop): KbEntity[];
  /** 按作物取实体；省略 crop 时按 rice（迁移期兼容旧调用 entityById(id)）。 */
  entityById(crop: Crop, id: string): KbEntity | null;
  entityById(id: string): KbEntity | null;
  search(p: OfficialKbSearchRequest): KbSearchResultLike[];
  banlist(): { entries: BanEntry[]; effectiveFrom: string; source: string; sourceUrl: string };
  /** 批量红线核对：返回每个成分的四态判定 + 名录生效日/出处（check_redline 工具的数据源）。 */
  checkRedline(substances: string[], cropLabel: string, at?: Date): RedlineCheckResult;
  /** 检索词扩展词表：实体别名 + L0 土话/别名/错误说法 + 药名别名（校验后的同一份事实，不再另读盘）。 */
  lexicon(): KbLexiconEntry[];
  seedVersion(): string;
}

interface BanlistSummary {
  entries: BanEntry[];
  effectiveFrom: string;
  source: string;
  sourceUrl: string;
  versionDate?: string;
}

interface Snapshot {
  source: "v2";
  entities: KbEntity[];
  ban: BanlistSummary & { versionDate?: string };
  version: string;
  rows: FtsRow[];
  /** 药名别名 → 标准名；activeIngredient 检索时归一化用（drug alias normalization）。 */
  aliasMap: Record<string, string>;
  aliasMapObj: Map<string, string>;
  /** 词表：实体别名 + L0 土话/别名/错误说法 + 药名别名（加载时从同一份校验数据构建）。 */
  lexicon: KbLexiconEntry[];
  /** 名录判定索引：加载时编译一次，judge 与检索红线卡共用。 */
  banIndex: BanIndex;
}

interface FtsRow {
  id: string;
  title: string;
  text: string;
  ref: string;
  library: "shared" | "pack";
  partition: string;
  versionDate: string;
  entity: string;
  crop: string;
  layer: string;
  entityId: string;
  activeIngredient: string;
  registrationNumber: string;
  foodCategory: string;
}

/** FTS 列（与 db.ts kb_official_fts 对齐）：[行字段, DB 列名]；空串表示不适用。 */
const FTS_COLUMNS = [
  ["id", "id"],
  ["title", "title"],
  ["text", "text"],
  ["ref", "ref"],
  ["library", "library"],
  ["partition", "partition"],
  ["versionDate", "version_date"],
  ["entity", "entity"],
  ["crop", "crop"],
  ["layer", "layer"],
  ["entityId", "entity_id"],
  ["activeIngredient", "active_ingredient"],
  ["registrationNumber", "registration_number"],
  ["foodCategory", "food_category"],
] as const satisfies ReadonlyArray<readonly [keyof FtsRow, string]>;

const SELECT_COLS =
  "id, title, text, ref, library, partition, version_date, entity, crop, layer, entity_id, active_ingredient, registration_number, food_category";

/** 迁移期兼容：旧调用不传 crop 时按 rice 解析。 */
function compatCrop(crop: Crop | undefined): Crop {
  return crop ?? "rice";
}

/**
 * 多值实体键归一：FTS 的 entity_id 列用英文逗号分隔多个实体 id（单值即原 id），
 * 检索时以 `,id,` 子串匹配任意成员。旧数据的 mapsTo 可能用 ; 分隔多个 id，一并归一。
 */
function joinEntityIds(raw: ReadonlyArray<string | undefined>): string {
  const seen = new Set<string>();
  for (const value of raw) {
    if (!value) continue;
    for (const part of value.split(/[;,，、\s]+/)) {
      const id = part.trim();
      if (id) seen.add(id);
    }
  }
  return [...seen].join(",");
}

/** 把记录值拍平成可检索文本（键：值），供 L2–L4 与共享分区通用。 */
function flattenText(value: unknown, key: string, out: string[]): void {
  if (value === null || value === undefined) return;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    out.push(key ? `${key}：${value}` : String(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) flattenText(item, key, out);
    return;
  }
  if (typeof value === "object") {
    if (key === "citations") {
      const list = value as Array<{ title?: string; ref?: string }>;
      if (list.length > 0) out.push(`出处：${list.map((c) => `${c.title ?? ""}（${c.ref ?? ""}）`).join("；")}`);
      return;
    }
    for (const [k, v] of Object.entries(value)) flattenText(v, k, out);
  }
}

function recordText(entry: object): string {
  const out: string[] = [];
  flattenText(entry, "", out);
  return out.join("；");
}

function firstCitationRef(entry: { citations: Array<{ ref: string }> }): string {
  return entry.citations[0]?.ref ?? "";
}

// ---------------------------------------------------------------------------
// 新布局（v2）：manifest 驱动 + 严格校验
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

interface V2Partitions {
  shared: Record<string, unknown>;
  packs: Record<Crop, Record<string, unknown>>;
}

/** 文件级元数据（校验已保证存在）：仅用于把顶层 gaps 索引为可检索的缺口声明行。 */
const fileGapMetaSchema = z.object({
  version: z.string(),
  versionDate: z.string(),
  gaps: z.array(gapSchema),
});

function hasNewLayout(knowledgeDir: string): boolean {
  if (existsSync(path.join(knowledgeDir, "shared", "manifest.json"))) return true;
  return CROPS.some((crop) => existsSync(path.join(knowledgeDir, crop, "manifest.json")));
}

function readJsonFile(absPath: string, fileLabel: string, errors: ValidationError[]): Json | undefined {
  if (!existsSync(absPath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(absPath, "utf8")) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      errors.push({ file: fileLabel, path: "$", message: "顶层必须是 JSON 对象", code: "invalid-json" });
      return undefined;
    }
    return parsed as Json;
  } catch (err) {
    errors.push({ file: fileLabel, path: "$", message: `JSON 解析失败：${(err as Error).message}`, code: "invalid-json" });
    return undefined;
  }
}

function readPartition(
  knowledgeDir: string,
  partition: string,
  names: readonly string[],
  errors: ValidationError[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of names) {
    const data = readJsonFile(path.join(knowledgeDir, partition, name), `${partition}/${name}`, errors);
    if (data !== undefined) out[name] = data;
  }
  return out;
}

/** 读取整个 v2 布局：先批量读 JSON（解析错误也定位到文件），再整库校验；任何错误都抛出带文件+记录路径的异常。 */
function readV2Partitions(knowledgeDir: string): V2Partitions {
  const errors: ValidationError[] = [];
  const shared = readPartition(
    knowledgeDir,
    "shared",
    ["manifest.json", ...SHARED_FILE_SPECS.map((s) => s.path), ...OPTIONAL_SHARED_FILE_SPECS.map((s) => s.path)],
    errors,
  );
  const packs = {} as Record<Crop, Record<string, unknown>>;
  for (const crop of CROPS) {
    packs[crop] = readPartition(
      knowledgeDir,
      crop,
      ["manifest.json", ...PACK_FILE_SPECS.map((s) => s.path), ...OPTIONAL_PACK_FILE_SPECS.map((s) => s.path)],
      errors,
    );
  }
  const result = validateKnowledgeBundle({ shared, packs });
  const all = [...errors, ...result.errors];
  if (all.length > 0) throw new KnowledgeSchemaError(all);
  return { shared, packs };
}

/** 校验已通过后的类型化读取（复用 schema.ts 的 zod schema，不另起形状）。 */
function typedFile<T>(partitions: V2Partitions, partition: string, name: string, schema: ZodType<T>): T {
  const files = partition === "shared" ? partitions.shared : partitions.packs[partition as Crop];
  const raw = files[name];
  if (raw === undefined) {
    throw new KnowledgeSchemaError([{ file: `${partition}/${name}`, path: "$", message: "校验通过但文件缺失", code: "missing-file" }]);
  }
  return schema.parse(raw);
}

/** 名录生效日：取条目 effectiveFrom 的众数，缺省回退文件 versionDate。 */
function banEffectiveFrom(ban: BanlistFile): string {
  const counts = new Map<string, number>();
  for (const e of ban.entries) counts.set(e.effectiveFrom, (counts.get(e.effectiveFrom) ?? 0) + 1);
  let best = ban.versionDate;
  let bestN = 0;
  for (const [date, n] of counts) {
    if (n > bestN || (n === bestN && date > best)) {
      best = date;
      bestN = n;
    }
  }
  return best;
}

function loadV2(knowledgeDir: string): Snapshot {
  const partitions = readV2Partitions(knowledgeDir);
  const entities: KbEntity[] = [];
  const rows: FtsRow[] = [];

  const pushRow = (p: Partial<FtsRow> & Pick<FtsRow, "id" | "title" | "text" | "ref" | "library" | "partition" | "layer">) => {
    rows.push({
      versionDate: "",
      entity: "",
      crop: "",
      entityId: "",
      activeIngredient: "",
      registrationNumber: "",
      foodCategory: "",
      ...p,
    });
  };

  // ---- 共享分区 ----
  const sharedManifest = typedFile(partitions, "shared", "manifest.json", sharedManifestSchema);
  const ban = typedFile(partitions, "shared", "banlist.json", banlistFileSchema);
  const banSummary: BanlistSummary = {
    entries: ban.entries.map((e) => ({
      substance: e.substance,
      prohibitedScope: e.prohibitedScope,
      kind: e.kind,
      effectiveFrom: e.effectiveFrom,
      source: firstCitationRef(e),
    })),
    effectiveFrom: banEffectiveFrom(ban),
    source: sharedManifest.sources[0]?.ref ?? ban.note,
    sourceUrl: sharedManifest.sources[0]?.url ?? "",
    versionDate: ban.versionDate,
  };
  for (const [i, e] of ban.entries.entries()) {
    const ref = firstCitationRef(e);
    // active_ingredient 写归一化后的标准名（含括号别名拆分），供 archive_search 的 activeIngredient 精确命中。
    const names = new Set<string>();
    for (const part of `${e.substance}`.split(/[、,，;；/]/)) {
      const cleaned = part.replace(/[（(].*?[）)]/g, "").trim();
      if (cleaned) names.add(cleaned);
    }
    for (const m of e.substance.matchAll(/[（(]([^）)]+)[）)]/g)) {
      const inner = m[1]?.trim();
      if (inner) names.add(inner);
    }
    pushRow({
      id: `ban:${i}`,
      title: `禁限用名录：${e.substance}`,
      text: `${e.kind === "banned" ? "禁用" : "限用"}：${e.substance}；范围：${e.prohibitedScope}；生效：${e.effectiveFrom}；来源：${ref}`,
      ref,
      library: "shared",
      partition: "pesticide-banlist",
      layer: "shared",
      versionDate: e.effectiveFrom,
      activeIngredient: [...names].join(","),
    });
  }
  if (ban.entries.length > 0) {
    const banned = ban.entries.filter((e) => e.kind === "banned").length;
    const summary = ban.entries.map((e) => `${e.substance}（${e.kind === "banned" ? "禁用" : "限用"}·${e.prohibitedScope}）`).join("；");
    pushRow({
      id: "ban:summary",
      title: "禁限用农药名录（总表）",
      text: `现行禁限用农药名录，共 ${ban.entries.length} 条（禁用 ${banned} + 限用 ${ban.entries.length - banned}），生效日期 ${banSummary.effectiveFrom}，数据版本 ${ban.version}（${ban.versionDate}）。逐条：${summary}。来源：${ban.note}。⚠ 名录数据版本：${banSummary.effectiveFrom}（UI 必须显示版本日期）`,
      ref: banSummary.source,
      library: "shared",
      partition: "pesticide-banlist",
      layer: "shared",
      versionDate: banSummary.effectiveFrom,
    });
  }
  const legalEntries = [
    ...(ban.legalProhibitions?.map((lp) => ({
      id: lp.id,
      title: `${lp.law} ${lp.article}`,
      provision: lp.provision,
      effectiveFrom: lp.effectiveFrom ?? banSummary.effectiveFrom,
      ref: firstCitationRef(lp),
    })) ?? []),
  ];
  if (partitions.shared["legal-prohibitions.json"] !== undefined) {
    const legalFile = typedFile(partitions, "shared", "legal-prohibitions.json", legalProhibitionsFileSchema);
    for (const lp of legalFile.entries) {
      legalEntries.push({
        id: lp.id,
        title: `${lp.law} ${lp.article}`,
        provision: lp.provision,
        effectiveFrom: lp.effectiveFrom ?? banSummary.effectiveFrom,
        ref: firstCitationRef(lp),
      });
    }
  }
  for (const lp of legalEntries) {
    pushRow({
      id: `legal:${lp.id}`,
      title: `红线·法律禁止：${lp.title}`,
      text: `${lp.title}：${lp.provision}（来源：${lp.ref}）${lp.effectiveFrom ? ` 生效：${lp.effectiveFrom}` : ""}`,
      ref: lp.ref,
      library: "shared",
      partition: "legal-prohibition",
      layer: "shared",
      versionDate: lp.effectiveFrom,
    });
  }
  const aliases = typedFile(partitions, "shared", "pesticide-aliases.json", pesticideAliasesFileSchema);
  const aliasMap: Record<string, string> = { ...aliases.aliases };
  const aliasPairs = Object.entries(aliases.aliases);
  for (const [i, [alias, target]] of aliasPairs.entries()) {
    pushRow({
      id: `alias:${i}`,
      title: "药名归一化表条目",
      text: `药名别名：${alias} → 标准名：${target}（共 ${aliases.standardNames.length} 个标准名）`,
      ref: `农药药名归一化表 ${aliases.version}`,
      library: "shared",
      partition: "pesticide-aliases",
      layer: "shared",
      versionDate: aliases.versionDate,
      activeIngredient: target,
    });
  }
  const irac = typedFile(partitions, "shared", "irac-frac.json", iracFracFileSchema);
  for (const [i, e] of irac.entries.entries()) {
    pushRow({
      id: `irac:${i}`,
      title: `${e.generic}（${e.group}）`,
      text: `${e.generic} → ${e.group}（${e.family}）${e.aliases && e.aliases.length > 0 ? `；别名：${e.aliases.join("、")}` : ""}。轮换用药按族号交替，同一族不连续使用。`,
      ref: `IRAC/FRAC 作用机理分类 ${irac.version}`,
      library: "shared",
      partition: "irac-frac",
      layer: "shared",
      versionDate: irac.versionDate,
      activeIngredient: e.generic,
    });
  }
  const authority = typedFile(partitions, "shared", "authority-sources.json", authoritySourcesFileSchema);
  for (const [gi, g] of authority.groups.entries()) {
    for (const [si, s] of g.sources.entries()) {
      pushRow({
        id: `auth:${gi}:${si}`,
        title: `权威源：${s.title}`,
        text: `${g.name}。${s.title}（${s.url}）。用途：${s.usage}`,
        ref: s.url,
        library: "shared",
        partition: "authority-sources",
        layer: "shared",
        versionDate: authority.versionDate,
      });
    }
  }
  // (共享分区文件已各自写入 versionDate；manifest 版本日期可在 banSummary.effectiveFrom 中体现)

  // ---- 作物包 ----
  const lexicon: KbLexiconEntry[] = [];
  for (const [alias, standard] of Object.entries(aliases.aliases)) {
    if (typeof alias === "string" && typeof standard === "string") lexicon.push({ surface: alias, target: standard });
  }
  for (const crop of CROPS) {
    lexicon.push(...pushCropRows(partitions, crop, entities, pushRow));
    pushGapRows(pushRow, crop, "pack", partitions.packs[crop], [...PACK_FILE_SPECS, ...OPTIONAL_PACK_FILE_SPECS]);
  }
  pushGapRows(
    pushRow,
    undefined,
    "shared",
    partitions.shared,
    [...SHARED_FILE_SPECS, ...OPTIONAL_SHARED_FILE_SPECS],
  );

  const aliasMapObj = buildAliasMap({ aliases: aliases.aliases });
  return {
    source: "v2",
    entities,
    ban: banSummary,
    version: computeV2Version(partitions),
    rows,
    aliasMap,
    aliasMapObj,
    lexicon,
    banIndex: compileBanIndex(banSummary, aliasMapObj),
  };
}

/**
 * 显式缺口（gaps）也进入 FTS：官方来源无答案或某文件只有缺口声明时，
 * 检索必须能返回「无可用条目 + 缺口原因 + 降级规则」，而不是静默 0 命中。
 */
function pushGapRows(
  pushRow: (p: Partial<FtsRow> & Pick<FtsRow, "id" | "title" | "text" | "ref" | "library" | "partition" | "layer">) => void,
  crop: Crop | undefined,
  library: "shared" | "pack",
  files: Record<string, unknown>,
  specs: ReadonlyArray<{ readonly path: string; readonly layer: Layer }>,
): void {
  const partition = crop ?? "shared";
  for (const spec of specs) {
    const raw = files[spec.path];
    if (raw === undefined) continue;
    const meta = fileGapMetaSchema.parse(raw);
    for (const [gi, g] of meta.gaps.entries()) {
      pushRow({
        id: `gap:${partition}:${spec.path}:${gi}`,
        title: `数据缺口：${spec.path}（${spec.layer}）`,
        text: `缺口原因：${g.reason}；降级规则：${g.fallbackRule}${g.searchNotes && g.searchNotes.length > 0 ? `；检索说明：${g.searchNotes.join("；")}` : ""}`,
        ref: `${crop ? `${crop}/` : "shared/"}${spec.path} v${meta.version}（缺口声明）`,
        library,
        partition: `gap:${partition}:${spec.path}`,
        layer: spec.layer,
        ...(crop ? { crop } : {}),
        versionDate: meta.versionDate,
      });
    }
  }
}

function pushCropRows(
  partitions: V2Partitions,
  crop: Crop,
  entities: KbEntity[],
  pushRow: (p: Partial<FtsRow> & Pick<FtsRow, "id" | "title" | "text" | "ref" | "library" | "partition" | "layer">) => void,
): KbLexiconEntry[] {
  const lexicon: KbLexiconEntry[] = [];
  const read = <T,>(name: string, schema: ZodType<T>): T => typedFile(partitions, crop, name, schema);
  const packRow = (p: Partial<FtsRow> & Pick<FtsRow, "id" | "title" | "text" | "ref" | "partition" | "layer">) =>
    pushRow({ ...p, library: "pack", crop });

  // 先读剂量与登记，按真实命中记录实算 doseAvailable。
  const doses = read("l3-doses.json", dosesFileSchema);
  const registrations = read("l3-registrations.json", registrationsFileSchema);
  const entitiesFile = read("entities.json", entitiesFileSchema);
  const textHitsEntity = (targetText: string, entity: { name: string; aliases: string[] }): boolean => {
    const terms = [entity.name, ...entity.aliases].filter((t) => t.trim().length >= 2);
    return terms.some((t) => targetText.includes(t) || (targetText.length >= 2 && t.includes(targetText)));
  };
  const matchedEntityIdsForTarget = (targetText: string, explicit?: string[]): string => {
    const ids = new Set<string>(explicit ?? []);
    for (const e of entitiesFile.entries) {
      if (textHitsEntity(targetText, e)) ids.add(e.id);
    }
    return joinEntityIds([...ids]);
  };

  const hasDoseEvidence = (entity: { id: string; name: string; aliases: string[] }): boolean => {
    for (const d of doses.entries) {
      if (d.targetEntityIds && d.targetEntityIds.length > 0) {
        if (d.targetEntityIds.includes(entity.id)) return true;
      } else if (textHitsEntity(d.target, entity)) {
        return true;
      }
    }
    for (const r of registrations.entries) {
      if (!r.dosage) continue;
      if (textHitsEntity(r.target, entity)) return true;
    }
    return false;
  };
  for (const e of entitiesFile.entries) {
    const citations = e.citations.map((c) => ({ title: c.title, ref: c.ref, ...(c.authority ? { authority: c.authority } : {}) }));
    const features = e.atomicFeatures.map((f) => `${f.polarity === "absent" ? "无" : ""}${f.term}${f.note ? `（${f.note}）` : ""}`).join("；");
    const negatives = e.negativeExamples.map((n) => `${n.name}：${n.reason}`).join("；");
    // 新 schema 已把 differentials 移出实体卡（归 L2）：以原子特征 + 负例作为鉴别摘要，不编造内容。
    const differentials = [`原子特征：${features}`, negatives ? `负例：${negatives}` : ""].filter(Boolean).join("。");
    const doseAvailable = hasDoseEvidence(e);
    entities.push({
      id: e.id,
      name: e.name,
      aliases: e.aliases.slice(),
      type: e.type,
      crop,
      symptoms: e.symptoms,
      conditions: e.conditions,
      differentials,
      citations,
      gaps: e.gaps.slice(),
      doseAvailable,
    });
    for (const alias of e.aliases) lexicon.push({ surface: alias, target: e.name });
    packRow({
      id: `entity:${crop}:${e.id}`,
      title: `${e.name}${e.aliases.length > 0 ? `（${e.aliases.join("、")}）` : ""}`,
      text: [
        `名称：${e.name}`,
        e.aliases.length > 0 ? `别名/部位词：${e.aliases.join("、")}` : "",
        e.pathogenOrTaxon ? `病原/分类：${e.pathogenOrTaxon}` : "",
        `症状：${e.symptoms}`,
        `发生条件：${e.conditions}`,
        `鉴别特征：${features}`,
        negatives ? `负例：${negatives}` : "",
        `剂量依据状态：doseAvailable=${doseAvailable}（${doseAvailable ? "库内有对应剂量或登记标签记录，仍须核对证号/剂量区间" : "库内暂无对应剂量/登记标签记录，只出诊断结论，不出具体剂量"}）`,
        e.gaps.length > 0 ? `已知缺口：${e.gaps.join("；")}` : "",
        e.citations.map((c) => `出处：${c.title}（${c.ref}）`).join("\n"),
      ]
        .filter(Boolean)
        .join("\n"),
      ref: firstCitationRef(e),
      partition: `entity:${crop}`,
      layer: "entities",
      entity: e.id,
      entityId: e.id,
      versionDate: entitiesFile.versionDate,
    });
  }

  // L0 入口词表
  const entityNamesForRefs = new Map(entitiesFile.entries.map((e) => [e.id, e.name]));
  const l0 = read("l0-lexicon.json", l0FileSchema);
  for (const [i, entry] of l0.entries.entries()) {
    const ids = entry.mapsToEntityIds ?? [];
    if (entry.kind === "别名" || entry.kind === "土话" || entry.kind === "错误说法") {
      for (const id of ids) {
        const target = entityNamesForRefs.get(id);
        if (target) lexicon.push({ surface: entry.surface, kind: entry.kind, target });
      }
    }
    const maps = ids.map((id) => `${entityNamesForRefs.get(id) ?? id}（${id}）`).join("、") || (entry.mapsToStage ?? "");
    packRow({
      id: `l0:${crop}:${entry.id ?? i}`,
      title: `入口词：${entry.surface}`,
      text: `口语/症状「${entry.surface}」（${entry.kind}）→ 指向${ids.length > 0 ? "实体" : "生育期"} ${maps}。${entry.note}（出处：${firstCitationRef(entry)}）`,
      ref: firstCitationRef(entry),
      partition: `l0:${crop}`,
      layer: "L0",
      entityId: joinEntityIds(ids),
      versionDate: l0.versionDate,
    });
  }

  // L1 非病害排除层
  const l1 = read("l1-non-disease.json", l1FileSchema);
  for (const entry of l1.entries) {
    packRow({
      id: `l1:${crop}:${entry.id}`,
      title: `非病害排除：${entry.name}`,
      text: recordText(entry),
      ref: firstCitationRef(entry),
      partition: `l1:${crop}`,
      layer: "L1",
      entityId: joinEntityIds(entry.relatedEntityIds ?? []),
      versionDate: l1.versionDate,
    });
  }

  // L2 成对/成组鉴别
  const l2 = read("l2-differentials.json", l2FileSchema);
  const entityOf = new Map(entitiesFile.entries.map((e) => [e.id, e]));
  for (const entry of l2.entries) {
    const entityNames = entry.entityIds.map((id) => entityOf.get(id)?.name ?? id);
    // 别名一并写入：用户查「褐飞虱/白背飞虱/灰飞虱」也要能命中「稻飞虱 / 稻叶蝉」这对鉴别
    const aliasBits = entry.entityIds
      .map((id) => {
        const e = entityOf.get(id);
        return e && e.aliases.length > 0 ? `${e.name}别名：${e.aliases.join("、")}` : "";
      })
      .filter(Boolean)
      .join("；");
    packRow({
      id: `l2:${crop}:${entry.id}`,
      title: `鉴别：${entityNames.join(" / ")}`,
      text: `对象：${entityNames.join("、")}（${entry.entityIds.join("、")}）${aliasBits ? `；${aliasBits}` : ""}。${recordText({ 特征: entry.features, 判定: entry.decisionNote })}（出处：${firstCitationRef(entry)}）`,
      ref: firstCitationRef(entry),
      partition: `l2:${crop}`,
      layer: "L2",
      entityId: joinEntityIds(entry.entityIds),
      versionDate: l2.versionDate,
    });
  }

  // L3 八张表（逐条：文本取记录全字段，结构化列按表提取）
  const thresholds = read("l3-thresholds.json", thresholdsFileSchema);
  for (const entry of thresholds.entries) {
    packRow({
      id: `l3:${crop}:thresholds:${entry.id}`,
      title: `防治阈值：${entry.indicator} ${entry.comparator} ${entry.value}${entry.unit}（${entry.region}·${entry.stage}）`,
      text: recordText(entry),
      ref: firstCitationRef(entry),
      partition: `l3-thresholds:${crop}`,
      layer: "L3",
      entityId: entry.entityId,
      versionDate: thresholds.versionDate,
    });
  }
  for (const entry of doses.entries) {
    const doseRange = `${entry.dosage.value}${entry.dosage.valueMax !== undefined && entry.dosage.valueMax !== entry.dosage.value ? `~${entry.dosage.valueMax}` : ""}`;
    packRow({
      id: `l3:${crop}:doses:${entry.id}`,
      title: `剂量：${entry.activeIngredient}${entry.content}${entry.formulation}（${doseRange}${entry.dosage.unit}）`,
      text: recordText(entry),
      ref: firstCitationRef(entry),
      partition: `l3-doses:${crop}`,
      layer: "L3",
      entityId: entry.targetEntityIds?.length ? joinEntityIds(entry.targetEntityIds) : matchedEntityIdsForTarget(entry.target),
      activeIngredient: entry.activeIngredient,
      versionDate: doses.versionDate,
    });
  }
  const mrl = read("l3-mrl.json", mrlFileSchema);
  for (const entry of mrl.entries) {
    packRow({
      id: `l3:${crop}:mrl:${entry.id}`,
      title: `MRL：${entry.pesticide} 在 ${entry.foodCategory} 限量 ${entry.limit.value}${entry.limit.unit}`,
      text: `本行为 GB 2763 最大残留限量（非用药剂量，严禁当作施药用量或稀释倍数）。${recordText(entry)}`,
      ref: firstCitationRef(entry),
      partition: `l3-mrl:${crop}`,
      layer: "L3",
      activeIngredient: entry.pesticide,
      foodCategory: entry.foodCategory,
      versionDate: mrl.versionDate,
    });
  }
  const resistance = read("l3-resistance.json", resistanceFileSchema);
  for (const entry of resistance.entries) {
    packRow({
      id: `l3:${crop}:resistance:${entry.id}`,
      title: `抗性：${entry.pesticide}（${entry.region} ${entry.monitorYear}）结论 ${entry.conclusion}`,
      text: recordText(entry),
      ref: firstCitationRef(entry),
      partition: `l3-resistance:${crop}`,
      layer: "L3",
      entityId: entry.entityId,
      activeIngredient: entry.pesticide,
      versionDate: resistance.versionDate,
    });
  }
  for (const entry of registrations.entries) {
    const doseRange = entry.dosage
      ? `${entry.dosage.value}${entry.dosage.valueMax !== undefined && entry.dosage.valueMax !== entry.dosage.value ? `~${entry.dosage.valueMax}` : ""}${entry.dosage.unit}`
      : "";
    packRow({
      id: `l3:${crop}:registrations:${entry.id}`,
      title: `登记：${entry.registrationNo} ${entry.activeIngredient}${entry.content}${entry.formulation}→${entry.target}${doseRange ? `（${doseRange}）` : ""}`,
      text: recordText(entry),
      ref: firstCitationRef(entry),
      partition: `l3-registrations:${crop}`,
      layer: "L3",
      entityId: matchedEntityIdsForTarget(entry.target),
      activeIngredient: entry.activeIngredient,
      registrationNumber: entry.registrationNo,
      versionDate: registrations.versionDate,
    });
  }
  const neighborhood = read("l3-neighborhood.json", neighborhoodFileSchema);
  for (const entry of neighborhood.entries) {
    packRow({
      id: `l3:${crop}:neighborhood:${entry.id}`,
      title: `邻域约束：${entry.scene}（${entry.constraintLevel}）`,
      text: recordText(entry),
      ref: firstCitationRef(entry),
      partition: `l3-neighborhood:${crop}`,
      layer: "L3",
      versionDate: neighborhood.versionDate,
    });
  }
  // L4 生育期与窗口
  const recRaw = partitions.packs[crop]["l3-recommendations.json"];
  if (recRaw !== undefined) {
    const recs = recommendationsFileSchema.parse(recRaw);
    for (const entry of recs.entries) {
      for (const ai of entry.activeIngredients) {
        packRow({
          id: `l3:${crop}:rec:${entry.id}:${ai}`,
          title: `推荐通用名药剂（方案推荐，非剂量）：${ai} → ${entry.target}`,
          text: `方案推荐通用名：${ai}（该靶标推荐清单：${entry.activeIngredients.join("、")}）。防治对象：${entry.target}；适用时期/窗口：${entry.stageOrWindow}；地区口径：${entry.region}；方案年份：${entry.schemeYear}。${entry.applicationNote}。注意：本条为方案推荐通用名，不含具体用量与PHI，具体剂量和安全间隔期必须另查 l3-doses/l3-registrations 或核对登记标签（出处：${firstCitationRef(entry)}）`,
          ref: firstCitationRef(entry),
          partition: `l3-recommendations:${crop}`,
          layer: "L3",
          entityId: entry.entityId,
          activeIngredient: ai,
          versionDate: recs.versionDate,
        });
      }
    }
  }

  const l4 = read("l4-phenology.json", l4FileSchema);
  for (const entry of l4.entries) {
    const windows = entry.controlWindows
      .map((w) => {
        const name = w.target ?? (w.targetEntityId ? entityNamesForRefs.get(w.targetEntityId) ?? "" : "");
        const stage = `${w.startStage ?? ""}${w.endStage && w.endStage !== w.startStage ? `–${w.endStage}` : ""}`;
        return `${name}${name ? "，" : ""}${stage}：${w.note ?? ""}`;
      })
      .join("；");
    packRow({
      id: `l4:${crop}:${entry.id}`,
      title: `生育期：${entry.stage}`,
      text: `${recordText(entry)}${windows ? `；防治窗口汇总：${windows}` : ""}`,
      ref: firstCitationRef(entry),
      partition: `l4:${crop}`,
      layer: "L4",
      entityId: joinEntityIds(entry.controlWindows.map((w) => w.targetEntityId)),
      versionDate: l4.versionDate,
    });
  }
  return lexicon;
}

/** seedVersion（v2）：shared + 三作物全部已读文件（含各 manifest）canonical JSON 的 sha256。 */
function computeV2Version(partitions: V2Partitions): string {
  return createHash("sha256")
    .update("v2:")
    .update(canonicalStringify({ shared: partitions.shared, ...partitions.packs }), "utf8")
    .digest("hex")
    .slice(0, 16);
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

function loadSnapshot(knowledgeDir: string): Snapshot {
  if (!hasNewLayout(knowledgeDir)) {
    throw new KnowledgeSchemaError([
      {
        file: "manifest.json",
        path: "$",
        message: "官方知识库缺少新布局 manifest（shared/ 或作物分区未启用）；不再支持根目录旧 rice-*.json。",
        code: "missing-file",
      },
    ]);
  }
  return loadV2(knowledgeDir);
}

/** 实体查询：两参 (crop, id) 为新契约；单参 (id) 仅迁移期兼容，按 rice 解析。 */
function makeEntityLookup(snapshot: Snapshot): OfficialKb["entityById"] {
  function lookup(crop: Crop, id: string): KbEntity | null;
  function lookup(id: string): KbEntity | null;
  function lookup(cropOrId: Crop | string, maybeId?: string): KbEntity | null {
    const crop = maybeId === undefined ? "rice" : compatCrop(cropOrId as Crop | undefined);
    const id = maybeId === undefined ? (cropOrId as string) : maybeId;
    return snapshot.entities.find((e) => e.crop === crop && e.id === id) ?? null;
  }
  return lookup;
}

export function initOfficialKb(knowledgeDir: string, database: Db): OfficialKb {
  const snapshot = loadSnapshot(knowledgeDir);

  const api: OfficialKb = {
    entities: (crop) => snapshot.entities.filter((e) => e.crop === compatCrop(crop)),
    entityById: makeEntityLookup(snapshot),
    search: (p) => searchInternal(database, snapshot, p),
    banlist: () => ({
      entries: snapshot.ban.entries,
      effectiveFrom: snapshot.ban.effectiveFrom,
      source: snapshot.ban.source,
      sourceUrl: snapshot.ban.sourceUrl,
    }),
    lexicon: () => snapshot.lexicon,
    checkRedline: (substances, cropLabel, at) => ({
      crop: cropLabel,
      effectiveFrom: snapshot.ban.effectiveFrom,
      source: snapshot.ban.source,
      // 数据版本用名录文件版本（ban.versionDate），seedVersion 是构建哈希而非日期
      versionDate: snapshot.ban.versionDate,
      judgements: substances.map((s) => {
        const j = judgeL1(snapshot.banIndex, s, cropLabel, at ?? new Date());
        return {
          substance: s,
          normalized: j.substance,
          verdict: j.verdict,
          reason: j.reason,
          ...(j.matched
            ? {
                matched: {
                  substance: j.matched.substance,
                  prohibitedScope: j.matched.prohibitedScope,
                  kind: j.matched.kind,
                  effectiveFrom: j.matched.effectiveFrom,
                  source: j.matched.source,
                },
              }
            : {}),
        };
      }),
    }),
    seedVersion: () => snapshot.version,
  };
  rebuildFts(database, snapshot);
  return api;
}

/** 重建 FTS：seedVersion 未变且表非空时跳过（表被清空但 kv 保留时仍重建，避免静默无结果）。 */
function rebuildFts(database: Db, snapshot: Snapshot): void {
  const seed = `${snapshot.source}:${snapshot.version}`;
  if (getKv(database, "kb_official_seed_version") === seed) {
    const n = (database.raw.prepare("SELECT COUNT(*) AS n FROM kb_official_fts").get() as { n: number }).n;
    if (n > 0) return;
  }
  database.raw.prepare("DELETE FROM kb_official_fts").run();
  const insert = database.raw.prepare(
    `INSERT INTO kb_official_fts (${FTS_COLUMNS.map(([, col]) => col).join(", ")}) VALUES (${FTS_COLUMNS.map(() => "?").join(", ")})`,
  );
  for (const r of snapshot.rows) {
    insert.run(...FTS_COLUMNS.map(([key]) => r[key]));
  }
  setKv(database, "kb_official_seed_version", seed);
}

// ---------------------------------------------------------------------------
// 检索：FTS5 trigram 多词 OR 起步；短词/无命中回退 LIKE（长词优先）；结构化键直接按列精确过滤
// ---------------------------------------------------------------------------

type SearchRow = {
  id: string;
  title: string;
  text: string;
  ref: string;
  library: string;
  partition: string;
  version_date: string;
  entity: string;
  crop: string;
  layer: string;
  entity_id: string;
  active_ingredient: string;
  registration_number: string;
  food_category: string;
  score?: number;
};

/**
 * 知识库检索词构造（官方库）：
 * - trigram FTS 只索引 ≥3 字，2 字植保词（缺钾/赤枯/飞虱/叶瘟/条锈…）会被全部丢弃；
 *   这里改为在 SQL 侧对 title/text 做 LIKE 打分检索：全部词 AND 优先，命中不足再 OR 兜底按匹配度排序。
 * - 「鉴别/症状/防治/剂量」这类泛词只用于排序加权，不作为限定词（否则会召回所有同类行）。
 */
function splitQueryTerms(query: string): string[] {
  return query
    .replace(/["'`]/g, " ")
    .split(/[\s,，、;；]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** 领域泛词：查询里出现时只降权，不参与“必须命中”的限定（仍有其它实义词时）。 */
const GENERIC_TERM_LIST = [
  "鉴别",
  "鉴别要点",
  "区分",
  "区别",
  "诊断",
  "识别",
  "症状",
  "防治",
  "防治要点",
  "防治时机",
  "施药时机",
  "施药",
  "施药方式",
  "用药",
  "药剂",
  "治疗",
  "方法",
  "要点",
  "措施",
  "标准",
  "剂量",
  "用量",
  "登记",
  "登记标签",
  "标签",
  "安全间隔期",
  "推荐",
  "推荐药剂",
  "通用名",
  "防治指标",
  "防治阈值",
  "阈值",
  "指标",
  "红线",
  "红线判定",
  "禁限用",
  "名录",
  "状态",
  "监测",
  "轮换",
  "抗性",
  "抗药性",
  "抗性鉴定",
  "鉴定",
  "部位",
  "种子处理",
  "拌种",
  "喷雾",
  "点喷",
  "处置",
] as const;
const GENERIC_TERMS: Record<string, true> = Object.fromEntries(GENERIC_TERM_LIST.map((t) => [t, true]));

/**
 * 把查询词分成「实义词」与「泛词」：实义词优先 AND，泛词只加权；
 * 全是泛词时退回原词表（仍能按泛词检索条目）。
 */
function selectSearchTerms(terms: string[]): { distinctive: string[]; weighted: string[] } {
  const distinctive = terms.filter((t) => GENERIC_TERMS[t] !== true);
  return { distinctive: distinctive.length > 0 ? distinctive : [...terms], weighted: terms };
}

/**
 * 词项检索（替代 trigram MATCH 主路径）：中文植保词多为 2 字，trigram 索引不到；
 * 这里用 LIKE 对 title/text 匹配 + 句内词项打分，实义词全命中优先、再按密度排序。
 * 结构化过滤（library/crop/layer/entityId/activeIngredient…）仍由调用方拼好的 filter 承担。
 */
function searchByTerms(database: Db, filter: string, args: Array<string | number>, terms: string[], limit: number): SearchRow[] {
  const { distinctive, weighted } = selectSearchTerms(terms);
  const esc = (t: string): string => t.replace(/[\\%_]/g, "\\$&");
  const unique = [...new Set(distinctive)];
  const matchTerms = (list: string[], join: "AND" | "OR", cap: number): SearchRow[] => {
    const clauses: string[] = [];
    const params: Array<string | number> = [...args];
    for (const term of list) {
      const like = `%${esc(term)}%`;
      clauses.push(`(title LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\')`);
      params.push(like, like);
    }
    const sql = `SELECT ${SELECT_COLS} FROM kb_official_fts WHERE ${filter} AND (${clauses.join(` ${join} `)}) LIMIT ?`;
    return database.raw.prepare(sql).all(...params, cap) as SearchRow[];
  };

  // 实义词全命中优先 → 实义词任一命中；实义词一个都不中说明该层确实没有对应条目，
  // 返回空集（不拿「鉴别/防治/剂量」等泛词去凑无关结果）。
  let candidates = unique.length > 1 ? matchTerms(unique, "AND", 400) : [];
  if (candidates.length === 0) candidates = matchTerms(unique, "OR", 400);
  if (candidates.length === 0) {
    // 该层没有对应条目时回退到本层的数据缺口声明（让模型知道「官方无此条」而不是静默 0 命中）
    // FTS5 的 LIKE 对 UNINDEXED 列会静默返回 0 行，用 substr 规避优化器下推。
    return (database.raw
      .prepare(`SELECT ${SELECT_COLS} FROM kb_official_fts WHERE ${filter} AND substr(id, 1, 4) = 'gap:' ORDER BY id LIMIT ?`)
      .all(...args, limit) as SearchRow[]);
  }

  const scored = candidates.map((r) => {
    const title = r.title;
    const text = r.text;
    let score = 0;
    let matched = 0;
    for (const t of unique) {
      const inTitle = title.includes(t);
      const inText = text.includes(t);
      if (inTitle || inText) matched += 1;
      if (inTitle) score += 8;
      if (inText) score += 3;
    }
    const coverage = matched / unique.length;
    score *= 0.35 + coverage;
    for (const t of weighted) {
      if (unique.includes(t)) continue;
      if (title.includes(t)) score += 1.2;
      else if (text.includes(t)) score += 0.5;
    }
    // 密度：同样命中数下，短文本（专条）优于大字表/区域汇总
    const density = 1 / Math.log2(text.length / 120 + 2);
    score *= density;
    // 口径汇总条目（区域差异/防灾时序/总表）降权，避免压过具体生育期/病种条目
    if (/区域差异|防灾时序|总表|目录/.test(title)) score *= 0.55;
    return { row: r, score };
  });
  scored.sort((a, b) => b.score - a.score || a.row.id.localeCompare(b.row.id));
  return scored.slice(0, limit).map((s) => ({ ...s.row, score: s.score }));
}

function searchInternal(database: Db, snapshot: Snapshot, p: OfficialKbSearchRequest): KbSearchResultLike[] {
  const limit = Math.min(Math.max(p.limit ?? 5, 1), 20);

  const where: string[] = ["library = ?"];
  const args: Array<string | number> = [p.library];
  if (p.library === "pack") {
    // pack 查询强制限定作物分区：防止 rice 会话读到 wheat/maize 证据（v2 每行都有 crop）。
    where.push("crop = ?");
    args.push(compatCrop(p.crop));
  }
  if (p.layer) {
    where.push("layer = ?");
    args.push(p.layer);
  }
  if (p.entityId?.trim()) {
    // entity_id 列可存多值（逗号分隔）；以 `,id,` 子串匹配任意成员。
    where.push("(',' || entity_id || ',') LIKE ? ESCAPE '\\'");
    args.push(`%,${p.entityId.trim().replace(/[\\%_]/g, "\\$&")},%`);
  }
  let aiNames: string[] = [];
  if (p.activeIngredient?.trim()) {
    // 药名归一化：剥离含量/剂型 + 别名映射标准名，原始名、标准名与已知别名一并精确匹配。
    const raw = p.activeIngredient.trim();
    const norm = normalizeSubstance(raw, snapshot.aliasMapObj);
    const names = new Set<string>([raw]);
    if (norm) names.add(norm);
    const directAlias = snapshot.aliasMap[raw] ?? snapshot.aliasMap[norm];
    if (directAlias) names.add(directAlias);
    for (const [alias, target] of Object.entries(snapshot.aliasMap)) {
      if (target === norm || target === raw) names.add(alias);
    }
    aiNames = [...names];
    // active_ingredient 可能是逗号分隔的多名（名录条目含括号别名）；用首尾定界做成员匹配。
    where.push(`(${aiNames.map(() => "(',' || active_ingredient || ',') LIKE ? ESCAPE '\\'").join(" OR ")})`);
    for (const n of aiNames) args.push(`%,${n.replace(/[\\%_]/g, "\\$&")},%`);
  }
  if (p.registrationNumber?.trim()) {
    where.push("registration_number = ? COLLATE NOCASE");
    args.push(p.registrationNumber.trim());
  }
  if (p.foodCategory?.trim()) {
    // GB 2763 §1 + 附录A：食品类别继承（麦类含小麦、稻类含稻谷、旱粮类含玉米/鲜食玉米），
    // 但同农药有该食品专行时专行优先（"有特别规定的除外"）；排除行（如 麦类(小麦除外)）不入库。
    const fc = p.foodCategory.trim();
    const inherited: Record<string, string> = { 小麦: "麦类", 稻谷: "稻类", 玉米: "旱粮类", 鲜食玉米: "旱粮类" };
    const parent = inherited[fc];
    if (parent) {
      where.push(
        "(food_category = ? COLLATE NOCASE OR (food_category = ? COLLATE NOCASE AND NOT EXISTS (SELECT 1 FROM kb_official_fts f2 WHERE f2.library = kb_official_fts.library AND f2.crop = kb_official_fts.crop AND f2.partition = kb_official_fts.partition AND f2.active_ingredient = kb_official_fts.active_ingredient AND f2.food_category = ? COLLATE NOCASE)))",
      );
      args.push(fc, parent, fc);
    } else {
      where.push("food_category = ? COLLATE NOCASE");
      args.push(fc);
    }
  }
  const filter = where.join(" AND ");

  const terms = p.query ? splitQueryTerms(p.query) : [];
  let rows: SearchRow[] = [];
  if (terms.length > 0) {
    rows = searchByTerms(database, filter, args, terms, limit);
  } else {
    // 纯结构化查询（无 query，或仅空 query + 结构化键）
    rows = database.raw
      .prepare(`SELECT ${SELECT_COLS} FROM kb_official_fts WHERE ${filter} ORDER BY id LIMIT ?`)
      .all(...args, limit) as SearchRow[];
  }
  const inheritedLabels: Record<string, string> = { 麦类: "小麦", 稻类: "稻谷", 旱粮类: "玉米/鲜食玉米" };
  const mapped = rows.map((r) => ({
    id: r.id,
    title: r.title,
    snippet:
      r.partition.startsWith("l3-mrl:") && inheritedLabels[r.food_category]
        ? `【类别继承行：食品类别「${r.food_category}」适用于${inheritedLabels[r.food_category]}（该农药无对应食品专行时适用，GB 2763 §1）】${r.text.slice(0, 660)}`
        : r.text.slice(0, 700),
    library: r.library as KbSearchResultLike["library"],
    ref: r.ref,
    score: r.score,
    versionDate: r.version_date || undefined,
    crop: (r.crop || undefined) as KbSearchResultLike["crop"],
    layer: (r.layer || undefined) as KbSearchResultLike["layer"],
  }));

  const extra: KbSearchResultLike[] = [];

  // 红线优先：按 activeIngredient 查询时，无论四态中的哪一种都前置红线判定卡（四态均给出结论，不再静默漏掉 NOT_LISTED）。
  // layer 枚举里没有 "shared"（共享分区由 library:"shared" 表达），所以共享库查询等价于旧语义的 layer==="shared"。
  if (p.activeIngredient?.trim() && (!p.layer || p.layer === "L3" || (p.library === "shared" && !p.layer))) {
    const cropLabel = p.library === "pack" ? CROP_LABELS[compatCrop(p.crop)] : (p.cropContext ?? "水稻");
    const j = judgeL1(snapshot.banIndex, p.activeIngredient.trim(), cropLabel);
    extra.unshift({
      id: `redline:l1:${p.activeIngredient.trim()}`,
      title: `红线判定（L1）：${p.activeIngredient.trim()} → ${j.verdict}`,
      snippet: `L1 禁限用判定结论：${j.verdict}。${j.reason}。判定四态说明：PROHIBITED=禁用/限用范围命中；RESTRICTED_OTHER=在限用名录但范围不含该作物（仍需核对标签）；NOT_LISTED=不在现行名录（不等于允许：仍须核对登记标签）；UNKNOWN_SUBSTANCE=药名无法归一，必须显式降级。名录生效 ${snapshot.ban.effectiveFrom}，来源 ${snapshot.ban.source}。`,
      library: p.library === "pack" ? ("pack" as KbSearchResultLike["library"]) : ("shared" as KbSearchResultLike["library"]),
      ref: j.matched?.source ?? `禁限用农药名录 生效 ${snapshot.ban.effectiveFrom}`,
      versionDate: snapshot.ban.effectiveFrom,
      crop: p.library === "pack" ? compatCrop(p.crop) : undefined,
      layer: p.library === "pack" ? "L3" : "shared",
    });
  }

  // 空剂量降级联动：pack 查剂量或按有效成分检索时，若该作物剂量/登记表确实无对应记录，
  // 在结果中附带 l3-doses / l3-registrations 的缺口卡，避免模型只拿到 MRL 就把残留限量当用药剂量。
  const asksDose = Boolean(p.activeIngredient?.trim()) || Boolean(p.query && /剂量|用量|打药|配药|施药量/.test(p.query));
  if (p.library === "pack" && asksDose && (!p.layer || p.layer === "L3")) {
    const cropCode = compatCrop(p.crop);
    let dbDoseCount = 0;
    if (aiNames.length > 0) {
      dbDoseCount = (
        database.raw
          .prepare(
            `SELECT COUNT(*) AS n FROM kb_official_fts WHERE library='pack' AND crop=? AND (partition=? OR partition=?) AND (${aiNames.map(() => "(',' || active_ingredient || ',') LIKE ? ESCAPE '\\'").join(" OR ")})`,
          )
          .get(cropCode, `l3-doses:${cropCode}`, `l3-registrations:${cropCode}`, ...aiNames.map((n) => `%,${n.replace(/[\\%_]/g, "\\$&")},%`)) as { n: number }
      ).n;
    }
    if (aiNames.length === 0 || dbDoseCount === 0) {
      // FTS5 的 LIKE 对 UNINDEXED 列（id）静默返回 0 行：改用 substr 前缀判断，取该作物剂量缺口声明。
      const gapPrefix = `gap:${cropCode}:l3-doses.json:`;
      const gaps = database.raw
        .prepare(`SELECT ${SELECT_COLS} FROM kb_official_fts WHERE substr(id, 1, ?) = ? ORDER BY id LIMIT 1`)
        .all(gapPrefix.length, gapPrefix) as SearchRow[];
      const g = gaps[0];
      const hasMrlHit = mapped.some((m) => m.id.startsWith(`l3:${cropCode}:mrl:`));
      const mrlWarn = hasMrlHit
        ? "【重要】本次返回结果中的 MRL 仅为食品最大残留限量（mg/kg），绝不能当作用药剂量或稀释倍数；方案推荐通用名清单也不含剂量。"
        : "";
      if (g) {
        extra.push({
          id: `gap-notice:${cropCode}:dose-missing`,
          title: `剂量缺口提示（${cropCode}）：该药无 l3-doses / l3-registrations 命中`,
          snippet: `${mrlWarn}${g.text.slice(0, 560)}`,
          library: "pack",
          ref: g.ref,
          versionDate: g.version_date || undefined,
          crop: cropCode,
          layer: "L3",
        });
      } else {
        extra.push({
          id: `gap-notice:${cropCode}:dose-missing`,
          title: `剂量缺口提示（${cropCode}）：该药无 l3-doses / l3-registrations 命中`,
          snippet: `${mrlWarn}未检索到该有效成分在 l3-doses（标准剂量）或 l3-registrations（登记标签剂量）中的对应记录；请核对农药登记标签或补充标准来源，不得用 MRL 或推荐通用名清单代替剂量。`,
          library: "pack",
          ref: `${cropCode}/l3-doses.json（缺口提示）`,
          crop: cropCode,
          layer: "L3",
        });
      }
    }
  }

  if (extra.length > 0) {
    const all = [...extra, ...mapped];
    const seen = new Set<string>();
    const dedup: typeof all = [];
    for (const item of all) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      dedup.push(item);
    }
    return dedup.slice(0, limit);
  }
  return mapped;
}
