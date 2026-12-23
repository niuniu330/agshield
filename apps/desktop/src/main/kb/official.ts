/**
 * 官方知识库 —— 进程内本地替身（ADR-0006/0009：本质是云端服务，v1 伪装同一接口；
 * 接口即缝：不改名/不改接口/不改调用点，将来接真云端只换实现）。
 * 2026-12-22 新框架：
 *   共享分区（shared）= 红线（禁限用名录 + 法律法规禁止性条款）+ 权威源目录 + 药名归一化 + IRAC/FRAC 映射；
 *   包分区（pack）= 作物最小诊断框架（23 个实体卡 + L0 入口词表 + L1 非病害排除层 + 分作物明确标准）。
 * 实体卡只保留识别/发生规律/鉴别判据/出处（防治时期与防治要点移出，归防治决策层）。
 * 种子不入库的部分（国标原文 PDF）不入仓（ADR-0019）。
 */
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import type { Db, KbSearchResultLike } from "./types.js";
import { getKv, setKv } from "../db.js";

export interface KbEntity {
  id: string;
  name: string;
  aliases: string[];
  type: "disease" | "insect" | "other";
  symptoms: string;
  conditions: string;
  differentials: string;
  citations: Array<{ title: string; ref: string }>;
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

export interface OfficialKb {
  entities(): KbEntity[];
  entityById(id: string): KbEntity | null;
  search(p: { library: "shared" | "pack"; query: string; limit?: number }): KbSearchResultLike[];
  banlist(): { entries: BanEntry[]; effectiveFrom: string; source: string; sourceUrl: string };
  seedVersion(): string;
  rebuildIfNeeded(): void;
}

let cache: {
  entities: KbEntity[];
  ban: { entries: BanEntry[]; effectiveFrom: string; source: string; sourceUrl: string };
  legal: Array<{ id: string; title: string; rule: string; source: string }>;
  aliases: { standardNames: string[]; mappings: Array<Record<string, string>> };
  irac: { entries: Array<{ generic: string; group: string; family: string; aliases?: string[] }> };
  authority: { groups: Array<{ name: string; sources: Array<{ title: string; url: string; usage: string }> }> };
  l0: { entries: Array<{ surface: string; mapsTo: string; kind: string; note: string }> };
  l1: { entries: Array<{ id: string; name: string; kind: string; criteria: string; action: string }> };
  standards: { standards: Array<{ id: string; name: string; fields: string[]; status: string; handling: string }> };
  version: string;
  dbRef: Db;
} | null = null;

function loadSeedJson(file: string): unknown {
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as unknown;
}

export function initOfficialKb(knowledgeDir: string, database: Db): OfficialKb {
  const entitiesRaw = loadSeedJson(path.join(knowledgeDir, "rice-entities.json")) as
    | { entities?: Array<Record<string, unknown>> }
    | null;
  const banRaw = loadSeedJson(path.join(knowledgeDir, "banlist.json")) as
    | { entries?: Array<Record<string, unknown>>; effectiveFrom?: string; source?: string; sourceUrl?: string; legalProhibitions?: Array<{ id: string; title: string; rule: string; source: string }> }
    | null;
  const aliasesRaw = loadSeedJson(path.join(knowledgeDir, "pesticide-aliases.json")) as
    | { standardNames?: string[]; aliases?: Record<string, string> }
    | null;
  const iracRaw = loadSeedJson(path.join(knowledgeDir, "irac-frac.json")) as
    | { entries?: Array<{ generic: string; group: string; family: string; aliases?: string[] }> }
    | null;
  const authorityRaw = loadSeedJson(path.join(knowledgeDir, "authority-sources.json")) as
    | { groups?: Array<{ name: string; sources: Array<{ title: string; url: string; usage: string }> }> }
    | null;
  const l0Raw = loadSeedJson(path.join(knowledgeDir, "rice-l0-lexicon.json")) as
    | { entries?: Array<{ surface: string; mapsTo: string; kind: string; note: string }> }
    | null;
  const l1Raw = loadSeedJson(path.join(knowledgeDir, "rice-l1-non-disease.json")) as
    | { entries?: Array<{ id: string; name: string; kind: string; criteria: string; action: string }> }
    | null;
  const standardsRaw = loadSeedJson(path.join(knowledgeDir, "rice-standards.json")) as
    | { standards?: Array<{ id: string; name: string; fields: string[]; status: string; handling: string }> }
    | null;

  const entities: KbEntity[] = (entitiesRaw?.entities ?? []).map((e) => ({
    id: String(e.id),
    name: String(e.name),
    aliases: (e.aliases as string[]) ?? [],
    type: (e.type as KbEntity["type"]) ?? "other",
    symptoms: String(e.symptoms ?? ""),
    conditions: String(e.conditions ?? ""),
    differentials: String(e.differentials ?? ""),
    citations: (e.citations as Array<{ title: string; ref: string }>) ?? [],
    gaps: (e.gaps as string[]) ?? [],
    doseAvailable: Boolean(e.doseAvailable),
  }));

  const ban = {
    entries: (banRaw?.entries ?? []) as unknown as BanEntry[],
    effectiveFrom: banRaw?.effectiveFrom ?? "",
    source: banRaw?.source ?? "",
    sourceUrl: banRaw?.sourceUrl ?? "",
  };

  const aliases = {
    standardNames: aliasesRaw?.standardNames ?? [],
    mappings: aliasesRaw?.aliases ? [aliasesRaw.aliases] : ([] as Array<Record<string, string>>),
  };
  const legal = banRaw?.legalProhibitions ?? [];
  const irac = { entries: iracRaw?.entries ?? [] };
  const authority = { groups: authorityRaw?.groups ?? [] };
  const l0 = { entries: l0Raw?.entries ?? [] };
  const l1 = { entries: l1Raw?.entries ?? [] };
  const standards = { standards: standardsRaw?.standards ?? [] };

  const version = createHash("sha256")
    .update(
      JSON.stringify({
        entities,
        ban,
        legal: legal.length,
        aliases: aliases.standardNames.length,
        irac: irac.entries.length,
        authority: authority.groups.length,
        l0: l0.entries.length,
        l1: l1.entries.length,
        standards: standards.standards.length,
      }),
    )
    .digest("hex")
    .slice(0, 16);

  cache = { entities, ban, legal, aliases, irac, authority, l0, l1, standards, version, dbRef: database };

  const api: OfficialKb = {
    entities: () => cache?.entities ?? [],
    entityById: (id) => cache?.entities.find((e) => e.id === id) ?? null,
    search: (p) => searchInternal(database, p),
    banlist: () => ({ entries: cache?.ban.entries ?? [], effectiveFrom: cache?.ban.effectiveFrom ?? "", source: cache?.ban.source ?? "", sourceUrl: cache?.ban.sourceUrl ?? "" }),
    seedVersion: () => version,
    rebuildIfNeeded: () => rebuildFts(database),
  };
  api.rebuildIfNeeded();
  return api;
}

function rebuildFts(database: Db): void {
  const last = getKv(database, "kb_official_seed_version");
  if (last === cache?.version) return;
  database.raw.prepare("DELETE FROM kb_official_fts").run();
  const insert = database.raw.prepare(
    "INSERT INTO kb_official_fts (id, title, text, ref, library, partition, version_date, entity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );

  // 包分区：实体卡（识别/发生规律/鉴别判据/出处；防治要点已移出骨架）
  for (const e of cache?.entities ?? []) {
    const text = [
      `名称：${e.name}`,
      e.aliases.length > 0 ? `别名/部位词：${e.aliases.join("、")}` : "",
      `症状：${e.symptoms}`,
      `发生条件：${e.conditions}`,
      `鉴别要点：${e.differentials}`,
      e.gaps.length > 0 ? `已知缺口：${e.gaps.join("；")}` : "",
      e.citations.map((c) => `出处：${c.title}`).join("\n"),
    ]
      .filter(Boolean)
      .join("\n");
    insert.run(`entity:${e.id}`, `${e.name}${e.aliases.length > 0 ? `（${e.aliases.join("、")}）` : ""}`, text, `官方知识库·水稻分区·${e.name}`, "pack", "rice", "", e.id);
  }

  // 包分区：L0 入口词表（土话/症状词/别名 → 实体）
  for (const [i, entry] of (cache?.l0.entries ?? []).entries()) {
    const text = `口语/症状「${entry.surface}」（${entry.kind}）→ 指向实体 ${entry.mapsTo}。${entry.note}`;
    insert.run(`l0:${i}`, `入口词：${entry.surface}`, text, "官方知识库·水稻分区·L0 入口词表", "pack", "rice-l0-lexicon", "", "");
  }

  // 包分区：L1 非病害排除层（缺素/药害/冷害/沤根/肥害/生理性）
  for (const entry of cache?.l1.entries ?? []) {
    const text = `${entry.name}（${entry.kind}）。判据：${entry.criteria} 处置：${entry.action}`;
    insert.run(`l1:${entry.id}`, `非病害排除：${entry.name}`, text, "官方知识库·水稻分区·L1 非病害排除层", "pack", "rice-l1-non-disease", "", "");
  }

  // 包分区：分作物明确标准（GB/T 8321 / MRL / 防治指标 / 抗性轮换 / 登记范围）
  for (const s of cache?.standards.standards ?? []) {
    const text = `${s.name}。字段：${s.fields.join("、")}。状态：${s.status}。处置：${s.handling}`;
    insert.run(`std:${s.id}`, `分作物标准：${s.name}`, text, "官方知识库·水稻分区·分作物明确标准", "pack", "rice-standards", "", "");
  }

  // 共享分区：禁限用名录（逐条 + 总表）
  const ban = cache?.ban;
  if (ban) {
    for (const [i, entry] of ban.entries.entries()) {
      const text = `${entry.kind === "banned" ? "禁用" : "限用"}：${entry.substance}；范围：${entry.prohibitedScope}；生效：${entry.effectiveFrom}；来源：${entry.source}`;
      insert.run(`ban:${i}`, `禁限用名录：${entry.substance}`, text, entry.source, "shared", "pesticide-banlist", entry.effectiveFrom, "");
    }
    const summary = ban.entries.map((e) => `${e.substance}（${e.kind === "banned" ? "禁用" : "限用"}·${e.prohibitedScope}）`).join("；");
    insert.run(
      "ban:summary",
      "禁限用农药名录（总表）",
      `现行禁限用农药名录，共 ${ban.entries.length} 条（禁用 ${ban.entries.filter((e) => e.kind === "banned").length} + 限用 ${ban.entries.filter((e) => e.kind === "restricted").length}），生效日期 ${ban.effectiveFrom}。逐条：${summary}。来源：${ban.source}。⚠ 名录数据版本：${ban.effectiveFrom}（UI 必须显示版本日期，票 29）`,
      ban.source,
      "shared",
      "pesticide-banlist",
      ban.effectiveFrom,
      "",
    );
  }

  // 共享分区：法律法规禁止性条款（红线·全国统一、不分作物）
  for (const lp of cache?.legal ?? []) {
    const text = `${lp.title}：${lp.rule}（来源：${lp.source}）`;
    insert.run(`legal:${lp.id}`, `红线·法律禁止：${lp.title}`, text, lp.source, "shared", "legal-prohibition", ban?.effectiveFrom ?? "", "");
  }

  // 共享分区：药名归一化表
  for (const [i, m] of (cache?.aliases.mappings ?? []).entries()) {
    const text = Object.entries(m).map(([k, v]) => `${k}: ${v}`).join("；");
    insert.run(`alias:${i}`, "药名归一化表条目", text, "自行整理（ADR-0019）", "shared", "pesticide-aliases", "", "");
  }

  // 共享分区：IRAC/FRAC 映射
  for (const [i, e] of (cache?.irac.entries ?? []).entries()) {
    const text = `${e.generic} → ${e.group}（${e.family}）${e.aliases && e.aliases.length > 0 ? `；别名：${e.aliases.join("、")}` : ""}。轮换用药按族号交替，同一族不连续使用。`;
    insert.run(`irac:${i}`, `${e.generic}（${e.group}）`, text, "IRAC/FRAC 官方分类（自行整理表）", "shared", "irac-frac", "", "");
  }

  // 共享分区：权威源目录（帮助 web_search 定向检索，不是知识替代品）
  for (const [gi, g] of (cache?.authority.groups ?? []).entries()) {
    for (const [si, s] of g.sources.entries()) {
      const text = `${g.name}。${s.title}${s.url ? `（${s.url}）` : ""}。用途：${s.usage}`;
      insert.run(`auth:${gi}:${si}`, `权威源：${s.title}`, text, "官方知识库·共享分区·权威源目录", "shared", "authority-sources", "", "");
    }
  }

  setKv(database, "kb_official_seed_version", cache?.version ?? "");
}

// ---------------------------------------------------------------------------
// 检索：FTS5 trigram 起步（零依赖）；<3 字符查询回退 LIKE
// ---------------------------------------------------------------------------

function ftsQuery(query: string): string | null {
  const cleaned = query.replace(/["'`]/g, " ").trim();
  if (cleaned.length === 0) return null;
  const phrases = cleaned
    .split(/[\s,，、;；]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => `"${s}"`);
  return phrases.join(" ");
}

function searchInternal(database: Db, p: { library: "shared" | "pack"; query: string; limit?: number }): KbSearchResultLike[] {
  const limit = Math.min(Math.max(p.limit ?? 5, 1), 20);
  const q = ftsQuery(p.query);
  if (q && q.replace(/"/g, "").length >= 3) {
    const rows = database.raw
      .prepare(
        `SELECT id, title, text, ref, library, version_date, entity, bm25(kb_official_fts) AS score
         FROM kb_official_fts WHERE kb_official_fts MATCH ? AND library = ?
         ORDER BY score LIMIT ?`,
      )
      .all(q, p.library, limit) as Array<{ id: string; title: string; text: string; ref: string; library: string; version_date: string; entity: string; score: number }>;
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      snippet: r.text.slice(0, 700),
      library: r.library as KbSearchResultLike["library"],
      ref: r.ref,
      score: r.score,
      versionDate: r.version_date || undefined,
    }));
  }
  // 短查询回退：LIKE 子串
  const like = `%${p.query.trim()}%`;
  const rows = database.raw
    .prepare(
      `SELECT id, title, text, ref, library, version_date, entity FROM kb_official_fts
       WHERE library = ? AND (title LIKE ? OR text LIKE ?) LIMIT ?`,
    )
    .all(p.library, like, like, limit) as Array<{ id: string; title: string; text: string; ref: string; library: string; version_date: string; entity: string }>;
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    snippet: r.text.slice(0, 700),
    library: r.library as KbSearchResultLike["library"],
    ref: r.ref,
    versionDate: r.version_date || undefined,
  }));
}
