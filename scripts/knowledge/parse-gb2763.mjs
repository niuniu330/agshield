/**
 * GB 2763—2026 解析器（输入：`pdftotext -bbox-layout` 产出的 XHTML 缓存文件）。
 *
 * 为什么用 bbox：GB 2763 正文为双栏/多栏 PDF，默认 pdftotext 顺序会把表格行错位；bbox 给出每个词的
 * x/y 坐标，可按行聚类后逐行配对「食品类别/名称」与「最大残留限量」。
 *
 * 输出（写入 --out，默认 `.cache/parsed/gb2763-mrl.json`）：
 *   - rows: 三作物目标食品类别（及 谷物/麦类/旱粮类/稻类 类别继承行）的 MRL 行
 *   - stats: 全表解析统计（按作物/错误码）
 *   - errors: 未配对/无法解析的行（显式报错，不静默丢行）
 *
 * 每条记录带 page / table / section / y 与标准版本，可字段级回溯到标准表行。
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { cacheFile, DEFAULT_CACHE_DIR, normalizeWidth, parseArgs, readText, writeJson } from "./lib/util.mjs";

const GB2763_VERSION = "GB 2763-2026";
const PAGES_UPPER_BOUND = 412; // 第 413 页起为附录 A（食品类别及测定部位）

export const TARGET_FOODS = {
  rice: ["稻谷", "糙米"],
  wheat: ["小麦"],
  maize: ["玉米", "鲜食玉米"],
};
/** 类别继承行（标准中出现于「食品类别/名称」列且自带限量值，适用于该类全部食品）。 */
export const TARGET_CATEGORY_FOODS = {
  rice: ["稻类", "谷物"],
  wheat: ["麦类", "谷物"],
  maize: ["旱粮类", "谷物"],
};

function decodeWord(s) {
  return normalizeWidth(
    s
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"'),
  );
}

/** 解析 bbox XHTML 为逐页 token（x,y,text），已做全角归一。 */
export function parseBboxPages(html) {
  const pages = [];
  const pageRe = /<page\b[^>]*>([\s\S]*?)<\/page>/g;
  let pm;
  while ((pm = pageRe.exec(html))) {
    const body = pm[1];
    const tokens = [];
    const lineRe = /<line\b[^>]*xMin="([\d.]+)"[^>]*yMin="([\d.]+)"[^>]*>([\s\S]*?)<\/line>/g;
    let lm;
    while ((lm = lineRe.exec(body))) {
      const x = Number(lm[1]);
      const y = Number(lm[2]);
      const wordRe = /<word\b[^>]*>([\s\S]*?)<\/word>/g;
      let wm;
      let text = "";
      while ((wm = wordRe.exec(lm[3]))) text += decodeWord(wm[1]);
      if (text.trim()) tokens.push({ x, y, text: text.trim() });
    }
    pages.push(tokens);
  }
  return pages;
}

/** 把同一基线的 token 合并成行。 */
export function groupLines(tokens) {
  const sorted = [...tokens].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const t of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - t.y) < 1.8) last.tokens.push(t);
    else lines.push({ y: t.y, tokens: [t] });
  }
  for (const l of lines) l.tokens.sort((a, b) => a.x - b.x);
  return lines;
}

function lineText(line, minX = -Infinity, maxX = Infinity) {
  return line.tokens
    .filter((t) => t.x >= minX && t.x < maxX)
    .map((t) => t.text)
    .join("");
}

