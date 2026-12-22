import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  conversationTopic,
  type ConversationRow,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  advanceConversationRowsPartition,
  ConversationProjectionStore,
  getConversationRowsPartition,
  hasOlderRows,
  memoizeByRows,
  mergeOlderRows,
  requiresAcceptedInputProjection,
  shouldAutoLoadIncompleteLeadingTurn,
} from "../../../packages/ui/src/v4/conversationProjectionStore.js";
import type { ConversationTransport } from "../../../packages/ui/src/v4/transport.js";
import { header, text, tool, user } from "./fixtures.js";

const topic = conversationTopic("session-timeline");
const SUB = "sub-1";

function snap(rows: readonly ConversationRow[], over: Record<string, unknown> = {}) {
  const arr = rows as unknown[];
  return {
    seq: 100,
    logEpoch: "epoch-1",
    revision: 1,
    rows: {
      window: arr,
      totalCount: arr.length,
      firstRowId: arr[0] ? (arr[0] as { rowId: number }).rowId : null,
    },
    pendingCommands: [],
    queue: { items: [], returnedInputs: [] },
    backgroundWorks: [],
    subagents: { running: [] },
    ...over,
  } as never;
}

function frameOf(payload: unknown, fromSeq: number, toSeq: number) {
  return { topic, subscriptionId: SUB, fromSeq, toSeq, sentAt: 1, payload } as never;
}

function makeStore(over: { snapshot?: unknown; transport?: Record<string, unknown> } = {}) {
  const resync = vi.fn(async (_params: unknown) => ({
    ack: { subscriptionId: SUB, mode: "snapshot", logEpoch: "epoch-1" },
  }));
  const rowsRange = vi.fn(async (_params: unknown) => ({
    rows: [],
    atRevision: 1,
    atLogEpoch: "epoch-1",
    hasMore: false,
  }));
  const unsubscribe = vi.fn(async (_subscriptionId: string) => {});
  const subscribe = vi.fn(async (_params: unknown) => ({
    ack: { subscriptionId: SUB, mode: "snapshot", logEpoch: "epoch-1" },
  }));
  let store: ConversationProjectionStore;
  const transport = {
    subscribe,
    activate: () => {
      store.handleFrame(
        frameOf(
          {
            kind: "snapshot",
            snapshot: over.snapshot ?? snap([header({ rowId: 1 }), user({ rowId: 2 })]),
          },
          0,
          100,
        ),
        { deliveryKind: "initial" },
      );
    },
    resync,
    rowsRange,
    unsubscribe,
    sendCommand: async () => ({}),
    queryCommands: async () => ({}),
    attachmentPut: async () => ({}),
    attachmentRead: async () => ({}),
    attachmentReadRange: async () => ({}),
    onFrame: () => () => {},
    onAssemblyFault: () => () => {},
    ...over.transport,
  } as unknown as ConversationTransport;
  store = new ConversationProjectionStore(topic, transport);
  return { store, resync, rowsRange, unsubscribe, subscribe };
}

afterEach(() => {
  vi.useRealTimers();
});

const fakeRows = (spec: Array<[number, string, string]>) =>
  spec.map(([rowId, turnId, kind]) => ({ rowId, turnId, kind })) as never;

describe("hasOlderRows / shouldAutoLoadIncompleteLeadingTurn", () => {
  const withFirst = (firstRowId: number | null, rows: unknown[]) =>
    ({ rows: { window: rows, firstRowId } }) as never;

  it("窗口首行大于 firstRowId 才有更早行；空窗/无快照/未知锚点皆 false", () => {
    expect(hasOlderRows(withFirst(1, [{ rowId: 5 }]))).toBe(true);
    expect(hasOlderRows(withFirst(5, [{ rowId: 5 }]))).toBe(false);
    expect(hasOlderRows(withFirst(null, [{ rowId: 5 }]))).toBe(false);
    expect(hasOlderRows(withFirst(1, []))).toBe(false);
    expect(hasOlderRows(null)).toBe(false);
  });

  it("首轮缺 turnHeader 且有更早行、非在途 → 应自动补拉（lightBoundary 首行也不例外）", () => {
    const rows = [
      { rowId: 5, turnId: "t1", kind: "timelineMarker" },
      { rowId: 6, turnId: "t1", kind: "assistantText" },
    ];
    expect(shouldAutoLoadIncompleteLeadingTurn(withFirst(1, rows), false)).toBe(true);
    expect(shouldAutoLoadIncompleteLeadingTurn(withFirst(1, rows), true)).toBe(false);
    const withHeader = [{ rowId: 4, turnId: "t1", kind: "turnHeader" }, ...rows];
    expect(shouldAutoLoadIncompleteLeadingTurn(withFirst(1, withHeader), false)).toBe(false);
    // header 属于别的轮不算首轮完整（置于窗内第二行、首行仍属 t1）。
    const otherHeader = [rows[0], { rowId: 4, turnId: "t0", kind: "turnHeader" }, rows[1]];
    expect(shouldAutoLoadIncompleteLeadingTurn(withFirst(1, otherHeader), false)).toBe(true);
    expect(shouldAutoLoadIncompleteLeadingTurn(withFirst(5, rows), false)).toBe(false);
  });
});

