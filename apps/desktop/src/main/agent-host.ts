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
import { envelopeSchema } from "@agri/domain";
import {
  a2mBridgeCommands,
  a2mEvents,
  KB_CROPS,
  kbSearchParamsSchema,
  kbSearchResultSchema,
  PROTOCOL_VERSION,
  type KbCrop,
  type KbLayer,
  type KbSearchParams,
  type KbSearchResult,
  type M2rEventMessage,
  type PackInfo,
  type SessionInit,
} from "@agri/domain";
import type { McpHost } from "./mcp-host.js";
import type { OfficialKb } from "./kb/official.js";
import type { UserArchive } from "./kb/user.js";
import type { SessionStore } from "./session-store.js";
import * as assets from "./assets.js";

export interface AgentHostCallbacks {
  /** 转发给渲染层的事件。 */
  sendToRenderer(evt: M2rEventMessage): void;
  /** agent 状态变化（starting/ready/restarting/failed）。 */
  onAgentStatus(status: "starting" | "ready" | "restarting" | "failed", message?: string): void;
}

const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000];

/**
 * 官方库检索请求形状：与 apps/desktop/src/main/kb/official.ts 的 OfficialKbSearchParams 对齐
 * （结构上同构：library/query/limit/crop/layer/entityId/activeIngredient/registrationNumber/foodCategory）。
 * 不直接 import loader 的类型，避免 bridge 契约反向依赖具体加载器实现。
 */
export interface OfficialKbSearchRequest {
  library: "shared" | "pack";
  query: string;
  limit?: number;
  /** pack 查询必填：来自当前会话作物包，忽略 agent 传入的 crop。 */
  crop?: KbCrop;
  layer?: KbLayer;
  entityId?: string;
  activeIngredient?: string;
  registrationNumber?: string;
  foodCategory?: string;
}

const CROP_BY_NAME: Record<string, KbCrop> = {
  rice: "rice",
  "水稻": "rice",
  wheat: "wheat",
  "小麦": "wheat",
  maize: "maize",
  "玉米": "maize",
};

/** 从当前会话作物包解析官方库作物分区：优先 knowledgePointer，其次按 crop 名称/代码映射。 */
export function resolvePackCrop(pack: Pick<PackInfo, "crop" | "knowledgePointer">): KbCrop | null {
  const pointer = pack.knowledgePointer;
  if (typeof pointer === "string" && (KB_CROPS as readonly string[]).includes(pointer)) return pointer as KbCrop;
  const raw = pack.crop.trim();
  return CROP_BY_NAME[raw] ?? CROP_BY_NAME[raw.toLowerCase()] ?? null;
}

/**
 * 官方库检索路由（agent-host 桥与测试共用的纯函数）：
 * - 每次调用再过一遍 kbSearchParamsSchema（strict）：桥入口已校验，这里保证任何调用点都剥不掉/混不进未知键；
 * - 第三方包只能 user-archive；
 * - pack 查询强制使用当前会话作物包限定的 crop，忽略 agent 传入的 crop（不能跨作物）；
 * - shared 跨作物，不传 crop；
 * - layer 与结构化键原样透传。
 */
export function buildOfficialKbSearchRequest(
  p: KbSearchParams,
  pack: Pick<PackInfo, "official" | "crop" | "knowledgePointer">,
): OfficialKbSearchRequest {
  const parsed = kbSearchParamsSchema.parse(p);
  if (parsed.library === "user-archive") throw new Error("user-archive 不走官方知识库");
  if (!pack.official) throw new Error("第三方技能包只能检索本地知识库（user-archive）");
  const base: OfficialKbSearchRequest = {
    library: parsed.library,
    query: parsed.query,
    ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
    ...(parsed.layer ? { layer: parsed.layer } : {}),
    ...(parsed.entityId ? { entityId: parsed.entityId } : {}),
    ...(parsed.activeIngredient ? { activeIngredient: parsed.activeIngredient } : {}),
    ...(parsed.registrationNumber ? { registrationNumber: parsed.registrationNumber } : {}),
    ...(parsed.foodCategory ? { foodCategory: parsed.foodCategory } : {}),
  };
  if (parsed.library === "shared") return base;
  const crop = resolvePackCrop(pack);
  if (!crop) throw new Error(`当前会话技能包未绑定官方作物分区（crop=${pack.crop}）`);
  return { ...base, crop };
}

/** 防御性过滤：loader 若返回了其他作物分区的结果，pack 查询只保留当前会话作物（无 crop 字段的结果保留）。 */
export function filterPackResultsByCrop(results: KbSearchResult[], crop: KbCrop): KbSearchResult[] {
  return results.filter((r) => !r.crop || r.crop === crop);
}

