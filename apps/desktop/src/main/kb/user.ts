/**
 * 本地知识库（＝用户资料库，ADR-0013）：目录扫描 + 手动单文件；
 * 原地索引不复制；Word 与文本层 PDF（扫描件明确拒收，不做 OCR）；
 * FTS5 trigram；失效引用显式露出 + 重扫描自愈。
 * .docx / PDF 解析为纯 Node 最小实现（零依赖）；失败给明确报错。
 */
import { inflateRawSync, inflateSync } from "node:zlib";
import { readFileSync, existsSync, statSync, readdirSync } from "node:fs";
import path from "node:path";
import type { Db } from "./types.js";
import { newId } from "../db.js";
import { ftsMatchExpr, likeTerms, splitQueryTerms } from "./fts.js";

export interface ExtractResult {
  title: string;
  text: string;
}

export interface UserDocStatus {
  id: string;
  path: string;
  title: string;
  size: number;
  chunks: number;
  status: "ok" | "missing" | "failed";
  reason?: string;
}

const SUPPORTED = new Set([".docx", ".pdf", ".txt", ".md"]);

// ---------------------------------------------------------------------------
// .docx 最小解析：ZIP 中央目录 + inflate document.xml + 取 w:t 文本
// ---------------------------------------------------------------------------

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
  // 取 w:t 段落文本；w:p 为段落分隔
  const paragraphs = xml.split(/<w:p[ >]/);
  const lines: string[] = [];
  for (const p of paragraphs) {
    const texts = [...p.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => decodeXmlEntities(m[1] ?? ""));
    const line = texts.join("").trim();
    if (line) lines.push(line);
  }
  if (lines.length === 0) throw new Error("未解析到文本内容");
  return { title: "", text: lines.join("\n") };
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

// ---------------------------------------------------------------------------
// PDF 文本层最小解析：FlateDecode 流 + Tj/TJ 操作符（CID 字体复杂编码如实拒收）
// ---------------------------------------------------------------------------

function extractPdf(bytes: Buffer): ExtractResult {
  // 流对象定位：stream ... endstream
  const pieces: string[] = [];
  const latin = Buffer.from(bytes);
  let idx = 0;
  let found = 0;
  while (true) {
    const streamStart = latin.indexOf("stream", idx);
    if (streamStart < 0) break;
    let dataStart = streamStart + 6;
    if (latin[dataStart] === 0x0d) dataStart += 1;
    if (latin[dataStart] === 0x0a) dataStart += 1;
    const streamEnd = latin.indexOf("endstream", dataStart);
    if (streamEnd < 0) break;
    idx = streamEnd + 9;
    // 向前找流头是否 Flate
    const headStart = Math.max(0, streamStart - 400);
    const head = latin.subarray(headStart, streamStart).toString("latin1");
    if (!/\/Filter\s*\/FlateDecode/.test(head)) continue;
    let raw: Buffer;
    try {
      raw = inflateSync(latin.subarray(dataStart, streamEnd));
    } catch {
      try {
        raw = inflateRawSync(latin.subarray(dataStart, streamEnd));
      } catch {
        continue;
      }
    }
    const content = raw.toString("latin1");
    if (!/(Tj|TJ)/.test(content)) continue;
    found += 1;
    // 取括号字符串（简单 WinAnsi）；十六进制串跳过（CID 编码另行拒收）
    for (const m of content.matchAll(/\((?:\\.|[^\\()])*\)/g)) {
      const s = (m[0] ?? "")
        .slice(1, -1)
        .replace(/\\([nrtbf()\\])/g, (_, c: string) => ({ n: "\n", r: "\n", t: " ", b: "", f: "", "(": "(", ")": ")", "\\": "\\" })[c] ?? c);
      if (s.trim().length > 0) pieces.push(s);
    }
    // 检查是否 CID（Identity-H）为主 —— 无法可靠解码时如实拒收
    if (/Identity-H|GB-EUC|UniGB-UCS2/.test(content) || /Identity-H|UniGB/.test(head)) {
      pieces.length = 0;
      found = 0;
      throw new Error("该 PDF 使用了 CID/中文字体编码，v1 无法可靠提取文字层（不做 OCR）。请用支持复制文本的 PDF 或转存后重试。");
    }
  }
  if (found === 0 || pieces.length === 0) {
    throw new Error("该 PDF 没有可提取的文字层（可能是扫描件）。扫描件不受支持，也不做 OCR。");
  }
  const text = pieces.join("\n").replace(/\n{3,}/g, "\n\n");
  return { title: "", text };
}

