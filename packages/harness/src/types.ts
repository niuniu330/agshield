/**
 * 自写 agent 底座的核心类型（票 13「底座定稿」；参照 pi 的形状重写，见 PROVENANCE.md）。
 *
 * 与 pi 的对应关系：
 * - AgentMessage / AssistantMessage / ToolResultMessage ← pi-ai 的消息模型（裁剪为单 adapter 所需）
 * - AgentTool / AgentToolResult ← pi agent/src/types.ts:424-511（content / details / structuredContent / terminate 四件套）
 * - AgentEvent 六族 ← pi agent/src/types.ts:528-551
 * - 循环钩子取子集：convertToLlm / transformContext / beforeToolCall / afterToolCall /
 *   getSteeringMessages / getFollowUpMessages（票 06）
 */

/** 给模型的文本内容。 */
export interface TextContent {
  type: "text";
  text: string;
}

/** 给模型的图像内容（base64 data，不发文件路径）。 */
export interface ImageContent {
  type: "image";
  /** 纯 base64（不含 data: 前缀）。 */
  data: string;
  mimeType: string;
}

/** 推理内容（reasoning 模型的思考流，UI 可展示为「思考过程」行）。 */
export interface ThinkingContent {
  type: "thinking";
  thinking: string;
}

/** 助手消息里的一个工具调用块。 */
export interface ToolCallBlock {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type AssistantContentBlock = TextContent | ThinkingContent | ToolCallBlock;

export type Usage = {
  promptTokens: number;
  completionTokens: number;
};

export type StopReason = "stop" | "toolUse" | "length" | "error" | "aborted";

export interface SystemMessage {
  role: "system";
  content: string;
  timestamp: number;
}

export interface UserMessage {
  role: "user";
  content: (TextContent | ImageContent)[];
  timestamp: number;
}

export interface AssistantMessage {
  role: "assistant";
  content: AssistantContentBlock[];
  stopReason?: StopReason;
  usage?: Usage;
  errorMessage?: string;
  timestamp: number;
}

export interface ToolResultMessage {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: (TextContent | ImageContent)[];
  isError: boolean;
  timestamp: number;
}

/** 循环与上下文里流动的消息（v1 不需要 pi 的 CustomAgentMessages 扩展点）。 */
export type AgentMessage = SystemMessage | UserMessage | AssistantMessage | ToolResultMessage;

/** 模型描述（单 provider 注册表解析结果，票 08）。 */
export interface Model {
  /** 展示 id，等于配置里的 model 字段。 */
  id: string;
  api: "openai-completions";
  baseUrl: string;
  apiKey?: string;
  contextWindow: number;
  maxOutputTokens: number;
  temperature?: number;
  /** 思考档位（low/mid/high）：适配层据此透传 reasoning_effort，不支持的端点自动忽略。 */
  reasoningEffort?: "low" | "mid" | "high";
}

/** 工具最终/部分结果（pi types.ts:424-446 同形）。 */
export interface AgentToolResult<TDetails = unknown> {
  /** 给模型的文本/图像内容。 */
  content: (TextContent | ImageContent)[];
  /** 给 UI / 程序的结构化详情（不发给模型）。 */
  details: TDetails;
  /** 给程序的机器可读结果（不发模型）；需与工具 outputSchema 匹配。 */
  structuredContent?: unknown;
  /** 以错误形态返回（模型看到错误结果但不抛异常）。 */
  isError?: boolean;
  /** 提示循环：本批工具全部 terminate 时提前收束一轮。 */
  terminate?: boolean;
}

/** 工具定义（pi types.ts:478-511 同形，参数为任意 JSON Schema）。 */
export interface AgentTool<TParams = Record<string, unknown>> {
  name: string;
  /** 人类可读标签（UI 展示）。 */
  label: string;
  description: string;
  /** JSON Schema 参数声明。 */
  parameters: object;
  /** 成功结果 structuredContent 的 schema（可选）。 */
  outputSchema?: object;
  /** 领域元信息：工具面收窄/展示用。 */
  kind?: "domain" | "report" | "mcp";
  execute: (
    toolCallId: string,
    params: TParams,
    signal: AbortSignal | undefined,
    onUpdate?: (partial: AgentToolResult<unknown>) => void,
  ) => Promise<AgentToolResult<unknown>>;
}

export interface AgentContext {
  systemPrompt: string;
  messages: AgentMessage[];
  tools: AgentTool[];
}

/** 循环对外事件（pi types.ts:528-551 同形，六族）。 */
export type AgentEvent =
  | { type: "agent_start" }
  | { type: "agent_end"; messages: AgentMessage[] }
  | { type: "turn_start" }
  | { type: "turn_end"; message: AssistantMessage; toolResults: ToolResultMessage[] }
  | { type: "message_start"; message: AgentMessage }
  | { type: "message_update"; message: AssistantMessage; delta: StreamDelta }
  | { type: "message_end"; message: AgentMessage }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: unknown }
  | { type: "tool_execution_update"; toolCallId: string; toolName: string; partial: AgentToolResult }
  | {
      type: "tool_execution_end";
      toolCallId: string;
      toolName: string;
      result: AgentToolResult;
      isError: boolean;
      durationMs?: number;
    };

