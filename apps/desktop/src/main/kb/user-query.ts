/**
 * 本地知识库查询处理（票 44，独立于官方库 fts.ts）：
 * 口语停用词剥离、同义词/别名扩展（只读复用官方 L0 词表/实体别名/药名别名）、
 * 3 字滑窗、FTS AND→OR、LIKE 转义、snippet 截取。
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const CROPS = ["rice", "wheat", "maize"] as const;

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

/** 从官方词表构建同义词表（只读，不落库）：实体别名双向；L0 土话/别名/错误说法 → 实体名单向；药名别名双向。 */
export function loadSynonymMap(assetsDir: string | undefined): SynonymMap {
  const map = new Map<string, Set<string>>();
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
  const addBidirectional = (words: string[]): void => {
    const cleaned = [...new Set(words.map((w) => w.trim()).filter((w) => w.length >= 1 && w.length <= 20))];
    if (cleaned.length < 2) return;
    for (const a of cleaned) for (const b of cleaned) if (a !== b) addDirected(a, b);
  };
  if (!assetsDir) return new Map();
  const readJson = (p: string): unknown => {
    try {
      return JSON.parse(readFileSync(p, "utf8")) as unknown;
    } catch {
      return null;
    }
  };
  for (const crop of CROPS) {
    const entities = readJson(path.join(assetsDir, "knowledge", crop, "entities.json")) as
      | { entries?: Array<{ id?: string; name?: string; aliases?: string[] }> }
      | null;
    const entityName = new Map<string, string>();
    for (const e of entities?.entries ?? []) {
      if (typeof e.id === "string" && typeof e.name === "string") {
        entityName.set(e.id, e.name);
        addBidirectional([e.name, ...(Array.isArray(e.aliases) ? e.aliases : [])]);
      }
    }
    const l0 = readJson(path.join(assetsDir, "knowledge", crop, "l0-lexicon.json")) as
      | { entries?: Array<{ kind?: string; surface?: string; mapsToEntityIds?: string[] }> }
      | null;
    for (const e of l0?.entries ?? []) {
      if (!e.kind || !["别名", "土话", "错误说法"].includes(e.kind)) continue;
      const surface = typeof e.surface === "string" ? e.surface.trim() : "";
      if (!surface || surface.length > 12) continue;
      for (const id of Array.isArray(e.mapsToEntityIds) ? e.mapsToEntityIds : []) {
        const name = entityName.get(id);
        if (name) addDirected(surface, name);
      }
    }
  }
  const aliases = readJson(path.join(assetsDir, "knowledge", "shared", "pesticide-aliases.json")) as
    | { aliases?: Record<string, string> }
    | null;
  for (const [alias, standard] of Object.entries(aliases?.aliases ?? {})) {
    if (typeof alias === "string" && typeof standard === "string") addBidirectional([alias, standard]);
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
