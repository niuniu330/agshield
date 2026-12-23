/**
 * 会话运行时（agent 子进程内，票 03：一个进程 N 个 Agent 实例）。
 * 工具定义住这里；数据操作过桥（kb.search / memory.recall / mcp.call / asset.read）；
 * 投影在 agent 侧（ADR-0010）；会诊 = 同进程子 Agent 实例（ADR-0007）。
 */
import { createOpenAiCompletionsStreamFn, createFauxStreamFn, smokeFauxScript, type AgentEvent, type AgentToolResult, type Model, type StreamFn } from "@agri/harness";
import {
  assembleSystemPrompt,
  buildToolset,
  orchestrateConsultation,
  rowsToMessages,
  createProjection,
  librariesForPack,
  type AgentBridge,
  type ConsultationOutcome,
  type ConversationRow,
  type KbSearchResult,
  type McpToolDecl,
  type RowDelta,
  type SessionInit,
  type ExpertOpinion,
} from "@agri/domain";

export interface SessionEvents {
  sendRows(sessionId: string, deltas: RowDelta[]): void;
  sendStatus(sessionId: string, status: "idle" | "streaming" | "error", errorMessage?: string): void;
  sendUsage(sessionId: string, turnId: string, usage: { promptTokens: number; completionTokens: number }, contextWindow: number): void;
  requestConfirm(sessionId: string, toolCallId: string, toolName: string, args: Record<string, unknown>): Promise<boolean>;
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
  detectionHints: Array<{ assetId: string; text: string }>;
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
      runConsultation: async (focus: string, options: { signal?: AbortSignal; onUpdate?: (partial: AgentToolResult<unknown>) => void }) => {
        return await this.runConsultation(focus, options.signal, options.onUpdate);
      },
      memoryAvailable: this.init.memories.length > 0 && this.init.settings.memoryEnabled,
    };
    return buildToolset(deps);
  }

  private async runConsultation(focus: string, signal?: AbortSignal, onUpdate?: (partial: AgentToolResult<unknown>) => void): Promise<ConsultationOutcome> {
    // 会诊单材料：主会话最近的用户描述与图像（票 18：同一份会诊单）
    const lastUser = [...this.messages].reverse().find((m) => m.role === "user");
    const description = lastUser && lastUser.role === "user" ? lastUser.content.filter((c) => c.type === "text").map((c) => (c.type === "text" ? c.text : "")).join("\n").slice(0, 2000) : "";
    const imageAssetIds = [...this.messages]
      .filter((m) => m.role === "user")
      .flatMap((m) => (m.role === "user" ? m.content.filter((c) => c.type === "image").map(() => "") : []))
      .filter((id) => id.length > 0);
    // 摄像头/上传图像的 assetId 从行里取（最近 3 张）
    const recentAssets = ((this.init.history as ConversationRow[]) ?? [])
      .filter((r) => r.kind === "imageAsset")
      .map((r) => (r.kind === "imageAsset" ? r.assetId : ""))
      .filter(Boolean)
      .slice(-3);
    const outcome = await orchestrateConsultation(
      {
        focus,
        experts: undefined,
        materials: {
          description: description || "(用户未提供文字描述)",
          imageAssetIds: imageAssetIds.length > 0 ? imageAssetIds : recentAssets,
        },
      },
      {
        model: this.model(),
        streamFn: this.streamFn,
        bridge: {
          kbSearch: (p) => this.bridge.kbSearch({ ...p, sessionId: this.init.sessionId }),
          memoryRecall: (memoryId) => this.bridge.memoryRecall(this.init.sessionId, memoryId),
          mcpCall: (serverId, tool, args) => this.bridge.mcpCall(this.init.sessionId, serverId, tool, args),
          assetRead: (assetId) => this.bridge.assetRead(this.init.sessionId, assetId),
        },
        libraries: librariesForPack(this.init.cropPack),
        webSearch: { enabled: this.init.settings.webSearchEnabled, mode: "default" },
        mcpTools: this.init.mcpTools as McpToolDecl[],
        signal,
        onProgress: (experts: ExpertOpinion[], round: number) => {
          onUpdate?.({ content: [{ type: "text", text: `专家进度 ${experts.length}` }], details: { experts, round } });
        },
      },
    );
    return outcome;
  }

  /** 会诊成本门控：consult_experts 执行前需用户确认（ADR-0007）。 */
  private async confirmGate(toolCallId: string, toolName: string, args: Record<string, unknown>): Promise<boolean> {
    if (toolName !== "consult_experts" || !this.init.settings.consultConfirmation) return true;
    return await this.events.requestConfirm(this.init.sessionId, toolCallId, toolName, args);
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
      detector: m.detector as never,
    }));
    this.projection.beginPrompt({
      turnId: p.turnId,
      text: p.text,
      assetIds: p.assetIds,
      assetMeta: assetMetaList,
      at: Date.now(),
    });
    this.flushSoon();

    // 组用户消息：文本 + 图（经桥取 1568px 版本）+ 检测提示
    const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [];
    let text = p.text;
    for (const hint of p.detectionHints ?? []) {
      text += `\n\n[本地检测结果 · ${hint.assetId.slice(0, 8)}]\n${hint.text}`;
    }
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
          beforeToolCall: async (ctx) => {
            const approved = await this.confirmGate(ctx.toolCallId, ctx.toolName, (ctx.args as Record<string, unknown>) ?? {});
            if (!approved) return { block: true, reason: "用户取消了会诊。可以在用户明确同意后再次发起。" };
            return undefined;
          },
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
    else void this.prompt({ turnId: `t_${Date.now()}`, text, assetIds: [], assetMeta: [], detectionHints: [] });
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
