/**
 * agent 子进程入口：NDJSON stdio 协议端（票 04）。
 * 叶子进程：不打开数据库、不写文件（票 03 §2 核心不变量——杀掉 agent 不丢数据）。
 */
import { createInterface } from "node:readline";
import { envelopeSchema, PROTOCOL_VERSION } from "@agri/domain";
import { createAgentCommandHandler } from "./commands.js";

function send(env: unknown): void {
  process.stdout.write(`${JSON.stringify(env)}\n`);
}

function evt(e: Record<string, unknown>): void {
  send({ t: "evt", evt: e });
}

function fail(message: string): void {
  process.stderr.write(`[agent] ${message}\n`);
}

const agentCommands = createAgentCommandHandler({
  sendBridgeRequest: (id, cmd, params) => send({ t: "req", id, cmd, params }),
  sendEvent: evt,
  fail,
});

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    fail(`非 JSON 信封：${trimmed.slice(0, 120)}`);
    return;
  }
  const parsed = envelopeSchema.safeParse(raw);
  if (!parsed.success) {
    fail(`信封校验失败：${trimmed.slice(0, 120)}`);
    return;
  }
  const e = parsed.data;
  if (e.t === "req") {
    // 单一出口保证每个 req 恰好一个 res；任何分支都不能吞掉回执
    void agentCommands
      .execute(e.cmd, e.params)
      .then((result) => {
        send({ t: "res", id: e.id, ok: true, ...(result === undefined ? {} : { result }) });
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        fail(`命令 ${e.cmd} 处理失败：${message}`);
        send({ t: "res", id: e.id, ok: false, error: { code: "error", message } });
      });
    return;
  }
  if (e.t === "res") {
    agentCommands.resolveBridge(e.id, e);
  }
  // evt 不应出现在 main → agent 方向
});

// 就绪握手（票 03 §5）：窗口先出、agent 并行起；版本不一致由 main 杀掉重启
evt({ type: "ready", protocolVersion: PROTOCOL_VERSION });
process.on("SIGTERM", () => process.exit(0));
