/**
 * AgentHost（票 03）：main 侧的 agent 子进程管理器。
 * - spawn(process.execPath) + ELECTRON_RUN_AS_NODE=1（utilityProcess 不能 pipe stdin，票 02 Q2）
 * - NDJSON stdio + zod 校验（ADR-0015）；版本握手；杀 agent = child.kill()（叶子进程）
 * - 四个桥方法在 main 实现（kb.search / memory.recall / mcp.call / asset.read）
 * - 崩溃退避 1/2/4/8/16/30s，5 分钟 5 次即停；中断轮不自动续跑、在飞桥请求不重放
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { effectiveNow, envelopeSchema, resolveModelConfig } from "@agri/domain";
import { a2mEvents, PROTOCOL_VERSION, type M2rEventMessage, type SessionInit, type SettingsDoc } from "@agri/domain";
import type { McpHost } from "./mcp-host.js";
import type { OfficialKb } from "./kb/official.js";
import type { UserArchive } from "./kb/user.js";
import type { SessionStore } from "./session-store.js";
import { buildSessionInit } from "./session-init.js";
import { createBridgeRouter, type BridgeRouter } from "./bridge-router.js";
import * as assets from "./assets.js";

export interface AgentHostCallbacks {
  /** 转发给渲染层的事件。 */
  sendToRenderer(evt: M2rEventMessage): void;
  /** agent 状态变化（starting/ready/restarting/failed）。 */
  onAgentStatus(status: "starting" | "ready" | "restarting" | "failed", message?: string): void;
}

const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000];


export class AgentHost {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pendingCmds = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private reqId = 1;
  private ready = false;
  private starting = false;
  private stopped = false;
  private failTimes: number[] = [];
  private openSessions = new Set<string>();
  private opening = new Map<string, Promise<void>>();
  private submitting = new Set<string>();
  private replacements = new Map<string, { previous: string; next: string }>();
  /** 设置变更时正在流式生成、需在本轮结束后重开的会话。 */
  private pendingReopen = new Set<string>();
  private bridge: BridgeRouter;

  constructor(
    private agentEntryPath: string,
    private store: SessionStore,
    private mcp: McpHost,
    private officialKb: OfficialKb,
    private userArchive: UserArchive,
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
  }

  start(): void {
    this.stopped = false;
    this.spawnChild();
  }

  private spawnChild(): void {
    if (this.stopped) return;
    this.starting = true;
    this.ready = false;
    this.callbacks.onAgentStatus("starting");
    const child = spawn(process.execPath, [this.agentEntryPath], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    }) as ChildProcessWithoutNullStreams;
    this.child = child;

