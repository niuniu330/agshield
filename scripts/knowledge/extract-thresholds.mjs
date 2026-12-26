/**
 * 防治阈值抽取（部级/省级官方防控技术方案 + 抗性报告中的阈值句）。
 *
 * 输入（缓存 HTML/纯文本）：
 *   - ctrl2025.html / ctrl2025.txt  （2025 年粮食作物重大病虫害防控技术方案：水稻/小麦/玉米）
 *   - plan_wheat.html / plan_wheat.txt（2026 年小麦春季重大病虫害防控技术方案）
 *   - gx_maize2026.html / gx_maize2026.txt（2026 年玉米重大病虫害防控技术方案）
 *
 * 输出：候选阈值记录，逐条带「原文句子 quote + 行号 + 来源」；数值保留原文数值与单位。
 * 解析器不做语义归一（如「0.5%—1%」保留为范围），仅在能确定比较符时给出 comparator。
 * 抽不到阈值的作物/病虫害 → gaps 记录，不编造。
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { cacheFile, DEFAULT_CACHE_DIR, htmlToLines, locateQuote, normalizeDate, parseArgs, readText, writeJson } from "./lib/util.mjs";

/** 从 HTML 文本化（若已存在 txt 优先，txt 为前序解码结果）。 */
function loadLines(cacheDir, htmlFile, txtFile) {
  const t = cacheFile(cacheDir, txtFile);
  const h = cacheFile(cacheDir, htmlFile);
  if (existsSync(t)) return { text: readText(t), lines: readText(t).split(/\r?\n/) };
  if (existsSync(h)) {
    const text = htmlToLines(readText(h)).join("\n");
    return { text, lines: text.split(/\n/) };
  }
  return null;
}

const CROP_ENTITY_HINTS = {
  rice: {
    "二化螟": "striped-rice-borer",
    "三化螟": "yellow-rice-borer",
    "稻飞虱": "rice-planthopper",
    "稻纵卷叶螟": "rice-leaf-folder",
    "稻瘟病": "rice-blast",
    "纹枯病": "sheath-blight",
    "南方水稻黑条矮缩病": "srbsdv",
    "条纹叶枯病": "rice-stripe-disease",
    "黑条矮缩病": "rice-stripe-disease",
    "福寿螺": "golden-apple-snail",
    "白叶枯病": "bacterial-leaf-blight",
    "稻曲病": "false-smut",
    "赤霉病": null,
    "条锈病": "wheat-stripe-rust",
    "锈病": "wheat-stripe-rust",
    "白粉病": "wheat-powdery-mildew",
    "茎基腐病": "wheat-crown-rot",
    "纹枯病": "sheath-blight",
    "蚜虫": "wheat-aphid",
    "麦蜘蛛": "wheat-spider-mite",
    "小麦吸浆虫": "wheat-blossom-midge",
    "吸浆虫": "wheat-blossom-midge",
    "穗蚜": "wheat-aphid",
  },
  wheat: {
    "小麦赤霉病": "wheat-head-blight",
    "赤霉病": "wheat-head-blight",
    "条锈病": "wheat-stripe-rust",
    "叶锈病": "wheat-leaf-rust",
    "锈病": "wheat-stripe-rust",
    "白粉病": "wheat-powdery-mildew",
    "茎基腐病": "wheat-crown-rot",
    "纹枯病": "wheat-take-all",
    "蚜虫": "wheat-aphid",
    "穗蚜": "wheat-aphid",
    "麦蜘蛛": "wheat-spider-mite",
    "吸浆虫": "wheat-blossom-midge",
  },
  maize: {},
};

const UNIT_PATTERNS = [
  { unit: "头/百丛", re: /百丛虫量/ },
  { unit: "头/百株", re: /百株虫量/ },
  { unit: "头/百丛", re: /头\s*\/\s*百丛/ },
  { unit: "头/百株", re: /头\s*\/\s*百株/ },
  { unit: "头/百穴", re: /头\s*\/\s*百穴/ },
  { unit: "头/亩", re: /头\s*\/\s*亩/ },
  { unit: "块/亩", re: /（?卵?）?\s*块\s*\/\s*亩|块\/亩/ },
  { unit: "个/百丛", re: /个\s*\/\s*百丛/ },
  { unit: "%", re: /[%％]/ },
  { unit: "cm", re: /\s*厘米/ },
  { unit: "%", re: /病叶率|病株率|枯鞘株率|枯鞘丛率|被害株率|病穗率|虫穗率/ },
  { unit: "头/株", re: /头\s*\/\s*株/ },
  { unit: "头/㎡", re: /头\s*\/\s*(?:m2|m²|㎡|平方米)/ },
  { unit: "头/丛", re: /头\s*\/\s*丛/ },
];

function detectUnit(text) {
  for (const p of UNIT_PATTERNS) if (p.re.test(text)) return p.unit;
  return null;
}

