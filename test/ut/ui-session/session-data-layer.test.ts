// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "bun:test";
import { SessionDataLayer } from "../../../packages/ui/src/v4/sessionDataLayer.js";
import {
  FakeTransport,
  headerRow,
  installDomStubs,
  makeSnapshot,
  userRow,
} from "./fakeTransport.js";
import { delay } from "./harness.js";

installDomStubs();

const tick = async () => {
  await delay(0);
  await delay(0);
};

let layers: SessionDataLayer[] = [];
function makeLayer(transport: FakeTransport, keepWarmMs = 25) {
  const layer = new SessionDataLayer({ transport: transport.asTransport(), keepWarmMs });
  layers.push(layer);
  return layer;
}

afterEach(async () => {
  for (const layer of layers) layer.dispose();
  layers = [];
  await tick();
});

function seed(transport: FakeTransport, sessionId: string, text: string) {
  transport.setSnapshot(
    sessionId,
    makeSnapshot(sessionId, [headerRow({ rowId: 1 }), userRow({ rowId: 2, text })]),
  );
}

describe("SessionDataLayer 租约生命周期", () => {
  it("首次 acquire 为 cold 并真实订阅，初始快照帧落入 store", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "cold-question");
    const layer = makeLayer(transport);

    const lease = layer.acquire("s1");
    expect(lease.openKind).toBe("cold");
    expect(lease.sessionId).toBe("s1");
    await tick();

    expect(transport.subscribeCalls).toHaveLength(1);
    expect(transport.subscribeCalls[0]?.topic).toBe("conversation/s1");
    const state = lease.store.getState();
    expect(state.status).toBe("live");
    expect(state.projectionReady).toBe(true);
    expect(state.snapshot?.sessionId).toBe("s1");
    expect(state.snapshot?.rows.window[1]).toMatchObject({ text: "cold-question" });
    expect(state.subscriptionId).toBe(transport.subscriptionIdFor("s1"));
  });

  it("同会话重复 acquire 共享同一 store（warm），不重复订阅", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "shared");
    const layer = makeLayer(transport);

    const first = layer.acquire("s1");
    await tick();
    const second = layer.acquire("s1");
    expect(second.openKind).toBe("warm");
    expect(second.store).toBe(first.store);
    expect(transport.subscribeCalls).toHaveLength(1);

    // 只释放一份引用时保活窗不启动，store 仍存活且可继续收帧。
    first.release();
    await delay(40);
    expect(transport.unsubscribeCalls).toEqual([]);
    transport.emitSnapshot(
      "s1",
      makeSnapshot("s1", [headerRow({ rowId: 1 }), userRow({ rowId: 2, text: "after-release" })], {
        seq: 101,
      }),
    );
    await tick();
    expect(second.store.getState().snapshot?.rows.window[1]).toMatchObject({
      text: "after-release",
    });
    second.release();
  });

  it("release 幂等：重复 release 不多减引用，保活窗内重租为 keep_warm 同一 store", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "kept");
    const layer = makeLayer(transport, 30);

    const a = layer.acquire("s1");
    const b = layer.acquire("s1");
    await tick();
    a.release();
    a.release();
    b.release();
    b.release();

    const c = layer.acquire("s1");
    expect(c.openKind).toBe("keep_warm");
    expect(c.store).toBe(a.store);
    expect(transport.subscribeCalls).toHaveLength(1);
    c.release();
  });

  it("保活窗过期后 store 关闭并退订，再次 acquire 为全新 cold 订阅", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "first");
    const layer = makeLayer(transport, 20);

    const lease = layer.acquire("s1");
    await tick();
    const oldStore = lease.store;
    const oldSub = transport.subscriptionIdFor("s1");
    lease.release();
    await delay(50);
    await tick();

    expect(transport.unsubscribeCalls).toContain<typeof oldSub>(oldSub);
    expect(oldStore.getState().status).toBe("closed");

    seed(transport, "s1", "second-open");
    const reopened = layer.acquire("s1");
    expect(reopened.openKind).toBe("cold");
    expect(reopened.store).not.toBe(oldStore);
    await tick();
    expect(transport.subscribeCalls).toHaveLength(2);
    expect(reopened.store.getState().snapshot?.rows.window[1]).toMatchObject({
      text: "second-open",
    });
    reopened.release();
  });

  it("多会话帧只落入各自 topic 的 store", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "one");
    seed(transport, "s2", "two");
    const layer = makeLayer(transport);

    const l1 = layer.acquire("s1");
    const l2 = layer.acquire("s2");
    await tick();
    expect(l1.store.getState().snapshot?.rows.window[1]).toMatchObject({ text: "one" });
    expect(l2.store.getState().snapshot?.rows.window[1]).toMatchObject({ text: "two" });

    transport.emitSnapshot(
      "s2",
      makeSnapshot("s2", [headerRow({ rowId: 1 }), userRow({ rowId: 2, text: "two-updated" })], {
        seq: 101,
      }),
    );
    await tick();
    expect(l2.store.getState().snapshot?.rows.window[1]).toMatchObject({ text: "two-updated" });
    expect(l1.store.getState().snapshot?.rows.window[1]).toMatchObject({ text: "one" });
    l1.release();
    l2.release();
  });

  it("订阅失败落在 store error 态而非 acquire 抛错，清除故障后 retry 可恢复", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "retry-me");
    transport.subscribeError = new Error("fault.subscription.boom");
    const layer = makeLayer(transport);

    const lease = layer.acquire("s1");
    await tick();
    expect(lease.store.getState().status).toBe("error");
    expect(lease.store.getState().lastError).toBe("fault.subscription.boom");
    expect(lease.store.getState().snapshot).toBeNull();

    transport.subscribeError = null;
    await lease.store.retry();
    await tick();
    expect(lease.store.getState().status).toBe("live");
    expect(lease.store.getState().snapshot?.rows.window[1]).toMatchObject({ text: "retry-me" });
    lease.release();
  });

  it("forget 立即丢弃投影并关闭旧 store，迟到帧不复活，重新 acquire 为 cold", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "forgotten");
    const layer = makeLayer(transport, 60_000);

    const lease = layer.acquire("s1");
    await tick();
    const oldStore = lease.store;
    layer.forget("s1");
    await tick();
    expect(oldStore.getState().status).toBe("closed");
    expect(oldStore.getState().snapshot).toBeNull();

    // 旧订阅迟到一帧：已关闭的 store 不得再接受数据。
    transport.emitSnapshot(
      "s1",
      makeSnapshot("s1", [userRow({ rowId: 9, text: "late-frame" })], { seq: 999 }),
    );
    await tick();
    expect(oldStore.getState().snapshot).toBeNull();

    const reopened = layer.acquire("s1");
    expect(reopened.openKind).toBe("cold");
    expect(reopened.store).not.toBe(oldStore);
    await tick();
    expect(transport.subscribeCalls).toHaveLength(2);
    reopened.release();
  });

  it("dispose 关闭全部 store 并解除帧监听，之后 acquire 抛错且 dispose 幂等", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "one");
    seed(transport, "s2", "two");
    const layer = makeLayer(transport, 60_000);

    const l1 = layer.acquire("s1");
    const l2 = layer.acquire("s2");
    await tick();
    layer.dispose();
    await tick();
    expect(l1.store.getState().status).toBe("closed");
    expect(l2.store.getState().status).toBe("closed");
    expect(transport.unsubscribeCalls.length).toBe(2);

    // dispose 后帧监听已解除：新订阅不存在，旧 store 也不再变化。
    transport.emitSnapshot(
      "s1",
      makeSnapshot("s1", [userRow({ rowId: 5, text: "ghost" })], { seq: 500 }),
    );
    await tick();
    expect(l1.store.getState().snapshot?.seq).toBe(100);

    expect(() => layer.acquire("s3")).toThrow("已释放");
    expect(() => layer.dispose()).not.toThrow();
  });

  it("在途订阅于 dispose 后返回 ACK 时被退订，不留下悬挂订阅", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "slow");
    const gate = Promise.withResolvers<void>();
    transport.subscribeGate = gate.promise;
    const layer = makeLayer(transport);

    const lease = layer.acquire("s1");
    layer.dispose();
    gate.resolve();
    await tick();
    await tick();

    // store 已关闭：迟到的 ACK 代际失效，立即 unsubscribe 且状态保持 closed。
    expect(lease.store.getState().status).toBe("closed");
    expect(transport.unsubscribeCalls).toHaveLength(1);
    expect(lease.store.getState().snapshot).toBeNull();
  });

  it("queryCommands 透传到同一 transport 并带回结果", async () => {
    const transport = new FakeTransport();
    const layer = makeLayer(transport);
    const expected = {
      results: [
        {
          key: { sessionId: "s1", commandId: "c1" },
          result: { commandId: "c1", status: "accepted" as const, revisionAtDecision: 3 },
        },
      ],
    };
    transport.queryResults = expected;

    const result = await layer.queryCommands({
      commands: [{ sessionId: "s1", commandId: "c1" }],
    } as never);
    expect(result).toBe(expected);
    expect(transport.queryCalls).toEqual([{ commands: [{ sessionId: "s1", commandId: "c1" }] }]);
  });
});
