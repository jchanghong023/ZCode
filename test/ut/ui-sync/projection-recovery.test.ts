import { afterEach, expect, it, vi } from "bun:test";
import {
  conversationTopic,
  SUBSCRIPTION_CONTENT_REJECTED,
  type ConversationSnapshot,
  type ConversationTopicFrame,
  type SessionModelTransition,
  type TopicFrameDeliveryKind,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  ACCEPTED_INPUT_PROJECTION_GRACE_MS,
  ConversationProjectionStore,
  getConversationRowsPartition,
} from "../../../packages/ui/src/v4/conversationProjectionStore.js";
import type { ConversationTransport } from "../../../packages/ui/src/v4/transport.js";
import { makeSnapshot } from "../protocol/helpers.js";
import { text, user } from "../ui-timeline/fixtures.js";

const topic = conversationTopic("session-1");
const stores: ConversationProjectionStore[] = [];
type AssemblyFaultListener = Parameters<ConversationTransport["onAssemblyFault"]>[0];
const unexpected = (): never => {
  throw new Error("Unexpected conversation transport operation");
};

afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.close()));
  vi.useRealTimers();
});

function setup() {
  const subscribe = vi.fn<ConversationTransport["subscribe"]>().mockResolvedValue({
    ack: { subscriptionId: "sub-a", mode: "snapshot", logEpoch: "epoch-1" },
  });
  const resync = vi.fn<ConversationTransport["resync"]>().mockResolvedValue({
    ack: { subscriptionId: "sub-a", mode: "resume" },
  });
  const rowsRange = vi.fn<ConversationTransport["rowsRange"]>();
  let replaceConnection: (() => void) | undefined;
  let receiveFault: AssemblyFaultListener | undefined;
  const transport: ConversationTransport = {
    subscribe,
    resync,
    rowsRange,
    activate: () => {},
    unsubscribe: async () => {},
    sendCommand: unexpected,
    queryCommands: unexpected,
    attachmentPut: unexpected,
    attachmentRead: unexpected,
    attachmentReadRange: unexpected,
    onFrame: unexpected,
    onAssemblyFault: (listener) => {
      receiveFault = listener;
      return () => {
        receiveFault = undefined;
      };
    },
    onConnectionReplaced: (listener) => {
      replaceConnection = listener;
      return () => {
        replaceConnection = undefined;
      };
    },
  };
  const store = new ConversationProjectionStore(topic, transport);
  stores.push(store);
  function deliver(
    payload: ConversationTopicFrame["payload"],
    fromSeq: number,
    toSeq: number,
    deliveryKind: TopicFrameDeliveryKind,
    subscriptionId = "sub-a",
  ) {
    store.handleFrame(
      { topic, subscriptionId, fromSeq, toSeq, sentAt: 1, payload },
      { deliveryKind },
    );
  }
  function snapshot(
    over: Partial<ConversationSnapshot> = {},
    kind: TopicFrameDeliveryKind = "initial",
    id?: string,
  ) {
    const value = makeSnapshot({ seq: 10, ...over });
    deliver({ kind: "snapshot", snapshot: value }, 0, value.seq, kind, id);
    return value;
  }
  return {
    store,
    subscribe,
    resync,
    rowsRange,
    deliver,
    snapshot,
    replace: () => replaceConnection?.(),
    fault: (fault: Parameters<AssemblyFaultListener>[0]) => receiveFault?.(fault),
  };
}

it("does not apply a matching-sequence delta against an old epoch while a new snapshot is pending", async () => {
  const h = setup();
  await h.store.connect();
  h.snapshot();
  const old = h.store.getState().snapshot;
  h.subscribe.mockResolvedValueOnce({
    ack: { subscriptionId: "sub-b", mode: "snapshot", logEpoch: "epoch-2" },
  });
  await h.store.connect();
  h.resync.mockResolvedValueOnce({ ack: { subscriptionId: "sub-b", mode: "snapshot" } });
  h.deliver(
    { kind: "deltas", deltas: [{ op: "row.appended", row: user() }] },
    10,
    11,
    "online",
    "sub-b",
  );
  expect(h.store.getState()).toMatchObject({ projectionReady: false });
  expect(h.store.getState().snapshot).toBe(old);
  expect(h.resync).toHaveBeenCalledExactlyOnceWith({
    subscriptionId: "sub-b",
    base: null,
    forceSnapshot: true,
  });
  h.snapshot({ logEpoch: "epoch-2", seq: 3 }, "recovery", "sub-b");
  expect(h.store.getState()).toMatchObject({
    projectionReady: true,
    snapshot: { logEpoch: "epoch-2", seq: 3, rows: { window: [] } },
  });
});

