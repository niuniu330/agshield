/**
 * 本地知识库（＝用户资料库，ADR-0013 修订 / 票 44）：
 * 目录扫描 + 手动单文件；原地索引不复制；独立数据库 user-archive.db；
 * 中文 .docx / 中文文本层 PDF（pdfjs-dist + cmaps）/ .txt（UTF-8/GB18030）/ .md；
 * 扫描件明确拒收（不做 OCR）；.doc 明确不收并提示；FTS5 trigram + 查询侧规则加固。
 */
import { inflateRawSync } from "node:zlib";
import { readFileSync, existsSync, statSync, readdirSync, type Stats } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { getDocument, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { Db } from "./types.js";
import { getKv, newId, setKv } from "../db.js";
import { chunkDocument, MAX_CHUNKS } from "./user-chunk.js";
import {
  buildConcepts,
  ftsAndExpr,
  ftsOrExpr,
  likePattern,
  loadSynonymMap,
  makeSnippet,
  type QueryConcept,
  type SynonymMap,
} from "./user-query.js";

export interface ExtractResult {
  title: string;
  text: string;
}

const SUPPORTED = new Set([".docx", ".pdf", ".txt", ".md"]);
/** 解析/切块参数版本；变化时 scanDir 强制全量重索引。 */
export const USER_ARCHIVE_INDEX_VERSION = 2;

const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// .docx 解析：ZIP 中央目录 + document.xml；保留标题层级、表格行、换行、字符实体
// ---------------------------------------------------------------------------

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function paragraphText(pXml: string): string {
  let out = "";
  const re = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>|<w:cr\s*\/>/g;
  for (const m of pXml.matchAll(re)) {
    if (m[1] !== undefined) out += decodeXmlEntities(m[1]);
    else if (m[0].startsWith("<w:tab")) out += "\t";
    else out += "\n";
  }
  return out.trim();
}

function headingLevel(pXml: string): number {
  const style = /<w:pStyle\s+w:val="([^"]+)"/.exec(pXml)?.[1] ?? "";
  // Word 内置标题样式：Heading1 / 标题 1 / 中文版内置样式 id 为 "1".."6"
  const hm = /^heading\s*(\d)$/i.exec(style) ?? /^标题\s*(\d)$/.exec(style) ?? /^([1-6])$/.exec(style);
  if (hm) return Math.min(6, Math.max(1, Number(hm[1])));
  if (/^title$/i.test(style)) return 1;
  const outline = /<w:outlineLvl\s+w:val="(\d+)"/.exec(pXml)?.[1];
  // outlineLvl 0..5 = 标题 1..6；9（正文级别）等不是标题
  if (outline !== undefined) {
    const level = Number(outline);
    if (level >= 0 && level <= 5) return level + 1;
  }
  return 0;
}

