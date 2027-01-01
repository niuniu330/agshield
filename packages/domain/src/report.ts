/**
 * 结构化回报 module（诊断卡 / 防治卡）：
 * - 会话级凭证账本：检索证据、红线判定、每轮出卡标记的唯一归属；
 * - 引用回填、红线回填与方案校验；
 * - 工具结果 → 派生会话行（diagnosis / preventionPlan / sensorSnapshot / imageAsset）的映射。
 * tools.ts 只保留模型面 schema / 描述与文本格式；projection 只消费派生行。
 */
import { z } from "zod";
import {
  citationCompleteSchema,
  citationInputSchema,
  diagnosisCardSchema,
  preventionBlockSchema,
  type Citation,
  type DiagnosisCard,
  type PreventionPlan,
  type SensorFields,
} from "./rows.js";
import type { RedlineCheckResult, RedlineVerdict } from "./protocol.js";
import { cameraStructuredSchema, sensorStructuredSchema } from "./tool-presentation.js";

/** 一条可被引用的真实检索证据（archive_search / web_search / recall_memory 返回的条目）。 */
export interface EvidenceEntry {
  citeId: string;
  library: "shared" | "pack" | "user-archive" | "web" | "memory";
  ref: string;
  title: string;
  url?: string;
}

/** 本会话已通过 check_redline 核对的成分判定。 */
export interface RedlineRecord {
  substance: string;
  normalized: string;
  verdict: RedlineVerdict;
  reason: string;
}

export interface RedlineMeta {
  crop: string;
  effectiveFrom: string;
  source: string;
  versionDate?: string;
}

export type CitationInput = z.infer<typeof citationInputSchema>;
export type CompleteCitation = z.infer<typeof citationCompleteSchema>;

/**
 * 引用与红线凭证账本（会话级）：
 * - citations：模型在 report_* 里只能引用这里出现过的 citeId，工具按真实检索结果回填 library/ref/title/url；
 * - redline：report_prevention 的 redLineChecked 只能由这里的判定结果背书，不接受模型自报；
 * - cards：「一轮一张卡」的标记由账本持有，调用方只调 beginTurn()，不能直接改字段。
 */
export interface EvidenceLedger {
  recordCitation(entry: EvidenceEntry): void;
  recordRedline(result: RedlineCheckResult): void;
  /** 新一轮开始：清掉上一轮的出卡标记（凭证与红线判定跨轮保留）。 */
  beginTurn(): void;
  resolveCitations(citations: CitationInput[]): { resolved: CompleteCitation[]; unknown: string[] };
  /** 在账本里找一个药剂的红线判定：精确名或完整的归一化主干。 */
  redlineFor(names: string[]): RedlineRecord[];
  redlineMeta(): RedlineMeta | undefined;
  hasCard(kind: "diagnosis" | "prevention"): boolean;
  markCard(kind: "diagnosis" | "prevention"): void;
}

/** 兼容部分 OpenAI 兼容网关把嵌套参数序列化为字符串的行为；schema 仍是最终裁判。 */
function parseNested(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const raw = value.trim();
  if (!raw.startsWith("{") && !raw.startsWith("[")) return value;
  try {
    return JSON.parse(raw);
  } catch {
    return value;
  }
}

function normalizeDiagnosisParams(input: unknown): unknown {
  const src = recordOf(input);
  if (!src) return input;
  const out = { ...src };
  for (const key of ["evidence", "differentials", "citations", "caveats"]) out[key] = parseNested(src[key]);
  if (typeof src.confidence === "string" && src.confidence.trim()) out.confidence = Number(src.confidence);
  if (src.refused === "true" || src.refused === "false") out.refused = src.refused === "true";
  return out;
}

function normalizePreventionParams(input: unknown): unknown {
  const src = recordOf(input);
  if (!src) return input;
  const plans = parseNested(src.plans);
  return {
    ...src,
    citations: parseNested(src.citations),
    plans: Array.isArray(plans) ? plans.map((plan) => {
      const p = recordOf(plan);
      return p ? { ...p, citationIds: parseNested(p.citationIds) } : plan;
    }) : plans,
  };
}

