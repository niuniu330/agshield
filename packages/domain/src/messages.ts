/**
 * 会话历史重建（票 05 / 票 24）：行本身就是存下来的投影结果，
 * 会话重开时从行重建 LLM 消息（无事件日志可重放 —— 这是行表真相源的语义）。
 */
import type { AgentMessage, AssistantMessage, ToolResultMessage } from "@agri/harness";
import type { ConversationRow } from "./rows.js";

export interface AssetReader {
  (assetId: string): Promise<{ data: string; mimeType: string } | null>;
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
          if (img) content.push({ type: "image", data: img.data, mimeType: img.mimeType });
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
          if (img) resultContent.push({ type: "image", data: img.data, mimeType: img.mimeType });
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