describe("mergeOlderRows", () => {
  it("只收窗口首行之前的行、保持取回顺序前插；无可并入 → null", () => {
    const window = fakeRows([
      [5, "t", "userInput"],
      [6, "t", "assistantText"],
    ]);
    const fetched = fakeRows([
      [9, "t", "toolCall"],
      [4, "t", "toolCall"],
      [5, "t", "userInput"],
      [3, "t", "toolCall"],
    ]);
    expect(mergeOlderRows(window, fetched)?.map((r) => r.rowId)).toEqual([4, 3, 5, 6]);
    expect(mergeOlderRows(window, fakeRows([[5, "t", "userInput"]]))).toBeNull();
    expect(mergeOlderRows(window, [])).toBeNull();
    expect(mergeOlderRows([], fetched)?.map((r) => r.rowId)).toEqual([9, 4, 5, 3]);
  });
});

describe("rows 分区与按行备忘", () => {
  it("尾轮 = 最后一行所在轮的全部行；交错轮次使 history 为空;同数组引用复用", () => {
    const rows = fakeRows([
      [1, "t1", "userInput"],
      [2, "t1", "assistantText"],
      [3, "t2", "userInput"],
    ]);
    const p = getConversationRowsPartition(rows);
    expect(p.history.map((r) => r.rowId)).toEqual([1, 2]);
    expect(p.tail.map((r) => r.rowId)).toEqual([3]);
    expect(getConversationRowsPartition(rows)).toBe(p);
    const interleaved = fakeRows([
      [1, "t1", "userInput"],
      [2, "t2", "userInput"],
      [3, "t1", "assistantText"],
    ]);
    const p2 = getConversationRowsPartition(interleaved);
    expect(p2.history).toEqual([]);
    expect(p2.tail).toEqual(interleaved);
    expect(getConversationRowsPartition([])).toEqual({ history: [], tail: [] });
  });

  it("memoizeByRows 同数组只算一次、新数组重算", () => {
    let calls = 0;
    const memo = memoizeByRows((rows) => {
      calls += 1;
      return rows.length;
    });
    const a = fakeRows([[1, "t", "userInput"]]);
    expect(memo(a)).toBe(1);
    expect(memo(a)).toBe(1);
    expect(calls).toBe(1);
    expect(memo(fakeRows([[1, "t", "userInput"]]))).toBe(1);
    expect(calls).toBe(2);
  });

  it("advanceConversationRowsPartition：尾轮内增量沿用 history 引用，越界增量不登记", () => {
    const prev = fakeRows([
      [1, "t1", "userInput"],
      [2, "t1", "assistantText"],
      [3, "t2", "userInput"],
      [4, "t2", "assistantText"],
    ]);
    const prevPartition = getConversationRowsPartition(prev);
    const nextRow = { rowId: 5, turnId: "t2", kind: "toolCall" } as never;
    const next = [...prev, nextRow];
    advanceConversationRowsPartition(prev, next, [{ op: "row.appended", row: nextRow }] as never);
    const advanced = getConversationRowsPartition(next);
    expect(advanced.history).toBe(prevPartition.history);
    expect(advanced.tail.map((r) => r.rowId)).toEqual([3, 4, 5]);

    // 历史行 upsert → 不登记，首次读取整窗重建（history 不是旧引用）。
    const prev2 = fakeRows([
      [1, "t1", "userInput"],
      [2, "t1", "assistantText"],
      [3, "t2", "userInput"],
    ]);
    const pPrev2 = getConversationRowsPartition(prev2);
    const changed = [...prev2];
    changed[0] = { rowId: 1, turnId: "t1", kind: "userInput" } as never;
    advanceConversationRowsPartition(prev2, changed, [
      { op: "row.upserted", row: changed[0] },
    ] as never);
    expect(getConversationRowsPartition(changed).history).not.toBe(pPrev2.history);

    // row.delta 命中尾轮行 → 登记；命中历史行 → 不登记。
    const prev3 = fakeRows([
      [1, "t1", "userInput"],
      [2, "t2", "assistantText"],
    ]);
    const p3 = getConversationRowsPartition(prev3);
    const next3 = [...prev3];
    advanceConversationRowsPartition(prev3, next3, [
      { op: "row.delta", rowId: 2, path: "text", append: "x" },
    ] as never);
    expect(getConversationRowsPartition(next3).history).toBe(p3.history);
  });
});

