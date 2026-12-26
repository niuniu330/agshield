/**
 * 农药登记证 / 电子标签解析器（ICAMA，中国农药信息网）。
 *
 * 两类输入（缓存或人工放置均可）：
 *  1) 登记证详情页 viewpd.do?id=<id>（`.cache/icama_detail_test.html`）
 *  2) 标签页 tagview.do?pdno=<证号>（`.cache/icama_tagview_test.bin`）
 *
 * 输出区分：
 *  - registrations：登记证信息 + 作物/场所使用范围表（登记证号 + 首次批准日期 + 详见行）
 *  - labels：标签上的使用范围表 + 安全间隔期 / 每季最多次数原文（从「注意事项」抽句，quote 必带）
 * 登记标签 ≠ 标准剂量：这里只产出 registrations 记录；l3-doses 只引 GB/T 8321 或 DB32/T 4715-2024 附录B。
 */
import { readHtmlText, textLinesFromHtml } from "./lib/html.mjs";
import { locateQuote, normalizeDate } from "./lib/util.mjs";

function cellText(html) {
  return readHtmlText(html).replace(/\s+/g, " ").trim();
}

/** 解析登记证详情页（viewpd.do）。 */
export function parseRegistrationDetail(html) {
  const text = readHtmlText(html);
  const lines = textLinesFromHtml(html);
  const pickAfter = (label) => {
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const pos = l.indexOf(label);
      if (pos < 0) continue;
      let after = l.slice(pos + label.length).replace(/^[：:>\s]+/, "").trim();
      // 同一行可能跟在下一个字段标签之后 → 截断
      after = after.replace(/\s+[^\s：:]{1,12}[：:].*$/, "").trim();
      if (after && after !== "-->" && after !== ">") return after;
      for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
        const v = lines[j].trim();
        if (v && !v.endsWith("：") && v !== "-->" && v !== ">") return v;
      }
    }
    return null;
  };
  const regNo = pickAfter("登记证号：");
  const firstApproved = normalizeDate(pickAfter("首次批准日期：") ?? "");
  const validUntil = normalizeDate(pickAfter("有效期至：") ?? "");
  const productName = pickAfter("农药名称：");
  const registrant = pickAfter("登记证持有：") ?? pickAfter("登记证持有人：");
  const formulation = pickAfter("剂型：");
  const toxicity = pickAfter("毒性：");
  const category = pickAfter("农药类别：");
  const totalContent = pickAfter("总有效成分含量：");
  // 有效成分表
  const ingredients = [];
  const aiHeader = lines.findIndex((l) => l === "有效成分" || l.startsWith("有效成分"));
  const aiEnd = lines.findIndex((l) => l.includes("制剂用药量信息"));
  if (aiHeader >= 0) {
    const stop = aiEnd > aiHeader ? aiEnd : Math.min(lines.length, aiHeader + 30);
    for (let i = aiHeader + 1; i + 2 < stop; i++) {
      const a = lines[i];
      const b = lines[i + 1];
      const c = lines[i + 2];
      if (!a || !b || !c) continue;
      if (!/[A-Za-z]{3,}/.test(b) || !/[%克升]/.test(c)) continue;
      if (/有效成分|含量|英文/.test(a)) continue;
      ingredients.push({ activeIngredient: a, nameEn: b, content: c });
      i += 2;
    }
  }
  // 制剂用药量信息表
  const uses = [];
  const useHeader = lines.findIndex((l) => l.includes("作物/场所"));
  if (useHeader >= 0) {
    let i = useHeader + 4;
    while (i + 3 < lines.length) {
      const crop = lines[i];
      const target = lines[i + 1];
      const dosage = lines[i + 2];
      const method = lines[i + 3];
      if (/^[<-]|^--|待核实|^$/.test(crop) || crop.includes("制剂用药量")) break;
      if (!target || !/[%克升]/.test(contentOf(dosage))) break;
      uses.push({ cropOrSite: crop, target, dosageRaw: dosage, method });
      i += 4;
    }
  }
  return {
    kind: "registration",
    registrationNo: regNo,
    productName,
    registrant,
    firstApprovedDate: firstApproved,
    validUntil,
    formulation,
    toxicity,
    category,
    totalContent,
    ingredients,
    uses,
    lineLocator: { registrationNoLine: lines.findIndex((l) => l.includes("登记证号：")) + 1 },
  };
}

