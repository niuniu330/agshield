/**
 * 会话运行时（agent 子进程内，票 03：一个进程 N 个 Agent 实例）。
 * 工具定义住这里；数据操作过桥（kb.search / memory.recall / mcp.call / asset.read）；
 * 投影在 agent 侧（ADR-0010）。
 */
import { agentLoop, createOpenAiCompletionsStreamFn, type AgentEvent, type AgentMessage, type Model, type StreamFn } from "@agri/harness";
import {
  assembleSystemPrompt,
  buildToolset,
  rowsToMessages,
  trimContextMessages,
  createProjection,
  cropProfileForPack,
  librariesForPack,
  type AgentBridge,
  type AssetReadResult,
  type ConversationRow,
  type KbSearchParams,
  type KbSearchResult,
  type McpCallResult,
  type McpToolDecl,
  type MemoryRecallResult,
  type Projection,
  type RowDelta,
  type SessionInit,
} from "@agri/domain";

export interface SessionEvents {
  sendRows(sessionId: string, deltas: RowDelta[]): void;
  sendStatus(sessionId: string, status: "idle" | "streaming" | "error", errorMessage?: string): void;
  sendUsage(sessionId: string, turnId: string, usage: { promptTokens: number; completionTokens: number }, contextWindow: number): void;
}

export type KbSearchBridgeParams = KbSearchParams & { sessionId: string };

/** agent 子进程内带 sessionId 的桥（工具层的 AgentBridge 由 toolset() 绑定 sessionId 后得到）。 */
export interface Bridge {
  kbSearch(p: KbSearchBridgeParams): Promise<KbSearchResult[]>;
  memoryRecall(sessionId: string, memoryId: string): Promise<MemoryRecallResult | null>;
  mcpCall(sessionId: string, serverId: string, tool: string, args: Record<string, unknown>): Promise<McpCallResult>;
  assetRead(sessionId: string, assetId: string): Promise<AssetReadResult | null>;
}

interface Prompt {
  turnId: string;
  text: string;
  assetIds: string[];
  assetMeta: Array<Record<string, unknown>>;
}

const FLUSH_MS = 40;
/** 诊断报告 / 防治建议「生成中」至少保持 2 秒（提前生成完就补等待；超过 2 秒按实际）。 */
const MIN_REPORT_MS = 2000;
const REPORT_TOOLS: Record<string, true> = { report_diagnosis: true, report_prevention: true };
type ToolExecEnd = Extract<AgentEvent, { type: "tool_execution_end" }>;
type PendingReport = { timer: ReturnType<typeof setTimeout>; ev: ToolExecEnd; at: number };

export class SessionRuntime {
  private messages: AgentMessage[] = [];
  private projection: Projection;
  /** 历史行重建消息只做一次（open 时）；后续回合把 run.newMessages 追加进 messages。 */
  private messagesReady: Promise<void>;
  private abort: AbortController | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private closed = false;
  private runDone: Promise<void> | null = null;
  private steerQueue: string[] = [];
  private streamFn: StreamFn;
  /** 报告类工具开始「生成中」的时间（toolCallId → 毫秒时间戳），用于保证最短展示 2 秒。 */
  private reportStartedAt = new Map<string, number>();
  /** 延迟落完成态的报告工具结果（close 时清掉，避免关闭后仍发事件）。 */
  private pendingReports: PendingReport[] = [];

  constructor(
    public readonly init: SessionInit,
    private bridge: Bridge,
    private events: SessionEvents,
    opts: { streamFn?: StreamFn } = {},
  ) {
    this.streamFn = opts.streamFn ?? createOpenAiCompletionsStreamFn();
    const history = init.history;
    // 投影以持久化历史行 seed：rowId 从历史最大行续接（ADR-0022 单调、永不复用）
    this.projection = createProjection(history);
    // 历史行重建消息（投影不再重放历史 —— 行本身就是存下来的投影结果）
    this.messagesReady = this.rebuildMessages(history);
  }

