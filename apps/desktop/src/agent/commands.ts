/**
 * agent 命令面实现（纯逻辑、无 stdio 副作用，便于单测覆盖）。
 * 约定：executeAgentCommand 返回即代表命令已被接受；抛出则代表拒绝。
 * 调用方（index.ts）必须为每个 req 发送恰好一个 res（成功或失败），禁止提前 return 吞掉回执。
 */
import { m2aCommands, type AssetReadResult, type KbSearchResult, type McpCallResult, type MemoryRecallResult, type RedlineCheckResult, type RowDelta, type SessionInit } from "@agri/domain";
import { createFauxStreamFn } from "@agri/harness";
import { SessionRuntime, type Bridge } from "./session.js";
import { smokeFauxScript } from "./smoke-script.js";

export interface AgentCommandDeps {
  /** 发送 agent → main 的桥请求信封（带 id，供 main 回 res 时对应）。 */
  sendBridgeRequest(id: number, cmd: string, params: Record<string, unknown>): void;
  sendEvent(e: Record<string, unknown>): void;
  fail(message: string): void;
}

const paramsSchemas = m2aCommands;

/** 投影保留每个事件，仅在跨进程传输前合并一帧内的同一行，保持追加顺序。 */
function batchRows(deltas: RowDelta[]): RowDelta[] {
  if (deltas.length < 2) return deltas;
  const batch = new Map<number, RowDelta>();
  for (const delta of deltas) {
    const id = delta.row.rowId;
    const first = batch.get(id);
    batch.set(id, first ? { op: first.op, row: delta.row } : delta);
  }
  return Array.from(batch.values());
}