function recordOf(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

// ---------------------------------------------------------------------------
// 入参 schema（tools.ts 据此生成模型面 JSON Schema）
// ---------------------------------------------------------------------------

/** report_diagnosis 只产出诊断结论；防治建议是独立的 report_prevention 工具。 */
export const diagnosisPayloadSchema = diagnosisCardSchema
  .omit({ prevention: true })
  // 入参宽松：只给 citeId 时 library/ref/title 由工具按检索结果回填；落库时再按 citationCompleteSchema 校验
  .extend({ citations: z.array(citationInputSchema).default([]) });

/** report_prevention 的入参：plans + redLineSummary + citations + title。 */
export const preventionPayloadSchema = preventionBlockSchema.extend({
  title: z.string().default("防治建议"),
  // 入参宽松：只给 citeId 时 library/ref/title 由工具按检索结果回填；落库时再按 citationCompleteSchema 校验
  citations: z.array(citationInputSchema).default([]),
});
export type PreventionCard = z.infer<typeof preventionPayloadSchema>;

// ---------------------------------------------------------------------------
// 药名归一与红线查找
// ---------------------------------------------------------------------------

/** 剂型后缀：长串优先，避免「可湿性粉剂」被「粉剂」先吃掉。 */
const FORM_SUFFIXES = [
  "种子处理可分散粉剂", "种子处理微囊悬浮剂", "种子处理悬浮剂", "可分散油悬浮剂",
  "微囊悬浮剂", "可湿性粉剂", "水分散粒剂", "可溶粉剂", "可溶液剂", "可溶粒剂",
  "超低容量液剂", "悬乳剂", "水乳剂", "微乳剂", "悬浮剂", "颗粒剂", "水剂", "乳油",
  "粉剂", "种衣剂", "缓释剂", "原药", "母药", "大粒剂", "泡腾片剂", "展膜油剂", "饵剂",
  "蒸散剂", "烟剂", "气雾剂", "胶饵", "片剂", "母液", "涂抹剂", "缓释粒剂", "撒滴剂",
  "浓乳剂", "微囊粒剂", "膏剂", "糊剂", "油悬浮剂", "油剂",
].sort((a, b) => b.length - a.length);

/** 药名归一化：剥离含量、剂型、括号注释，供名录和凭证共用（保留复配连接符 ·）。 */
export function normalizeSubstanceName(raw: string): string {
  let name = (raw ?? "").trim().replace(/[０-９]/g, (n) => String(n.charCodeAt(0) - 0xff10));
  if (!name) return "";
  name = name.replace(/\d+(?:\.\d+)?\s*(?:亿|万)?\s*(?:CFU|IU|孢子)?\s*[/／]\s*(?:克|毫升|g|mL)/gi, " ");
  name = name.replace(/\d+(?:\.\d+)?\s*(?:g|克|kg|千克)\s*[/／]\s*(?:L|升)/gi, " ");
  name = name.replace(/\d+(?:\.\d+)?\s*[%％]\s*(?:[a-zA-Z]+)?/g, " ");
  name = name.replace(/（[^）]*）/g, " ").replace(/\([^)]*\)/g, " ");
  name = name.replace(/[\s　]+/g, "").replace(/・/g, "·");
  for (const suffix of FORM_SUFFIXES) {
    if (name.endsWith(suffix)) {
      name = name.slice(0, -suffix.length);
      break;
    }
  }
  for (const suffix of FORM_SUFFIXES) {
    name = name.split(suffix).join("");
  }
  name = name.replace(/^[-—·]+|[-—·]+$/g, "");
  return name;
}

/** 农药通用名常见末字：识别「模型没填 activeIngredient、但写的确实是药剂」的方案。 */
const PESTICIDE_NAME_TAIL = /(唑|胺|酯|酰|啉|噻|酮|灵|铜|锰|菌素)$/u;

