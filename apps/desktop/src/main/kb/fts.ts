/** 知识库 FTS 查询构造（官方库 / 本地库共用）：trigram 需要 ≥3 字，多词 OR 放宽召回，LIKE 按词长回退。 */
export function splitQueryTerms(query: string): string[] {
  return query
    .replace(/["'`]/g, " ")
    .split(/[\s,，、;；]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** trigram FTS MATCH 表达式：只用 ≥3 字的词，OR 连接；没有可用词返回 null。 */
export function ftsMatchExpr(terms: string[]): string | null {
  const usable = terms.filter((t) => t.length >= 3);
  return usable.length > 0 ? usable.map((t) => `"${t}"`).join(" OR ") : null;
}

/** LIKE 回退顺序：长词优先（2 字词也能命中）。 */
export function likeTerms(terms: string[]): string[] {
  return [...terms].sort((a, b) => b.length - a.length);
}
