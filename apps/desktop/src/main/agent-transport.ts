/**
 * agent 子进程 transport（票 03）：只负责 spawn / NDJSON 分帧 / 握手 / 命令回执 / 退避重启。
 * 会话状态与生命周期在 session-lifecycle module；本 module 通过 callbacks 转发事件与退出。
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { a2mEvents, envelopeSchema, PROTOCOL_VERSION } from "@agri/domain";
import { appendAgentLog } from "./agent-log.js";
import type { BridgeResponse } from "./bridge-router.js";

export interface AgentTransportCallbacks {
  onStatus(status: "starting" | "ready" | "restarting" | "failed", message?: string): void;
  onEvent(evt: Record<string, unknown>): void;
  /** 意外退出后通知会话生命周期清理在开会话 / 中断流式行。 */
  onExit(): void;
}

export interface AgentTransportDeps {
  agentEntryPath: string;
  /** hello 命令载荷（协议版本、MCP 工具声明）。 */
  helloParams(): Record<string, unknown>;
  routeBridge(cmd: string, params: unknown): Promise<BridgeResponse>;
  callbacks: AgentTransportCallbacks;
}

const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000];

export class AgentTransport {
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

  constructor(private deps: AgentTransportDeps) {}

  start(): void {
    this.stopped = false;
    this.spawnChild();
  }

  private spawnChild(): void {
    if (this.stopped) return;
    this.starting = true;
    this.ready = false;
    this.deps.callbacks.onStatus("starting");
    const child = spawn(process.execPath, [this.deps.agentEntryPath], {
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
      this.deps.callbacks.onExit();
      this.failTimes.push(Date.now());
      this.failTimes = this.failTimes.filter((t) => Date.now() - t < 5 * 60_000);
      if (this.failTimes.length >= 5) {
        this.stopped = true;
        this.deps.callbacks.onStatus("failed", "诊断服务无法启动：5 分钟内 5 次崩溃。请查看日志或重试。");
        return;
      }
      const delay = BACKOFF_MS[Math.min(this.failTimes.length - 1, BACKOFF_MS.length - 1)] ?? 30000;
      this.deps.callbacks.onStatus("restarting", `agent 进程退出（code=${code}），${delay / 1000}s 后重启`);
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
      if ((e.evt as { type?: unknown }).type === "ready") {
        const ready = a2mEvents.ready.safeParse(e.evt);
        if (ready.success && ready.data.protocolVersion !== PROTOCOL_VERSION) {
          // 版本不一致 ⇒ 杀掉旧进程重启（同包同发，不一致只能是残留，票 03 §5）
          this.child?.kill();
          return;
        }
        this.ready = true;
        this.starting = false;
        this.deps.callbacks.onStatus("ready");
        void this.send("hello", this.deps.helloParams());
        return;
      }
      this.deps.callbacks.onEvent(e.evt as Record<string, unknown>);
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
      void this.deps.routeBridge(e.cmd, e.params).then((res) => {
        if (this.child !== caller) return;
        if (res.ok) this.respond(e.id, { ok: true, result: res.result });
        else this.respond(e.id, { ok: false, error: res.error });
      });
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

  async send(cmd: string, params: unknown, opts: { ack?: boolean } = {}): Promise<unknown> {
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
}
