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
  /** 在账本里找一个药剂的红线判定：精确名 → 归一化主干 → 名称包含（最长优先）。 */
  redlineFor(names: string[]): RedlineRecord[];
  redlineMeta(): RedlineMeta | undefined;
  hasCard(kind: "diagnosis" | "prevention"): boolean;
  markCard(kind: "diagnosis" | "prevention"): void;
}

/** 兼容部分 OpenAI 兼容网关把嵌套参数序列化为字符串的行为；schema 仍是最终裁判。 */
function normalizeDiagnosisParams(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const src = input as Record<string, unknown>;
  const parseJsonString = (v: unknown): unknown => {
    if (typeof v !== "string") return v;
    const t = v.trim();
    if (!t.startsWith("{") && !t.startsWith("[")) return v;
    try {
      return JSON.parse(t) as unknown;
    } catch {
      return v;
    }
  };
  const out: Record<string, unknown> = { ...src };
  for (const key of ["evidence", "differentials", "citations", "caveats"]) {
    out[key] = parseJsonString(out[key]);
  }
  if (typeof out.confidence === "string") {
    const n = Number(out.confidence);
    if (!Number.isNaN(n)) out.confidence = n;
  }
  if (typeof out.refused === "string") {
    if (out.refused === "true") out.refused = true;
    else if (out.refused === "false") out.refused = false;
  }
  return out;
}

/** 兼容网关把 plans 序列化为字符串、citationIds 序列化为字符串的情况。 */
function normalizePreventionParams(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const out: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  for (const key of ["plans", "citations"]) {
    const v = out[key];
    if (typeof v !== "string") continue;
    const t = v.trim();
    if (!t.startsWith("{") && !t.startsWith("[")) continue;
    try {
      out[key] = JSON.parse(t) as unknown;
    } catch {
      /* 保留原值，由 zod 校验报错 */
    }
  }
  if (Array.isArray(out.plans)) {
    out.plans = out.plans.map((plan) => {
      const p = recordOf(plan);
      if (!p) return plan;
      let citationIds: unknown = p.citationIds;
      if (typeof citationIds === "string") {
        const t = citationIds.trim();
        if (t.startsWith("[")) {
          try {
            citationIds = JSON.parse(t) as unknown;
          } catch {
            /* 保留原值，由 zod 校验报错 */
          }
        }
      }
      return { ...p, citationIds };
    });
  }
  return out;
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

/**
 * 去掉方案名里的括号补充、含量与剂型规格，得到可比对的通用名主干。
 * 「三环唑（保护性）」「30%悬浮剂 三环唑」「吡唑醚菌酯」→ 同一主干。
 */
export function normalizeSubstanceName(raw: string): string {
  return raw
    .replace(/[（(][^）)]*[）)]/g, " ")
    .replace(/[0-9０-９]+\s*%/g, " ")
    .replace(/\s+/g, " ")
    .trim();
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
  const out: RedlineRecord[] = [];
  const seen = new Set<string>();
  const push = (hit: RedlineRecord): void => {
    if (seen.has(hit.substance)) return;
    seen.add(hit.substance);
    out.push(hit);
  };
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    const exact = records.get(name);
    if (exact) {
      push(exact);
      continue;
    }
    const stem = normalizeSubstanceName(name);
    const byStem = records.get(stem);
    if (byStem) {
      push(byStem);
      continue;
    }
    // 名称包含账本里的成分（如「三环唑（保护性）」含「三环唑」）：取最长匹配，避免复配剂误配到单个成分
    const contained = [...records.entries()]
      .filter(([key]) => key.length > 1 && stem.includes(key))
      .sort((a, b) => b[0].length - a[0].length);
    if (contained[0]) push(contained[0][1]);
  }
  return out;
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
      if (c.citeId) {
        const hit = citations.get(c.citeId);
        if (hit) {
          resolved.push({ ...c, library: hit.library, ref: hit.ref, title: hit.title, ...(hit.url ? { url: hit.url } : {}) });
          continue;
        }
        // 凭证不存在：只有自带 library+ref+title 时才保留原样（标记未核验），否则剔除（不写没有出处的引用）
        unknown.push(c.citeId);
        if (c.library && c.ref && c.title) resolved.push({ ...c, library: c.library, ref: c.ref, title: c.title });
        continue;
      }
      const byRef = [...citations.values()].find((e) => e.ref === c.ref || (e.url && e.url === c.url));
      if (byRef) {
        resolved.push({ ...c, library: byRef.library, ref: byRef.ref, title: byRef.title, ...(byRef.url ? { url: byRef.url } : {}) });
        continue;
      }
      unknown.push(c.ref || c.title || c.id);
      if (c.library && c.ref && c.title) resolved.push({ ...c, library: c.library, ref: c.ref, title: c.title });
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
  const unchecked: string[] = [];
  const prohibited: string[] = [];
  const plans = raw.plans.map((plan) => {
    for (const id of plan.citationIds) {
      if (!citationIds.has(id)) dangling.push(`${plan.name} → ${id}`);
    }
    if (plan.dosage && plan.citationIds.length === 0) dosageWithoutSource.push(plan.name);
    // 红线只认 check_redline 的判定。药剂方案即便模型没填 activeIngredient/剂量也要参与核对：
    // 否则「三环唑（保护性）」这类只写名称的药剂方案会绕开红线核对。
    if (!isPesticidePlan(plan)) {
      return { ...plan, redLineChecked: false };
    }
    const names = plan.activeIngredient ? [plan.activeIngredient, plan.name] : [plan.name];
    const hit = ledger.redlineFor(names);
    if (hit.length === 0) {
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
  if (prohibited.length > 0) reasons.push(`含禁用/限用命中该作物的成分，不得进入防治方案：${prohibited.join("；")}`);
  if (unchecked.length > 0) reasons.push(`以下方案未先用 check_redline 核对禁限用名录：${unchecked.join("、")}（请先调 check_redline 核对成分，再重新调用本工具）`);
  if (reasons.length > 0) {
    return {
      status: "rejected",
      text: `防治卡校验未通过：${reasons.join("；")}`,
      details: { dangling, dosageWithoutSource, prohibited, unchecked },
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
              const hit = ledger.redlineFor(p.activeIngredient ? [p.activeIngredient, p.name] : [p.name]);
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
  const sensor = sensorStructuredSchema.safeParse(structured);
  if (toolName === "get_sensor_data" && sensor.success) {
    out.push({ kind: "sensorSnapshot", fields: sensor.data.fields, capturedAt: sensor.data.capturedAt ?? Date.now() });
  }
  const camera = cameraStructuredSchema.safeParse(structured);
  if (toolName === "get_camera_snapshot" && camera.success) {
    out.push({ kind: "imageAsset", assetId: camera.data.assetId, mimeType: "image/jpeg", source: "camera" });
  }
  const card = diagnosisCardSchema.safeParse(structured);
  if (toolName === "report_diagnosis" && card.success) {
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