/** 流式增量（循环把 LLM 适配层的事件透传为 message_update）。 */
export type StreamDelta =
  | { kind: "text"; text: string }
  | { kind: "thinking"; thinking: string }
  | { kind: "toolCallStart"; id: string; name: string }
  | { kind: "toolCallDelta"; id: string; argsPartial: string }
  | { kind: "toolCallEnd"; id: string };

export type AgentEventSink = (event: AgentEvent) => Promise<void> | void;

// ---------------------------------------------------------------------------
// 循环钩子（票 06 的子集）
// ---------------------------------------------------------------------------

export interface BeforeToolCallResult {
  block?: boolean;
  reason?: string;
}

export interface BeforeToolCallContext {
  assistantMessage: AssistantMessage;
  toolCallId: string;
  toolName: string;
  args: unknown;
  context: AgentContext;
}

export interface AfterToolCallResult {
  content?: (TextContent | ImageContent)[];
  details?: unknown;
  structuredContent?: unknown;
  isError?: boolean;
}

export interface AfterToolCallContext {
  assistantMessage: AssistantMessage;
  toolCallId: string;
  toolName: string;
  args: unknown;
  result: AgentToolResult;
  isError: boolean;
  context: AgentContext;
}

export interface AgentLoopConfig {
  model: Model;
  /** AgentMessage[] → 发给 LLM 的消息（恒等映射即可用）。 */
  convertToLlm?: (messages: AgentMessage[]) => AgentMessage[];
  /** 请求前的上下文变换（v1 不做压缩，只留缝，票 01）。 */
  transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;
  /** 单次 run 的工具调用轮上限（OpenAI Agents SDK 的 max_turns 语义）。 */
  maxTurns?: number;
  getSteeringMessages?: () => Promise<AgentMessage[]> | AgentMessage[];
  getFollowUpMessages?: () => Promise<AgentMessage[]> | AgentMessage[];
  beforeToolCall?: (ctx: BeforeToolCallContext, signal?: AbortSignal) => Promise<BeforeToolCallResult | undefined>;
  afterToolCall?: (ctx: AfterToolCallContext, signal?: AbortSignal) => Promise<AfterToolCallResult | undefined>;
  /** 工具批执行方式，默认 parallel。 */
  toolExecution?: "sequential" | "parallel";
}

/** LLM 流函数契约：永不 throw，失败以 stopReason error/aborted 的最终消息收尾。 */
export type StreamFn = (
  model: Model,
  context: { systemPrompt: string; messages: AgentMessage[]; tools: AgentTool[] },
  options: { signal?: AbortSignal },
) => AsyncIterable<StreamEvent> | Promise<AsyncIterable<StreamEvent>>;

export type StreamEvent =
  | { type: "start" }
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; thinking: string }
  | { type: "toolcall_start"; id: string; name: string }
  | { type: "toolcall_delta"; id: string; argsPartial: string }
  | { type: "toolcall_end"; id: string }
  | { type: "done"; message: AssistantMessage };
