/**
 * 工具呈现契约：一个工具"长什么样"的唯一归属（标签、进行时动词、图标、参数/结果摘要、完成后是否隐藏工具行）。
 * projection 用 label 写 row.label；renderer 直接消费 verb/glyph/argDetail/resultDetail，不维护第二套按 toolName 分派的表。
 * 旧版已下线工具保留条目，仅用于渲染历史会话行。
 */
import { z } from "zod";
import { diagnosisCardSchema, preventionBlockSchema, sensorFieldsSchema, type ConversationRow } from "./rows.js";

export type ToolGlyph = "eye" | "think" | "book" | "globe" | "gauge" | "doc" | "check" | "stop" | "alert" | "search" | "diagnosis" | "prevention";

export type ToolCallRow = Extract<ConversationRow, { kind: "toolCall" }>;

export type ToolResultCard = "memoryProposal";

export interface ToolPresentation {
  /** 行标签（projection 写入 row.label）。 */
  label: string;
  /** 进行时动词（UI 行首文案）。 */
  verb: string;
  /** 完成后的行文案（缺省等同 verb；用于「正在生成中」这类仅运行期成立的措辞）。 */
  doneVerb?: string;
  /** 行图标名（UI 映射到 Glyph）。 */
  glyph: ToolGlyph;
  /** 成功后是否由专用组件行承载结果（隐藏工具行；失败/中断仍显示）。 */
  hiddenWhenDone?: boolean;
  /** 运行态行最短展示时长（毫秒；缺省不压节奏）。报告类工具用它保证「生成中」至少 2 秒。 */
  minRunMs?: number;
  /** 完成后由哪个专用结果卡承载（renderer 只消费此声明，不按 toolName 分派）。 */
  resultCard?: ToolResultCard;
  /** 参数摘要（运行中/折叠行展示）。 */
  argDetail(args: Record<string, unknown>): string;
  /** 结果摘要（完成态展示）。 */
  resultDetail(row: ToolCallRow): string;
}

// ---------------------------------------------------------------------------
// structuredContent 收窄（工具产出侧与呈现/投影侧共用同一形状）
// ---------------------------------------------------------------------------

/** get_sensor_data：六字段读数 + 时间戳（tools.ts 写入）。 */
export const sensorStructuredSchema = z.object({ fields: sensorFieldsSchema, capturedAt: z.number().optional() });
/** get_camera_snapshot：main 侧 mcp.call 存帧后写入 assetId。 */
export const cameraStructuredSchema = z.object({ assetId: z.string(), capturedAt: z.number().optional() });
/** propose_memory：记忆确认卡消费的载荷（title / brief / 结构化病例 body）。 */
export const memoryProposalStructuredSchema = z.object({
  title: z.string().default(""),
  brief: z.string().default(""),
  body: z.unknown().default({}),
});
export type MemoryProposalStructured = z.infer<typeof memoryProposalStructuredSchema>;

const searchResultsStructuredSchema = z.array(z.unknown());

function str(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === "string" ? (args[key] as string) : "";
}

