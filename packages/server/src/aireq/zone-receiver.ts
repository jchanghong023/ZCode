import type { AIReqHandoffStatus } from "@zcode/services/aireq";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { digestValue } from "./content-digest.js";
import { mergeRedSnapshot, projectionForRed, type AIReqCatalogue, type RedSnapshotMerge } from "./catalogue-source.js";
import { businessRule } from "./errors.js";
import {
  catalogueFromTransfer,
  confirmedRequirementBody,
  promotePendingTransfer,
  readAcceptedTransfer,
  readNewTransfer,
  readPendingTransfer,
  stageTransfer,
  type PendingTransfer,
  type AcceptedTransfer,
  type ReceivedCatalogue,
  type TransferPackage,
} from "./file-exchange.js";
import type { TransferSource } from "./requirement-list-transfer.js";
import { syncProjectNames } from "./project-settings.js";
import { sharedPublicationPrefix } from "./project-files.js";
import type { ProductionStore } from "./production-store.js";
import type { RequirementGroup, WorkflowState } from "./workflow-state.js";

const logger = createServiceLogger("aireq.exchange");
const receiveFailureKey = "red-handoff-failure";

type Received = ReceivedCatalogue & { acceptedAt?: number; documentCount?: number; count?: number };
type ReceiveFailure = { reason: string; updatedAt: number; sequence?: number };
type RedHandoffSource = Pick<ProductionStore, "get" | "entries">;

function redHandoffStatus(store: RedHandoffSource, catalogue: Received | undefined): AIReqHandoffStatus {
  const failure = store.get<ReceiveFailure>(receiveFailureKey);
  const pendingProjects = [...new Set(store.entries<{ projectId: string }>(sharedPublicationPrefix)
    .map(([, { projectId }]) => projectId))].sort();
  return {
    zone: "red",
    status: failure ? "failed" : catalogue ? pendingProjects.length ? "accepted" : "landed" : "idle",
    sequence: failure ? failure.sequence : catalogue?.sequence,
    updatedAt: failure?.updatedAt ?? catalogue?.acceptedAt,
    ...(!failure && catalogue ? {
      projectCount: catalogue.projects.length,
      count: catalogue.count,
      documentCount: catalogue.documentCount,
    } : {}),
    reason: failure?.reason ?? (pendingProjects.length ? "部分项目的正式需求尚未投递完成，请检查工作目录和投递诊断。" : undefined),
    pendingProjects,
  };
}

/** 只读查询本区最近接收记录，不加载目录、不写库，供停机状态显示。 */
export function readPersistedRedHandoffStatus(store: RedHandoffSource): AIReqHandoffStatus {
  return redHandoffStatus(store, store.get<Received>("received-catalogue"));
}

interface WorkflowOwner {
  current(): WorkflowState;
  install(next: WorkflowState): void;
  queueShared(store: ProductionStore, row: RequirementGroup, sequence: number): void;
  restore(store: ProductionStore, source: TransferSource): void;
  notify(): void;
}

function receiveStep<T>(
  source: TransferSource,
  stage: string,
  sequence: number | undefined,
  run: () => T,
): T {
  try {
    return run();
  } catch (error) {
    logger.warn(undefined, "Transfer receive step failed", {
      operation: "receive", source, sequence, stage, error: diagnosticError(error),
    });
    throw error;
  }
}