/** 识别农药章节标题候选：x≈79 的 `4` + x≈83 的 `.N<名称>`，排除 4.N.M 子项行。 */
function detectSectionHeading(line) {
  const has4 = line.tokens.some((t) => Math.abs(t.x - 79) < 1.0 && (t.text === "4" || t.text === "４"));
  if (!has4) return null;
  const hasSub = line.tokens.some((t) => t.x >= 92 && t.x < 100 && /^\.\d/.test(t.text));
  const headTok = line.tokens.find((t) => t.x >= 82 && t.x < 92);
  if (!headTok) return null;
  const ht = headTok.text.replace(/\s+/g, "");
  if (hasSub || /^\.\d+\.\d/.test(ht)) return null;
  const m = /^\.(\d+)(.*)$/.exec(ht);
  if (!m) return null;
  const tail = (m[2] ?? "") + line.tokens.filter((t) => t.x > 91 && t.x < 300).map((t) => t.text).join("");
  const tailClean = tail.replace(/[（(].*$/, "").trim();
  if (!/[\u4e00-\u9fff]/.test(tailClean)) return null;
  return { digitRun: m[1], tailClean };
}

/** 在单调递增约束下切分 `4.<digitRun><name>`：返回 {no, name}。 */
function splitSectionNo(digitRun, tail, prevNo) {
  for (let k = 1; k <= digitRun.length; k++) {
    const no = Number(digitRun.slice(0, k));
    const name = (digitRun.slice(k) + tail).trim();
    if (no > prevNo && no <= 568 && /[\u4e00-\u9fff]/.test(name)) return { no, name };
  }
  return null;
}

function cleanFoodName(t) {
  return t
    .replace(/^[∗*]/, "")
    .replace(/\s+/g, "")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .trim();
}

/** 食品类别/名称合法性：排除残留物定义、检测方法等正文行。 */
function isFoodName(name) {
  if (!name || name.length < 1 || name.length > 28) return false;
  if (/[.。;；:：]/.test(name)) return false;
  if (/之和|表示/.test(name)) return false;
  if (/^(检测方法|主要用途|ADI|残留物|最大残留限量|再残留限量)/.test(name)) return false;
  return true;
}

function parseLimitValue(tokens) {
  const joined = tokens
    .filter((t) => t.x >= 390)
    .sort((a, b) => a.x - b.x)
    .map((t) => t.text)
    .join("")
    .replace(/\s+/g, "");
  const m = /^(\d+(?:\.\d+)?)\s*(?:[(（]([^)）]+)[)）])?\s*[*∗]?$/.exec(joined);
  if (!m) return null;
  return {
    value: Number(m[1]),
    note: m[2] ?? null,
    temporary: /[*∗]/.test(joined),
  };
}