    const rl = createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      if (this.child === child) this.handleLine(line);
    });
    // EPIPE 防崩：agent 退出后残留写入会异步发 error（与 harness/mcp.ts 同一坑）
    child.stdin.on("error", () => {
      /* 退出竞态：exit 处理器已负责收尾 */
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      // agent stderr 落日志（不丢，便于崩溃排查；票 02 fog 的日志落 logs/ 子目录）
      appendAgentLog(chunk);
    });

    child.on("exit", (code, signal) => {
      appendAgentLog(`[exit] agent 子进程退出 code=${String(code)} signal=${String(signal)} stopped=${String(this.stopped)}\n`);
      const unexpected = !this.stopped;
      this.child = null;
      this.ready = false;
      for (const [, w] of this.pendingCmds) {
        clearTimeout(w.timer);
        w.reject(new Error("agent 进程退出"));
      }
      this.pendingCmds.clear();
      if (!unexpected) return;
      this.failTimes.push(Date.now());
      this.failTimes = this.failTimes.filter((t) => Date.now() - t < 5 * 60_000);
      for (const sessionId of this.openSessions) {
        this.bridge.forgetSession(sessionId);
        if (this.store.getStatus(sessionId) !== "streaming") continue;
        this.markInterrupted(sessionId);
        this.store.setStatus(sessionId, "error");
        this.callbacks.sendToRenderer({ type: "session.status", sessionId, status: "error", errorMessage: "诊断服务退出，本轮已中断" });
      }
      this.openSessions.clear();
      this.pendingReopen.clear();
      this.replacements.clear();
      if (this.failTimes.length >= 5) {
        this.stopped = true;
        this.callbacks.onAgentStatus("failed", "诊断服务无法启动：5 分钟内 5 次崩溃。请查看日志或重试。");
        return;
      }
      const delay = BACKOFF_MS[Math.min(this.failTimes.length - 1, BACKOFF_MS.length - 1)] ?? 30000;
      this.callbacks.onAgentStatus("restarting", `agent 进程退出（code=${code}），${delay / 1000}s 后重启`);
      setTimeout(() => {
        if (!this.stopped) this.spawnChild();
      }, delay);
    });

    // 握手超时 10s（票 03 §7）
    setTimeout(() => {
      if (!this.ready && this.child === child && !this.stopped) {
        child.kill();
      }
    }, 10_000).unref();
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let env: unknown;
    try {
      env = JSON.parse(trimmed);
    } catch {
      appendAgentLog(`[protocol] 非 JSON 行：${trimmed.slice(0, 200)}\n`);
      return;
    }
    const parsed = envelopeSchema.safeParse(env);
    if (!parsed.success) {
      appendAgentLog(`[protocol] 信封校验失败：${String(trimmed.slice(0, 200))}\n`);
      return;
    }
    const e = parsed.data;
    if (e.t === "evt") {
      this.handleEvent(e.evt as Record<string, unknown>);
      return;
    }
    if (e.t === "res") {
      const w = this.pendingCmds.get(e.id);
      if (w) {
        this.pendingCmds.delete(e.id);
        clearTimeout(w.timer);
        if (e.ok) w.resolve(e.result);
        else w.reject(new Error(e.error.message));
      }
      return;
    }
    if (e.t === "req") {
      // 子进程重启后桥请求编号从头分配，旧进程的设备读数等结果不能回给新进程。
      const caller = this.child;
      void this.bridge.route(e.cmd, e.params).then((res) => {
        if (this.child !== caller) return;
        if (res.ok) this.respond(e.id, { ok: true, result: res.result });
        else this.respond(e.id, { ok: false, error: res.error });
      });
      return;
    }
  }

  private handleEvent(evt: Record<string, unknown>): void {
    const kind = evt["type"] as string | undefined;
    if (kind === "ready") {
      const parsed = a2mEvents.ready.safeParse(evt);
      if (parsed.success && parsed.data.protocolVersion !== PROTOCOL_VERSION) {
        // 版本不一致 ⇒ 杀掉旧进程重启（同包同发，不一致只能是残留，票 03 §5）
        this.child?.kill();
        return;
      }
      this.ready = true;
      this.starting = false;
      this.callbacks.onAgentStatus("ready");
      void this.send("hello", {
        protocolVersion: PROTOCOL_VERSION,
        settings: {},
        mcpTools: this.mcp.toolDeclarations(),
      });
      return;
    }
    if (kind === "rows") {
      const parsed = a2mEvents.rows.safeParse(evt);
      if (!parsed.success) return;
      const { sessionId, transport } = parsed.data;
      if (transport.mode === "deltas") {
        const replacing = this.replacements.get(sessionId);
        if (replacing && transport.deltas.some(({ row }) => row.kind === "userInput" && row.turnId === replacing.next)) {
          this.store.persistRows(sessionId, transport.deltas, replacing.previous);
          this.replacements.delete(sessionId);
          this.callbacks.sendToRenderer({ type: "rows", sessionId, transport: { mode: "snapshot", rows: this.store.rows(sessionId) } });
          return;
        }
        this.store.persistRows(sessionId, transport.deltas);
      }
      this.callbacks.sendToRenderer({ type: "rows", sessionId, transport });
      return;
    }
    if (kind === "session.status") {
      const parsed = a2mEvents["session.status"].safeParse(evt);
      if (!parsed.success) return;
      this.store.setStatus(parsed.data.sessionId, parsed.data.status);
      this.callbacks.sendToRenderer({ type: "session.status", ...parsed.data });
      if (parsed.data.status !== "streaming" && this.pendingReopen.delete(parsed.data.sessionId)) {
        void this.refreshSessions([parsed.data.sessionId]);
      }
      return;
    }
    if (kind === "usage") {
      const parsed = a2mEvents.usage.safeParse(evt);
      if (!parsed.success) return;
      const { sessionId, turnId, usage, modelId, contextWindow } = parsed.data;
      this.store.persistUsage(sessionId, turnId, { ...usage, modelId, contextWindow });
      this.callbacks.sendToRenderer({ type: "usage", ...parsed.data });
      return;
    }
    if (kind === "log") {
      appendAgentLog(`[${String(evt["level"] ?? "info")}] ${String(evt["message"] ?? "")}\n`);
      return;
    }
  }


  private respond(id: number, res: { ok: boolean; result?: unknown; error?: { code: string; message: string } }): void {
    void this.write({ t: "res", id, ok: res.ok, ...(res.ok ? { result: res.result } : { error: res.error ?? { code: "internal", message: "internal" } }) });
  }

  private async write(env: unknown): Promise<void> {
    const child = this.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      child.stdin.write(JSON.stringify(env) + "\n", () => resolve());
    });
  }

  private async send(cmd: string, params: unknown, opts: { ack?: boolean } = {}): Promise<unknown> {
    const id = this.reqId++;
    const env = { t: "req", id, cmd, params };
    if (!opts.ack) {
      await this.write(env);
      return undefined;
    }
    if (!this.child) throw new Error("诊断服务进程未运行");
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const timer = setTimeout(() => {
      this.pendingCmds.delete(id);
      reject(new Error(`agent 命令超时：${cmd}`));
    }, 15_000);
    this.pendingCmds.set(id, { resolve, reject, timer });
    void this.write(env).catch((err: unknown) => {
      const w = this.pendingCmds.get(id);
      if (w) {
        this.pendingCmds.delete(id);
        clearTimeout(w.timer);
        w.reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
    return promise;
  }

  // ---------------------------------------------------------------------------
  // 会话命令
  // ---------------------------------------------------------------------------

  /** 只回看历史时读取本地记录和设备状态，不为每个浏览过的会话分配 agent 运行时。 */
  async viewSession(sessionId: string) {
    if (!this.openSessions.has(sessionId)) await this.ensureDevices(sessionId);
    const rows = this.store.rows(sessionId);
    if (this.openSessions.has(sessionId)) return rows;
    // 兼容旧版关闭时已回到 idle，但有工具或文本行没有收到结束事件的会话。
    if (this.store.getStatus(sessionId) === "streaming") this.store.setStatus(sessionId, "idle");
    const unfinished = rows.some((row) =>
      (row.kind === "toolCall" && row.status === "running") ||
      ((row.kind === "reasoning" || row.kind === "assistantText") && row.status === "streaming"),
    );
    return unfinished ? this.store.markInterrupted(sessionId) : rows;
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
    if (this.store.getStatus(sessionId) === "streaming") {
      this.markInterrupted(sessionId);
      this.store.setStatus(sessionId, "idle");
    }
    const init = await this.buildInit(sessionId);
    this.bridge.rememberSessionPack(sessionId, init.cropPack);
    try {
      await this.send("session.open", { init }, { ack: true });
      this.openSessions.add(sessionId);
    } catch (err) {
      this.bridge.forgetSession(sessionId);
      throw err;
    }
  }

  /**
   * 工作区设备配置变更后，重开该工作区已打开且空闲的会话（票 43：工具在会话启动时注册，设备变了要重新装配；
   * 正在生成的会话等本轮结束后自动重开）。
   */
  async refreshWorkspaceSessions(workspaceId: string): Promise<void> {
    await this.refreshSessions(this.store.workspaceSessionIds(workspaceId));
  }

  /** 全局设置（如记忆开关）变更后，重开所有已打开且空闲的会话；正在生成的会话等本轮结束后自动重开。 */
  async refreshOpenSessions(): Promise<void> {
    await this.refreshSessions(this.openSessions);
  }

  private async refreshSessions(ids: Iterable<string>): Promise<void> {
    // 先取快照：重开会话会从 openSessions 删除再加入，直接迭代 Set 可能重复访问
    for (const sid of Array.from(ids)) {
      if (!this.openSessions.has(sid)) continue;
      if (this.store.getStatus(sid) === "streaming" || this.submitting.has(sid)) {
        this.pendingReopen.add(sid);
        continue;
      }
      this.pendingReopen.delete(sid);
      await this.closeSession(sid).catch(() => undefined);
      await this.openSession(sid).catch(() => undefined);
    }
  }

  private async ensureDevices(sessionId: string): Promise<void> {
    const workspaceId = this.store.workspaceIdOf(sessionId);
    // 最多等 3 秒：虚拟设备秒连；真设备慢/坏时按未就绪处理（不注册工具），不阻塞打开会话
    if (workspaceId) await this.mcp.ensureWorkspaceDevices(workspaceId, { waitMs: 3000 }).catch(() => undefined);
  }

  private async buildInit(sessionId: string): Promise<SessionInit> {
    await this.ensureDevices(sessionId);
    return buildSessionInit({ store: this.store, mcp: this.mcp, getSettings: this.getSettings, now: this.now }, sessionId);
  }

  async closeSession(sessionId: string): Promise<void> {
    const opening = this.opening.get(sessionId);
    if (opening) await opening.catch(() => undefined);
    this.openSessions.delete(sessionId);
    this.pendingReopen.delete(sessionId);
    this.bridge.forgetSession(sessionId);
    if (!this.child) return;
    await this.send("session.close", { sessionId }, { ack: true });
  }

  async prompt(
    sessionId: string,
    params: { turnId: string; text: string; assetIds: string[]; assetMeta: Array<Record<string, unknown>> },
    replaceFromTurn?: string,
  ): Promise<void> {
    if (!this.ready) throw new Error("诊断服务尚未就绪，请稍候");
    if (this.submitting.has(sessionId)) throw new Error("消息正在发送");
    this.submitting.add(sessionId);
    try {
      if (!replaceFromTurn) await this.openSession(sessionId);
      if (this.store.getStatus(sessionId) === "streaming") throw new Error("当前会话正在生成，请先停止或等待完成");
      const settings = this.getSettings();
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
        this.bridge.rememberSessionPack(sessionId, init.cropPack);
        await this.send("session.open", { init }, { ack: true });
        this.openSessions.add(sessionId);
      }
      await this.send("prompt", { sessionId, ...params, model, webSearch: settings.webSearch }, { ack: true });
    } catch (error) {
      if (this.replacements.delete(sessionId)) await this.closeSession(sessionId).catch(() => undefined);
      throw error;
    } finally {
      this.submitting.delete(sessionId);
      if (this.pendingReopen.has(sessionId) && this.store.getStatus(sessionId) !== "streaming") {
        void this.refreshSessions([sessionId]);
      }
    }
  }

  async steer(sessionId: string, text: string): Promise<void> {
    await this.send("steer", { sessionId, text });
  }

  async abort(sessionId: string): Promise<void> {
    await this.send("abort", { sessionId });
  }

  async shutdown(): Promise<void> {
    this.stopped = true;
    await this.send("shutdown", {}).catch(() => undefined);
    const child = this.child;
    this.child = null;
    if (child) child.kill();
  }

  isReady(): boolean {
    return this.ready;
  }

  status(): "starting" | "ready" | "restarting" | "failed" {
    if (this.ready) return "ready";
    if (this.stopped && this.failTimes.length >= 5) return "failed";
    return this.starting ? "starting" : "restarting";
  }

  /** 中断归一化 + 推送快照（归一化逻辑住 SessionStore）。 */
  markInterrupted(sessionId: string): void {
    const rows = this.store.markInterrupted(sessionId);
    this.callbacks.sendToRenderer({ type: "rows", sessionId, transport: { mode: "snapshot", rows } });
  }
}

function appendAgentLog(chunk: string): void {
  // v1：日志落 userData/logs/agent.log（票 03 fog 的「日志落哪个子目录」定案）
  try {
    const logPath = (globalThis as { __agriLogPath?: string }).__agriLogPath;
    if (!logPath) return;
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(logPath, `[${new Date().toISOString()}] ${chunk.endsWith("\n") ? chunk : chunk + "\n"}`, "utf8");
  } catch {
    /* 日志失败不抛 */
  }
}

export function setAgentLogPath(p: string): void {
  (globalThis as { __agriLogPath?: string }).__agriLogPath = p;
}
