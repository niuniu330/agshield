/**
 * AgentHost（票 03）：main 侧组合根 —— 进程 transport（AgentTransport）+ 会话生命周期（SessionLifecycle）+ 桥路由。
 * 子进程 I/O 与会话状态分别住在各自 module；本类只负责接线与对外保持稳定入口。
 */
import { effectiveNow, PROTOCOL_VERSION, type M2rEventMessage, type SettingsDoc } from "@agri/domain";
import type { McpHost } from "./mcp-host.js";
import type { OfficialKb } from "./kb/official.js";
import type { UserArchive } from "./kb/user.js";
import type { SessionStore } from "./session-store.js";
import { createBridgeRouter, type BridgeRouter } from "./bridge-router.js";
import { AgentTransport } from "./agent-transport.js";
import { SessionLifecycle } from "./session-lifecycle.js";
import * as assets from "./assets.js";

export interface AgentHostCallbacks {
  /** 转发给渲染层的事件。 */
  sendToRenderer(evt: M2rEventMessage): void;
  /** agent 状态变化（starting/ready/restarting/failed）。 */
  onAgentStatus(status: "starting" | "ready" | "restarting" | "failed", message?: string): void;
}

export class AgentHost {
  private transport: AgentTransport;
  private lifecycle: SessionLifecycle;
  private bridge: BridgeRouter;

  constructor(
    agentEntryPath: string,
    store: SessionStore,
    private mcp: McpHost,
    officialKb: OfficialKb,
    userArchive: UserArchive,
    private getSettings: () => SettingsDoc,
    private callbacks: AgentHostCallbacks,
    private now: () => Date = () => new Date(),
  ) {
    this.bridge = createBridgeRouter({
      store,
      mcp,
      officialKb,
      userArchive,
      readAsset: (assetId) => assets.llmImage(assetId),
      // 红线判定与系统提示词“今天”同一口径：情境日期优先
      now: () => effectiveNow(this.getSettings(), this.now()),
    });

    let lifecycle: SessionLifecycle | null = null;
    this.transport = new AgentTransport({
      agentEntryPath,
      helloParams: () => ({
        protocolVersion: PROTOCOL_VERSION,
        settings: {},
        mcpTools: this.mcp.toolDeclarations(),
      }),
      routeBridge: (cmd, params) => this.bridge.route(cmd, params),
      callbacks: {
        onStatus: (status, message) => this.callbacks.onAgentStatus(status, message),
        onEvent: (evt) => lifecycle?.handleEvent(evt),
        onExit: () => lifecycle?.onTransportExit(),
      },
    });
    lifecycle = new SessionLifecycle({
      transport: this.transport,
      store,
      mcp,
      bridge: this.bridge,
      getSettings,
      now,
      sendToRenderer: callbacks.sendToRenderer,
    });
    this.lifecycle = lifecycle;
  }

  start(): void {
    this.transport.start();
  }

  async shutdown(): Promise<void> {
    await this.transport.shutdown();
  }

  isReady(): boolean {
    return this.transport.isReady();
  }

  status(): "starting" | "ready" | "restarting" | "failed" {
    return this.transport.status();
  }

  viewSession(sessionId: string) {
    return this.lifecycle.viewSession(sessionId);
  }

  openSession(sessionId: string): Promise<void> {
    return this.lifecycle.openSession(sessionId);
  }

  closeSession(sessionId: string): Promise<void> {
    return this.lifecycle.closeSession(sessionId);
  }

  prompt(
    sessionId: string,
    params: { turnId: string; text: string; assetIds: string[]; assetMeta: Array<Record<string, unknown>> },
    replaceFromTurn?: string,
  ): Promise<void> {
    return this.lifecycle.prompt(sessionId, params, replaceFromTurn);
  }

  steer(sessionId: string, text: string): Promise<void> {
    return this.lifecycle.steer(sessionId, text);
  }

  abort(sessionId: string): Promise<void> {
    return this.lifecycle.abort(sessionId);
  }

  refreshWorkspaceSessions(workspaceId: string): Promise<void> {
    return this.lifecycle.refreshWorkspaceSessions(workspaceId);
  }

  refreshOpenSessions(): Promise<void> {
    return this.lifecycle.refreshOpenSessions();
  }

  /** 中断归一化 + 推送快照（归一化逻辑住 SessionStore）。 */
  markInterrupted(sessionId: string): void {
    this.lifecycle.markInterrupted(sessionId);
  }
}