/** 解析单页：返回 {foodEntries, valueEntries}。 */
function collectPageEntries(lines, headerIdx) {
  const foodEntries = [];
  const valueEntries = [];
  for (const line of lines) {
    if (line.y < 100 || line.y > 790) continue;
    const textAll = line.tokens.map((t) => t.text).join("").replace(/\s+/g, "");
    if (!textAll) continue;
    if (/食品类别|最大残留限量|再残留限量|mg\/kg|检测方法/.test(textAll)) continue;

    const leftCat = line.tokens.filter((t) => t.x >= 88 && t.x < 118).map((t) => t.text).join("");
    const leftItem = line.tokens.filter((t) => t.x >= 145 && t.x < 330).map((t) => t.text).join("");
    const right = line.tokens.filter((t) => t.x >= 380);
    if (right.length > 0 && /^[\d∗*(（]/.test(right[0].text)) {
      const parsed = parseLimitValue(line.tokens);
      if (parsed) {
        valueEntries.push({ y: line.y, ...parsed, raw: right.map((t) => t.text).join("") });
        continue;
      }
    }
    if (line.tokens.some((t) => t.x < 90)) continue; // 左侧标题/页眉/页脚
    const maxX = Math.max(...line.tokens.map((t) => t.x));
    const looksLikeBody =
      /^(检测方法|主要用途|ADI|残留物|最大残留限量|再残留限量)/.test(leftItem) || /[。：:]/.test(leftItem);
    if (leftItem && !/^(表|附录)/.test(leftItem) && maxX < 330 && !looksLikeBody) {
      const nm = cleanFoodName(leftItem);
      if (isFoodName(nm)) foodEntries.push({ y: line.y, name: nm, kind: "item" });
    } else if (leftCat && !leftItem && maxX < 300) {
      // 类别行：部分类别（坚果、糖料…）自身带限量；子项行紧随其后的类别不配数值（见下方先配 item 再配 category）
      const cat = cleanFoodName(leftCat);
      if (isFoodName(cat)) foodEntries.push({ y: line.y, name: cat, kind: "category" });
    }
  }
  return { foodEntries, valueEntries };
}

/**
 * 主解析。返回 { rows, stats, errors }。
 * 未匹配到食品行的数值、未匹配到数值的食品行全部进入 errors，不静默丢弃。
 */
export function parseGb2763(html) {
  const pages = parseBboxPages(html);
  const allLines = pages.map((tokens) => groupLines(tokens));

  let section = null; // {no, name}
  let table = null; // {no, page, limitType}
  let tableHeaderCount = 0;
  const rawRows = [];
  const errors = [];

  for (let pi = 0; pi < Math.min(pages.length, PAGES_UPPER_BOUND); pi++) {
    const pageNo = pi + 1;
    const lines = allLines[pi];

    // 1) 标题与表格标记
    for (const line of lines) {
      if (line.y < 80 || line.y > 790) continue;
      const heading = detectSectionHeading(line);
      if (heading) {
        const split = splitSectionNo(heading.digitRun, heading.tailClean, section?.no ?? 0);
        if (split) {
          section = { no: split.no, name: split.name };
          table = null;
          continue;
        }
      }
      const txt = line.tokens.map((t) => t.text).join("");
      const tm = /^表(\d+)(?:\(续\))?$/.exec(txt.replace(/\s+/g, ""));
      if (tm) {
        const no = Number(tm[1]);
        const isCont = /续/.test(txt);
        if (!isCont || !table || table.no !== no) table = { no, page: pageNo, limitType: "MRL" };
      }
    }

    // 2) 表头「食品类别/名称」
    const headerIdx = lines.findIndex(
      (l) => l.y > 80 && l.y < 790 && lineText(l, 150, 300).includes("食品类别/名称"),
    );
    if (headerIdx < 0) continue;
    tableHeaderCount++;

    // 表号回退（个别页表号紧跟页首，不在正文行）
    if (!table) {
      const near = lines
        .slice(0, headerIdx + 1)
        .map((l) => lineText(l).replace(/\s+/g, ""))
        .filter((t) => /^表\d+/.test(t));
      if (near.length) table = { no: Number(/^表(\d+)/.exec(near[near.length - 1])[1]), page: pageNo, limitType: "MRL" };
    }
    const limitType = /再残留限量/.test(
      lines.slice(Math.max(0, headerIdx - 2), headerIdx + 1).map((l) => lineText(l)).join(""),
    )
      ? "EMRL"
      : table?.limitType ?? "MRL";
    const tableNo = table?.no ?? null;

    // 3) 行条目
    const { foodEntries, valueEntries } = collectPageEntries(lines, headerIdx);

    // 4) 配对：先具体食品行，再类别行（类别行可继承、允许无数值）
    const usedValues = new Set();
    const pairWithin = (f, tol) => {
      let best = -1;
      let bestDist = Infinity;
      for (let vi = 0; vi < valueEntries.length; vi++) {
        if (usedValues.has(vi)) continue;
        const d = Math.abs(valueEntries[vi].y - f.y);
        if (d <= tol && d < bestDist) {
          best = vi;
          bestDist = d;
        }
      }
      return best;
    };
    const emit = (f, vi) => {
      usedValues.add(vi);
      const v = valueEntries[vi];
      rawRows.push({
        page: pageNo,
        tableNo,
        sectionNo: section?.no ?? null,
        pesticide: section?.name ?? null,
        foodCategory: f.name,
        kind: f.kind,
        value: v.value,
        unit: "mg/kg",
        limitType,
        temporary: v.temporary,
        valueNote: v.note,
        y: Math.round(f.y * 10) / 10,
      });
    };
    const items = foodEntries.filter((f) => f.kind === "item").sort((a, b) => a.y - b.y);
    const categories = foodEntries.filter((f) => f.kind === "category").sort((a, b) => a.y - b.y);
    for (const f of items) {
      const vi = pairWithin(f, 8);
      if (vi < 0) {
        errors.push({
          code: "gb2763-food-without-limit",
          page: pageNo,
          table: tableNo,
          section: section?.name ?? null,
          y: Math.round(f.y * 10) / 10,
          message: `食品行「${f.name}」未配到数值（视为无法解析，不静默丢弃）`,
        });
        continue;
      }
      emit(f, vi);
    }
    for (const f of categories) {
      const vi = pairWithin(f, 6);
      if (vi >= 0) emit(f, vi);
    }
    for (let vi = 0; vi < valueEntries.length; vi++) {
      if (usedValues.has(vi)) continue;
      const v = valueEntries[vi];
      errors.push({
        code: "gb2763-limit-without-food",
        page: pageNo,
        table: tableNo,
        section: section?.name ?? null,
        y: Math.round(v.y * 10) / 10,
        message: `数值「${v.raw}」未配到食品行（视为无法解析，不静默丢弃）`,
      });
    }
  }

  // 5) 仅保留三作物目标：精确食品行 + 类别继承行（麦类/旱粮类/稻类/谷物）
  const rows = [];
  for (const r of rawRows) {
    const matches = [];
    for (const [crop, foods] of Object.entries(TARGET_FOODS)) {
      if (foods.includes(r.foodCategory)) matches.push({ crop, matchType: "exact" });
    }
    for (const [crop, cats] of Object.entries(TARGET_CATEGORY_FOODS)) {
      if (cats.includes(r.foodCategory)) matches.push({ crop, matchType: "category" });
    }
    for (const { crop, matchType } of matches) {
      const label = r.limitType === "EMRL" ? "再残留限量" : "最大残留限量";
      rows.push({
        crop,
        pesticide: r.pesticide,
        foodCategory: r.foodCategory,
        matchType,
        limit: { value: r.value, unit: r.unit },
        limitType: r.limitType,
        temporary: r.temporary,
        note: r.valueNote,
        standardVersion: GB2763_VERSION,
        locator: {
          page: r.page,
          table: r.tableNo != null ? `表${r.tableNo}` : null,
          section: r.sectionNo != null ? `4.${r.sectionNo}` : null,
          y: r.y,
        },
        ref: `${GB2763_VERSION} 第4章${r.sectionNo != null ? `4.${r.sectionNo}` : ""}${r.pesticide ? `（${r.pesticide}）` : ""}${r.tableNo != null ? `表${r.tableNo}` : ""} 第${r.page}页 食品类别/名称「${r.foodCategory}」行（${label}）`,
      });
    }
  }

  const stats = {
    pages: Math.min(pages.length, PAGES_UPPER_BOUND),
    tableHeaders: tableHeaderCount,
    rawRows: rawRows.length,
    targetRows: rows.length,
    errors: errors.length,
    byCrop: Object.fromEntries(
      Object.keys(TARGET_FOODS).map((crop) => [
        crop,
        {
          total: rows.filter((r) => r.crop === crop).length,
          exact: rows.filter((r) => r.crop === crop && r.matchType === "exact").length,
          category: rows.filter((r) => r.crop === crop && r.matchType === "category").length,
          pesticides: new Set(rows.filter((r) => r.crop === crop && r.pesticide).map((r) => r.pesticide)).size,
        },
      ]),
    ),
    errorCodes: errors.reduce((acc, e) => ((acc[e.code] = (acc[e.code] ?? 0) + 1), acc), {}),
  };
  return { rows, stats, errors };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

if (process.argv[1] && /gb2763\.mjs$/i.test(process.argv[1])) {
  const args = parseArgs(process.argv.slice(2));
  const cacheDir = args["cache-dir"] ?? DEFAULT_CACHE_DIR;
  const input = args.input && args.input !== true ? args.input : cacheFile(cacheDir, args.bbox ?? "gb2763_bbox.html");
  const out = args.out && args.out !== true ? args.out : cacheFile(cacheDir, "parsed/gb2763-mrl.json");

  if (!existsSync(input)) {
    console.error(
      `[cache-missing] 缺少 GB 2763 bbox 缓存：${input}\n` +
        `请先取得官方 PDF（GB 2763-2026，moa 公告 2026 年第 2 号指定 aqsc 下载）并生成 bbox：\n` +
        `  pdftotext -bbox-layout gb2763-2026.pdf gb2763_bbox.html\n` +
        `或运行 fetch.mjs（仅 HTML 直链）后人工放置 PDF 与 bbox 缓存。`,
    );
    process.exit(3);
  }

  const html = readText(input);
  if (!/<page\b/.test(html) || !/<word\b/.test(html)) {
    console.error(`[invalid-cache] ${input} 不是 pdftotext -bbox-layout 输出的 XHTML（无 <page>/<word> 标签）。`);
    process.exit(4);
  }
  const { rows, stats, errors } = parseGb2763(html);
  writeJson(out, {
    sourceId: "GB2763-2026",
    standardVersion: GB2763_VERSION,
    generatedAt: new Date().toISOString(),
    input: path.basename(input),
    stats,
    rows,
    errors,
  });
  console.log(`GB 2763 rows=${rows.length} raw=${stats.rawRows} tables=${stats.tableHeaders} errors=${errors.length}`);
  for (const crop of Object.keys(TARGET_FOODS)) {
    const s = stats.byCrop[crop];
    console.log(`  ${crop}: total=${s.total} exact=${s.exact} category=${s.category}`);
  }
  if (errors.length > 0) {
    console.error(`显式报错 ${errors.length} 条（前 5 条）：`);
    for (const e of errors.slice(0, 5)) console.error(`  - [${e.code}] page ${e.page}: ${e.message}`);
  }
}

export { GB2763_VERSION };
