/** MessagePort RPC 客户端（渲染↔main，票 04 信封）：命令结果类型由 protocol 的 r2mResults 派生。 */
import type { M2rEventMessage, R2mCommand, R2mParams, R2mResult } from "@agri/domain";

type EventListener = (evt: M2rEventMessage) => void;

let port: MessagePort | null = null;
let nextId = 1;
const waiters = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const listeners = new Set<EventListener>();
let readyPromise: Promise<void> | null = null;

export function connect(): Promise<void> {
  if (readyPromise) return readyPromise;
  readyPromise = new Promise<void>((resolve) => {
    // preload 经 window.postMessage 把 MessagePort 转进页面（contextBridge 传不了 MessagePort）
    window.addEventListener("message", (e) => {
      if (e.source !== window || e.data !== "agri-service-port") return;
      const [p] = e.ports;
      if (!p) return;
      port = p;
      p.onmessage = (ev) => {
        const env = ev.data as { t?: string; id?: number; ok?: boolean; result?: unknown; error?: { message: string }; evt?: Record<string, unknown> };
        if (!env) return;
        if (env.t === "res" && typeof env.id === "number") {
          const w = waiters.get(env.id);
          if (w) {
            waiters.delete(env.id);
            if (env.ok) w.resolve(env.result);
            else w.reject(new Error(env.error?.message ?? "未知错误"));
          }
          return;
        }
        if (env.t === "evt" && env.evt) {
          // 事件由 main 产出（AgentHost 侧已按 a2m 事件校验），这里在 seam 处恢复联合类型
          const evt = env.evt as M2rEventMessage;
          for (const l of listeners) l(evt);
        }
      };
      p.start();
      resolve();
    });
    window.agri.onServicePort();
  });
  return readyPromise;
}

export function onEvent(l: EventListener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export async function request<K extends R2mCommand>(cmd: K, params?: R2mParams<K>): Promise<R2mResult<K>> {
  if (!port) await connect();
  const id = nextId++;
  const p = port as MessagePort;
  const { promise, resolve, reject } = Promise.withResolvers<R2mResult<K>>();
  waiters.set(id, { resolve: resolve as (v: unknown) => void, reject });
  const timer = setTimeout(() => reject(new Error(`请求超时：${cmd}`)), 60_000);
  try {
    p.postMessage({ t: "req", id, cmd, params });
    return await promise;
  } finally {
    clearTimeout(timer);
    waiters.delete(id);
  }
}

export function isConnected(): boolean {
  return port !== null;
}
