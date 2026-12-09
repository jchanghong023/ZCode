import { watchFile, unwatchFile } from "node:fs";
import { join } from "node:path";
import { createServiceLogger } from "@zcode/services/logger";
import { digestValue } from "./content-digest.js";
import { mergeRedSnapshot, projectionForRed, type AIReqCatalogue } from "./catalogue-source.js";
import {
  catalogueFromTransfer,
  mergeAcceptedMarkdown,
  readAcceptedTransfer,
  readNewTransfer,
  transferFilename,
  writeAcceptedTransfer,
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
  let accepted: TransferPackage | undefined;
  let imported = new Map<string, string>();
  let projection: AIReqCatalogue | undefined;
  let recovering = false;

  function updateImported(packet: TransferPackage | undefined): void {
    imported = new Map(
      (packet?.data.projects ?? []).flatMap((project) =>
        project.requirements
          .filter((item) => item.markdown !== undefined)
          .map((item) => [`${project.id}\u0000${item.source.businessNo}`, item.markdown!] as const),
      ),
    );
  }

  function synchronize(store: ProductionStore): AIReqCatalogue {
    if (!projection) {
      received = store.get<ReceivedCatalogue>("received-catalogue");
      accepted = readAcceptedTransfer(store);
      // 写盘已完成但水位未提交时，重收的正文相同也必须补投递配置目录。
      recovering =
        accepted !== undefined &&
        (received === undefined || accepted.data.sequence > received.sequence);
      updateImported(recovering ? undefined : accepted);
      projection = projectionForRed(received, owner.current());
      syncProjectNames(projection.projects);
    }
    const packet = readNewTransfer(store, received);
    if (!packet || (recovering && accepted && packet.data.sequence < accepted.data.sequence))
      return projection;
    const merged = mergeAcceptedMarkdown(packet, accepted);
    const source = catalogueFromTransfer(packet);
    const { next, changedDocuments, activityChanged } = mergeRedSnapshot(
      owner.current(),
      merged,
      accepted,
      recovering,
    );
    // 正文先落盘再提交水位；崩溃后重收同一序号会得到相同的已接纳正文。
    writeAcceptedTransfer(store, merged);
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
    accepted = merged;
    received = source;
    updateImported(accepted);
    recovering = false;
    if (unchanged) return projection;
    owner.install(next);
    projection = projectionForRed(source, next);
    syncProjectNames(projection.projects);
    owner.notify(store);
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
