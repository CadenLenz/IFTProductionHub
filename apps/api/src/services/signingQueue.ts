type WaitingTask = {
  start: () => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
};

function abortedError() {
  return new DOMException("The signing request was aborted.", "AbortError");
}

export class BoundedTaskQueue {
  private active = 0;
  private readonly waiting: WaitingTask[] = [];

  constructor(private readonly limits: { concurrency: number; maxQueued: number }) {
    if (!Number.isInteger(limits.concurrency) || limits.concurrency < 1) throw new Error("Signing concurrency must be a positive integer.");
    if (!Number.isInteger(limits.maxQueued) || limits.maxQueued < 0) throw new Error("Signing queue size must be a non-negative integer.");
  }

  get status() {
    return { active: this.active, queued: this.waiting.length };
  }

  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(abortedError());
    if (this.active < this.limits.concurrency) return this.start(task);
    if (this.waiting.length >= this.limits.maxQueued) {
      return Promise.reject(Object.assign(new Error("PDF signing is busy. Try again shortly."), { status: 503, code: "SIGNING_QUEUE_FULL" }));
    }

    return new Promise<T>((resolve, reject) => {
      const waiting: WaitingTask = {
        reject,
        signal,
        start: () => {
          if (waiting.onAbort) signal?.removeEventListener("abort", waiting.onAbort);
          void this.start(task).then(resolve, reject);
        }
      };
      waiting.onAbort = () => {
        const index = this.waiting.indexOf(waiting);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(abortedError());
      };
      signal?.addEventListener("abort", waiting.onAbort, { once: true });
      this.waiting.push(waiting);
    });
  }

  private async start<T>(task: () => Promise<T>) {
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      this.startNext();
    }
  }

  private startNext() {
    while (this.active < this.limits.concurrency && this.waiting.length > 0) {
      const waiting = this.waiting.shift()!;
      if (waiting.signal?.aborted) {
        waiting.reject(abortedError());
        continue;
      }
      waiting.start();
    }
  }
}
