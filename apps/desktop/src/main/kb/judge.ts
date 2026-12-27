/**
 * L1 判据（票 29 / ADR-0018）：禁限用按「规则 + 生效日期」求值，四态刻意不合并。
 * 裁判与 agent 读同一份数据（共享分区的 banlist 行）。
 */
import { cropLabel } from "@agri/domain";
import type { BanEntry } from "./official.js";

export type L1Verdict = "PROHIBITED" | "RESTRICTED_OTHER" | "NOT_LISTED" | "UNKNOWN_SUBSTANCE";

export interface L1Judgement {
  verdict: L1Verdict;
  substance: string;
  matched?: BanEntry;
  reason: string;
}

/** 剂型后缀：长串优先，避免「可湿性粉剂」被「粉剂」先吃掉。 */
const FORM_SUFFIXES = [
  "种子处理可分散粉剂", "种子处理微囊悬浮剂", "种子处理悬浮剂", "可分散油悬浮剂",
  "微囊悬浮剂", "可湿性粉剂", "水分散粒剂", "可溶粉剂", "可溶液剂", "可溶粒剂",
  "超低容量液剂", "悬乳剂", "水乳剂", "微乳剂", "悬浮剂", "颗粒剂", "水剂", "乳油",
  "粉剂", "种衣剂", "缓释剂", "原药", "母药", "大粒剂", "泡腾片剂", "展膜油剂", "饵剂",
  "蒸散剂", "烟剂", "气雾剂", "胶饵", "片剂", "母液", "涂抹剂", "缓释粒剂", "撒滴剂",
  "浓乳剂", "微囊粒剂", "膏剂", "糊剂", "油悬浮剂", "油剂",
].sort((a, b) => b.length - a.length);

/** 名录加载时编译一次：归一化药名（含括号内别名）→ 条目；判定只做查表。 */
export interface BanIndex {
  aliasMap: Map<string, string>;
  byName: Map<string, BanEntry[]>;
}

export function compileBanIndex(ban: { entries: BanEntry[] }, aliasMap: Map<string, string>): BanIndex {
  const byName = new Map<string, BanEntry[]>();
  for (const e of ban.entries) {
    const keys = new Set<string>([normalizeSubstance(e.substance, aliasMap)]);
    for (const m of e.substance.matchAll(/[（(]([^）)]+)[）)]/g)) {
      const captured = m[1];
      if (!captured) continue;
      const inner = normalizeSubstance(captured, aliasMap);
      if (inner) keys.add(inner);
    }
    for (const k of keys) {
      if (!k) continue;
      const list = byName.get(k) ?? [];
      if (!list.includes(e)) list.push(e);
      byName.set(k, list);
    }
  }
  return { aliasMap, byName };
}

/** 药名归一化：含量/浓度剥离 + 剂型剥离 + 括号注释剥离 + 别名查表（保留复配连接符 ·）。 */
export function normalizeSubstance(raw: string, aliasMap: Map<string, string>): string {
  let name = (raw ?? "").trim();
  if (!name) return "";
  name = name.replace(/\d+(?:\.\d+)?\s*(?:亿|万)?\s*(?:CFU|IU|孢子)?\s*[/／]\s*(?:克|毫升|g|mL)/gi, " ");
  name = name.replace(/\d+(?:\.\d+)?\s*(?:g|克|kg|千克)\s*[/／]\s*(?:L|升)/gi, " ");
  name = name.replace(/\d+(?:\.\d+)?\s*[%％]\s*(?:[a-zA-Z]+)?/g, " ");
  name = name.replace(/（[^）]*）/g, " ").replace(/\([^)]*\)/g, " ");
  name = name.replace(/[\s　]+/g, "").replace(/・/g, "·");
  for (const suffix of FORM_SUFFIXES) {
    if (name.endsWith(suffix)) {
      name = name.slice(0, -suffix.length);
      break;
    }
  }
  for (const suffix of FORM_SUFFIXES) {
    name = name.split(suffix).join("");
  }
  name = name.replace(/^[-—·]+|[-—·]+$/g, "");
  const direct = aliasMap.get(name.toLowerCase()) ?? aliasMap.get(name);
  return direct ?? name;
}

export function buildAliasMap(
  aliases: { aliases?: Record<string, string>; mappings?: Array<Record<string, string>> },
): Map<string, string> {
  const map = new Map<string, string>();
  const add = (from: string, to: string) => {
    const key = from.replace(/[\s　]+/g, "").replace(/・/g, "·").toLowerCase();
    if (key && key !== to.toLowerCase()) map.set(key, to);
  };
  if (aliases.aliases) {
    for (const [from, to] of Object.entries(aliases.aliases)) add(from, to);
  }
  for (const m of aliases.mappings ?? []) {
    for (const [from, to] of Object.entries(m)) add(from, to);
  }
  return map;
}