it("ignores a stale online echo without consuming the initial resume gap check", async () => {
  const h = setup();
  await h.store.connect();
  const old = h.snapshot();
  h.subscribe.mockResolvedValueOnce({
    ack: { subscriptionId: "sub-b", mode: "resume", logEpoch: "epoch-1" },
  });
  h.subscribe.mockResolvedValueOnce({
    ack: { subscriptionId: "sub-c", mode: "snapshot", logEpoch: "epoch-1" },
  });
  await h.store.connect();
  h.deliver(
    { kind: "deltas", deltas: [{ op: "row.appended", row: user() }] },
    9,
    10,
    "online",
    "sub-b",
  );
  expect(h.store.getState().snapshot).toBe(old);
  h.deliver({ kind: "deltas", deltas: [] }, 11, 12, "initial", "sub-b");
  await vi.waitFor(() => expect(h.store.getState().subscriptionId).toBe("sub-c"));
  expect(h.subscribe).toHaveBeenLastCalledWith({ topic, base: undefined });
  expect(h.resync).not.toHaveBeenCalled();
});

it("upgrades a broken recovery frame received before its resume ACK, preserving the original waterline", async () => {
  const h = setup();
  await h.store.connect();
  const old = h.snapshot();
  const ack = Promise.withResolvers<Awaited<ReturnType<ConversationTransport["resync"]>>>();
  h.resync
    .mockReturnValueOnce(ack.promise)
    .mockResolvedValueOnce({ ack: { subscriptionId: "sub-a", mode: "snapshot" } });
  h.store.recoverFromStaleAuthority();
  h.deliver({ kind: "deltas", deltas: [{ op: "row.appended", row: user() }] }, 11, 12, "recovery");
  expect(h.resync).toHaveBeenCalledTimes(1);
  expect(h.store.getState().snapshot).toBe(old);
  ack.resolve({ ack: { subscriptionId: "sub-a", mode: "resume" } });
  await vi.waitFor(() =>
    expect(h.resync).toHaveBeenNthCalledWith(2, {
      subscriptionId: "sub-a",
      base: { logEpoch: "epoch-1", seq: 10 },
      forceSnapshot: true,
    }),
  );
  h.snapshot({ seq: 12 }, "recovery");
  expect(h.store.getState()).toMatchObject({
    status: "live",
    snapshot: { seq: 12, rows: { window: [] } },
  });
});

it("requests a successor from the applied recovery waterline when an online advance arrives before the ACK", async () => {
  const h = setup();
  await h.store.connect();
  h.snapshot();
  const ack = Promise.withResolvers<Awaited<ReturnType<ConversationTransport["resync"]>>>();
  h.resync.mockReturnValueOnce(ack.promise);
  h.store.recoverFromStaleAuthority();
  const accepted = user({ rowId: 1, text: "recovered question" });
  const next = text({ rowId: 2, text: "recovered answer" });
  h.deliver(
    { kind: "deltas", deltas: [{ op: "row.appended", row: accepted }] },
    10,
    11,
    "recovery",
  );
  h.deliver({ kind: "deltas", deltas: [{ op: "row.appended", row: next }] }, 11, 12, "online");
  expect(h.store.getState().snapshot?.rows.window).toEqual([accepted]);
  ack.resolve({ ack: { subscriptionId: "sub-a", mode: "resume" } });
  await vi.waitFor(() =>
    expect(h.resync).toHaveBeenNthCalledWith(2, {
      subscriptionId: "sub-a",
      base: { logEpoch: "epoch-1", seq: 11 },
    }),
  );
  h.deliver({ kind: "deltas", deltas: [{ op: "row.appended", row: next }] }, 11, 12, "recovery");
  expect(h.store.getState().snapshot?.rows.window).toEqual([accepted, next]);
});

it("ignores assembly faults from other topics but reports repeat rejection of a forced snapshot", async () => {
  const h = setup();
  await h.store.connect();
  const old = h.snapshot();
  const fault = { subscriptionId: "sub-a", reasonCode: "proto.frameAssemblyInvalidPayload" };
  h.fault({ ...fault, topic: conversationTopic("other-session"), deliveryKind: "online" });
  expect(h.resync).not.toHaveBeenCalled();
  h.fault({ ...fault, topic, deliveryKind: "online" });
  h.fault({ ...fault, topic, deliveryKind: "recovery" });
  expect(h.store.getState()).toMatchObject({
    status: "error",
    lastError: SUBSCRIPTION_CONTENT_REJECTED,
  });
  expect(h.store.getState().snapshot).toBe(old);
  expect(h.resync).toHaveBeenCalledTimes(1);
});

