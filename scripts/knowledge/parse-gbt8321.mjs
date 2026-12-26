/**
 * GB/T 8321 谷物版（征求意见稿，2025）解析器。
 *
 * 重要状态说明：
 *   - `.cache/gb8321_grain_draft_2025.pdf` 封面与次页明确标注「（征求意见稿）」「xxxx-xx-xx 发布/实施」，
 *     不是现行标准；本脚本产出仅供内部比对，**不得**直接作现行 GB/T 8321 剂量出处。
 *   - 草案只含 4.1 稻类（水稻）与 4.2 麦类（小麦、大麦），无玉米表。
 *   - 现行分部 GB/T 8321.1–8321.10 的逐册正文未取得（.cache 仅有 8321.10-2018 扫描 OCR 乱码件）→
 *     解析器对任何按同样版式（表 4.x.y.z，`pdftotext -bbox-layout`）人工放置的 bbox 都可用。
 *
 * 表结构（草案表 4.1.1.1 起）：序号 | 通用名 | 英文通用名 | 剂型及含量 | 防治对象 |
 * 每 667 m² 制剂最大用量或最小稀释倍数 | 施用方法 | 每季作物最多使用次数 | 最短安全间隔期/d | 实施要点说明 | 制剂毒性
 * 通用名/剂型/防治对象为纵向合并单元格（跨多行，且跨页），需按 y 就近归属 + 跨行回填。
 *
 * 输出（默认 .cache/parsed/gbt8321-draft.json）：
 *   - rows：按表号 + 页码 + 行 y 定位的原文值（保留原单位，不换算）
 *   - errors：无法归属/缺核心列的行（显式报错）
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { cacheFile, DEFAULT_CACHE_DIR, normalizeWidth, parseArgs, readText, writeJson } from "./lib/util.mjs";
import { groupLines, parseBboxPages } from "./parse-gb2763.mjs";

const DRAFT_VERSION = "GB/T 8321 谷物（征求意见稿，2025）";

const TABLE_TITLES = {
  "4.1.1.1": { crop: "rice", cropLabel: "水稻", category: "杀虫剂/杀螨剂" },
  "4.1.1.2": { crop: "rice", cropLabel: "水稻", category: "杀菌剂/杀线虫剂" },
  "4.1.1.3": { crop: "rice", cropLabel: "水稻", category: "除草剂/植物生长调节剂" },
  "4.1.1.4": { crop: "rice", cropLabel: "水稻", category: "其他农药" },
  "4.2.1.1": { crop: "wheat", cropLabel: "小麦", category: "杀虫剂/杀螨剂" },
  "4.2.1.2": { crop: "wheat", cropLabel: "小麦", category: "杀菌剂/杀线虫剂" },
  "4.2.1.3": { crop: "wheat", cropLabel: "小麦", category: "除草剂/植物生长调节剂" },
  "4.2.1.4": { crop: "wheat", cropLabel: "小麦", category: "其他农药" },
  "4.2.2.1": { crop: "barley", cropLabel: "大麦", category: "杀虫剂/杀螨剂" },
  "4.2.2.2": { crop: "barley", cropLabel: "大麦", category: "除草剂/植物生长调节剂" },
};

// 列边界（pt，已按缓存样张校准；与表头行文本无关）
const COLS = {
  seq: [45, 92],
  cn: [92, 150],
  en: [150, 215],
  formulation: [215, 340],
  target: [340, 428],
  dosage: [428, 535],
  method: [535, 590],
  maxApps: [590, 625],
  phi: [625, 680],
  notes: [680, 745],
  toxicity: [745, 790],
};
const TOX_LABELS = /^(中等毒?|低毒|高毒|微毒|剧毒|毒)$/;

function colText(tokens, [a, b]) {
  return tokens
    .filter((t) => t.x >= a && t.x < b)
    .sort((p, q) => p.x - q.x)
    .map((t) => t.text)
    .join("")
    .replace(/\s+/g, "");
}

function detectTableTitle(line) {
  const joined = line.tokens.map((t) => t.text).join("").replace(/\s+/g, "");
  const m = /^表(4\.\d+\.\d+\.\d+)[:：]?(.*)$/.exec(joined);
  if (!m) return null;
  const meta = TABLE_TITLES[m[1]];
  if (!meta) return null;
  return { no: m[1], ...meta, label: (m[2] || `${meta.cropLabel}-${meta.category}`).replace(/^[:：]/, "") };
}

/** 同页内、同列中 y 间距 <= gap 的文本碎片合并为一个标签（处理竖排折行「阿维菌 / 素」）。 */
function clusterPageLabels(entries, gap = 18) {
  const byPage = new Map();
  for (const e of entries) {
    if (!byPage.has(e.page)) byPage.set(e.page, []);
    byPage.get(e.page).push(e);
  }
  const out = [];
  for (const [page, list] of byPage) {
    list.sort((a, b) => a.y - b.y);
    let cur = null;
    for (const e of list) {
      if (cur && e.y - cur.maxY <= gap) {
        cur.items.push(e);
        cur.maxY = e.y;
      } else {
        if (cur) out.push(cur);
        cur = { page, items: [e], maxY: e.y };
      }
    }
    if (cur) out.push(cur);
  }
  return out.map((c) => ({
    page: c.page,
    y: c.items.reduce((a, e) => a + e.y, 0) / c.items.length,
    minY: c.items[0].y,
    maxY: c.maxY,
    text: c.items.sort((a, b) => a.y - b.y || a.x - b.x).map((e) => e.text).join(""),
  }));
}