describe("ConversationProjectionStore 帧应用", () => {
  it("connect 后 initial snapshot 整体替换并置 live/ready；深相等新行复用旧引用", async () => {
    const first = [header({ rowId: 1 }), user({ rowId: 2 }), text({ rowId: 3 })];
    const { store } = makeStore({ snapshot: snap(first) });
    await store.connect();
    const s1 = store.getState();
    expect(s1.status).toBe("live");
    expect(s1.projectionReady).toBe(true);
    expect(s1.snapshot?.seq).toBe(100);

    const clones = first.map((r) => ({ ...r }));
    store.handleFrame(frameOf({ kind: "snapshot", snapshot: snap(clones as never) }, 100, 100));
    const s2 = store.getState();
    expect(s2.snapshot).not.toBe(s1.snapshot);
    expect(s2.snapshot?.rows.window[1]).toBe(first[1]);
    expect(s2.snapshot?.rows.window[2]).toBe(first[2]);
    await store.close();
  });

  it("连续 delta 衔接才 apply 并推进 seq；断档不改投影且触发同订阅 resync（携当前水位）", async () => {
    const { store, resync } = makeStore();
    await store.connect();
    const revBefore = store.getState().turnNavigatorDirectoryRevision;
    store.handleFrame(
      frameOf(
        { kind: "deltas", deltas: [{ op: "row.appended", row: tool({ rowId: 3 }) }] },
        100,
        101,
      ),
    );
    expect(store.getState().snapshot?.seq).toBe(101);
    expect(store.getState().snapshot?.rows.window.map((r) => r.rowId)).toEqual([1, 2, 3]);
    // assistant/tool delta 不失效导航目录。
    expect(store.getState().turnNavigatorDirectoryRevision).toBe(revBefore);

    store.handleFrame(
      frameOf(
        { kind: "deltas", deltas: [{ op: "row.appended", row: tool({ rowId: 4 }) }] },
        999,
        1000,
      ),
    );
    expect(store.getState().snapshot?.seq).toBe(101);
    expect(resync).toHaveBeenCalledTimes(1);
    expect(resync.mock.calls[0]![0]).toMatchObject({
      subscriptionId: SUB,
      base: { logEpoch: "epoch-1", seq: 101 },
    });

    // 重复/迟到帧静默丢弃：seq 不变、不再 resync（recovery 在途时 online 帧被闸）。
    store.handleFrame(
      frameOf(
        { kind: "deltas", deltas: [{ op: "row.appended", row: tool({ rowId: 5 }) }] },
        100,
        101,
      ),
    );
    expect(store.getState().snapshot?.seq).toBe(101);
    await store.close();
  });

  it("realUser 行追加递增导航目录 revision；guided 非 realUser 不递增", async () => {
    const { store } = makeStore();
    await store.connect();
    const before = store.getState().turnNavigatorDirectoryRevision;
    store.handleFrame(
      frameOf(
        {
          kind: "deltas",
          deltas: [
            {
              op: "row.appended",
              row: user({ rowId: 3, turnId: "t2", origin: "mailbox", text: "sys" }),
            },
          ],
        },
        100,
        101,
      ),
    );
    expect(store.getState().turnNavigatorDirectoryRevision).toBe(before);
    store.handleFrame(
      frameOf(
        { kind: "deltas", deltas: [{ op: "row.appended", row: user({ rowId: 4, turnId: "t2" }) }] },
        101,
        102,
      ),
    );
    expect(store.getState().turnNavigatorDirectoryRevision).toBe(before + 1);
    await store.close();
  });

  it("并发 connect 只认最新代际：迟到的旧 ACK 立即退订且不覆盖新订阅状态", async () => {
    let resolveStale: ((v: never) => void) | undefined;
    const subscribe = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStale = resolve as never;
          }),
      )
      .mockResolvedValueOnce({
        ack: { subscriptionId: "sub-B", mode: "snapshot", logEpoch: "epoch-1" },
      });
    const { store, unsubscribe } = makeStore({
      transport: { subscribe, activate: () => {} },
    });
    const staleConnect = store.connect();
    await store.connect();
    expect(store.getState().subscriptionId).toBe("sub-B");
    resolveStale!({
      ack: { subscriptionId: "sub-A", mode: "snapshot", logEpoch: "epoch-1" },
    } as never);
    await staleConnect;
    expect(unsubscribe).toHaveBeenCalledWith("sub-A");
    expect(store.getState().subscriptionId).toBe("sub-B");
    expect(store.getState().status).toBe("live");
    await store.close();
  });

  it("subscribe 失败落 error 态，retry 再次 connect；快照带失败初始化时 retry 透传 attemptId", async () => {
    const failing = makeStore({
      transport: {
        subscribe: vi
          .fn()
          .mockRejectedValueOnce(new Error("boom"))
          .mockResolvedValue({
            ack: { subscriptionId: SUB, mode: "snapshot", logEpoch: "epoch-1" },
          }),
      },
    });
    await failing.store.connect();
    expect(failing.store.getState()).toMatchObject({ status: "error", lastError: "boom" });
    await failing.store.retry();
    expect(failing.store.getState().status).toBe("live");
    await failing.store.close();

    const withInit = makeStore({
      snapshot: snap([header({ rowId: 1 }), user({ rowId: 2 })], {
        runtimeInitialization: { status: "failed", attemptId: "att-1" },
      }),
    });
    await withInit.store.connect();
    await withInit.store.retry();
    expect(withInit.subscribe.mock.calls[1]![0]).toMatchObject({ retryInitialization: "att-1" });
    await withInit.store.close();
  });

  it("重复 connect 携带当前水位 base，forceSnapshot 不携带", async () => {
    const { store, subscribe } = makeStore();
    await store.connect();
    await store.connect();
    expect(subscribe.mock.calls[1]![0]).toMatchObject({
      base: { logEpoch: "epoch-1", seq: 100 },
    });
    await store.connect({ forceSnapshot: true });
    const thirdParams: Record<string, unknown> = subscribe.mock.calls[2]![0] as Record<
      string,
      unknown
    >;
    expect(thirdParams["base"]).toBeUndefined();
    await store.close();
  });

  it("旧订阅的迟到帧被代际防护丢弃", async () => {
    const { store } = makeStore();
    await store.connect();
    store.handleFrame({
      topic,
      subscriptionId: "WRONG",
      fromSeq: 100,
      toSeq: 200,
      sentAt: 1,
      payload: { kind: "snapshot", snapshot: snap([header({ rowId: 9 })]) },
    } as never);
    expect(store.getState().snapshot?.seq).toBe(100);
    await store.close();
  });
});