/** 是否属于要参与禁限用红线核对的药剂方案。 */
export function isPesticidePlan(plan: { name: string; dosage?: string | null; phiDays?: number | null; activeIngredient?: string | null }): boolean {
  if (plan.activeIngredient || plan.dosage) return true;
  if (plan.phiDays !== undefined && plan.phiDays !== null) return true;
  const stem = normalizeSubstanceName(plan.name);
  return PESTICIDE_NAME_TAIL.test(stem) || stem.includes("·");
}

function lookupRedline(records: Map<string, RedlineRecord>, names: string[]): RedlineRecord[] {
  const hits = new Map<string, RedlineRecord>();
  for (const name of names) {
    const record = records.get(name.trim()) ?? records.get(normalizeSubstanceName(name));
    if (record) hits.set(record.substance, record);
  }
  return [...hits.values()];
}

export function createEvidenceLedger(): EvidenceLedger {
  const citations = new Map<string, EvidenceEntry>();
  const redline = new Map<string, RedlineRecord>();
  let meta: RedlineMeta | undefined;
  let cards: { diagnosis?: boolean; prevention?: boolean } = {};

  const resolveCitations = (
    inputs: CitationInput[],
  ): { resolved: CompleteCitation[]; unknown: string[] } => {
    const unknown: string[] = [];
    const resolved: CompleteCitation[] = [];
    for (const c of inputs) {
      const hit = c.citeId ? citations.get(c.citeId) : [...citations.values()].find((e) => e.ref === c.ref || (e.url && e.url === c.url));
      if (hit) {
        // 凭证没有 URL 时也要清除模型自填的链接。
        resolved.push({ id: c.id, ...hit });
      } else {
        unknown.push(c.citeId || c.ref || c.title || c.id);
        // 兼容旧模型自述的完整引用，显式给出错误凭证时不得冒充检索结果。
        if (!c.citeId && c.library && c.ref && c.title) resolved.push({ ...c, library: c.library });
      }
    }
    return { resolved, unknown };
  };

  return {
    recordCitation(entry) {
      citations.set(entry.citeId, entry);
    },
    recordRedline(result) {
      for (const j of result.judgements) {
        const record: RedlineRecord = {
          substance: j.substance,
          normalized: j.normalized,
          verdict: j.verdict,
          reason: j.reason,
        };
        redline.set(j.substance, record);
        if (j.normalized) redline.set(j.normalized, record);
        // 归一化主干也要能查到：模型写「三环唑（保护性）」时按主干命中
        const stem = normalizeSubstanceName(j.substance);
        if (stem) redline.set(stem, record);
      }
      meta = {
        crop: result.crop,
        effectiveFrom: result.effectiveFrom,
        source: result.source,
        ...(result.versionDate ? { versionDate: result.versionDate } : {}),
      };
    },
    beginTurn() {
      cards = {};
    },
    resolveCitations,
    redlineFor(names) {
      return lookupRedline(redline, names);
    },
    redlineMeta() {
      return meta;
    },
    hasCard(kind) {
      return cards[kind] === true;
    },
    markCard(kind) {
      cards[kind] = true;
    },
  };
}

// ---------------------------------------------------------------------------
// 回报校验（工具 execute 调用；不抛错，结果由 tools.ts 转成 AgentToolResult）
// ---------------------------------------------------------------------------

export type ReportOutcome<T> =
  | { status: "ok"; card: T; unknown: string[] }
  | { status: "skipped"; reason: string }
  | { status: "invalid"; text: string }
  | { status: "rejected"; text: string; details: Record<string, unknown> };

export function acceptDiagnosisReport(params: unknown, ledger: EvidenceLedger): ReportOutcome<DiagnosisCard> {
  if (ledger.hasCard("diagnosis")) return { status: "skipped", reason: "本轮已出诊断卡" };
  const parsed = diagnosisPayloadSchema.safeParse(normalizeDiagnosisParams(params));
  if (!parsed.success) {
    return {
      status: "invalid",
      text: `诊断卡字段不合法：${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`,
    };
  }
  const raw = parsed.data as DiagnosisCard;
  const { resolved, unknown } = ledger.resolveCitations(raw.citations);
  const card: DiagnosisCard = { ...raw, citations: resolved };
  // 真正出卡后才占位：字段不合法被拒时不该占位，否则模型补齐字段重试会被自己的守卫拦下
  ledger.markCard("diagnosis");
  return { status: "ok", card, unknown };
}

