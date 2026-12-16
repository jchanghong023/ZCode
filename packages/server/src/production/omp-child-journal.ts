import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { matchesParentJournal, scoutJournalStatus } from "./omp-native-events.js";
import type { SdkModules } from "./omp-sdk.js";
import type { OmpSubagentTarget } from "./omp-subagents.js";

export const scoutId = /^[A-Za-z0-9_-]+$/;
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

async function canonicalJournal(
  sdk: SdkModules,
  rootDir: string,
  scope: OmpSubagentTarget["scope"],
  file: string,
  tui: boolean,
) {
  const root = await realpath(tui ? sdk.getSessionsDir() : join(rootDir, "omp-sessions", scope));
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
  const { scope, journal, tui } = assignment;
  // SDK AgentId 是 basename，而 RPC 名册 ID 永远不会进入文件路径。
  if (!/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(assignment.agentId)) return null;
  try {
    const parent = await canonicalJournal(sdk, rootDir, scope, journal.file, tui);
    if (!parent) return null;
    const direct = join(parent.slice(0, -".jsonl".length), `${assignment.agentId}.jsonl`);
    const child = await realpath(direct);
    if (relative(direct, child)) return null;
    const childInfo = await stat(child);
    if (!childInfo.isFile()) return null;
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
    const manager = await readJournal(sdk, child);
    let handedOff = false;
    try {
      const header = manager.getHeader();
      if (!header?.id || header.id === parentId || !header.parentSession) return null;
      if (!(await matchesParentJournal(header.parentSession, parentId, parent))) return null;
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
  } catch {
    // 日志尚未落地、正在切换或不可读：只返回不可用，不传播含路径的 SDK 错误。
    return null;
  }
}
