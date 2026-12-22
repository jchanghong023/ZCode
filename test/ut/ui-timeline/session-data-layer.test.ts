import { afterEach, describe, expect, it, vi } from "bun:test";
import { conversationTopic } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { SessionDataLayer } from "../../../packages/ui/src/v4/sessionDataLayer.js";
import type { ConversationTransport } from "../../../packages/ui/src/v4/transport.js";
import { header, user } from "./fixtures.js";

type FrameListener = (
  frame: never,
  context?: { deliveryKind: "online" | "initial" | "recovery" },
) => void;

function makeLayer(keepWarmMs = 1000) {
  let frameListener: FrameListener | undefined;
  let offCalls = 0;
  const subscribe = vi.fn(async (params: { topic: string }) => ({
    ack: {
      subscriptionId: `sub:${params.topic}`,
      mode: "snapshot" as const,
      logEpoch: "epoch-1",
    },
  }));
  const unsubscribe = vi.fn(async () => {});
  const queryCommands = vi.fn(async (params: unknown) => ({ params }));
  const transport = {
    subscribe,
    activate: () => {},
    unsubscribe,
    queryCommands,
    resync: async () => ({ ack: { subscriptionId: "x", mode: "snapshot", logEpoch: "epoch-1" } }),
    sendCommand: async () => ({}),
    rowsRange: async () => ({ rows: [], atRevision: 1, atLogEpoch: "epoch-1", hasMore: false }),
    attachmentPut: async () => ({}),
    attachmentRead: async () => ({}),
    attachmentReadRange: async () => ({}),
    onFrame: (listener: FrameListener) => {
      frameListener = listener;
      return () => {
        offCalls += 1;
      };
    },
    onAssemblyFault: () => () => {},
  } as unknown as ConversationTransport;
  const layer = new SessionDataLayer({ transport, keepWarmMs });
  return {
    layer,
    subscribe,
    unsubscribe,
    queryCommands,
    offCalls: () => offCalls,
    deliver: (sessionId: string, seq = 100) =>
      frameListener?.({
        topic: conversationTopic(sessionId),
        subscriptionId: `sub:${conversationTopic(sessionId)}`,
        fromSeq: 0,
        toSeq: seq,
        sentAt: 1,
        payload: {
          kind: "snapshot",
          snapshot: {
            seq,
            logEpoch: "epoch-1",
            revision: 1,
            rows: {
              window: [header({ rowId: 1 }), user({ rowId: 2 })],
              totalCount: 2,
              firstRowId: 1,
            },
            pendingCommands: [],
            queue: { items: [], returnedInputs: [] },
            backgroundWorks: [],
            subagents: { running: [] },
          },
        },
      } as never),
  };
}

describe("SessionDataLayer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("首次 acquire 为 cold 并触发订阅；同 session 再 acquire 共享同一 store（warm）", async () => {
    const { layer, subscribe } = makeLayer();
    const first = layer.acquire("session-a");
    const second = layer.acquire("session-a");
    expect(first.openKind).toBe("cold");
    expect(second.openKind).toBe("warm");
    expect(second.store).toBe(first.store);
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(subscribe.mock.calls[0]![0].topic).toBe(conversationTopic("session-a"));
    layer.dispose();
  });

  it("帧按 topic 路由到对应 store，未知 topic 静默忽略", async () => {
    const { layer, deliver } = makeLayer();
    const a = layer.acquire("session-a");
    const b = layer.acquire("session-b");
    await vi.waitFor(() => expect(a.store.getState().status).toBe("live"));
    deliver("session-a");
    expect(a.store.getState().snapshot?.seq).toBe(100);
    expect(b.store.getState().snapshot).toBeNull();
    deliver("session-unknown");
    expect(b.store.getState().snapshot).toBeNull();
    deliver("session-b");
    expect(b.store.getState().snapshot?.seq).toBe(100);
    layer.dispose();
  });

  it("引用计数归零进 keep-warm：提前再 acquire 命中 keep_warm 并取消退订；过期才关 store", async () => {
    vi.useFakeTimers();
    const { layer } = makeLayer(1000);
    const lease = layer.acquire("session-a");
    const store = lease.store;
    lease.release();
    // release 幂等：重复 release 不二次递减（否则 refCount 变负、提前启动退订）。
    lease.release();
    const revived = layer.acquire("session-a");
    expect(revived.openKind).toBe("keep_warm");
    expect(revived.store).toBe(store);
    vi.advanceTimersByTime(5000);
    expect(store.getState().status).not.toBe("closed");

    revived.release();
    vi.advanceTimersByTime(999);
    expect(store.getState().status).not.toBe("closed");
    vi.advanceTimersByTime(1);
    expect(store.getState().status).toBe("closed");

    const fresh = layer.acquire("session-a");
    expect(fresh.openKind).toBe("cold");
    expect(fresh.store).not.toBe(store);
    layer.dispose();
  });

  it("双 lease 时只释放一个不退订（release 幂等不误减计数）", async () => {
    vi.useFakeTimers();
    const { layer } = makeLayer(1000);
    const l1 = layer.acquire("session-a");
    const l2 = layer.acquire("session-a");
    l1.release();
    l1.release();
    vi.advanceTimersByTime(5000);
    expect(l1.store.getState().status).not.toBe("closed");
    l2.release();
    vi.advanceTimersByTime(1000);
    expect(l1.store.getState().status).toBe("closed");
    layer.dispose();
  });

  it("forget 立即丢弃投影并关 store，迟到帧无法再落入；未知 session 无事发生", async () => {
    const { layer, deliver } = makeLayer();
    const lease = layer.acquire("session-a");
    await vi.waitFor(() => expect(lease.store.getState().status).toBe("live"));
    deliver("session-a");
    expect(lease.store.getState().snapshot).not.toBeNull();
    layer.forget("session-a");
    expect(lease.store.getState().status).toBe("closed");
    // forget 终结时投影被清空（INITIAL_STATE），迟到帧不能把它复活。
    expect(lease.store.getState().snapshot).toBeNull();
    deliver("session-a", 200);
    expect(lease.store.getState().snapshot).toBeNull();
    const fresh = layer.acquire("session-a");
    expect(fresh.store).not.toBe(lease.store);
    expect(fresh.openKind).toBe("cold");
    layer.forget("never-existed");
    layer.dispose();
  });

  it("dispose 退订帧监听并关闭全部 store；释放后 acquire 抛错；dispose 幂等", async () => {
    const { layer, offCalls } = makeLayer();
    const a = layer.acquire("session-a");
    const b = layer.acquire("session-b");
    layer.dispose();
    layer.dispose();
    expect(offCalls()).toBe(1);
    expect(a.store.getState().status).toBe("closed");
    expect(b.store.getState().status).toBe("closed");
    expect(() => layer.acquire("session-c")).toThrow(/已释放/);
  });
});
