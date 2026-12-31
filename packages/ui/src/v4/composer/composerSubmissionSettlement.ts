import { logger } from "@/logger.js";
import { appendPromptHistoryEntry } from "@/lib/promptHistory.js";
import { persistPromptHistoryEntries, readPromptHistoryEntries } from "@/lib/promptHistoryStorage.js";
import type { ConversationSelectionReference } from "@/lib/conversationSelectionReference.js";
import type { PendingCommandRegistry, PendingCommandResolution } from "@/v4/pendingCommandRegistry.js";
import type {
  ComposerSubmissionDraftTransaction,
  ComposerSubmissionDraftTransactionResult,
} from "@/v4/composer/useDraftConfigControl.js";

export interface SubmittedComposerContent {
  attachmentIds: readonly string[];
  conversationSelections?: readonly ConversationSelectionReference[];
  pptxElements?: readonly { id: string }[];
}

interface EditorRevision {
  scopeToken: symbol;
  revision: number;
}

export interface UnsettledComposerSubmission extends SubmittedComposerContent {
  commandId: string;
  /** 未恢复原文时仍需核对附件和输入历史，但无权清除任何正文。 */
  text: string | undefined;
  restoredAt?: EditorRevision;
}

type SettledListener = (submission: UnsettledComposerSubmission) => void;

interface TrackedSubmission {
  submission: UnsettledComposerSubmission;
  settled: boolean;
  unsubscribe: () => void;
  /** 首发晋升会换 scope key；条目随晋升迁移，投递只认这个字段。 */
  scopeKey: string;
}

const trackedByScope = new Map<string, TrackedSubmission>();
const listenersByScope = new Map<string, Set<SettledListener>>();

function isAuthoritativeResolution(resolution: PendingCommandResolution): boolean {
  return resolution === "accepted" || resolution === "duplicate" || resolution === "authoritative";
}

function deliver(tracked: TrackedSubmission): void {
  const scopeKey = tracked.scopeKey;
  const listeners = listenersByScope.get(scopeKey);
  if (!listeners || listeners.size === 0) return;
  // 一次结算只消费一次：投递给当前挂载的 composer 后即从账本移除。
  trackedByScope.delete(scopeKey);
  for (const listener of listeners) applyAcceptance(() => listener(tracked.submission));
}

function applyAcceptance(apply: () => void) {
  try {
    apply();
  } catch (error) {
    // 本地清理失败不应中断原命令回执的提交，或触发再次发送。
    logger.warn("[v4-composer] 已接纳输入的草稿清理失败", error);
  }
}

/**
 * 登记一条"正文已恢复回草稿、命令仍在等待权威结论"的提交。
 * 同一 scope 只保留最近一次提交：更早的提交若仍未结算，其正文已被后一次提交覆盖或消费。
 */
export function trackUnsettledComposerSubmission(
  registry: PendingCommandRegistry,
  scopeKey: string,
  submission: UnsettledComposerSubmission,
  onAccepted?: () => void,
  settleAttachments?: (accepted: boolean) => void,
): void {
  trackedByScope.get(scopeKey)?.unsubscribe();
  const tracked: TrackedSubmission = {
    submission,
    settled: false,
    unsubscribe: () => undefined,
    scopeKey,
  };
  trackedByScope.set(scopeKey, tracked);
  // 必须订阅实际登记该命令的账本；页内命令不会向旧的持久账本投递结算。
  tracked.unsubscribe = registry.subscribeResolution(
    submission.commandId,
    (resolution) => {
      if (trackedByScope.get(tracked.scopeKey) !== tracked) return;
      settleAttachments?.(isAuthoritativeResolution(resolution));
      if (!isAuthoritativeResolution(resolution)) {
        // 明确失败或 discarded：原文继续留在草稿；unknown 不会产生结算通知。
        trackedByScope.delete(tracked.scopeKey);
        return;
      }
      // 历史必须随权威结论落盘，不等编辑器重挂，也不把未确认草稿写入历史。
      onAccepted?.();
      tracked.settled = true;
      deliver(tracked);
    },
  );
}

/**
 * composer 回填草稿后调用：若该 scope 的提交已被权威接管则同步投递，否则等待结算。
 * 返回取消订阅函数；组件卸载时取消，账本中的提交继续等待下一次挂载。
 */
