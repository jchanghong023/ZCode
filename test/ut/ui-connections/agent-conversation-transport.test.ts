import { ok } from "node:assert/strict";
import { describe, expect, it, vi } from "bun:test";
import {
  PROTOCOL_V4_LIMITS,
  V4_WIRE_PROTOCOL_VERSION,
  conversationTopic,
  type ConversationTopicFrame,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  createAgentConversationTransport,
  readConversationAttachment,
} from "../../../packages/ui/src/v4/agentConversationTransport.js";
import type { AttachmentUploadProgress } from "../../../packages/ui/src/v4/attachmentUploadTransaction.js";
import { makeSnapshot } from "../ui-session/fakeTransport.js";

const TOPIC = conversationTopic("s1");
const TARGET = { workspacePath: "/ws", workspaceIdentity: "ws-id" };

type WireListener = (wire: never) => void;

/** 经 wire assembler 的 conversation frame schema 校验的合法快照（投影层宽松夹具补齐必填字段）。 */
function validSnapshot() {
  const base = makeSnapshot("s1", []);
  return {
    ...base,
    queue: { ...base.queue, autoDrain: true },
    subagents: { ...base.subagents, childSessionIds: [], endedTotal: 0 },
  };
}

function snapshotFrame(subscriptionId: string): ConversationTopicFrame {
  return {
    topic: TOPIC,
    subscriptionId,
    fromSeq: 0,
    toSeq: 100,
    sentAt: 1_700_000_000_000,
    payload: { kind: "snapshot", snapshot: validSnapshot() },
  } as ConversationTopicFrame;
}

