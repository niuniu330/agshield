/**
 * 会话历史重建（票 05 / 票 24）：行本身就是存下来的投影结果，
 * 会话重开时从行重建 LLM 消息（无事件日志可重放 —— 这是行表真相源的语义）。
 */
import type { AgentMessage, AssistantMessage, SystemMessage, ToolResultMessage } from "@agri/harness";
import type { ConversationRow } from "./rows.js";
import type { AssetReadResult } from "./protocol.js";

export interface AssetReader {
  (assetId: string): Promise<AssetReadResult | null>;
}

/**
 * 把持久化的行重建为 AgentMessage 序列：
 * - 同一批连续 toolCall 行合并为一条 assistant(tool_calls…) + 依次排列的 toolResult 消息（与 OpenAI 协议及原回合结构一致）；
 * - diagnosis / sensorSnapshot / imageAsset 等派生组件行不进入上下文，也不打断同批工具分组；
 * - reasoning / userInput / 下一条 assistantText 到来时收束当前工具批。
 */
export async function rowsToMessages(rows: ConversationRow[], readAsset: AssetReader): Promise<AgentMessage[]> {
  const out: AgentMessage[] = [];
  let pendingAssistant: AssistantMessage | null = null;
  let pendingToolResults: ToolResultMessage[] = [];

  const flushBatch = (): void => {
    if (pendingAssistant) {
      out.push(pendingAssistant);
      pendingAssistant = null;
    }
    for (const tr of pendingToolResults) out.push(tr);
    pendingToolResults = [];
  };

  for (const row of rows) {
    switch (row.kind) {
      case "userInput": {
        flushBatch();
        const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
          { type: "text", text: row.text || "（请看图）" },
        ];
        for (const assetId of row.assetIds) {
          const img = await readAsset(assetId);
          if (img && "data" in img) content.push({ type: "image", data: img.data, mimeType: img.mimeType });
          else if (img && "error" in img) content.push({ type: "text", text: `（图像附件无法读取，未随消息发送：${img.error}）` });
        }
        out.push({ role: "user", content, timestamp: row.createdAt });
        break;
      }
      case "reasoning":
        // 新一段思考 ⇒ 上一条 assistant 消息已结束
        flushBatch();
        break;
      case "assistantText": {
        // 工具结果之后出现的正文属于下一条 assistant 消息
        if (pendingToolResults.length > 0) flushBatch();
        if (row.status === "error" || row.status === "interrupted") {
          // 半截文本保留进上下文并带说明（中断轮不自动续跑，票 24）
          flushBatch();
          out.push({
            role: "assistant",
            content: [
              {
                type: "text",
                text: row.text + (row.status === "interrupted" ? "\n（这一轮回答被中断，未完成）" : `\n（这一轮回答出错：${row.errorMessage ?? "未知错误"}）`),
              },
            ],
            timestamp: row.createdAt,
          });
          break;
        }
        if (!pendingAssistant) {
          pendingAssistant = { role: "assistant", content: [], timestamp: row.createdAt };
        }
        pendingAssistant.content.push({ type: "text", text: row.text });
        break;
      }
      case "toolCall": {
        if (row.status === "running") break; // 中断轮残留：不重建（结果丢失，票 24）
        if (!pendingAssistant) {
          pendingAssistant = { role: "assistant", content: [], timestamp: row.createdAt };
        }
        pendingAssistant.content.push({
          type: "toolCall",
          id: `rebuild_${row.rowId}`,
          name: row.toolName,
          arguments: row.args,
        });
        const resultContent: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [];
        resultContent.push({
          type: "text",
          text: row.output || (row.status === "interrupted" ? "（工具调用已中断）" : "(无输出)"),
        });
        // 工具结果里的资产引用（如摄像头帧）统一按 structured.assetId 取图，不按 toolName 特判
        const structured = row.structured;
        const assetId =
          structured && typeof structured === "object" && "assetId" in structured && typeof structured.assetId === "string"
            ? structured.assetId
            : null;
        if (assetId) {
          const img = await readAsset(assetId);
          if (img && "data" in img) resultContent.push({ type: "image", data: img.data, mimeType: img.mimeType });
          else if (img && "error" in img) resultContent.push({ type: "text", text: `（图像无法读取：${img.error}）` });
        }
        pendingToolResults.push({
          role: "toolResult",
          toolCallId: `rebuild_${row.rowId}`,
          toolName: row.toolName,
          content: resultContent,
          isError: row.status !== "done",
          timestamp: row.createdAt + 1,
        });
        break;
      }
      case "diagnosis":
      case "sensorSnapshot":
      case "imageAsset":
        // 派生展示行：由对应 toolCall 行承载上下文，且不打断同批工具分组
        break;
      default:
        flushBatch();
        break;
    }
  }
  flushBatch();
  return out;
}