function firstLine(text: string | undefined, max = 56): string {
  const line = (text ?? "").split("\n").find((l) => l.trim())?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

function countOf(value: unknown, key: string): number {
  if (value === null || typeof value !== "object") return 0;
  const list = (value as Record<string, unknown>)[key];
  return Array.isArray(list) ? list.length : 0;
}

// ---------------------------------------------------------------------------
// 呈现表
// ---------------------------------------------------------------------------

export const TOOL_PRESENTATION: Record<string, ToolPresentation> = {
  archive_search: {
    label: "知识库检索",
    verb: "查阅知识库",
    glyph: "book",
    argDetail: (args) => {
      const ai = str(args, "activeIngredient");
      if (ai) return ai;
      const q = str(args, "query");
      if (q) return `“${q}”`;
      const bits = [str(args, "layer"), str(args, "crop")].filter(Boolean);
      return bits.length > 0 ? bits.join(" · ") : "知识库";
    },
    resultDetail: (row) => {
      const hits = searchResultsStructuredSchema.safeParse(row.structured);
      return hits.success ? `命中 ${hits.data.length} 条` : firstLine(row.output);
    },
  },
  web_search: {
    label: "联网检索",
    verb: "联网补充",
    glyph: "globe",
    argDetail: (args) => `“${str(args, "query")}”`,
    resultDetail: (row) => {
      const hits = searchResultsStructuredSchema.safeParse(row.structured);
      if (hits.success) return `命中 ${hits.data.length} 条`;
      if (row.output?.includes("未能联网")) return "未能联网";
      if (row.output?.includes("已关闭")) return "已关闭";
      return firstLine(row.output);
    },
  },
  get_sensor_data: {
    label: "田间环境",
    verb: "读取田间环境",
    glyph: "gauge",
    hiddenWhenDone: true,
    argDetail: () => "传感器",
    resultDetail: (row) => {
      const reading = sensorStructuredSchema.safeParse(row.structured);
      return reading.success ? `${Object.keys(reading.data.fields).length} 项读数` : firstLine(row.output);
    },
  },
  get_camera_snapshot: {
    label: "田间实况",
    verb: "查看田间实况",
    glyph: "eye",
    hiddenWhenDone: true,
    argDetail: () => "摄像头",
    resultDetail: (row) => (cameraStructuredSchema.safeParse(row.structured).success ? "摄像头画面" : firstLine(row.output)),
  },
  recall_memory: {
    label: "取用记忆",
    verb: "取用记忆",
    glyph: "book",
    argDetail: (args) => str(args, "memoryId") || "记忆",
    resultDetail: () => "已取用",
  },
  check_redline: {
    label: "核对禁限用名录",
    verb: "核对禁限用名录",
    glyph: "check",
    argDetail: (args) => {
      const list = args["substances"];
      const names = Array.isArray(list) ? list.map(String) : typeof list === "string" ? [list] : [];
      return names.length > 0 ? names.join("、") : "有效成分";
    },
    resultDetail: (row) => {
      const out = row.output ?? "";
      const verdicts = [...out.matchAll(/→\s*(PROHIBITED|RESTRICTED_OTHER|NOT_LISTED|UNKNOWN_SUBSTANCE)/g)].map((m) => m[1]);
      if (verdicts.length === 0) return firstLine(out);
      const uniq = [...new Set(verdicts)];
      return uniq.length === 1 ? uniq[0]! : uniq.join(" / ");
    },
  },
  report_diagnosis: {
    label: "诊断报告",
    verb: "诊断报告正在生成中",
    doneVerb: "诊断报告",
    glyph: "diagnosis",
    minRunMs: 2000,
    argDetail: (args) => str(args, "entity") || "",
    resultDetail: (row) => {
      const card = diagnosisCardSchema.safeParse(row.structured);
      return card.success ? `${card.data.entity} · 置信度 ${card.data.confidence.toFixed(2)}` : firstLine(row.output);
    },
  },
  report_prevention: {
    label: "防治建议",
    verb: "防治建议正在生成中",
    doneVerb: "防治建议",
    glyph: "prevention",
    minRunMs: 2000,
    argDetail: (args) => `${Array.isArray(args["plans"]) ? args["plans"].length : 0} 条建议`,
    resultDetail: (row) => {
      const block = preventionBlockSchema.safeParse(row.structured);
      return block.success ? `${block.data.plans.length} 条建议` : firstLine(row.output);
    },
  },
  propose_memory: {
    label: "提议保存记忆",
    verb: "提议保存记忆",
    glyph: "book",
    resultCard: "memoryProposal",
    argDetail: (args) => firstLine(str(args, "title")) || "记忆提案",
    resultDetail: () => "待用户确认",
  },

  // -------------------------------------------------------------------------
  // 旧版已下线工具（仅历史会话行）
  // -------------------------------------------------------------------------
  show_image_evidence: {
    label: "标注图像证据",
    verb: "标注图像证据",
    glyph: "eye",
    hiddenWhenDone: true,
    argDetail: (args) => firstLine(str(args, "title")) || "图像",
    resultDetail: (row) => `标出 ${countOf(row.structured, "boxes")} 处`,
  },
  present_prevention_plan: {
    label: "生成防治建议",
    verb: "生成防治建议",
    glyph: "doc",
    hiddenWhenDone: true,
    argDetail: (args) => firstLine(str(args, "title")) || "防治方案",
    resultDetail: (row) => `${countOf(row.structured, "plans")} 条建议`,
  },
  ask_user: {
    label: "向你确认",
    verb: "向你确认",
    glyph: "doc",
    hiddenWhenDone: true,
    argDetail: (args) => firstLine(str(args, "question"), 40),
    resultDetail: () => "等待回答",
  },
  show_degrade: {
    label: "列出可能方向",
    verb: "列出可能方向",
    glyph: "alert",
    hiddenWhenDone: true,
    argDetail: (args) => firstLine(str(args, "title")) || "可能方向",
    resultDetail: (row) => `${countOf(row.structured, "candidates")} 个可能方向`,
  },
  show_notice: {
    label: "显示提示",
    verb: "显示提示",
    glyph: "alert",
    hiddenWhenDone: true,
    argDetail: (args) => firstLine(str(args, "text"), 40),
    resultDetail: () => "提示已展示",
  },
  show_sources: {
    label: "列出来源",
    verb: "列出来源",
    glyph: "search",
    hiddenWhenDone: true,
    argDetail: (args) => `${Array.isArray(args["items"]) ? args["items"].length : 0} 条来源`,
    resultDetail: (row) => `${countOf(row.structured, "items")} 条来源`,
  },
};

/** 未登记的工具（如 MCP 动态工具）返回 null，由调用方按 row.label / 原文兜底。 */
export function toolPresentation(toolName: string): ToolPresentation | null {
  return TOOL_PRESENTATION[toolName] ?? null;
}

/** 完成态工具行的专用结果卡（无则返回 null）：renderer 不维护第二套 toolName 分派。 */
export function toolResultCard(row: ToolCallRow): ToolResultCard | null {
  if (row.status !== "done") return null;
  return TOOL_PRESENTATION[row.toolName]?.resultCard ?? null;
}

/** 完成后是否隐藏工具行（由呈现契约的 hiddenWhenDone 声明）。 */
export function isToolHiddenWhenDone(row: ToolCallRow): boolean {
  if (row.status !== "done") return false;
  return TOOL_PRESENTATION[row.toolName]?.hiddenWhenDone === true;
}

/** 工具运行态最短展示时长（毫秒）；未声明返回 0。 */
export function toolMinRunMs(toolName: string): number {
  return TOOL_PRESENTATION[toolName]?.minRunMs ?? 0;
}

export function toolLabel(toolName: string): string {
  return TOOL_PRESENTATION[toolName]?.label ?? toolName;
}