function contentOf(s) {
  return s ?? "";
}

/**
 * 解析电子标签页（tagview.do?pdno=...）。
 * 输出：标签抬头 + 使用范围表（逐行：作物/场所、防治对象、用药量、施用方式）+ PHI/每季次数原文句。
 */
export function parseLabelPage(html, opts = {}) {
  const lines = textLinesFromHtml(html);
  const text = lines.join("\n");
  const pick = (label) => {
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const pos = l.indexOf(label);
      if (pos < 0) continue;
      const after = l.slice(pos + label.length).replace(/^[：:]\s*/, "").trim();
      if (after) return after;
      for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
        const v = lines[j].trim();
        if (v && !v.endsWith("：")) return v;
      }
    }
    return null;
  };
  const registrationNo = pick("农药登记证号：");
  const registrant = pick("登记证持有人：");
  const productName = pick("农药名称：");
  const formulation = pick("剂型：");
  const totalContent = pick("总有效成分含量：");
  const approvalDate = normalizeDate(pick("核准日期：") ?? "");
  const reApprovalDate = normalizeDate(pick("重新核准日期：") ?? "");
  const toxicity = pick("毒性及其标识：");
  const activeContent = pick("有效成分及其含量：");
  // 使用范围表：从「使用范围和使用方法：」之后到「使用技术要求」之前
  const uses = [];
  const startIdx = lines.findIndex((l) => l.includes("使用范围和使用方法"));
  const endIdx = lines.findIndex((l) => l.includes("使用技术要求"));
  if (startIdx >= 0) {
    let i = startIdx + 1;
    // 跳过表头 作物/场所 防治对象 用药量（制剂量/亩） 施用方式
    while (i < lines.length && !lines[i].includes("作物/场所")) i++;
    i += 4;
    const stop = endIdx > 0 ? endIdx : lines.length;
    while (i + 3 < stop) {
      const cropOrSite = lines[i];
      const target = lines[i + 1];
      const dosageRaw = lines[i + 2];
      const method = lines[i + 3];
      if (!dosageRaw || !/\d/.test(dosageRaw)) break;
      uses.push({ cropOrSite, target, dosageRaw, method });
      i += 4;
    }
  }
  // PHI / 每季次数：从「注意事项」段落抽含「安全间隔期」或「最多……次」的句子（逐字原文）
  const notesIdx = lines.findIndex((l) => l.startsWith("注意事项"));
  const notesText = notesIdx >= 0 ? lines.slice(notesIdx, notesIdx + 6).join(" ") : "";
  const sentences = notesText
    .split(/(?<=[。；;])/)
    .map((s) => s.trim())
    .filter(Boolean);
  const phiSentence = sentences.find((s) => /安全间隔期/.test(s)) ?? null;
  const maxAppsSentence = sentences.find((s) => /最多.*(使用)?次数|最多使用\s*\d+\s*次|每季.*不超过\s*\d+\s*次/.test(s)) ?? null;
  const phiMatch = phiSentence ? /安全间隔期为?\s*(\d+)\s*天/.exec(phiSentence) : null;
  const maxMatch = maxAppsSentence ? /最多.*?(\d+)\s*次/.exec(maxAppsSentence) : null;
  const usageTechIdx = lines.findIndex((l) => l.includes("使用技术要求"));
  const usageTechQuote = usageTechIdx >= 0 ? lines[usageTechIdx + 1] ?? null : null;

  const quoteLocators = {};
  if (phiSentence) quoteLocators.safetyInterval = locateQuote(text, phiSentence);
  if (maxAppsSentence) quoteLocators.maxApplications = locateQuote(text, maxAppsSentence);
  if (usageTechQuote) quoteLocators.usageTech = locateQuote(text, usageTechQuote);

  return {
    kind: "label",
    registrationNo,
    productName,
    registrant,
    formulation,
    toxicity,
    totalContent,
    activeContent,
    approvalDate,
    reApprovalDate,
    uses,
    phiDays: phiMatch ? Number(phiMatch[1]) : null,
    maxApplicationsPerSeason: maxMatch ? Number(maxMatch[1]) : null,
    phiSentence,
    maxAppsSentence,
    usageTechQuote,
    quoteLocators,
    ...(opts.registrationNoOverride ? { registrationNo: opts.registrationNoOverride } : {}),
  };
}