it("discards an in-flight history page and old resync error after the connection is replaced", async () => {
  const h = setup();
  await h.store.connect();
  const last = user({ rowId: 5 });
  const old = h.snapshot({ rows: { window: [last], totalCount: 5, firstRowId: 1 } });
  const page = Promise.withResolvers<Awaited<ReturnType<ConversationTransport["rowsRange"]>>>();
  const recovery = Promise.withResolvers<Awaited<ReturnType<ConversationTransport["resync"]>>>();
  h.rowsRange.mockReturnValueOnce(page.promise);
  h.resync.mockReturnValueOnce(recovery.promise);
  const loading = h.store.loadOlder();
  expect(h.store.getState().loadingOlder).toBe(true);
  h.store.recoverFromStaleAuthority();
  h.subscribe.mockResolvedValueOnce({
    ack: { subscriptionId: "sub-b", mode: "resume", logEpoch: "epoch-1" },
  });
  h.replace();
  await vi.waitFor(() =>
    expect(h.store.getState()).toMatchObject({ subscriptionId: "sub-b", projectionReady: true }),
  );
  expect(h.subscribe).toHaveBeenLastCalledWith({ topic, base: { logEpoch: "epoch-1", seq: 10 } });
  page.resolve({
    rows: [user({ rowId: 1 })],
    atRevision: 1,
    atLogEpoch: "epoch-1",
    hasMore: false,
  });
  recovery.reject(new Error("fault.subscription.notOwned"));
  await loading;
  expect(h.store.getState()).toMatchObject({
    status: "live",
    loadingOlder: false,
    lastError: null,
  });
  expect(h.store.getState().snapshot).toBe(old);
  expect(h.subscribe).toHaveBeenCalledTimes(2);
});

it("keeps the current transcript readable when page-back fails and loads earlier rows on the next request", async () => {
  const h = setup();
  await h.store.connect();
  const latest = text({ rowId: 2, text: "Current answer" });
  const earlier = text({ rowId: 1, text: "Earlier answer" });
  h.snapshot({ rows: { window: [latest], totalCount: 2, firstRowId: 1 } });
  h.rowsRange.mockRejectedValueOnce(new Error("history temporarily unavailable"));
  h.rowsRange.mockResolvedValueOnce({
    rows: [earlier],
    atRevision: 1,
    atLogEpoch: "epoch-1",
    hasMore: false,
  });

  await h.store.loadOlder();
  expect(h.store.getState()).toMatchObject({
    status: "live",
    projectionReady: true,
    lastError: null,
    loadingOlder: false,
  });
  expect(h.store.getState().snapshot?.rows.window).toEqual([latest]);

  await h.store.loadOlder();
  expect(h.store.getState().snapshot?.rows.window).toEqual([earlier, latest]);
});

it("reattaches on loss of subscription ownership without discarding the committed projection", async () => {
  const h = setup();
  await h.store.connect();
  const old = h.snapshot();
  h.resync.mockRejectedValueOnce(new Error("fault.subscription.notOwned"));
  h.subscribe.mockResolvedValueOnce({
    ack: { subscriptionId: "sub-b", mode: "resume", logEpoch: "epoch-1" },
  });
  h.store.recoverFromStaleAuthority();
  await vi.waitFor(() =>
    expect(h.store.getState()).toMatchObject({
      subscriptionId: "sub-b",
      status: "live",
      projectionReady: true,
    }),
  );
  expect(h.subscribe).toHaveBeenLastCalledWith({ topic, base: { logEpoch: "epoch-1", seq: 10 } });
  expect(h.store.getState().snapshot).toBe(old);
});

it("uses the first online snapshot as a transition baseline and emits only subsequent live events", async () => {
  const h = setup();
  await h.store.connect();
  const listener = vi.fn<(event: SessionModelTransition) => void>();
  const off = h.store.onOnlineModelTransition(listener);
  const transition: SessionModelTransition = {
    eventId: "before-open",
    origin: "registryFallback",
    from: { provider: "p", model: "old" },
    to: { provider: "p", model: "replacement" },
  };
  h.snapshot({ modelTransition: transition }, "online");
  h.deliver(
    { kind: "deltas", deltas: [{ op: "state.updated", patch: { modelTransition: transition } }] },
    10,
    11,
    "online",
  );
  expect(listener).not.toHaveBeenCalled();
  const live = { ...transition, eventId: "while-open", to: { provider: "p", model: "next" } };
  h.deliver(
    { kind: "deltas", deltas: [{ op: "state.updated", patch: { modelTransition: live } }] },
    11,
    12,
    "online",
  );
  h.snapshot({ seq: 13, modelTransition: live }, "online");
  expect(listener).toHaveBeenCalledExactlyOnceWith(live);
  off();
  h.snapshot({ seq: 14, modelTransition: { ...live, eventId: "after-unsubscribe" } }, "online");
  expect(listener).toHaveBeenCalledTimes(1);
});