// ---------------------------------------------------------------------------
// 上下文容量兜底（票 05）：估算 token 超过窗口阈值时省略最早轮次并附说明
// ---------------------------------------------------------------------------

export interface ContextLimits {
  contextWindow: number;
  maxOutputTokens?: number;
  /** 阈值比例，默认 0.8（超过模型上下文窗口 80% 时触发降级截断）。 */
  ratio?: number;
}

/** 保守 token 估算：文本按 1.5 字符/token，图片按约 1100 token/张，每条消息加固定开销。 */
function estimateMessageTokens(m: AgentMessage): number {
  let chars = 0;
  let images = 0;
  if (m.role === "system") {
    chars = m.content.length;
  } else if (m.role === "user") {
    for (const c of m.content) {
      if (c.type === "text") chars += c.text.length;
      else images += 1;
    }
  } else if (m.role === "assistant") {
    for (const c of m.content) {
      if (c.type === "text") chars += c.text.length;
      else if (c.type === "thinking") chars += c.thinking.length;
      else chars += c.name.length + JSON.stringify(c.arguments).length;
    }
  } else {
    for (const c of m.content) {
      if (c.type === "text") chars += c.text.length;
      else images += 1;
    }
  }
  return Math.ceil(chars / 1.5) + images * 1100 + 20;
}

/**
 * 上下文降级截断（纯函数）：
 * - 估算 token 未超过预算（contextWindow × ratio − maxOutputTokens）时原样返回；
 * - 超过时按「user 消息」为轮次边界从最旧轮次起整轮省略，绝不拆开 assistant toolCall 与其 toolResult；
 * - 至少保留最后一轮；被省略时在头部插入一条 system 说明（告诉模型更早消息已省略、历史仍在本地）。
 */
export function trimContextMessages(messages: AgentMessage[], limits: ContextLimits): { messages: AgentMessage[]; dropped: number } {
  const ratio = limits.ratio ?? 0.8;
  const budget = Math.max(1024, Math.floor(limits.contextWindow * ratio) - (limits.maxOutputTokens ?? 0));
  const total = messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
  if (total <= budget) return { messages, dropped: 0 };

  const boundaries: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]?.role === "user") boundaries.push(i);
  }
  let start = 0;
  let dropped = 0;
  let remaining = total;
  for (const idx of boundaries) {
    if (idx === 0 || remaining <= budget) continue;
    // 丢弃 [start, idx) 这一整段（开头的前导段或上一轮的完整轮次）
    const removed = messages.slice(start, idx);
    remaining -= removed.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
    dropped += removed.length;
    start = idx;
  }
  if (start === 0) return { messages, dropped: 0 };
  const notice: SystemMessage = {
    role: "system",
    content: `（系统提示：为控制上下文长度，已省略更早的 ${dropped} 条对话消息；对话历史仍完整保存在本地，用户可回看，需要时请向用户确认细节。）`,
    timestamp: Date.now(),
  };
  return { messages: [notice, ...messages.slice(start)], dropped };
}
