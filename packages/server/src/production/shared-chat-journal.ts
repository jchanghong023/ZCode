import { realpath } from "node:fs/promises";
import { join } from "node:path";
import type { SessionUsageState } from "@zcode/shared/zcode-protocol-v4";
import type { InstanceStore } from "./instance-store.js";
import { sameJournal } from "./omp-child-journal.js";
import { ompHasPendingWork } from "./omp-native-events.js";
import type { OmpSubagents } from "./omp-subagents.js";
import type { OmpSessionManager, SdkModules } from "./omp-sdk.js";
import {
  TuiChatHistory,
  TuiChatConflict,
  sessionFileWithin,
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

export function discussionJournalDirectory(store: InstanceStore): string {
  return join(store.root, "omp-sessions", "discussion");
}

export interface SharedRenameTarget {
  source: TuiChatSource;
  directory: string;
  sessionId: string;
}

export async function renameStoredJournal(
  sdk: SdkModules,
  store: InstanceStore,
  subagents: OmpSubagents,
  key: string,
  title: string,
  shared: SharedRenameTarget | undefined,
  managedDiscussion: boolean,
): Promise<TuiChatSource | undefined> {
  const owner = subagents.getOwner(key);
  if (owner?.closing) await owner.closing;
  const live = owner && subagents.getOwner(key) === owner && !owner.session.isDisposed ? owner : undefined;
  if (shared?.source.file) {
    const source = { ...shared.source, file: shared.source.file };
    if (live) {
      if (
        live.sessionId !== shared.sessionId ||
        live.nativeId !== source.nativeId ||
        !(await sameJournal(live.file, source.file)) ||
        live.session.sessionManager.isOwnedElsewhere()
      )
        throw new TuiChatConflict("OMP 会话当前不可写，请稍后重试。");
      return renameSharedJournal(live.session.sessionManager, source, title);
    }
    const writer = (await new TuiChatHistory(sdk).open(
      source, shared.directory, shared.sessionId, true,
    ))?.manager;
    if (!writer) throw new Error("OMP 会话未取得写入权限。");
    try {
      return await renameSharedJournal(writer, source, title);
    } finally {
      await writer.close();
    }
  }
  if (live) {
    if (live.session.sessionManager.isOwnedElsewhere())
      throw new TuiChatConflict("OMP 会话当前不可写，请稍后重试。");
    await live.session.setSessionName(title, "user");
    await live.session.sessionManager.flush();
    return;
  }
  const binding = store.get<string>("omp-file:" + key);
  if (!binding) return;
  const root = managedDiscussion ? discussionJournalDirectory(store) : undefined;
  const file = root ? await sessionFileWithin(root, join(root, binding)) : binding;
  const manager = await sdk.SessionManager.open(file, undefined, undefined, { throwIfMissing: true });
  try {
    await manager.setSessionName(title, "user");
  } finally {
    await manager.close();
  }
}

/**
 * 删除只清理服务端绑定的原生日志：日志或项目目录被外部移除（ENOENT）时按已删除处理，
 * 不因此阻止清理；权限等无法确认的故障仍上报，不吞错。
 */
export async function dropChatJournalFile(
  sdk: SdkModules,
  root: string,
  file: string,
  binding?: { directory: string; nativeId?: string },
): Promise<void> {
  const actual = await sessionFileWithin(root, file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!actual) return;
  const manager = await sdk.SessionManager.open(actual, undefined, undefined, {
    readOnly: false,
    throwIfMissing: true,
    runtimeOwnership: true,
    suppressBreadcrumb: true,
  }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    // 与写模式 open 一致：TUI 正在使用时给出可理解的占用提示。
    if (error instanceof Error && /another live omp (?:owner|process)/.test(error.message))
      throw new TuiChatConflict(TuiChatConflict.busyMessage);
    throw error;
  });
  if (!manager) return;
  try {
    const header = manager.getHeader();
    // TUI 共用会话保留既有身份与工作区隔离；目录已不存在时放行删除，其余校验失败仍拒绝。
    if (binding?.nativeId && header?.id !== binding.nativeId)
      throw new TuiChatConflict("OMP 会话已变更，请刷新后重试。");
    if (binding) {
      const cwd = await realpath(header?.cwd ?? "").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (cwd !== undefined && cwd !== binding.directory)
        throw new TuiChatConflict("OMP 会话已变更，请刷新后重试。");
    }
    // 新版 SDK 在申请写租约时才报告占用，删除与续写都应提示用户先释放原会话。
    if (manager.isOwnedElsewhere())
      throw new TuiChatConflict(binding ? TuiChatConflict.busyMessage : "OMP 会话当前不可写。");
    await manager.dropSession(actual);
  } finally {
    await manager.close();
  }
}

export async function deleteChatJournal(
  sdk: SdkModules,
  store: InstanceStore,
  subagents: OmpSubagents,
  sessionId: string,
  directory: string,
  source?: TuiChatSource,
) {
  const key = JSON.stringify(["chat", sessionId, null]);
  const owner = subagents.getOwner(key);
  if (owner) {
    if (
      owner.active ||
      owner.pendingChildren.size ||
      ompHasPendingWork(owner.session) ||
      owner.hasTeamWork?.()
    )
      throw new TuiChatConflict("会话仍有任务在运行。");
    await subagents.disposeOwner(key, owner);
  }
  const file = source ? source.file : store.get<string>("omp-file:" + key);
  // 首发失败且没有原生日志绑定时，只需要删除 Web 会话记录；有绑定仍须验证写权。
  if (!file) return;
  // 与 TUI /delete 共用 SDK 的日志及关联文件删除操作，路径只取自服务端绑定。
  // 删除是清理操作：项目目录或日志可能已被外部移除，不要求会话仍可打开。
  const root = new TuiChatHistory(sdk).root;
  await dropChatJournalFile(sdk, root, file, source && { directory, nativeId: source.nativeId });
  if (!source) store.set("omp-file:" + key, null);
}
