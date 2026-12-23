/**
 * 会话行（ConversationRow，ADR-0010）：UI 消费的唯一数据单位，投影在 agent 侧完成。
 * 8 种行：userInput / assistantText / reasoning / toolCall / diagnosis / imageAsset / sensorSnapshot / consultation。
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
// ---------------------------------------------------------------------------

export const citationSchema = z.object({
  /** 出处 id（卡内引用键，稳定于本次诊断）。 */
  id: z.string(),
  library: z.enum(["shared", "pack", "user-archive", "web", "memory"]),
  /** 机器可读定位：GB/T 部分号+行 / 文档名+片段 / URL / 记忆 id。 */
  ref: z.string(),
  title: z.string(),
  url: z.string().optional(),
});

export const treatmentSchema = z.object({
  /** 药剂通用名或农艺措施名。 */
  name: z.string(),
  dosage: z.string().optional(),
  timing: z.string().optional(),
  /** 安全间隔期（天）。 */
  phiDays: z.number().optional(),
  citationIds: z.array(z.string()).default([]),
});

export const differentialSchema = z.object({
  name: z.string(),
  keyPoint: z.string(),
});

export const diagnosisCardSchema = z.object({
  entity: z.string(),
  /** 实体类型（用于 UI 徽标）。 */
  entityType: z.enum(["disease", "insect", "other"]).default("other"),
  crop: z.string(),
  /** 危害部位 / 生育期。 */
  site: z.string().optional(),
  severity: z.string().optional(),
  confidence: z.number().min(0).max(1),
  evidence: z.array(z.string()).default([]),
  differentials: z.array(differentialSchema).default([]),
  treatments: z.array(treatmentSchema).default([]),
  citations: z.array(citationSchema).default([]),
  /** 不确定性说明 / 拒答说明。 */
  caveats: z.array(z.string()).default([]),
  /** true 表示这是一张「拒答卡」（超范围/无法判断）。 */
  refused: z.boolean().default(false),
});
export type DiagnosisCard = z.infer<typeof diagnosisCardSchema>;
export type Citation = z.infer<typeof citationSchema>;
export type Treatment = z.infer<typeof treatmentSchema>;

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

// ---------------------------------------------------------------------------
// 会诊行（ADR-0007 / 票 18）
// ---------------------------------------------------------------------------

export const expertOpinionSchema = z.object({
  name: z.string(),
  /** 到席 / 未能到席（GLOSSARY）。 */
  attended: z.boolean(),
  verdict: z.string().optional(),
  confidence: z.number().min(0).max(1).optional(),
  rationale: z.string().optional(),
  error: z.string().optional(),
});
export type ExpertOpinion = z.infer<typeof expertOpinionSchema>;

export const consultationStateSchema = z.object({
  status: z.enum(["running", "done", "failed"]),
  round: z.number().int().default(1),
  experts: z.array(expertOpinionSchema).default([]),
  /** 一致 / 部分到席 / 分歧（GLOSSARY 三态）。 */
  consensus: z.enum(["unanimous", "partial", "disputed"]).optional(),
  summary: z.string().optional(),
  /** 子会话行流仅在当次运行内可下钻（不落库，票 40 决定）。 */
  childSessionId: z.string().optional(),
});
export type ConsultationState = z.infer<typeof consultationStateSchema>;

// ---------------------------------------------------------------------------
// 检测器信息（票 15）
// ---------------------------------------------------------------------------

export const detectorInfoSchema = z.object({
  id: z.string(),
  /** 与推荐检测器的 sha256 是否一致（是则映射，否则输出原始字段）。 */
  matchesRecommended: z.boolean(),
  /** 原始类别名清单（从权重 metadata 读）。 */
  classes: z.array(z.string()).default([]),
  /** 检出框数。 */
  boxes: z.number().int().default(0),
});
export type DetectorInfo = z.infer<typeof detectorInfoSchema>;

// ---------------------------------------------------------------------------
// 8 种行
// ---------------------------------------------------------------------------

export const conversationRowSchema = z.discriminatedUnion("kind", [
  z.object({ ...rowBase, kind: z.literal("userInput"), text: z.string(), assetIds: z.array(z.string()).default([]) }),
  z.object({
    ...rowBase,
    kind: z.literal("assistantText"),
    text: z.string(),
    status: z.enum(["streaming", "done", "interrupted", "error"]),
    errorMessage: z.string().optional(),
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
    /** 给程序的 structuredContent（diagnosis 卡 / 会诊状态 / 记忆提案等都从这里派生）。 */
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
    detector: detectorInfoSchema.optional(),
  }),
  z.object({
    ...rowBase,
    kind: z.literal("sensorSnapshot"),
    fields: sensorFieldsSchema,
    capturedAt: z.number(),
  }),
  z.object({ ...rowBase, kind: z.literal("consultation"), state: consultationStateSchema }),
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

export const ROW_KINDS: readonly RowKind[] = [
  "userInput",
  "assistantText",
  "reasoning",
  "toolCall",
  "diagnosis",
  "imageAsset",
  "sensorSnapshot",
  "consultation",
] as const;
