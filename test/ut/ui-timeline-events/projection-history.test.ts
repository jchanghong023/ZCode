import { expect, it, onTestFinished, vi } from "bun:test";
import {
  conversationTopic,
  type ConversationDelta,
  type ConversationRow,
  type TopicFrameDeliveryKind,
  type V4ConversationRowsRangeResult,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { ConversationProjectionStore } from "../../../packages/ui/src/v4/conversationProjectionStore.js";
import type { ConversationTransport } from "../../../packages/ui/src/v4/transport.js";
import { makeSnapshot } from "../protocol/helpers.js";
import { header, text, user } from "../ui-timeline/fixtures.js";

const topic = conversationTopic("session-1");
const subscriptionId = "history-sub";
const epoch = "epoch-1";
const page = (rows: ConversationRow[], hasMore = false): V4ConversationRowsRangeResult => ({
  rows,
  atLogEpoch: epoch,
  atRevision: 1,
  hasMore,
});

async function openProjection() {
  const resync = vi.fn<ConversationTransport["resync"]>();
  const rowsRange = vi.fn<ConversationTransport["rowsRange"]>();
  const unsupported = (): never => {
    throw new Error("Unexpected transport operation");
  };
  const store = new ConversationProjectionStore(topic, {
    subscribe: async () => ({ ack: { subscriptionId, mode: "snapshot", logEpoch: epoch } }),
    activate() {},
    unsubscribe: async () => {},
    resync,
    rowsRange,
    sendCommand: unsupported,
    queryCommands: unsupported,
    attachmentPut: unsupported,
    attachmentRead: unsupported,
    attachmentReadRange: unsupported,
    onFrame: unsupported,
    onAssemblyFault: () => () => {},
  });
  onTestFinished(() => store.close());
  await store.connect();
  function snapshot(
    seq: number,
    window: ConversationRow[],
    deliveryKind: TopicFrameDeliveryKind = "initial",
    firstRowId = 1,
  ) {
    store.handleFrame(
      {
        topic,
        subscriptionId,
        fromSeq: 0,
        toSeq: seq,
        sentAt: 1,
        payload: {
          kind: "snapshot",
          snapshot: makeSnapshot({ seq, rows: { window, firstRowId, totalCount: 6 } }),
        },
      },
      { deliveryKind },
    );
  }
  function deltas(
    fromSeq: number,
    changes: ConversationDelta[],
    deliveryKind: TopicFrameDeliveryKind = "online",
  ) {
    store.handleFrame(
      {
        topic,
        subscriptionId,
        fromSeq,
        toSeq: fromSeq + 1,
        sentAt: 1,
        payload: { kind: "deltas", deltas: changes },
      },
      { deliveryKind },
    );
  }
  return {
    store,
    resync,
    rowsRange,
    snapshot,
    deltas,
    rows: () => store.getState().snapshot?.rows.window,
  };
}

it("keeps the catalog atomic across pages, then combines retry results with the live transcript", async () => {
  const h = await openProjection();
  const history = [header(), user({ text: "First question" }), text()];
  const tail = [
    header({ rowId: 4, turnId: "second" }),
    user({ rowId: 5, turnId: "second", text: "Second question" }),
  ];
  const firstResponse = text({ rowId: 6, turnId: "second", state: "streaming", text: "Online" });
  const failedPage = Promise.withResolvers<V4ConversationRowsRangeResult>();
  h.snapshot(10, tail);
  h.rowsRange
    .mockResolvedValueOnce(page(history.slice(2), true))
    .mockReturnValueOnce(failedPage.promise);
  const failed = h.store.loadAllOlder();
  await Promise.resolve();
  expect(h.rowsRange.mock.calls.map(([p]) => p.beforeRowId)).toEqual([4, 3]);
  expect(h.rows()).toEqual(tail);
  expect(await h.store.loadAllOlder()).toEqual({ status: "stale", logEpoch: epoch });
  failedPage.reject(new Error("history link interrupted"));
  expect(await failed).toEqual({ status: "retryable-failure", logEpoch: epoch });
  expect(h.store.getState()).toMatchObject({
    loadingOlder: false,
    status: "live",
    lastError: null,
  });
  expect(h.rows()).toEqual(tail);

  const finalPage = Promise.withResolvers<V4ConversationRowsRangeResult>();
  h.rowsRange
    .mockResolvedValueOnce(page(history.slice(2), true))
    .mockReturnValueOnce(finalPage.promise);
  const retry = h.store.loadAllOlder();
  h.deltas(10, [{ op: "row.appended", row: firstResponse }]);
  h.deltas(11, [{ op: "row.delta", rowId: 6, path: "text", append: " update" }]);
  expect(h.rows()).toEqual([...tail, { ...firstResponse, text: "Online update" }]);
  finalPage.resolve(page(history.slice(0, 2)));
  expect(await retry).toMatchObject({ status: "hydrated", logEpoch: epoch });
  expect(h.rows()).toEqual([...history, ...tail, { ...firstResponse, text: "Online update" }]);
  expect(h.store.getState().loadingOlder).toBe(false);
  expect(h.rowsRange.mock.calls.map(([p]) => p.beforeRowId)).toEqual([4, 3, 4, 3]);
});

it("keeps a buffered turn's completion while streaming into the live tail without rereading pages", async () => {
  const h = await openProjection();
  const running = header({ rowId: 3, turnId: "second", state: "running" });
  const completed = header({ rowId: 3, turnId: "second" });
  const question = user({ rowId: 4, turnId: "second" });
  const answer = text({ rowId: 5, turnId: "second", state: "streaming", text: "A" });
  h.snapshot(10, [answer]);
  const last = Promise.withResolvers<V4ConversationRowsRangeResult>();
  h.rowsRange
    .mockResolvedValueOnce(page([running, question], true))
    .mockReturnValueOnce(last.promise);
  const loading = h.store.loadAllOlder();
  await Promise.resolve();
  expect(h.rowsRange.mock.calls.map(([p]) => p.beforeRowId)).toEqual([5, 3]);
  h.deltas(10, [{ op: "row.delta", rowId: 5, path: "text", append: "B" }]);
  h.deltas(11, [{ op: "row.upserted", row: completed }]);
  expect(h.rows()).toEqual([{ ...answer, text: "AB" }]);
  last.resolve(page([header(), user()]));
  expect(await loading).toMatchObject({ status: "hydrated" });
  expect(h.rows()).toEqual([header(), user(), completed, question, { ...answer, text: "AB" }]);
  expect(h.rowsRange).toHaveBeenCalledTimes(2);
});

it("keeps a completion delivered before a single history page returns", async () => {
  const h = await openProjection();
  h.snapshot(10, [user(), text()]);
  const response = Promise.withResolvers<V4ConversationRowsRangeResult>();
  h.rowsRange.mockReturnValueOnce(response.promise);
  const loading = h.store.loadOlder();
  h.deltas(10, [{ op: "row.upserted", row: header() }]);
  response.resolve(page([header({ state: "running" })]));
  await loading;
  expect(h.rows()).toEqual([header(), user(), text()]);
});

it("rejects a non-advancing catalog page rather than exposing a truncated question list", async () => {
  const h = await openProjection();
  const latest = user({ rowId: 5 });
  const previous = user({ rowId: 3, text: "Earlier question" });
  h.snapshot(10, [latest]);
  h.rowsRange.mockResolvedValueOnce(page([previous], true)).mockResolvedValueOnce(page([], true));
  expect(await h.store.loadAllOlder()).toEqual({ status: "retryable-failure", logEpoch: epoch });
  expect(h.rows()).toEqual([latest]);
  expect(h.rowsRange.mock.calls.map(([p]) => p.beforeRowId)).toEqual([5, 3]);
  h.rowsRange.mockResolvedValueOnce(page([header(), previous]));
  expect(await h.store.loadAllOlder()).toMatchObject({ status: "hydrated" });
  expect(h.rows()?.map((row) => row.rowId)).toEqual([1, 3, 5]);
});

it("discards all buffered catalog pages when a rewind replaces the cursor", async () => {
  const h = await openProjection();
  h.snapshot(10, [user({ rowId: 5, text: "Removed question" })]);
  const last = Promise.withResolvers<V4ConversationRowsRangeResult>();
  h.rowsRange
    .mockResolvedValueOnce(page([user({ rowId: 3 })], true))
    .mockReturnValueOnce(last.promise);
  const loading = h.store.loadAllOlder();
  await Promise.resolve();
  const replacement = user({ rowId: 6, text: "Replacement question" });
  h.deltas(10, [
    { op: "row.removed", fromRowId: 5 },
    { op: "row.appended", row: replacement },
  ]);
  last.resolve(page([header()]));
  expect(await loading).toEqual({ status: "stale", logEpoch: epoch });
  expect(h.rows()).toEqual([replacement]);
  expect(h.store.getState()).toMatchObject({
    loadingOlder: false,
    status: "live",
    snapshot: { seq: 11 },
  });
});

it("cancels the delayed cold-history retry when its cursor changes during the backoff", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const h = await openProjection();
  h.snapshot(10, [user({ rowId: 5 })]);
  h.rowsRange.mockRejectedValueOnce(new Error("cold history unavailable"));
  const loading = h.store.loadOlder({ retryOnFailure: true });
  await vi.advanceTimersByTimeAsync(100);
  expect(h.store.getState().loadingOlder).toBe(true);
  const current = user({ rowId: 6, text: "New cursor" });
  h.snapshot(11, [current], "online");
  await vi.advanceTimersByTimeAsync(200);
  await loading;
  expect(h.rowsRange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ beforeRowId: 5 }));
  expect(h.rows()).toEqual([current]);
  expect(h.store.getState().loadingOlder).toBe(false);
});

