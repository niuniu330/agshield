/** 共享工具：缓存路径、哈希、HTML 文本化、定位行号、规范输出。仅 Node 标准库。 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
export const DEFAULT_CACHE_DIR = path.join(REPO_ROOT, ".scratch/official-knowledge-base/.cache");
export const DEFAULT_OUT_DIR = path.join(REPO_ROOT, ".scratch/official-knowledge-base/.cache/parsed");
export const ACCESSED_AT = "2026-12-25";

export function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

export function sha256File(file) {
  return sha256(readFileSync(file));
}

export function readText(file) {
  return readFileSync(file, "utf8");
}

export function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n", "utf8");
}

export function cacheFile(cacheDir, name) {
  return path.join(cacheDir ?? DEFAULT_CACHE_DIR, name);
}

export function cacheInfo(cacheDir, name) {
  const file = cacheFile(cacheDir, name);
  if (!existsSync(file)) return { file, exists: false, bytes: 0, sha256: null };
  const st = statSync(file);
  return { file, exists: true, bytes: st.size, sha256: sha256File(file) };
}

/** 极简 HTML 解码（仅用于已缓存的官方页面/JSON 转义 HTML）。 */
export function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** HTML → 文本行（去 script/style，标签转换行，压缩空行）。 */
export function htmlToLines(html) {
  const stripped = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/td|\/table)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(stripped)
    .split(/\r?\n/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

export function htmlToText(html) {
  return htmlToLines(html).join("\n");
}

/**
 * 在文本中查找一段原文并返回 1-based 行号与所在行（行内空白压缩后匹配）。
 * 用于「引文必须逐字出现在缓存原文中」的校验；找不到返回 null。
 */
export function locateQuote(text, quote, { maxSnippetLines = 30 } = {}) {
  const norm = (s) => s.replace(/\s+/g, "");
  const lines = text.split(/\r?\n/);
  const q = norm(quote);
  if (!q) return null;
  // 先尝试单行匹配
  for (let i = 0; i < lines.length; i++) {
    if (norm(lines[i]).includes(q)) {
      return { line: i + 1, lineText: lines[i].trim() };
    }
  }
  // 跨行匹配：拼接后定位起点所在行
  const joined = lines.map(norm);
  let acc = "";
  const starts = [];
  for (let i = 0; i < joined.length; i++) {
    starts.push(acc.length);
    acc += joined[i];
  }
  const pos = acc.indexOf(q);
  if (pos < 0) return null;
  let startLine = 0;
  for (let i = 0; i < starts.length; i++) {
    if (starts[i] <= pos) startLine = i;
    else break;
  }
  let endLine = startLine;
  const endPos = pos + q.length;
  for (let i = 0; i < starts.length; i++) {
    if (starts[i] < endPos) endLine = i;
    else break;
  }
  if (endLine - startLine > maxSnippetLines) return null;
  return {
    line: startLine + 1,
    endLine: endLine + 1,
    lineText: lines.slice(startLine, endLine + 1).join(" ").replace(/\s+/g, " ").trim(),
  };
}

/** 把日期字段（2012-4-12）规范为 YYYY-MM-DD；失败返回 null。 */
export function normalizeDate(raw) {
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec((raw ?? "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** 统一全角/兼容字符 → ASCII（仅用于数值与标点解析，不改写入库原文的汉字语义）。 */
export function normalizeWidth(s) {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c === 0x1001b0 || c === 0x1001ba || c === 0x1000fc || c === 0x1000fd) out += ".";
    else if (c === 0xff27) out += "-";
    else if (c >= 0xff10 && c <= 0xff19) out += String.fromCharCode(c - 0xfee0);
    else if (c >= 0xff21 && c <= 0xff3a) out += String.fromCharCode(c - 0xfee0);
    else if (c >= 0xff41 && c <= 0xff5a) out += String.fromCharCode(c - 0xfee0);
    else if (c === 0xff0c) out += ",";
    else if (c === 0xff1a) out += ":";
    else if (c === 0xff1b) out += ";";
    else if (c === 0xff08) out += "(";
    else if (c === 0xff09) out += ")";
    else if (c === 0xff0d || c === 0x2013 || c === 0x2014) out += "-";
    else if (c === 0xff05) out += "%";
    else out += ch;
  }
  return out;
}

export function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) args[key] = true;
      else {
        args[key] = next;
        i++;
      }
    } else args._.push(a);
  }
  return args;
}
