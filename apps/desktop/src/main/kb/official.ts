/**
 * 官方知识库 —— 进程内本地替身（ADR-0006/0009：本质是云端服务，v1 伪装同一接口；
 * 接口即缝：不改名/不改接口/不改调用点，将来接真云端只换实现）。
 * 共享分区：禁限用名录 + 药名归一化 + IRAC/FRAC 映射；包分区：水稻实体卡。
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
  detectorClassIds: number[];
  symptoms: string;
  conditions: string;
  differentials: string;
  control: string;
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
  aliases: { standardNames: string[]; mappings: Array<Record<string, string>> };
  irac: { entries: Array<{ generic: string; group: string; family: string; aliases?: string[] }> };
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
    | { entries?: Array<Record<string, unknown>>; effectiveFrom?: string; source?: string; sourceUrl?: string }
    | null;
  const aliasesRaw = loadSeedJson(path.join(knowledgeDir, "pesticide-aliases.json")) as
    | { standardNames?: string[]; aliases?: Record<string, string> }
    | null;
  const iracRaw = loadSeedJson(path.join(knowledgeDir, "irac-frac.json")) as
    | { entries?: Array<{ generic: string; group: string; family: string; aliases?: string[] }> }
    | null;

  const entities: KbEntity[] = (entitiesRaw?.entities ?? []).map((e) => ({
    id: String(e.id),
    name: String(e.name),
    aliases: (e.aliases as string[]) ?? [],
    type: (e.type as KbEntity["type"]) ?? "other",
    detectorClassIds: (e.detectorClassIds as number[]) ?? [],
    symptoms: String(e.symptoms ?? ""),
    conditions: String(e.conditions ?? ""),
    differentials: String(e.differentials ?? ""),
    control: String(e.control ?? ""),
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
  const irac = { entries: iracRaw?.entries ?? [] };

  const version = createHash("sha256")
    .update(JSON.stringify({ entities, ban, aliases: aliases.standardNames.length, irac: irac.entries.length }))
    .digest("hex")
    .slice(0, 16);

  cache = { entities, ban, aliases, irac, version, dbRef: database };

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

  // 包分区：实体卡
  for (const e of cache?.entities ?? []) {
    const text = [
      `名称：${e.name}`,
      e.aliases.length > 0 ? `别名/部位词：${e.aliases.join("、")}` : "",
      `症状：${e.symptoms}`,
      `发生条件：${e.conditions}`,
      `鉴别要点：${e.differentials}`,
      `防治要点：${e.control}`,
      e.gaps.length > 0 ? `已知缺口：${e.gaps.join("；")}` : "",
      e.citations.map((c) => `出处：${c.title}`).join("\n"),
    ]
      .filter(Boolean)
      .join("\n");
    insert.run(`entity:${e.id}`, `${e.name}${e.aliases.length > 0 ? `（${e.aliases.join("、")}）` : ""}`, text, `官方知识库·水稻分区·${e.name}`, "pack", "rice", "", e.id);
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
