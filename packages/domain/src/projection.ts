/**
 * 行投影（ADR-0010）：事件 → 行数组的纯函数封装。
 * UI 只装配行，不做语义推断；新增一种行 = 投影 + 渲染两端同时改。
 */
import type { AgentEvent, AssistantMessage } from "@agri/harness";
import { citationCompleteSchema, diagnosisCardSchema, preventionBlockSchema, type ConversationRow, type RowDelta } from "./rows.js";
import { cameraStructuredSchema, sensorStructuredSchema, toolLabel } from "./tool-presentation.js";

export interface AssetMeta {
  assetId: string;
  mimeType: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
  source: "upload" | "camera";
}

export interface PromptBoundary {
  turnId: string;
  text: string;
  assetIds: string[];
  assetMeta: AssetMeta[];
  at: number;
}

export interface Projection {
  /** 一次用户 prompt 的边界（userInput + imageAsset 行在这里产出）。seed 行不计入增量；新行 rowId 从历史最大 rowId 续接。 */
  beginPrompt(p: PromptBoundary): void;
  /** 消费循环事件。 */
  onEvent(ev: AgentEvent): void;
  snapshot(): ConversationRow[];
  /** 取走并清空增量。 */
  drainDeltas(): RowDelta[];
}

interface AssistantRowRefs {
  textRowId?: number;
  reasoningRowId?: number;
}