function completeWire(
  subscriptionId: string,
  opts: { ordinal?: number; deliveryKind?: string; frame?: unknown } = {},
) {
  const ordinal = opts.ordinal ?? 1;
  return {
    wireVersion: V4_WIRE_PROTOCOL_VERSION,
    kind: "complete",
    deliveryKind: opts.deliveryKind ?? "initial",
    logicalFrameId: `frame-${subscriptionId}-${ordinal}`,
    logicalFrameOrdinal: ordinal,
    topic: TOPIC,
    subscriptionId,
    frame: opts.frame ?? snapshotFrame(subscriptionId),
  };
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const text = (s: string) => new TextEncoder().encode(s);

/** 受控 agent 服务：只记录 RPC 与上游帧注册，不执行任何真实命令。 */
class FakeAgentService {
  helloCalls = 0;
  helloImpl: (() => Promise<unknown>) | null = null;
  initializeCalls: Array<Record<string, unknown>> = [];
  subscribeCalls: Array<Record<string, unknown>> = [];
  subscribeImpl: ((params: Record<string, unknown>) => Promise<unknown>) | null = null;
  unsubscribeCalls: Array<Record<string, unknown>> = [];
  unsubscribeImpl: ((params: Record<string, unknown>) => Promise<void>) | null = null;
  resyncCalls: Array<Record<string, unknown>> = [];
  sendCalls: Array<Record<string, unknown>> = [];
  queryCalls: Array<Record<string, unknown>> = [];
  rowsRangeCalls: Array<Record<string, unknown>> = [];
  attachmentReadCalls: Array<Record<string, unknown>> = [];
  attachmentReadImpl: ((params: Record<string, unknown>) => Promise<unknown>) | null = null;
  beginCalls: Array<Record<string, unknown>> = [];
  chunkCalls: Array<Record<string, unknown>> = [];
  commitCalls: Array<Record<string, unknown>> = [];
  abortCalls: Array<Record<string, unknown>> = [];
  beginImpl: ((params: Record<string, unknown>) => Promise<unknown>) | null = null;
  chunkImpl: ((params: Record<string, unknown>) => Promise<unknown>) | null = null;

  onDynamicCalls: Array<Record<string, unknown>> = [];
  upstreamDisposeCount = 0;
  private readonly upstreamListeners = new Set<WireListener>();
  private subCounter = 0;

  emitWire(wire: unknown): void {
    for (const listener of this.upstreamListeners) listener(wire as never);
  }

  activeUplinks(): number {
    return this.upstreamListeners.size;
  }

  async helloConversationV4(): Promise<unknown> {
    this.helloCalls += 1;
    if (this.helloImpl) return this.helloImpl();
    return {
      kind: "hello",
      protocolVersion: V4_WIRE_PROTOCOL_VERSION,
      capabilities: { historyFirst: true },
    };
  }

  async initializeConversationV4(params: Record<string, unknown>): Promise<void> {
    this.initializeCalls.push(params);
  }

  async subscribeConversationV4(params: Record<string, unknown>): Promise<unknown> {
    this.subscribeCalls.push(params);
    if (this.subscribeImpl) return this.subscribeImpl(params);
    this.subCounter += 1;
    return {
      ack: { subscriptionId: `sub-${this.subCounter}`, mode: "snapshot", logEpoch: "epoch-1" },
    };
  }

  async unsubscribeConversationV4(params: Record<string, unknown>): Promise<void> {
    this.unsubscribeCalls.push(params);
    await this.unsubscribeImpl?.(params);
  }

  async resyncConversationV4(params: Record<string, unknown>): Promise<unknown> {
    this.resyncCalls.push(params);
    return { ok: true };
  }

  async sendConversationCommandV4(params: Record<string, unknown>): Promise<unknown> {
    this.sendCalls.push(params);
    return { commandId: "cmd-1", status: "accepted" };
  }

  async queryConversationCommandsV4(params: Record<string, unknown>): Promise<unknown> {
    this.queryCalls.push(params);
    return { results: [] };
  }

  async conversationRowsRangeV4(params: Record<string, unknown>): Promise<unknown> {
    this.rowsRangeCalls.push(params);
    return { status: "success", rows: [], hasMore: false, atLogEpoch: "epoch-1" };
  }

  async attachmentReadV4(params: Record<string, unknown>): Promise<unknown> {
    this.attachmentReadCalls.push(params);
    if (this.attachmentReadImpl) return this.attachmentReadImpl(params);
    return { dataBase64: b64(text("data")), mediaType: "image/png", totalBytes: 4 };
  }

  async attachmentBeginV4(params: Record<string, unknown>): Promise<unknown> {
    this.beginCalls.push(params);
    if (this.beginImpl) return this.beginImpl(params);
    return { state: "pending", nextChunkIndex: 0 };
  }

  async attachmentChunkV4(params: Record<string, unknown>): Promise<unknown> {
    this.chunkCalls.push(params);
    if (this.chunkImpl) return this.chunkImpl(params);
    return { nextChunkIndex: Number(params.chunkIndex) + 1 };
  }

  async attachmentCommitV4(params: Record<string, unknown>): Promise<unknown> {
    this.commitCalls.push(params);
    return { ref: "ref-committed" };
  }

  async attachmentAbortV4(params: Record<string, unknown>): Promise<void> {
    this.abortCalls.push(params);
  }

  onDynamicConversationFrame(params: Record<string, unknown>) {
    this.onDynamicCalls.push(params);
    return (listener: WireListener) => {
      this.upstreamListeners.add(listener);
      return {
        dispose: () => {
          this.upstreamDisposeCount += 1;
          this.upstreamListeners.delete(listener);
        },
      };
    };
  }
}

function setup(agent = new FakeAgentService()) {
  const transport = createAgentConversationTransport(agent as never, TARGET);
  return { agent, transport };
}

const ackId = (result: { ack: { subscriptionId: string } }) => result.ack.subscriptionId;

describe("createAgentConversationTransport · 订阅与握手", () => {
  it("不支持的 topic 直接拒绝：不握手也不调 subscribe", async () => {
    const { agent, transport } = setup();
    await expect(transport.subscribe({ topic: "sessions-index/x" } as never)).rejects.toThrowError(
      "Unsupported v4 topic: sessions-index/x",
    );
    await expect(transport.subscribe({ topic: "conversation/" } as never)).rejects.toThrowError(
      "Unsupported v4 topic",
    );
    expect(agent.helloCalls).toBe(0);
    expect(agent.subscribeCalls).toEqual([]);
  });

  it("subscribe 先握手（hello+clientHello）再带 workspace 与可选 base/visibility 调 RPC", async () => {
    const { agent, transport } = setup();
    const result = await transport.subscribe({
      topic: TOPIC,
      base: { logEpoch: "epoch-1", seq: 42 },
      visibility: "background",
    } as never);
    expect(ackId(result)).toBe("sub-1");
    expect(agent.helloCalls).toBe(1);
    expect(agent.initializeCalls).toHaveLength(1);
    expect(agent.initializeCalls[0]).toMatchObject({
      kind: "clientHello",
      protocolVersion: V4_WIRE_PROTOCOL_VERSION,
      capabilities: { historyFirst: true },
    });
    expect(typeof agent.initializeCalls[0]?.clientId).toBe("string");
    expect(agent.subscribeCalls).toEqual([
      {
        workspacePath: "/ws",
        workspaceIdentity: "ws-id",
        sessionId: "s1",
        base: { logEpoch: "epoch-1", seq: 42 },
        visibility: "background",
      },
    ]);
  });

  it("无 base/visibility 时参数中不出现这两个键；host 无 historyFirst 时 clientHello 不带能力", async () => {
    const agent = new FakeAgentService();
    agent.helloImpl = async () => ({
      kind: "hello",
      protocolVersion: V4_WIRE_PROTOCOL_VERSION,
      capabilities: {},
    });
    const { transport } = setup(agent);
    await transport.subscribe({ topic: TOPIC } as never);
    expect(agent.subscribeCalls[0]).toEqual({
      workspacePath: "/ws",
      workspaceIdentity: "ws-id",
      sessionId: "s1",
    });
    expect(agent.initializeCalls[0]).toMatchObject({ capabilities: {} });
  });

  it("并发订阅与第二个 transport 共用同一 service 的握手 Promise（hello 只一次）", async () => {
    const agent = new FakeAgentService();
    const gate = Promise.withResolvers<unknown>();
    agent.helloImpl = () => gate.promise;
    const t1 = createAgentConversationTransport(agent as never, TARGET);
    const t2 = createAgentConversationTransport(agent as never, TARGET);
    const p1 = t1.subscribe({ topic: TOPIC } as never);
    const p2 = t1.subscribe({ topic: conversationTopic("s2") } as never);
    const p3 = t2.subscribe({ topic: conversationTopic("s3") } as never);
    expect(agent.helloCalls).toBe(1);
    gate.resolve({
      kind: "hello",
      protocolVersion: V4_WIRE_PROTOCOL_VERSION,
      capabilities: {},
    });
    await Promise.all([p1, p2, p3]);
    expect(agent.helloCalls).toBe(1);
    expect(agent.initializeCalls).toHaveLength(1);
    expect(agent.subscribeCalls.map((c) => c.sessionId)).toEqual(["s1", "s2", "s3"]);
  });

  it("握手失败后缓存被清除：下一次订阅重新 hello 并可成功", async () => {
    const agent = new FakeAgentService();
    let attempts = 0;
    agent.helloImpl = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("hello down");
      return {
        kind: "hello",
        protocolVersion: V4_WIRE_PROTOCOL_VERSION,
        capabilities: {},
      };
    };
    const { transport } = setup(agent);
    await expect(transport.subscribe({ topic: TOPIC } as never)).rejects.toThrowError("hello down");
    expect(agent.subscribeCalls).toEqual([]);
    // 失败握手的缓存清除是异步的；等待一个微任务轮次后再试。
    await Promise.resolve();
    const result = await transport.subscribe({ topic: TOPIC } as never);
    expect(ackId(result)).toBe("sub-1");
    expect(agent.helloCalls).toBe(2);
  });

  it("subscribe RPC 失败时 pending 被取消：其后同 topic 的帧不会被暂存投递", async () => {
    const agent = new FakeAgentService();
    agent.subscribeImpl = async () => {
      throw new Error("subscribe rpc boom");
    };
    const { transport } = setup(agent);
    const frames: unknown[] = [];
    transport.onFrame((f) => frames.push(f));
    await expect(transport.subscribe({ topic: TOPIC } as never)).rejects.toThrowError(
      "subscribe rpc boom",
    );
    agent.emitWire(completeWire("sub-1"));
    transport.activate("sub-1");
    expect(frames).toEqual([]);
  });
});