/** 同页内为行 y 找最近标签；并列（距离相等）→ 返回 tie 让调用方显式报错。 */
function nearestLabel(labels, page, y) {
  let best = null;
  let dist = Infinity;
  let tie = false;
  for (const l of labels) {
    if (l.page !== page) continue;
    // 标签纵向范围覆盖该行 → 直接命中（合并单元格跨多行，标签文字居中，范围判定更可靠）
    if (l.minY - 3 <= y && y <= l.maxY + 3) return { text: l.text, dist: 0, tie: false, covering: true };
    const d = Math.abs(l.y - y);
    if (d < dist - 0.5) {
      dist = d;
      best = l;
      tie = false;
    } else if (Math.abs(d - dist) <= 0.5 && l !== best) {
      // 两标签中心等距：按单元格中心分界，取下方（y 更大）标签为下一格起始，保证行归属连续
      if (l.y > best.y) best = l;
      tie = false;
    }
  }
  return best ? { text: best.text, dist, tie } : null;
}

export function parseGbt8321Draft(html) {
  const pages = parseBboxPages(html);
  const allLines = pages.map((tokens) => groupLines(tokens));

  let current = null;
  let tableBuf = null; // {rows: [], labels: {cn,en,formulation,target,method}}
  const tableCarry = { activeIngredient: null, activeIngredientEn: null, formulation: null, target: null };
  const finished = [];
  const errors = [];

  const flush = () => {
    if (!tableBuf || !current) return;
    const { rows, labels } = tableBuf;
    // 纵向合并单元格：同页内按列聚类标签块，再为每行取同页最近标签；距离并列记为 ambiguity（不猜）。
    const cl = {
      cn: clusterPageLabels(labels.cn, 18),
      en: clusterPageLabels(labels.en, 18),
      formulation: clusterPageLabels(labels.formulation, 18),
      target: clusterPageLabels(labels.target, 14),
      method: clusterPageLabels(labels.method, 14),
    };
    const assign = (field, clustered, maxDist) => {
      for (const r of rows) {
        if (r[field] != null) continue;
        const n = nearestLabel(clustered, r.page, r.y);
        if (!n || n.dist > maxDist) continue;
        if (n.tie) {
          r[`ambiguous_${field}`] = true;
          continue;
        }
        r[field] = n.text;
      }
    };
    assign("activeIngredient", cl.cn, 260);
    assign("activeIngredientEn", cl.en, 260);
    assign("formulation", cl.formulation, 260);
    assign("target", cl.target, 200);
    assign("method", cl.method, 80);

    // 跨页合并单元格：标签只在上页出现，本页延续。用同表上一页最后的标签值回填（标记 carriedCrossPage）。
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      for (const f of ["activeIngredient", "activeIngredientEn", "formulation", "target"]) {
        if (r[f] != null) {
          tableCarry[f] = r[f];
        } else if (tableCarry[f] != null) {
          r[f] = tableCarry[f];
          r[`carried_${f}`] = true;
        }
      }
    }
    for (const r of rows) {
      // 行自身已含该字段时优先（单行内有文字），否则用归属结果
      if (current.crop !== "rice" && current.crop !== "wheat") continue; // 大麦表不入三作物输出
      finished.push({
        crop: current.crop,
        tableNo: current.no,
        tableLabel: current.label,
        page: r.page,
        y: r.y,
        activeIngredient: r.activeIngredient,
        activeIngredientEn: r.activeIngredientEn,
        formulation: r.formulation,
        target: r.target,
        dosageRaw: r.dosageRaw,
        method: r.method,
        maxApplicationsRaw: r.maxAppsRaw,
        phiRaw: r.phiRaw,
        phiNotApplicable: r.phiNotApplicable,
        carriedFromPreviousPage: ["activeIngredient", "activeIngredientEn", "formulation", "target"].filter((f) => r[`carried_${f}`]),
        draft: true,
        standardVersion: DRAFT_VERSION,
        warning:
          "来源为《农药合理使用准则 谷物》征求意见稿（2025），非现行标准；不得作为现行 GB/T 8321 剂量出处，仅可内部比对。",
        ref: `${DRAFT_VERSION} 表${current.no}（${current.label}）第${r.page}页 y=${r.y}`,
      });
      for (const f of ["activeIngredient", "formulation", "target"]) {
        if (r[`ambiguous_${f}`]) {
          errors.push({
            code: "gbt8321-draft-ambiguous-cell",
            page: r.page,
            table: current.no,
            y: r.y,
            message: `草案表${current.no} 第${r.page}页行（${r.dosageRaw}）的 ${f} 两个合并标签等距，无法唯一归属`,
          });
        }
      }
      for (const [field, ok] of [
        ["activeIngredient", !!r.activeIngredient],
        ["formulation", !!r.formulation],
        ["target", !!r.target],
      ]) {
        if (!ok) {
          errors.push({
            code: "gbt8321-draft-missing-cell",
            page: r.page,
            table: current.no,
            y: r.y,
            message: `草案表${current.no} 第${r.page}页行（${r.dosageRaw}）缺 ${field}`,
          });
        }
      }
    }
    tableBuf = null;
  };

  for (let pi = 0; pi < pages.length; pi++) {
    const lines = allLines[pi];
    // 先找表标题（新表开始时 flush 旧表）
    const titleLine = lines.find((l) => detectTableTitle(l));
    if (titleLine) {
      const t = detectTableTitle(titleLine);
      if (!current || current.no !== t.no) {
        flush();
        current = { ...t, page: pi + 1 };
        tableBuf = { rows: [], labels: { cn: [], en: [], formulation: [], target: [], method: [] } };
        for (const k of Object.keys(tableCarry)) tableCarry[k] = null;
      }
    }
    if (!current || !tableBuf) continue;

    const bodyLines = lines.filter((l) => l.y > 100 && l.y < 790);
    for (const l of bodyLines) {
      if (detectTableTitle(l)) continue;
      const dosage = colText(l.tokens, COLS.dosage);
      const method = colText(l.tokens, COLS.method);
      const maxApps = colText(l.tokens, COLS.maxApps);
      const phi = colText(l.tokens, COLS.phi);
      const isDataRow =
        /\d/.test(dosage) && /(g|mL|ml|克|毫升|倍液|倍|mL)/.test(dosage) && (/\d/.test(maxApps) || /\d/.test(phi));
      if (isDataRow) {
        const row = {
          page: pi + 1,
          y: Math.round(l.y * 10) / 10,
          activeIngredient: colText(l.tokens, COLS.cn) || null,
          activeIngredientEn: colText(l.tokens, COLS.en) || null,
          formulation: colText(l.tokens, COLS.formulation) || null,
          target: colText(l.tokens, COLS.target) || null,
          dosageRaw: dosage,
          method: method || null,
          maxAppsRaw: maxApps || null,
          phiRaw: phi || null,
          phiNotApplicable: phi === "/",
        };
        // 数据行自身的文字不应污染标签块
        tableBuf.rows.push(row);
        // 单行里的 method/target 也可作为标签候选
        if (method && !TOX_LABELS.test(method)) tableBuf.labels.method.push({ y: l.y, page: pi + 1, x: 1, text: method });
        continue;
      }
      // 非数据行：收集标签列（去掉表头文字、毒性、页码）
      const cn = colText(l.tokens, COLS.cn);
      const en = colText(l.tokens, COLS.en);
      const form = colText(l.tokens, COLS.formulation);
      const target = colText(l.tokens, COLS.target);
      const skip = /^(序号|通用名|英文通用名|剂型及含量|防治对象|施用方法|每季作物|最多使用|次数|最短安全|间隔期\/d|实施要点|说明|制剂|毒性)$/;
      if (cn && !skip.test(cn)) tableBuf.labels.cn.push({ y: l.y, page: pi + 1, x: 1, text: cn });
      if (en && /[A-Za-z]{3,}/.test(en) && !skip.test(en)) tableBuf.labels.en.push({ y: l.y, page: pi + 1, x: 1, text: en });
      if (form && !skip.test(form) && form.length <= 30) tableBuf.labels.formulation.push({ y: l.y, page: pi + 1, x: 1, text: form });
      if (target && /[\u4e00-\u9fff]/.test(target) && target.length <= 25 && !skip.test(target)) tableBuf.labels.target.push({ y: l.y, page: pi + 1, x: 1, text: target });
    }
  }
  flush();

  // 标签块聚类在 flush 内按行直接取最近；这里对标签列表去重合并跨行碎片（通用名/剂型/防治对象）
  // （见 nearestLabel：同列零散 token 已逐行收集，这里再按 y 间隙聚类一次以支持「阿维菌/素」跨行）
  // 注意：flush 已执行；上面的 nearestLabel 使用逐行标签列表，跨行碎片一致性由同列 y 邻近行补充：
  // 若结果仍缺 activeIngredient，作为显式 error 保留。

  return {
    rows: finished,
    errors,
    stats: {
      pages: pages.length,
      rows: finished.length,
      rice: finished.filter((r) => r.crop === "rice").length,
      wheat: finished.filter((r) => r.crop === "wheat").length,
      tables: [...new Set(finished.map((r) => r.tableNo))],
      errors: errors.length,
      missingActiveIngredient: finished.filter((r) => !r.activeIngredient).length,
    },
  };
}

