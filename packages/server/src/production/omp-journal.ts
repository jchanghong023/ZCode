import { realpath } from "node:fs/promises";
import { isAbsolute, join, posix, relative, sep, win32 } from "node:path";
import type { InstanceStore } from "./instance-store.js";
import { businessBinding, verifyBusinessParent, type ParentJournal } from "./omp-managed-journal.js";
import { storedDiscussionNamespace } from "./native-storage.js";
import type { SdkModules } from "./omp-sdk.js";
import type { OmpSubagents } from "./omp-subagents.js";

export class OmpJournalBusy extends Error {}

export async function sessionFileWithin(root: string, file: string): Promise<string> {
  const actual = await realpath(file);
  const fromRoot = relative(root, actual);
  if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(".." + sep) || isAbsolute(fromRoot))
    throw new Error("OMP 会话不在当前会话目录内。");
  return actual;
}

export function discussionJournalDirectory(store: InstanceStore): string {
  return join(store.root, "omp-sessions", "discussion");
}

export function legacyDiscussionJournalPath(store: InstanceStore, journal: string): string | undefined {
  const namespace = storedDiscussionNamespace(store);
  if (!namespace) return;
  const path = /^[A-Za-z]:[\\/]|^\\\\/u.test(namespace.workspacePath) ? win32 : posix;
  // SQLite 只保存此受管日志在区内的相对路径；不能借旧根映射任意绝对路径或穿越目录。
  const parts = journal.split(/[\\/]/u);
  if (parts.some((part) => !part || part === "." || part === ".." || part.includes(":")))
    return;
  return path.join(path.dirname(namespace.workspacePath), "omp-sessions", "discussion", ...parts);
}

export async function renameStoredJournal(
  sdk: SdkModules,
  store: InstanceStore,
  subagents: OmpSubagents,
  key: string,
  title: string,
): Promise<void> {
  const owner = subagents.getOwner(key);
  if (owner?.closing) await owner.closing;
  const live = owner && subagents.getOwner(key) === owner && !owner.session.isDisposed ? owner : undefined;
  if (live) {
    if (live.session.sessionManager.isOwnedElsewhere())
      throw new OmpJournalBusy("OMP 会话当前不可写，请稍后重试。");
    await live.session.setSessionName(title, "user");
    await live.session.sessionManager.flush();
    return;
  }
  const binding = store.get<string | ParentJournal>("omp-file:" + key);
  if (!binding) return;
  const journal = await businessBinding(store, key, binding);
  const manager = await sdk.SessionManager.open(journal.file, undefined, undefined, { throwIfMissing: true });
  try {
    verifyBusinessParent(journal, manager.getHeader()?.id);
    await manager.setSessionName(title, "user");
  } finally {
    await manager.close();
  }
}

