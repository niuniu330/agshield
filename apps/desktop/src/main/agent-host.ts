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
import { z } from "zod";
import { envelopeSchema } from "@agri/domain";
import {
  a2mBridgeCommands,
  a2mEvents,
  m2aCommands,
  PROTOCOL_VERSION,
  type SessionInit,
  type KbSearchResult,
  type RowDelta,
} from "@agri/domain";
import type { Db } from "./db.js";
import type { McpHost } from "./mcp-host.js";
import type { OfficialKb } from "./kb/official.js";
import type { UserArchive } from "./kb/user.js";
import * as assets from "./assets.js";
import type { PackDetectorMeta, DetectorClassMapping } from "@agri/domain";

export interface AgentHostCallbacks {
  /** 转发给渲染层的事件。 */
  sendToRenderer(evt: Record<string, unknown>): void;
  persistRows(sessionId: string, deltas: RowDelta[]): void;
  persistUsage(sessionId: string, turnId: string, usage: { promptTokens: number; completionTokens: number }, model: string): void;
  setSessionStatus(sessionId: string, status: "idle" | "streaming" | "error", errorMessage?: string): void;
  /** 取会话上下文（桥与重启重开用）。 */
  sessionContext(sessionId: string): { workspaceId: string | null; crop: string; detector: PackDetectorMeta | null; mapping: DetectorClassMapping[]; model: string } | undefined;
  /** agent 状态变化（starting/ready/restarting/failed）。 */
  onAgentStatus(status: "starting" | "ready" | "restarting" | "failed", message?: string): void;
}

const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000];

export class AgentHost {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pendingBridges = new Map<number, (v: unknown) => void>();
  private reqId = 1;
  private ready = false;
  private starting = false;
  private stopped = false;
  private failTimes: number[] = [];
  private openSessions = new Set<string>();
  private nextReqId = 100000; // 桥请求 id 空间与命令 id 分开

  constructor(
    private agentEntryPath: string,
    private db: Db,
    private mcp: McpHost,
    private officialKb: OfficialKb,
    private userArchive: UserArchive,
    private callbacks: AgentHostCallbacks,
  ) {}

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
    rl.on("line", (line) => this.handleLine(line));
    // EPIPE 防崩：agent 退出后残留写入会异步发 error（与 harness/mcp.ts 同一坑）
    child.stdin.on("error", () => {
      /* 退出竞态：exit 处理器已负责收尾 */
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      // agent stderr 落日志（不丢，便于崩溃排查；票 02 fog 的日志落 logs/ 子目录）
      appendAgentLog(this.db, chunk);
    });

