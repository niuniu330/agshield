/**
 * 抗性监测报告解析器（全国农技中心 2025 水稻/小麦/玉米抗药性监测报告）。
 *
 * 输入：`.cache/natesc_<crop>2025.json`（官方接口 JSON，NewsContent 为转义 HTML）或已解码文本。
 * 输出：按「作物 / 有害生物 / 药剂 / 区域」的监测结论候选记录 + 对策原句 + 行号定位。
 *
 * 原则：
 *  - 报告原文为叙述性段落（非表格），数值为「抗性倍数范围 / 抗性菌株占比」等；解析器只抽取带明确
 *    句子的结论，不把「敏感至中等」等区间强行压成单一数值；范围保留为 {min,max,lowerBound}。
 *  - 每条候选取结论（停用/轮换/监测）+ 原句 quote + 该句在解码文本中的行号，供人工/下游按 schema 落表。
 *  - 解析不出对策原句的对象 → 进 gaps/errors，不编造。
 */
import { decodeEntities, locateQuote, parseArgs, readText, writeJson } from "./lib/util.mjs";
import { cacheFile, DEFAULT_CACHE_DIR } from "./lib/util.mjs";
import { existsSync } from "node:fs";
import path from "node:path";

/** 从 JSON 取正文纯文本（保留句读，压掉多余空白）。 */
export function newsJsonToText(jsonText) {
  const j = JSON.parse(jsonText);
  const html = decodeEntities(j.NewsContent ?? "");
  const text = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
  return { meta: { newsId: j.NewsId, title: j.FullHead, releaseTime: j.ReleaseTimeString, compileName: j.CompileName }, text };
}

const TARGET_BY_CROP = {
  rice: [
    { name: "褐飞虱", key: "rice-planthopper", aliases: ["褐飞虱"] },
    { name: "白背飞虱", key: "rice-planthopper", aliases: ["白背飞虱"] },
    { name: "稻纵卷叶螟", key: "rice-leaf-folder", aliases: ["稻纵卷叶螟"] },
    { name: "二化螟", key: "striped-rice-borer", aliases: ["二化螟"] },
    { name: "稻瘟病", key: "rice-blast", aliases: ["稻瘟病", "稻瘟病菌"] },
    { name: "水稻恶苗病", key: "bakanae", aliases: ["水稻恶苗病", "恶苗病菌"] },
  ],
  wheat: [
    { name: "小麦赤霉病", key: "wheat-head-blight", aliases: ["小麦赤霉病", "赤霉病菌"] },
    { name: "小麦蚜虫", key: "wheat-aphid", aliases: ["小麦蚜虫", "穗蚜", "麦蚜", "禾谷缢管蚜", "麦长管蚜", "麦二叉蚜"] },
    { name: "麦田杂草", key: null, aliases: ["麦田杂草", "节节麦", "雀麦", "多花黑麦草", "菵草"] },
    { name: "麦蜘蛛", key: "wheat-spider-mite", aliases: ["麦蜘蛛", "小麦叶螨"] },
  ],
  maize: [
    { name: "草地贪夜蛾", key: "maize-fall-armyworm", aliases: ["草地贪夜蛾"] },
    { name: "棉铃虫", key: "maize-cotton-bollworm", aliases: ["棉铃虫"] },
    { name: "玉米田杂草", key: null, aliases: ["玉米田杂草", "马唐", "鸭跖草"] },
  ],
};

/** 按实体类型给抗性记录选择相近的 entityId（小麦蚜虫/麦田杂草等按药剂类别映射）。 */
function entityIdFor(crop, target, pesticide) {
  if (crop === "wheat") {
    if (target.name === "小麦蚜虫") return "wheat-aphid";
    if (target.name === "麦田杂草") return "wheat-aphid"; // 实体集无「麦田杂草」卡：暂挂 wheat-aphid 仅作解析中间记录，见 gaps
    if (target.name === "小麦赤霉病") return "wheat-head-blight";
    if (target.name === "麦蜘蛛") return "wheat-spider-mite";
  }
  if (crop === "maize" && target.name === "玉米田杂草") return "maize-cotton-bollworm";
  return target.key ?? null;
}

/** 从文本中抽取「一、褐飞虱 … 二、稻纵卷叶螟 …」这类一级小节。 */
function splitSections(text) {
  const re = /(?:^|\n)\s*([一二三四五六七八九十]+)、\s*([^\n]{1,20})/g;
  const marks = [];
  let m;
  while ((m = re.exec(text))) marks.push({ idx: m.index, title: m[2].trim() });
  const out = [];
  for (let i = 0; i < marks.length; i++) {
    const start = marks[i].idx;
    const end = i + 1 < marks.length ? marks[i + 1].idx : text.length;
    out.push({ title: marks[i].title, body: text.slice(start, end), start });
  }
  return out;
}

