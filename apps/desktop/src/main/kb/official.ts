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
import { createHash } from "node:crypto";
import { CROP_LABELS, KB_CROPS as CROPS, type OfficialKbSearchRequest } from "@agri/domain";
import type { Db, KbSearchResultLike, RedlineCheckResult } from "./types.js";
import { getKv, inTx, setKv } from "../db.js";
import {
  readKnowledgeDir,
  OPTIONAL_PACK_FILE_SPECS,
  OPTIONAL_SHARED_FILE_SPECS,
  PACK_FILE_SPECS,
  SHARED_FILE_SPECS,
  canonicalStringify,
  type BanlistFile,
  type Crop,
  type Layer,
  type Gap,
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
  entities: KbEntity[];
  ban: BanlistSummary;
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

type V2Partitions = ReturnType<typeof readKnowledgeDir>;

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

function loadSnapshot(knowledgeDir: string): Snapshot {
  const partitions = readKnowledgeDir(knowledgeDir);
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
  const sharedManifest = partitions.manifest;
  const ban = partitions.shared["banlist.json"];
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
  const legalFile = partitions.shared["legal-prohibitions.json"];
  for (const entry of [...(ban.legalProhibitions ?? []), ...(legalFile?.entries ?? [])]) {
    const lp = {
      ...entry,
      title: `${entry.law} ${entry.article}`,
      effectiveFrom: entry.effectiveFrom ?? banSummary.effectiveFrom,
      ref: firstCitationRef(entry),
    };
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
  const aliases = partitions.shared["pesticide-aliases.json"];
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
  const irac = partitions.shared["irac-frac.json"];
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
  const authority = partitions.shared["authority-sources.json"];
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
    entities,
    ban: banSummary,
    version: computeV2Version(partitions),
    rows,
    aliasMap: aliases.aliases,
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
  files: Record<string, { version: string; versionDate: string; gaps: Gap[] }>,
  specs: ReadonlyArray<{ readonly path: string; readonly layer: Layer }>,
): void {
  const partition = crop ?? "shared";
  for (const spec of specs) {
    const meta = files[spec.path];
    if (!meta) continue;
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
  const files = partitions.packs[crop];
  const packRow = (p: Partial<FtsRow> & Pick<FtsRow, "id" | "title" | "text" | "ref" | "partition" | "layer">) =>
    pushRow({ ...p, library: "pack", crop });

  // 先读剂量与登记，按真实命中记录实算 doseAvailable。
  const doses = files["l3-doses.json"];
  const registrations = files["l3-registrations.json"];
  const entitiesFile = files["entities.json"];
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
  const l0 = files["l0-lexicon.json"];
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
  const l1 = files["l1-non-disease.json"];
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
  const l2 = files["l2-differentials.json"];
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
  const thresholds = files["l3-thresholds.json"];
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
  const mrl = files["l3-mrl.json"];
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
  const resistance = files["l3-resistance.json"];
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
  const neighborhood = files["l3-neighborhood.json"];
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
  const recs = files["l3-recommendations.json"];
  if (recs) {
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

  const l4 = files["l4-phenology.json"];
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
    .update(canonicalStringify(partitions.raw), "utf8")
    .digest("hex")
    .slice(0, 16);
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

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
  const index = buildSearchIndex(snapshot.rows);

  const api: OfficialKb = {
    entities: (crop) => snapshot.entities.filter((e) => e.crop === compatCrop(crop)),
    entityById: makeEntityLookup(snapshot),
    search: (p) => searchInternal(index, snapshot, p),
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

/** 独立 FTS 缓存与版本号一起提交。旧版本中途退出留下的半张表也需重建。 */
function rebuildFts(database: Db, snapshot: Snapshot): void {
  const seed = "v2:" + snapshot.version;
  if (getKv(database, "kb_official_seed_version") === seed) {
    const count = database.raw.prepare("SELECT COUNT(*) AS n FROM kb_official_fts").get();
    if (count?.n === snapshot.rows.length) return;
  }
  inTx(database, () => {
    database.raw.exec("DELETE FROM kb_official_fts");
    const columns = FTS_COLUMNS.map(([, col]) => col).join(", ");
    const values = FTS_COLUMNS.map(() => "?").join(", ");
    const insert = database.raw.prepare(`INSERT INTO kb_official_fts (${columns}) VALUES (${values})`);
    for (const row of snapshot.rows) insert.run(...FTS_COLUMNS.map(([key]) => row[key]));
    setKv(database, "kb_official_seed_version", seed);
  });
}

// 与 SQLite LIKE / NOCASE 一致，只折叠 ASCII；打分仍使用原始大小写。
const fold = (s: string) => s.replace(/[A-Z]+/g, (part) => part.toLowerCase());
const parentCategory = new Map([["小麦", "麦类"], ["稻谷", "稻类"], ["玉米", "旱粮类"], ["鲜食玉米", "旱粮类"]]);

interface IndexedRow {
  row: FtsRow;
  title: string;
  text: string;
  entities: string;
  ingredients: string;
}

/** 二字倒排仅作候选集，长词仍逐字比对。按原行序加入，同一行多次出现只记一次。 */
function indexPairs(rows: IndexedRow[]) {
  const pairs = new Map<string, IndexedRow[]>();
  for (const row of rows) {
    for (const field of [row.title, row.text]) {
      for (let i = 1; i < field.length; i++) {
        const pair = field.slice(i - 1, i + 1);
        const list = pairs.get(pair);
        if (!list) pairs.set(pair, [row]);
        else if (list.at(-1) !== row) list.push(row);
      }
    }
  }
  return pairs;
}

/** 按会话可见分区和层预分组，保持原始写入次序。专行优先在同一作物的 MRL 表内求值。 */
function buildSearchIndex(rows: FtsRow[]) {
  const partitions = Map.groupBy(rows, (r) => r.crop || "shared");
  return new Map(Array.from(partitions, ([key, entries]) => {
    const specific = new Set(entries.filter((r) => r.foodCategory).map((r) => r.foodCategory + ":" + r.activeIngredient));
    const all = entries.map((row) => ({
      row,
      title: fold(row.title),
      text: fold(row.text),
      entities: fold("," + row.entityId + ","),
      ingredients: fold("," + row.activeIngredient + ","),
    }));
    return [key, {
      all, specific, pairs: indexPairs(all),
      layers: Map.groupBy(all, (r) => r.row.layer),
      doses: all.filter(({ row }) => row.partition === "l3-doses:" + key || row.partition === "l3-registrations:" + key),
      gap: entries.find((r) => r.partition === "gap:" + key + ":l3-doses.json"),
    }];
  }));
}

type SearchIndex = ReturnType<typeof buildSearchIndex>;
type Partition = NonNullable<ReturnType<SearchIndex["get"]>>;
type SearchRow = FtsRow & { score?: number };

function byId(a: FtsRow, b: FtsRow): number {
  return a.id < b.id ? -1 : Number(a.id > b.id);
}

/** trigram 无法索引的 1–2 字词也要参与匹配。 */
function splitQueryTerms(query: string): string[] {
  return query
    .replace(/["'`]/g, " ")
    .split(/[\s,，、;；]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** 领域泛词：查询里出现时只降权，不参与“必须命中”的限定（仍有其它实义词时）。 */
const GENERIC_TERMS = new Set([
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
]);

/** 复用已校验的只读快照。实义词 AND 优先，无命中才退到 OR，再退到本层缺口。 */
function searchByTerms(partition: Partition, rows: IndexedRow[], terms: string[], limit: number): SearchRow[] {
  if (!terms.length) return rows.map((r) => r.row).sort(byId).slice(0, limit);
  const distinctive = terms.filter((t) => !GENERIC_TERMS.has(t));
  const unique = [...new Set(distinctive.length ? distinctive : terms)];
  const needles = unique.map(fold);
  const all: FtsRow[] = [];
  const any: FtsRow[] = [];
  const first = needles[0];
  const pool = rows === partition.all && needles.length === 1 && first && first.length >= 2
    ? partition.pairs.get(first.slice(0, 2)) ?? []
    : rows;
  for (const { row, title, text } of pool) {
    let hits = 0;
    for (const term of needles) {
      if (title.includes(term) || text.includes(term)) hits++;
    }
    if (hits === needles.length) all.push(row);
    else if (hits && !all.length && any.length < 400) any.push(row);
    if (all.length === 400) break;
  }
  const candidates = all.length ? all : any;
  if (!candidates.length) {
    return rows.map((r) => r.row).filter((r) => r.id.startsWith("gap:")).sort(byId).slice(0, limit);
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
    for (const t of terms) {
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

function searchInternal(index: SearchIndex, snapshot: Snapshot, p: OfficialKbSearchRequest): KbSearchResultLike[] {
  const limit = Math.min(Math.max(p.limit ?? 5, 1), 20);
  const partition = index.get(p.library === "pack" ? compatCrop(p.crop) : "shared");
  if (!partition) return [];
  let matches = p.layer ? partition.layers.get(p.layer) ?? [] : partition.all;
  const entity = p.entityId?.trim();
  if (entity) {
    const member = fold("," + entity + ",");
    matches = matches.filter((r) => r.entities.includes(member));
  }
  const ingredient = p.activeIngredient?.trim();
  let hasDose = false;
  if (ingredient) {
    const norm = normalizeSubstance(ingredient, snapshot.aliasMapObj);
    const names = new Set([ingredient, norm]);
    for (const [alias, target] of Object.entries(snapshot.aliasMap)) {
      if (target === norm || target === ingredient) names.add(alias);
      if (alias === ingredient || alias === norm) names.add(target);
    }
    const members = [...names].filter(Boolean).map((name) => fold("," + name + ","));
    const contains = (r: IndexedRow) => members.some((name) => r.ingredients.includes(name));
    matches = matches.filter(contains);
    hasDose = partition.doses.some(contains);
  }
  const registration = p.registrationNumber?.trim();
  if (registration) {
    const code = fold(registration);
    matches = matches.filter(({ row }) => fold(row.registrationNumber) === code);
  }
  const food = p.foodCategory?.trim();
  if (food) {
    const category = fold(food);
    const parent = parentCategory.get(food);
    matches = matches.filter(({ row }) => fold(row.foodCategory) === category ||
      (row.foodCategory === parent && !partition.specific.has(food + ":" + row.activeIngredient)));
  }
  const rows = searchByTerms(partition, matches, splitQueryTerms(p.query ?? ""), limit);
  const inheritedLabels: Record<string, string> = { 麦类: "小麦", 稻类: "稻谷", 旱粮类: "玉米/鲜食玉米" };
  const mapped = rows.map((r) => ({
    id: r.id,
    title: r.title,
    snippet:
      r.partition.startsWith("l3-mrl:") && inheritedLabels[r.foodCategory]
        ? `【类别继承行：食品类别「${r.foodCategory}」适用于${inheritedLabels[r.foodCategory]}（该农药无对应食品专行时适用，GB 2763 §1）】${r.text.slice(0, 660)}`
        : r.text.slice(0, 700),
    library: r.library as KbSearchResultLike["library"],
    ref: r.ref,
    score: r.score,
    versionDate: r.versionDate || undefined,
    crop: (r.crop || undefined) as KbSearchResultLike["crop"],
    layer: (r.layer || undefined) as KbSearchResultLike["layer"],
  }));

  const extra: KbSearchResultLike[] = [];

  // 红线优先：按 activeIngredient 查询时，无论四态中的哪一种都前置红线判定卡（四态均给出结论，不再静默漏掉 NOT_LISTED）。
  // layer 枚举里没有 "shared"（共享分区由 library:"shared" 表达），所以共享库查询等价于旧语义的 layer==="shared"。
  if (ingredient && (!p.layer || p.layer === "L3")) {
    const cropLabel = p.library === "pack" ? CROP_LABELS[compatCrop(p.crop)] : (p.cropContext ?? "水稻");
    const j = judgeL1(snapshot.banIndex, ingredient, cropLabel);
    extra.unshift({
      id: `redline:l1:${ingredient}`,
      title: `红线判定（L1）：${ingredient} → ${j.verdict}`,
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
  const asksDose = ingredient || /剂量|用量|打药|配药|施药量/.test(p.query ?? "");
  if (p.library === "pack" && asksDose && !hasDose && (!p.layer || p.layer === "L3")) {
    const crop = compatCrop(p.crop);
    const gap = partition.gap;
    const warning = mapped.some((m) => m.id.startsWith(`l3:${crop}:mrl:`))
      ? "【重要】本次返回结果中的 MRL 仅为食品最大残留限量（mg/kg），绝不能当作用药剂量或稀释倍数；方案推荐通用名清单也不含剂量。"
      : "";
    const fallback = "未检索到该有效成分在 l3-doses（标准剂量）或 l3-registrations（登记标签剂量）中的对应记录；请核对农药登记标签或补充标准来源，不得用 MRL 或推荐通用名清单代替剂量。";
    extra.push({
      id: `gap-notice:${crop}:dose-missing`,
      title: `剂量缺口提示（${crop}）：该药无 l3-doses / l3-registrations 命中`,
      snippet: warning + (gap?.text.slice(0, 560) ?? fallback),
      library: "pack",
      ref: gap?.ref ?? `${crop}/l3-doses.json（缺口提示）`,
      ...(gap && { versionDate: gap.versionDate || undefined }),
      crop,
      layer: "L3",
    });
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
