import { describe, expect, it, vi } from "bun:test";
import { ReplaceableConversationTransport } from "../../../packages/ui/src/v4/replaceableConversationTransport.js";
import type { ConversationTransport } from "../../../packages/ui/src/v4/transport.js";

type FrameListener = Parameters<ConversationTransport["onFrame"]>[0];
type FaultListener = Parameters<ConversationTransport["onAssemblyFault"]>[0];

const TOPIC = "conversation/s1";

const makeFrame = (subscriptionId: string, seq = 1) =>
  ({
    topic: TOPIC,
    subscriptionId,
    fromSeq: seq - 1,
    toSeq: seq,
    sentAt: 1_700_000_000_000,
    payload: { kind: "deltas", deltas: [] },
  }) as never;

const ackFor = (subscriptionId: string) => ({
  ack: { subscriptionId, mode: "snapshot" as const, logEpoch: "epoch-1" },
});

/** 受控的下层 transport：记录每类调用，并允许测试手工向本层监听“上游”推帧。 */
class FakeUnderlyingTransport implements ConversationTransport {
  readonly subscribeCalls: unknown[] = [];
  readonly unsubscribeCalls: string[] = [];
  readonly activated: string[] = [];
  readonly resyncCalls: unknown[] = [];
  readonly sentCommands: unknown[] = [];
  readonly queryCalls: unknown[] = [];
  readonly rowsRangeCalls: unknown[] = [];
  readonly attachmentPutCalls: unknown[] = [];
  readonly attachmentReadCalls: unknown[] = [];
  readonly attachmentReadRangeCalls: unknown[] = [];
  frameListenerCount = 0;
  faultListenerCount = 0;
  disposeFrameCount = 0;
  disposeFaultCount = 0;

  subscribeImpl: ((params: never) => Promise<never>) | null = null;
  unsubscribeImpl: ((subscriptionId: string) => Promise<void>) | null = null;

  private frameListener: FrameListener | null = null;
  private faultListener: FaultListener | null = null;
  private counter = 0;

  constructor(private readonly name: string) {}

  emitFrame(subscriptionId: string): void {
    this.frameListener?.(makeFrame(subscriptionId));
  }

  emitFault(subscriptionId: string): void {
    this.faultListener?.({
      topic: TOPIC,
      subscriptionId,
      reasonCode: "fault.test",
    });
  }

  async subscribe(params: never): Promise<never> {
    this.subscribeCalls.push(params);
    if (this.subscribeImpl) return this.subscribeImpl(params);
    this.counter += 1;
    return ackFor(`${this.name}-sub-${this.counter}`) as never;
  }

  activate(subscriptionId: string): void {
    this.activated.push(subscriptionId);
  }

  async resync(params: never): Promise<never> {
    this.resyncCalls.push(params);
    return { frames: [] } as never;
  }

  async unsubscribe(subscriptionId: string): Promise<void> {
    this.unsubscribeCalls.push(subscriptionId);
    await this.unsubscribeImpl?.(subscriptionId);
  }

  async sendCommand(envelope: never): Promise<never> {
    this.sentCommands.push(envelope);
    return { commandId: "cmd-1", status: "accepted" } as never;
  }

  async queryCommands(params: never): Promise<never> {
    this.queryCalls.push(params);
    return { results: [] } as never;
  }

  async rowsRange(params: never): Promise<never> {
    this.rowsRangeCalls.push(params);
    return { status: "success", rows: [], hasMore: false } as never;
  }

  async attachmentPut(params: never, options?: never): Promise<never> {
    this.attachmentPutCalls.push({ params, options });
    return { ref: "ref-1" } as never;
  }

  async attachmentRead(params: never): Promise<never> {
    this.attachmentReadCalls.push(params);
    return { bytes: new Uint8Array([1]), mediaType: "image/png" } as never;
  }

  async attachmentReadRange(params: never): Promise<never> {
    this.attachmentReadRangeCalls.push(params);
    return {
      bytes: new Uint8Array([1]),
      mediaType: "application/pdf",
      totalBytes: 1,
      nextOffset: null,
    } as never;
  }