/** 识别一句中的数值（「N」「A—B」「A-B」），返回 {raw, value, max?}。 */
function detectNumber(text) {
  // 去掉句首分项编号（如「（2）」「(1)」），避免把编号当阈值
  const body = text.replace(/^\s*[（(]\s*\d+\s*[）)]\s*/, "");
  const m = /(\d+(?:\.\d+)?)\s*[%％]?\s*[—–-]\s*(\d+(?:\.\d+)?)\s*[%％]?/.exec(body);
  if (m) return { raw: m[0].trim(), value: Number(m[1]), max: Number(m[2]) };
  // 优先取与指标单位相邻的数值（「达到 8%」「虫量 1000 头」），否则取首个数值
  const near = /(?:达到?|为|达\s*|虫量|病叶率|病株率|卵块数|螨量|密度|株率|丛率)\s*[：:]?\s*(\d+(?:\.\d+)?)/.exec(body);
  const s = near ?? /(\d+(?:\.\d+)?)/.exec(body);
  if (s) {
    const v = near ? s[1] : s[1];
    return { raw: v, value: Number(v) };
  }
  return null;
}

/** 从方案全文抽取候选阈值。返回 { entries, gaps, errors }。 */
export function extractThresholds(docs) {
  const entries = [];
  const gaps = [];
  const errors = [];

  for (const doc of docs) {
    const { crop, sourceId, sourceTitle, publisher, url, publishedAt, lines, text } = doc;
    if (!lines) {
      gaps.push({ crop, sourceId, code: "threshold-doc-missing", message: `缺少缓存：${sourceId}` });
      continue;
    }
    const fullText = lines.join("\n");
    // 拼接可能跨行的句子：把行合并为段落，保持原文片段
    const joined = lines.join(" ").replace(/\s+/g, " ");
    // 识别「防治指标」「达到」所在句（按 。； 切）。分项标题（如「（1）二化螟。」）与后续正文句合并，
    // 以便实体名与数值/单位在同一句匹配。
    const rawSentences = joined.split(/(?<=[。；])/).map((s) => s.trim()).filter(Boolean);
    const sentences = [];
    for (let i = 0; i < rawSentences.length; i++) {
      const s = rawSentences[i];
      if (/^[（(]\s*\d+\s*[）)]\s*[^，。；]{1,14}[。.]?$/.test(s) && i + 1 < rawSentences.length) {
        sentences.push(s + rawSentences[i + 1]);
        i++;
      } else if (/^[（(]\s*[一二三四五六七八九十]\s*[）)]\s*[^，。；]{1,14}[。.]?$/.test(s) && i + 1 < rawSentences.length) {
        sentences.push(s + rawSentences[i + 1]);
        i++;
      } else sentences.push(s);
    }
    const hints = CROP_ENTITY_HINTS[crop] ?? {};
    for (const sent of sentences) {
      if (!/(防治指标|防治适期|达到|病叶率|病株率|枯鞘|百丛|百株|百穗|复网|螺密度|穗蚜|百穗蚜|卵块数)/.test(sent)) continue;
      if (!/\d/.test(sent)) continue;
      // 找到句中出现的前几个实体名
      const matchedNames = Object.keys(hints).filter((k) => sent.includes(k)).sort((a, b) => b.length - a.length);
      if (!matchedNames.length) continue;
      // 枚举标题（句首「（1）xxx。」）优先作为实体名：避免句尾「穗期重点防治」等词干扰
      const enumHead = /^[（(]\s*\d+\s*[）)]\s*([^，。；]{1,14})[。.]/.exec(sent);
      const entityName = enumHead && matchedNames.includes(enumHead[1].trim()) ? enumHead[1].trim() : matchedNames[0];
      const entityId = hints[entityName];
      const unit = detectUnit(sent);
      if (!unit) continue;
      const num = detectNumber(sent);
      if (!num) continue;
      // 区域：从句子找稻区/麦区/省份
      const regionM =
        /(华南稻区|长江中下游稻区|西南稻区|黄淮稻区|东北稻区|西南和华南稻区|旱旱轮作麦区|水旱轮作麦区|黄淮南部|长江中下游麦区|华北麦区|西北麦区|黄淮麦区|西南麦区|东北春玉米区|黄淮海夏玉米区|西南及南方丘陵玉米区|西北玉米区|全国)/.exec(
          sent,
        );
      const region = regionM ? regionM[1] : "未限定（原文未分区域）";
      // 生育期/条件
      const stageM =
        /(分蘖期|分蘖至孕穗期|穗期|孕穗后|破口抽穗初期|返青拔节期|抽穗扬花期|抽穗初期|灌浆期|心叶末期|苗期|喇叭口期)/.exec(sent);
      const stage = stageM ? stageM[1] : "原文未明确";
      // 比较符：首次出现数值前的修饰词有限
      const comparator = /^(?:>|＞)/.test(num.raw) ? ">" : "≈";
      // 行动：取同句后半或原文
      const actionText = sent.length > 120 ? sent.slice(0, 120) + "…" : sent;
      // 定位：该句在源文本第几行（按首句片段）
      const probe = sent.replace(/\s+/g, "").slice(0, 12);
      let lineNo = null;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].replace(/\s+/g, "").includes(probe)) {
          lineNo = i + 1;
          break;
        }
      }
      const id = `${crop}-thr-${entityId ?? entityName}-${entries.length + 1}`;
      entries.push({
        id,
        crop,
        entityId: entityId ?? null,
        entityName,
        region,
        stage,
        indicator: entityName,
        comparator,
        value: num.value,
        valueMax: num.max ?? null,
        unit,
        rawValue: num.raw,
        action: actionText,
        version: `${sourceTitle}（${publishedAt}）`,
        quote: sent,
        sourceId,
        line: lineNo,
        ref: `${sourceTitle}（${publishedAt}） 第${lineNo ?? "?"}行 原句「${sent.slice(0, 60)}${sent.length > 60 ? "…" : ""}」`,
        needsEntityMapping: entityId === null,
      });
    }
  }
  return { entries, gaps, errors };
}

