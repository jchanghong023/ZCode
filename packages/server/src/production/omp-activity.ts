export class OmpActivity {
  private readonly turns = new Map<string, Promise<unknown>>();
  private readonly reviews = new Map<Promise<unknown>, string>();
  private readonly childDeliveries = new Map<Promise<unknown>, string>();
  private readonly shutdown = new AbortController();
  private stopping?: Promise<void>;

  get stopped(): boolean {
    return this.shutdown.signal.aborted;
  }

  signalFor(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, this.shutdown.signal]);
  }

  hasTurn(key: string): boolean {
    return this.turns.has(key);
  }

  settleTurn(key: string): Promise<unknown> | undefined {
    return this.turns.get(key)?.catch(() => {});
  }

  schedule<T>(key: string, run: () => Promise<T>): Promise<T> {
    // 同一 Web 父会话串行使用原生写者；结算只移除当前登记，不能清掉后续回合。
    const previous = this.turns.get(key);
    const result = previous ? previous.catch(() => {}).then(run) : run();
    this.turns.set(key, result);
    const release = () => {
      if (this.turns.get(key) === result) this.turns.delete(key);
    };
    void result.then(release, release);
    return result;
  }

  track<T>(kind: "review" | "child", key: string, operation: Promise<T>): Promise<T> {
    const pending = kind === "review" ? this.reviews : this.childDeliveries;
    pending.set(operation, key);
    const release = () => pending.delete(operation);
    void operation.then(release, release);
    return operation;
  }

  count(native: Iterable<string>, retained: Iterable<string>): number {
    // 同一父会话的原生投影、SDK 主任务和持有子代理的 owner 不重复计数。
    const active = new Set(native);
    for (const key of this.turns.keys()) active.add(key);
    for (const key of this.reviews.values()) active.add(key);
    for (const key of this.childDeliveries.values()) active.add(key);
    for (const key of retained) active.add(key);
    return active.size;
  }

  stop(releaseOwners: () => Promise<void>): Promise<void> {
    return (this.stopping ??= this.settle(releaseOwners));
  }

  private async settle(releaseOwners: () => Promise<void>): Promise<void> {
    this.shutdown.abort();
    await Promise.allSettled([...this.turns.values(), ...this.reviews.keys()]);
    try {
      await releaseOwners();
    } finally {
      // 关闭 SDK owner 会结算尚未确认交付的子输入，回执落地后才能关闭数据库。
      await Promise.allSettled(this.childDeliveries.keys());
    }
  }
}