    child.on("exit", (code) => {
      const unexpected = !this.stopped;
      this.child = null;
      this.ready = false;
      // 在飞桥请求随连接一起丢：不与新进程重放（票 03 §7）
      for (const [, resolve] of this.pendingBridges) resolve({ __bridgeLost: true });
      this.pendingBridges.clear();
      if (!unexpected) return;
      this.failTimes.push(Date.now());
      this.failTimes = this.failTimes.filter((t) => Date.now() - t < 5 * 60_000);
      if (this.failTimes.length >= 5) {
        this.stopped = true;
        this.callbacks.onAgentStatus("failed", "诊断服务无法启动：5 分钟内 5 次崩溃。请查看日志或重试。");
        return;
      }
      const delay = BACKOFF_MS[Math.min(this.failTimes.length - 1, BACKOFF_MS.length - 1)] ?? 30000;
      this.callbacks.onAgentStatus("restarting", `agent 进程退出（code=${code}），${delay / 1000}s 后重启`);
      // 中断当前所有打开会话的进行中轮
      for (const sessionId of this.openSessions) {
        this.markInterrupted(sessionId);
        this.callbacks.setSessionStatus(sessionId, "error", "agent 进程崩溃，本轮已中断");
      }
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
      appendAgentLog(this.db, `[protocol] 非 JSON 行：${trimmed.slice(0, 200)}\n`);
      return;
    }
    const parsed = envelopeSchema.safeParse(env);
    if (!parsed.success) {
      appendAgentLog(this.db, `[protocol] 信封校验失败：${String(trimmed.slice(0, 200))}\n`);
      return;
    }
    const e = parsed.data;
    if (e.t === "evt") {
      this.handleEvent(e.evt as Record<string, unknown>);
      return;
    }
    if (e.t === "req") {
      // agent → main 的桥请求
      this.handleBridge(e.id, e.cmd, e.params).catch((err) => {
        this.respond(e.id, { ok: false, error: { code: "internal", message: err instanceof Error ? err.message : String(err) } });
      });
      return;
    }
    // res（agent 对 main 命令的响应）：当前命令面均 fire-and-forget，忽略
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
      // 重启后重推打开的会话
      for (const sessionId of this.openSessions) {
        void this.reopenSession(sessionId);
      }
      return;
    }
    if (kind === "rows") {
      const parsed = a2mEvents.rows.safeParse(evt);
      if (!parsed.success) return;
      const { sessionId, transport } = parsed.data;
      if (transport.mode === "deltas") {
        this.callbacks.persistRows(sessionId, transport.deltas);
        this.callbacks.sendToRenderer({ type: "rows", sessionId, transport });
      } else {
        this.callbacks.sendToRenderer({ type: "rows", sessionId, transport });
      }
      return;
    }
    if (kind === "session.status") {
      const parsed = a2mEvents["session.status"].safeParse(evt);
      if (!parsed.success) return;
      this.callbacks.setSessionStatus(parsed.data.sessionId, parsed.data.status, parsed.data.errorMessage);
      this.callbacks.sendToRenderer({ type: "session.status", ...parsed.data });
      return;
    }
    if (kind === "usage") {
      const parsed = a2mEvents.usage.safeParse(evt);
      if (!parsed.success) return;
      const ctx = this.callbacks.sessionContext(parsed.data.sessionId);
      this.callbacks.persistUsage(parsed.data.sessionId, parsed.data.turnId, parsed.data.usage, ctx?.model ?? "?");
      this.callbacks.sendToRenderer({ type: "usage", ...parsed.data, contextWindow: parsed.data.contextWindow });
      return;
    }
    if (kind === "tool.confirm") {
      const parsed = a2mEvents["tool.confirm"].safeParse(evt);
      if (!parsed.success) return;
      this.callbacks.sendToRenderer({ type: "tool.confirm", ...parsed.data });
      return;
    }
    if (kind === "log") {
      appendAgentLog(this.db, `[${String(evt["level"] ?? "info")}] ${String(evt["message"] ?? "")}\n`);
      return;
    }
  }

  /** agent → main 桥（四个数据操作，票 03 §3）。 */
  private async handleBridge(id: number, cmd: string, params: unknown): Promise<void> {
    if (cmd === "kb.search") {
      const p = a2mBridgeCommands["kb.search"].parse(params);
      let results: KbSearchResult[] = [];
      if (p.library === "user-archive") {
        results = this.userArchive.search(p.query, p.limit ?? 5).map((r) => ({
          id: r.id,
          title: r.title,
          snippet: r.snippet,
          library: "user-archive",
          ref: `${r.ref}（本地文件）`,
        }));
      } else {
        results = this.officialKb.search({ library: p.library, query: p.query, limit: p.limit ?? 5 });
      }
      this.respond(id, { ok: true, result: results });
      return;
    }
    if (cmd === "memory.recall") {
      const p = a2mBridgeCommands["memory.recall"].parse(params);
      const ctx = this.callbacks.sessionContext(p.sessionId);
      const row = this.db.raw
        .prepare("SELECT title, brief, body, created_at, workspace_id FROM memory WHERE id = ?")
        .get(p.memoryId) as { title: string; brief: string; body: string; created_at: number; workspace_id: string | null } | undefined;
      if (!row) {
        this.respond(id, { ok: true, result: null });
        return;
      }
      // 记忆按工作区隔离：agent 只能取当前工作区的记忆（ADR-0021）
      if (ctx?.workspaceId && row.workspace_id !== ctx.workspaceId) {
        this.respond(id, { ok: true, result: null });
        return;
      }
      this.respond(id, { ok: true, result: { title: row.title, brief: row.brief, body: JSON.parse(row.body) as unknown, createdAt: row.created_at } });
      return;
    }
    if (cmd === "mcp.call") {
      const p = a2mBridgeCommands["mcp.call"].parse(params);
      const ctx = this.callbacks.sessionContext(p.sessionId);
      const result = await this.mcp.call(p.serverId, p.tool, p.args, ctx?.detector ?? null, ctx?.mapping ?? []);
      this.respond(id, { ok: true, result });
      return;
    }
    if (cmd === "asset.read") {
      const p = a2mBridgeCommands["asset.read"].parse(params);
      const img = assets.llmImage(p.assetId);
      this.respond(id, { ok: true, result: img });
      return;
    }
    this.respond(id, { ok: false, error: { code: "unknown_cmd", message: `未知桥命令 ${cmd}` } });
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

  private async send(cmd: string, params: unknown): Promise<void> {
    await this.write({ t: "req", id: this.reqId++, cmd, params });
  }

  // ---------------------------------------------------------------------------
  // 会话命令
  // ---------------------------------------------------------------------------

  async openSession(init: SessionInit): Promise<void> {
    this.openSessions.add(init.sessionId);
    // 中断残留归一化（重启/重开后不自动续跑）
    this.markInterrupted(init.sessionId);
    await this.send("session.open", { init });
  }

  private async reopenSession(sessionId: string): Promise<void> {
    const init = this.buildReinit(sessionId);
    if (!init) {
      this.openSessions.delete(sessionId);
      return;
    }
    await this.send("session.open", { init });
  }

  /** 重启后重建 init 由 handlers 提供（这里通过回调取回持久化上下文）。 */
  rebuildInitProvider: ((sessionId: string) => SessionInit | null) | null = null;

  private buildReinit(sessionId: string): SessionInit | null {
    return this.rebuildInitProvider?.(sessionId) ?? null;
  }

  async closeSession(sessionId: string): Promise<void> {
    this.openSessions.delete(sessionId);
    await this.send("session.close", { sessionId });
  }

  async prompt(sessionId: string, params: { turnId: string; text: string; assetIds: string[]; assetMeta: Array<Record<string, unknown>>; detectionHints: Array<{ assetId: string; text: string }> }): Promise<void> {
    await this.send("prompt", { sessionId, ...params });
  }

  async steer(sessionId: string, text: string): Promise<void> {
    await this.send("steer", { sessionId, text });
  }

  async abort(sessionId: string): Promise<void> {
    await this.send("abort", { sessionId });
  }

  async confirmDecision(sessionId: string, toolCallId: string, approved: boolean): Promise<void> {
    await this.send("tool.confirmDecision", { sessionId, toolCallId, approved });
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

  /** 中断归一化：running 行 → interrupted；streaming 文本 → interrupted（票 24）。 */
  markInterrupted(sessionId: string): void {
    const rows = this.db.raw
      .prepare("SELECT row_id, kind, payload FROM session_row WHERE session_id = ?")
      .all(sessionId) as Array<{ row_id: number; kind: string; payload: string }>;
    const update = this.db.raw.prepare("UPDATE session_row SET payload = ? WHERE session_id = ? AND row_id = ?");
    for (const r of rows) {
      try {
        const payload = JSON.parse(r.payload) as Record<string, unknown>;
        let changed = false;
        if (r.kind === "toolCall" && payload["status"] === "running") {
          payload["status"] = "interrupted";
          if (!payload["output"]) payload["output"] = "（结果随进程中断丢失）";
          changed = true;
        } else if (r.kind === "assistantText" && payload["status"] === "streaming") {
          payload["status"] = "interrupted";
          changed = true;
        } else if (r.kind === "reasoning" && payload["status"] === "streaming") {
          payload["status"] = "done";
          changed = true;
        } else if (r.kind === "consultation" && (payload["state"] as Record<string, unknown> | undefined)?.["status"] === "running") {
          payload["state"] = { ...(payload["state"] as Record<string, unknown>), status: "failed" };
          changed = true;
        }
        if (changed) update.run(JSON.stringify(payload), sessionId, r.row_id);
      } catch {
        // 坏行忽略
      }
    }
    this.callbacks.sendToRenderer({ type: "rows", sessionId, transport: { mode: "snapshot", rows: loadRows(this.db, sessionId) } });
  }
}

/** 读会话全部行（按 row_id 序）。 */
export function loadRows(db: Db, sessionId: string): import("@agri/domain").ConversationRow[] {
  const rows = db.raw
    .prepare("SELECT payload FROM session_row WHERE session_id = ? ORDER BY row_id ASC")
    .all(sessionId) as Array<{ payload: string }>;
  return rows.map((r) => JSON.parse(r.payload) as import("@agri/domain").ConversationRow);
}

const logSchema = z.string();

function appendAgentLog(db: Db, chunk: string): void {
  // v1：日志落 userData/logs/agent.log（票 03 fog 的「日志落哪个子目录」定案）
  void db;
  void logSchema;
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
