// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { ZCodeAgentSessionTarget } from "@zcode/client/aireq";
import {
  V4_WIRE_PROTOCOL_VERSION,
  type ConversationDelta,
  type ConversationTopicFrame,
  type ConversationTopicWireCandidate,
  type WireConversationRow,
} from "@zcode/shared/zcode-protocol-v4";
import { buildConversationSnapshot } from "../../../packages/server/src/native/runtime.js";
import { useConversation } from "../../../packages/web/src/chat/useConversation.js";
import type { AgentConnection } from "../../../packages/web/src/chat/useAgentConnection.js";
import { actCall, deferred, flush, renderHook } from "./harness.js";

const topic = "conversation/sess-1";
const logEpoch = "epoch-1";

function textRow(rowId: number, text = `reply-${rowId}`): WireConversationRow {
  return {
    kind: "assistantText",
    rowId,
    turnId: "turn-1",
    text,
    state: "complete",
    createdAt: rowId,
    createdAtSeq: rowId,
  } as WireConversationRow;
}

function headerRow(): WireConversationRow {
  return {
    kind: "turnHeader",
    rowId: 1,
    turnId: "turn-1",
    origin: "userInput",
    state: "completedSuccess",
    startedAt: 1,
    createdAt: 1,
    createdAtSeq: 1,
  } as WireConversationRow;
}

type SessionParam = Parameters<typeof buildConversationSnapshot>[0];

function snapshotFor(rows: WireConversationRow[], overrides: Partial<SessionParam> = {}) {
  const record: SessionParam = {
    sessionId: "sess-1",
    workspaceKey: "/project",
    workspaceRef: { workspacePath: "/project" },
    skills: [],
    logEpoch,
    seq: rows.length,
    revision: 5,
    phase: "completedSuccess",
    createdAt: 1,
    lastActivityAt: rows.length,
    meta: { title: "测试会话", titleSource: "generated" },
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
    ...overrides,
  };
  return buildConversationSnapshot(record);
}

interface Harness {
  connection: AgentConnection;
  subscribe: ReturnType<typeof vi.fn>;
  unsubscribe: ReturnType<typeof vi.fn>;
  resync: ReturnType<typeof vi.fn>;
  rowsRange: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  emit: (wire: ConversationTopicWireCandidate) => void;
  wire: (
    frame: ConversationTopicFrame,
    deliveryKind?: "initial" | "online" | "recovery",
  ) => ConversationTopicWireCandidate;
  snapshotFrame: (
    snapshot: ReturnType<typeof snapshotFor>,
    options?: { subscriptionId?: string; deliveryKind?: "initial" | "online" | "recovery" },
  ) => ConversationTopicWireCandidate;
  deltaFrame: (
    fromSeq: number,
    toSeq: number,
    deltas: ConversationDelta[],
    options?: { subscriptionId?: string },
  ) => ConversationTopicWireCandidate;
}