describe("optimistic overlay 收口", () => {
  it("requiresAcceptedInputProjection 仅 sendText", () => {
    expect(requiresAcceptedInputProjection("sendText")).toBe(true);
    expect(requiresAcceptedInputProjection("stop")).toBe(false);
    expect(requiresAcceptedInputProjection("")).toBe(false);
  });

  it("sendText 只认 queue/投影行收口，pendingCommands 不算；普通命令认 pendingCommands", async () => {
    const { store } = makeStore();
    await store.connect();
    store.markCommandPending({ commandId: "c-send", type: "sendText", issuedAt: 1 });
    store.markCommandPending({ commandId: "c-stop", type: "stop", issuedAt: 2 });
    expect(store.getState().optimisticCommands.map((c) => c.commandId)).toEqual([
      "c-send",
      "c-stop",
    ]);

    store.handleFrame(
      frameOf(
        {
          kind: "snapshot",
          snapshot: snap([header({ rowId: 1 }), user({ rowId: 2 })], {
            pendingCommands: [{ commandId: "c-send" }, { commandId: "c-stop" }],
          }),
        },
        100,
        100,
      ),
    );
    expect(store.getState().optimisticCommands.map((c) => c.commandId)).toEqual(["c-send"]);

    store.handleFrame(
      frameOf(
        {
          kind: "snapshot",
          snapshot: snap([header({ rowId: 1 }), user({ rowId: 2 })], {
            queue: { items: [{ sourceCommandId: "c-send" }], returnedInputs: [] },
          }),
        },
        100,
        100,
      ),
    );
    expect(store.getState().optimisticCommands).toEqual([]);
    await store.close();
  });

  it("settleCommand 移除已知命令，未知命令不产生新状态引用", async () => {
    const { store } = makeStore();
    await store.connect();
    store.markCommandPending({ commandId: "c1", type: "stop", issuedAt: 1 });
    const before = store.getState();
    store.settleCommand("nope");
    expect(store.getState()).toBe(before);
    store.settleCommand("c1");
    expect(store.getState().optimisticCommands).toEqual([]);
    await store.close();
  });

  it("accepted 输入静默超时触发 recovery；投影先到则看门狗收口不再 resync", async () => {
    vi.useFakeTimers();
    const { store, resync } = makeStore();
    await vi.waitFor(() => store.connect());
    store.markCommandPending({ commandId: "c1", type: "sendText", issuedAt: 1 });
    store.expectAcceptedInputProjection("c1");
    // 投影在宽限内到达（queue 命中）→ overlay 收口，看门狗清除。
    store.handleFrame(
      frameOf(
        {
          kind: "snapshot",
          snapshot: snap([header({ rowId: 1 }), user({ rowId: 2 })], {
            queue: { items: [{ sourceCommandId: "c1" }], returnedInputs: [] },
          }),
        },
        100,
        100,
      ),
    );
    expect(store.getState().optimisticCommands).toEqual([]);
    vi.advanceTimersByTime(10_000);
    expect(resync).not.toHaveBeenCalled();
    await store.close();
    vi.useRealTimers();

    // 静默超时路径。
    vi.useFakeTimers();
    const second = makeStore();
    await vi.waitFor(() => second.store.connect());
    second.store.markCommandPending({ commandId: "c2", type: "sendText", issuedAt: 1 });
    second.store.expectAcceptedInputProjection("c2");
    second.store.expectAcceptedInputProjection("c2"); // 重复登记不重建看门狗
    vi.advanceTimersByTime(2_000);
    expect(second.resync).toHaveBeenCalledTimes(1);
    await second.store.close();
    vi.useRealTimers();
  });
});

