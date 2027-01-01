/**
 * 行投影（ADR-0010）：事件 → 行数组的纯函数封装。
 * UI 只装配行，不做语义推断；新增一种行 = 投影 + 渲染两端同时改。
 */
import type { AgentEvent } from "@agri/harness";
import type { ConversationRow, RowDelta } from "./rows.js";
import { deriveToolRows } from "./report.js";
import { toolLabel } from "./tool-presentation.js";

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

type Row<K extends ConversationRow["kind"]> = Extract<ConversationRow, { kind: K }>;

/** 流式工具参数可能还没闭合：能解析成对象就采用，否则保留已解析的部分参数。 */
function tryParseArgs(text: string): Record<string, unknown> | null {
  const t = text.trim();
  if (!t.startsWith("{") || !t.endsWith("}")) return null;
  try {
    const v = JSON.parse(t) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function createProjection(seed: ConversationRow[] = [], firstRowId = 1): Projection {
  const rows: ConversationRow[] = [...seed];
  let nextRowId = seed.reduce((next, row) => Math.max(next, row.rowId + 1), firstRowId);
  let currentTurnId = "";
  let text: Row<"assistantText"> | undefined;
  let reasoning: Row<"reasoning"> | undefined;
  const calls = new Map<string, Row<"toolCall">>();
  const argsText = new Map<string, string>();
  const deltas: RowDelta[] = [];
  const updated = new Set<ConversationRow>();

  function push<T extends ConversationRow>(row: T): T {
    rows.push(row);
    deltas.push({ op: "appended", row });
    return row;
  }

  // 同一批增量内同一行的可见值只有最后一版，保留首次出现的相对位置和操作类型。
  function upsert(row: ConversationRow): void {
    if (updated.has(row)) return;
    updated.add(row);
    deltas.push({ op: "upserted", row });
  }

  function finishReasoning(): void {
    if (reasoning?.status !== "streaming") return;
    reasoning.status = "done";
    reasoning.durationMs = Math.max(0, Date.now() - reasoning.createdAt);
    upsert(reasoning);
  }

  function startTool(id: string, name: string, args: Record<string, unknown>): void {
    const row = push<Row<"toolCall">>({
      kind: "toolCall", rowId: nextRowId++, turnId: currentTurnId, createdAt: Date.now(),
      toolName: name, label: toolLabel(name), args, status: "running",
    });
    calls.set(id, row);
  }

  const startText = (value: string) => push<Row<"assistantText">>({
    kind: "assistantText", rowId: nextRowId++, turnId: currentTurnId, createdAt: Date.now(), text: value, status: "streaming",
  });

  return {
    beginPrompt(p) {
      currentTurnId = p.turnId;
      text = reasoning = undefined;
      calls.clear();
      argsText.clear();
      const row: ConversationRow = {
        kind: "userInput",
        rowId: nextRowId++,
        turnId: p.turnId,
        createdAt: p.at,
        text: p.text,
        assetIds: p.assetIds,
      };
      push(row);
      for (const meta of p.assetMeta) {
        const assetRow: ConversationRow = {
          kind: "imageAsset",
          rowId: nextRowId++,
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
              rowId: nextRowId++,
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
            reasoning ??= push<Row<"reasoning">>({
              kind: "reasoning", rowId: nextRowId++, turnId: currentTurnId, createdAt: Date.now(), text: "", status: "streaming",
            });
            reasoning.text += delta.thinking;
            upsert(reasoning);
          } else if (delta.kind === "text" && delta.text.length) {
            finishReasoning();
            text ??= startText("");
            text.text += delta.text;
            upsert(text);
          } else if (delta.kind === "toolCallStart") {
            startTool(delta.id, delta.name, {});
          } else if (delta.kind === "toolCallDelta") {
            const row = calls.get(delta.id);
            if (!row) return;
            const raw = (argsText.get(delta.id) ?? "") + delta.argsPartial;
            argsText.set(delta.id, raw);
            const parsed = tryParseArgs(raw);
            if (parsed) {
              row.args = parsed;
              upsert(row);
            }
          } else if (delta.kind === "toolCallEnd") {
            argsText.delete(delta.id);
          }
          return;
        }
        case "message_end": {
          const m = ev.message;
          if (m.role !== "assistant") return;
          const aborted = m.stopReason === "aborted";
          const failed = m.stopReason === "error" || m.stopReason === "length";
          if (!text) {
            const final = m.content.map((c) => c.type === "text" ? c.text : "").join("");
            // 纯工具轮不产生空正文行；错误、中断、截断保留状态行。
            if (final || aborted || failed) text = startText(final);
          }
          if (text) {
            text.status = aborted ? "interrupted" : failed ? "error" : "done";
            if (failed) text.errorMessage = m.stopReason === "length" ? "响应触达输出上限" : m.errorMessage;
            text.durationMs = Math.max(0, Date.now() - text.createdAt);
            upsert(text);
          }
          finishReasoning();
          text = reasoning = undefined;
          // 中断或失败时循环不会再给已开始流式生成参数的工具发送执行事件。
          if (aborted || m.stopReason === "error") {
            for (const row of calls.values()) {
              row.status = aborted ? "interrupted" : "error";
              upsert(row);
            }
            calls.clear();
            argsText.clear();
          }
          return;
        }
        case "tool_execution_start": {
          const row = calls.get(ev.toolCallId);
          const args = ev.args as Record<string, unknown> | undefined;
          if (row) {
            row.args = args ?? row.args;
            upsert(row);
          } else startTool(ev.toolCallId, ev.toolName, args ?? {});
          return;
        }
        case "tool_execution_update": {
          return;
        }
        case "tool_execution_end": {
          const row = calls.get(ev.toolCallId);
          calls.delete(ev.toolCallId);
          argsText.delete(ev.toolCallId);
          if (row) {
            const first = ev.result.content?.[0];
            const aborted = first?.type === "text" && first.text === "操作已取消";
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
          for (const derived of deriveToolRows(ev.toolName, ev.result.structuredContent)) {
            push({
              ...derived,
              rowId: nextRowId++,
              turnId: currentTurnId,
              createdAt: Date.now(),
            } as ConversationRow);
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
      // 下一批继续修改内部行，已交付的批次必须保持当时的文本与状态。
      const out = deltas.map(({ op, row }) => ({ op, row: { ...row } }));
      deltas.length = 0;
      updated.clear();
      return out;
    },
  };
}

function structuredCloneRow(r: ConversationRow): ConversationRow {
  return JSON.parse(JSON.stringify(r)) as ConversationRow;
}
