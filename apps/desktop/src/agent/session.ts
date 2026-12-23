/**
 * 会话运行时（agent 子进程内，票 03：一个进程 N 个 Agent 实例）。
 * 工具定义住这里；数据操作过桥（kb.search / memory.recall / mcp.call / asset.read）；
 * 投影在 agent 侧（ADR-0010）。
 */
import { createOpenAiCompletionsStreamFn, createFauxStreamFn, smokeFauxScript, type AgentEvent, type Model, type StreamFn } from "@agri/harness";
import {
  assembleSystemPrompt,
  buildToolset,
  rowsToMessages,
  createProjection,
  librariesForPack,
  type AgentBridge,
  type ConversationRow,
  type KbSearchResult,
  type McpToolDecl,
  type RowDelta,
  type SessionInit,
} from "@agri/domain";

export interface SessionEvents {
  sendRows(sessionId: string, deltas: RowDelta[]): void;
  sendStatus(sessionId: string, status: "idle" | "streaming" | "error", errorMessage?: string): void;
  sendUsage(sessionId: string, turnId: string, usage: { promptTokens: number; completionTokens: number }, contextWindow: number): void;
}

export interface Bridge {
  kbSearch(p: { library: "shared" | "pack" | "user-archive"; query: string; limit?: number; sessionId: string }): Promise<KbSearchResult[]>;
  memoryRecall(sessionId: string, memoryId: string): Promise<{ title: string; brief: string; body: unknown; createdAt: number } | null>;
  mcpCall(sessionId: string, serverId: string, tool: string, args: Record<string, unknown>): Promise<{ content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; isError: boolean }>;
  assetRead(sessionId: string, assetId: string): Promise<{ data: string; mimeType: string; width?: number; height?: number } | null>;
}

interface Prompt {
  turnId: string;
  text: string;
  assetIds: string[];
  assetMeta: Array<Record<string, unknown>>;
}

const FLUSH_MS = 40;

export class SessionRuntime {
  private messages: import("@agri/harness").AgentMessage[] = [];
  private projection = createProjection();
  private abort: AbortController | null = null;
  private pendingDeltas: RowDelta[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private steerQueue: string[] = [];
  private streamFn: StreamFn = createOpenAiCompletionsStreamFn();
  private lastRowId = 0;

  constructor(
    public readonly init: SessionInit,
    private bridge: Bridge,
    private events: SessionEvents,
  ) {
    // 冒烟/演示模式（AGRI_FAUX_STREAM=1）：假 provider，零网络（ADR-0018）
    if (process.env.AGRI_FAUX_STREAM === "1") {
      this.streamFn = createFauxStreamFn(smokeFauxScript());
    }
    // 行 id 续接持久化历史（rowId 会话内单调、永不复用）
    for (const row of init.history as ConversationRow[]) {
      if (row.rowId > this.lastRowId) this.lastRowId = row.rowId;
    }
    this.projection = createProjection();
    // 历史行重建消息（投影不再重放历史 —— 行本身就是存下来的投影结果）
    void this.rebuildMessages();
  }

  private async rebuildMessages(): Promise<void> {
    this.messages = await rowsToMessages(this.init.history as ConversationRow[], async (assetId) => {
      const img = await this.bridge.assetRead(this.init.sessionId, assetId).catch(() => null);
      return img ? { data: img.data, mimeType: img.mimeType } : null;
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
      memoryAvailable: this.init.memories.length > 0 && this.init.settings.memoryEnabled,
    };
    return buildToolset(deps);
  }

  async prompt(p: Prompt): Promise<void> {
    if (this.running) {
      // 进行中的一轮收到新 prompt：按 steering 处理
      this.steerQueue.push(p.text);
      return;
    }
    this.running = true;
    await this.rebuildMessages();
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
      if (img) content.push({ type: "image", data: img.data, mimeType: img.mimeType });
    }

    const { agentLoop } = await import("@agri/harness");
    const model = this.model();
    const controller = new AbortController();
    this.abort = controller;
    const steerFactory = () => {
      const queued = [...this.steerQueue];
      this.steerQueue = [];
      return queued.map((t) => ({ role: "user" as const, content: [{ type: "text" as const, text: t }], timestamp: Date.now() }));
    };

    try {
      const { stream, result } = agentLoop(
        [{ role: "user", content, timestamp: Date.now() }],
        {
          systemPrompt: assembleSystemPrompt(this.init),
          messages: this.messages,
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
      if (run.stopReason === "aborted") {
        this.events.sendStatus(this.init.sessionId, "idle");
      } else if (run.stopReason === "error") {
        // 错误已经在行里（assistantText error），状态回 idle
        this.events.sendStatus(this.init.sessionId, "idle");
      } else {
        this.events.sendStatus(this.init.sessionId, "idle");
      }
    } catch (err) {
      this.events.sendStatus(this.init.sessionId, "error", err instanceof Error ? err.message : String(err));
    } finally {
      this.running = false;
      this.abort = null;
      this.flushNow();
    }
  }

  private onLoopEvent(ev: AgentEvent, turnId: string, model: Model): void {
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

  /** 恢复会话时把持久化行推回 UI（snapshot 由 main 直接给；这里只为 rowId 计数）。 */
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
