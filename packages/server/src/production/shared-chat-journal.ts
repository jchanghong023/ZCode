import type { SessionUsageState } from "@zcode/shared/zcode-protocol-v4";
import type { ProductionStore } from "../aireq/contract.js";
import { ompHasPendingWork } from "./omp-native-events.js";
import type { OmpSubagents } from "./omp-subagents.js";
import type { OmpSessionManager, SdkModules } from "./omp-sdk.js";
import {
  TuiChatHistory,
  TuiChatConflict,
  tuiChatFileVersion,
  type TuiChatSource,
} from "./tui-chat-history.js";

// SDK disposal writes its exit breadcrumb before manager.close() releases the
// native writer. Stamp the existing Web projection at that boundary, not after
// another process could have changed the journal.
type StampedSource = Required<Pick<TuiChatSource, "root" | "file" | "nativeId" | "version">>;
type StatusCheckpoint = { leaf: string | null; usage: SessionUsageState };
// Settled SDK background work advances the usage checkpoint, not the replayed row leaf.
type SharedProjection = {
  leaf: string | null;
  status?: StatusCheckpoint;
  stop(): void;
  publish(closing?: boolean): Promise<void>;
};
const sharedClosePublishers = new WeakMap<OmpSessionManager, SharedProjection>();

type SharedWriter = {
  root: string;
  file: string;
  nativeId: string;
  publish(source: StampedSource): void;
  publishStatus?(source: StampedSource, usage: SessionUsageState): void;
  watchStatus?(capture: (usage: SessionUsageState) => Promise<void>): () => void;
};

export function trackSharedProjection(
  manager: OmpSessionManager,
  writer: SharedWriter,
  leaf: string | null,
) {
  const { file, nativeId, root } = writer;
  let stopped = false;
  let unwatch: (() => void) | undefined;
  const matchesLeaf = (id: string | null) => {
    if (manager.getSessionFile() !== file || manager.getHeader()?.id !== nativeId) return false;
    if (manager.getLeafId() === id) return true;
    const leaf = manager.getLeafEntry();
    return leaf?.type === "custom" && leaf.customType === "session_exit" && leaf.parentId === id;
  };
  const projection: SharedProjection = {
    leaf,
    stop() {
      stopped = true;
      unwatch?.();
    },
    async publish(closing = false) {
      const current = () =>
        (closing || !stopped) && sharedClosePublishers.get(manager) === projection;
      const status = projection.status;
      if (!current() || (!matchesLeaf(projection.leaf) && !(status && matchesLeaf(status.leaf))))
        return;
      await manager.flush();
      const version = await tuiChatFileVersion(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined; // An empty draft may not materialize a native journal.
      });
      if (!version || !current()) return;
      const source = { root, file, nativeId, version: version.key };
      if (matchesLeaf(projection.leaf)) writer.publish(source);
      if (status && projection.status === status && matchesLeaf(status.leaf))
        writer.publishStatus?.(source, status.usage);
    },
  };
  if (!sharedClosePublishers.has(manager)) {
    const close = manager.close;
    manager.close = async () => {
      const projection = sharedClosePublishers.get(manager);
      projection?.stop();
      manager.close = close;
      try {
        await projection?.publish(true);
      } finally {
        sharedClosePublishers.delete(manager);
        await close.call(manager);
      }
    };
  }
  sharedClosePublishers.get(manager)?.stop();
  sharedClosePublishers.set(manager, projection);
  unwatch = writer.watchStatus?.(async (usage) => {
    const leaf = manager.getLeafId();
    if (stopped || leaf === projection.leaf || leaf === projection.status?.leaf) return;
    projection.status = { leaf, usage };
    await projection.publish();
  });
  return projection;
}

export async function renameSharedJournal(
  manager: OmpSessionManager,
  source: TuiChatSource & { file: string },
  title: string,
): Promise<TuiChatSource | undefined> {
  const { key: before } = await tuiChatFileVersion(source.file);
  const previousLeaf = manager.getLeafId();
  await manager.setSessionName(title, "user");
  await manager.flush();
  const entry = manager.getLeafEntry();
  if (
    before !== source.version ||
    entry?.type !== "title_change" ||
    entry.parentId !== previousLeaf
  )
    return;
  const leaf = manager.getLeafId();
  const { key: version } = await tuiChatFileVersion(source.file);
  if (manager.getLeafId() !== leaf) return;
  const projection = sharedClosePublishers.get(manager);
  if (projection?.leaf === previousLeaf) projection.leaf = leaf;
  if (projection?.status?.leaf === previousLeaf) projection.status.leaf = leaf;
  return {
    ...source,
    version,
    ...(source.statusVersion === before && { statusVersion: version }),
  };
}

export async function deleteChatJournal(
  sdk: SdkModules,
  store: ProductionStore,
  subagents: OmpSubagents,
  sessionId: string,
  directory: string,
  source?: TuiChatSource,
) {
  const key = JSON.stringify(["chat", sessionId, null]);
  const owner = subagents.getOwner(key);
  if (owner) {
    if (owner.active || owner.pendingChildren.size || ompHasPendingWork(owner.session))
      throw new TuiChatConflict("会话仍有任务在运行。");
    await subagents.disposeOwner(key, owner);
  }
  const file = source ? source.file : store.get<string>("omp-file:" + key);
  // 首发失败且没有原生日志绑定时，只需要删除 Web 会话记录；有绑定仍须验证写权。
  if (!file) return;
  // 与 TUI /delete 共用 SDK 的日志及关联文件删除操作，路径只取自服务端绑定。
  const manager = source
    ? (await new TuiChatHistory(sdk).open({ ...source, file }, directory, sessionId, true))?.manager
    : await sdk.SessionManager.open(file, undefined, undefined, { throwIfMissing: true });
  if (!manager) throw new TuiChatConflict("无法打开原 OMP 会话。");
  try {
    if (manager.isOwnedElsewhere()) throw new TuiChatConflict("OMP 会话当前不可写。");
    await manager.dropSession(file);
  } finally {
    await manager.close();
  }
  if (!source) store.set("omp-file:" + key, null);
}