function makeHarness(): Harness {
  let listener: ((candidate: ConversationTopicWireCandidate) => void) | undefined;
  const dispose = vi.fn();
  const subscribe = vi.fn(async (params: { sessionId: string }) => ({
    ack: { subscriptionId: `sub-${params.sessionId}`, mode: "snapshot" as const, logEpoch },
  }));
  const unsubscribe = vi.fn(async () => undefined);
  const resync = vi.fn(async () => ({}));
  const rowsRange = vi.fn(async () => ({
    rows: [] as WireConversationRow[],
    atRevision: 5,
    atLogEpoch: logEpoch,
    hasMore: false,
  }));
  const agent = {
    subscribeConversationV4: subscribe,
    unsubscribeConversationV4: unsubscribe,
    resyncConversationV4: resync,
    conversationRowsRangeV4: rowsRange,
    onDynamicConversationFrame: vi.fn(
      (_workspace: unknown) => (callback: (candidate: ConversationTopicWireCandidate) => void) => {
        listener = callback;
        return { dispose };
      },
    ),
  };
  let ordinal = 0;
  const wire: Harness["wire"] = (frame, deliveryKind = "initial") => ({
    wireVersion: V4_WIRE_PROTOCOL_VERSION,
    kind: "complete",
    deliveryKind,
    logicalFrameId: `frame-${++ordinal}`,
    logicalFrameOrdinal: ordinal,
    topic: frame.topic,
    subscriptionId: frame.subscriptionId,
    frame,
  });
  const snapshotFrame: Harness["snapshotFrame"] = (snapshot, options = {}) => {
    const subscriptionId = options.subscriptionId ?? `sub-${snapshot.sessionId}`;
    return wire(
      {
        topic: `conversation/${snapshot.sessionId}`,
        subscriptionId,
        fromSeq: 0,
        toSeq: snapshot.seq,
        sentAt: 1000,
        payload: { kind: "snapshot", snapshot },
      },
      options.deliveryKind ?? "initial",
    );
  };
  const deltaFrame: Harness["deltaFrame"] = (fromSeq, toSeq, deltas, options = {}) =>
    wire({
      topic,
      subscriptionId: options.subscriptionId ?? "sub-sess-1",
      fromSeq,
      toSeq,
      sentAt: 1000 + toSeq,
      payload: { kind: "deltas", deltas },
    } as ConversationTopicFrame);
  return {
    connection: { agent, clientId: "client-1" } as unknown as AgentConnection,
    subscribe,
    unsubscribe,
    resync,
    rowsRange,
    dispose,
    emit: (candidate) => {
      act(() => listener?.(candidate));
    },
    wire,
    snapshotFrame,
    deltaFrame,
  };
}

const target: ZCodeAgentSessionTarget = {
  workspacePath: "/project",
  workspaceIdentity: "project:one",
  sessionId: "sess-1",
};

