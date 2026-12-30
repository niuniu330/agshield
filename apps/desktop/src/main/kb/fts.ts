/**
 * 知识库检索词构造（官方库）：
 * - trigram FTS 只索引 ≥3 字，2 字植保词（缺钾/赤枯/飞虱/叶瘟/条锈…）会被全部丢弃；
 *   这里改为在 SQL 侧对 title/text 做 LIKE 打分检索：全部词 AND 优先，命中不足再 OR 兜底按匹配度排序。
 * - 「鉴别/症状/防治/剂量」这类泛词只用于排序加权，不作为限定词（否则会召回所有同类行）。
 */
export function splitQueryTerms(query: string): string[] {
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
export function selectSearchTerms(terms: string[]): { distinctive: string[]; weighted: string[] } {
  const distinctive = terms.filter((t) => GENERIC_TERMS[t] !== true);
  return { distinctive: distinctive.length > 0 ? distinctive : [...terms], weighted: terms };
}
