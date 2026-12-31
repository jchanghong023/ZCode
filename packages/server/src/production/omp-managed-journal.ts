import { lstat, mkdir } from "node:fs/promises";
import { isAbsolute, join, posix, relative, sep, win32 } from "node:path";
import type { InstanceStore } from "./instance-store.js";
import type { OmpJournal } from "./omp-subagents.js";

export type ParentJournal = OmpJournal & { nativeId: string };

export function businessDirectory(store: InstanceStore) {
  return join(store.root, "omp-sessions", "aireq");
}

function invalidJournal() {
  return Object.assign(new Error("OMP 会话不在当前会话目录内或原生身份不匹配。"), {
    code: "OMP_JOURNAL_MISMATCH",
  });
}

export async function prepareBusinessDirectory(store: InstanceStore) {
  for (const dir of [join(store.root, "omp-sessions"), businessDirectory(store)]) {
    await mkdir(dir, { recursive: true });
    if (!(await lstat(dir)).isDirectory()) throw invalidJournal();
  }
}

export async function managedJournalFile(rootDir: string, scope: "discussion" | "aireq", file: string) {
  const suffix = relative(join(rootDir, "omp-sessions", scope), file);
  if (!suffix || suffix === ".." || suffix.startsWith(".." + sep) || isAbsolute(suffix)) return;
  const components = ["omp-sessions", scope, ...suffix.split(sep)];
  let path = rootDir;
  for (const part of components.slice(0, -1)) {
    path = join(path, part);
    // 逐层拒绝目录链接，不跟随复制后的链接返回旧根。
    if (!(await lstat(path)).isDirectory()) return;
  }
  const actual = join(path, components.at(-1)!);
  const info = await lstat(actual);
  if (info.isFile() && actual.endsWith(".jsonl")) return { actual, info };
}

export function storedBusinessJournal(store: InstanceStore, file: string, nativeId: string): ParentJournal {
  const name = relative(businessDirectory(store), file);
  if (!nativeId || !name.endsWith(".jsonl") || isAbsolute(name) || name.startsWith(".." + sep))
    throw invalidJournal();
  return { file: name, nativeId, recordedPath: file };
}

// 旧绝对路径只作子日志关联证据。按完整受管目录段迁移，不访问旧根或用 basename 猜测。
export function currentBusinessJournal<T extends OmpJournal>(store: InstanceStore, journal: T): T | undefined {
  const { file } = journal;
  const path = /^[A-Za-z]:[\\/]|^\\\\/u.test(file) ? win32 : posix;
  const absolute = path.isAbsolute(file);
  const parts = file.split(/[\\/]/u);
  if (absolute) {
    const marker = parts.lastIndexOf("omp-sessions");
    if (marker < 1 || parts[marker + 1] !== "aireq" || parts.includes("..") || parts.includes(".")) return;
    parts.splice(0, marker + 2);
  }
  if (!file.endsWith(".jsonl") || parts.some((part) => !part || part === "." || part === ".." || part.includes(":"))) return;
  const current = join(businessDirectory(store), ...parts);
  if (absolute && file === current) return journal;
  return { ...journal, file: current, ...(absolute && { recordedPath: file }) };
}

export async function businessBinding(store: InstanceStore, key: string, binding: string | ParentJournal) {
  const legacy = typeof binding === "string";
  const journal = currentBusinessJournal<OmpJournal>(store, legacy ? { file: binding } : binding);
  if (!journal || !(await managedJournalFile(store.root, "aireq", journal.file))) throw invalidJournal();
  if (legacy) {
    // 旧 omp-file 未存 ID，从同一业务会话、同一原始文件的评审或回合登记中核对。
    const review = store.get<ParentJournal>("omp-review-parent:" + key);
    if (review?.file === binding) journal.nativeId = review.nativeId;
    const [scope, sessionId] = JSON.parse(key) as [string, string];
    const prefix = "omp-turn-journal:" + JSON.stringify([scope, sessionId]).slice(0, -1) + ",";
    for (const [, turn] of store.entries<OmpJournal>(prefix)) {
      if (turn.file !== binding || !turn.nativeId) continue;
      if (journal.nativeId && journal.nativeId !== turn.nativeId) throw invalidJournal();
      journal.nativeId = turn.nativeId;
    }
  }
  if (!journal.nativeId && (!legacy || journal.file !== binding)) throw invalidJournal();
  return journal;
}

export function verifyBusinessParent(journal: OmpJournal, id: string | undefined) {
  if (!id || (journal.nativeId && journal.nativeId !== id)) throw invalidJournal();
}