describe("createAgentConversationTransport · 帧时序（ACK 屏障）", () => {
  it("ACK 返回前到达的帧被暂存：subscribe resolve 后、activate 前仍不投递，activate 后按 deliveryKind 投递原帧", async () => {
    const agent = new FakeAgentService();
    const gate = Promise.withResolvers<unknown>();
    agent.subscribeImpl = () => gate.promise;
    const { transport } = setup(agent);
    const frames: Array<{ frame: ConversationTopicFrame; kind: unknown }> = [];
    transport.onFrame((frame, context) => frames.push({ frame, kind: context?.deliveryKind }));

    const pending = transport.subscribe({ topic: TOPIC } as never);
    // 等握手完成且 barrier.begin 已执行、RPC 进入 gate 后再模拟 notification 先于 response。
    await vi.waitFor(() => expect(agent.subscribeCalls).toHaveLength(1));
    agent.emitWire(completeWire("sub-1"));
    gate.resolve({ ack: { subscriptionId: "sub-1", mode: "snapshot", logEpoch: "epoch-1" } });
    const result = await pending;
    expect(ackId(result)).toBe("sub-1");
    expect(frames).toEqual([]);

    transport.activate("sub-1");
    expect(frames).toHaveLength(1);
    expect(frames[0]?.kind).toBe("initial");
    expect(frames[0]?.frame.subscriptionId).toBe("sub-1");

    // 激活后新帧直达。
    agent.emitWire(completeWire("sub-1", { ordinal: 2, deliveryKind: "online" }));
    expect(frames).toHaveLength(2);
    expect(frames[1]?.kind).toBe("online");
  });

  it("ACK 前暂存溢出时 subscribe 拒绝并回滚 host 订阅（unsubscribe 已调用），activate 后无投递", async () => {
    const agent = new FakeAgentService();
    const gate = Promise.withResolvers<unknown>();
    agent.subscribeImpl = () => gate.promise;
    const { transport } = setup(agent);
    const frames: unknown[] = [];
    transport.onFrame((f) => frames.push(f));

    const pending = transport.subscribe({ topic: TOPIC } as never);
    const rejection = expect(pending).rejects.toThrowError(
      "fault.subscription.initialFrameStagingOverflow",
    );
    await vi.waitFor(() => expect(agent.subscribeCalls).toHaveLength(1));
    for (let ordinal = 1; ordinal <= 1025; ordinal += 1) {
      agent.emitWire(completeWire("sub-1", { ordinal }));
    }
    gate.resolve({ ack: { subscriptionId: "sub-1", mode: "snapshot", logEpoch: "epoch-1" } });
    await rejection;
    expect(agent.unsubscribeCalls).toEqual([
      { workspacePath: "/ws", workspaceIdentity: "ws-id", subscriptionId: "sub-1" },
    ]);
    transport.activate("sub-1");
    expect(frames).toEqual([]);
  });

  it("同 topic 第二次 subscribe+activate 后旧订阅帧被丢弃（新 owner 接管）", async () => {
    const { agent, transport } = setup();
    const frames: string[] = [];
    transport.onFrame((f) => frames.push(f.subscriptionId));

    const first = await transport.subscribe({ topic: TOPIC } as never);
    transport.activate(ackId(first));
    agent.emitWire(completeWire(ackId(first)));
    expect(frames).toEqual(["sub-1"]);

    const second = await transport.subscribe({ topic: TOPIC } as never);
    transport.activate(ackId(second));
    agent.emitWire(completeWire("sub-1", { ordinal: 2, deliveryKind: "online" }));
    agent.emitWire(completeWire("sub-2", { ordinal: 1, deliveryKind: "online" }));
    expect(frames).toEqual(["sub-1", "sub-2"]);
  });

  it("unsubscribe 先释放本地 ownership：待激活帧被丢弃、后续 resync 报 notOwned", async () => {
    const { agent, transport } = setup();
    const frames: unknown[] = [];
    transport.onFrame((f) => frames.push(f));
    const result = await transport.subscribe({ topic: TOPIC } as never);
    agent.emitWire(completeWire(ackId(result)));

    await transport.unsubscribe(ackId(result));
    expect(agent.unsubscribeCalls).toEqual([
      { workspacePath: "/ws", workspaceIdentity: "ws-id", subscriptionId: "sub-1" },
    ]);
    transport.activate("sub-1");
    agent.emitWire(completeWire("sub-1", { ordinal: 2, deliveryKind: "online" }));
    expect(frames).toEqual([]);
    await expect(
      transport.resync({ subscriptionId: "sub-1", base: { logEpoch: "e", seq: 0 } } as never),
    ).rejects.toThrowError("fault.subscription.notOwned");
  });

  it("agent unsubscribe 失败时仍已释放本地 ownership 且错误向上传播", async () => {
    const agent = new FakeAgentService();
    agent.unsubscribeImpl = async () => {
      throw new Error("unsubscribe rpc down");
    };
    const { transport } = setup(agent);
    const result = await transport.subscribe({ topic: TOPIC } as never);
    await expect(transport.unsubscribe(ackId(result))).rejects.toThrowError("unsubscribe rpc down");
    await expect(
      transport.resync({ subscriptionId: "sub-1", base: { logEpoch: "e", seq: 0 } } as never),
    ).rejects.toThrowError("fault.subscription.notOwned");
  });

  it("未知 subscriptionId 的 unsubscribe 仍转发到 agent（本地无映射也不拦截）", async () => {
    const { agent, transport } = setup();
    await transport.unsubscribe("ghost-1");
    expect(agent.unsubscribeCalls).toEqual([
      { workspacePath: "/ws", workspaceIdentity: "ws-id", subscriptionId: "ghost-1" },
    ]);
  });
});

