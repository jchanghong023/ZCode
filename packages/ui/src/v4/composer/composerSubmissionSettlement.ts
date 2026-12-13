// Bug 根因（R3A-B-07）：ACK 丢失时远端 ChannelClient dispose 会先 reject 在途 sendText，
// ConversationComposer 把提交正文恢复回草稿；同一时刻 tab 失去 remoteSessionId，
// V4PaneConversationProvider 返回 null，整棵 SessionPane 连同 composer 一起卸载。
// 原实现里"命令被权威接管后清空 composer"的订阅只活在组件闭包里，卸载即丢失；
// 重连后新 composer 从草稿回填原文，权威 projection 到达时已无人监听，正文残留，
// 用户再点发送就产生第二次归属。
//
// 修复：把"已恢复到草稿、但命令尚未结算"的提交交给这个模块级账本持有，对 registry 的
// 订阅不随组件实例消亡；任意一次挂载的 composer 回填草稿后向本模块认领结算。
// 账本只存在 renderer 内存中，不进入草稿持久化或协议，
// 也不重放命令；它只负责把 registry 已给出的权威结论送达到当前持有该正文的 composer。
import type { PendingCommandRegistry, PendingCommandResolution } from "@/v4/pendingCommandRegistry.js";

export interface UnsettledComposerSubmission {
  commandId: string;
  /** 提交时冻结的完整正文；消费方据此确认回填的草稿仍是这次提交，而非用户新输入。 */
  text: string | undefined;
  attachmentIds: readonly string[];
}

type SettledListener = (submission: UnsettledComposerSubmission) => void;

interface TrackedSubmission extends UnsettledComposerSubmission {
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
  const submission = {
    commandId: tracked.commandId,
    text: tracked.text,
    attachmentIds: tracked.attachmentIds,
  };
  for (const listener of listeners) listener(submission);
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
): void {
  trackedByScope.get(scopeKey)?.unsubscribe();
  const tracked: TrackedSubmission = {
    ...submission,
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