function extractDocx(bytes: Buffer): ExtractResult {
  // 找 EOCD
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是有效的 .docx（找不到 ZIP 结尾）");
  const count = bytes.readUInt16LE(eocd + 10);
  let cdOffset = bytes.readUInt32LE(eocd + 16);
  const entries = new Map<string, { method: number; dataOffset: number; compressed: number }>();
  for (let i = 0; i < count; i++) {
    if (bytes.readUInt32LE(cdOffset) !== 0x02014b50) break;
    const method = bytes.readUInt16LE(cdOffset + 10);
    const compressed = bytes.readUInt32LE(cdOffset + 20);
    const nameLen = bytes.readUInt16LE(cdOffset + 28);
    const extraLen = bytes.readUInt16LE(cdOffset + 30);
    const commentLen = bytes.readUInt16LE(cdOffset + 32);
    const localOffset = bytes.readUInt32LE(cdOffset + 42);
    const name = bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString("utf8");
    // 本地头：跳过 30 字节固定段 + nameLen + extraLen（本地头的 extra 可能与中央目录不同）
    const lNameLen = bytes.readUInt16LE(localOffset + 26);
    const lExtraLen = bytes.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + lNameLen + lExtraLen;
    entries.set(name, { method, dataOffset, compressed });
    cdOffset += 46 + nameLen + extraLen + commentLen;
  }
  const doc = entries.get("word/document.xml");
  if (!doc) throw new Error(".docx 缺少 word/document.xml");
  const raw = bytes.subarray(doc.dataOffset, doc.dataOffset + doc.compressed);
  const xml = doc.method === 8 ? inflateRawSync(raw).toString("utf8") : raw.toString("utf8");
  const lines: string[] = [];
  // 表格优先（单元格内段落不再单独输出）；段落自闭合跳过
  const tokenRe = /<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>|<w:p(?:\s[^>]*)?\/>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;
  for (const m of xml.matchAll(tokenRe)) {
    const tok = m[0];
    if (tok.startsWith("<w:tbl")) {
      const rows = tok.split(/<w:tr(?:\s[^>]*)?>/).slice(1);
      for (const row of rows) {
        const cells = row
          .split(/<w:tc(?:\s[^>]*)?>/)
          .slice(1)
          .map((tc) => {
            const ps = [...tc.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)]
              .map((x) => paragraphText(x[0]).replace(/\s*\n\s*/g, " "))
              .filter(Boolean);
            return ps.join(" ");
          });
        const line = cells.join(" | ").trim();
        if (line.replace(/\|/g, "").trim().length > 0) lines.push(line);
      }
      continue;
    }
    if (tok.endsWith("/>")) continue;
    const text = paragraphText(tok).replace(/\s*\n\s*/g, " ").trim();
    if (!text) continue;
    const level = headingLevel(tok);
    // 误用大纲级别的长段落不当标题（避免章节前缀过长）
    lines.push(level > 0 && text.length <= 24 ? `${"#".repeat(level)} ${text}` : text);
  }
  if (lines.length === 0) throw new Error("未解析到文本内容");
  return { title: "", text: lines.join("\n") };
}

// ---------------------------------------------------------------------------
// PDF 解析：pdfjs-dist + cmaps/standard_fonts（支持中文 ToUnicode / Identity-H / UniGB-UCS2）
// ---------------------------------------------------------------------------