it("restores the previous turn to the live tail when a rewind removes the whole current turn", async () => {
  const h = setup();
  await h.store.connect();
  const prior = user({ rowId: 1, turnId: "prior" });
  const answer = text({ rowId: 2, turnId: "prior" });
  const reverted = user({ rowId: 3, turnId: "discarded" });
  const original = h.snapshot({
    rows: { window: [prior, answer, reverted], firstRowId: 1, totalCount: 3 },
  });
  const before = getConversationRowsPartition(original.rows.window);
  const revision = h.store.getState().turnNavigatorDirectoryRevision;
  h.deliver({ kind: "deltas", deltas: [{ op: "row.removed", fromRowId: 3 }] }, 10, 11, "online");
  const after = h.store.getState();
  expect(before.tail).toEqual([reverted]);
  expect(after.turnNavigatorDirectoryRevision).toBeGreaterThan(revision);
  expect(getConversationRowsPartition(after.snapshot?.rows.window ?? [])).toEqual({
    history: [],
    tail: [prior, answer],
  });
});

it("cancels the accepted-input watchdog on a returned-input projection before it can trigger recovery", async () => {
  vi.useFakeTimers();
  const h = setup();
  await h.store.connect();
  h.snapshot();
  h.store.markCommandPending({ commandId: "returned", type: "sendText", issuedAt: 1 });
  h.store.markCommandPending({ commandId: "unrelated", type: "sendText", issuedAt: 2 });
  h.store.expectAcceptedInputProjection("returned");
  h.deliver(
    {
      kind: "deltas",
      deltas: [
        {
          op: "state.updated",
          patch: {
            queue: {
              autoDrain: false,
              items: [],
              returnedInputs: [
                { sourceCommandId: "returned", text: "draft restored", attachments: [] },
              ],
            },
          },
        },
      ],
    },
    10,
    11,
    "online",
  );
  await vi.advanceTimersByTimeAsync(ACCEPTED_INPUT_PROJECTION_GRACE_MS);
  expect(h.resync).not.toHaveBeenCalled();
  expect(h.store.getState().optimisticCommands.map((entry) => entry.commandId)).toEqual([
    "unrelated",
  ]);
  expect(h.store.getState().snapshot?.queue.returnedInputs).toMatchObject([
    { text: "draft restored" },
  ]);
});

it("retries initial staging overflow once without the old base and then exposes a repeated failure", async () => {
  const h = setup();
  await h.store.connect();
  const old = h.snapshot();
  const error = "fault.subscription.initialFrameStagingOverflow";
  h.subscribe.mockRejectedValueOnce(new Error(error)).mockRejectedValueOnce(new Error(error));
  await h.store.connect();
  expect(h.subscribe).toHaveBeenNthCalledWith(2, { topic, base: { logEpoch: "epoch-1", seq: 10 } });
  expect(h.subscribe).toHaveBeenNthCalledWith(3, { topic, base: undefined });
  expect(h.subscribe).toHaveBeenCalledTimes(3);
  expect(h.store.getState()).toMatchObject({
    status: "error",
    lastError: error,
    projectionReady: false,
  });
  expect(h.store.getState().snapshot).toBe(old);
});

it("keeps the last good content after a mismatched resync ACK and clears the error on a valid frame", async () => {
  const h = setup();
  await h.store.connect();
  const old = h.snapshot();
  h.resync.mockResolvedValueOnce({
    ack: { subscriptionId: "another-subscription", mode: "resume" },
  });
  h.store.recoverFromStaleAuthority();
  await vi.waitFor(() =>
    expect(h.store.getState()).toMatchObject({
      status: "error",
      lastError: "fault.subscription.resyncGenerationMismatch",
    }),
  );
  expect(h.store.getState().snapshot).toBe(old);
  const recovered = user({ rowId: 1, text: "visible again" });
  h.deliver({ kind: "deltas", deltas: [{ op: "row.appended", row: recovered }] }, 10, 11, "online");
  expect(h.store.getState()).toMatchObject({
    status: "live",
    lastError: null,
    snapshot: { seq: 11, rows: { window: [recovered] } },
  });
});
