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
  private head = 0;
  private done?: PromiseWithResolvers<void>;

  constructor(private readonly policy: EventHoldPolicy<E>) {}

  push(item: E): void {
    this.items.push(item);
    if (this.items.length === 1) this.drain(false);
  }

  /** 游标始终指向首个尚未应用的事件。释放时跳过所有剩余等待。 */
  private drain(release: boolean): void {
    while (this.head < this.items.length) {
      const next = this.items[this.head]!;
      const ms = release ? 0 : this.policy.remainingMs(next);
      if (ms > 0) {
        this.policy.flush();
        this.timer = setTimeout(() => this.drain(false), ms);
        return;
      }
      this.head++;
      this.policy.apply(next);
    }
    this.items.length = this.head = 0;
    this.timer = null;
    this.done?.resolve();
    this.done = undefined;
  }

  release(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.drain(true);
  }

  wait(): Promise<void> {
    if (!this.items.length) return Promise.resolve();
    this.done ??= Promise.withResolvers<void>();
    return this.done.promise;
  }
}
