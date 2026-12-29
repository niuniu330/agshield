/**
 * 本地知识库切块（票 44）：按段落/标题切，目标 400 字、overlap 60 字；
 * 每块带文档/章节前缀；ref 带章节/页码/片段号；单文档上限 2000 块，超限标 truncated。
 */

export interface DocChunk {
  /** 写入 kb_user_fts.title 列（文档名 · 章节）。 */
  title: string;
  /** 写入 kb_user_fts.text 列（含【文档｜章节】前缀）。 */
  text: string;
  /** 写入 kb_user_fts.ref 列（文件名 · 章节 · 第 N 页 · 片段 K）。 */
  ref: string;
}

export interface ChunkResult {
  chunks: DocChunk[];
  truncated: boolean;
}

export const CHUNK_SIZE = 400;
export const CHUNK_OVERLAP = 60;
export const MAX_CHUNKS = 2000;

interface Block {
  text: string;
  section: string;
  page: number;
}

/** 解析文本为块：支持 `#` 标题层级（docx/md）与 `\f` 分页（pdf）。 */
function parseBlocks(text: string): Block[] {
  const pages = text.split("\f");
  const blocks: Block[] = [];
  const stack: Array<{ level: number; text: string }> = [];
  const sectionPath = (): string => stack.map((s) => s.text).join(" / ");
  pages.forEach((pageText, pageIdx) => {
    const page = pageIdx + 1;
    let para: string[] = [];
    const flush = (): void => {
      const t = para.join("\n").trim();
      para = [];
      if (t) blocks.push({ text: t, section: sectionPath(), page });
    };
    for (const rawLine of pageText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) {
        flush();
        continue;
      }
      const hm = /^(#{1,6})\s+(.+)$/.exec(line);
      const hashes = hm?.[1] ?? "";
      const heading = (hm?.[2] ?? "").trim().slice(0, 60);
      if (hashes.length > 0 && heading.length > 0) {
        flush();
        const level = hashes.length;
        while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= level) stack.pop();
        stack.push({ level, text: heading });
        blocks.push({ text: line, section: sectionPath(), page });
        continue;
      }
      para.push(line);
    }
    flush();
  });
  return blocks;
}

/** 超长文本按句子边界切，带 overlap（按 code point 切，避免代理对截半）。 */
function splitLong(text: string, size: number, overlap: number): string[] {
  const sentences = text.split(/(?<=[。！？!?；;\n])/).filter((s) => s.trim().length > 0);
  const out: string[] = [];
  let cur = "";
  const push = (): void => {
    const t = cur.trim();
    if (t) out.push(t);
  };
  const tail = (s: string): string => {
    const cps = [...s];
    return cps.length > overlap ? cps.slice(cps.length - overlap).join("") : s;
  };
  for (const s of sentences) {
    const sLen = [...s].length;
    if (sLen > size) {
      if (cur.trim()) {
        push();
        cur = tail(cur);
      }
      const cps = [...s];
      const step = Math.max(1, size - overlap);
      for (let i = 0; i < cps.length; i += step) {
        out.push(cps.slice(i, i + size).join(""));
        if (i + size >= cps.length) {
          cur = "";
          break;
        }
      }
      continue;
    }
    if ([...cur].length + sLen > size && cur.trim()) {
      push();
      cur = tail(cur);
    }
    cur += s;
  }
  push();
  return out;
}

export function chunkDocument(title: string, fileName: string, text: string): ChunkResult {
  const blocks = parseBlocks(text);
  const chunks: DocChunk[] = [];
  let truncated = false;
  let i = 0;
  while (i < blocks.length) {
    const first = blocks[i];
    if (!first) break;
    const section = first.section;
    const page = first.page;
    const parts: string[] = [];
    while (i < blocks.length) {
      const b = blocks[i];
      if (!b || b.section !== section || b.page !== page) break;
      parts.push(b.text);
      i += 1;
    }
    const merged = parts.join("\n");
    const pieces = [...merged].length <= CHUNK_SIZE ? [merged] : splitLong(merged, CHUNK_SIZE, CHUNK_OVERLAP);
    for (const piece of pieces) {
      if (chunks.length >= MAX_CHUNKS) {
        truncated = true;
        break;
      }
      const prefix = `【文档：${title}${section ? `｜章节：${section}` : ""}】\n`;
      const idx = chunks.length + 1;
      const ref = `${fileName}${section ? ` · ${section}` : ""}${page ? ` · 第 ${page} 页` : ""} · 片段 ${idx}`;
      chunks.push({ title: `${title}${section ? ` · ${section}` : ""}`, text: prefix + piece, ref });
    }
    if (truncated) break;
  }
  return { chunks, truncated };
}
