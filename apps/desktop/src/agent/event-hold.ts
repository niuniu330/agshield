/**
 * 最短展示暂缓队列（agent 子进程内部 seam）：按到达顺序缓冲事件，直到队首的最短展示时长到齐，
 * 再交给 apply 落盘。支持立即释放（取消 / 关闭 / 异常）与等待暂缓清空。
 * 与投影、用量、flush 完全解耦：策略（还需等待多久）由调用方注入。
 */
export interface EventHoldPolicy<E> {
  /** 放行单个事件（保持到达顺序）。 */
  apply(item: E): void;
  /** 开始等待前把已到达事件先刷出去（让「生成中」行可见）。 */
  flush(): void;
  /** 队首事件还需等待多少毫秒才可放行；0 表示立即。可消费一次性计时。 */
  remainingMs(item: E): number;
}

export class EventHold<E> {
  private items: E[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private waiters: Array<() => void> = [];

  constructor(private readonly policy: EventHoldPolicy<E>) {}

  /** 暂缓期间新到的事件按序排队；队首未到时的报告完成态也排队等待。 */
  push(item: E): void {
    if (this.items.length > 0 || this.timer !== null) {
      this.items.push(item);
      return;
    }
    const ms = this.policy.remainingMs(item);
    if (ms > 0) {
      this.policy.flush();
      this.items.push(item);
      this.timer = setTimeout(() => this.drain(), ms);
      return;
    }
    this.policy.apply(item);
  }

  /** 最短展示时间到：按原顺序应用暂缓事件；若队首仍未到时则继续等。 */
  private drain(): void {
    this.timer = null;
    while (this.items.length > 0) {
      const next = this.items[0];
      if (next === undefined) break;
      const ms = this.policy.remainingMs(next);
      if (ms > 0) {
        this.policy.flush();
        this.timer = setTimeout(() => this.drain(), ms);
        return;
      }
      this.items.shift();
      this.policy.apply(next);
    }
    this.resolveWaiters();
  }

  /** 立即按原顺序放行所有暂缓事件（取消 / 关闭 / 异常时用，不等最短展示时长）。 */
  release(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    let next = this.items.shift();
    while (next !== undefined) {
      this.policy.apply(next);
      next = this.items.shift();
    }
    this.resolveWaiters();
  }

  /** 等待暂缓清空；没有暂缓事件时立即完成。 */
  wait(): Promise<void> {
    if (this.items.length === 0 && this.timer === null) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.waiters.push(resolve);
    return promise;
  }

  private resolveWaiters(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }
}
