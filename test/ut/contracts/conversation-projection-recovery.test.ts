import { expect, it, vi } from "bun:test";
import { conversationTopic, type WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import { buildConversationSnapshot } from "../../../packages/server/src/native/runtime.js";
import {
  ConversationProjectionStore,
  shouldAutoLoadIncompleteLeadingTurn,
} from "../../../packages/ui/src/v4/conversationProjectionStore.js";
import { shouldResyncForStaleAuthority } from "../../../packages/ui/src/v4/staleAuthorityRecovery.js";
import type { ConversationTransport } from "../../../packages/ui/src/v4/transport.js";

const sessionId = "session-leading-turn";
const logEpoch = "epoch-before-reset";
const subscriptionId = "subscription-leading-turn";
const topic = conversationTopic(sessionId);
const header = {
  kind: "turnHeader",
  rowId: 1,
  turnId: "turn-1",
  origin: "userInput",
  state: "completedSuccess",
  startedAt: 1,
  createdAt: 1,
  createdAtSeq: 1,
} satisfies WireConversationRow;

async function openColdProjection(
  rowsRange: ConversationTransport["rowsRange"],
  subscribeImpl?: ConversationTransport["subscribe"],
) {
  const rows: WireConversationRow[] = [
    header,
    ...Array.from({ length: 60 }, (_, i) => ({
      kind: "assistantText" as const,
      rowId: i + 2,
      turnId: header.turnId,
      text: `Reply ${i + 1}`,
      state: "complete" as const,
      createdAt: i + 2,
      createdAtSeq: i + 2,
    })),
  ];
  const snapshot = buildConversationSnapshot({
    sessionId,
    workspaceKey: "/project",
    workspaceRef: { workspacePath: "/project" },
    skills: [],
    logEpoch,
    seq: rows.length,
    revision: 1,
    phase: "completedSuccess",
    createdAt: 1,
    lastActivityAt: rows.length,
    meta: { title: "Long turn", titleSource: "generated" },
    rows,
    usage: {
      contextWindow: null,
      cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    plan: null,
    queuedInputs: [],
    nextAdmissionSeq: 0,
    activeTurn: null,
    config: {
      provider: "provider",
      model: "model",
      thought: "medium",
      thoughtLevels: ["medium"],
      followupMode: "queue",
      mode: "build",
    },
  });
  const unexpected = () => {
    throw new Error("Unexpected transport operation");
  };
  const store = new ConversationProjectionStore(topic, {
    subscribe:
      subscribeImpl ?? (async () => ({ ack: { subscriptionId, mode: "snapshot", logEpoch } })),
    activate() {
      store.handleFrame(
        {
          topic,
          subscriptionId,
          fromSeq: 0,
          toSeq: snapshot.seq,
          sentAt: snapshot.seq,
          payload: { kind: "snapshot", snapshot },
        },
        { deliveryKind: "initial" },
      );
    },
    async unsubscribe() {},
    rowsRange,
    resync: unexpected,
    sendCommand: unexpected,
    queryCommands: unexpected,
    attachmentPut: unexpected,
    attachmentRead: unexpected,
    attachmentReadRange: unexpected,
    onFrame: unexpected,
    onAssemblyFault: () => () => {},
  });
  await store.connect();
  return store;
}

it("restores the leading turn after a transient cold history read failure", async () => {
  const rowsRange = vi
    .fn<ConversationTransport["rowsRange"]>()
    .mockRejectedValueOnce(new Error("Connection briefly unavailable"))
    .mockResolvedValueOnce({ rows: [header], atRevision: 1, atLogEpoch: logEpoch, hasMore: false });
  const store = await openColdProjection(rowsRange);
  vi.useFakeTimers();
  try {
    expect(shouldAutoLoadIncompleteLeadingTurn(store.getState().snapshot, false)).toBe(true);
    // 冷开时用户未滚动；一次自动补拉本身应能恢复被截断的首轮。
    const loaded = store.loadOlder({ retryOnFailure: true });
    await vi.runAllTimersAsync();
    await loaded;
    const { snapshot, loadingOlder } = store.getState();
    expect(snapshot?.rows.window[0]).toEqual(header);
    expect(shouldAutoLoadIncompleteLeadingTurn(snapshot, loadingOlder)).toBe(false);
  } finally {
    vi.useRealTimers();
    await store.close();
  }
});

it("does not spin when older history returns an empty page", async () => {
  const rowsRange = vi
    .fn<ConversationTransport["rowsRange"]>()
    .mockResolvedValue({ rows: [], atRevision: 1, atLogEpoch: logEpoch, hasMore: false });
  const store = await openColdProjection(rowsRange);
  try {
    await store.loadOlder({ retryOnFailure: true });
    expect(rowsRange).toHaveBeenCalledTimes(1);
  } finally {
    await store.close();
  }
});

it("returns to live when the retained subscription still delivers a frame after a failed reconnect", async () => {
  const subscribe = vi
    .fn<ConversationTransport["subscribe"]>()
    .mockResolvedValueOnce({ ack: { subscriptionId, mode: "snapshot", logEpoch } })
    .mockRejectedValueOnce(new Error("Connection briefly unavailable"));
  const rowsRange = vi
    .fn<ConversationTransport["rowsRange"]>()
    .mockResolvedValue({ rows: [], atRevision: 1, atLogEpoch: logEpoch, hasMore: false });
  const store = await openColdProjection(rowsRange, subscribe);
  try {
    const snapshot = store.getState().snapshot!;
    await store.retry();
    expect(store.getState()).toMatchObject({
      status: "error",
      lastError: "Connection briefly unavailable",
    });
    // 旧订阅仍被保留，合法帧到达时必须让状态与续流的数据一致。
    store.handleFrame(
      {
        topic,
        subscriptionId,
        fromSeq: 0,
        toSeq: snapshot.seq,
        sentAt: snapshot.seq,
        payload: { kind: "snapshot", snapshot },
      },
      { deliveryKind: "online" },
    );
    expect(store.getState()).toMatchObject({
      status: "live",
      lastError: null,
      projectionReady: true,
    });
  } finally {
    await store.close();
  }
});

it("recognizes an expired native CAS rejection without recovering ordinary refusals", () => {
  const nativeRejection = { commandId: "switch-model", status: "rejected", revisionAtDecision: 8 };
  expect(
    shouldResyncForStaleAuthority({ ...nativeRejection, reasonCode: "proto.staleRevision" }),
  ).toBe(true);
  expect(
    shouldResyncForStaleAuthority({ ...nativeRejection, reasonCode: "guard.session.busy" }),
  ).toBe(false);
});