describe("createAgentConversationTransport · resync 与组装故障", () => {
  it("resync 未知订阅直接报 notOwned 且不调 RPC；已知订阅带 base 与可选 forceSnapshot", async () => {
    const { agent, transport } = setup();
    await expect(
      transport.resync({ subscriptionId: "nope", base: { logEpoch: "e", seq: 1 } } as never),
    ).rejects.toThrowError("fault.subscription.notOwned");
    expect(agent.resyncCalls).toEqual([]);

    const result = await transport.subscribe({ topic: TOPIC } as never);
    await transport.resync({
      subscriptionId: ackId(result),
      base: { logEpoch: "epoch-1", seq: 100 },
    } as never);
    await transport.resync({
      subscriptionId: ackId(result),
      base: { logEpoch: "epoch-1", seq: 100 },
      forceSnapshot: true,
    } as never);
    expect(agent.resyncCalls).toEqual([
      {
        workspacePath: "/ws",
        workspaceIdentity: "ws-id",
        subscriptionId: "sub-1",
        base: { logEpoch: "epoch-1", seq: 100 },
      },
      {
        workspacePath: "/ws",
        workspaceIdentity: "ws-id",
        subscriptionId: "sub-1",
        base: { logEpoch: "epoch-1", seq: 100 },
        forceSnapshot: true,
      },
    ]);
  });

  it("坏 logical 帧触发 assembly fault 而非投递；resync 解开 fail-closed 后 recovery 帧恢复投递", async () => {
    const { agent, transport } = setup();
    const frames: Array<{ sub: string; kind: unknown }> = [];
    const faults: Array<Record<string, unknown>> = [];
    transport.onFrame((f, ctx) => frames.push({ sub: f.subscriptionId, kind: ctx?.deliveryKind }));
    transport.onAssemblyFault((f) => faults.push({ ...f }));

    const result = await transport.subscribe({ topic: TOPIC } as never);
    transport.activate(ackId(result));

    const badFrame = {
      topic: TOPIC,
      subscriptionId: "sub-1",
      fromSeq: 0,
      toSeq: 1,
      sentAt: 1,
      payload: { kind: "snapshot", snapshot: {} },
    };
    agent.emitWire(completeWire("sub-1", { frame: badFrame }));
    expect(frames).toEqual([]);
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({ topic: TOPIC, subscriptionId: "sub-1" });
    expect(typeof faults[0]?.reasonCode).toBe("string");

    // fault 后同 route 的 online 帧被 fail-closed 吞掉。
    agent.emitWire(completeWire("sub-1", { ordinal: 2, deliveryKind: "online" }));
    expect(frames).toEqual([]);

    // resync 解门后 recovery 帧（更高 ordinal）恢复投递。
    await transport.resync({
      subscriptionId: "sub-1",
      base: { logEpoch: "epoch-1", seq: 100 },
      forceSnapshot: true,
    } as never);
    agent.emitWire(completeWire("sub-1", { ordinal: 3, deliveryKind: "recovery" }));
    expect(frames).toEqual([{ sub: "sub-1", kind: "recovery" }]);
  });

  it("onAssemblyFault 退订后不再收到故障，后续坏帧 route 仍 fail-closed（帧不投递）", async () => {
    const { agent, transport } = setup();
    const faults: unknown[] = [];
    const frames: unknown[] = [];
    const off = transport.onAssemblyFault((f) => faults.push(f));
    transport.onFrame((f) => frames.push(f));
    const result = await transport.subscribe({ topic: TOPIC } as never);
    transport.activate(ackId(result));
    off();

    const badFrame = {
      topic: TOPIC,
      subscriptionId: "sub-1",
      fromSeq: 0,
      toSeq: 1,
      sentAt: 1,
      payload: { kind: "snapshot", snapshot: {} },
    };
    agent.emitWire(completeWire("sub-1", { frame: badFrame }));
    expect(faults).toEqual([]);
    expect(frames).toEqual([]);
  });
});

