/**
 * 会诊编排（ADR-0007 双层结构：底层同进程子 Agent 实例，农业语义收在本层，循环零改动）。
 * 三专家并行、彼此不可见、结构化回报（fenced JSON：verdict/confidence/rationale）、
 * 三态汇总（一致/部分到席/分歧）；分歧时主会诊追问后可指定仅分歧专家二轮。
 */
import type { AgentTool, Model, StreamFn } from "@agri/harness";
import { agentLoop } from "@agri/harness";
import type { ToolDeps, ConsultationOutcome, AgentBridge, Library, McpToolDecl } from "./tools.js";
import { makeArchiveSearchTool, makeWebSearchTool, makeGetSensorDataTool, makeGetCameraSnapshotTool, makeMcpTool } from "./tools.js";
import type { ExpertOpinion, SensorFields } from "./rows.js";

export interface ExpertProfile {
  name: string;
  specialty: string;
  systemPrompt: string;
}

/** 内置三专家（GLOSSARY：病理 / 昆虫 / 栽培营养；作物技能包可同名覆盖 —— v1 未启用覆盖）。 */
export const DEFAULT_EXPERTS: ExpertProfile[] = [
  {
    name: "植物病理专家",
    specialty: "病害鉴别与病原",
    systemPrompt: `你是一位植物病理专家（水稻病害方向），作为会诊专家独立给出判断。
你只看到一份会诊单：焦点问题、用户描述、环境读数、可能的图像。你看不到其他专家的意见，也看不到主会话的结论。
任务：基于症状/病原/侵染条件给出你的鉴别结论。先查知识库（archive_search）确认症状与发生条件，必要时联网核实（web_search）。
最终用一段分析文本收尾，并**以一个 \`\`\`json 围栏代码块给出结构化报告**：
\`\`\`json
{"verdict": "你的结论（病虫害名或'无法确定'）", "confidence": 0.0到1.0, "rationale": "判据摘要（症状、部位、条件）", "citations": ["出处"]}
\`\`\`
只报告一次；不要发起会诊；不要给完整防治方案（那是主会诊的职责），只给鉴别判断与关键依据。`,
  },
  {
    name: "昆虫专家",
    specialty: "虫害识别与防治指标",
    systemPrompt: `你是一位农业昆虫专家（水稻害虫方向），作为会诊专家独立给出判断。
你只看到一份会诊单：焦点问题、用户描述、环境读数、可能的图像。你看不到其他专家的意见，也看不到主会话的结论。
任务：识别害虫种类与危害状，评估虫量/危害程度是否达到防治指标。先查知识库（archive_search）确认形态与防治指标，必要时联网核实。
最终用一段分析文本收尾，并**以一个 \`\`\`json 围栏代码块给出结构化报告**：
\`\`\`json
{"verdict": "你的结论（害虫名或'无法确定'）", "confidence": 0.0到1.0, "rationale": "判据摘要（形态、危害状、指标）", "citations": ["出处"]}
\`\`\`
只报告一次；不要发起会诊；不要给完整防治方案，只给识别与指标判断。`,
  },
  {
    name: "栽培营养专家",
    specialty: "栽培管理与生理性障碍",
    systemPrompt: `你是一位栽培与营养专家（水稻栽培方向），作为会诊专家独立给出判断。
你只看到一份会诊单：焦点问题、用户描述、环境读数、可能的图像。你看不到其他专家的意见，也看不到主会话的结论。
任务：从栽培管理角度判断症状是否为生理性障碍（缺素、药害、肥害、水分管理不当），并评估环境条件对病虫害发生的影响。
最终用一段分析文本收尾，并**以一个 \`\`\`json 围栏代码块给出结构化报告**：
\`\`\`json
{"verdict": "你的结论", "confidence": 0.0到1.0, "rationale": "判据摘要（栽培/营养/环境）", "citations": ["出处"]}
\`\`\`
只报告一次；不要发起会诊；不要给完整防治方案。`,
  },
];

export interface ConsultRequest {
  focus: string;
  experts?: string[];
  materials: ConsultMaterials;
}

export interface ConsultMaterials {
  /** 主会话传来的用户描述摘要。 */
  description: string;
  /** 材料里的图像资产（会诊单带原图引用，专家经 asset.read 取图）。 */
  imageAssetIds: string[];
  sensorFields?: SensorFields;
  yoloHints?: string;
}

export interface ConsultDeps {
  model: Model;
  streamFn: StreamFn;
  bridge: AgentBridge;
  libraries: Library[];
  webSearch: ToolDeps["webSearch"];
  mcpTools: McpToolDecl[];
  signal?: AbortSignal;
  onProgress?: (experts: ExpertOpinion[], round: number) => void;
  expertTimeoutMs?: number;
  maxTurnsPerExpert?: number;
}

/** 专家工具面：主会话工具减去 recall_memory / consult_experts / 两个回报工具（票 03 §3、票 12）。 */
export function buildExpertToolset(deps: ConsultDeps): AgentTool[] {
  const toolDeps: ToolDeps = {
    bridge: deps.bridge,
    libraries: deps.libraries,
    webSearch: deps.webSearch,
    mcpTools: deps.mcpTools,
    runConsultation: async () => {
      throw new Error("专家不得发起会诊（递归护栏）");
    },
    memoryAvailable: false,
  };
  return [
    makeArchiveSearchTool(toolDeps),
    makeWebSearchTool(toolDeps),
    makeGetSensorDataTool(toolDeps),
    makeGetCameraSnapshotTool(toolDeps),
    ...deps.mcpTools.map((d) => makeMcpTool(d, toolDeps)),
  ];
}

