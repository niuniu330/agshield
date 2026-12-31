/**
 * 会话生命周期 module（main）：打开 / 关闭 / 发送 / 重新生成 / 设置变更重开 / 崩溃中断的状态归属。
 * 子进程 transport 由外部注入（AgentTransport 或测试内存 adapter）；本 module 不直接 spawn 进程。
 */
import { a2mEvents, resolveModelConfig, type ConversationRow, type M2rEventMessage, type SessionInit, type SettingsDoc } from "@agri/domain";
import type { McpHost } from "./mcp-host.js";
import type { SessionStore } from "./session-store.js";
import { buildSessionInit } from "./session-init.js";
import type { BridgeRouter } from "./bridge-router.js";
import { appendAgentLog } from "./agent-log.js";

export interface SessionTransport {
  send(cmd: string, params: unknown, opts?: { ack?: boolean }): Promise<unknown>;
  isReady(): boolean;
}

export interface SessionLifecycleDeps {
  transport: SessionTransport;
  store: SessionStore;
  mcp: Pick<McpHost, "workspaceDevices" | "toolDeclarations" | "ensureWorkspaceDevices">;
  bridge: Pick<BridgeRouter, "rememberSessionPack" | "forgetSession">;
  getSettings(): SettingsDoc;
  now(): Date;
  sendToRenderer(evt: M2rEventMessage): void;
}

export class SessionLifecycle {
  private openSessions = new Set<string>();
  private opening = new Map<string, Promise<void>>();
  private submitting = new Set<string>();
  private replacements = new Map<string, { previous: string; next: string }>();
  /** 设置 / 设备变更时正在流式生成、需在本轮结束后重开的会话。 */
  private pendingReopen = new Set<string>();

  constructor(private deps: SessionLifecycleDeps) {}

  handleEvent(evt: Record<string, unknown>): void {
    const kind = evt["type"] as string | undefined;
    if (kind === "rows") {
      const parsed = a2mEvents.rows.safeParse(evt);
      if (!parsed.success) return;
      const { sessionId, transport } = parsed.data;
      if (transport.mode === "deltas") {
        const replacing = this.replacements.get(sessionId);
        if (replacing && transport.deltas.some(({ row }) => row.kind === "userInput" && row.turnId === replacing.next)) {
          this.deps.store.persistRows(sessionId, transport.deltas, replacing.previous);
          this.replacements.delete(sessionId);
          this.deps.sendToRenderer({ type: "rows", sessionId, transport: { mode: "snapshot", rows: this.deps.store.rows(sessionId) } });
          return;
        }
        this.deps.store.persistRows(sessionId, transport.deltas);
      }
      this.deps.sendToRenderer({ type: "rows", sessionId, transport });
      return;
    }
    if (kind === "session.status") {
      const parsed = a2mEvents["session.status"].safeParse(evt);
      if (!parsed.success) return;
      this.deps.store.setStatus(parsed.data.sessionId, parsed.data.status);
      this.deps.sendToRenderer({ type: "session.status", ...parsed.data });
      if (parsed.data.status !== "streaming" && this.pendingReopen.delete(parsed.data.sessionId)) {
        void this.refreshSessions([parsed.data.sessionId]);
      }
      return;
    }
    if (kind === "usage") {
      const parsed = a2mEvents.usage.safeParse(evt);
      if (!parsed.success) return;
      const { sessionId, turnId, usage, modelId, contextWindow } = parsed.data;
      this.deps.store.persistUsage(sessionId, turnId, { ...usage, modelId, contextWindow });
      this.deps.sendToRenderer({ type: "usage", ...parsed.data });
      return;
    }
    if (kind === "log") {
      appendAgentLog(`[${String(evt["level"] ?? "info")}] ${String(evt["message"] ?? "")}\n`);
    }
  }

  /** transport 意外退出：清理在开会话、归一化中断行。 */
  onTransportExit(): void {
    for (const sessionId of this.openSessions) {
      this.deps.bridge.forgetSession(sessionId);
      if (this.deps.store.getStatus(sessionId) !== "streaming") continue;
      this.markInterrupted(sessionId);
      this.deps.store.setStatus(sessionId, "error");
      this.deps.sendToRenderer({ type: "session.status", sessionId, status: "error", errorMessage: "诊断服务退出，本轮已中断" });
    }
    this.openSessions.clear();
    this.pendingReopen.clear();
    this.replacements.clear();
  }

  /** 只回看历史时读取本地记录和设备状态，不为每个浏览过的会话分配 agent 运行时。 */
  async viewSession(sessionId: string): Promise<ConversationRow[]> {
    if (!this.openSessions.has(sessionId)) await this.ensureDevices(sessionId);
    const rows = this.deps.store.rows(sessionId);
    if (this.openSessions.has(sessionId)) return rows;
    // 兼容旧版关闭时已回到 idle，但有工具或文本行没有收到结束事件的会话。
    if (this.deps.store.getStatus(sessionId) === "streaming") this.deps.store.setStatus(sessionId, "idle");
    const unfinished = rows.some(
      (row) =>
        (row.kind === "toolCall" && row.status === "running") ||
        ((row.kind === "reasoning" || row.kind === "assistantText") && row.status === "streaming"),
    );
    return unfinished ? this.deps.store.markInterrupted(sessionId) : rows;
  }

  async openSession(sessionId: string): Promise<void> {
    const pending = this.opening.get(sessionId);
    if (pending) return pending;
    if (this.openSessions.has(sessionId)) return;
    const task = this.initializeSession(sessionId);
    this.opening.set(sessionId, task);
    try {
      await task;
    } finally {
      this.opening.delete(sessionId);
    }
  }