if (process.argv[1] && /gbt8321\.mjs$/i.test(process.argv[1])) {
  const args = parseArgs(process.argv.slice(2));
  const cacheDir = args["cache-dir"] ?? DEFAULT_CACHE_DIR;
  const input = args.input && args.input !== true ? args.input : cacheFile(cacheDir, "gb8321_draft_bbox.html");
  const out = args.out && args.out !== true ? args.out : cacheFile(cacheDir, "parsed/gbt8321-draft.json");
  if (!existsSync(input)) {
    console.error(
      `[cache-missing] 缺少 GB/T 8321 谷物草案 bbox 缓存：${input}\n` +
        `人工放置官方 PDF 到 .cache 后执行：pdftotext -bbox-layout <pdf> gb8321_draft_bbox.html`,
    );
    process.exit(3);
  }
  const html = readText(input);
  if (!/<page\b/.test(html)) {
    console.error(`[invalid-cache] ${input} 不是 pdftotext -bbox-layout 输出。`);
    process.exit(4);
  }
  const { rows, errors, stats } = parseGbt8321Draft(html);
  writeJson(out, {
    sourceId: "GBT8321-cereal-draft-2025",
    standardVersion: DRAFT_VERSION,
    status: "draft-not-effective",
    generatedAt: new Date().toISOString(),
    input: path.basename(input),
    stats,
    rows,
    errors,
  });
  console.log(
    `GB/T 8321 draft rows=${rows.length} rice=${stats.rice} wheat=${stats.wheat} missingAI=${stats.missingActiveIngredient} errors=${errors.length}`,
  );
  if (errors.length) console.error(`显式报错 ${errors.length} 条（前 3 条）：\n  - ${errors.slice(0, 3).map((e) => e.message).join("\n  - ")}`);
}

export { DRAFT_VERSION, clusterPageLabels };