/** 构建符合 kb schema 的 registration 记录（一条作物×用途一行）。 */
export function toRegistrationEntries(detail, label, { clue = "rice", sourceId = "ICAMA-registration", evidenceFile = "", registry = {} } = {}) {
  const out = [];
  const regNo = detail?.registrationNo ?? label?.registrationNo;
  const approvalDate = label?.approvalDate ?? detail?.firstApprovedDate;
  if (!regNo || !approvalDate) return out;
  const aiList = detail?.ingredients?.length
    ? detail.ingredients.map((i) => `${i.activeIngredient} ${i.content}`).join("；")
    : label?.activeContent ?? detail?.productName ?? "";
  const productName = detail?.productName ?? label?.productName ?? "";
  const uses = detail?.uses?.length ? detail.uses : label?.uses ?? [];
  const formulation = detail?.formulation ?? label?.formulation ?? "";
  let n = 0;
  for (const u of uses) {
    if (u.cropOrSite !== "水稻" && clue === "rice" && u.cropOrSite !== "水稻") continue;
    n++;
    const rowNo = n;
    out.push({
      id: `${clue}-reg-${regNo.toLowerCase()}-${rowNo}`,
      crop: clue,
      registrationNo: regNo,
      approvalDate,
      validUntil: detail?.validUntil ?? undefined,
      registrant: detail?.registrant ?? label?.registrant ?? undefined,
      activeIngredient: productName || aiList,
      content: detail?.totalContent ?? label?.totalContent ?? "",
      formulation,
      target: u.target,
      applicationMethod: u.method,
      dosage: u.dosageRaw ? { raw: u.dosageRaw } : undefined,
      phiDays: label?.phiDays ?? null,
      maxApplicationsPerSeason: label?.maxApplicationsPerSeason ?? undefined,
      stageOrCondition: label?.usageTechQuote ?? u.usageTech ?? undefined,
      citations: [
        {
          title: `农药登记证 ${regNo}（${productName}）`,
          ref: `农药登记证 ${regNo} 核准日期 ${approvalDate} 作物/场所「${u.cropOrSite}」防治对象「${u.target}」行${label?.phiSentence ? `；标签注意事项「${label.phiSentence}」` : ""}`,
          url: `https://www.icama.cn/BasicdataSystem/pesticideRegistration/tagview.do?pdno=${regNo}`,
          publisher: "农业农村部农药检定所（中国农药信息网）",
          publishedAt: approvalDate,
          accessedAt: "2026-12-25",
          authority: "L3",
        },
      ],
      evidence: {
        sourceId,
        cachedFile: evidenceFile,
        detailUsesLine: rowNo,
        labelUseRow: rowNo,
        phiSentence: label?.phiSentence ?? null,
        maxAppsSentence: label?.maxAppsSentence ?? null,
        quoteLocators: label?.quoteLocators ?? {},
        schemaNote:
          "当前为解析中间记录：dosage 保留原始制剂用量字符串；入 l3-registrations 时须按 schema 转 dosage{value,unit}，缺 PHI 的证号不得编造（phiDays 需人工确认后补）。",
      },
    });
  }
  return out;
}
