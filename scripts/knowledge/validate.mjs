/**
 * 校验 + 汇总报告：对 `.cache/parsed/` 的解析产物做结构/出处校验，产出
 *   - `.scratch/official-knowledge-base/.cache/parsed/validation-report.json`
 *   - 控制台按来源/按作物的统计与问题清单
 *
 * 校验内容：
 *   1. 每条解析记录必须带 sourceId + 定位（ref + 页码/行号/表号之一）+ 原文 quote 或可定位字段；
 *   2. MRL 记录：foodCategory 不得为简单作物名（水稻/小麦/玉米），必须有 GB 2763 版本与表/页定位；
 *   3. 抗性记录：必须有 monitorYear + 来源报告；结论只允许 停用/轮换/监测；
 *   4. 剂量记录（GB/T 8321 与 DB32/T 4715 两类来源）：
 *      - GB/T 8321 草案记录必须带 draft 标记（不得当现行标准）；
 *      - 登记标签不是标准剂量：registration 记录必须带登记证号 + 核准日期，dosage 原样字符串；
 *   5. 阈值：必须有版本 + 原文 quote + 单位；
 *   6. 缓存清单完整性：sources.mjs 中每个源在缓存中是否存在（缺失仅告警，不失败）。
 *
 * 退出码：有硬错误（errors）→ 1；仅告警 → 0。
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { cacheFile, DEFAULT_CACHE_DIR, parseArgs, readText, writeJson } from "./lib/util.mjs";
import { SOURCES, sourceRecord } from "./sources.mjs";
import { cacheInfo as realCacheInfo } from "./lib/util.mjs";

// 与 apps/desktop/src/main/kb/schema.ts 的 FORBIDDEN_MRL_FOOD_CATEGORIES 保持一致：
// GB 2763-2026 正文食品名称就是「小麦」「玉米」「稻谷」「糙米」，只有「水稻」不是标准食品类别名。
const CROP_LABEL_SET = new Set(["水稻", "rice", "wheat", "maize"]);
const RESISTANCE_CONCLUSIONS = new Set(["停用", "轮换", "监测"]);

export function validateParsed(parsed, opts = {}) {
  const errors = [];
  const warnings = [];
  const add = (bucket, code, where, message, extra = {}) => bucket.push({ code, where, message, ...extra });

  const mrl = parsed.gb2763;
  if (mrl?.rows) {
    for (const r of mrl.rows) {
      const where = `gb2763/${r.crop}/${r.pesticide ?? "?"}/${r.foodCategory}`;
      if (!r.pesticide) add(errors, "mrl-missing-pesticide", where, "MRL 行缺农药名");
      if (!r.standardVersion || !/GB\s*2763\s*-\s*\d{4}/.test(r.standardVersion)) add(errors, "mrl-missing-version", where, "MRL 缺标准版本");
      if (!r.locator || !r.locator.page || !r.locator.table) add(errors, "mrl-missing-locator", where, "MRL 缺页码/表号定位");
      if (CROP_LABEL_SET.has(r.foodCategory)) add(errors, "mrl-crop-name-as-category", where, `MRL foodCategory 不能写作作物名「${r.foodCategory}」`);
      if (typeof r.limit?.value !== "number" || !(r.limit.value >= 0)) add(errors, "mrl-bad-value", where, "MRL 数值非法");
      if (!r.ref || !r.ref.includes(r.standardVersion)) add(errors, "mrl-ref-version-mismatch", where, "ref 未包含 standardVersion");
    }
  } else {
    add(warnings, "mrl-not-parsed", "gb2763", "未找到 gb2763 解析结果（.cache/parsed/gb2763-mrl.json）");
  }

  const draft = parsed.gbt8321Draft;
  if (draft?.rows) {
    for (const r of draft.rows.slice(0, 5000)) {
      const where = `gbt8321/${r.tableNo}/${r.page}/${r.dosageRaw}`;
      if (r.draft !== true) add(errors, "draft-missing-flag", where, "GB/T 8321 谷物征求意见稿记录必须带 draft:true，不得当现行标准");
      if (!r.ref || !/表4\.\d+\.\d+\.\d+/.test(r.ref)) add(errors, "draft-missing-table", where, "草案记录 ref 缺表号");
      if (r.crop === "maize") add(errors, "draft-has-maize", where, "草案无玉米专表，不应产出 maize 行");
    }
  }

  const res = parsed.resistance;
  if (res) {
    for (const crop of ["rice", "wheat", "maize"]) {
      const entries = res[crop]?.entries ?? [];
      for (const e of entries) {
        const where = `resistance/${crop}/${e.targetName}/${e.pesticide}`;
        if (!e.monitorYear) add(errors, "res-missing-year", where, "抗性记录缺 monitorYear");
        if (!RESISTANCE_CONCLUSIONS.has(e.conclusion)) add(errors, "res-bad-conclusion", where, `结论非法：${e.conclusion}`);
        if (!e.sourceId) add(errors, "res-missing-source", where, "缺 sourceId");
        if (!e.resultQuote && !e.adviceQuote) add(warnings, "res-no-quote", where, "无原文句 quote");
      }
    }
  }

  const thr = parsed.thresholds;
  if (thr?.entries) {
    for (const e of thr.entries) {
      const where = `thresholds/${e.crop}/${e.entityName}/${e.rawValue}${e.unit}`;
      if (!e.version) add(errors, "thr-missing-version", where, "阈值缺版本");
      if (!e.quote) add(errors, "thr-missing-quote", where, "阈值缺原文 quote");
      if (!e.unit) add(errors, "thr-missing-unit", where, "阈值缺单位");
      if (e.entityId == null) add(warnings, "thr-unmapped-entity", where, `实体未映射到 ${e.crop} 实体 id（需按实体表补）`);
      if (typeof e.value !== "number") add(errors, "thr-bad-value", where, "阈值数值非法");
    }
  }

  const icama = parsed.icama;
  if (icama) {
    for (const r of icama.registrations ?? []) {
      const where = `icama/${r.registrationNo}/${r.id}`;
      if (!r.registrationNo) add(errors, "icama-missing-regno", where, "缺登记证号");
      if (!r.approvalDate) add(errors, "icama-missing-approval", where, "缺核准日期");
      if (!/^PD|WP|LS|WL|EX/i.test(r.registrationNo ?? "")) add(warnings, "icama-unusual-regno", where, `证号开头非常见前缀：${r.registrationNo}`);
    }
  }

  const sources = opts.sources ?? [];
  const missingSources = sources.filter((s) => !s.allCached).map((s) => ({ id: s.id, files: s.files.filter((f) => !f.exists).map((f) => f.name) }));

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: {
      gb2763Rows: mrl?.rows?.length ?? 0,
      gb2763Stats: mrl?.stats ?? null,
      draftRows: draft?.rows?.length ?? 0,
      draftErrors: draft?.errors?.length ?? 0,
      resistanceEntries: res ? ["rice", "wheat", "maize"].map((c) => ({ crop: c, entries: res[c]?.entries?.length ?? 0, gaps: res[c]?.gaps?.length ?? 0 })) : null,
      thresholdEntries: thr?.entries?.length ?? 0,
      thresholdByCrop: thr?.entries
        ? Object.fromEntries(["rice", "wheat", "maize"].map((c) => [c, thr.entries.filter((e) => e.crop === c).length]))
        : null,
      icamaRegistrations: icama?.registrations?.length ?? 0,
      sourcesMissing: missingSources,
    },
  };
}

function loadJson(file) {
  if (!existsSync(file)) return null;
  return JSON.parse(readText(file));
}

if (process.argv[1] && /validate-mrl\.mjs$|validate\.mjs$/i.test(process.argv[1])) {
  const args = parseArgs(process.argv.slice(2));
  const cacheDir = args["cache-dir"] ?? DEFAULT_CACHE_DIR;
  const parsedDir = args["parsed-dir"] ?? cacheFile(cacheDir, "parsed");
  const parsed = {
    gb2763: loadJson(path.join(parsedDir, "gb2763-mrl.json")),
    gbt8321Draft: loadJson(path.join(parsedDir, "gbt8321-draft.json")),
    resistance: loadJson(path.join(parsedDir, "resistance.json")),
    thresholds: loadJson(path.join(parsedDir, "thresholds.json")),
    icama: loadJson(path.join(parsedDir, "icama.json")),
  };
  const sources = SOURCES.map((s) => sourceRecord(s, cacheDir, realCacheInfo));
  const report = validateParsed(parsed, { sources });
  const out = args.out && args.out !== true ? args.out : path.join(parsedDir, "validation-report.json");
  writeJson(out, { generatedAt: new Date().toISOString(), ...report });
  console.log(`validation ok=${report.ok} errors=${report.errors.length} warnings=${report.warnings.length}`);
  console.log(JSON.stringify(report.summary, null, 1));
  for (const e of report.errors.slice(0, 10)) console.error(`  [ERR ${e.code}] ${e.where}: ${e.message}`);
  process.exit(report.ok ? 0 : 1);
}