  private async rebuildMessages(history: ConversationRow[]): Promise<void> {
    this.messages = await rowsToMessages(history, async (assetId) => {
      return await this.bridge.assetRead(this.init.sessionId, assetId).catch(() => null);
    });
  }

  private model(): Model {
    const m = this.init.model;
    return {
      id: m.model,
      api: "openai-completions",
      baseUrl: m.baseUrl,
      apiKey: m.apiKey,
      contextWindow: m.contextWindow,
      maxOutputTokens: m.maxOutputTokens,
      temperature: m.temperature,
    };
  }

  private toolset(): import("@agri/harness").AgentTool[] {
    const sessionId = this.init.sessionId;
    const bridge: AgentBridge = {
      kbSearch: (p) => this.bridge.kbSearch({ ...p, sessionId }),
      memoryRecall: (memoryId) => this.bridge.memoryRecall(sessionId, memoryId),
      mcpCall: (serverId, tool, args) => this.bridge.mcpCall(sessionId, serverId, tool, args),
      assetRead: (assetId) => this.bridge.assetRead(sessionId, assetId),
    };
    const deps = {
      bridge,
      libraries: librariesForPack(this.init.cropPack),
      webSearch: {
        enabled: this.init.settings.webSearchEnabled,
        mode: "default" as const,
      },
      mcpTools: this.init.mcpTools as McpToolDecl[],
      devices: this.init.devices,
      memoryAvailable: this.init.memories.length > 0 && this.init.settings.memoryEnabled,
      // 记忆按工作区隔离：默认区（无 workspace）与关闭全局记忆时不允许提议保存，避免死路卡片
      memoryWritable: Boolean(this.init.workspace) && this.init.settings.memoryEnabled,
      official: this.init.cropPack.official,
      cropLabel: cropProfileForPack(this.init.cropPack).label,
    };
    return buildToolset(deps);
  }

  isRunning(): boolean {
    return this.running;
  }