export function parseExpertReport(text: string): { verdict: string; confidence?: number; rationale: string; citations: string[] } {
  // 取最后一个 ```json 或 ``` 围栏，找含 verdict 的 JSON
  const fence = /```(?:json)?\s*\n([\s\S]*?)```/g;
  let last: string | null = null;
  for (const m of text.matchAll(fence)) {
    if (m[1] && m[1].includes("verdict")) last = m[1];
  }
  if (last) {
    try {
      const parsed = JSON.parse(last) as { verdict?: unknown; confidence?: unknown; rationale?: unknown; citations?: unknown };
      if (typeof parsed.verdict === "string") {
        return {
          verdict: parsed.verdict,
          confidence: typeof parsed.confidence === "number" ? parsed.confidence : undefined,
          rationale: typeof parsed.rationale === "string" ? parsed.rationale : "",
          citations: Array.isArray(parsed.citations) ? parsed.citations.map(String) : [],
        };
      }
    } catch {
      // 落到自由文本兜底
    }
  }
  return { verdict: "（未按格式给出结论）", rationale: text.slice(0, 1200), citations: [] };
}

async function runOneExpert(
  expert: ExpertProfile,
  req: ConsultRequest,
  deps: ConsultDeps,
): Promise<ExpertOpinion> {
  const timeoutMs = deps.expertTimeoutMs ?? 180_000;
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort(deps.signal?.reason);
  deps.signal?.addEventListener("abort", onOuterAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error("专家响应超时")), timeoutMs);
  try {
    // 会诊单：同一份材料、彼此不可见（ADR-0007）
    const briefParts: string[] = [
      `【会诊单】焦点：${req.focus}`,
      req.materials.description ? `用户描述/主会话材料：\n${req.materials.description}` : "",
      req.materials.sensorFields ? `环境读数：${JSON.stringify(req.materials.sensorFields)}` : "",
      req.materials.yoloHints ? `本地检测结果（仅供参考，田间照上可能误报）：${req.materials.yoloHints}` : "",
      "请独立判断。分析后按系统提示词要求给出 json 报告。",
    ].filter(Boolean);
    const images: Array<{ type: "image"; data: string; mimeType: string }> = [];
    for (const assetId of req.materials.imageAssetIds) {
      const img = await deps.bridge.assetRead(assetId).catch(() => null);
      if (img) images.push({ type: "image", data: img.data, mimeType: img.mimeType });
    }

    const tools = buildExpertToolset(deps);
    const userMessage = {
      role: "user" as const,
      content: [...images, { type: "text" as const, text: briefParts.join("\n\n") }],
      timestamp: Date.now(),
    };
    const { result } = agentLoop([userMessage], { systemPrompt: expert.systemPrompt, messages: [], tools }, { model: deps.model, maxTurns: deps.maxTurnsPerExpert ?? 6 }, controller.signal, deps.streamFn);
    const run = await result;

    const lastAssistant = [...run.newMessages].reverse().find((m) => m.role === "assistant");
    const text = lastAssistant && lastAssistant.role === "assistant"
      ? lastAssistant.content.filter((c) => c.type === "text").map((c) => (c.type === "text" ? c.text : "")).join("\n")
      : "";
    const report = parseExpertReport(text);
    return {
      name: expert.name,
      attended: true,
      verdict: report.verdict,
      confidence: report.confidence,
      rationale: report.rationale,
    };
  } catch (err) {
    return {
      name: expert.name,
      attended: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
    deps.signal?.removeEventListener("abort", onOuterAbort);
  }
}

function consensusOf(experts: ExpertOpinion[]): ConsultationOutcome["consensus"] {
  const attended = experts.filter((e) => e.attended);
  if (attended.length < experts.length) return "partial";
  if (attended.length === 0) return "partial";
  const verdicts = new Set(attended.map((e) => (e.verdict ?? "").trim()));
  return verdicts.size === 1 ? "unanimous" : "disputed";
}

/** 会诊编排入口（consult_experts 工具的 execute 调它）。 */
export async function orchestrateConsultation(req: ConsultRequest, deps: ConsultDeps): Promise<ConsultationOutcome> {
  const wanted = DEFAULT_EXPERTS.filter((e) => !req.experts || req.experts.length === 0 || req.experts.includes(e.name));
  const experts = wanted.length > 0 ? wanted : DEFAULT_EXPERTS;
  const childSessionId = `consult-${Date.now()}`;

  const settled: ExpertOpinion[] = [];
  let done = 0;
  const progress = () => {
    done += 1;
    deps.onProgress?.([...settled], 1);
    void done;
  };

  // 三路并行（票 18：并发上限 3；每位专家自己的 abort 与轮次上限 —— 票 01 约束 2）
  const tasks = experts.map(async (e) => {
    const opinion = await runOneExpert(e, req, deps);
    settled.push(opinion);
    progress();
    return opinion;
  });
  const results = await Promise.all(tasks);

  const consensus = consensusOf(results);
  const attendedCount = results.filter((r) => r.attended).length;
  return {
    status: attendedCount > 0 ? "done" : "failed",
    round: 1,
    experts: results,
    consensus,
    childSessionId,
    error: attendedCount === 0 ? "所有专家均未能到席" : undefined,
  };
}
