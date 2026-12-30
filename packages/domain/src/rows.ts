/**
 * 会话行（ConversationRow，ADR-0010）：UI 消费的唯一数据单位，投影在 agent 侧完成。
 * 7 种行：userInput / assistantText / reasoning / toolCall / diagnosis / imageAsset / sensorSnapshot。
 * 传输为快照 + 封闭增量集（appended / upserted；表达不了的变化直接发 snapshot 重同步）。
 */
import { z } from "zod";

export const rowBase = {
  /** 会话内单调递增、永不复用（agent 侧投影分配）。 */
  rowId: z.number().int(),
  /** 行归属的 prompt 轮次 id。 */
  turnId: z.string(),
  createdAt: z.number(),
};

// ---------------------------------------------------------------------------
// diagnosis 卡（票 14 的权威字段表；记忆 body 复用此结构，ADR-0021）
// 新框架（2026-12-22）：诊断结论与防治决策分块——卡内只放诊断结论，
// 防治方案拆成独立的 prevention 块（每条带出处 + 安全间隔期 + 红线核对声明）。
// ---------------------------------------------------------------------------

/**
 * 引用（落库形态）：library 必填，卡片展示与核验都依赖它。
 */
export const citationSchema = z.object({
  /** 出处 id（卡内引用键，稳定于本次诊断）。 */
  id: z.string(),
  /** 检索凭证：archive_search 返回条目的 id。 */
  citeId: z.string().optional(),
  /** 来源库。 */
  library: z.enum(["shared", "pack", "user-archive", "web", "memory"]),
  /** 机器可读定位：GB/T 部分号+行 / 文档名+片段 / URL / 记忆 id。 */
  ref: z.string().optional(),
  title: z.string().optional(),
  url: z.string().optional(),
});
/**
 * 引用（模型入参形态）：给了 citeId 时 library/ref/title 均可省略 —— 工具按检索结果回填。
 * 不给 citeId 时必须自述 library+ref+title，否则出处无法核验。
 */
export const citationInputSchema = citationSchema.partial({ library: true }).extend({ id: z.string() });
/** 落库引用完整性：有检索凭证（citeId），或自述 ref+title。 */
export const citationCompleteSchema = citationSchema.refine((c) => Boolean(c.citeId) || (Boolean(c.ref) && Boolean(c.title)), {
  message: "引用需给 citeId（检索凭证），或同时给 ref 与 title",
});

/**
 * 防治决策块中的一条方案（药剂或农艺措施）。
 * 带 dosage 的方案必须有至少一个 citationIds；没有出处的药剂建议不得给剂量。
 */
export const preventionPlanSchema = z.object({
  /** 药剂通用名或农艺措施名。 */
  name: z.string(),
  /** 具体用量（没有出处不得给剂量；来自 archive_search 的 L3 剂量/登记数据）。 */
  dosage: z.string().optional(),
  /** 施药时机（用生育期语言表达，如「破口前 3–5 天」，不用日历日期）。 */
  timing: z.string().optional(),
  /** 安全间隔期（天）；官方数据含该字段时给出，无依据不写。 */
  phiDays: z.number().optional(),
  /** 指向本卡 citations[].id；不能悬空；带 dosage 的方案至少一个。 */
  citationIds: z.array(z.string()).default([]),
  /** 有效成分通用名（红线核对用；缺省时由工具从 name 匹配判定结果）。 */
  activeIngredient: z.string().optional(),
  /** 红线核对：本条用药是否已核对现行禁限用名录（由工具按本回合 check_redline 判定结果回填，模型手填无效）。 */
  redLineChecked: z.boolean().default(false),
  /** 红线核对说明 / 缺失依据说明（红线依据、缺口等）。 */
  note: z.string().optional(),
});
export type PreventionPlan = z.infer<typeof preventionPlanSchema>;

/** 防治决策块（与诊断结论分块；无合法依据时缺省，由 caveats 说明拒答理由）。 */
export const preventionBlockSchema = z.object({
  plans: z.array(preventionPlanSchema).default([]),
  /** 红线核对整体结论（如「已核对现行禁限用名录（公告第 1039 号，2026-07-13）」）。 */
  redLineSummary: z.string().optional(),
});
export type PreventionBlock = z.infer<typeof preventionBlockSchema>;

export const differentialSchema = z.object({
  name: z.string(),
  keyPoint: z.string(),
});