async function extractPdf(bytes: Buffer): Promise<ExtractResult> {
  const pkgDir = path.dirname(require.resolve("pdfjs-dist/package.json"));
  const loadingTask = getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: `${path.join(pkgDir, "cmaps")}/`,
    cMapPacked: true,
    standardFontDataUrl: `${path.join(pkgDir, "standard_fonts")}/`,
    wasmUrl: `${path.join(pkgDir, "wasm")}/`,
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  let doc: PDFDocumentProxy;
  try {
    doc = await loadingTask.promise;
  } catch (err) {
    const name = (err as { name?: string } | null)?.name ?? "";
    if (name === "PasswordException") throw new Error("该 PDF 已加密，无法读取文字层。");
    if (name === "InvalidPDFException") throw new Error("不是有效的 PDF 或文件已损坏。");
    throw new Error(`PDF 解析失败：${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    const pages: string[] = [];
    let totalChars = 0;
    const pageCount = Math.min(doc.numPages ?? 0, 3000);
    for (let n = 1; n <= pageCount; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let pageText = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        pageText += item.str;
        if ("hasEOL" in item && item.hasEOL) pageText += "\n";
      }
      pageText = pageText.replace(/[ \t]+\n/g, "\n").trim();
      totalChars += pageText.replace(/\s+/g, "").length;
      pages.push(pageText);
    }
    if (totalChars < 20) {
      throw new Error("该 PDF 没有可提取的文字层（可能是扫描件）。扫描件不受支持，也不做 OCR。");
    }
    const raw = pages.join("\f");
    let bad = 0;
    for (const ch of raw) {
      const code = ch.codePointAt(0) ?? 0;
      if (code === 0xfffd || code <= 0x08 || (code >= 0x0e && code <= 0x1f) || (code >= 0xe000 && code <= 0xf8ff)) bad += 1;
    }
    const nonSpace = raw.replace(/\s+/g, "").length;
    if (nonSpace > 0 && bad / nonSpace > 0.1) {
      throw new Error("该 PDF 的文字层无法可靠提取（字体编码异常），已拒收（不做 OCR）。");
    }
    const text = raw.replace(/\n{3,}/g, "\n\n").replace(/\f{2,}/g, "\f");
    return { title: "", text };
  } finally {
    try {
      await loadingTask.destroy();
    } catch {
      /* 忽略 */
    }
  }
}

// ---------------------------------------------------------------------------
// TXT / MD：UTF-8 优先，乱码时回退 GB18030；处理 UTF-16 BOM
// ---------------------------------------------------------------------------

function readTextFile(file: string): string {
  const buf = readFileSync(file);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf.subarray(2));
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(buf);
  const bad = (utf8.match(/\uFFFD/g) ?? []).length;
  if (bad > 0 && bad / Math.max(1, utf8.length) > 0.002) {
    try {
      return new TextDecoder("gb18030", { fatal: true }).decode(buf);
    } catch {
      /* 保留 utf8 */
    }
  }
  return utf8;
}

async function extractAny(file: string): Promise<ExtractResult> {
  const ext = path.extname(file).toLowerCase();
  const base = path.basename(file);
  if (ext === ".txt" || ext === ".md") {
    const text = readTextFile(file).replace(/^\uFEFF/, "");
    return { title: base.replace(/\.(txt|md)$/i, ""), text };
  }
  const bytes = readFileSync(file);
  const r = ext === ".docx" ? extractDocx(bytes) : await extractPdf(bytes);
  if (!r.title) r.title = base.replace(/\.(docx|pdf)$/i, "");
  return r;
}

// ---------------------------------------------------------------------------
// 索引与扫描
// ---------------------------------------------------------------------------

interface SearchRow {
  id: string;
  doc_id: string;
  title: string;
  text: string;
  ref: string;
  path: string;
}

interface DocListRow {
  id: string;
  path: string;
  title: string;
  chunk_count: number;
  status: string;
}

interface InvalidDocRow {
  id: string;
  path: string;
  reason: string | null;
  status: string;
}

export interface UserArchiveStatus {
  dir?: string;
  docs: number;
  chunks: number;
  invalidCount: number;
  truncatedCount: number;
  lastScanAt?: number;
  docsList: Array<{ docId: string; path: string; title: string; chunks: number; status: "ok" | "truncated" }>;
  invalidDocs: Array<{ docId: string; path: string; reason: string; status?: "missing" | "failed" }>;
}

function defaultAssetsDir(): string | undefined {
  const env = process.env.AGRI_ASSETS_DIR;
  if (env) return env;
  for (const rel of ["../../../../../assets", "../../../../assets"]) {
    const p = path.resolve(import.meta.dirname, rel);
    if (existsSync(p)) return p;
  }
  return undefined;
}

export class UserArchive {
  private synonyms: SynonymMap | null = null;
  private readonly assetsDir: string | undefined;

  constructor(
    private db: Db,
    private dir: string | undefined,
    assetsDir?: string,
  ) {
    this.assetsDir = assetsDir ?? defaultAssetsDir();
  }

  setDir(dir: string | undefined): void {
    this.dir = dir;
  }

  private synonymMap(): SynonymMap {
    if (!this.synonyms) this.synonyms = loadSynonymMap(this.assetsDir);
    return this.synonyms;
  }

  status(): UserArchiveStatus {
    const ok = this.db.raw
      .prepare("SELECT COUNT(*) AS c, COALESCE(SUM(chunk_count),0) AS chunks FROM user_doc WHERE status IN ('ok','truncated')")
      .get() as { c: number; chunks: number };
    const truncated = this.db.raw.prepare("SELECT COUNT(*) AS c FROM user_doc WHERE status='truncated'").get() as { c: number };
    const docsList = this.db.raw
      .prepare("SELECT id, path, title, chunk_count, status FROM user_doc WHERE status IN ('ok','truncated') ORDER BY indexed_at DESC, path")
      .all() as unknown as DocListRow[];
    const invalid = this.db.raw
      .prepare("SELECT id, path, reason, status FROM user_doc WHERE status IN ('missing','failed') ORDER BY path")
      .all() as unknown as InvalidDocRow[];
    const last = getKv(this.db, "archive_last_scan");
    return {
      dir: this.dir,
      docs: ok.c,
      chunks: ok.chunks,
      invalidCount: invalid.length,
      truncatedCount: truncated.c,
      invalidDocs: invalid.map((r) => ({
        docId: r.id,
        path: r.path,
        reason: r.reason ?? "失效",
        status: r.status === "missing" ? "missing" : "failed",
      })),
      docsList: docsList.map((r) => ({
        docId: r.id,
        path: r.path,
        title: r.title,
        chunks: r.chunk_count,
        status: r.status === "truncated" ? "truncated" : "ok",
      })),
      lastScanAt: last ? Number(last) : undefined,
    };
  }

  /** 扫描目录并增量索引（原地、不复制）。 */
  async scanDir(dir?: string): Promise<{ added: number; failed: number; skipped: number; messages: string[] }> {
    if (dir) this.dir = dir;
    const messages: string[] = [];
    let added = 0;
    let failed = 0;
    let skipped = 0;
    if (!this.dir || !existsSync(this.dir)) {
      return { added: 0, failed: 0, skipped: 0, messages: ["未设置资料目录或目录不存在"] };
    }
    const force = getKv(this.db, "archive_index_version") !== String(USER_ARCHIVE_INDEX_VERSION);
    const files: string[] = [];
    const legacyDoc: string[] = [];
    this.walk(this.dir, files, legacyDoc, 0);
    for (const file of files) {
      const st = statSync(file);
      const existing = this.db.raw
        .prepare("SELECT id, size, mtime, status, index_version FROM user_doc WHERE path = ?")
        .get(file) as { id: string; size: number; mtime: number; status: string; index_version: number } | undefined;
      const reusable =
        existing &&
        (existing.status === "ok" || existing.status === "truncated") &&
        existing.size === st.size &&
        existing.mtime === st.mtimeMs &&
        existing.index_version === USER_ARCHIVE_INDEX_VERSION;
      if (!force && reusable) {
        skipped += 1;
        continue;
      }
      try {
        await this.indexFile(file, st, existing?.id);
        added += 1;
      } catch (err) {
        failed += 1;
        const msg = err instanceof Error ? err.message : String(err);
        messages.push(`${path.basename(file)}：${msg}`);
        this.markFailed(file, st, msg, existing?.id);
      }
    }
    if (legacyDoc.length > 0) {
      messages.push(`旧版 Word 文件（.doc）不支持，请另存为 .docx：${legacyDoc.map((p) => path.basename(p)).join("、")}`);
    }
    // 失效引用：库里 ok/truncated 但文件没了
    const all = this.db.raw
      .prepare("SELECT id, path FROM user_doc WHERE status IN ('ok','truncated')")
      .all() as unknown as Array<{ id: string; path: string }>;
    let invalid = 0;
    for (const doc of all) {
      if (!existsSync(doc.path)) {
        this.db.raw.prepare("UPDATE user_doc SET status='missing', reason=? WHERE id=?").run("文件已被移动或删除", doc.id);
        this.removeChunks(doc.id);
        invalid += 1;
      }
    }
    setKv(this.db, "archive_last_scan", String(Date.now()));
    setKv(this.db, "archive_index_version", String(USER_ARCHIVE_INDEX_VERSION));
    if (invalid > 0) messages.push(`${invalid} 个文档失效（文件被移动/删除），已显式标记`);
    return { added, failed, skipped, messages };
  }

  /** 手动单文件（原地索引）。 */
  async addFile(file: string): Promise<{ ok: boolean; message: string }> {
    const ext = path.extname(file).toLowerCase();
    if (ext === ".doc") {
      return { ok: false, message: "旧版 Word 格式（.doc）不支持，请另存为 .docx" };
    }
    if (!SUPPORTED.has(ext)) {
      return { ok: false, message: `不支持的格式 ${ext}（支持 .docx / 带文字层的中文 PDF / .txt / .md；扫描件拒收，不做 OCR）` };
    }
    const st = statSync(file);
    const existing = this.db.raw.prepare("SELECT id FROM user_doc WHERE path = ?").get(file) as { id: string } | undefined;
    try {
      await this.indexFile(file, st, existing?.id);
      return { ok: true, message: "已索引" };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.markFailed(file, st, msg, existing?.id);
      return { ok: false, message: msg };
    }
  }

  removeDoc(id: string): void {
    this.db.raw.prepare("DELETE FROM user_doc WHERE id = ?").run(id);
    this.removeChunks(id);
  }

  private removeChunks(docId: string): void {
    this.db.raw.prepare("DELETE FROM kb_user_fts WHERE doc_id = ?").run(docId);
  }

  private markFailed(file: string, st: { size: number; mtimeMs: number }, reason: string, existingId?: string): void {
    const id = existingId ?? newId("udoc");
    this.db.raw
      .prepare(
        `INSERT INTO user_doc (id, path, title, size, mtime, chunk_count, status, reason, indexed_at, index_version)
         VALUES (?, ?, ?, ?, ?, 0, 'failed', ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET status='failed', reason=excluded.reason, mtime=excluded.mtime, index_version=excluded.index_version`,
      )
      .run(id, file, path.basename(file), st.size, st.mtimeMs, reason, Date.now(), USER_ARCHIVE_INDEX_VERSION);
    if (existingId) this.removeChunks(existingId);
  }

  private async indexFile(file: string, st: { size: number; mtimeMs: number }, existingId?: string): Promise<void> {
    const r = await extractAny(file);
    const { chunks, truncated } = chunkDocument(r.title, path.basename(file), r.text);
    if (chunks.length === 0) throw new Error("未提取到文本内容");
    const id = existingId ?? newId("udoc");
    this.removeChunks(id);
    const insert = this.db.raw.prepare("INSERT INTO kb_user_fts (id, doc_id, title, text, ref, path) VALUES (?, ?, ?, ?, ?, ?)");
    chunks.forEach((c, i) => {
      insert.run(`${id}:${i}`, id, c.title, c.text, c.ref, file);
    });
    const status = truncated ? "truncated" : "ok";
    const reason = truncated ? `文档过长，仅索引前 ${MAX_CHUNKS} 个片段` : null;
    this.db.raw
      .prepare(
        `INSERT INTO user_doc (id, path, title, size, mtime, chunk_count, status, reason, indexed_at, index_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET title=excluded.title, size=excluded.size, mtime=excluded.mtime,
           chunk_count=excluded.chunk_count, status=excluded.status, reason=excluded.reason,
           indexed_at=excluded.indexed_at, index_version=excluded.index_version`,
      )
      .run(id, file, r.title, st.size, st.mtimeMs, chunks.length, status, reason, Date.now(), USER_ARCHIVE_INDEX_VERSION);
  }

  private walk(dir: string, out: string[], legacyDoc: string[], depth: number): void {
    if (depth > 4) return;
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith(".") || name.startsWith("$")) continue;
      const p = path.join(dir, name);
      let st: Stats;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        this.walk(p, out, legacyDoc, depth + 1);
      } else {
        const ext = path.extname(name).toLowerCase();
        if (ext === ".doc") legacyDoc.push(p);
        else if (SUPPORTED.has(ext)) out.push(p);
      }
    }
  }

  private missingNotice(): string | null {
    const row = this.db.raw
      .prepare("SELECT COUNT(*) AS c FROM user_doc WHERE status IN ('missing','failed','truncated')")
      .get() as { c: number };
    if (row.c === 0) return null;
    return `[本地知识库状态] 另有 ${row.c} 份失效/失败/截断文档未完整参与检索（可重新扫描或移除条目）。`;
  }

  private ftsQuery(expr: string, limit: number): SearchRow[] {
    return this.db.raw
      .prepare(
        `SELECT id, doc_id, title, text, ref, path, bm25(kb_user_fts, 0, 0, 5.0, 1.0, 0, 0) AS score
         FROM kb_user_fts WHERE kb_user_fts MATCH ? ORDER BY score LIMIT ?`,
      )
      .all(expr, limit) as unknown as SearchRow[];
  }

  private likeQuery(concepts: QueryConcept[], limit: number): SearchRow[] {
    const seen = new Map<string, { row: SearchRow; groups: Set<number> }>();
    concepts.forEach((c, gi) => {
      for (const term of c.words) {
        const pat = likePattern(term);
        const rows = this.db.raw
          .prepare(
            `SELECT id, doc_id, title, text, ref, path FROM kb_user_fts
             WHERE title LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\' LIMIT ?`,
          )
          .all(pat, pat, limit) as unknown as SearchRow[];
        for (const r of rows) {
          const cur = seen.get(r.id);
          if (cur) cur.groups.add(gi);
          else seen.set(r.id, { row: r, groups: new Set([gi]) });
        }
      }
    });
    return [...seen.values()].sort((a, b) => b.groups.size - a.groups.size).map((x) => x.row);
  }

  /** 检索（archive_search 的 user-archive 面）：停用词/同义词/滑窗/AND→OR/LIKE 转义合并；失效状态显式露出。 */
  search(query: string, limit = 5): Array<{ id: string; title: string; snippet: string; ref: string; path: string }> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const concepts = buildConcepts(trimmed, this.synonymMap());
    if (concepts.length === 0) return [];
    const fetchLimit = Math.max(limit * 3, 12);
    const collected = new Map<string, SearchRow>();
    const addRows = (rows: SearchRow[]): void => {
      for (const r of rows) if (!collected.has(r.id)) collected.set(r.id, r);
    };
    const andExpr = ftsAndExpr(concepts);
    const orExpr = ftsOrExpr(concepts);
    if (andExpr) {
      addRows(this.ftsQuery(andExpr, fetchLimit));
      if (collected.size < limit && orExpr && orExpr !== andExpr) addRows(this.ftsQuery(orExpr, fetchLimit));
    } else if (orExpr) {
      addRows(this.ftsQuery(orExpr, fetchLimit));
    }
    if (collected.size < limit) {
      // 短词（1–2 字）或无长词命中：LIKE 逐词查（转义 %/_），按命中概念组数合并
      const targets = collected.size === 0 ? concepts : concepts.filter((c) => c.ftsWords.length === 0);
      if (targets.length > 0) addRows(this.likeQuery(targets, fetchLimit));
    }
    // 同文档多片段折叠：每文档最多 2 条
    const perDoc = new Map<string, number>();
    const folded: SearchRow[] = [];
    for (const r of collected.values()) {
      const n = perDoc.get(r.doc_id) ?? 0;
      if (n >= 2) continue;
      perDoc.set(r.doc_id, n + 1);
      folded.push(r);
      if (folded.length >= limit) break;
    }
    const allTerms = concepts.flatMap((c) => c.words);
    let results = folded.map((r) => ({
      id: r.doc_id,
      title: r.title,
      snippet: makeSnippet(r.text, allTerms),
      ref: r.ref,
      path: r.path,
    }));
    const notice = this.missingNotice();
    if (notice) {
      const lastIdx = results.length - 1;
      const last = results[lastIdx];
      if (last) {
        results[lastIdx] = { ...last, snippet: `${last.snippet}\n\n${notice}` };
      } else {
        results = [
          {
            id: "archive-status",
            title: "本地知识库状态提示（无命中）",
            snippet: notice,
            ref: "本地知识库状态",
            path: "",
          },
        ];
      }
    }
    return results;
  }
}
