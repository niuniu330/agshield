/**
 * 会话历史重建（票 05 / 票 24）：行本身就是存下来的投影结果，
 * 会话重开时从行重建 LLM 消息（无事件日志可重放 —— 这是行表真相源的语义）。
 */
import type { AgentMessage, AssistantMessage, ToolResultMessage } from "@agri/harness";
import type { ConversationRow } from "./rows.js";

export interface AssetReader {
  (assetId: string): Promise<{ data: string; mimeType: string } | null>;
}

/** 把持久化的行重建为 AgentMessage 序列（顺序保持；同轮 assistant 文本与工具调用合并为一条 assistant 消息）。 */
export async function rowsToMessages(rows: ConversationRow[], readAsset: AssetReader): Promise<AgentMessage[]> {
  const out: AgentMessage[] = [];
  let pendingAssistant: AssistantMessage | null = null;
  let pendingImageUser: { images: Array<{ type: "image"; data: string; mimeType: string }> } | null = null;

  const flushAssistant = () => {
    if (pendingAssistant) {
      out.push(pendingAssistant);
      pendingAssistant = null;
    }
  };
  const flushImageUser = () => {
    if (pendingImageUser && pendingImageUser.images.length > 0) {
      out.push({
        role: "user",
        content: [
          { type: "text", text: "（用户上传的图像）" },
          ...pendingImageUser.images,
        ],
        timestamp: Date.now(),
      });
    }
    pendingImageUser = null;
  };

  for (const row of rows) {
    switch (row.kind) {
      case "userInput": {
        flushAssistant();
        flushImageUser();
        out.push({
          role: "user",
          content: [{ type: "text", text: row.text || "（无文字）" }],
          timestamp: row.createdAt,
        });
        // 上传的图像：跟在用户消息后（发给 LLM 时在同一轮上下文里）
        for (const assetId of row.assetIds) {
          const img = await readAsset(assetId);
          if (img) {
            if (!pendingImageUser) pendingImageUser = { images: [] };
            pendingImageUser.images.push({ type: "image", data: img.data, mimeType: img.mimeType });
          }
        }
        flushImageUser();
        break;
      }
      case "assistantText": {
        if (row.status === "error" || row.status === "interrupted") {
          // 半截文本保留进上下文并带说明（中断轮不自动续跑，票 24）
          flushAssistant();
          out.push({
            role: "assistant",
            content: [{ type: "text", text: row.text + (row.status === "interrupted" ? "\n（这一轮回答被用户中断）" : `\n（这一轮回答出错：${row.errorMessage ?? "未知错误"}）`) }],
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
        // 工具结果（文本输出；摄像头帧的图像在下方补）
        const resultContent: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [];
        resultContent.push({ type: "text", text: row.output || "(无输出)" });
        // 工具结果里的资产引用（如摄像头帧）统一按 structured.assetId 取图，不按 toolName 特判
        const structured = row.structured;
        const assetId = structured && typeof structured === "object" && "assetId" in structured && typeof structured.assetId === "string" ? structured.assetId : null;
        if (assetId) {
          const img = await readAsset(assetId);
          if (img) resultContent.push({ type: "image", data: img.data, mimeType: img.mimeType });
        }
        flushAssistant();
        const tr: ToolResultMessage = {
          role: "toolResult",
          toolCallId: `rebuild_${row.rowId}`,
          toolName: row.toolName,
          content: resultContent,
          isError: row.status === "error",
          timestamp: row.createdAt + 1,
        };
        out.push(tr);
        break;
      }
      case "diagnosis": {
        // 诊断卡由 report_diagnosis 工具行承载；此处冗余行不重建（避免重复上下文）
        break;
      }
      default:
        // reasoning / imageAsset / sensorSnapshot 不进上下文
        break;
    }
  }
  flushAssistant();
  flushImageUser();
  return out;
}
