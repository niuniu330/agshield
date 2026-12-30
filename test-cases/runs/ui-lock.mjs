// @ts-nocheck
/**
 * UI 互斥锁（跨进程文件锁）：多个并行 worker 共用同一个 Electron 窗口时，
 * 只在「切换会话/粘贴/输入/发送/点按钮」这类 DOM 操作期间独占 UI。
 * 轮次等待（streaming→idle）完全不持锁，所以多个会话可以同时生成。
 */
import { mkdirSync, openSync, closeSync, writeFileSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const LOCK_DIR = join(ROOT, "test-cases/runs/_ui-lock");
mkdirSync(LOCK_DIR, { recursive: true });
// 单个进程实例 ID，用于时效判断与死锁回收
const TOKEN = `${process.pid}-${Date.now()}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function withUiLock(fn, { timeoutMs = 180000, label = "" } = {}) {
  const t0 = Date.now();
  let fd = null;
  while (Date.now() - t0 < timeoutMs) {
    try {
      fd = openSync(join(LOCK_DIR, "lock"), "wx");
      writeFileSync(fd, JSON.stringify({ pid: process.pid, token: TOKEN, at: Date.now(), label }));
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      // 回收陈旧锁：持锁进程已退出或超过 120s
      try {
        const info = JSON.parse(readFileSync(join(LOCK_DIR, "lock"), "utf8"));
        let alive = false;
        try { process.kill(info.pid, 0); alive = true; } catch { alive = false; }
        const age = Date.now() - (info.at ?? 0);
        if (!alive || age > 120000) {
          try { unlinkSync(join(LOCK_DIR, "lock")); } catch {}
        }
      } catch { /* 锁文件写了一半：按陈旧处理 */ try { unlinkSync(join(LOCK_DIR, "lock")); } catch {} }
      await sleep(150 + Math.floor(Math.random() * 200));
    }
  }
  if (fd === null) throw new Error(`获取 UI 锁超时（${label}）`);
  try {
    return await fn();
  } finally {
    try { closeSync(fd); } catch {}
    try { unlinkSync(join(LOCK_DIR, "lock")); } catch {}
  }
}
