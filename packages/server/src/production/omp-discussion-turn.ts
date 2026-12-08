import type { ProductionStore } from "../aireq/contract.js";
import { ompHasPendingWork } from "./omp-native-events.js";
import type { OmpSubagents } from "./omp-subagents.js";

const warmIdleMs = 120_000;

export function resetDiscussionJournal(
  store: ProductionStore,
  subagents: OmpSubagents,
  key: string,
  onCleanupError: (error: unknown) => void,
): (() => void) | undefined {
  const owner = subagents.getOwner(key);
  if (owner && (owner.active || owner.pendingChildren.size || ompHasPendingWork(owner.session))) {
    return;
  }
  // 与 Web 投影同事务提交。旧日志留在原生存储，下一轮从新日志开始。
  store.set("omp-file:" + key, null);
  return () => {
    if (owner) void subagents.disposeOwner(key, owner).catch(onCleanupError);
  };
}

/** Retain only the existing native scope, not the parent turn's material context. */
export class OmpDocumentModeLease {
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly suspend: () => Promise<void>) {}

  keepWarm(expire: () => Promise<void>, streaming: () => boolean) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (streaming()) this.keepWarm(expire, streaming);
      else void expire().catch(() => {});
    }, warmIdleMs);
    this.timer.unref();
  }

  close() {
    clearTimeout(this.timer);
    return this.suspend();
  }
}