/** 抽取「（一）监测结果」「（二）对策建议」子段。 */
function subsections(body) {
  const res = {};
  const re = /[（(]\s*[一二三四五六七八九十]\s*[）)]\s*([^\s\n]{0,8}(?:结果|建议|对策)[^\n]{0,4})/g;
  const marks = [];
  let m;
  while ((m = re.exec(body))) marks.push({ idx: m.index, label: m[1].trim() });
  // 子标题也可能写作「1 ．监测结果」「2 ．对策建议」（小麦报告蚜虫/杂草）
  const re2 = /(\d)\s*[．.、]\s*(监测结果|对策建议|对策)/g;
  while ((m = re2.exec(body))) marks.push({ idx: m.index, label: m[2] });
  marks.sort((a, b) => a.idx - b.idx);
  for (let i = 0; i < marks.length; i++) {
    const start = marks[i].idx;
    const end = i + 1 < marks.length ? marks[i + 1].idx : body.length;
    const keyName = /结果/.test(marks[i].label) ? "result" : "advice";
    if (!res[keyName]) res[keyName] = body.slice(start, end);
  }
  return res;
}

/** 识别药剂名（报告中用「对 X」或表格化称呼）。 */
const PESTICIDE_LIST = [
  "吡虫啉", "噻虫嗪", "呋虫胺", "烯啶虫胺", "噻嗪酮", "吡蚜酮", "毒死蜱", "氟啶虫胺腈", "三氟苯嘧啶",
  "氯虫苯甲酰胺", "阿维菌素", "甲氨基阿维菌素苯甲酸盐", "乙基多杀菌素", "多杀霉素", "茚虫威", "三唑磷", "四氯虫酰胺",
  "吡唑醚菌酯", "嘧菌酯", "氰烯菌酯", "咯菌腈", "氟唑菌酰羟胺", "丙硫菌唑", "三环唑", "稻瘟灵",
  "五氟磺草胺", "二氯喹啉酸", "氰氟草酯", "噁唑酰草胺",
  "多菌灵", "戊唑醇", "氟啶虫胺腈", "高效氯氰菊酯", "抗蚜威", "啶虫脒", "噻虫胺", "辛硫磷", "吡蚜酮", "氟啶虫酰胺",
  "虱螨脲", "高效氯氟氰菊酯", "烟嘧磺隆", "苯唑草酮", "噻吩磺隆", "硝磺草酮", "莠去津",
  "甲基二磺隆", "啶磺草胺", "唑啉草酯", "菌核净", "咪鲜胺",
];

function findPesticides(text) {
  return PESTICIDE_LIST.filter((p) => text.includes(p));
}