export function acceptPreventionReport(params: unknown, ledger: EvidenceLedger): ReportOutcome<PreventionCard> {
  if (ledger.hasCard("prevention")) return { status: "skipped", reason: "本轮已出防治卡" };
  const parsed = preventionPayloadSchema.safeParse(normalizePreventionParams(params));
  if (!parsed.success) {
    return {
      status: "invalid",
      text: `防治卡字段不合法：${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`,
    };
  }
  const raw = parsed.data;
  const { resolved, unknown } = ledger.resolveCitations(raw.citations);
  const citationIds = new Set(resolved.map((c) => c.id));
  const dangling: string[] = [];
  const dosageWithoutSource: string[] = [];
  const phiWithoutSource: string[] = [];
  const unchecked: string[] = [];
  const prohibited: string[] = [];
  const plans = raw.plans.map((plan) => {
    for (const id of plan.citationIds) {
      if (!citationIds.has(id)) dangling.push(`${plan.name} → ${id}`);
    }
    if (!plan.citationIds.length) {
      if (plan.dosage) dosageWithoutSource.push(plan.name);
      if (plan.phiDays != null) phiWithoutSource.push(plan.name);
    }
    // 红线只认 check_redline 的判定。药剂方案即便模型没填 activeIngredient/剂量也要参与核对：
    // 否则「三环唑（保护性）」这类只写名称的药剂方案会绕开红线核对。
    if (!isPesticidePlan(plan)) {
      return { ...plan, redLineChecked: false };
    }
    const names = plan.activeIngredient ? [plan.activeIngredient, plan.name] : [plan.name];
    // 复配允许核对整剂，或逐项核对全部成分。不能用一个已查成分为另一个成分背书。
    const ingredient = plan.activeIngredient?.trim() || plan.name;
    const parts = normalizeSubstanceName(ingredient).split("·").filter(Boolean);
    const hit = ledger.redlineFor([...names, ...parts]);
    const checked = (value: string) => ledger.redlineFor([value]).length > 0;
    if (!checked(ingredient) && !(parts.length > 1 && parts.every(checked))) {
      unchecked.push(plan.name);
      return { ...plan, redLineChecked: false };
    }
    const worst = hit.find((h) => h.verdict === "PROHIBITED");
    if (worst) {
      prohibited.push(`${plan.name} → ${worst.substance} 判定 PROHIBITED（${worst.reason}）`);
      return { ...plan, redLineChecked: false };
    }
    const allOk = hit.every((h) => h.verdict === "NOT_LISTED" || h.verdict === "RESTRICTED_OTHER");
    return {
      ...plan,
      redLineChecked: allOk,
      activeIngredient: plan.activeIngredient ?? hit[0]?.normalized,
      note: [plan.note, `红线核对：${hit.map((h) => `${h.substance} ${h.verdict}`).join("；")}`].filter(Boolean).join("；"),
    };
  });
  const reasons: string[] = [];
  if (dangling.length > 0) reasons.push(`plans[].citationIds 引用了 citations 中不存在的 id：${dangling.join("、")}`);
  if (dosageWithoutSource.length > 0) reasons.push(`带剂量的方案未标注出处：${dosageWithoutSource.join("、")}（没有出处的药剂建议不得给具体剂量）`);
  if (phiWithoutSource.length) reasons.push(`带安全间隔期的方案未标注出处：${phiWithoutSource.join("、")}`);
  if (prohibited.length > 0) reasons.push(`含禁用/限用命中该作物的成分，不得进入防治方案：${prohibited.join("；")}`);
  if (unchecked.length > 0) reasons.push(`以下方案未先用 check_redline 核对禁限用名录：${unchecked.join("、")}（请先调 check_redline 核对成分，再重新调用本工具）`);
  if (reasons.length > 0) {
    return {
      status: "rejected",
      text: `防治卡校验未通过：${reasons.join("；")}`,
      details: { dangling, dosageWithoutSource, phiWithoutSource, prohibited, unchecked },
    };
  }
  // 红线总体结论由账本回填（不采信模型手写的 redLineSummary）
  const checked = plans.filter((p) => p.redLineChecked);
  const pesticidePlans = plans.filter((p) => isPesticidePlan(p));
  const meta = ledger.redlineMeta();
  const redLineSummary =
    pesticidePlans.length === 0
      ? "本卡为农艺措施，不涉及农药禁限用名录"
      : checked.length > 0
        ? `已用 check_redline 核对现行禁限用名录${meta ? `（生效 ${meta.effectiveFrom}，${meta.source}）` : ""}：${checked
            .map((p) => {
              const hit = ledger.redlineFor([p.name, ...normalizeSubstanceName(p.activeIngredient || p.name).split("·"), p.activeIngredient || p.name]);
              return `${p.name}：${hit.map((h) => h.verdict).join("/") || "已核对"}`;
            })
            .join("；")}。NOT_LISTED 仅表示不在禁限用名录，不等于允许，仍须按登记标签使用。`
        : `本卡含 ${pesticidePlans.length} 条药剂方案，但未用 check_redline 核对禁限用名录，不得据此用药。`;
  const card: PreventionCard = { ...raw, plans, citations: resolved, redLineSummary };
  // 真正出卡后才占位：字段不合法或红线未核对被拒时不该占位，否则模型补齐后重试会被自己的守卫拦下
  ledger.markCard("prevention");
  return { status: "ok", card, unknown };
}