export function createRedZoneReceiver(owner: WorkflowOwner) {
  let received: Received | undefined;
  let pending: PendingTransfer | undefined;
  let imported = new Map<string, string>();
  let projection: AIReqCatalogue | undefined;

  function updateImported(packet: TransferPackage | undefined): void {
    imported = new Map();
    if (!packet) return;
    for (const project of packet.data.projects) {
      for (const item of project.requirements) {
        const body = confirmedRequirementBody(item, packet.data.format);
        if (body?.markdown.trim())
          imported.set(`${project.id}\u0000${item.source.businessNo}`, body.markdown);
      }
    }
  }

  function commit(
    store: ProductionStore,
    packet: AcceptedTransfer,
    source: TransferSource,
    merged: RedSnapshotMerge,
  ): void {
    const { sequence } = packet.data;
    const { next, changedDocuments, withdrawnDocuments, basisChanged } = merged;
    const catalogue = catalogueFromTransfer(packet);
    const unchanged = received && !basisChanged &&
      digestValue(catalogue.projects) === digestValue(received.projects);
    const accepted: Received = {
      ...catalogue,
      acceptedAt: Date.now(),
      count: catalogue.projects.reduce((total, project) => total + project.requirements.length, 0),
      documentCount: next.requirements.filter((row) => row.redBasis?.active).length,
    };
    receiveStep(source, "commit", sequence, () => {
      store.db.transaction(() => {
        store.set("received-catalogue", accepted);
        store.db.run("DELETE FROM records WHERE name=?", [receiveFailureKey]);
        if (unchanged) return;
        store.set("workflow", next);
        for (const row of changedDocuments) owner.queueShared(store, row, sequence);
        for (const row of withdrawnDocuments)
          store.db.run("DELETE FROM records WHERE name=?", [sharedPublicationPrefix + JSON.stringify([row.projectId, row.id])]);
      })();
    });
    received = accepted;
    updateImported(packet);
    logger.info(undefined, "Transfer package accepted", {
      operation: "receive", source, sequence, stage: "accepted", documentCount: accepted.documentCount,
    });
    if (!unchanged) {
      owner.install(next);
      projection = projectionForRed(catalogue, next);
      syncProjectNames(projection.projects);
    }
    owner.notify();
  }

  function finishPending(store: ProductionStore, source: TransferSource): void {
    if (!pending) return;
    const { sequence } = pending.data;
    if (sequence > (received?.sequence ?? 0))
      commit(store, pending, source, receiveStep(source, "merge", sequence, () => mergeRedSnapshot(owner.current(), pending!)));
    if (sequence !== received?.sequence || pending.sourceDigest !== received.digest)
      throw businessRule("暂存交接包与已接纳水位冲突。");
    receiveStep(source, "promote", sequence, () => promotePendingTransfer(store));
    pending = undefined;
    if (store.db.run("DELETE FROM records WHERE name=?", [receiveFailureKey]).changes)
      owner.notify();
  }

  function synchronize(store: ProductionStore, source: TransferSource): AIReqCatalogue {
    let sequence: number | undefined;
    try {
      if (!projection) {
        received = receiveStep(source, "load-watermark", undefined, () =>
          store.get<Received>("received-catalogue"),
        );
        pending = readPendingTransfer(store, source);
        // SQLite 可能已提交，但暂存文件尚未更名；该文件仍是对应水位的完整正文。
        const sourceAtWatermark = pending?.data.sequence === received?.sequence && pending
          ? pending
          : readAcceptedTransfer(store, source);
        if (sourceAtWatermark?.data.sequence === received?.sequence && sourceAtWatermark && received &&
            (sourceAtWatermark.sourceDigest ?? sourceAtWatermark.digest) === received.digest)
          updateImported(sourceAtWatermark);
        projection = projectionForRed(received, owner.current());
        syncProjectNames(projection.projects);
        // 若只留下完整接纳文件且没有已提交事务，恢复同样的包而非重新读收件目录。
        if (!pending && sourceAtWatermark && sourceAtWatermark.data.sequence > (received?.sequence ?? 0)) {
          sequence = sourceAtWatermark.data.sequence;
          commit(store, sourceAtWatermark, source, receiveStep(source, "merge", sequence, () => mergeRedSnapshot(owner.current(), sourceAtWatermark)));
        }
      }
      sequence = pending?.data.sequence;
      finishPending(store, source);
      sequence = undefined;
      const packet = readNewTransfer(store, received, source, (_error, rejected) => {
        sequence = rejected;
      });
      if (packet) {
        sequence = packet.data.sequence;
        // 业务冲突在暂存前拦截，不能让一个无法接纳的包阻塞重启后的恢复。
        const merged = receiveStep(source, "merge", packet.data.sequence, () => mergeRedSnapshot(owner.current(), packet));
        pending = stageTransfer(store, packet, source);
        commit(store, pending, source, merged);
        finishPending(store, source);
      }
      return projection;
    } catch (error) {
      const reason = error instanceof Error && "publicMessage" in error && error.publicMessage === true
        ? error.message
        : "无法完成交接接收，请查看本区诊断。";
      const prior = store.get<ReceiveFailure>(receiveFailureKey);
      if (prior?.reason !== reason || prior.sequence !== sequence) {
        store.set(receiveFailureKey, { reason, sequence, updatedAt: Date.now() } satisfies ReceiveFailure);
        owner.notify();
      }
      throw error;
    } finally {
      if (projection) owner.restore(store, source);
    }
  }

  return {
    readImportedRequirement(projectId: string, irId: string): string | undefined {
      return imported.get(`${projectId}\u0000${irId}`);
    },
    includesRequirement(projectId: string, irId: string): boolean {
      return projection?.details.get(projectId)?.has(irId) ?? false;
    },
    importedSequence(): number | undefined {
      return received?.sequence;
    },
    status(store: ProductionStore): AIReqHandoffStatus {
      return redHandoffStatus(store, received ?? store.get<Received>("received-catalogue"));
    },
    start(store: ProductionStore): () => void {
      if (store.zone !== "red") throw new Error("只有红区可接收交接包。");
      const receive = () => {
        try {
          synchronize(store, "automatic");
        } catch {
          // 失败不会替换已接纳目录；下一轮仍可恢复或接收有效包。
        }
      };
      // 轮询目录本身，支持唯一文件名以及网络挂载上缺失的本机文件事件。
      const timer = setInterval(receive, 1_000);
      timer.unref();
      receive();
      return () => clearInterval(timer);
    },
    async read(store: ProductionStore, explicitRefresh: boolean): Promise<AIReqCatalogue> {
      if (!explicitRefresh && projection) return projection;
      try {
        return synchronize(store, explicitRefresh ? "manual" : "automatic");
      } catch (error) {
        if (!explicitRefresh && projection) return projection;
        throw error;
      }
    },
  };
}