function mount(harness: Harness, initialTarget: ZCodeAgentSessionTarget | null = target) {
  return renderHook(
    (p: { connection: AgentConnection | null; target: ZCodeAgentSessionTarget | null }) =>
      useConversation(p.connection, p.target),
    { connection: harness.connection, target: initialTarget },
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useConversation 订阅与快照", () => {
  it("无连接或无目标时不订阅，返回空视图", async () => {
    const harness = makeHarness();
    const view = mount(harness, null);
    await flush();
    expect(harness.subscribe).not.toHaveBeenCalled();
    expect(view.result.rows).toEqual([]);
    expect(view.result.ready).toBe(false);
    expect(view.result.pendingGuides).toBeUndefined();
    view.unmount();

    const noConnection = renderHook(
      (p: { connection: AgentConnection | null; target: ZCodeAgentSessionTarget | null }) =>
        useConversation(p.connection, p.target),
      { connection: null, target },
    );
    await flush();
    expect(harness.subscribe).not.toHaveBeenCalled();
    noConnection.unmount();
  });

  it("ACK 前到达的快照帧先缓存、ACK 后接纳；就绪后暴露标题、阶段与行", async () => {
    const harness = makeHarness();
    const subscribeGate = deferred<{
      ack: { subscriptionId: string; mode: "snapshot"; logEpoch: string };
    }>();
    harness.subscribe.mockImplementationOnce(() => subscribeGate.promise);
    const view = mount(harness);
    await flush();
    expect(harness.subscribe).toHaveBeenCalledWith({
      workspacePath: "/project",
      workspaceIdentity: "project:one",
      sessionId: "sess-1",
    });

    const rows = [headerRow(), textRow(2)];
    const snapshot = snapshotFor(rows);
    harness.emit(harness.snapshotFrame(snapshot));
    expect(view.result.ready).toBe(false);
    expect(view.result.rows).toEqual([]);

    await actCall(async () =>
      subscribeGate.resolve({ ack: { subscriptionId: "sub-sess-1", mode: "snapshot", logEpoch } }),
    );
    expect(view.result.ready).toBe(true);
    expect(view.result.rows).toEqual(rows);
    expect(view.result.title).toBe("测试会话");
    expect(view.result.phase).toBe("completedSuccess");
    expect(view.result.totalCount).toBe(2);
    expect(view.result.hasOlder).toBe(false);
    expect(view.result.pendingGuides).toEqual([]);
    expect(view.result.subagentDirectoryRevision).toBe(1);
    view.unmount();
    expect(harness.dispose).toHaveBeenCalledTimes(1);
    expect(harness.unsubscribe).toHaveBeenCalledWith({
      workspacePath: "/project",
      workspaceIdentity: "project:one",
      subscriptionId: "sub-sess-1",
    });
  });

  it("忽略其它主题、旧订阅代际与异会话快照", async () => {
    const harness = makeHarness();
    const view = mount(harness);
    await flush();

    const foreignSnapshot = snapshotFor([headerRow(), textRow(2, "foreign")], {
      sessionId: "sess-other",
    });
    const foreignWire = harness.snapshotFrame(foreignSnapshot);
    harness.emit({ ...foreignWire, topic: "conversation/sess-other" });
    harness.emit(
      harness.snapshotFrame(snapshotFor([headerRow(), textRow(2, "old-sub")]), {
        subscriptionId: "sub-old",
      }),
    );
    harness.emit(harness.snapshotFrame(foreignSnapshot));
    expect(view.result.rows).toEqual([]);
    expect(view.result.ready).toBe(false);

    harness.emit(harness.snapshotFrame(snapshotFor([headerRow(), textRow(2, "mine")])));
    expect(view.result.rows.map((row) => row.rowId)).toEqual([1, 2]);
    expect(view.result.ready).toBe(true);
    view.unmount();
  });

  it("订阅被拒时报错，reload 重新订阅并在新快照到达后清除错误", async () => {
    const harness = makeHarness();
    harness.subscribe.mockRejectedValueOnce(new Error("denied"));
    const view = mount(harness);
    await flush();
    expect(view.result.error).toBe("无法打开此会话，请重新加载历史。");
    expect(view.result.ready).toBe(false);

    act(() => view.result.reload());
    expect(view.result.error).toBe("");
    await flush();
    expect(harness.subscribe).toHaveBeenCalledTimes(2);

    harness.emit(harness.snapshotFrame(snapshotFor([headerRow(), textRow(2)])));
    expect(view.result.ready).toBe(true);
    expect(view.result.error).toBe("");
    view.unmount();
  });

  it("卸载时已确认的订阅退订；ACK 在卸载后到达时立即退订该代际", async () => {
    const harness = makeHarness();
    const gate = deferred<{
      ack: { subscriptionId: string; mode: "snapshot"; logEpoch: string };
    }>();
    harness.subscribe.mockImplementationOnce(() => gate.promise);
    const view = mount(harness);
    await flush();
    view.unmount();
    expect(harness.unsubscribe).not.toHaveBeenCalled();

    await actCall(async () =>
      gate.resolve({ ack: { subscriptionId: "sub-late", mode: "snapshot", logEpoch } }),
    );
    expect(harness.unsubscribe).toHaveBeenCalledWith({
      workspacePath: "/project",
      workspaceIdentity: "project:one",
      subscriptionId: "sub-late",
    });
  });

  it("连接或目标切换后旧快照仅供阅读（phase 等运行态不可见），新快照到达后恢复就绪", async () => {
    const harness = makeHarness();
    const view = mount(harness);
    await flush();
    harness.emit(harness.snapshotFrame(snapshotFor([headerRow(), textRow(2)])));
    expect(view.result.ready).toBe(true);

    const other = makeHarness();
    view.rerender({ connection: other.connection, target });
    expect(view.result.ready).toBe(false);
    expect(view.result.phase).toBeUndefined();
    expect(view.result.statusSnapshot).toBeUndefined();
    expect(view.result.rows).toHaveLength(2);
    await flush();
    other.emit(other.snapshotFrame(snapshotFor([headerRow(), textRow(2)])));
    expect(view.result.ready).toBe(true);
    view.unmount();
  });
});