describe("createAgentConversationTransport · 上游帧监听生命周期", () => {
  it("onFrame 懒 attach：首监听才调 onDynamicConversationFrame，多监听共享，末位退订 dispose，再加监听重新 attach", async () => {
    const { agent, transport } = setup();
    expect(agent.onDynamicCalls).toEqual([]);

    const seen1: string[] = [];
    const seen2: string[] = [];
    const off1 = transport.onFrame(() => seen1.push("1"));
    expect(agent.onDynamicCalls).toEqual([{ workspacePath: "/ws", workspaceIdentity: "ws-id" }]);
    const off2 = transport.onFrame(() => seen2.push("2"));
    expect(agent.onDynamicCalls).toHaveLength(1);

    const result = await transport.subscribe({ topic: TOPIC } as never);
    transport.activate(ackId(result));
    agent.emitWire(completeWire("sub-1"));
    expect(seen1).toEqual(["1"]);
    expect(seen2).toEqual(["2"]);

    off1();
    expect(agent.upstreamDisposeCount).toBe(0);
    agent.emitWire(completeWire("sub-1", { ordinal: 2, deliveryKind: "online" }));
    expect(seen1).toEqual(["1"]);
    expect(seen2).toEqual(["2", "2"]);

    off2();
    expect(agent.upstreamDisposeCount).toBe(1);
    expect(agent.activeUplinks()).toBe(0);

    const seen3: string[] = [];
    const off3 = transport.onFrame(() => seen3.push("3"));
    expect(agent.onDynamicCalls).toHaveLength(2);
    agent.emitWire(completeWire("sub-1", { ordinal: 3, deliveryKind: "online" }));
    expect(seen3).toEqual(["3"]);
    off3();
    expect(agent.upstreamDisposeCount).toBe(2);
  });

  it("退订后再订阅同 topic：新上游 attach 后旧 ordinal 残帧不复活，正常新帧可达", async () => {
    const { agent, transport } = setup();
    const frames: unknown[] = [];
    const off = transport.onFrame((f) => frames.push(f));
    const first = await transport.subscribe({ topic: TOPIC } as never);
    transport.activate(ackId(first));
    agent.emitWire(completeWire("sub-1"));
    expect(frames).toHaveLength(1);
    off();
    await transport.unsubscribe("sub-1");

    transport.onFrame((f) => frames.push(f));
    const second = await transport.subscribe({ topic: TOPIC } as never);
    transport.activate(ackId(second));
    agent.emitWire(completeWire("sub-2"));
    expect(frames).toHaveLength(2);
  });
});