  onFrame(listener: FrameListener): () => void {
    this.frameListenerCount += 1;
    this.frameListener = listener;
    return () => {
      this.disposeFrameCount += 1;
      if (this.frameListener === listener) this.frameListener = null;
    };
  }

  onAssemblyFault(listener: FaultListener): () => void {
    this.faultListenerCount += 1;
    this.faultListener = listener;
    return () => {
      this.disposeFaultCount += 1;
      if (this.faultListener === listener) this.faultListener = null;
    };
  }
}

describe("ReplaceableConversationTransport", () => {
  it("命令类调用全部转发到当前 transport（含完整参数）", async () => {
    const first = new FakeUnderlyingTransport("a");
    const transport = new ReplaceableConversationTransport(first);

    await transport.sendCommand({ type: "sendText" } as never);
    await transport.queryCommands({ commands: ["c1"] } as never);
    await transport.rowsRange({ sessionId: "s1", limit: 10 } as never);
    await transport.attachmentPut({ sessionId: "s1" } as never, { signal: undefined } as never);
    await transport.attachmentRead({ sessionId: "s1", ref: "r" } as never);
    await transport.attachmentReadRange({
      sessionId: "s1",
      ref: "r",
      offset: 3,
      limit: 5,
    } as never);

    expect(first.sentCommands).toEqual([{ type: "sendText" }]);
    expect(first.queryCalls).toEqual([{ commands: ["c1"] }]);
    expect(first.rowsRangeCalls).toEqual([{ sessionId: "s1", limit: 10 }]);
    expect(first.attachmentPutCalls).toHaveLength(1);
    expect(first.attachmentReadCalls).toEqual([{ sessionId: "s1", ref: "r" }]);
    expect(first.attachmentReadRangeCalls).toEqual([
      { sessionId: "s1", ref: "r", offset: 3, limit: 5 },
    ]);

    const second = new FakeUnderlyingTransport("b");
    transport.replace(second);
    await transport.sendCommand({ type: "stop" } as never);
    expect(first.sentCommands).toHaveLength(1);
    expect(second.sentCommands).toEqual([{ type: "stop" }]);
  });

  it("replace 后旧订阅被退订、owner 映射清除：activate/resync/unsubscribe 回落到新 transport", async () => {
    const first = new FakeUnderlyingTransport("a");
    const transport = new ReplaceableConversationTransport(first);
    const result = await transport.subscribe({ topic: TOPIC } as never);
    const subId = result.ack.subscriptionId;

    transport.activate(subId);
    await transport.resync({ subscriptionId: subId, base: { logEpoch: "e", seq: 0 } } as never);
    expect(first.activated).toEqual([subId]);
    expect(first.resyncCalls).toHaveLength(1);

    const second = new FakeUnderlyingTransport("b");
    transport.replace(second);
    // 旧 proxy 的 active subscription 先被释放（best-effort），新订阅接管同 topic。
    expect(first.unsubscribeCalls).toEqual([subId]);

    transport.activate(subId);
    await transport.resync({ subscriptionId: subId, base: { logEpoch: "e", seq: 0 } } as never);
    await transport.unsubscribe(subId);
    expect(second.activated).toEqual([subId]);
    expect(second.resyncCalls).toHaveLength(1);
    expect(second.unsubscribeCalls).toEqual([subId]);
    // 映射已清除：第二处 unsubscribe 不重回旧 transport。
    expect(first.unsubscribeCalls).toEqual([subId]);
  });

  it("显式 unsubscribe 后再次 unsubscribe 仍转发到当前 transport（映射仅删除一次）", async () => {
    const first = new FakeUnderlyingTransport("a");
    const transport = new ReplaceableConversationTransport(first);
    const result = await transport.subscribe({ topic: TOPIC } as never);
    await transport.unsubscribe(result.ack.subscriptionId);
    await transport.unsubscribe(result.ack.subscriptionId);
    expect(first.unsubscribeCalls).toEqual([result.ack.subscriptionId, result.ack.subscriptionId]);
  });

  it("新连接已订阅时拒绝旧连接的迟到 ACK，不等待断线连接退订", async () => {
    const first = new FakeUnderlyingTransport("a");
    const gate = Promise.withResolvers<never>();
    const cleanup = Promise.withResolvers<void>();
    first.subscribeImpl = () => gate.promise;
    first.unsubscribeImpl = () => cleanup.promise;
    const transport = new ReplaceableConversationTransport(first);

    const obsolete = transport.subscribe({ topic: TOPIC } as never).then(
      () => "accepted obsolete subscription",
      (error: Error) => error.message,
    );
    const second = new FakeUnderlyingTransport("b");
    transport.replace(second);
    const current = await transport.subscribe({ topic: TOPIC } as never);
    gate.resolve(ackFor("a-sub-late") as never);

    const cleanupBlocked = Promise.withResolvers<string>();
    // Leave the RPC unresolved through the current turn's promise continuations.
    setImmediate(() => cleanupBlocked.resolve("waiting for obsolete unsubscribe"));
    try {
      expect(await Promise.race([obsolete, cleanupBlocked.promise])).toBe(
        "fault.subscription.transportReplaced",
      );
      expect(first.unsubscribeCalls).toEqual(["a-sub-late"]);
      transport.activate(current.ack.subscriptionId);
      transport.activate("a-sub-late");
      expect(second.activated).toEqual([current.ack.subscriptionId, "a-sub-late"]);
      expect(first.activated).toEqual([]);
    } finally {
      cleanup.resolve();
      await cleanupBlocked.promise;
    }
  });

  it("subscribe 失败向上传播且不登记 owner，后续 activate 回落当前 transport", async () => {
    const first = new FakeUnderlyingTransport("a");
    first.subscribeImpl = async () => {
      throw new Error("subscribe boom");
    };
    const transport = new ReplaceableConversationTransport(first);
    await expect(transport.subscribe({ topic: TOPIC } as never)).rejects.toThrowError(
      "subscribe boom",
    );
    transport.activate("whatever");
    expect(first.activated).toEqual(["whatever"]);
  });

  it("replace(same) 是完整 no-op：不重复绑定监听、不退订、不触发 connectionReplaced", async () => {
    const first = new FakeUnderlyingTransport("a");
    const transport = new ReplaceableConversationTransport(first);
    const frames: unknown[] = [];
    transport.onFrame((f) => frames.push(f));
    const replaced = vi.fn();
    transport.onConnectionReplaced(replaced);
    const result = await transport.subscribe({ topic: TOPIC } as never);

    transport.replace(first);
    expect(replaced).not.toHaveBeenCalled();
    expect(first.frameListenerCount).toBe(1);
    expect(first.unsubscribeCalls).toEqual([]);
    first.emitFrame(result.ack.subscriptionId);
    expect(frames).toHaveLength(1);
  });

  it("replace 时旧监听先解除：旧 transport 的帧/故障不再到达，同一监听器收到新 transport 的帧", () => {
    const first = new FakeUnderlyingTransport("a");
    const transport = new ReplaceableConversationTransport(first);
    const frames: unknown[] = [];
    const faults: unknown[] = [];
    transport.onFrame((f) => frames.push(f));
    transport.onAssemblyFault((f) => faults.push(f));

    const second = new FakeUnderlyingTransport("b");
    transport.replace(second);
    expect(first.disposeFrameCount).toBe(1);
    expect(first.disposeFaultCount).toBe(1);
    expect(second.frameListenerCount).toBe(1);
    expect(second.faultListenerCount).toBe(1);

    first.emitFrame("a-sub-1");
    first.emitFault("a-sub-1");
    expect(frames).toEqual([]);
    expect(faults).toEqual([]);

    second.emitFrame("b-sub-1");
    second.emitFault("b-sub-1");
    expect(frames).toHaveLength(1);
    expect(faults).toEqual([{ topic: TOPIC, subscriptionId: "b-sub-1", reasonCode: "fault.test" }]);
  });

  it("多个 frame 监听共享一次上游绑定；最后一个退订才解除上游，重复退订幂等", () => {
    const first = new FakeUnderlyingTransport("a");
    const transport = new ReplaceableConversationTransport(first);
    const seen1: unknown[] = [];
    const seen2: unknown[] = [];
    const off1 = transport.onFrame((f) => seen1.push(f));
    const off2 = transport.onFrame((f) => seen2.push(f));
    expect(first.frameListenerCount).toBe(1);

    first.emitFrame("s");
    expect(seen1).toHaveLength(1);
    expect(seen2).toHaveLength(1);

    off1();
    expect(first.disposeFrameCount).toBe(0);
    first.emitFrame("s");
    expect(seen1).toHaveLength(1);
    expect(seen2).toHaveLength(2);

    off2();
    off2();
    expect(first.disposeFrameCount).toBe(1);
    first.emitFrame("s");
    expect(seen2).toHaveLength(2);
  });

  it("故障监听同样共享绑定并在最后一个退订时解除", () => {
    const first = new FakeUnderlyingTransport("a");
    const transport = new ReplaceableConversationTransport(first);
    const off1 = transport.onAssemblyFault(() => {});
    const off2 = transport.onAssemblyFault(() => {});
    expect(first.faultListenerCount).toBe(1);
    off1();
    expect(first.disposeFaultCount).toBe(0);
    off2();
    expect(first.disposeFaultCount).toBe(1);
  });

  it("无监听器时 replace 不绑定新 transport；此后新增监听只绑定新 transport", () => {
    const first = new FakeUnderlyingTransport("a");
    const transport = new ReplaceableConversationTransport(first);
    const second = new FakeUnderlyingTransport("b");
    transport.replace(second);
    expect(first.frameListenerCount).toBe(0);
    expect(second.frameListenerCount).toBe(0);

    const frames: unknown[] = [];
    transport.onFrame((f) => frames.push(f));
    expect(second.frameListenerCount).toBe(1);
    expect(first.frameListenerCount).toBe(0);
    first.emitFrame("s");
    second.emitFrame("s");
    expect(frames).toHaveLength(1);
  });

  it("onConnectionReplaced 监听在每次有效 replace 后触发，退订后不再触发", () => {
    const first = new FakeUnderlyingTransport("a");
    const transport = new ReplaceableConversationTransport(first);
    const listener = vi.fn();
    const off = transport.onConnectionReplaced(listener);

    transport.replace(new FakeUnderlyingTransport("b"));
    expect(listener).toHaveBeenCalledTimes(1);
    transport.replace(new FakeUnderlyingTransport("c"));
    expect(listener).toHaveBeenCalledTimes(2);

    off();
    transport.replace(new FakeUnderlyingTransport("d"));
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("旧 transport 退订失败（拒绝）不阻塞换代：新 transport 立即可用", async () => {
    const first = new FakeUnderlyingTransport("a");
    first.unsubscribeImpl = async () => {
      throw new Error("old proxy dead");
    };
    const transport = new ReplaceableConversationTransport(first);
    await transport.subscribe({ topic: TOPIC } as never);

    const second = new FakeUnderlyingTransport("b");
    expect(() => transport.replace(second)).not.toThrow();
    // 给 best-effort 退订的拒绝一个落点，避免未处理拒绝污染后续用例。
    await Promise.resolve();
    await Promise.resolve();

    await transport.sendCommand({ type: "sendText" } as never);
    expect(second.sentCommands).toEqual([{ type: "sendText" }]);
    expect(first.unsubscribeCalls).toHaveLength(1);
  });

  it("连续两次 replace：第二代订阅在第三代到来时被退订，命令只去最新代", async () => {
    const first = new FakeUnderlyingTransport("a");
    const transport = new ReplaceableConversationTransport(first);
    await transport.subscribe({ topic: TOPIC } as never);

    const second = new FakeUnderlyingTransport("b");
    transport.replace(second);
    const result2 = await transport.subscribe({ topic: TOPIC } as never);

    const third = new FakeUnderlyingTransport("c");
    transport.replace(third);
    expect(second.unsubscribeCalls).toEqual([result2.ack.subscriptionId]);

    await transport.queryCommands({ commands: [] } as never);
    expect(third.queryCalls).toHaveLength(1);
    expect(second.queryCalls).toHaveLength(0);
  });
});