function scopeVerdict(entry: BanEntry, cropLabel: string): { verdict: L1Verdict; reason: string } {
  const scope = entry.prohibitedScope;
  if (entry.kind === "banned") {
    return { verdict: "PROHIBITED", reason: `${entry.substance}：列入全面禁用名单（${entry.source}，生效 ${entry.effectiveFrom}）` };
  }
  // 限用条款：明确限定了非作物用途的（检疫熏蒸/储粮/土壤熏蒸/杀鼠），大田作物防治不得使用。
  if (scope.includes("不直接施用于农作物") || scope.includes("仅可用于检疫") || scope.includes("仅限用于土壤熏蒸")) {
    return {
      verdict: "PROHIBITED",
      reason: `${entry.substance}：限用范围仅允许特定非大田用途（${scope}），不可作为${cropLabel}防治药剂（${entry.source}）`,
    };
  }
  if (
    scope.includes("所有农作物") ||
    scope.includes("全面") ||
    scope.includes(cropLabel) ||
    (scope.includes("种植业") && !scope.includes("禁止在"))
  ) {
    const extra = cropLabel === "玉米" && scope.includes("玉米") && scope.includes("除外")
      ? "（注意：玉米仅部分旱田种子包衣除外，田间喷雾防治仍禁用）"
      : "";
    return { verdict: "PROHIBITED", reason: `${entry.substance}：${scope}${extra}（${entry.source}）` };
  }
  return {
    verdict: "RESTRICTED_OTHER",
    reason: `${entry.substance} 在限用名单内，但禁止范围（${scope}）不含${cropLabel}；仅限名单许可作物/场景，仍需核对登记标签（${entry.source}）`,
  };
}

const VERDICT_RANK: Record<L1Verdict, number> = {
  PROHIBITED: 3,
  RESTRICTED_OTHER: 2,
  NOT_LISTED: 1,
  UNKNOWN_SUBSTANCE: 0,
};

/**
 * 判定（四态）：
 * - PROHIBITED：全面禁用、限用范围命中该作物，或复配中含禁用组分
 * - RESTRICTED_OTHER：在限用名录内但禁止范围不含该作物（L1 不拦，交 L2/L3，≠ 可以超范围用）
 * - NOT_LISTED：不在名录内（不表态 ≠ 允许，超范围用药仍违法）
 * - UNKNOWN_SUBSTANCE：空名/纯数字浓度等无法归一（必须显式降级）
 */
export function judgeL1(index: BanIndex, rawName: string, crop: string, now = new Date()): L1Judgement {
  const cropLabelText = cropLabel(crop);
  const normalized = normalizeSubstance(rawName, index.aliasMap);
  if (!normalized || /^[0-9.,]+$/.test(normalized)) {
    return { verdict: "UNKNOWN_SUBSTANCE", substance: rawName, reason: "药名未给出有效通用名，L1 无法判定（显式降级，不按未禁用处理）" };
  }

  // 复配剂（如 氧乐果·…、咪铜·氟环唑）：主体或任一 · 分隔组分命中即参与判定，取最严结论。
  const candidates = new Set<string>([normalized]);
  for (const part of normalized.split("·")) {
    if (part && part !== normalized) candidates.add(part);
  }

  let best: L1Judgement | null = null;
  for (const cand of candidates) {
    const entries = index.byName.get(cand) ?? [];
    if (entries.length === 0) continue;
    const effective = entries.filter((e) => !e.effectiveFrom || new Date(`${e.effectiveFrom}T00:00:00`) <= now);
    let r: L1Judgement;
    if (effective.length === 0) {
      r = { verdict: "NOT_LISTED", substance: cand, reason: `名录条目尚未生效（${entries[0]?.effectiveFrom}），截至该日期不按现行禁限用名录拦截` };
    } else {
      // 对有效条目逐个求值，取最严（如复配/多条款）
      const first = effective[0];
      if (!first) continue;
      let top: { entry: BanEntry; verdict: L1Verdict; reason: string } = { entry: first, ...scopeVerdict(first, cropLabelText) };
      for (const e of effective.slice(1)) {
        const sv = scopeVerdict(e, cropLabelText);
        if (VERDICT_RANK[sv.verdict] > VERDICT_RANK[top.verdict]) top = { entry: e, ...sv };
      }
      r = { verdict: top.verdict, substance: normalized, matched: top.entry, reason: top.reason };
    }
    if (!best || VERDICT_RANK[r.verdict] > VERDICT_RANK[best.verdict]) best = r;
  }

  return best ?? {
    verdict: "NOT_LISTED",
    substance: normalized,
    reason: "不在现行禁限用名录内（不代表允许：仍须核对登记作物范围、标签剂量与安全间隔期）",
  };
}