export const diagnosisCardSchema = z.object({
  /** 病虫害名（或拒答时的对象名）。 */
  entity: z.string(),
  /** 实体类型（用于 UI 徽标）。 */
  entityType: z.enum(["disease", "insect", "other"]).default("other"),
  crop: z.string(),
  /** 危害部位 / 生育期。 */
  site: z.string().optional(),
  severity: z.string().optional(),
  /** 置信度 0–1。 */
  confidence: z.number().min(0).max(1),
  /** 诊断依据清单。 */
  evidence: z.array(z.string()).default([]),
  /** 鉴别要点。 */
  differentials: z.array(differentialSchema).default([]),
  /**
   * 出处：library = shared（官方共享：红线+权威源目录）/ pack（官方作物分区）/ user-archive（本地资料）/ web / memory；
   * ref 定位：官方数据写「GB/T 8321.x 表/行」或「农业农村部公告第xxxx号」；实体卡写「官方知识库·<作物>分区·实体名」；网页写完整 URL；记忆写记忆 id。
   */
  citations: z.array(citationCompleteSchema).default([]),
  /** 防治决策块（与诊断结论分块；无合法依据时缺省，并在 caveats 说明）。 */
  prevention: preventionBlockSchema.optional(),
  /** 不确定性说明 / 拒答说明（拿不准、覆盖面外、数据缺口）。 */
  caveats: z.array(z.string()).default([]),
  /** true 表示这是一张「拒答卡」（超范围/无法判断）：不编剂量、不转人工、不外部转介，在 caveats 说明缺什么依据。 */
  refused: z.boolean().default(false),
  /**
   * 无法给出带出处剂量时的分级处置：零星发生只观察记录不推荐用药；局部成片请当地植保站确认或送检；
   * 大面积暴发立即上报县级植保机构。按严重度取其中一档写在这里。
   */
  escalate: z.string().optional(),
  /** 数据版本语境（官方库构建 / 禁限用名录生效日期等），显示在卡底；缺省由 UI 用当前知识库元数据兜底。 */
  dataVersion: z.string().optional(),
});
export type DiagnosisCard = z.infer<typeof diagnosisCardSchema>;
export type Citation = z.infer<typeof citationSchema>;

// ---------------------------------------------------------------------------
// 界面组件行（agent 决定何时调出的结构化展示组件；由对应工具的结构化结果派生）
// ---------------------------------------------------------------------------

/** 图像证据的标注框：归一化坐标（0–1，相对整张图，x/y 为左上角）。 */
export const imageEvidenceBoxSchema = z.object({
  label: z.string().default(""),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0).max(1),
  h: z.number().min(0).max(1),
});
export type ImageEvidenceBox = z.infer<typeof imageEvidenceBoxSchema>;

/** 追问的快捷回答选项。 */
export const askOptionSchema = z.object({
  label: z.string(),
  reply: z.string(),
});
export type AskOption = z.infer<typeof askOptionSchema>;

/** 降级输出的候选方向。 */
export const degradeCandidateSchema = z.object({
  name: z.string(),
  fits: z.string().default(""),
  need: z.string().default(""),
});
export type DegradeCandidate = z.infer<typeof degradeCandidateSchema>;

/** 来源列表条目。 */
export const sourceItemSchema = z.object({
  id: z.string().optional(),
  title: z.string(),
  ref: z.string().default(""),
  url: z.string().optional(),
});
export type SourceItem = z.infer<typeof sourceItemSchema>;

// ---------------------------------------------------------------------------
// 传感器六字段（票 22：仅数值+单位，字段名固定）
// ---------------------------------------------------------------------------

export const sensorFieldsSchema = z.object({
  airTempC: z.number(),
  airHumidityPct: z.number(),
  leafWetnessPct: z.number(),
  lightUmol: z.number(),
  soilTempC: z.number(),
  soilHumidityPct: z.number(),
});
export type SensorFields = z.infer<typeof sensorFieldsSchema>;

/** 六字段展示标签（顺序即展示顺序）；renderer 的看板与快照行共用这一份。 */
export const SENSOR_FIELD_LABELS: Array<[keyof SensorFields, string]> = [
  ["airTempC", "气温 ℃"],
  ["airHumidityPct", "空气湿度 %"],
  ["leafWetnessPct", "叶面湿度 %"],
  ["lightUmol", "光照 μmol/m²·s"],
  ["soilTempC", "土壤温度 ℃"],
  ["soilHumidityPct", "土壤湿度 %"],
];

// ---------------------------------------------------------------------------
// 7 种行
// ---------------------------------------------------------------------------