export function createAgentCommandHandler(deps: AgentCommandDeps): {
  execute(cmd: string, params: unknown): Promise<unknown>;
  resolveBridge(id: number, payload: unknown): void;
  hasSession(sessionId: string): boolean;
} {
  let bridge: Bridge | null = null;
  const pendingBridge = new Map<number, (v: unknown) => void>();
  let bridgeReqId = 1;
  const sessions = new Map<string, SessionRuntime>();

  const bridgeCall = <T>(cmd: string, params: Record<string, unknown>): Promise<T> => {
    const id = bridgeReqId++;
    deps.sendBridgeRequest(id, cmd, params);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingBridge.delete(id);
        reject(new Error(`桥请求超时（${cmd}）`));
      }, 60_000);
      pendingBridge.set(id, (v) => {
        clearTimeout(timer);
        const res = v as { ok: boolean; result?: unknown; error?: { message: string } };
        if (res?.ok) resolve(res.result as T);
        else reject(new Error(res?.error?.message ?? "桥请求失败"));
      });
    });
  };

  /** 唯一的 Bridge 构造处：wire 命令名与返回类型集中在这里，调用方只看见 Bridge。 */
  const createBridge = (call: typeof bridgeCall): Bridge => ({
    kbSearch: (p) => call<KbSearchResult[]>("kb.search", { ...p }),
    redlineCheck: (p) => call<RedlineCheckResult>("redline.check", { ...p }),
    memoryRecall: (sessionId, memoryId) => call<MemoryRecallResult | null>("memory.recall", { sessionId, memoryId }),
    mcpCall: (sessionId, serverId, tool, args) => call<McpCallResult>("mcp.call", { sessionId, serverId, tool, args }),
    assetRead: (sessionId, assetId) => call<AssetReadResult | null>("asset.read", { sessionId, assetId }),
  });

  // hello 先于 session.open；bridge 未注入前调用直接抛错，避免每个会话复制一份闭包
  const requireBridge = (): Bridge => {
    if (!bridge) throw new Error("桥未就绪");
    return bridge;
  };
  const lazyBridge: Bridge = {
    kbSearch: (p) => requireBridge().kbSearch(p),
    redlineCheck: (p) => {
      const bridge = requireBridge();
      if (!bridge.redlineCheck) throw new Error("红线核对桥未就绪");
      return bridge.redlineCheck(p);
    },
    memoryRecall: (sessionId, memoryId) => requireBridge().memoryRecall(sessionId, memoryId),
    mcpCall: (sessionId, serverId, tool, args) => requireBridge().mcpCall(sessionId, serverId, tool, args),
    assetRead: (sessionId, assetId) => requireBridge().assetRead(sessionId, assetId),
  };

  async function openSession(init: SessionInit): Promise<void> {
    // 冒烟/演示模式（AGRI_FAUX_STREAM=1）：假 provider，零网络（ADR-0018）
    const streamFn = process.env.AGRI_FAUX_STREAM === "1" ? createFauxStreamFn(smokeFauxScript()) : undefined;
    const runtime = new SessionRuntime(
      init,
      lazyBridge,
      {
        sendRows: (sessionId, deltas) => deps.sendEvent({ type: "rows", sessionId, transport: { mode: "deltas", deltas: batchRows(deltas) } }),
        sendStatus: (sessionId, status, errorMessage) =>
          deps.sendEvent({ type: "session.status", sessionId, status, errorMessage }),
        sendUsage: (sessionId, turnId, usage, contextWindow, modelId) =>
          deps.sendEvent({ type: "usage", sessionId, turnId, usage, contextWindow, modelId }),
      },
      { streamFn },
    );
    // 幂等兜底：同 sessionId 已存在旧 runtime 先等它完全收尾再替换，避免两个循环并行写同一 turn
    const prev = sessions.get(init.sessionId);
    if (prev) await prev.close();
    sessions.set(init.sessionId, runtime);
  }

  async function execute(cmd: string, params: unknown): Promise<unknown> {
    switch (cmd) {
      case "hello": {
        paramsSchemas.hello.parse(params);
        bridge = createBridge(bridgeCall);
        return {};
      }
      case "session.open": {
        const p = paramsSchemas["session.open"].parse(params);
        await openSession(p.init);
        return {};
      }
      case "session.close": {
        const p = paramsSchemas["session.close"].parse(params);
        const runtime = sessions.get(p.sessionId);
        sessions.delete(p.sessionId);
        if (runtime) await runtime.close();
        return {};
      }
      case "prompt": {
        const p = paramsSchemas.prompt.parse(params);
        const session = sessions.get(p.sessionId);
        if (!session) throw new Error(`会话未打开：${p.sessionId}`);
        if (session.isRunning()) throw new Error("当前回合仍在生成，请稍候再发送");
        // 立即确认「已接收」，回合本身异步运行并通过 rows / session.status 事件推进
        void session
          .prompt({
            turnId: p.turnId,
            model: p.model,
            webSearch: p.webSearch,
            text: p.text,
            assetIds: p.assetIds,
            assetMeta: p.assetMeta as Array<Record<string, unknown>>,
          })
          .catch((err: unknown) => {
            deps.fail(`会话 ${p.sessionId} 回合未捕获异常：${err instanceof Error ? err.message : String(err)}`);
            deps.sendEvent({
              type: "session.status",
              sessionId: p.sessionId,
              status: "error",
              errorMessage: err instanceof Error ? err.message : String(err),
            });
          });
        return { accepted: true };
      }
      case "steer": {
        const p = paramsSchemas.steer.parse(params);
        sessions.get(p.sessionId)?.steer(p.text);
        return {};
      }
      case "abort": {
        const p = paramsSchemas.abort.parse(params);
        sessions.get(p.sessionId)?.abortRun();
        return {};
      }
      case "shutdown":
        process.exit(0);
        return {};
      default:
        throw new Error(`未知命令 ${cmd}`);
    }
  }

  return {
    execute,
    resolveBridge(id, payload) {
      const waiter = pendingBridge.get(id);
      if (waiter) {
        pendingBridge.delete(id);
        waiter(payload);
      }
    },
    hasSession(sessionId) {
      return sessions.has(sessionId);
    },
  };
}