  private async initializeSession(sessionId: string): Promise<void> {
    if (this.deps.store.getStatus(sessionId) === "streaming") {
      this.markInterrupted(sessionId);
      this.deps.store.setStatus(sessionId, "idle");
    }
    const init = await this.buildInit(sessionId);
    this.deps.bridge.rememberSessionPack(sessionId, init.cropPack);
    try {
      await this.deps.transport.send("session.open", { init }, { ack: true });
      this.openSessions.add(sessionId);
    } catch (err) {
      this.deps.bridge.forgetSession(sessionId);
      throw err;
    }
  }

  /**
   * 工作区设备配置变更后，重开该工作区已打开且空闲的会话（票 43：工具在会话启动时注册，设备变了要重新装配；
   * 正在生成的会话等本轮结束后自动重开）。
   */
  async refreshWorkspaceSessions(workspaceId: string): Promise<void> {
    await this.refreshSessions(this.deps.store.workspaceSessionIds(workspaceId));
  }

  /** 全局设置（如记忆开关）变更后，重开所有已打开且空闲的会话；正在生成的会话等本轮结束后自动重开。 */
  async refreshOpenSessions(): Promise<void> {
    await this.refreshSessions(this.openSessions);
  }

  private async refreshSessions(ids: Iterable<string>): Promise<void> {
    // 先取快照：重开会话会从 openSessions 删除再加入，直接迭代 Set 可能重复访问
    for (const sid of Array.from(ids)) {
      if (!this.openSessions.has(sid)) continue;
      if (this.deps.store.getStatus(sid) === "streaming" || this.submitting.has(sid)) {
        this.pendingReopen.add(sid);
        continue;
      }
      this.pendingReopen.delete(sid);
      await this.closeSession(sid).catch(() => undefined);
      await this.openSession(sid).catch(() => undefined);
    }
  }

  private async ensureDevices(sessionId: string): Promise<void> {
    const workspaceId = this.deps.store.workspaceIdOf(sessionId);
    // 最多等 3 秒：虚拟设备秒连；真设备慢/坏时按未就绪处理（不注册工具），不阻塞打开会话
    if (workspaceId) await this.deps.mcp.ensureWorkspaceDevices(workspaceId, { waitMs: 3000 }).catch(() => undefined);
  }

  private async buildInit(sessionId: string): Promise<SessionInit> {
    await this.ensureDevices(sessionId);
    return buildSessionInit({ store: this.deps.store, mcp: this.deps.mcp, getSettings: this.deps.getSettings, now: this.deps.now }, sessionId);
  }

  async closeSession(sessionId: string): Promise<void> {
    const opening = this.opening.get(sessionId);
    if (opening) await opening.catch(() => undefined);
    this.openSessions.delete(sessionId);
    this.pendingReopen.delete(sessionId);
    this.deps.bridge.forgetSession(sessionId);
    if (!this.deps.transport.isReady()) return;
    await this.deps.transport.send("session.close", { sessionId }, { ack: true });
  }

  async prompt(
    sessionId: string,
    params: { turnId: string; text: string; assetIds: string[]; assetMeta: Array<Record<string, unknown>> },
    replaceFromTurn?: string,
  ): Promise<void> {
    if (!this.deps.transport.isReady()) throw new Error("诊断服务尚未就绪，请稍候");
    if (this.submitting.has(sessionId)) throw new Error("消息正在发送");
    this.submitting.add(sessionId);
    try {
      if (!replaceFromTurn) await this.openSession(sessionId);
      if (this.deps.store.getStatus(sessionId) === "streaming") throw new Error("当前会话正在生成，请先停止或等待完成");
      const settings = this.deps.getSettings();
      const model = resolveModelConfig(settings) ?? undefined;
      if (!model?.baseUrl.trim() && process.env.AGRI_FAUX_STREAM !== "1") throw new Error("请先配置诊断模型");
      if (replaceFromTurn) {
        // 先在内存中构造截至目标回合之前的上下文。收到新问题行后再原子替换旧历史。
        const init = await this.buildInit(sessionId);
        const start = init.history.findIndex((row) => row.turnId === replaceFromTurn);
        if (start < 0) throw new Error("找不到可重新生成的回合");
        init.nextRowId = (init.history.at(-1)?.rowId ?? 0) + 1;
        init.history = init.history.slice(0, start);
        this.replacements.set(sessionId, { previous: replaceFromTurn, next: params.turnId });
        this.deps.bridge.rememberSessionPack(sessionId, init.cropPack);
        await this.deps.transport.send("session.open", { init }, { ack: true });
        this.openSessions.add(sessionId);
      }
      await this.deps.transport.send("prompt", { sessionId, ...params, model, webSearch: settings.webSearch }, { ack: true });
    } catch (error) {
      if (this.replacements.delete(sessionId)) await this.closeSession(sessionId).catch(() => undefined);
      throw error;
    } finally {
      this.submitting.delete(sessionId);
      if (this.pendingReopen.has(sessionId) && this.deps.store.getStatus(sessionId) !== "streaming") {
        void this.refreshSessions([sessionId]);
      }
    }
  }

  async steer(sessionId: string, text: string): Promise<void> {
    await this.deps.transport.send("steer", { sessionId, text });
  }

  async abort(sessionId: string): Promise<void> {
    await this.deps.transport.send("abort", { sessionId });
  }

  /** 中断归一化 + 推送快照（归一化逻辑住 SessionStore）。 */
  markInterrupted(sessionId: string): void {
    const rows = this.deps.store.markInterrupted(sessionId);
    this.deps.sendToRenderer({ type: "rows", sessionId, transport: { mode: "snapshot", rows } });
  }
}