describe("createAgentConversationTransport · 命令面", () => {
  it("sendCommand 转发 workspace+envelope；queryCommands/rowsRange 按契约拼参数（beforeRowId 缺省不出现）", async () => {
    const { agent, transport } = setup();
    const envelope = { type: "sendText", payload: { text: "hi" } };
    const ack = await transport.sendCommand(envelope as never);
    expect(ack).toMatchObject({ commandId: "cmd-1" });
    expect(agent.sendCalls).toEqual([{ ...TARGET, envelope }]);

    await transport.queryCommands({ commands: [{ commandId: "c1" }] } as never);
    expect(agent.queryCalls).toEqual([{ ...TARGET, commands: [{ commandId: "c1" }] }]);

    await transport.rowsRange({ sessionId: "s1", limit: 20 } as never);
    expect(agent.rowsRangeCalls.at(-1)).toEqual({ ...TARGET, sessionId: "s1", limit: 20 });
    await transport.rowsRange({ sessionId: "s1", beforeRowId: 9, limit: 5 } as never);
    expect(agent.rowsRangeCalls.at(-1)).toEqual({
      ...TARGET,
      sessionId: "s1",
      beforeRowId: 9,
      limit: 5,
    });
  });

  it("Plan 请求（顶层/config/firstInput 三种形态）不发 RPC 直接拒绝；普通 sendText 不受影响", async () => {
    const { agent, transport } = setup();
    for (const payload of [
      { planEnabled: true },
      { config: { planEnabled: true } },
      { firstInput: { planEnabled: true } },
    ]) {
      await expect(
        transport.sendCommand({ type: "sendText", payload } as never),
      ).rejects.toThrowError("proto.independentPlanUnsupported");
    }
    expect(agent.sendCalls).toEqual([]);
    await transport.sendCommand({ type: "sendText", payload: { planEnabled: false } } as never);
    expect(agent.sendCalls).toHaveLength(1);
  });

  it("sendText 带 genUiContext 被拒绝且不发 RPC；非 sendText 类型的同名字段不拦截", async () => {
    const { agent, transport } = setup();
    await expect(
      transport.sendCommand({
        type: "sendText",
        payload: { genUiContext: [{ kind: "x" }] },
      } as never),
    ).rejects.toThrowError("proto.genUiContextUnsupported");
    expect(agent.sendCalls).toEqual([]);

    await transport.sendCommand({
      type: "stopGeneration",
      payload: { genUiContext: [{ kind: "x" }] },
    } as never);
    expect(agent.sendCalls).toHaveLength(1);
  });
});

