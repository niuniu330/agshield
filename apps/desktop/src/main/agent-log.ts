/** agent 子进程日志落盘（userData/logs/agent.log）；失败不抛。 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function appendAgentLog(chunk: string): void {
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