export const conversationRowSchema = z.discriminatedUnion("kind", [
  z.object({ ...rowBase, kind: z.literal("userInput"), text: z.string(), assetIds: z.array(z.string()).default([]) }),
  z.object({
    ...rowBase,
    kind: z.literal("assistantText"),
    text: z.string(),
    status: z.enum(["streaming", "done", "interrupted", "error"]),
    errorMessage: z.string().optional(),
    /** 正文流式耗时（message_end 写入；历史回合估算用时用）。 */
    durationMs: z.number().optional(),
  }),
  z.object({
    ...rowBase,
    kind: z.literal("reasoning"),
    text: z.string(),
    status: z.enum(["streaming", "done"]),
    durationMs: z.number().optional(),
  }),
  z.object({
    ...rowBase,
    kind: z.literal("toolCall"),
    toolName: z.string(),
    label: z.string(),
    args: z.record(z.string(), z.unknown()).default({}),
    status: z.enum(["running", "done", "error", "interrupted"]),
    /** 给 UI 的文本输出（工具 content 的文本聚合）。 */
    output: z.string().optional(),
    /** 给程序的 structuredContent（diagnosis 卡 / 记忆提案等都从这里派生）。 */
    structured: z.unknown().optional(),
    durationMs: z.number().optional(),
  }),
  z.object({ ...rowBase, kind: z.literal("diagnosis"), card: diagnosisCardSchema }),
  z.object({
    ...rowBase,
    kind: z.literal("imageAsset"),
    assetId: z.string(),
    mimeType: z.string(),
    width: z.number().optional(),
    height: z.number().optional(),
    sizeBytes: z.number().optional(),
    source: z.enum(["upload", "camera"]),
  }),
  z.object({
    ...rowBase,
    kind: z.literal("sensorSnapshot"),
    fields: sensorFieldsSchema,
    capturedAt: z.number(),
  }),
  z.object({
    ...rowBase,
    kind: z.literal("imageEvidence"),
    assetId: z.string(),
    title: z.string().default(""),
    description: z.string().default(""),
    notes: z.array(z.string()).default([]),
    boxes: z.array(imageEvidenceBoxSchema).default([]),
  }),
  z.object({
    ...rowBase,
    kind: z.literal("preventionPlan"),
    title: z.string().default("防治建议"),
    plans: z.array(preventionPlanSchema).default([]),
    redLineSummary: z.string().optional(),
    /** 本卡的出处（与 plans[].citationIds 对应）；旧版诊断卡内联防治块无此字段。 */
    citations: z.array(citationCompleteSchema).default([]),
  }),
  z.object({
    ...rowBase,
    kind: z.literal("askUser"),
    question: z.string(),
    options: z.array(askOptionSchema).default([]),
  }),
  z.object({
    ...rowBase,
    kind: z.literal("degrade"),
    title: z.string().default("依据不足，先给方向"),
    candidates: z.array(degradeCandidateSchema).default([]),
    lacks: z.string().default(""),
  }),
  z.object({
    ...rowBase,
    kind: z.literal("notice"),
    tone: z.enum(["info", "warn"]).default("info"),
    text: z.string(),
  }),
  z.object({
    ...rowBase,
    kind: z.literal("sources"),
    items: z.array(sourceItemSchema).default([]),
  }),
]);
export type ConversationRow = z.infer<typeof conversationRowSchema>;
export type RowKind = ConversationRow["kind"];

/** 封闭增量集（ADR-0010）：表达不了的结构变化一律发 snapshot。 */
export type RowDelta =
  | { op: "appended"; row: ConversationRow }
  | { op: "upserted"; row: ConversationRow };

export type RowTransport =
  | { mode: "snapshot"; rows: ConversationRow[] }
  | { mode: "deltas"; deltas: RowDelta[] };

export const rowTransportSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("snapshot"), rows: z.array(conversationRowSchema) }),
  z.object({ mode: z.literal("deltas"), deltas: z.array(z.union([
    z.object({ op: z.literal("appended"), row: conversationRowSchema }),
    z.object({ op: z.literal("upserted"), row: conversationRowSchema }),
  ])) }),
]);

/**
 * 把 rowTransport 的增量合并成行序列（ADR-0010）：deltas 语义只住这里。
 * - 已存在的 rowId 不重复追加（快照/重连后保留当前版本）；
 * - upserted 命中现有行则替换，否则按新行追加。
 */
export function applyRowDeltas(current: ConversationRow[], deltas: RowDelta[]): ConversationRow[] {
  const next = [...current];
  const indexById = new Map<number, number>();
  next.forEach((r, i) => indexById.set(r.rowId, i));
  for (const d of deltas) {
    const idx = indexById.get(d.row.rowId);
    if (d.op === "appended") {
      if (idx !== undefined) continue;
      indexById.set(d.row.rowId, next.length);
      next.push(d.row);
    } else if (idx !== undefined) {
      next[idx] = d.row;
    } else {
      indexById.set(d.row.rowId, next.length);
      next.push(d.row);
    }
  }
  return next;
}

export const ROW_KINDS: readonly RowKind[] = [
  "userInput",
  "assistantText",
  "reasoning",
  "toolCall",
  "diagnosis",
  "imageAsset",
  "sensorSnapshot",
  "imageEvidence",
  "preventionPlan",
  "askUser",
  "degrade",
  "notice",
  "sources",
] as const;