describe("assembly fault 恢复阶梯", () => {
  it("错误订阅的 fault 被忽略，不触发 resync", async () => {
    const { store, resync } = makeStore();
    await store.connect();
    store.handleAssemblyFault("WRONG", "online", "proto.frameAssemblyInvalidPayload");
    expect(resync).not.toHaveBeenCalled();
    expect(store.getState().status).toBe("live");
    await store.close();
  });

  it("瞬态 fault 先走 resume 档（携水位、无 forceSnapshot），recovery 帧收口后新 fault 可再起一轮", async () => {
    const { store, resync } = makeStore();
    await store.connect();
    store.handleAssemblyFault(SUB, "online", "some.transient");
    expect(resync).toHaveBeenCalledTimes(1);
    expect(resync.mock.calls[0]![0]).toMatchObject({
      subscriptionId: SUB,
      base: { logEpoch: "epoch-1", seq: 100 },
    });
    expect(resync.mock.calls[0]![0]).not.toHaveProperty("forceSnapshot");
    // 在途重复 fault 不重复起飞（single-flight）。
    store.handleAssemblyFault(SUB, "online", "some.transient");
    expect(resync).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => expect(resync).toHaveBeenCalledTimes(1));
    store.handleFrame(
      frameOf(
        { kind: "snapshot", snapshot: snap([header({ rowId: 1 }), user({ rowId: 2 })]) },
        100,
        100,
      ),
      { deliveryKind: "recovery" },
    );
    // recovery 已收口：下一轮 fault 重新起飞。
    store.handleAssemblyFault(SUB, "online", "some.transient");
    expect(resync).toHaveBeenCalledTimes(2);
    await store.close();
  });

  it("内容确定性 fault 直达 forceSnapshot 档", async () => {
    const { store, resync } = makeStore();
    await store.connect();
    store.handleAssemblyFault(SUB, "online", "proto.frameAssemblyInvalidPayload");
    expect(resync).toHaveBeenCalledTimes(1);
    expect(resync.mock.calls[0]![0]).toMatchObject({ forceSnapshot: true });
    await store.close();
  });

  it("recovery 无帧则超时升级 forceSnapshot，再超时 fail-closed 落 error", async () => {
    const { store, resync } = makeStore();
    await store.connect();
    vi.useFakeTimers();
    store.handleAssemblyFault(SUB, "online", "some.transient");
    await vi.advanceTimersByTimeAsync(0);
    expect(resync).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(resync).toHaveBeenCalledTimes(2);
    expect(resync.mock.calls[1]![0]).toMatchObject({ forceSnapshot: true });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.getState().status).toBe("error");
    expect(store.getState().lastError).toBe("fault.subscription.recoveryFrameTimedOut");
    vi.useRealTimers();
    await store.close();
  });
});

