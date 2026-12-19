import { watchFile, unwatchFile } from "node:fs";
import { join } from "node:path";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { digestValue } from "./content-digest.js";
import { mergeRedSnapshot, projectionForRed, type AIReqCatalogue } from "./catalogue-source.js";
import {
  catalogueFromTransfer,
  confirmedRequirementBody,
  promotePendingTransfer,
  readAcceptedTransfer,
  readNewTransfer,
  readPendingTransfer,
  stageTransfer,
  transferFilename,
  type AcceptedTransfer,
  type PendingTransfer,
  type ReceivedCatalogue,
  type TransferPackage,
  type TransferSource,
} from "./file-exchange.js";
import { syncProjectNames } from "./project-settings.js";
import type { ProductionStore } from "./production-store.js";
import type { RequirementGroup, WorkflowState } from "./workflow-state.js";

const logger = createServiceLogger("aireq.exchange");

interface WorkflowOwner {
  current(): WorkflowState;
  install(next: WorkflowState): void;
  queueShared(store: ProductionStore, next: WorkflowState, row: RequirementGroup, sequence: number): void;
  notify(store: ProductionStore, source: TransferSource): void;
  restore(store: ProductionStore): void;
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
  let received: ReceivedCatalogue | undefined;
  let accepted: AcceptedTransfer | undefined;
  let pending: PendingTransfer | undefined;
  let imported = new Map<string, string>();
  let projection: AIReqCatalogue | undefined;

  function updateImported(packet: TransferPackage | undefined): void {
    imported = new Map(
      (packet?.data.projects ?? []).flatMap((project) =>
        project.requirements.flatMap((item) => {
          const body = confirmedRequirementBody(item, packet?.data.format ?? 1);
          return body
            ? [[`${project.id}\u0000${item.source.businessNo}`, body.markdown] as const]
            : [];
        }),
      ),
    );
  }

  function commit(
    store: ProductionStore,
    packet: AcceptedTransfer,
    previous: TransferPackage | undefined,
    source: TransferSource,
  ): void {
    const { sequence } = packet.data;
    const catalogue = catalogueFromTransfer(packet);
    const { next, changedDocuments, activityChanged } = receiveStep(source, "merge", sequence, () =>
      mergeRedSnapshot(owner.current(), packet, previous),
    );
    // 同样的全量数据可能每五分钟抵达；只推进传输水位，保留无变化的工作流版本。
    const unchanged =
      received &&
      !changedDocuments.length &&
      !activityChanged &&
      digestValue(catalogue.projects) === digestValue(received.projects);
    receiveStep(source, "commit", sequence, () => {
      store.db.transaction(() => {
        store.set("received-catalogue", catalogue);
        if (unchanged) return;
        store.set("workflow", next);
        for (const row of changedDocuments) owner.queueShared(store, next, row, sequence);
      })();
    });
    accepted = packet;
    received = catalogue;
    updateImported(packet);
    logger.info(undefined, "Transfer package accepted", {
      operation: "receive", source, sequence, stage: "accepted", documentCount: changedDocuments.length,
    });
    if (unchanged) return;
    owner.install(next);
    projection = projectionForRed(catalogue, next);
    syncProjectNames(projection.projects);
    owner.notify(store, source);
  }

  function finishPending(store: ProductionStore, source: TransferSource): void {
    if (!pending) return;
    const { sequence } = pending.data;
    // 收件文件可能已被替换或清理，必须先从本地恢复原始水位和对应正文。
    if (sequence > (received?.sequence ?? 0)) commit(store, pending, accepted, source);
    receiveStep(source, "promote", sequence, () => promotePendingTransfer(store));
    pending = undefined;
  }

  function synchronize(store: ProductionStore, source: TransferSource): AIReqCatalogue {
    if (!projection) {
      received = receiveStep(source, "load-watermark", undefined, () =>
        store.get<ReceivedCatalogue>("received-catalogue"),
      );
      pending = readPendingTransfer(store, source);
      // SQLite 可能已提交，但待提交文件还未更名；此时它已是队列的正文来源。
      accepted =
        pending && pending.data.sequence === received?.sequence
          ? pending
          : readAcceptedTransfer(store, source);
      updateImported(accepted?.data.sequence === received?.sequence ? accepted : undefined);
      projection = projectionForRed(received, owner.current());
      syncProjectNames(projection.projects);
    }
    // 旧版在事务前覆盖接纳文件；没有旧正文可比较时，重新排队校验已有正文。
    if (accepted && accepted.data.sequence > (received?.sequence ?? 0))
      commit(store, accepted, undefined, source);
    finishPending(store, source);
    const packet = readNewTransfer(store, received, source);
    if (packet) {
      pending = stageTransfer(store, packet, accepted, source);
      finishPending(store, source);
    }
    return projection;
  }

  return {
    readImportedRequirement(projectId: string, irId: string): string | undefined {
      return imported.get(`${projectId}\u0000${irId}`);
    },
    importedSequence(): number | undefined {
      return received?.sequence;
    },
    start(store: ProductionStore): () => void {
      if (store.zone !== "red") throw new Error("只有红区可接收交接包。");
      const path = join(store.exchange, transferFilename);
      const receive = () => {
        try {
          synchronize(store, "automatic");
        } catch {
          // 各步骤已记录诊断；监听继续保留既有目录并等待后续文件变化。
        }
      };
      // 网络挂载的原子替换未必产生本机文件事件，按状态轮询观察最终文件。
      receiveStep("automatic", "watch", undefined, () => {
        watchFile(path, { persistent: false, interval: 1000 }, receive);
      });
      receive();
      // 先恢复接纳来源再投递；投递方只在写盘成功后清队列。
      owner.restore(store);
      return () => unwatchFile(path, receive);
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
