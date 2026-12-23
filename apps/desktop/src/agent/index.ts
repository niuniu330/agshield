/**
 * agent 子进程入口：NDJSON stdio 协议端（票 04）。
 * 叶子进程：不打开数据库、不写文件（票 03 §2 核心不变量——杀掉 agent 不丢数据）。
 */
import { createInterface } from "node:readline";
import { z } from "zod";
import {
  envelopeSchema,
  m2aCommands,
  PROTOCOL_VERSION,
  type SessionInit,
} from "@agri/domain";
import { SessionRuntime, type Bridge } from "./session.js";

// ---- 协议端 ----

function send(env: unknown): void {
  process.stdout.write(JSON.stringify(env) + "\n");
}

function evt(e: Record<string, unknown>): void {
  send({ t: "evt", evt: e });
}

function fail(message: string): void {
  process.stderr.write(`[agent] ${message}\n`);
}

// agent 的四个桥请求（main 实现，票 03 §3）
let bridge: Bridge | null = null;
const pendingBridge = new Map<number, (v: unknown) => void>();

function bridgeRequest(cmd: string, params: Record<string, unknown>): Promise<unknown> {
  const id = bridgeReqId++;
  send({ t: "req", id, cmd, params });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingBridge.delete(id);
      reject(new Error(`桥请求超时（${cmd}）`));
    }, 60_000);
    pendingBridge.set(id, (v) => {
      clearTimeout(timer);
      const res = v as { ok: boolean; result?: unknown; error?: { message: string } };
      if (res?.ok) resolve(res.result);
      else reject(new Error(res?.error?.message ?? "桥请求失败"));
    });
  });
}

let bridgeReqId = 1;

const sessions = new Map<string, SessionRuntime>();
let consultConfirms = new Map<string, (approved: boolean) => void>();

const paramsSchemas = m2aCommands;

function handleCommand(id: number, cmd: string, params: unknown): void {
  void (async () => {
    try {
      switch (cmd) {
        case "hello": {
          const p = paramsSchemas.hello.parse(params);
          bridge = {
            kbSearch: (p2) => bridgeRequest("kb.search", { sessionId: p2.sessionId, library: p2.library, query: p2.query, limit: p2.limit }) as Promise<import("@agri/domain").KbSearchResult[]>,
            memoryRecall: (sessionId, memoryId) => bridgeRequest("memory.recall", { sessionId, memoryId }) as Promise<{ title: string; brief: string; body: unknown; createdAt: number } | null>,
            mcpCall: (sessionId, serverId, tool, args) => bridgeRequest("mcp.call", { sessionId, serverId, tool, args }) as Promise<{ content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; isError: boolean }>,
            assetRead: (sessionId, assetId) => bridgeRequest("asset.read", { sessionId, assetId }) as Promise<{ data: string; mimeType: string; width?: number; height?: number } | null>,
          };
          void p;
          return;
        }
        case "session.open": {
          const p = paramsSchemas["session.open"].parse(params);
          openSession(p.init);
          return;
        }
        case "session.close": {
          const p = paramsSchemas["session.close"].parse(params);
          sessions.delete(p.sessionId);
          return;
        }
        case "prompt": {
          const p = paramsSchemas.prompt.parse(params);
          const session = sessions.get(p.sessionId);
          if (!session) throw new Error(`会话未打开：${p.sessionId}`);
          await session.prompt({
            turnId: p.turnId,
            text: p.text,
            assetIds: p.assetIds,
            assetMeta: p.assetMeta as Array<Record<string, unknown>>,
            detectionHints: p.detectionHints,
          });
          return;
        }
        case "steer": {
          const p = paramsSchemas.steer.parse(params);
          sessions.get(p.sessionId)?.steer(p.text);
          return;
        }
        case "abort": {
          const p = paramsSchemas.abort.parse(params);
          sessions.get(p.sessionId)?.abortRun();
          return;
        }
        case "tool.confirmDecision": {
          const p = paramsSchemas["tool.confirmDecision"].parse(params);
          const resolver = consultConfirms.get(p.toolCallId);
          if (resolver) {
            consultConfirms.delete(p.toolCallId);
            resolver(p.approved);
          }
          return;
        }
        case "shutdown": {
          process.exit(0);
          return;
        }
        default:
          throw new Error(`未知命令 ${cmd}`);
      }
    } catch (err) {
      fail(`命令 ${cmd} 处理失败：${err instanceof Error ? err.message : String(err)}`);
      send({ t: "res", id, ok: false, error: { code: "error", message: err instanceof Error ? err.message : String(err) } });
    }
    send({ t: "res", id, ok: true });
  })();
}

function openSession(init: SessionInit): void {
  const runtime = new SessionRuntime(
    init,
    // bridge 可能尚未注入（hello 顺序保证先于 session.open）；此处闭包引用，运行时已就绪
    {
      kbSearch: (p) => {
        if (!bridge) throw new Error("桥未就绪");
        return bridge.kbSearch(p) as never;
      },
      memoryRecall: (sessionId, memoryId) => {
        if (!bridge) throw new Error("桥未就绪");
        return bridge.memoryRecall(sessionId, memoryId) as never;
      },
      mcpCall: (sessionId, serverId, tool, args) => {
        if (!bridge) throw new Error("桥未就绪");
        return bridge.mcpCall(sessionId, serverId, tool, args) as never;
      },
      assetRead: (sessionId, assetId) => {
        if (!bridge) throw new Error("桥未就绪");
        return bridge.assetRead(sessionId, assetId) as never;
      },
    },
    {
      sendRows: (sessionId, deltas) => evt({ type: "rows", sessionId, transport: { mode: "deltas", deltas } }),
      sendStatus: (sessionId, status, errorMessage) => evt({ type: "session.status", sessionId, status, errorMessage }),
      sendUsage: (sessionId, turnId, usage, contextWindow) => evt({ type: "usage", sessionId, turnId, usage, contextWindow }),
      requestConfirm: (sessionId, toolCallId, toolName, args) => {
        evt({ type: "tool.confirm", sessionId, toolCallId, toolName, args });
        return new Promise<boolean>((resolve) => {
          consultConfirms.set(toolCallId, resolve);
          // 防悬挂：2 分钟无响应视为取消
          setTimeout(() => {
            if (consultConfirms.has(toolCallId)) {
              consultConfirms.delete(toolCallId);
              resolve(false);
            }
          }, 120_000).unref();
        });
      },
    },
  );
  sessions.set(init.sessionId, runtime);
}

// ---- stdin 循环 ----

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let env: unknown;
  try {
    env = JSON.parse(trimmed);
  } catch {
    fail(`非 JSON 信封：${trimmed.slice(0, 120)}`);
    return;
  }
  const parsed = envelopeSchema.safeParse(env);
  if (!parsed.success) {
    fail(`信封校验失败：${trimmed.slice(0, 120)}`);
    return;
  }
  const e = parsed.data;
  if (e.t === "req") {
    handleCommand(e.id, e.cmd, e.params);
    return;
  }
  if (e.t === "res") {
    const waiter = pendingBridge.get(e.id);
    if (waiter) {
      pendingBridge.delete(e.id);
      waiter(e as unknown as { ok: boolean; result?: unknown; error?: { message: string } });
    }
  }
  // evt 不应出现在 main → agent 方向
});

// 就绪握手（票 03 §5）：窗口先出、agent 并行起；版本不一致由 main 杀掉重启
void z;
evt({ type: "ready", protocolVersion: PROTOCOL_VERSION });
process.on("SIGTERM", () => process.exit(0));