describe("loadOlder / loadAllOlder", () => {
  const olderSnap = () =>
    snap([user({ rowId: 10, text: "latest" }), text({ rowId: 11 })], {
      rows: {
        window: [user({ rowId: 10, text: "latest" }), text({ rowId: 11 })],
        totalCount: 12,
        firstRowId: 1,
      },
    });

  it("纪元不匹配的 rowsRange 结果整体丢弃；匹配则前插合并", async () => {
    const rowsRange = vi
      .fn()
      .mockResolvedValueOnce({
        rows: [user({ rowId: 9, text: "old" })],
        atRevision: 1,
        atLogEpoch: "OTHER",
        hasMore: false,
      })
      .mockResolvedValueOnce({
        rows: [user({ rowId: 9, text: "old" })],
        atRevision: 1,
        atLogEpoch: "epoch-1",
        hasMore: false,
      });
    const { store } = makeStore({ snapshot: olderSnap(), transport: { rowsRange } });
    await store.connect();
    await store.loadOlder();
    expect(store.getState().snapshot?.rows.window.map((r) => r.rowId)).toEqual([10, 11]);
    await store.loadOlder();
    expect(store.getState().snapshot?.rows.window.map((r) => r.rowId)).toEqual([9, 10, 11]);
    expect(store.getState().loadingOlder).toBe(false);
    await store.close();
  });

  it("loadAllOlder 不足两条 query 且首轮完整 → not-enough 终态缓存且不合并探测页", async () => {
    const rowsRange = vi.fn(async () => ({
      rows: [text({ rowId: 9 }), tool({ rowId: 8 })],
      atRevision: 1,
      atLogEpoch: "epoch-1",
      hasMore: false,
    }));
    const completeSnap = snap([header({ rowId: 9 }), user({ rowId: 10 }), text({ rowId: 11 })], {
      rows: {
        window: [header({ rowId: 9 }), user({ rowId: 10 }), text({ rowId: 11 })],
        totalCount: 12,
        firstRowId: 1,
      },
    });
    const { store } = makeStore({ snapshot: completeSnap, transport: { rowsRange } });
    await store.connect();
    expect((await store.loadAllOlder()).status).toBe("not-enough-queries");
    expect(store.getState().snapshot?.rows.window.map((r) => r.rowId)).toEqual([9, 10, 11]);
    await store.close();
  });

  it("loadAllOlder 不足两条 query → not-enough 终态缓存（窗口不合并），同 revision 不再拉取", async () => {
    const rowsRange = vi.fn(async () => ({
      rows: [text({ rowId: 9 }), tool({ rowId: 8 })],
      atRevision: 1,
      atLogEpoch: "epoch-1",
      hasMore: false,
    }));
    const { store } = makeStore({ snapshot: olderSnap(), transport: { rowsRange } });
    await store.connect();
    const first = await store.loadAllOlder();
    expect(first.status).toBe("not-enough-queries");
    // 本快照首轮缺 header（不完整），补齐行被保留合并——仍是 not-enough 终态。
    expect(store.getState().snapshot?.rows.window.map((r) => r.rowId)).toEqual([9, 8, 10, 11]);
    const calls = rowsRange.mock.calls.length;
    const second = await store.loadAllOlder();
    expect(second.status).toBe("not-enough-queries");
    expect(rowsRange.mock.calls.length).toBe(calls);
    await store.close();
  });

  it("close 后终结：退订一次、后续帧与命令登记皆 no-op", async () => {
    const { store, unsubscribe } = makeStore();
    await store.connect();
    await store.close();
    await store.close();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(store.getState().status).toBe("closed");
    store.markCommandPending({ commandId: "x", type: "stop", issuedAt: 1 });
    expect(store.getState().optimisticCommands).toEqual([]);
    store.handleFrame(frameOf({ kind: "snapshot", snapshot: snap([header({ rowId: 1 })]) }, 0, 1));
    expect(store.getState().snapshot?.seq).toBe(100);
  });
});
