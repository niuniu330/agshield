/**
 * 本地知识库查询处理（票 44，独立于官方库 fts.ts）：
 * 口语停用词剥离、同义词/别名扩展（词表由官方知识库 seam 的 lexicon() 注入）、
 * 3 字滑窗、FTS AND→OR、LIKE 转义、snippet 截取。
 * 本文件不读盘：同义词事实的唯一归属是 OfficialKb。
 */
import type { KbLexiconEntry } from "./official.js";

/** 口语疑问/填充词（不含"防治""症状"等检索实义词）；长词优先替换。 */
const STOP_WORDS = [
  "怎么防治",
  "怎么治",
  "怎么处理",
  "怎么办",
  "用什么药",
  "用什么",
  "怎么",
  "如何",
  "什么",
  "哪些",
  "有哪些",
  "是不是",
  "要不要",
  "可以吗",
  "多少",
  "一下",
  "这个",
  "那个",
  "请问",
  "的",
  "了",
  "吗",
  "呢",
  "啊",
  "吧",
].sort((a, b) => b.length - a.length);

export function cpLen(s: string): number {
  return [...s].length;
}

/** 拆分查询并剥离口语停用词；整段都是停用词时保留原词（避免空查询）。 */
export function splitLocalQuery(query: string): string[] {
  const raw = query
    .replace(/["'`]/g, " ")
    .split(/[\s,，、;；。！？!?]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const out: string[] = [];
  for (const seg of raw) {
    let stripped = seg;
    for (const w of STOP_WORDS) stripped = stripped.split(w).join(" ");
    const parts = stripped
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (parts.length > 0) out.push(...parts);
    else out.push(seg);
  }
  return [...new Set(out)];
}

export type SynonymMap = Map<string, string[]>;

/** 把官方词表（实体别名 / L0 土话词 / 药名别名）编译为双向同义词表：只读、不落库。 */
export function buildSynonymMap(entries: ReadonlyArray<KbLexiconEntry>): SynonymMap {
  const map = new Map<string, Set<string>>();
  const addBidirectional = (a: string, b: string): void => {
    const from = a.trim();
    const to = b.trim();
    if (!from || !to || from === to || from.length > 20 || to.length > 20) return;
    for (const [key, value] of [
      [from, to],
      [to, from],
    ] as const) {
      let set = map.get(key);
      if (!set) {
        set = new Set();
        map.set(key, set);
      }
      set.add(value);
    }
  };
  const addDirected = (from: string, to: string): void => {
    const a = from.trim();
    const b = to.trim();
    if (!a || !b || a === b || a.length > 20 || b.length > 20) return;
    let set = map.get(a);
    if (!set) {
      set = new Set();
      map.set(a, set);
    }
    set.add(b);
  };
  for (const e of entries) {
    const surface = e.surface.trim();
    if (e.kind) {
      if (surface.length > 12) continue;
      addDirected(surface, e.target);
    } else {
      addBidirectional(surface, e.target);
    }
  }
  const out: SynonymMap = new Map();
  for (const [k, v] of map) if (v.size > 0) out.set(k, [...v]);
  return out;
}

export interface QueryConcept {
  /** 原词 + 同义词（用于 LIKE 与 snippet 定位）。 */
  words: string[];
  /** ≥3 字的词 + 3 字滑窗（用于 FTS trigram）。 */
  ftsWords: string[];
}

function trigramWindows(word: string): string[] {
  const cps = [...word];
  const out: string[] = [];
  for (let i = 0; i + 3 <= cps.length && out.length < 8; i++) out.push(cps.slice(i, i + 3).join(""));
  return out;
}

/** 把查询拆成概念组：组内同义词 OR，组间 AND。 */
export function buildConcepts(query: string, synonyms: SynonymMap): QueryConcept[] {
  const terms = splitLocalQuery(query);
  return terms.map((term) => {
    const words = [...new Set([term, ...(synonyms.get(term) ?? [])])];
    const ftsWords: string[] = [];
    for (const w of words) {
      if (cpLen(w) >= 3) {
        ftsWords.push(w);
        if (cpLen(w) >= 4) ftsWords.push(...trigramWindows(w));
      }
    }
    return { words, ftsWords: [...new Set(ftsWords)] };
  });
}

function quoteFts(word: string): string {
  return `"${word.replace(/"/g, '""')}"`;
}

/** 组间 AND 表达式；没有可用长词返回 null。 */
export function ftsAndExpr(concepts: QueryConcept[]): string | null {
  const parts: string[] = [];
  for (const c of concepts) {
    const words = c.ftsWords;
    if (words.length === 0) continue;
    const only = words[0];
    if (words.length === 1 && only) parts.push(quoteFts(only));
    else parts.push(`(${words.map(quoteFts).join(" OR ")})`);
  }
  return parts.length > 0 ? parts.join(" AND ") : null;
}

/** 全部长词 OR 表达式（AND 命中不足时放宽）。 */
export function ftsOrExpr(concepts: QueryConcept[]): string | null {
  const all = [...new Set(concepts.flatMap((c) => c.ftsWords))];
  return all.length > 0 ? all.map(quoteFts).join(" OR ") : null;
}

/** LIKE 模式：转义 `%` / `_` / `\`（配合 ESCAPE '\'）。 */
export function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

/** 命中词上下文截取（去掉块前缀；无命中词时取开头）。 */
export function makeSnippet(text: string, terms: string[], radius = 90): string {
  const clean = text.replace(/^【文档：[^\n]*】\n?/, "");
  const lower = clean.toLowerCase();
  let pos = -1;
  for (const t of terms) {
    if (!t) continue;
    const p = lower.indexOf(t.toLowerCase());
    if (p >= 0 && (pos < 0 || p < pos)) pos = p;
  }
  if (pos < 0) return clean.length > 300 ? `${clean.slice(0, 300)}…` : clean;
  const start = Math.max(0, pos - radius);
  const end = Math.min(clean.length, pos + radius * 2);
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}