// ---------------------------------------------------------------------------
// 索引与扫描
// ---------------------------------------------------------------------------

function extractAny(file: string): ExtractResult {
  const ext = path.extname(file).toLowerCase();
  const base = path.basename(file);
  if (ext === ".txt" || ext === ".md") {
    const text = readFileSync(file, "utf8");
    return { title: base.replace(/\.(txt|md)$/i, ""), text };
  }
  const bytes = readFileSync(file);
  const r = ext === ".docx" ? extractDocx(bytes) : extractPdf(bytes);
  if (!r.title) r.title = base.replace(/\.(docx|pdf)$/i, "");
  return r;
}

function chunkText(text: string, size = 600, overlap = 60): string[] {
  const chunks: string[] = [];
  let i = 0;
  while (i < text.length) {
    chunks.push(text.slice(i, i + size));
    i += size - overlap;
    if (chunks.length > 400) break; // 单文档上限，防失控
  }
  return chunks.filter((c) => c.trim().length > 0);
}

export class UserArchive {
  constructor(
    private db: Db,
    private dir: string | undefined,
  ) {}

  setDir(dir: string | undefined): void {
    this.dir = dir;
  }

  status(): { dir?: string; docs: number; chunks: number; invalidCount: number; lastScanAt?: number; invalidDocs: Array<{ docId: string; path: string; reason: string }> } {
    const docs = this.db.raw.prepare("SELECT COUNT(*) AS c FROM user_doc WHERE status='ok'").get() as { c: number };
    const chunks = this.db.raw.prepare("SELECT COALESCE(SUM(chunk_count),0) AS c FROM user_doc WHERE status='ok'").get() as { c: number };
    const invalid = this.db.raw
      .prepare("SELECT id, path, reason FROM user_doc WHERE status != 'ok'")
      .all() as Array<{ id: string; path: string; reason: string | null }>;
    const last = this.db.raw.prepare("SELECT value FROM kv WHERE key='archive_last_scan'").get() as { value: string } | undefined;
    return {
      dir: this.dir,
      docs: docs.c,
      chunks: chunks.c,
      invalidCount: invalid.length,
      invalidDocs: invalid.map((r) => ({ docId: r.id, path: r.path, reason: r.reason ?? "失效" })),
      lastScanAt: last?.value ? Number(last.value) : undefined,
    };
  }