// ---------------------------------------------------------------------------
// 工具结果 → 派生会话行（projection 消费）
// ---------------------------------------------------------------------------

export type DerivedToolRow =
  | { kind: "sensorSnapshot"; fields: SensorFields; capturedAt: number }
  | { kind: "imageAsset"; assetId: string; mimeType: string; source: "camera" }
  | { kind: "diagnosis"; card: DiagnosisCard }
  | { kind: "preventionPlan"; title: string; plans: PreventionPlan[]; redLineSummary?: string; citations: Citation[] };

/**
 * 按 toolName + structuredContent 派生专用行；schema 不通过则不派生（toolCall 行仍保留文本输出）。
 * rowId / turnId / createdAt 由 projection 分配。
 */
export function deriveToolRows(toolName: string, structured: unknown): DerivedToolRow[] {
  const out: DerivedToolRow[] = [];
  if (toolName === "get_sensor_data") {
    const sensor = sensorStructuredSchema.safeParse(structured);
    if (!sensor.success) return out;
    out.push({ kind: "sensorSnapshot", fields: sensor.data.fields, capturedAt: sensor.data.capturedAt ?? Date.now() });
  }
  if (toolName === "get_camera_snapshot") {
    const camera = cameraStructuredSchema.safeParse(structured);
    if (!camera.success) return out;
    out.push({ kind: "imageAsset", assetId: camera.data.assetId, mimeType: "image/jpeg", source: "camera" });
  }
  if (toolName === "report_diagnosis") {
    const card = diagnosisCardSchema.safeParse(structured);
    if (!card.success) return out;
    out.push({ kind: "diagnosis", card: card.data });
  }
  if (toolName === "report_prevention" && structured && typeof structured === "object") {
    const parsedPrevention = preventionBlockSchema.safeParse(structured);
    if (parsedPrevention.success) {
      const raw = structured as Record<string, unknown>;
      const citations = Array.isArray(raw["citations"])
        ? raw["citations"].flatMap((c) => {
            const p = citationCompleteSchema.safeParse(c);
            return p.success ? [p.data] : [];
          })
        : [];
      out.push({
        kind: "preventionPlan",
        title: typeof raw["title"] === "string" ? raw["title"] : "防治建议",
        plans: parsedPrevention.data.plans,
        ...(parsedPrevention.data.redLineSummary ? { redLineSummary: parsedPrevention.data.redLineSummary } : {}),
        citations,
      });
    }
  }
  return out;
}
