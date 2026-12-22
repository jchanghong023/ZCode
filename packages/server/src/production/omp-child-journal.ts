import { lstat, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, posix, relative, sep, win32 } from "node:path";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { diagnosticOperationId } from "../diagnostic-operation.js";
import { matchesParentJournal, scoutJournalStatus } from "./omp-native-events.js";
import type { SdkModules } from "./omp-sdk.js";
import type { OmpSubagentTarget } from "./omp-subagents.js";

const logger = createServiceLogger("omp-child-journal");

export const scoutId = /^[A-Za-z0-9_-]+$/;

export function sameJournal(file: string, expected: string): Promise<boolean> | true {
  if (!relative(file, expected)) return true;
  return Promise.all([realpath(file), realpath(expected)]).then(
    ([current, bound]) => !relative(current, bound),
    () => false,
  );
}

export interface OmpSubagentIdentity {
  agentId: string;
  rootSessionId: string;
  rootSessionFile: string;
  sessionId: string;
  sessionFile: string;
  leaf: string | null;
}

export function readJournal(sdk: SdkModules, file: string) {
  return sdk.SessionManager.open(file, undefined, undefined, {
    readOnly: true,
    throwIfMissing: true,
    suppressBreadcrumb: true,
  });
}

function matchesRecordedPath(reference: string, expected: string): boolean {
  const path = /^[A-Za-z]:[\\/]|^\\\\/u.test(expected) ? win32 : posix;
  const normalized = path === win32 ? reference.replaceAll("/", "\\") : reference;
  return path.isAbsolute(normalized) && path.normalize(normalized) === normalized &&
    !path.relative(expected, normalized);
}

async function managedJournalFile(rootDir: string, file: string) {
  const suffix = relative(join(rootDir, "omp-sessions", "discussion"), file);
  if (!suffix || suffix === ".." || suffix.startsWith(".." + sep) || isAbsolute(suffix)) return;
  const components = ["omp-sessions", "discussion", ...suffix.split(sep)];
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

async function canonicalJournal(
  rootDir: string,
  scope: OmpSubagentTarget["scope"],
  file: string,
) {
  const root = await realpath(join(rootDir, "omp-sessions", scope));
  const actual = await realpath(file);
  const fromRoot = relative(root, actual);
  if (
    !fromRoot ||
    fromRoot === ".." ||
    fromRoot.startsWith(".." + sep) ||
    isAbsolute(fromRoot) ||
    !actual.endsWith(".jsonl") ||
    !(await stat(actual)).isFile()
  )
    return;
  return actual;
}

export async function openSubagentTranscript(
  sdk: SdkModules,
  rootDir: string,
  assignment: OmpSubagentTarget,
) {
  const { scope, journal } = assignment;
  // SDK AgentId 是 basename，而 RPC 名册 ID 永远不会进入文件路径。
  if (!/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(assignment.agentId)) return null;
  let stage = "resolve-parent";
  try {
    const managed = assignment.managedDiscussion;
    const parent = managed
      ? (await managedJournalFile(rootDir, journal.file))?.actual
      : await canonicalJournal(rootDir, scope, journal.file);
    if (!parent) return null;
    stage = "resolve-child";
    const direct = join(parent.slice(0, -".jsonl".length), `${assignment.agentId}.jsonl`);
    const child = managed ? direct : await realpath(direct);
    if (relative(direct, child)) return null;
    const childInfo = managed ? (await managedJournalFile(rootDir, child))?.info : await stat(child);
    if (!childInfo?.isFile()) return null;
    stage = "read-parent";
    const parentManager = await readJournal(sdk, parent);
    let parentId: string;
    try {
      const header = parentManager.getHeader();
      if (!header || (journal.nativeId && header.id !== journal.nativeId)) return null;
      if (
        assignment.scout &&
        (assignment.ambiguous ||
          journal.nativeId !== header.id ||
          !scoutId.test(assignment.agentId) ||
          !scoutJournalStatus(parentManager.getEntries(), assignment.agentId, header.id))
      )
        return null;
      parentId = header.id;
    } finally {
      await parentManager.close();
    }
    stage = "read-child";
    const manager = await readJournal(sdk, child);
    let handedOff = false;
    try {
      const header = manager.getHeader();
      if (!header?.id || header.id === parentId || !header.parentSession) return null;
      const reference = header.parentSession;
      // 迁根的绝对引用只与服务端登记的完整路径比较，并须先核对新根父日志中的同一原生 ID。
      // 不尝试对历史引用 realpath，也不按文件名或原路径是否存在来认领子日志。
      const matches = managed
        ? reference === parentId || matchesRecordedPath(reference, parent) ||
          (journal.nativeId === parentId && journal.recordedPath !== undefined &&
            matchesRecordedPath(reference, journal.recordedPath))
        : await matchesParentJournal(reference, parentId, parent);
      if (!matches) return null;
      let hasCallLink = false;
      for (const entry of manager.getEntries()) {
        if (entry.type !== "session_init" || entry.parentToolCallId === undefined) continue;
        if (entry.parentToolCallId !== assignment.parentToolCallId) return null;
        hasCallLink = true;
      }
      // 可重用的 AgentId 在缺少调用级凭据时无法安全绑定多个实际分配。
      if (!hasCallLink && assignment.ambiguous) return null;
      const identity: OmpSubagentIdentity = {
        agentId: assignment.agentId,
        rootSessionId: parentId,
        rootSessionFile: parent,
        sessionId: header.id,
        leaf: manager.getLeafId(),
        sessionFile: child,
      };
      handedOff = true;
      return { manager, identity, childInfo };
    } finally {
      if (!handedOff) await manager.close();
    }
  } catch (cause) {
    // 日志尚未落地或任务退出后消失属于正常不可用；其他读失败保留脱敏诊断。
    const error = diagnosticError(cause);
    if (error.code !== "ENOENT")
      logger.warn(undefined, "OMP child journal failed", {
        operation: "open-subagent-transcript",
        stage,
        scope,
        sessionId: diagnosticOperationId(assignment.sessionId),
        parentToolCallId: diagnosticOperationId(assignment.parentToolCallId),
        agentId: diagnosticOperationId(assignment.agentId),
        error,
      });
    return null;
  }
}