  /** 扫描目录并增量索引（原地、不复制）。 */
  scanDir(dir?: string): { added: number; failed: number; skipped: number; messages: string[] } {
    if (dir) this.dir = dir;
    const messages: string[] = [];
    let added = 0;
    let failed = 0;
    let skipped = 0;
    if (!this.dir || !existsSync(this.dir)) {
      return { added: 0, failed: 0, skipped: 0, messages: ["未设置资料目录或目录不存在"] };
    }
    const files = this.walk(this.dir);
    for (const file of files) {
      const st = statSync(file);
      const existing = this.db.raw.prepare("SELECT id, size, mtime, status FROM user_doc WHERE path = ?").get(file) as
        | { id: string; size: number; mtime: number; status: string }
        | undefined;
      if (existing && existing.status === "ok" && existing.size === st.size && existing.mtime === st.mtimeMs) {
        skipped += 1;
        continue;
      }
      try {
        this.indexFile(file, st, existing?.id);
        added += 1;
      } catch (err) {
        failed += 1;
        messages.push(`${path.basename(file)}：${err instanceof Error ? err.message : String(err)}`);
        this.markFailed(file, st, err instanceof Error ? err.message : String(err), existing?.id);
      }
    }
    // 失效引用：库里 ok 但文件没了
    const all = this.db.raw.prepare("SELECT id, path FROM user_doc WHERE status='ok'").all() as Array<{ id: string; path: string }>;
    let invalid = 0;
    for (const doc of all) {
      if (!existsSync(doc.path)) {
        this.db.raw.prepare("UPDATE user_doc SET status='missing', reason=? WHERE id=?").run("文件已被移动或删除", doc.id);
        this.removeChunks(doc.id);
        invalid += 1;
      }
    }
    this.db.raw.prepare("INSERT INTO kv (key, value) VALUES ('archive_last_scan', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(Date.now()));
    if (invalid > 0) messages.push(`${invalid} 个文档失效（文件被移动/删除），已显式标记`);
    return { added, failed, skipped, messages };
  }

  /** 手动单文件（原地索引）。 */
  addFile(file: string): { ok: boolean; message: string } {
    const ext = path.extname(file).toLowerCase();
    if (!SUPPORTED.has(ext)) {
      return { ok: false, message: `不支持的格式 ${ext}（支持 Word/带文字层 PDF/TXT/MD；扫描件拒收，不做 OCR）` };
    }
    const st = statSync(file);
    const existing = this.db.raw.prepare("SELECT id FROM user_doc WHERE path = ?").get(file) as { id: string } | undefined;
    try {
      this.indexFile(file, st, existing?.id);
      return { ok: true, message: "已索引" };
    } catch (err) {
      this.markFailed(file, st, err instanceof Error ? err.message : String(err), existing?.id);
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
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
        "INSERT INTO user_doc (id, path, title, size, mtime, chunk_count, status, reason, indexed_at) VALUES (?, ?, ?, ?, ?, 0, 'failed', ?, ?) ON CONFLICT(path) DO UPDATE SET status='failed', reason=excluded.reason, mtime=excluded.mtime",
      )
      .run(id, file, path.basename(file), st.size, st.mtimeMs, reason, Date.now());
    if (existingId) this.removeChunks(existingId);
  }

  private indexFile(file: string, st: { size: number; mtimeMs: number }, existingId?: string): void {
    const r = extractAny(file);
    const chunks = chunkText(r.text);
    if (chunks.length === 0) throw new Error("未提取到文本内容");
    const id = existingId ?? newId("udoc");
    this.removeChunks(id);
    const insert = this.db.raw.prepare(
      "INSERT INTO kb_user_fts (id, doc_id, title, text, ref, path) VALUES (?, ?, ?, ?, ?, ?)",
    );
    chunks.forEach((c, i) => {
      insert.run(`${id}:${i}`, id, r.title, c, `${path.basename(file)} · 片段 ${i + 1}`, file);
    });
    this.db.raw
      .prepare(
        "INSERT INTO user_doc (id, path, title, size, mtime, chunk_count, status, indexed_at) VALUES (?, ?, ?, ?, ?, ?, 'ok', ?) ON CONFLICT(path) DO UPDATE SET size=excluded.size, mtime=excluded.mtime, chunk_count=excluded.chunk_count, status='ok', reason=NULL, indexed_at=excluded.indexed_at",
      )
      .run(id, file, r.title, st.size, st.mtimeMs, chunks.length, Date.now());
  }

  private walk(dir: string, depth = 0): string[] {
    if (depth > 4) return [];
    const out: string[] = [];
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return out;
    }
    for (const name of entries) {
      if (name.startsWith(".") || name.startsWith("$")) continue;
      const p = path.join(dir, name);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) out.push(...this.walk(p, depth + 1));
      else if (SUPPORTED.has(path.extname(name).toLowerCase())) out.push(p);
    }
    return out;
  }

  /** 检索（archive_search 的 user-archive 面）。 */
  search(query: string, limit = 5): Array<{ id: string; title: string; snippet: string; ref: string; path: string }> {
    const terms = splitQueryTerms(query);
    if (terms.length === 0) return [];
    type Row = { id: string; doc_id: string; title: string; text: string; ref: string; path: string; score?: number };
    let rows: Row[] = [];
    const q = ftsMatchExpr(terms);
    if (q) {
      rows = this.db.raw
        .prepare(
          `SELECT id, doc_id, title, text, ref, path, bm25(kb_user_fts) AS score FROM kb_user_fts
           WHERE kb_user_fts MATCH ? ORDER BY score LIMIT ?`,
        )
        .all(q, limit) as Row[];
    }
    if (rows.length === 0) {
      for (const term of likeTerms(terms)) {
        const like = `%${term}%`;
        rows = this.db.raw
          .prepare("SELECT id, doc_id, title, text, ref, path FROM kb_user_fts WHERE title LIKE ? OR text LIKE ? LIMIT ?")
          .all(like, like, limit) as Row[];
        if (rows.length > 0) break;
      }
    }
    return rows.map((r) => ({ id: r.doc_id, title: r.title, snippet: r.text.slice(0, 700), ref: r.ref, path: r.path }));
  }
}
