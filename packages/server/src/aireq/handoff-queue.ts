import { AIREQ_FULL_SYNC_INTERVAL_MINUTES } from "@zcode/services/aireq";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { withCloudDragonDiagnostic } from "./clouddragon.js";
import type { AIReqCatalogue } from "./catalogue-source.js";
import { businessRule } from "./errors.js";
import { transferContentDigest } from "./file-exchange.js";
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

interface CatalogueObservation {
  fullOrder: number;
  parent?: CatalogueObservation;
}

function supersedes(current: CatalogueObservation, previous: CatalogueObservation): boolean {
  if (current.fullOrder !== previous.fullOrder) return current.fullOrder > previous.fullOrder;
  // 两个标签可从同一次完整读取分别编辑。只有沿已交接分支继续编辑才继承其全部字段；
  // 不能把旧分支的一次局部编辑当成更新的完整读取。
  for (let node: CatalogueObservation | undefined = current; node; node = node.parent)
    if (node === previous) return true;
  return false;
}

/** Serializes all triggers but does not hold the workflow transaction open across external I/O. */
export class HandoffQueue {
  private readonly abort = new AbortController();
  private readonly observed = new WeakMap<AIReqCatalogue, CatalogueObservation>();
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
    if (this.observed.has(catalogue)) return;
    const parent = original && this.observed.get(original);
    this.observed.set(catalogue, { fullOrder: parent?.fullOrder ?? ++this.observedOrder, parent });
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
    return this.enqueue(catalogue, this.store.get<number>(outgoingIntent) ?? 0);
  }

  private enqueue(fixed?: AIReqCatalogue, acceptedGeneration?: number) {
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
        // 手动探测和发送共用一次接纳、计数和排空。只结清接纳前且固定范围覆盖的定版，
        // 探测或传输期间新产生的意图仍须独立检查。
        let generation = acceptedGeneration ?? this.store.get<number>(outgoingIntent) ?? 0;
        stage = "load-catalogue";
        const available = await this.load();
        signal.throwIfAborted();
        if (fixed && available.failures.length)
          throw businessRule("部分云龙项目读取失败，请刷新项目后重试全量同步。");
        if (fixed && generation && !equalCatalogueScope(fixed, available)) generation = 0;
        const catalogue = fixed ?? available;
        this.observe(catalogue);
        const latest = this.latest;
        const isLatest = !latest || supersedes(this.observed.get(catalogue)!, this.observed.get(latest)!);
        const newer = fixed && !isLatest ? latest : undefined;
        stage = "catalogue-superseded";
        if (newer && !equalCatalogueScope(catalogue, newer)) throw businessRule(refreshRequired);
        stage = "capture-snapshot";
        const snapshot = this.capture(catalogue);
        requireCompleteSnapshot(catalogue, snapshot);
        // 仅以已交接目录判旧，刷新不替换排队快照。即使 IR 相同也可能回退 PI、标题等，
        // 两边同步读取同一批定版，只比较实际交接字段（不含评论）。
        if (newer && transferContentDigest(snapshot) !== transferContentDigest(this.capture(newer))) {
          stage = "catalogue-superseded";
          throw businessRule(refreshRequired);
        }
        stage = "publish";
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
        // 目录检查失败不是一次发送，不能覆盖已有编号的回执，否则恢复后会重复发送相同内容。
        if (!fixed && !signal.aborted && (stage === "load-catalogue" || stage === "capture-snapshot") &&
            !this.store.get<{ sequence?: number }>(outgoingStatus)?.sequence) {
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
