import { useEffect, useMemo, useState } from "react";
import type { ZCodeAgentSessionTarget } from "@zcode/client/agent";
import {
  applyConversationDeltas,
  conversationTopicFrameSchema,
  TopicWireFrameAssembler,
  type ConversationRow,
  type ConversationSnapshot,
  type ConversationTopicFrame,
  type TopicWireAssemblyEvent,
} from "@zcode/shared/zcode-protocol-v4";
import {
  advanceConversationRowsPartition,
  createTopicWireDecoder,
  projectPendingGuideQueue,
} from "@zcode/ui/web-chat-view";
import type { AgentConnection } from "./useAgentConnection.js";

interface View {
  snapshot: ConversationSnapshot;
  connection: AgentConnection;
  target: ZCodeAgentSessionTarget;
  subagentDirectoryRevision: number;
}

const emptyRows: ConversationRow[] = [];

export function useConversation(
  connection: AgentConnection | null,
  target: ZCodeAgentSessionTarget | null,
) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!connection || !target) return;
    const subscribedConnection = connection;
    const subscribedTarget = target;
    const { agent } = connection;
    const { workspacePath, workspaceIdentity, sessionId } = subscribedTarget;
    const workspace = { workspacePath, workspaceIdentity };
    let active = true;
    let subscriptionId: string | undefined;
    let seq: number | undefined;
    let recovering = false;
    const pending: TopicWireAssemblyEvent<ConversationTopicFrame>[] = [];
    const topic = `conversation/${sessionId}`;

    async function recover() {
      if (!subscriptionId || recovering) return;
      recovering = true;
      try {
        await agent.resyncConversationV4({
          ...workspace,
          subscriptionId,
          base: null,
          forceSnapshot: true,
        });
      } catch {
        if (active) setError("会话同步失败，请重新加载历史。");
      } finally {
        recovering = false;
      }
    }

    function applyFrame(frame: ConversationTopicFrame) {
      if (frame.subscriptionId !== subscriptionId) return;
      const { payload } = frame;
      if (payload.kind === "snapshot") {
        if (payload.snapshot.sessionId !== sessionId) return;
      } else {
        if (seq !== undefined && frame.toSeq <= seq) return;
        if (frame.fromSeq !== seq) {
          void recover();
          return;
        }
      }
      seq = frame.toSeq;
      const recheckSubagents =
        payload.kind === "snapshot" ||
        payload.deltas.some(
          (delta) =>
            delta.op === "row.removed" ||
            ((delta.op === "row.appended" || delta.op === "row.upserted") &&
              delta.row.kind === "subagent") ||
            // An empty state update invalidates the native roster without changing Task history.
            (delta.op === "state.updated" && Object.keys(delta.patch).length === 1),
        );
      setError("");
      setView((previous) => {
        const current =
          previous?.connection === subscribedConnection && previous.target === subscribedTarget
            ? previous
            : null;
        // 长回合的回合头可能来自向上分页；只归约尾页会丢掉该行的终态增量。
        // 重同步快照则替换整个窗口，不能沿用可能漏掉过增量的缓存页。
        const next =
          payload.kind === "snapshot"
            ? payload.snapshot
            : current && applyConversationDeltas(current.snapshot, payload.deltas);
        if (!next) return previous;
        // delta 会生成新窗口引用；仅尾轮变化时沿用历史派生，快照和分页仍按新窗口重建。
        if (current && payload.kind === "deltas") {
          advanceConversationRowsPartition(
            current.snapshot.rows.window,
            next.rows.window,
            payload.deltas,
          );
        }
        return {
          connection: subscribedConnection,
          target: subscribedTarget,
          snapshot: { ...next, seq: frame.toSeq },
          subagentDirectoryRevision:
            (current?.subagentDirectoryRevision ?? 0) + Number(recheckSubagents),
        };
      });
    }

    function applyEvent(event: TopicWireAssemblyEvent<ConversationTopicFrame>) {
      if (event.kind === "complete") {
        applyFrame(event.frame);
      } else if (event.fault.subscriptionId === subscriptionId) {
        if (event.fault.deliveryKind === "recovery") {
          setError("会话同步失败，请重新加载历史。");
        } else {
          void recover();
        }
      }
    }

    function receiveEvent(event: TopicWireAssemblyEvent<ConversationTopicFrame>) {
      // 初始帧可能先于 ACK；帧及其故障都要等订阅身份确定后再接纳。
      if (subscriptionId) applyEvent(event);
      else pending.push(event);
    }
    const decoder = createTopicWireDecoder(
      new TopicWireFrameAssembler(conversationTopicFrameSchema),
      (frame, deliveryKind) => receiveEvent({ kind: "complete", frame, deliveryKind }),
      (fault) => receiveEvent({ kind: "fault", fault }),
    );
    const listener = agent.onDynamicConversationFrame(workspace)((candidate) => {
      if (active && candidate.topic === topic) decoder.accept(candidate);
    });
    const unsubscribe = (id: string) =>
      agent.unsubscribeConversationV4({ ...workspace, subscriptionId: id }).catch(() => {});
    void agent
      .subscribeConversationV4({ ...workspace, sessionId })
      .then(({ ack }) => {
        subscriptionId = ack.subscriptionId;
        if (!active) return unsubscribe(subscriptionId);
        pending.forEach(applyEvent);
        pending.length = 0;
      })
      .catch(() => {
        if (active) setError("无法打开此会话，请重新加载历史。");
      });

    return () => {
      active = false;
      listener.dispose();
      decoder.clear();
      if (subscriptionId) void unsubscribe(subscriptionId);
    };
  }, [connection, target, retry]);

  const rows = view?.snapshot.rows.window ?? emptyRows;
  const queue = view?.snapshot.queue;
  const pendingGuides = useMemo(
    () => (queue ? projectPendingGuideQueue(queue).pendingGuides : undefined),
    [queue],
  );
  const beforeRowId = rows[0]?.rowId;
  const hasOlder = beforeRowId !== undefined && beforeRowId !== view?.snapshot.rows.firstRowId;
  const ready =
    connection !== null && view?.connection === connection && view.target === target && !error;

  async function loadOlder() {
    if (!ready || !view || !target || !hasOlder || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const { workspacePath, workspaceIdentity, sessionId } = target;
      const result = await connection.agent.conversationRowsRangeV4({
        workspacePath,
        workspaceIdentity,
        sessionId,
        beforeRowId,
        limit: 60,
      });
      setView((current) => {
        if (
          current?.connection !== connection ||
          current.target !== target ||
          current.snapshot.logEpoch !== result.atLogEpoch ||
          current.snapshot.revision > result.atRevision ||
          current.snapshot.rows.window[0]?.rowId !== beforeRowId
        )
          return current;
        const { snapshot } = current;
        return {
          ...current,
          snapshot: {
            ...snapshot,
            rows: { ...snapshot.rows, window: [...result.rows, ...snapshot.rows.window] },
          },
        };
      });
    } catch {
      setError("无法读取更早的消息，请重新加载历史。");
    } finally {
      setLoadingOlder(false);
    }
  }

  return {
    rows,
    pendingGuides,
    phase: view?.snapshot.control.phase,
    statusSnapshot: ready ? view?.snapshot : undefined,
    control: ready ? view?.snapshot.control : undefined,
    inputRouting: ready ? view?.snapshot.inputRouting : undefined,
    returnedInputs: ready ? view?.snapshot.queue.returnedInputs : undefined,
    availability: ready ? view?.snapshot.availability : undefined,
    title: view?.snapshot.meta.title,
    totalCount: view?.snapshot.rows.totalCount ?? 0,
    plan: view?.snapshot.plan ?? null,
    logEpoch: view?.snapshot.logEpoch,
    modelSelection: view?.snapshot.config.modelSelection,
    roleModels: view?.snapshot.config.roleModels,
    revision: view?.snapshot.revision,
    subagentDirectoryRevision: ready ? (view?.subagentDirectoryRevision ?? 0) : 0,
    error,
    ready,
    hasOlder,
    loadingOlder,
    loadOlder,
    reload: () => {
      setError("");
      setView(null);
      setRetry((value) => value + 1);
    },
  };
}
