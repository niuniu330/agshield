/**
 * 假 provider（脚本化模型，GLOSSARY）：与真 provider 相同接口、返回预置 token 流与工具调用。
 * 单元/集成测试与冒烟不调云端 LLM 的唯一手段；插在 StreamFn 缝上（ADR-0018）。
 */
import type { AssistantMessage, StreamEvent, StreamFn, ToolCallBlock } from "./types.js";

export interface FauxScriptStep {
  text?: string;
  thinking?: string;
  toolCall?: { id: string; name: string; arguments: Record<string, unknown> };
  usage?: { promptTokens: number; completionTokens: number };
  stopReason?: AssistantMessage["stopReason"];
  errorMessage?: string;
}

/** 顺序回放脚本（每次调用从头开始；跨多次调用用 queue 实现）。 */
export function createFauxStreamFn(steps: FauxScriptStep[], options: { repeatLast?: boolean } = {}): StreamFn {
  let callIndex = 0;
  return async function* fauxStream(_model, _context, options2) {
    const step = callIndex < steps.length ? (steps[callIndex] as FauxScriptStep) : (options.repeatLast ? (steps[steps.length - 1] as FauxScriptStep) : (steps[steps.length - 1] as FauxScriptStep));
    callIndex += 1;
    void options2;
    yield { type: "start" };
    if (step?.thinking) {
      yield { type: "thinking_delta", thinking: step.thinking };
    }
    if (step?.text) {
      yield { type: "text_delta", text: step.text };
    }
    if (step?.toolCall) {
      const args = JSON.stringify(step.toolCall.arguments);
      yield { type: "toolcall_start", id: step.toolCall.id, name: step.toolCall.name };
      yield { type: "toolcall_delta", id: step.toolCall.id, argsPartial: args };
      yield { type: "toolcall_end", id: step.toolCall.id };
    }
    const blocks: AssistantMessage["content"] = [];
    if (step?.thinking) blocks.push({ type: "thinking", thinking: step.thinking });
    if (step?.text) blocks.push({ type: "text", text: step.text });
    if (step?.toolCall) blocks.push({ type: "toolCall", id: step.toolCall.id, name: step.toolCall.name, arguments: step.toolCall.arguments } satisfies ToolCallBlock);
    const message: AssistantMessage = {
      role: "assistant",
      content: blocks,
      stopReason: step?.stopReason ?? (step?.toolCall ? "toolUse" : "stop"),
      usage: step?.usage,
      errorMessage: step?.errorMessage,
      timestamp: Date.now(),
    };
    yield { type: "done", message } satisfies StreamEvent;
  };
}

/** 冒烟/演示脚本：文本 → report_diagnosis。 */
export function smokeFauxScript(): FauxScriptStep[] {
  return [
    {
      thinking: "用户描述叶片发黄卷曲、叶背褐点；先查知识库确认稻飞虱特征。",
      toolCall: { id: "call_1", name: "archive_search", arguments: { library: "pack", query: "稻飞虱 危害 防治" } },
    },
    {
      text: "根据你的描述与检索结果（官方知识库·水稻分区·稻飞虱），判断为稻飞虱为害：成若虫群集稻株基部刺吸汁液，叶面发黄。",
      toolCall: {
        id: "call_2",
        name: "report_diagnosis",
        arguments: {
          entity: "稻飞虱",
          entityType: "insect",
          crop: "水稻",
          site: "稻株基部 · 叶背",
          severity: "中等",
          confidence: 0.86,
          evidence: ["叶片发黄卷曲", "叶背褐色小点", "官方知识库特征吻合"],
          differentials: [{ name: "黑尾叶蝉", keyPoint: "叶蝉体色绿、跳跃性强、中上部取食；飞虱群集基部" }],
          citations: [{ id: "c1", library: "pack", ref: "官方知识库·水稻分区·稻飞虱", title: "全国农技中心·年度水稻病虫害防控技术方案" }],
          prevention: {
            redLineSummary: "已核对现行禁限用名录（公告第 1039 号）",
            plans: [{ name: "吡蚜酮", timing: "分蘖期百丛虫量 1000 头以上达标防治", citationIds: ["c1"], redLineChecked: true, note: "安全间隔期以农药标签为准" }],
          },
          caveats: ["剂量以农药标签与当地植保部门指导为准"],
          refused: false,
        },
      },
    },
  ];
}
