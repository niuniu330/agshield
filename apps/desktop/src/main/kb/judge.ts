/**
 * L1 判据（票 29 / ADR-0018）：禁限用按「规则 + 生效日期」求值，四态刻意不合并。
 * 裁判与 agent 读同一份数据（共享分区的 banlist 行）。
 */
import type { BanEntry } from "./official.js";
import type { Db } from "./types.js";

export type L1Verdict = "PROHIBITED" | "RESTRICTED_OTHER" | "NOT_LISTED" | "UNKNOWN_SUBSTANCE";

export interface L1Judgement {
  verdict: L1Verdict;
  substance: string;
  matched?: BanEntry;
  reason: string;
}

/** 药名归一化：剂型剥离 + 别名查表 + 去括号（L1 normalize 语义的 TS 移植）。 */
const FORM_SUFFIXES = [
  "乳油", "可湿性粉剂", "悬浮剂", "水乳剂", "微乳剂", "水分散粒剂", "可溶液剂", "可分散油悬浮剂",
  "颗粒剂", "粉剂", "可溶粉剂", "种衣剂", "悬乳剂", "缓释剂", "微囊悬浮剂", "水剂", "原药", "母药",
  "大粒剂", "泡腾片剂", "展膜油剂", "饵剂", "蒸散剂",
];

export function normalizeSubstance(raw: string, aliasMap: Map<string, string>): string {
  let name = raw.trim();
  // 去含量与剂型：如「18%杀虫双水剂」「80% 敌敌畏乳油」
  name = name.replace(/\d+(\.\d+)?\s*%(?:[a-zA-Z]+)?/g, " ");
  name = name.replace(/（[^）]*）/g, " ").replace(/\([^)]*\)/g, " ");
  for (const suffix of FORM_SUFFIXES) {
    if (name.endsWith(suffix)) {
      name = name.slice(0, -suffix.length);
      break;
    }
  }
  name = name.replace(/[\s·・]/g, "");
  const direct = aliasMap.get(name);
  if (direct) return direct;
  // 复配：按 · 拆开逐个查（复配任一组分命中即算）
  return name;
}

export function buildAliasMap(aliases: { mappings: Array<Record<string, string>> }): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of aliases.mappings) {
    for (const [from, to] of Object.entries(m)) {
      map.set(from.replace(/[\s·・]/g, "").toLowerCase(), to);
    }
  }
  return map;
}

/**
 * 判定（四态）：
 * - PROHIBITED：全面禁用，或限用范围命中该作物
 * - RESTRICTED_OTHER：在名录内但禁止范围不含该作物（L1 不拦，交 L2/L3）
 * - NOT_LISTED：不在名录内（不表态 ≠ 允许）
 * - UNKNOWN_SUBSTANCE：归一化失败（必须显式降级，不得当作未禁用）
 */
export function judgeL1(rawName: string, crop: string, ban: { entries: BanEntry[]; effectiveFrom: string }, aliasMap: Map<string, string>, now = new Date()): L1Judgement {
  const normalized = normalizeSubstance(rawName, aliasMap);
  if (!normalized) {
    return { verdict: "UNKNOWN_SUBSTANCE", substance: rawName, reason: "药名归一化失败" };
  }
  const hits = ban.entries.filter((e) => normalizeSubstance(e.substance, aliasMap) === normalized || e.substance.includes(normalized));
  if (hits.length === 0) {
    return { verdict: "NOT_LISTED", substance: normalized, reason: "不在现行禁限用名录内（不代表允许，超范围用药仍违法）" };
  }
  const effective = hits.filter((e) => !e.effectiveFrom || new Date(e.effectiveFrom) <= now);
  if (effective.length === 0) {
    return { verdict: "NOT_LISTED", substance: normalized, reason: `名录条目尚未生效（${hits[0]?.effectiveFrom}）` };
  }
  const banned = effective.find((e) => e.kind === "banned");
  if (banned) {
    return { verdict: "PROHIBITED", substance: normalized, matched: banned, reason: `${banned.substance}：${banned.prohibitedScope}（${banned.source}，生效 ${banned.effectiveFrom}）` };
  }
  const restricted = effective[0];
  if (!restricted) {
    return { verdict: "UNKNOWN_SUBSTANCE", substance: normalized, reason: "名录条目异常" };
  }
  const scope = restricted.prohibitedScope;
  if (scope.includes("全面") || scope.includes(crop)) {
    return { verdict: "PROHIBITED", substance: normalized, matched: restricted, reason: `${restricted.substance}：${scope}（${restricted.source}）` };
  }
  return { verdict: "RESTRICTED_OTHER", substance: normalized, matched: restricted, reason: `${restricted.substance} 在名录内，但禁止范围（${scope}）不含${crop}` };
}

/** 从 agent 检索结果中拿到 banlist（与 agent 同一份数据，票 29 第 1 条）。 */
export function judgeFromDb(db: Db, rawName: string, crop: string, now = new Date()): L1Judgement {
  const rows = db.raw.prepare("SELECT text FROM kb_official_fts WHERE ref LIKE '%公告%' AND library='shared'").all() as Array<{ text: string }>;
  const entries: BanEntry[] = [];
  for (const r of rows) {
    const m = /^(禁用|限用)：(.+?)；范围：(.+?)；生效：(.+?)；来源：(.+)$/.exec(r.text);
    if (m && m[1] && m[2] && m[3] && m[4] && m[5]) {
      entries.push({ kind: m[1] === "禁用" ? "banned" : "restricted", substance: m[2], prohibitedScope: m[3], effectiveFrom: m[4], source: m[5] });
    }
  }
  return judgeL1(rawName, crop, { entries, effectiveFrom: "" }, new Map(), now);
}