/**
 * 执行一次 kb.search（桥接与测试共用的纯函数，I/O 由调用方注入）：
 * - user-archive：只查本地资料库，忽略 crop/layer/结构化键；无 query 时返回空集合（不伪造命中）；
 * - shared/pack：必须提供当前会话 pack（否则报错）；pack 由 buildOfficialKbSearchRequest 强制限定作物；
 * - 官方结果逐条过 kbSearchResultSchema（保留 ref/versionDate/crop/layer），pack 再做作物兜底过滤。
 */
export function executeKbSearch(
  p: KbSearchParams & { sessionId?: string },
  pack: Pick<PackInfo, "official" | "crop" | "knowledgePointer"> | null,
  officialKb: Pick<OfficialKb, "search">,
  userArchive: Pick<UserArchive, "search">,
): KbSearchResult[] {
  // 桥入口的 a2mBridgeCommands["kb.search"] 已连带 sessionId 一起严格校验；这里剥掉 sessionId 后再过共用 schema，
  // 未知键仍会被 strict 拒绝。
  const { sessionId: _sessionId, ...searchParams } = p;
  const parsed = kbSearchParamsSchema.parse(searchParams);
  if (parsed.library === "user-archive") {
    return userArchive.search(parsed.query.trim(), parsed.limit ?? 5).map((r) => ({
      id: r.id,
      title: r.title,
      snippet: r.snippet,
      library: "user-archive" as const,
      ref: `${r.ref}（本地文件）`,
    }));
  }
  if (!pack) throw new Error("会话未打开或不存在（无法确定当前作物技能包）");
  const request = buildOfficialKbSearchRequest(parsed, pack);
  const raw = officialKb.search(request);
  const valid = raw.flatMap((r) => {
    const checked = kbSearchResultSchema.safeParse(r);
    return checked.success ? [checked.data] : [];
  });
  return request.library === "pack" && request.crop ? filterPackResultsByCrop(valid, request.crop) : valid;
}

export class AgentHost {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pendingBridges = new Map<number, (v: unknown) => void>();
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
  private sessionPacks = new Map<string, PackInfo>();
  private nextReqId = 100000; // 桥请求 id 空间与命令 id 分开

