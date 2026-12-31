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
  toolMinRunMs,
  type AgentBridge,
  type AssetReadResult,
  type ConversationRow,
  type KbSearchParams,
  type KbSearchResult,
  type McpCallResult,
  type McpToolDecl,
  type MemoryRecallResult,
  type Projection,
  type RedlineCheckResult,
  type RowDelta,
  type SessionInit,
  type SettingsDoc,
  createEvidenceLedger,
  type EvidenceLedger,
} from "@agri/domain";

export interface SessionEvents {
  sendRows(sessionId: string, deltas: RowDelta[]): void;
  sendStatus(sessionId: string, status: "idle" | "streaming" | "error", errorMessage?: string): void;
  sendUsage(sessionId: string, turnId: string, usage: { promptTokens: number; completionTokens: number }, contextWindow: number, modelId: string): void;
}

export type KbSearchBridgeParams = KbSearchParams & { sessionId: string };

/** agent 子进程内带 sessionId 的桥（工具层的 AgentBridge 由 toolset() 绑定 sessionId 后得到）。 */
export interface Bridge {
  kbSearch(p: KbSearchBridgeParams): Promise<KbSearchResult[]>;
  /** 红线核对：按有效成分对现行禁限用名录逐一判定（四态 + 生效日 + 出处）。 */
  redlineCheck?(p: { sessionId: string; substances: string[]; crop?: string }): Promise<RedlineCheckResult>;
  memoryRecall(sessionId: string, memoryId: string): Promise<MemoryRecallResult | null>;
  mcpCall(sessionId: string, serverId: string, tool: string, args: Record<string, unknown>): Promise<McpCallResult>;
  assetRead(sessionId: string, assetId: string): Promise<AssetReadResult | null>;
}

interface Prompt {
  turnId: string;
  model?: SessionInit["model"];
  webSearch?: SettingsDoc["webSearch"];
  text: string;
  assetIds: string[];
  assetMeta: Array<Record<string, unknown>>;
}

const FLUSH_MS = 40;

export class SessionRuntime {
  private messages: AgentMessage[] = [];
  private projection: Projection;
  /** 回看历史只需投影。用户首次继续时才读取原图并重建模型上下文。 */
  private pendingHistory: ConversationRow[] | null;
  private abort: AbortController | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private closed = false;
  private runDone: Promise<void> | null = null;
  private steerQueue: string[] = [];
  private streamFn: StreamFn;
  /** 会话级引用/红线凭证账本：跨回合保留检索证据与 check_redline 判定结果。 */
  private ledger: EvidenceLedger = createEvidenceLedger();
  /** 报告类工具开始「生成中」的时间（toolCallId → 毫秒时间戳），用于保证最短展示 minRunMs。 */
  private reportStartedAt = new Map<string, number>();
  /** 最短展示时长未到前暂缓应用的事件：保持「生成中」停留，同时不改变卡片与后续文本的先后顺序。 */
  private heldEvents: Array<{ ev: AgentEvent; turnId: string; model: Model }> = [];
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private holdWaiters: Array<() => void> = [];

  constructor(
    public readonly init: SessionInit,
    private bridge: Bridge,
    private events: SessionEvents,
    opts: { streamFn?: StreamFn } = {},
  ) {
    this.streamFn = opts.streamFn ?? createOpenAiCompletionsStreamFn();
    const history = init.history;
    // 投影以持久化历史行 seed：rowId 从历史最大行续接（ADR-0022 单调、永不复用）
    this.projection = createProjection(history, init.nextRowId);
    this.pendingHistory = history.length ? history : null;
  }

  private async rebuildMessages(signal: AbortSignal): Promise<void> {
    if (!this.pendingHistory) return;
    const messages = await rowsToMessages(this.pendingHistory, async (assetId) => {
      signal.throwIfAborted();
      return await this.bridge.assetRead(this.init.sessionId, assetId).catch(() => null);
    });
    signal.throwIfAborted();
    this.messages = messages;
    this.pendingHistory = null;
  }

  private model(m = this.init.model): Model {
    return {
      id: m.model,
      api: "openai-completions",
      baseUrl: m.baseUrl,
      apiKey: m.apiKey,
      contextWindow: m.contextWindow,
      maxOutputTokens: m.maxOutputTokens,
      temperature: m.temperature,
      reasoningEffort: m.think,
    };
  }