describe("useConversation 增量与同步故障", () => {
  async function readyView(rows: WireConversationRow[] = [headerRow(), textRow(2)]) {
    const harness = makeHarness();
    const view = mount(harness);
    await flush();
    const snapshot = snapshotFor(rows);
    harness.emit(harness.snapshotFrame(snapshot));
    expect(view.result.ready).toBe(true);
    return { harness, view, snapshot };
  }

  it("连续增量追加行并推进水位，重复增量不重复应用", async () => {
    const { harness, view } = await readyView();
    const appended = textRow(3, "new reply");
    harness.emit(harness.deltaFrame(2, 3, [{ op: "row.appended", row: appended }]));
    expect(view.result.rows).toHaveLength(3);
    expect(view.result.rows[2]).toEqual(appended);
    expect(view.result.subagentDirectoryRevision).toBe(1);

    harness.emit(harness.deltaFrame(2, 3, [{ op: "row.appended", row: appended }]));
    expect(view.result.rows).toHaveLength(3);

    harness.emit(harness.deltaFrame(3, 4, [{ op: "row.appended", row: textRow(4) }]));
    expect(view.result.rows).toHaveLength(4);
    view.unmount();
  });

  it("增量序号缺口触发强制快照重同步，重同步进行中不重复发起", async () => {
    const { harness, view } = await readyView();
    const gate = deferred<Record<string, never>>();
    harness.resync.mockImplementationOnce(() => gate.promise);

    harness.emit(harness.deltaFrame(9, 10, [{ op: "row.appended", row: textRow(10) }]));
    expect(harness.resync).toHaveBeenCalledTimes(1);
    expect(harness.resync).toHaveBeenCalledWith({
      workspacePath: "/project",
      workspaceIdentity: "project:one",
      subscriptionId: "sub-sess-1",
      base: null,
      forceSnapshot: true,
    });
    expect(view.result.rows).toHaveLength(2);

    harness.emit(harness.deltaFrame(11, 12, [{ op: "row.appended", row: textRow(12) }]));
    expect(harness.resync).toHaveBeenCalledTimes(1);

    await actCall(async () => gate.resolve({}));
    harness.emit(harness.deltaFrame(13, 14, [{ op: "row.appended", row: textRow(14) }]));
    expect(harness.resync).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it("重同步失败时报错并保持就绪降级，之后的有效快照清除错误", async () => {
    const { harness, view } = await readyView();
    harness.resync.mockRejectedValueOnce(new Error("resync down"));
    harness.emit(harness.deltaFrame(9, 10, [{ op: "row.appended", row: textRow(10) }]));
    await flush();
    expect(view.result.error).toBe("会话同步失败，请重新加载历史。");
    expect(view.result.ready).toBe(false);

    harness.emit(harness.snapshotFrame(snapshotFor([headerRow(), textRow(2, "recovered")])));
    expect(view.result.error).toBe("");
    expect(view.result.ready).toBe(true);
    view.unmount();
  });

  it("物理帧校验故障触发重同步，恢复快照随后被接纳", async () => {
    const { harness, view } = await readyView();
    const badFrame = harness.wire(
      {
        topic,
        subscriptionId: "sub-sess-1",
        fromSeq: 2,
        toSeq: 3,
        sentAt: 1003,
        payload: { kind: "snapshot", snapshot: { bogus: true } },
      } as unknown as ConversationTopicFrame,
      "online",
    );
    harness.emit(badFrame);
    expect(harness.resync).toHaveBeenCalledTimes(1);

    harness.emit(
      harness.snapshotFrame(snapshotFor([headerRow(), textRow(2, "healed")], { seq: 3 }), {
        deliveryKind: "recovery",
      }),
    );
    await flush();
    expect(view.result.ready).toBe(true);
    expect(view.result.rows.map((row) => row.rowId)).toEqual([1, 2]);
    view.unmount();
  });

  it("状态单键更新与行删除都使子代理目录失效计数增加，普通追加不增加", async () => {
    const { harness, view } = await readyView();
    expect(view.result.subagentDirectoryRevision).toBe(1);

    harness.emit(harness.deltaFrame(2, 3, [{ op: "state.updated", patch: { revision: 99 } }]));
    expect(view.result.revision).toBe(99);
    expect(view.result.subagentDirectoryRevision).toBe(2);

    harness.emit(harness.deltaFrame(3, 4, [{ op: "row.appended", row: textRow(3) }]));
    expect(view.result.subagentDirectoryRevision).toBe(2);

    harness.emit(harness.deltaFrame(4, 5, [{ op: "row.removed", fromRowId: 3 }]));
    expect(view.result.subagentDirectoryRevision).toBe(3);
    expect(view.result.rows.map((row) => row.rowId)).toEqual([1, 2]);
    view.unmount();
  });
});

describe("useConversation 向前分页", () => {
  function longRows(count: number): WireConversationRow[] {
    return [headerRow(), ...Array.from({ length: count - 1 }, (_, i) => textRow(i + 2))];
  }

  it("无更早历史或未就绪时 loadOlder 不发请求", async () => {
    const harness = makeHarness();
    const view = mount(harness);
    await flush();
    await actCall(async () => view.result.loadOlder());
    expect(harness.rowsRange).not.toHaveBeenCalled();

    harness.emit(harness.snapshotFrame(snapshotFor(longRows(3))));
    expect(view.result.hasOlder).toBe(false);
    await actCall(async () => view.result.loadOlder());
    expect(harness.rowsRange).not.toHaveBeenCalled();
    view.unmount();
  });

  it("按首行游标拉取更早行并拼到窗口前，分页期间拒绝并发重复拉取", async () => {
    const harness = makeHarness();
    const view = mount(harness);
    await flush();
    harness.emit(harness.snapshotFrame(snapshotFor(longRows(70))));
    expect(view.result.hasOlder).toBe(true);
    const firstVisible = view.result.rows[0]!.rowId;
    expect(firstVisible).toBe(11);

    const gate = deferred<{
      rows: WireConversationRow[];
      atRevision: number;
      atLogEpoch: string;
      hasMore: boolean;
    }>();
    harness.rowsRange.mockImplementationOnce(() => gate.promise);
    let pending!: Promise<void>;
    act(() => {
      pending = view.latest().loadOlder();
    });
    await flush();
    expect(view.result.loadingOlder).toBe(true);
    act(() => {
      void view.latest().loadOlder();
    });
    expect(harness.rowsRange).toHaveBeenCalledTimes(1);
    expect(harness.rowsRange).toHaveBeenCalledWith({
      workspacePath: "/project",
      workspaceIdentity: "project:one",
      sessionId: "sess-1",
      beforeRowId: 11,
      limit: 60,
    });

    const older = [textRow(9), textRow(10)];
    await actCall(async () =>
      gate.resolve({ rows: older, atRevision: 5, atLogEpoch: logEpoch, hasMore: true }),
    );
    await pending.catch(() => undefined);
    expect(view.result.loadingOlder).toBe(false);
    expect(view.result.rows.slice(0, 3).map((row) => row.rowId)).toEqual([9, 10, 11]);
    expect(view.result.error).toBe("");
    view.unmount();
  });

  it("分页结果的日志代际或修订落后于当前快照时丢弃", async () => {
    const harness = makeHarness();
    const view = mount(harness);
    await flush();
    harness.emit(harness.snapshotFrame(snapshotFor(longRows(70))));
    const before = view.result.rows.map((row) => row.rowId);

    harness.rowsRange.mockResolvedValueOnce({
      rows: [textRow(10)],
      atRevision: 4,
      atLogEpoch: logEpoch,
      hasMore: true,
    });
    await actCall(async () => view.result.loadOlder());
    expect(view.result.rows.map((row) => row.rowId)).toEqual(before);

    harness.rowsRange.mockResolvedValueOnce({
      rows: [textRow(10)],
      atRevision: 5,
      atLogEpoch: "epoch-old",
      hasMore: true,
    });
    await actCall(async () => view.result.loadOlder());
    expect(view.result.rows.map((row) => row.rowId)).toEqual(before);
    view.unmount();
  });

  it("分页失败时报错并结束加载态，保留已有窗口", async () => {
    const harness = makeHarness();
    const view = mount(harness);
    await flush();
    harness.emit(harness.snapshotFrame(snapshotFor(longRows(70))));
    harness.rowsRange.mockRejectedValueOnce(new Error("range down"));

    await actCall(async () => view.result.loadOlder());

    expect(view.result.error).toBe("无法读取更早的消息，请重新加载历史。");
    expect(view.result.loadingOlder).toBe(false);
    expect(view.result.rows[0]!.rowId).toBe(11);
    view.unmount();
  });
});