  constructor(
    private agentEntryPath: string,
    private store: SessionStore,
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
      appendAgentLog(chunk);
    });

    child.on("exit", (code, signal) => {
      appendAgentLog(`[exit] agent 子进程退出 code=${String(code)} signal=${String(signal)} stopped=${String(this.stopped)}\n`);
      const unexpected = !this.stopped;
      this.child = null;
      this.ready = false;
      // 在飞桥请求随连接一起丢：不与新进程重放（票 03 §7）
      for (const [, resolve] of this.pendingBridges) resolve({ __bridgeLost: true });
      this.pendingBridges.clear();
      for (const [, w] of this.pendingCmds) {
        clearTimeout(w.timer);
        w.reject(new Error("agent 进程退出"));
      }
      this.pendingCmds.clear();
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
        this.store.setStatus(sessionId, "error");
        this.callbacks.sendToRenderer({ type: "session.status", sessionId, status: "error", errorMessage: "agent 进程崩溃，本轮已中断" });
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
      // agent → main 的桥请求
      this.handleBridge(e.id, e.cmd, e.params).catch((err) => {
        this.respond(e.id, { ok: false, error: { code: "internal", message: err instanceof Error ? err.message : String(err) } });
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
        this.store.persistRows(sessionId, transport.deltas);
        this.callbacks.sendToRenderer({ type: "rows", sessionId, transport });
      } else {
        this.callbacks.sendToRenderer({ type: "rows", sessionId, transport });
      }
      return;
    }
    if (kind === "session.status") {
      const parsed = a2mEvents["session.status"].safeParse(evt);
      if (!parsed.success) return;
      this.store.setStatus(parsed.data.sessionId, parsed.data.status);
      this.callbacks.sendToRenderer({ type: "session.status", ...parsed.data });
      return;
    }
    if (kind === "usage") {
      const parsed = a2mEvents.usage.safeParse(evt);
      if (!parsed.success) return;
      this.store.persistUsage(parsed.data.sessionId, parsed.data.turnId, parsed.data.usage);
      this.callbacks.sendToRenderer({ type: "usage", ...parsed.data });
      return;
    }
    if (kind === "log") {
      appendAgentLog(`[${String(evt["level"] ?? "info")}] ${String(evt["message"] ?? "")}\n`);
      return;
    }
  }

  private packForSession(sessionId: string): PackInfo | null {
    const cached = this.sessionPacks.get(sessionId);
    if (cached) return cached;
    try {
      const init = this.store.init(sessionId);
      this.sessionPacks.set(sessionId, init.cropPack);
      return init.cropPack;
    } catch {
      return null;
    }
  }

  /** agent → main 桥（四个数据操作，票 03 §3）。 */
  private async handleBridge(id: number, cmd: string, params: unknown): Promise<void> {
    if (cmd === "kb.search") {
      const p = a2mBridgeCommands["kb.search"].parse(params);
      const pack = p.library === "user-archive" ? null : this.packForSession(p.sessionId);
      if (p.library !== "user-archive" && !pack) throw new Error(`会话未打开或不存在：${p.sessionId}`);
      const results = executeKbSearch(p, pack, this.officialKb, this.userArchive);
      this.respond(id, { ok: true, result: results });
      return;
    }
    if (cmd === "memory.recall") {
      const p = a2mBridgeCommands["memory.recall"].parse(params);
      this.respond(id, { ok: true, result: this.store.recallMemory(p.sessionId, p.memoryId) });
      return;
    }
    if (cmd === "mcp.call") {
      const p = a2mBridgeCommands["mcp.call"].parse(params);
      // 设备工具按会话所属工作区解析（票 43：默认区没有设备）
      const result = await this.mcp.call(p.serverId, p.tool, p.args, { workspaceId: this.store.workspaceIdOf(p.sessionId) });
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

  async openSession(sessionId: string): Promise<void> {
    // 幂等：已在 agent 中打开的会话只是切换视图，绝不重开运行时、不归一化中断在飞轮次
    if (this.openSessions.has(sessionId)) return;
    this.openSessions.add(sessionId);
    // 首次打开：先归一化进程重启/崩溃遗留的中断行，再重建 init 与运行时
    this.markInterrupted(sessionId);
    if (this.store.getStatus(sessionId) === "streaming") this.store.setStatus(sessionId, "idle");
    let init: SessionInit;
    try {
      init = await this.buildInit(sessionId);
    } catch (err) {
      this.openSessions.delete(sessionId);
      this.sessionPacks.delete(sessionId);
      throw err;
    }
    this.sessionPacks.set(sessionId, init.cropPack);
    try {
      await this.send("session.open", { init }, { ack: true });
    } catch (err) {
      this.openSessions.delete(sessionId);
      this.sessionPacks.delete(sessionId);
      throw err;
    }
  }

  /**
   * 工作区设备配置变更后，重开该工作区已打开且空闲的会话（票 43：工具在会话启动时注册，设备变了要重新装配；
   * 正在生成的会话跳过，等它自然重开）。
   */
  async refreshWorkspaceSessions(workspaceId: string): Promise<void> {
    for (const sid of this.store.workspaceSessionIds(workspaceId)) {
      if (!this.openSessions.has(sid)) continue;
      if (this.store.getStatus(sid) === "streaming") continue;
      await this.closeSession(sid).catch(() => undefined);
      await this.openSession(sid).catch(() => undefined);
    }
  }

  /** 构建 session.open 载荷：先按会话所属工作区解析设备（票 43：配了才连接、连接成功才注册工具），再取 init。 */
  private async buildInit(sessionId: string): Promise<SessionInit> {
    const workspaceId = this.store.workspaceIdOf(sessionId);
    // 最多等 3 秒：虚拟设备秒连；真设备慢/坏时按未就绪处理（不注册工具），不阻塞打开会话
    if (workspaceId) await this.mcp.ensureWorkspaceDevices(workspaceId, { waitMs: 3000 }).catch(() => undefined);
    return this.store.init(sessionId);
  }

  private async reopenSession(sessionId: string): Promise<void> {
    let init: SessionInit;
    try {
      init = await this.buildInit(sessionId);
    } catch {
      this.openSessions.delete(sessionId);
      this.sessionPacks.delete(sessionId);
      return;
    }
    this.sessionPacks.set(sessionId, init.cropPack);
    await this.send("session.open", { init });
  }

  async closeSession(sessionId: string): Promise<void> {
    this.openSessions.delete(sessionId);
    this.sessionPacks.delete(sessionId);
    if (!this.child) return;
    await this.send("session.close", { sessionId }, { ack: true });
  }

  async prompt(sessionId: string, params: { turnId: string; text: string; assetIds: string[]; assetMeta: Array<Record<string, unknown>> }): Promise<void> {
    await this.send("prompt", { sessionId, ...params }, { ack: true });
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
