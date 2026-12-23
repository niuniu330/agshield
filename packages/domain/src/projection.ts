/**
 * 行投影（ADR-0010）：事件 → 行数组的纯函数封装。
 * UI 只装配行，不做语义推断；新增一种行 = 投影 + 渲染两端同时改。
 */
import type { AgentEvent, AssistantMessage } from "@agri/harness";
import {
  type ConversationRow,
  type RowDelta,
  type DiagnosisCard,
  type ConsultationState,
  type ExpertOpinion,
  type DetectorInfo,
} from "./rows.js";
import { TOOL_LABELS } from "./tools.js";

export interface AssetMeta {
  assetId: string;
  mimeType: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
  source: "upload" | "camera";
  detector?: DetectorInfo;
}

export interface PromptBoundary {
  turnId: string;
  text: string;
  assetIds: string[];
  assetMeta: AssetMeta[];
  at: number;
}

export interface Projection {
  /** 一次用户 prompt 的边界（userInput + imageAsset 行在这里产出）。 */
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
  /** message_start 已到、正文行尚未创建（懒创建标记）。 */
  pendingAssistant?: boolean;
}

export function createProjection(): Projection {
  const rows: ConversationRow[] = [];
  const byId = new Map<number, ConversationRow>();
  let nextRowId = 1;
  let deltas: RowDelta[] = [];
  let currentTurnId = "";
  let currentPrompt: PromptBoundary | null = null;
  let assistantRefs: AssistantRowRefs = {};
  /** 本轮已产出 userInput 行的条数（steering 消息会追加新行）。 */
  let userRowsCreated = 0;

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
      currentPrompt = p;
      assistantRefs = {};
      userRowsCreated = 0;
      const row: ConversationRow = {
        kind: "userInput",
        rowId: allocId(),
        turnId: p.turnId,
        createdAt: p.at,
        text: p.text,
        assetIds: p.assetIds,
      };
      push(row);
      userRowsCreated += 1;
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
          detector: meta.detector,
        };
        push(assetRow);
      }
    },

    onEvent(ev) {
      switch (ev.type) {
        case "message_start": {
          const m = ev.message;
          if (m.role === "user") {
            // steering / follow-up 注入的用户消息（首个 prompt 已在 beginPrompt 产出）
            if (userRowsCreated > 0) {
              userRowsCreated -= 1;
              return;
            }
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
          if (m.role === "assistant") {
            // assistantText 行懒创建：思考流先到时 reasoning 行排在正文前（原型顺序）
            assistantRefs.pendingAssistant = true;
          }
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
          if (delta.kind === "text") {
            let rowId = assistantRefs.textRowId;
            let row = rowId !== undefined ? (byId.get(rowId) as ConversationRow | undefined) : undefined;
            if (!row || row.kind !== "assistantText") {
              row = { kind: "assistantText", rowId: allocId(), turnId: currentTurnId, createdAt: Date.now(), text: "", status: "streaming" };
              assistantRefs.textRowId = row.rowId;
              assistantRefs.pendingAssistant = false;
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
          let rowId = assistantRefs.textRowId;
          let row = rowId !== undefined ? (byId.get(rowId) as ConversationRow | undefined) : undefined;
          if (!row || row.kind !== "assistantText") {
            // 无正文（纯工具轮）也要有一行收口状态；或 message_start 后直接结束
            row = { kind: "assistantText", rowId: allocId(), turnId: currentTurnId, createdAt: Date.now(), text: "", status: "streaming" };
            assistantRefs.textRowId = row.rowId;
            push(row);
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
            upsert(row);
          }
          // reasoning 行收口
          const rId = assistantRefs.reasoningRowId;
          const rRow = rId !== undefined ? (byId.get(rId) as ConversationRow | undefined) : undefined;
          if (rRow && rRow.kind === "reasoning" && rRow.status === "streaming") {
            rRow.status = "done";
            upsert(rRow);
          }
          assistantRefs = {};
          return;
        }
        case "tool_execution_start": {
          const row: ConversationRow = {
            kind: "toolCall",
            rowId: allocId(),
            turnId: currentTurnId,
            createdAt: Date.now(),
            toolName: ev.toolName,
            label: TOOL_LABELS[ev.toolName] ?? ev.toolName,
            args: (ev.args as Record<string, unknown>) ?? {},
            status: "running",
          };
          push(row);
          if (ev.toolName === "consult_experts") {
            const st: ConsultationState = { status: "running", round: 1, experts: [] };
            const cRow: ConversationRow = {
              kind: "consultation",
              rowId: allocId(),
              turnId: currentTurnId,
              createdAt: Date.now(),
              state: st,
            };
            push(cRow);
          }
          return;
        }
        case "tool_execution_update": {
          if (ev.toolName === "consult_experts") {
            const partial = ev.partial as { details?: { experts?: ExpertOpinion[]; round?: number } };
            const cRow = [...rows].reverse().find((r) => r.kind === "consultation");
            if (cRow && cRow.kind === "consultation" && partial?.details?.experts) {
              cRow.state = { ...cRow.state, experts: partial.details.experts, round: partial.details.round ?? cRow.state.round };
              upsert(cRow);
            }
          }
          return;
        }
        case "tool_execution_end": {
          const row = [...rows].reverse().find((r) => r.kind === "toolCall" && r.toolName === ev.toolName && r.status === "running");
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
          const structured = ev.result.structuredContent as Record<string, unknown> | undefined;

          if (ev.toolName === "get_sensor_data" && structured && "fields" in structured) {
            push({
              kind: "sensorSnapshot",
              rowId: allocId(),
              turnId: currentTurnId,
              createdAt: Date.now(),
              fields: structured.fields as never,
              capturedAt: (structured.capturedAt as number) ?? Date.now(),
            });
          }
          if (ev.toolName === "get_camera_snapshot" && structured && typeof structured.assetId === "string") {
            push({
              kind: "imageAsset",
              rowId: allocId(),
              turnId: currentTurnId,
              createdAt: Date.now(),
              assetId: structured.assetId as string,
              mimeType: "image/jpeg",
              source: "camera",
            });
          }
          if (ev.toolName === "report_diagnosis" && structured) {
            push({
              kind: "diagnosis",
              rowId: allocId(),
              turnId: currentTurnId,
              createdAt: Date.now(),
              card: structured as unknown as DiagnosisCard,
            });
          }
          if (ev.toolName === "consult_experts" && structured) {
            const cRow = [...rows].reverse().find((r) => r.kind === "consultation" && r.state.status === "running");
            if (cRow && cRow.kind === "consultation") {
              cRow.state = {
                status: outcomeStatus(structured),
                round: (structured.round as number) ?? 1,
                experts: (structured.experts as ExpertOpinion[]) ?? [],
                consensus: structured.consensus as ConsultationState["consensus"],
                summary: structured.summary as string | undefined,
                childSessionId: structured.childSessionId as string | undefined,
              };
              upsert(cRow);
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

function outcomeStatus(structured: Record<string, unknown>): "done" | "failed" | "running" {
  return structured.status === "failed" ? "failed" : structured.status === "running" ? "running" : "done";
}

function structuredCloneRow(r: ConversationRow): ConversationRow {
  return JSON.parse(JSON.stringify(r)) as ConversationRow;
}