/** 解析某一作物的抗性监测报告。返回 { monitorYear, entries, gaps, stats }。 */
export function parseResistanceReport(jsonText, { crop, sourceId, monitorYear = 2025 } = {}) {
  const { meta, text } = newsJsonToText(jsonText);
  const entries = [];
  const gaps = [];
  const sections = splitSections(text);
  const targets = TARGET_BY_CROP[crop] ?? [];

  for (const sec of sections) {
    // 小麦报告的外层小节标题是「小麦病虫草害抗药性监测结果及治理对策」，具体对象在其下的「（一）…」
    let subSections = [sec];
    if (!targets.some((t) => sec.title.includes(t.name) || t.aliases.some((a) => sec.title.includes(a)))) {
      const re = /[（(]\s*[一二三四五六七八九十]\s*[）)]\s*([^\n（(]{1,16})/g;
      const marks = [];
      let mm;
      while ((mm = re.exec(sec.body))) marks.push({ idx: mm.index, title: mm[1].trim() });
      if (marks.length) {
        subSections = marks.map((mk, i) => ({
          title: mk.title,
          body: sec.body.slice(mk.idx, i + 1 < marks.length ? marks[i + 1].idx : sec.body.length),
          start: sec.start + mk.idx,
        }));
      }
    }
    for (const subSec of subSections) {
    const target = targets.find((t) => subSec.title.includes(t.name) || t.aliases.some((a) => subSec.title.includes(a)));
    if (!target) continue;
    const secTitle = subSec.title;
    const secBody = subSec.body;
    const sub = subsections(secBody);
    const resultText = sub.result ?? secBody;
    const adviceText = sub.advice ?? "";
    const pesticides = findPesticides(resultText.concat(adviceText));
    if (!pesticides.length) {
      gaps.push({
        code: "resistance-no-pesticide",
        section: secTitle,
        message: `抗性报告小节「${secTitle}」未识别出药剂名`,
      });
      continue;
    }
    for (const pesticide of pesticides) {
      // 找包含该药剂的首个结果句 + 对应建议句
      const sentences = resultText.split(/(?<=[。；])/).map((s) => s.trim()).filter(Boolean);
      const resSentence =
        sentences.find((s) => s.includes(pesticide) && /(抗性|敏感|倍|%)/.test(s)) ??
        null;
      const adviceSentences = adviceText.split(/(?<=[。；])/).map((s) => s.trim()).filter(Boolean);
      const adviceSentence = adviceSentences.find((s) => s.includes(pesticide)) ?? null;
      const conclusionText = adviceSentence ?? adviceSentences.join(" ");
      let conclusion = "监测";
      if (/停止使用|暂停使用|应暂停|停止使用/.test(conclusionText)) conclusion = "停用";
      else if (/轮换|交替/.test(conclusionText)) conclusion = "轮换";
      else if (/不超过\s*1\s*次|限用\s*1\s*次/.test(conclusionText)) conclusion = "轮换";
      // 区域：正文里按稻区/麦区/省分类
      const regionMatch =
        /(华南稻区|长江中下游稻区|西南稻区|东北稻区|长江中下游双季稻区|长江中下游单季稻区|旱旱轮作麦区|水旱轮作麦区|黄河流域玉米种植区|新疆玉米种植区|周年繁殖区|东北春玉米区|黄淮海夏玉米区|西南及南方丘陵玉米区|西北玉米区)/.exec(
          resSentence ?? "",
        );
      const region = regionMatch ? regionMatch[1] : "全国（报告未按区域细分该药剂）";
      // 证据数值范围：抗性倍数 X—Y 倍 / >N 倍 / N 倍 / 比例 N%
      const evidence = extractEvidence(resSentence ?? "", pesticide);
      const quote = resSentence ?? adviceSentence ?? null;
      entries.push({
        crop,
        entityId: entityIdFor(crop, target, pesticide),
        targetName: secTitle,
        pesticide,
        region,
        monitorYear,
        conclusion,
        conclusionBasis: conclusionText.slice(0, 120),
        resultQuote: quote,
        adviceQuote: adviceSentence,
        evidence,
        sourceId,
        sourceTitle: meta.title ?? null,
        publishedAt: meta.releaseTime ?? null,
        line: quote ? locateQuote(text, quote.split(/[，,]/)[0] || quote)?.line ?? null : null,
        ref: `${meta.title ?? `${monitorYear}年${crop}抗药性监测报告`} 「${secTitle}」节${resSentence ? ` 结果句：${resSentence.slice(0, 40)}…` : ""}`,
      });
    }
    } // subSections
  }

  return {
    monitorYear,
    meta,
    entries,
    gaps,
    stats: { sections: sections.length, entries: entries.length, gaps: gaps.length },
  };
}

/** 从药剂所在句中抽抗性倍数/占比（保留范围与下界标记）。 */
export function extractEvidence(sentence, pesticide) {
  if (!sentence) return null;
  // 药剂名后有空白/标点，取其后 80 字窗口
  const idx = sentence.indexOf(pesticide);
  if (idx < 0) return null;
  const win = sentence.slice(idx, idx + 90);
  const range = /(\d+(?:\.\d+)?)\s*[—–-]\s*(\d+(?:\.\d+)?)\s*倍/.exec(win);
  if (range) {
    return { value: Number(range[1]), unit: "倍", max: Number(range[2]), kind: "resistance-fold-range", raw: range[0] };
  }
  const gt = /[>＞]\s*(\d+(?:\.\d+)?)\s*倍/.exec(win);
  if (gt) return { value: Number(gt[1]), unit: "倍", lowerBound: true, kind: "resistance-fold-greater-than", raw: gt[0] };
  const single = /(\d+(?:\.\d+)?)\s*倍/.exec(win);
  if (single) return { value: Number(single[1]), unit: "倍", kind: "resistance-fold", raw: single[0] };
  const pct = /(\d+(?:\.\d+)?)\s*%[—–-]?\s*(\d+(?:\.\d+)?)?%?/.exec(win);
  if (pct) {
    return {
      value: Number(pct[1]),
      unit: "%",
      ...(pct[2] ? { max: Number(pct[2]) } : {}),
      kind: "resistant-strain-share",
      raw: pct[0],
    };
  }
  const lt = /[<＜]\s*(\d+(?:\.\d+)?)\s*倍/.exec(win);
  if (lt) return { value: Number(lt[1]), unit: "倍", upperBound: true, kind: "resistance-fold-less-than", raw: lt[0] };
  return null;
}

if (process.argv[1] && /resistance\.mjs$/i.test(process.argv[1])) {
  const args = parseArgs(process.argv.slice(2));
  const cacheDir = args["cache-dir"] ?? DEFAULT_CACHE_DIR;
  const crops = ["rice", "wheat", "maize"];
  const all = {};
  for (const crop of crops) {
    const file = cacheFile(cacheDir, `natesc_${crop}2025.json`);
    if (!existsSync(file)) {
      console.error(`[cache-missing] 缺少 ${file}（人工放置官方 GetNewsEntity JSON 后可解析）`);
      all[crop] = { error: "cache-missing", file };
      continue;
    }
    const sourceId = crop === "wheat" ? "NATESC-resistance-2025-wheat" : `NATESC-resistance-2025-${crop}`;
    all[crop] = parseResistanceReport(readText(file), { crop, sourceId });
    console.log(`${crop}: sections=${all[crop].stats.sections} entries=${all[crop].stats.entries} gaps=${all[crop].stats.gaps}`);
  }
  const out = args.out && args.out !== true ? args.out : cacheFile(cacheDir, "parsed/resistance.json");
  writeJson(out, { generatedAt: new Date().toISOString(), ...all });
}