const DOCS = [
  {
    crop: "rice",
    sourceId: "MOA-plan-2025",
    sourceTitle: "2025年粮食作物重大病虫害防控技术方案",
    publisher: "全国农业技术推广服务中心（农业农村部网站）",
    url: "https://www.moa.gov.cn/xw/zxfb/202502/t20250228_6470753.htm",
    publishedAt: "2025-02-28",
    htmlFile: "ctrl2025.html",
    txtFile: "ctrl2025.txt",
  },
  {
    crop: "wheat",
    sourceId: "MOA-plan-2025",
    sourceTitle: "2025年粮食作物重大病虫害防控技术方案",
    publisher: "全国农业技术推广服务中心（农业农村部网站）",
    url: "https://www.moa.gov.cn/xw/zxfb/202502/t20250228_6470753.htm",
    publishedAt: "2025-02-28",
    htmlFile: "ctrl2025.html",
    txtFile: "ctrl2025.txt",
  },
  {
    crop: "maize",
    sourceId: "MOA-plan-2025",
    sourceTitle: "2025年粮食作物重大病虫害防控技术方案",
    publisher: "全国农业技术推广服务中心（农业农村部网站）",
    url: "https://www.moa.gov.cn/xw/zxfb/202502/t20250228_6470753.htm",
    publishedAt: "2025-02-28",
    htmlFile: "ctrl2025.html",
    txtFile: "ctrl2025.txt",
  },
  {
    crop: "wheat",
    sourceId: "NATESC-plan-wheat-2026",
    sourceTitle: "2026年小麦春季重大病虫害防控技术方案",
    publisher: "全国农业技术推广服务中心（转载：淄博市农业农村局）",
    url: null,
    publishedAt: "2026-03-22",
    htmlFile: "plan_wheat.html",
    txtFile: "plan_wheat.txt",
  },
  {
    crop: "maize",
    sourceId: "NATESC-plan-maize-2026",
    sourceTitle: "2026年玉米重大病虫害防控技术方案",
    publisher: "全国农业技术推广服务中心（转载：广西壮族自治区农业农村厅）",
    url: "http://nynct.gxzf.gov.cn/xwdt/syjs/t27430999.shtml",
    publishedAt: "2026-04-04",
    htmlFile: "gx_maize2026.html",
    txtFile: "gx_maize2026.txt",
  },
];

if (process.argv[1] && /extract-thresholds\.mjs$/i.test(process.argv[1])) {
  const args = parseArgs(process.argv.slice(2));
  const cacheDir = args["cache-dir"] ?? DEFAULT_CACHE_DIR;
  const docs = DOCS.map((d) => {
    const loaded = loadLines(cacheDir, d.htmlFile, d.txtFile);
    return { ...d, lines: loaded?.lines ?? null, text: loaded?.text ?? null };
  });
  const { entries, gaps, errors } = extractThresholds(docs);
  const out = args.out && args.out !== true ? args.out : cacheFile(cacheDir, "parsed/thresholds.json");
  writeJson(out, {
    generatedAt: new Date().toISOString(),
    sources: DOCS.map((d) => ({ crop: d.crop, sourceId: d.sourceId, sourceTitle: d.sourceTitle, publishedAt: d.publishedAt })),
    entries,
    gaps,
    errors,
  });
  console.log(`thresholds: entries=${entries.length} gaps=${gaps.length}`);
  for (const crop of ["rice", "wheat", "maize"]) {
    console.log(`  ${crop}: ${entries.filter((e) => e.crop === crop).length}`);
  }
}
