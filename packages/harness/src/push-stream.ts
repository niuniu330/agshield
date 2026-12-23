/**
 * 可推送的异步事件流（pi 的 EventStream 同构的最小实现）。
 * push 事件直到 end()，消费者以 for-await 消费；end 后迭代收束。
 */
export class PushStream<T> implements AsyncIterable<T> {
  #queue: T[] = [];
  #pending: ((r: IteratorResult<T>) => void) | null = null;
  #ended = false;
  #error: unknown = null;

  push(item: T): void {
    if (this.#ended) return;
    if (this.#pending) {
      const resolve = this.#pending;
      this.#pending = null;
      resolve({ value: item, done: false });
    } else {
      this.#queue.push(item);
    }
  }

  end(): void {
    if (this.#ended) return;
    this.#ended = true;
    if (this.#pending) {
      const resolve = this.#pending;
      this.#pending = null;
      resolve({ value: undefined, done: true });
    }
  }

  fail(error: unknown): void {
    this.#error = error;
    this.end();
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.#queue.length > 0) {
          const item = this.#queue.shift() as T;
          return Promise.resolve({ value: item, done: false });
        }
        if (this.#error !== null) return Promise.reject(this.#error);
        if (this.#ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise<IteratorResult<T>>((resolve) => {
          this.#pending = resolve;
        });
      },
    };
  }
}