  private toolset(webSearch?: SettingsDoc["webSearch"]): import("@agri/harness").AgentTool[] {
    const sessionId = this.init.sessionId;
    const redlineCheck = this.bridge.redlineCheck?.bind(this.bridge);
    const bridge: AgentBridge = {
      kbSearch: (p) => this.bridge.kbSearch({ ...p, sessionId }),
      ...(redlineCheck ? { redlineCheck: (p: { substances: string[]; crop?: string }) => redlineCheck({ ...p, sessionId }) } : {}),
      memoryRecall: (memoryId) => this.bridge.memoryRecall(sessionId, memoryId),
      mcpCall: (serverId, tool, args) => this.bridge.mcpCall(sessionId, serverId, tool, args),
      assetRead: (assetId) => this.bridge.assetRead(sessionId, assetId),
    };
    const deps = {
      bridge,
      libraries: librariesForPack(this.init.cropPack),
      webSearch: webSearch ?? {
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
      ledger: this.ledger,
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
    const controller = new AbortController();
    this.abort = controller;
    try {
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
      this.flushNow();
      if (this.pendingHistory) await this.rebuildMessages(controller.signal);

      // 组用户消息：文本 + 图（经桥取 1568px 版本）
      const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [];
      const text = p.text;
      content.push({ type: "text", text: text || "（请看图）" });
      for (const assetId of p.assetIds) {
        controller.signal.throwIfAborted();
        const img = await this.bridge.assetRead(this.init.sessionId, assetId).catch(() => null);
        if (img && "data" in img) content.push({ type: "image", data: img.data, mimeType: img.mimeType });
        else content.push({ type: "text", text: `（用户上传的图像附件无法读取，未随消息发送：${img && "error" in img ? img.error : "资产不存在或已损坏"}）` });
      }

      const model = this.model(p.model);
      controller.signal.throwIfAborted();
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
      // 一轮一张卡：重置本轮出卡标记（凭证账本本身跨轮保留）
      this.ledger.beginTurn();
      const { stream, result } = agentLoop(
        [{ role: "user", content, timestamp: Date.now() }],
        {
          systemPrompt: assembleSystemPrompt(this.init),
          messages: trimmed.messages,
          tools: this.toolset(p.webSearch),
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
      // 用户取消时不等待最短展示时间；否则报告工具若还在等待中，先落完卡片再置 idle
      if (controller.signal.aborted) this.releaseHeld();
      await this.waitForHeld();
      this.flushNow();
      // 错误已在行里（assistantText error / interrupted）；状态回 idle
      this.events.sendStatus(this.init.sessionId, "idle");
    } catch (err) {
      // 异常/取消时先按原顺序落掉已到达的事件（不丢已完成工具结果），再补状态行
      this.releaseHeld();
      // 图像读取和上下文重建也可能被取消。补齐状态行，并在下次发送时按投影恢复上下文。
      const aborted = controller.signal.aborted;
      const errorMessage = aborted ? undefined : err instanceof Error ? err.message : String(err);
      this.projection.onEvent({
        type: "message_end",
        message: { role: "assistant", content: [], timestamp: Date.now(), stopReason: aborted ? "aborted" : "error", errorMessage },
      });
      this.pendingHistory = this.projection.snapshot();
      this.flushNow();
      this.events.sendStatus(this.init.sessionId, aborted ? "idle" : "error", errorMessage);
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
    // 关闭时不再等待最短展示时长，已到达的事件按原顺序立即落完
    this.releaseHeld();
    if (this.runDone) await this.runDone;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private onLoopEvent(ev: AgentEvent, turnId: string, model: Model): void {
    // 暂缓队列里的事件保持到达顺序，等前一个报告的最短展示时间到齐再一起落
    if (this.heldEvents.length > 0 || this.holdTimer !== null) {
      this.heldEvents.push({ ev, turnId, model });
      return;
    }
    if (ev.type === "tool_execution_end") {
      const minRunMs = toolMinRunMs(ev.toolName);
      if (minRunMs > 0) {
        const startedAt = this.reportStartedAt.get(ev.toolCallId);
        this.reportStartedAt.delete(ev.toolCallId);
        const elapsed = startedAt === undefined ? minRunMs : Date.now() - startedAt;
        if (elapsed < minRunMs) {
          // 先把「生成中」行发出去；完成态与后续事件等够最短时长后按原顺序落卡
          this.flushNow();
          this.heldEvents.push({ ev, turnId, model });
          this.holdTimer = setTimeout(() => this.drainHeld(), minRunMs - elapsed);
          return;
        }
      }
    }
    this.applyEvent(ev, turnId, model);
  }

  private applyEvent(ev: AgentEvent, turnId: string, model: Model): void {
    // 「生成中」从运行态行真正可见时开始计时（被暂缓的 toolCallStart 落盘时才开始算）
    if (ev.type === "message_update" && ev.delta.kind === "toolCallStart" && toolMinRunMs(ev.delta.name) > 0) {
      this.reportStartedAt.set(ev.delta.id, Date.now());
    }
    this.projection.onEvent(ev);
    if (ev.type === "message_end" && ev.message.role === "assistant" && ev.message.usage) {
      this.events.sendUsage(this.init.sessionId, turnId, ev.message.usage, model.contextWindow, model.id);
    }
    this.flushSoon();
  }

  /** 最短展示时间到：按原顺序应用暂缓事件；若队首是另一个未到时的报告完成态则继续等。 */
  private drainHeld(): void {
    this.holdTimer = null;
    while (this.heldEvents.length > 0) {
      const next = this.heldEvents[0]!;
      if (next.ev.type === "tool_execution_end") {
        const minRunMs = toolMinRunMs(next.ev.toolName);
        if (minRunMs > 0) {
          const startedAt = this.reportStartedAt.get(next.ev.toolCallId);
          const elapsed = startedAt === undefined ? minRunMs : Date.now() - startedAt;
          if (elapsed < minRunMs) {
            this.flushNow();
            this.holdTimer = setTimeout(() => this.drainHeld(), minRunMs - elapsed);
            return;
          }
          this.reportStartedAt.delete(next.ev.toolCallId);
        }
      }
      this.heldEvents.shift();
      this.applyEvent(next.ev, next.turnId, next.model);
    }
    this.resolveHoldWaiters();
  }

  /** 立即按原顺序应用所有暂缓事件（关闭/异常时用，不等最短展示时间）。 */
  private releaseHeld(): void {
    if (this.holdTimer !== null) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
    while (this.heldEvents.length > 0) {
      const next = this.heldEvents.shift()!;
      if (next.ev.type === "tool_execution_end") this.reportStartedAt.delete(next.ev.toolCallId);
      this.applyEvent(next.ev, next.turnId, next.model);
    }
    this.resolveHoldWaiters();
  }

  private waitForHeld(): Promise<void> {
    if (this.heldEvents.length === 0 && this.holdTimer === null) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.holdWaiters.push(resolve);
    return promise;
  }

  private resolveHoldWaiters(): void {
    const waiters = this.holdWaiters;
    this.holdWaiters = [];
    for (const resolve of waiters) resolve();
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