describe("createAgentConversationTransport · 附件读取", () => {
  function readSetup(impl: (params: Record<string, unknown>) => Promise<unknown>) {
    const agent = new FakeAgentService();
    agent.attachmentReadImpl = impl;
    const { transport } = setup(agent);
    return { agent, transport };
  }

  const chunkFrom =
    (body: Uint8Array, over: Record<string, unknown> = {}) =>
    (params: Record<string, unknown>) => {
      const offset = Number(params.offset);
      const slice = body.subarray(offset, offset + 3);
      return Promise.resolve({
        dataBase64: b64(slice),
        mediaType: "image/png",
        totalBytes: body.byteLength,
        ...over,
      });
    };

  it("多块读取按 offset 顺序拼接，limit 恒为协议块上限，target/index 仅在给出时出现", async () => {
    const body = text("0123456789");
    const { agent, transport } = readSetup(chunkFrom(body));
    const target = { rowId: 7, entityId: "attachment-row-7" };
    const result = await transport.attachmentRead({
      sessionId: "s1",
      ref: "ref-1",
      target,
      attachmentIndex: 2,
    });
    ok("bytes" in result, "Agent attachment reads return bytes, not a local URL");
    expect(new TextDecoder().decode(result.bytes)).toBe("0123456789");
    expect(result.mediaType).toBe("image/png");
    expect(agent.attachmentReadCalls.map((c) => c.offset)).toEqual([0, 3, 6, 9]);
    for (const call of agent.attachmentReadCalls) {
      expect(call.limit).toBe(PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes);
      expect(call.ref).toBe("ref-1");
      expect(call.target).toEqual(target);
      expect(call.attachmentIndex).toBe(2);
      expect(call.workspacePath).toBe("/ws");
    }
  });

  it("无 target/index 时参数中不出现这两键", async () => {
    const { agent, transport } = readSetup(async () => ({
      dataBase64: b64(text("ab")),
      mediaType: "image/png",
      totalBytes: 2,
    }));
    await transport.attachmentRead({ sessionId: "s1", ref: "r" });
    expect(agent.attachmentReadCalls[0]).not.toHaveProperty("target");
    expect(agent.attachmentReadCalls[0]).not.toHaveProperty("attachmentIndex");
  });

  it("单块与 0 字节附件直接返回（0 字节不误报 emptyChunk）", async () => {
    const single = readSetup(async () => ({
      dataBase64: b64(text("xy")),
      mediaType: "image/jpeg",
      totalBytes: 2,
    }));
    const r1 = await single.transport.attachmentRead({ sessionId: "s1", ref: "r" });
    ok("bytes" in r1, "Single-chunk reads return bytes");
    expect(new TextDecoder().decode(r1.bytes)).toBe("xy");
    expect(r1.mediaType).toBe("image/jpeg");

    const empty = readSetup(async () => ({
      dataBase64: "",
      mediaType: "image/png",
      totalBytes: 0,
    }));
    const r2 = await empty.transport.attachmentRead({ sessionId: "s1", ref: "r" });
    ok("bytes" in r2, "Empty attachments return an empty byte array");
    expect(r2.bytes).toHaveLength(0);
    expect(r2.mediaType).toBe("image/png");
  });

  it("totalBytes 或 mediaType 在读取中变化时拒绝 previewChangedDuringRead", async () => {
    let calls = 0;
    const byTotal = readSetup(async () => {
      calls += 1;
      return calls === 1
        ? { dataBase64: b64(text("ab")), mediaType: "image/png", totalBytes: 10 }
        : { dataBase64: b64(text("cd")), mediaType: "image/png", totalBytes: 11 };
    });
    await expect(
      byTotal.transport.attachmentRead({ sessionId: "s1", ref: "r" }),
    ).rejects.toThrowError("fault.attachment.previewChangedDuringRead");

    let calls2 = 0;
    const byMedia = readSetup(async () => {
      calls2 += 1;
      return calls2 === 1
        ? { dataBase64: b64(text("ab")), mediaType: "image/png", totalBytes: 10 }
        : { dataBase64: b64(text("cd")), mediaType: "image/jpeg", totalBytes: 10 };
    });
    await expect(
      byMedia.transport.attachmentRead({ sessionId: "s1", ref: "r" }),
    ).rejects.toThrowError("fault.attachment.previewChangedDuringRead");
  });

  it("块越界报 previewSizeMismatch；中途空块报 previewEmptyChunk", async () => {
    const overshoot = readSetup(async () => ({
      dataBase64: b64(text("abcd")),
      mediaType: "image/png",
      totalBytes: 3,
    }));
    await expect(
      overshoot.transport.attachmentRead({ sessionId: "s1", ref: "r" }),
    ).rejects.toThrowError("fault.attachment.previewSizeMismatch");

    let calls = 0;
    const emptyMid = readSetup(async () => {
      calls += 1;
      return calls === 1
        ? { dataBase64: b64(text("ab")), mediaType: "image/png", totalBytes: 10 }
        : { dataBase64: "", mediaType: "image/png", totalBytes: 10 };
    });
    await expect(
      emptyMid.transport.attachmentRead({ sessionId: "s1", ref: "r" }),
    ).rejects.toThrowError("fault.attachment.previewEmptyChunk");
  });

  it("块数达到协议上限仍未读完时拒绝 previewTooManyChunks 且不再发请求", async () => {
    const { agent, transport } = readSetup(async () => ({
      dataBase64: b64(text("a")),
      mediaType: "image/png",
      totalBytes: 1_000_000,
    }));
    await expect(transport.attachmentRead({ sessionId: "s1", ref: "r" })).rejects.toThrowError(
      "fault.attachment.previewTooManyChunks",
    );
    expect(agent.attachmentReadCalls).toHaveLength(PROTOCOL_V4_LIMITS.attachmentPreviewMaxChunks);
  });

  it("signal 在开始前已 abort 时不发请求；中途 abort 后停止后续分块", async () => {
    const pre = readSetup(async () => {
      throw new Error("must not be called");
    });
    const c1 = new AbortController();
    c1.abort();
    await expect(
      pre.transport.attachmentRead({ sessionId: "s1", ref: "r", signal: c1.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(pre.agent.attachmentReadCalls).toEqual([]);

    const controller = new AbortController();
    let calls = 0;
    const mid = readSetup(async () => {
      calls += 1;
      controller.abort();
      return { dataBase64: b64(text("ab")), mediaType: "image/png", totalBytes: 10 };
    });
    await expect(
      mid.transport.attachmentRead({ sessionId: "s1", ref: "r", signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(1);
  });

  it("readConversationAttachment 导出与 transport 方法共用同一分块语义", async () => {
    const agent = new FakeAgentService();
    const body = text("hello-world");
    agent.attachmentReadImpl = chunkFrom(body);
    const result = await readConversationAttachment(agent as never, TARGET, {
      sessionId: "s1",
      ref: "ref-9",
    });
    expect(new TextDecoder().decode(result.bytes)).toBe("hello-world");
    expect(agent.attachmentReadCalls.map((c) => c.offset)).toEqual([0, 3, 6, 9]);
  });

  it("attachmentReadRange 解码单块并在读到末尾时 nextOffset 为 null，未到末尾返回下一 offset", async () => {
    const agent = new FakeAgentService();
    agent.attachmentReadImpl = async () => ({
      dataBase64: b64(text("abcd")),
      mediaType: "application/pdf",
      totalBytes: 10,
    });
    const { transport } = setup(agent);
    const first = await transport.attachmentReadRange({
      sessionId: "s1",
      ref: "r",
      offset: 2,
      limit: 4,
    });
    expect(new TextDecoder().decode(first.bytes)).toBe("abcd");
    expect(first.nextOffset).toBe(6);
    expect(first.totalBytes).toBe(10);
    expect(agent.attachmentReadCalls[0]).toMatchObject({ offset: 2, limit: 4 });

    agent.attachmentReadImpl = async () => ({
      dataBase64: b64(text("xy")),
      mediaType: "application/pdf",
      totalBytes: 4,
    });
    const last = await transport.attachmentReadRange({
      sessionId: "s1",
      ref: "r",
      offset: 2,
      limit: 4,
    });
    expect(last.nextOffset).toBeNull();
  });

  it("attachmentReadRange 在 agent 返回后信号已 abort 时拒绝交付字节", async () => {
    const controller = new AbortController();
    const agent = new FakeAgentService();
    agent.attachmentReadImpl = async () => {
      controller.abort();
      return { dataBase64: b64(text("ab")), mediaType: "application/pdf", totalBytes: 2 };
    };
    const { transport } = setup(agent);
    await expect(
      transport.attachmentReadRange({
        sessionId: "s1",
        ref: "r",
        offset: 0,
        limit: 2,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("createAgentConversationTransport · 附件上传事务", () => {
  const putParams = (bytes: Uint8Array) => ({
    sessionId: "s1",
    fileName: "note.txt",
    mime: "text/plain",
    dataBase64: b64(bytes),
  });

  it("小文件走 begin→chunk→commit，进度 uploading 后 committing 并返回 ref", async () => {
    const { agent, transport } = setup();
    const progress: AttachmentUploadProgress[] = [];
    const result = await transport.attachmentPut(putParams(text("hello")), {
      onProgress: (update) => progress.push(update),
    });
    expect(result).toEqual({ ref: "ref-committed" });
    expect(agent.beginCalls).toHaveLength(1);
    expect(agent.beginCalls[0]).toMatchObject({
      workspacePath: "/ws",
      workspaceIdentity: "ws-id",
      sessionId: "s1",
      fileName: "note.txt",
      mime: "text/plain",
      totalBytes: 5,
      totalChunks: 1,
    });
    expect(typeof agent.beginCalls[0]?.uploadId).toBe("string");
    expect(agent.beginCalls[0]?.checksum).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(agent.chunkCalls).toHaveLength(1);
    expect(agent.chunkCalls[0]).toMatchObject({ chunkIndex: 0, sessionId: "s1" });
    expect(
      new TextDecoder().decode(
        Uint8Array.from(atob(String(agent.chunkCalls[0]?.dataBase64)), (c) => c.charCodeAt(0)),
      ),
    ).toBe("hello");
    expect(agent.commitCalls).toEqual([
      {
        workspacePath: "/ws",
        workspaceIdentity: "ws-id",
        sessionId: "s1",
        uploadId: agent.beginCalls[0]?.uploadId,
      },
    ]);
    expect(agent.abortCalls).toEqual([]);
    expect(progress).toEqual([
      { phase: "uploading", uploadedBytes: 0, totalBytes: 5 },
      { phase: "uploading", uploadedBytes: 5, totalBytes: 5 },
      { phase: "committing", uploadedBytes: 5, totalBytes: 5 },
    ]);
  });

  it("begin 已 committed 时跳过分片直接返回 ref，只发 committing 进度", async () => {
    const agent = new FakeAgentService();
    agent.beginImpl = async () => ({ state: "committed", ref: "ref-dup" });
    const { transport } = setup(agent);
    const progress: AttachmentUploadProgress[] = [];
    const result = await transport.attachmentPut(putParams(text("hello")), {
      onProgress: (update) => progress.push(update),
    });
    expect(result).toEqual({ ref: "ref-dup" });
    expect(agent.chunkCalls).toEqual([]);
    expect(agent.commitCalls).toEqual([]);
    expect(progress).toEqual([{ phase: "committing", uploadedBytes: 5, totalBytes: 5 }]);
  });

  it("begin 返回 nextChunkIndex=1 时只发剩余分片并以 1 起始", async () => {
    const agent = new FakeAgentService();
    agent.beginImpl = async () => ({ state: "pending", nextChunkIndex: 1 });
    // 400KiB > 384KiB 上传块，恰好 2 片；resume 从第 1 片开始。
    const bytes = new Uint8Array(400 * 1024).fill(7);
    const { transport } = setup(agent);
    const result = await transport.attachmentPut(putParams(bytes));
    expect(result).toEqual({ ref: "ref-committed" });
    expect(agent.chunkCalls.map((c) => c.chunkIndex)).toEqual([1]);
    expect(agent.commitCalls).toHaveLength(1);
  });

  it("chunk 失败时事务 abort 并向上传播原始错误", async () => {
    const agent = new FakeAgentService();
    agent.chunkImpl = async () => {
      throw new Error("chunk rpc down");
    };
    const { transport } = setup(agent);
    await expect(transport.attachmentPut(putParams(text("hello")))).rejects.toThrowError(
      "chunk rpc down",
    );
    expect(agent.commitCalls).toEqual([]);
    expect(agent.abortCalls).toHaveLength(1);
    expect(agent.abortCalls[0]).toMatchObject({ sessionId: "s1" });
  });

  it("服务端回报错误 nextChunkIndex 时按 invalidServerProgress 失败并 abort", async () => {
    const agent = new FakeAgentService();
    agent.chunkImpl = async () => ({ nextChunkIndex: 99 });
    const { transport } = setup(agent);
    await expect(transport.attachmentPut(putParams(text("hello")))).rejects.toThrowError(
      "fault.attachment.invalidServerProgress",
    );
    expect(agent.abortCalls).toHaveLength(1);
  });

  it("signal 预先 abort 时不调 begin", async () => {
    const { agent, transport } = setup();
    const controller = new AbortController();
    controller.abort();
    await expect(
      transport.attachmentPut(putParams(text("hello")), {
        signal: controller.signal,
      }),
    ).rejects.toThrowError("Attachment upload canceled");
    expect(agent.beginCalls).toEqual([]);
  });

  it("非法 base64 在调 begin 前被拒绝", async () => {
    const { agent, transport } = setup();
    await expect(
      transport.attachmentPut({
        sessionId: "s1",
        fileName: "x",
        mime: "text/plain",
        dataBase64: "!!!not-base64!!!",
      }),
    ).rejects.toThrowError("proto.invalidBase64");
    expect(agent.beginCalls).toEqual([]);
  });
});