  async prompt(p: Prompt): Promise<void> {
    if (this.running) {
      // 不在此处悄悄塞 steering：会丢图像且绕过主进程 turnId/行边界；由 UI 排队或显式 steer
      throw new Error("当前回合正在生成中，请稍候再发送");
    }
    this.running = true;
    this.closed = false;
    const { promise: done, resolve: markDone } = Promise.withResolvers<void>();
    this.runDone = done;
    try {
      await this.messagesReady;
      this.events.sendStatus(this.init.sessionId, "streaming");

      // 投影边界：userInput + imageAsset 行
      const assetMetaList = (p.assetMeta ?? []).map((m) => ({
        assetId: String(m.assetId),
        mimeType: String(m.mimeType ?? "image/jpeg"),
        width: m.width as number | undefined,
        height: m.height as number | undefined,
        sizeBytes: m.sizeBytes as number | undefined,
        source: "upload" as const,
      }));
      this.projection.beginPrompt({
        turnId: p.turnId,
        text: p.text,
        assetIds: p.assetIds,
        assetMeta: assetMetaList,
        at: Date.now(),
      });
      this.flushSoon();

      // 组用户消息：文本 + 图（经桥取 1568px 版本）
      const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [];
      const text = p.text;
      content.push({ type: "text", text: text || "（请看图）" });
      for (const assetId of p.assetIds) {
        const img = await this.bridge.assetRead(this.init.sessionId, assetId).catch(() => null);
        if (img && "data" in img) content.push({ type: "image", data: img.data, mimeType: img.mimeType });
        else content.push({ type: "text", text: `（用户上传的图像附件无法读取，未随消息发送：${img && "error" in img ? img.error : "资产不存在或已损坏"}）` });
      }

      const model = this.model();
      const controller = new AbortController();
      this.abort = controller;
      const steerFactory = () => {
        const queued = [...this.steerQueue];
        this.steerQueue = [];
        return queued.map((t) => ({ role: "user" as const, content: [{ type: "text" as const, text: t }], timestamp: Date.now() }));
      };

      // 上下文容量兜底（票 05）：估算超窗口 80% 时从最旧轮次起省略并在头部附系统说明；持久化行不受影响
      const trimmed = trimContextMessages(this.messages, {
        contextWindow: model.contextWindow,
        maxOutputTokens: model.maxOutputTokens,
      });
      const { stream, result } = agentLoop(
        [{ role: "user", content, timestamp: Date.now() }],
        {
          systemPrompt: assembleSystemPrompt(this.init),
          messages: trimmed.messages,
          tools: this.toolset(),
        },
        {
          model,
          maxTurns: 32,
          getSteeringMessages: () => steerFactory(),
        },
        controller.signal,
        this.streamFn,
      );
      for await (const ev of stream) {
        this.onLoopEvent(ev, p.turnId, model);
      }
      const run = await result;
      // 回合流追加：下一回合的 LLM 上下文包含本轮 prompt / 工具结果 / 回答
      this.messages.push(...run.newMessages);
      // 若还有被最短展示时间扣住的报告完成态，先落完再置 idle（循环里只剩最后的工具/文本已到齐）
      if (this.pendingReports.length > 0) {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, Math.max(0, ...this.pendingReports.map((p) => p.at - Date.now())));
        await promise;
      }
      this.flushNow();
      // 错误已在行里（assistantText error / interrupted）；状态回 idle
      this.events.sendStatus(this.init.sessionId, "idle");
    } catch (err) {
      this.events.sendStatus(this.init.sessionId, "error", err instanceof Error ? err.message : String(err));
    } finally {
      this.running = false;
      this.abort = null;
      this.steerQueue = [];
      this.flushNow();
      markDone();
    }
  }

  /** 关闭运行时：中止在飞回合并等其收尾落盘（close 返回后不再产生任何事件/行增量）。 */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.abortRun();
    for (const p of this.pendingReports) clearTimeout(p.timer);
    this.pendingReports = [];
    if (this.runDone) await this.runDone;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private onLoopEvent(ev: AgentEvent, turnId: string, model: Model): void {
    if (ev.type === "message_update" && ev.delta.kind === "toolCallStart" && REPORT_TOOLS[ev.delta.name]) {
      this.reportStartedAt.set(ev.delta.id, Date.now());
    }
    if (ev.type === "tool_execution_end" && REPORT_TOOLS[ev.toolName]) {
      const startedAt = this.reportStartedAt.get(ev.toolCallId);
      this.reportStartedAt.delete(ev.toolCallId);
      const elapsed = startedAt === undefined ? MIN_REPORT_MS : Date.now() - startedAt;
      if (elapsed < MIN_REPORT_MS) {
        // 先把「生成中」行发出去；完成态与卡片等够 2 秒后再发
        this.flushNow();
        const hold = MIN_REPORT_MS - elapsed;
        let entry: PendingReport;
        const timer = setTimeout(() => {
          this.pendingReports = this.pendingReports.filter((p) => p !== entry);
          this.projection.onEvent(entry.ev);
          this.flushSoon();
        }, hold);
        entry = { timer, ev, at: Date.now() + hold };
        this.pendingReports.push(entry);
        return;
      }
    }
    this.projection.onEvent(ev);
    if (ev.type === "message_end" && ev.message.role === "assistant" && ev.message.usage) {
      this.events.sendUsage(this.init.sessionId, turnId, ev.message.usage, model.contextWindow);
    }
    this.flushSoon();
  }

  steer(text: string): void {
    if (this.running) this.steerQueue.push(text);
    else void this.prompt({ turnId: `t_${Date.now()}`, text, assetIds: [], assetMeta: [] });
  }

  abortRun(): void {
    this.abort?.abort(new Error("用户取消"));
  }

  /** 当前完整行（open 时 seed 的持久化历史 + 本次打开后的增量）。 */
  rowsSnapshot(): ConversationRow[] {
    return this.projection.snapshot();
  }

  private flushSoon(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => this.flushNow(), FLUSH_MS);
  }

  private flushNow(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const deltas = this.projection.drainDeltas();
    if (deltas.length > 0) {
      this.events.sendRows(this.init.sessionId, deltas);
    }
  }
}