export function subscribeComposerSubmissionSettled(
  scopeKey: string,
  listener: SettledListener,
): () => void {
  const listeners = listenersByScope.get(scopeKey) ?? new Set<SettledListener>();
  listeners.add(listener);
  listenersByScope.set(scopeKey, listeners);
  const tracked = trackedByScope.get(scopeKey);
  if (tracked?.settled) deliver(tracked);
  return () => {
    const current = listenersByScope.get(scopeKey);
    current?.delete(listener);
    if (current?.size === 0) listenersByScope.delete(scopeKey);
  };
}

/**
 * 首发 accepted 后同一 composer 会从草稿 scope 晋升到会话 scope。
 * 账本条目必须随晋升换键，否则结算到达时新 scope 没有对应条目、旧 scope 又没有监听者。
 */
export function remapUnsettledComposerSubmission(fromScopeKey: string, toScopeKey: string): void {
  if (fromScopeKey === toScopeKey) return;
  const tracked = trackedByScope.get(fromScopeKey);
  if (!tracked) return;
  trackedByScope.delete(fromScopeKey);
  tracked.scopeKey = toScopeKey;
  trackedByScope.set(toScopeKey, tracked);
  if (tracked.settled) deliver(tracked);
}

function recordPrompt(scopeKey: string, prompt: string) {
  if (!prompt) return;
  const history = readPromptHistoryEntries(scopeKey);
  if (history.at(-1) === prompt) return;
  const entries = appendPromptHistoryEntry(history, prompt);
  persistPromptHistoryEntries(scopeKey, entries);
  return entries;
}

/**
 * 回执和发送 Promise 谁先给出结论都只结算一次。传输中断不是拒绝：
 * 先归还草稿，再把原命令交给页内账本，不让旧编辑器和恢复后的编辑器同时消费回执。
 */
export function beginComposerSubmission({
  registry,
  scopeKey,
  historyKey,
  text,
  content,
  transaction,
  settleAttachments,
  onRestore,
  onAccept,
}: {
  registry: PendingCommandRegistry;
  scopeKey: string;
  historyKey: string;
  text: string;
  content: SubmittedComposerContent;
  transaction: ComposerSubmissionDraftTransaction;
  settleAttachments?: (accepted: boolean) => void;
  onRestore: (result: ComposerSubmissionDraftTransactionResult) => EditorRevision;
  onAccept: (
    result: ComposerSubmissionDraftTransactionResult,
    commandId: string | null,
    history: readonly string[] | undefined,
  ) => void;
}) {
  let commandId: string | null = null;
  let unsubscribe: (() => void) | undefined;
  const prompt = text.trim();

  let closed = false;
  const finish = (outcome: "accepted" | "declined" | "interrupted") => {
    if (closed) return;
    closed = true;
    unsubscribe?.();
    if (outcome !== "interrupted" || !commandId) settleAttachments?.(outcome === "accepted");
    if (outcome === "accepted") {
      applyAcceptance(() => {
        const result = transaction.finalize();
        if (result) onAccept(result, commandId, recordPrompt(historyKey, prompt));
      });
      return;
    }
    const result = transaction.restore();
    transaction.release();
    const restoredAt = onRestore(result);
    if (outcome === "interrupted" && commandId) {
      trackUnsettledComposerSubmission(
        registry,
        scopeKey,
        { ...content, commandId, text: result.applied ? text : undefined, restoredAt },
        () => recordPrompt(historyKey, prompt),
        settleAttachments,
      );
    }
  };

  return {
    onCommandCreated(id: string) {
      commandId = id;
      unsubscribe = registry.subscribeResolution(id, (resolution) => {
        finish(isAuthoritativeResolution(resolution) ? "accepted" : "declined");
      });
    },
    finish,
  };
}

/** 原编辑器有精确的版本；重挂后只能匹配当时回填的原文，不能拿其他草稿的版本作比较。 */
export function matchesRestoredSubmission(
  submission: UnsettledComposerSubmission,
  editor: EditorRevision,
  restoredText: string,
  restoredRevision: number,
  currentText: string,
): boolean {
  if (submission.text === undefined) return false;
  if (submission.restoredAt?.scopeToken === editor.scopeToken) {
    return submission.restoredAt.revision === editor.revision;
  }
  return (
    submission.text === restoredText &&
    (editor.revision === restoredRevision || currentText === submission.text)
  );
}
