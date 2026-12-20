import { AIREQ_FULL_SYNC_INTERVAL_MINUTES } from "@zcode/services/aireq";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { withCloudDragonDiagnostic } from "./clouddragon.js";
import type { AIReqCatalogue } from "./catalogue-source.js";
import { businessRule } from "./errors.js";
import { hasOutgoingWork, outgoingIntent, outgoingStatus, requireOutgoingRecoveryCleared } from "./handoff-sender.js";
import type { ProductionStore } from "./production-store.js";
import type { RequirementListSnapshot, RequirementListTransfer } from "./requirement-list-transfer.js";

const logger = createServiceLogger("aireq.exchange");
const refreshRequired = "较新的完整目录已交接，请刷新项目后重试全量同步。";

function equalCatalogueScope(left: AIReqCatalogue, right: AIReqCatalogue) {
  if (left === right) return true;
  if (left.projects.length !== right.projects.length) return false;
  for (const [project, requirements] of left.details) {
    const current = right.details.get(project);
    if (current?.size !== requirements.size) return false;
    for (const id of requirements.keys()) if (!current.has(id)) return false;
  }
  return true;
}

function requireCompleteSnapshot(catalogue: AIReqCatalogue, snapshot: RequirementListSnapshot) {
  if (snapshot.projects.length !== catalogue.projects.length || catalogue.details.size !== catalogue.projects.length)
    throw businessRule("交接缺少完整的项目目录，请刷新项目后重试全量同步。");
  for (const project of snapshot.projects) {
    const details = catalogue.details.get(project.projectId);
    if (details?.size !== project.requirements.length || project.requirements.some((item) =>
      !details.has(item.source.businessNo)))
      throw businessRule("交接缺少完整的 IR 目录，请刷新项目后重试全量同步。");
  }
}

/** Serializes all triggers but does not hold the workflow transaction open across external I/O. */
export class HandoffQueue {
  private readonly abort = new AbortController();
  private readonly observed = new WeakMap<AIReqCatalogue, number>();
  private observedOrder = 0;
  private latest?: AIReqCatalogue;
  private tail = Promise.resolve();
  private automaticQueued = false;
  private automaticActive = false;
  private paused = false;
  private timer?: ReturnType<typeof setInterval>;
  active = 0;

  constructor(
    private readonly store: ProductionStore,
    private readonly transfer: RequirementListTransfer,
    private readonly load: () => Promise<AIReqCatalogue>,
    private readonly capture: (catalogue: AIReqCatalogue) => RequirementListSnapshot,
    private readonly changed: () => void,
  ) {
    this.timer = setInterval(() => {
      if (!this.automaticActive) this.wake();
    }, AIREQ_FULL_SYNC_INTERVAL_MINUTES * 60_000);
    this.timer.unref();
    if (hasOutgoingWork(store)) this.wake();
  }

  observe(catalogue: AIReqCatalogue, original?: AIReqCatalogue): void {
    if (!this.observed.has(catalogue))
      this.observed.set(catalogue, (original && this.observed.get(original)) ?? ++this.observedOrder);
  }

  /** Called only from the successful yellow document confirmation transaction. */
  recordIntent(): void {
    this.store.set(outgoingIntent, (this.store.get<number>(outgoingIntent) ?? 0) + 1);
  }

  wake(): void {
    if (this.paused || this.automaticQueued) return;
    this.automaticQueued = true;
    void this.enqueue().catch(() => undefined);
  }

  manual(catalogue: AIReqCatalogue) {
    if (this.paused) throw businessRule("服务正在停止，未接纳新的交接请求。");
    requireOutgoingRecoveryCleared(this.store);
    return this.enqueue(catalogue);
  }

  private enqueue(fixed?: AIReqCatalogue) {
    this.active++;
    const source = fixed ? "manual" : "automatic";
    const current = this.tail.then(() => withCloudDragonDiagnostic({ source }, async () => {
      if (!fixed) {
        this.automaticQueued = false;
        this.automaticActive = true;
      }
      const signal = this.abort.signal;
      signal.throwIfAborted();
      let stage = "recovery-gate";
      try {
        requireOutgoingRecoveryCleared(this.store);
        // A manual page or an in-flight cloud read may predate a newly confirmed IR.
        const generation = fixed ? 0 : (this.store.get<number>(outgoingIntent) ?? 0);
        stage = "load-catalogue";
        const catalogue = fixed ?? await this.load();
        this.observe(catalogue);
        signal.throwIfAborted();
        const latest = this.latest;
        if (fixed && latest && this.observed.get(fixed)! < this.observed.get(latest)! &&
            !equalCatalogueScope(fixed, latest)) {
          stage = "catalogue-superseded";
          throw businessRule(refreshRequired);
        }
        stage = "capture-snapshot";
        const snapshot = this.capture(catalogue);
        requireCompleteSnapshot(catalogue, snapshot);
        stage = "publish";
        const isLatest = !latest || this.observed.get(catalogue)! >= this.observed.get(latest)!;
        const receipt = await this.transfer.publish(snapshot, {
          source, generation, signal,
          changed: (status) => {
            // A packet can already be visible even if persisting its final receipt fails.
            if (status === "submitted" && isLatest) this.latest = catalogue;
            this.changed();
          },
        });
        if (isLatest) this.latest = receipt.status === "failed" ? latest : catalogue;
        return receipt;
      } catch (error) {
        logger.warn(undefined, "Transfer preparation failed", {
          operation: "send", source, stage, error: diagnosticError(error),
        });
        if (!fixed && !signal.aborted && (stage === "load-catalogue" || stage === "capture-snapshot")) {
          this.store.set(outgoingStatus, {
            zone: "yellow", status: "failed", updatedAt: Date.now(),
            reason: stage === "load-catalogue" ? "无法读取完整项目目录。" : "无法读取完整目录或定版需求。",
          });
          this.changed();
        }
        throw error;
      }
    })).finally(() => {
      if (!fixed) this.automaticActive = false;
      this.active--;
    });
    this.tail = current.then(() => undefined, () => undefined);
    return current;
  }

  pause(): void {
    this.paused = true;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  async stop(force: boolean): Promise<void> {
    this.pause();
    if (force) this.abort.abort();
    await this.tail;
  }
}