it("shows an online snapshot immediately during recovery without treating it as the recovery reply", async () => {
  const h = await openProjection();
  h.snapshot(10, [user()]);
  h.resync.mockResolvedValue({ ack: { subscriptionId, mode: "resume" } });
  h.store.recoverFromStaleAuthority();
  const current = text({ rowId: 3, text: "Online replacement" });
  h.snapshot(12, [current], "online");
  expect(h.rows()).toEqual([current]);
  const withheld = text({ rowId: 4, text: "Must wait for recovery" });
  h.deltas(12, [{ op: "row.appended", row: withheld }]);
  expect(h.rows()).toEqual([current]);
  h.deltas(12, [{ op: "row.appended", row: withheld }], "recovery");
  await Promise.resolve();
  const next = text({ rowId: 5, text: "Ordinary delivery resumed" });
  h.deltas(13, [{ op: "row.appended", row: next }]);
  expect(h.rows()).toEqual([current, withheld, next]);
  expect(h.store.getState()).toMatchObject({
    status: "live",
    projectionReady: true,
    snapshot: { seq: 14 },
  });
});

it("invalidates a single-question catalog result only when a new user question arrives", async () => {
  const h = await openProjection();
  const first = user({ rowId: 2, turnId: "first", text: "Original question" });
  const earlier = header({ rowId: 1, turnId: "first" });
  const tail = header({ rowId: 3, turnId: "background", origin: "backgroundResult" });
  h.snapshot(10, [tail]);
  h.rowsRange.mockResolvedValue(page([earlier, first]));
  expect(await h.store.loadAllOlder()).toMatchObject({ status: "not-enough-queries" });
  expect(h.rows()).toEqual([tail]);

  const answer = text({ rowId: 4, turnId: "background" });
  h.deltas(10, [{ op: "row.appended", row: answer }]);
  expect(await h.store.loadAllOlder()).toMatchObject({ status: "not-enough-queries" });
  expect(h.rowsRange).toHaveBeenCalledTimes(1);

  const followup = user({ rowId: 5, turnId: "followup", text: "Follow-up question" });
  h.deltas(11, [{ op: "row.appended", row: followup }]);
  expect(await h.store.loadAllOlder()).toMatchObject({ status: "hydrated" });
  expect(h.rowsRange).toHaveBeenCalledTimes(2);
  expect(h.rows()).toEqual([earlier, first, tail, answer, followup]);
});

it("immediately settles an accepted input whose authoritative row arrived before watchdog registration", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const h = await openProjection();
  const projected = user({ rowId: 1, sourceCommandId: "already-visible" });
  h.snapshot(10, [projected]);
  h.store.markCommandPending({ commandId: "already-visible", type: "sendText", issuedAt: 1 });
  h.store.expectAcceptedInputProjection("already-visible");
  expect(h.store.getState().optimisticCommands).toEqual([]);
  await vi.runOnlyPendingTimersAsync();
  expect(h.resync).not.toHaveBeenCalled();
  expect(h.rows()).toEqual([projected]);
});
