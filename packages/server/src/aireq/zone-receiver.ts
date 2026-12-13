import { watchFile, unwatchFile } from "node:fs";
import { join } from "node:path";
import { createServiceLogger } from "@zcode/services/logger";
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
  type ReceivedCatalogue,
  type TransferPackage,
} from "./file-exchange.js";
import { syncProjectNames } from "./project-settings.js";
import type { ProductionStore } from "./production-store.js";
import type { RequirementGroup, WorkflowState } from "./workflow-state.js";

const logger = createServiceLogger("aireq.exchange");

interface WorkflowOwner {
  current(): WorkflowState;
  install(next: WorkflowState): void;
  queueShared(store: ProductionStore, next: WorkflowState, row: RequirementGroup): void;
  notify(store: ProductionStore): void;
  restore(store: ProductionStore): void;
}

export function createRedZoneReceiver(owner: WorkflowOwner) {
  let received: ReceivedCatalogue | undefined;
  let accepted: AcceptedTransfer | undefined;
  let pending: ReturnType<typeof readPendingTransfer>;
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
  ): void {
    const source = catalogueFromTransfer(packet);
    const { next, changedDocuments, activityChanged } = mergeRedSnapshot(
      owner.current(),
      packet,
      previous,
    );
    // 同样的全量数据可能每五分钟抵达；只推进传输水位，保留无变化的工作流版本。
    const unchanged =
      received &&
      !changedDocuments.length &&
      !activityChanged &&
      digestValue(source.projects) === digestValue(received.projects);
    store.db.transaction(() => {
      store.set("received-catalogue", source);
      if (unchanged) return;
      store.set("workflow", next);
      for (const row of changedDocuments) owner.queueShared(store, next, row);
    })();
    accepted = packet;
    received = source;
    updateImported(packet);
    if (unchanged) return;
    owner.install(next);
    projection = projectionForRed(source, next);
    syncProjectNames(projection.projects);
    owner.notify(store);
  }

  function finishPending(store: ProductionStore): void {
    if (!pending) return;
    // 收件文件可能已被替换或清理，必须先从本地恢复原始水位和对应正文。
    if (pending.data.sequence > (received?.sequence ?? 0)) commit(store, pending, accepted);
    promotePendingTransfer(store);
    pending = undefined;
  }

  function synchronize(store: ProductionStore): AIReqCatalogue {
    if (!projection) {
      received = store.get<ReceivedCatalogue>("received-catalogue");
      pending = readPendingTransfer(store);
      // SQLite 可能已提交，但待提交文件还未更名；此时它已是队列的正文来源。
      accepted =
        pending && pending.data.sequence === received?.sequence
          ? pending
          : readAcceptedTransfer(store);
      updateImported(accepted?.data.sequence === received?.sequence ? accepted : undefined);
      projection = projectionForRed(received, owner.current());
      syncProjectNames(projection.projects);
    }
    // 旧版在事务前覆盖接纳文件；没有旧正文可比较时，重新排队校验已有正文。
    if (accepted && accepted.data.sequence > (received?.sequence ?? 0))
      commit(store, accepted, undefined);
    finishPending(store);
    const packet = readNewTransfer(store, received);
    if (packet) {
      pending = stageTransfer(store, packet, accepted);
      finishPending(store);
    }
    return projection;
  }

  return {
    readImportedRequirement(projectId: string, irId: string): string | undefined {
      return imported.get(`${projectId}\u0000${irId}`);
    },
    start(store: ProductionStore): () => void {
      if (store.zone !== "red") throw new Error("只有红区可接收交接包。");
      const path = join(store.exchange, transferFilename);
      const receive = () => {
        try {
          synchronize(store);
        } catch (error) {
          logger.warn(undefined, "跨区交接未接纳，保留现有目录与材料。", { error });
        }
      };
      // 网络挂载的原子替换未必产生本机文件事件，按状态轮询观察最终文件。
      watchFile(path, { persistent: false, interval: 1000 }, receive);
      receive();
      // 先恢复接纳来源再投递；投递方只在写盘成功后清队列。
      owner.restore(store);
      return () => unwatchFile(path, receive);
    },
    async read(store: ProductionStore, explicitRefresh: boolean): Promise<AIReqCatalogue> {
      if (!explicitRefresh && projection) return projection;
      try {
        return synchronize(store);
      } catch (error) {
        if (!explicitRefresh && projection) return projection;
        throw error;
      }
    },
  };
}