/** 流式工具参数可能还没闭合：能解析成对象就采用，否则保留已解析的部分参数。 */
function tryParseArgs(text: string): Record<string, unknown> | null {
  const t = text.trim();
  if (!t.startsWith("{")) return null;
  try {
    const v = JSON.parse(t) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function createProjection(seed: ConversationRow[] = [], firstRowId = 1): Projection {
  const rows: ConversationRow[] = [...seed];
  const byId = new Map<number, ConversationRow>();
  let nextRowId = firstRowId;
  for (const row of rows) {
    byId.set(row.rowId, row);
    if (row.rowId >= nextRowId) nextRowId = row.rowId + 1;
  }
  let deltas: RowDelta[] = [];
  let currentTurnId = "";
  let assistantRefs: AssistantRowRefs = {};
  /** 并行工具批里按 toolCallId 关联 start/end（不能按 toolName 找最后一个 running）。 */
  const toolRowByCallId = new Map<string, number>();
  /** 流式生成工具参数期间：toolCallId → 行 id（不等 tool_execution_start 才出现行）。 */
  const streamingToolRow = new Map<string, number>();
  /** 流式参数原文累积（argsPartial 可能是 JSON 片段，需拼接后再解析）。 */
  const streamingArgsText = new Map<string, string>();

  const push = (row: ConversationRow): void => {
    rows.push(row);
    byId.set(row.rowId, row);
    deltas.push({ op: "appended", row });
  };

  const upsert = (row: ConversationRow): void => {
    byId.set(row.rowId, row);
    deltas.push({ op: "upserted", row });
  };

  const allocId = (): number => nextRowId++;

  return {
    beginPrompt(p) {
      currentTurnId = p.turnId;
      assistantRefs = {};
      toolRowByCallId.clear();
      const row: ConversationRow = {
        kind: "userInput",
        rowId: allocId(),
        turnId: p.turnId,
        createdAt: p.at,
        text: p.text,
        assetIds: p.assetIds,
      };
      push(row);
      for (const meta of p.assetMeta) {
        const assetRow: ConversationRow = {
          kind: "imageAsset",
          rowId: allocId(),
          turnId: p.turnId,
          createdAt: p.at,
          assetId: meta.assetId,
          mimeType: meta.mimeType,
          width: meta.width,
          height: meta.height,
          sizeBytes: meta.sizeBytes,
          source: meta.source,
        };
        push(assetRow);
      }
    },

    onEvent(ev) {
      switch (ev.type) {
        case "message_start": {
          const m = ev.message;
          if (m.role === "user") {
            // 循环只对 steering / follow-up 发 user message_start（首个 prompt 已由 beginPrompt 产出）
            const text = m.content
              .map((c) => (c.type === "text" ? c.text : ""))
              .join("");
            push({
              kind: "userInput",
              rowId: allocId(),
              turnId: currentTurnId,
              createdAt: m.timestamp,
              text,
              assetIds: [],
            });
            return;
          }
          // assistant 的 reasoning / assistantText 行均懒创建：思考流先到时 reasoning 排在正文前
          return;
        }
        case "message_update": {
          const delta = ev.delta;
          if (delta.kind === "thinking") {
            let rowId = assistantRefs.reasoningRowId;
            let row = rowId !== undefined ? (byId.get(rowId) as ConversationRow | undefined) : undefined;
            if (!row || row.kind !== "reasoning") {
              row = { kind: "reasoning", rowId: allocId(), turnId: currentTurnId, createdAt: Date.now(), text: "", status: "streaming" };
              assistantRefs.reasoningRowId = row.rowId;
              push(row);
            }
            if (row.kind === "reasoning") {
              row.text += delta.thinking;
              upsert(row);
            }
            return;
          }
          if (delta.kind === "toolCallStart") {
            const row: ConversationRow = {
              kind: "toolCall",
              rowId: allocId(),
              turnId: currentTurnId,
              createdAt: Date.now(),
              toolName: delta.name,
              label: toolLabel(delta.name),
              args: {},
              status: "running",
            };
            push(row);
            streamingToolRow.set(delta.id, row.rowId);
            streamingArgsText.set(delta.id, "");
            return;
          }
          if (delta.kind === "toolCallDelta") {
            const rowId = streamingToolRow.get(delta.id);
            const row = rowId !== undefined ? byId.get(rowId) : undefined;
            const text = (streamingArgsText.get(delta.id) ?? "") + delta.argsPartial;
            streamingArgsText.set(delta.id, text);
            if (row && row.kind === "toolCall") {
              const parsed = tryParseArgs(text);
              if (parsed) row.args = parsed;
              upsert(row);
            }
            return;
          }
          if (delta.kind === "toolCallEnd") {
            const rowId = streamingToolRow.get(delta.id);
            const row = rowId !== undefined ? byId.get(rowId) : undefined;
            const text = streamingArgsText.get(delta.id) ?? "";
            if (row && row.kind === "toolCall") {
              const parsed = tryParseArgs(text);
              if (parsed) row.args = parsed;
              upsert(row);
            }
            return;
          }
          if (delta.kind === "text") {
            if (delta.text.length === 0) return;
            // 正文开始 ⇒ 思考段即时收口（不等 message_end：UI 折叠思考并开始流式正文）
            const rId = assistantRefs.reasoningRowId;
            const rRow = rId !== undefined ? (byId.get(rId) as ConversationRow | undefined) : undefined;
            if (rRow && rRow.kind === "reasoning" && rRow.status === "streaming") {
              rRow.status = "done";
              if (rRow.durationMs === undefined) rRow.durationMs = Math.max(0, Date.now() - rRow.createdAt);
              upsert(rRow);
            }
            let rowId = assistantRefs.textRowId;
            let row = rowId !== undefined ? (byId.get(rowId) as ConversationRow | undefined) : undefined;
            if (!row || row.kind !== "assistantText") {
              row = { kind: "assistantText", rowId: allocId(), turnId: currentTurnId, createdAt: Date.now(), text: "", status: "streaming" };
              assistantRefs.textRowId = row.rowId;
              push(row);
            }
            if (row.kind === "assistantText") {
              row.text += delta.text;
              upsert(row);
            }
          }
          return;
        }
        case "message_end": {
          const m = ev.message as AssistantMessage;
          if (m.role !== "assistant") return;
          const finalText = m.content.map((c) => (c.type === "text" ? c.text : "")).join("");
          const statusOnly = m.stopReason === "aborted" || m.stopReason === "error" || m.stopReason === "length";
          let rowId = assistantRefs.textRowId;
          let row = rowId !== undefined ? (byId.get(rowId) as ConversationRow | undefined) : undefined;
          if (!row || row.kind !== "assistantText") {
            // 纯工具轮不产生空正文行；错误/中断/截断仍需一行承载状态
            if (finalText.length > 0 || statusOnly) {
              row = { kind: "assistantText", rowId: allocId(), turnId: currentTurnId, createdAt: Date.now(), text: finalText, status: "streaming" };
              assistantRefs.textRowId = row.rowId;
              push(row);
            } else {
              row = undefined;
            }
          } else if (row.kind === "assistantText" && row.text.length === 0 && finalText.length > 0) {
            row.text = finalText;
          }
          if (row && row.kind === "assistantText") {
            if (m.stopReason === "aborted") {
              row.status = "interrupted";
            } else if (m.stopReason === "error") {
              row.status = "error";
              row.errorMessage = m.errorMessage;
            } else if (m.stopReason === "length") {
              row.status = "error";
              row.errorMessage = "响应触达输出上限";
            } else {
              row.status = "done";
            }
            if (row.durationMs === undefined) row.durationMs = Math.max(0, Date.now() - row.createdAt);
            upsert(row);
          }
          // reasoning 行收口
          const rId = assistantRefs.reasoningRowId;
          const rRow = rId !== undefined ? (byId.get(rId) as ConversationRow | undefined) : undefined;
          if (rRow && rRow.kind === "reasoning" && rRow.status === "streaming") {
            rRow.status = "done";
            if (rRow.durationMs === undefined) rRow.durationMs = Math.max(0, Date.now() - rRow.createdAt);
            upsert(rRow);
          }
          assistantRefs = {};
          return;
        }
        case "tool_execution_start": {
          const existingId = streamingToolRow.get(ev.toolCallId);
          const existing = existingId !== undefined ? byId.get(existingId) : undefined;
          if (existing && existing.kind === "toolCall") {
            existing.args = (ev.args as Record<string, unknown>) ?? existing.args;
            existing.status = "running";
            upsert(existing);
            toolRowByCallId.set(ev.toolCallId, existing.rowId);
            return;
          }
          const row: ConversationRow = {
            kind: "toolCall",
            rowId: allocId(),
            turnId: currentTurnId,
            createdAt: Date.now(),
            toolName: ev.toolName,
            label: toolLabel(ev.toolName),
            args: (ev.args as Record<string, unknown>) ?? {},
            status: "running",
          };
          push(row);
          toolRowByCallId.set(ev.toolCallId, row.rowId);
          return;
        }
        case "tool_execution_update": {
          return;
        }
        case "tool_execution_end": {
          const rowId = toolRowByCallId.get(ev.toolCallId);
          toolRowByCallId.delete(ev.toolCallId);
          const row = rowId !== undefined ? byId.get(rowId) : undefined;
          if (row && row.kind === "toolCall") {
            const aborted = (ev.result as { content?: Array<{ type: string; text?: string }> })?.content?.[0]?.text === "操作已取消";
            row.status = aborted ? "interrupted" : ev.isError ? "error" : "done";
            row.output = (ev.result.content ?? [])
              .map((c) => (c.type === "text" ? c.text : "[图像]"))
              .join("\n")
              .slice(0, 4000);
            row.structured = ev.result.structuredContent;
            if (typeof ev.durationMs === "number") row.durationMs = ev.durationMs;
            upsert(row);
          }

          if (ev.isError) return;
          const structured = ev.result.structuredContent;

          const sensor = sensorStructuredSchema.safeParse(structured);
          if (ev.toolName === "get_sensor_data" && sensor.success) {
            push({
              kind: "sensorSnapshot",
              rowId: allocId(),
              turnId: currentTurnId,
              createdAt: Date.now(),
              fields: sensor.data.fields,
              capturedAt: sensor.data.capturedAt ?? Date.now(),
            });
          }
          const camera = cameraStructuredSchema.safeParse(structured);
          if (ev.toolName === "get_camera_snapshot" && camera.success) {
            push({
              kind: "imageAsset",
              rowId: allocId(),
              turnId: currentTurnId,
              createdAt: Date.now(),
              assetId: camera.data.assetId,
              mimeType: "image/jpeg",
              source: "camera",
            });
          }
          const card = diagnosisCardSchema.safeParse(structured);
          if (ev.toolName === "report_diagnosis" && card.success) {
            push({
              kind: "diagnosis",
              rowId: allocId(),
              turnId: currentTurnId,
              createdAt: Date.now(),
              card: card.data,
            });
          }
          const prevention = structured && typeof structured === "object" ? (structured as Record<string, unknown>) : null;
          if (ev.toolName === "report_prevention" && prevention) {
            const parsedPrevention = preventionBlockSchema.safeParse(prevention);
            if (parsedPrevention.success) {
              const citations = Array.isArray(prevention.citations)
                ? prevention.citations.flatMap((c) => {
                    const p = citationCompleteSchema.safeParse(c);
                    return p.success ? [p.data] : [];
                  })
                : [];
              push({
                kind: "preventionPlan",
                rowId: allocId(),
                turnId: currentTurnId,
                createdAt: Date.now(),
                title: typeof prevention.title === "string" ? prevention.title : "防治建议",
                plans: parsedPrevention.data.plans,
                ...(parsedPrevention.data.redLineSummary ? { redLineSummary: parsedPrevention.data.redLineSummary } : {}),
                citations,
              });
            }
          }
          return;
        }
        default:
          return;
      }
    },

    snapshot() {
      return rows.map((r) => structuredCloneRow(r));
    },

    drainDeltas() {
      const out = deltas;
      deltas = [];
      return out;
    },
  };
}

function structuredCloneRow(r: ConversationRow): ConversationRow {
  return JSON.parse(JSON.stringify(r)) as ConversationRow;
}
