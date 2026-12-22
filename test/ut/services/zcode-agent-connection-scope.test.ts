import { Emitter } from "@zcode/rpc";
import {
  conversationTopic,
  type ConversationTopicWireCandidate,
} from "@zcode/shared/zcode-protocol-v4";
import { describe, expect, it, vi } from "bun:test";
import {
  createZCodeAgentConnectionScope,
  readTrustedZCodeAgentV4UnsubscribeRoute,
} from "../../../packages/services/src/zcode-agent/zcodeAgentConnectionScope.js";
import type {
  IZCodeAgentService,
  ZCodeAgentConversationSubscribeParams,
  ZCodeAgentWorkspaceTarget,
} from "../../../packages/services/src/zcode-agent/zcodeAgent.js";

const workspace: ZCodeAgentWorkspaceTarget = {
  workspacePath: "/project",
  workspaceIdentity: "project:one",
};
const subscribeParams: ZCodeAgentConversationSubscribeParams = {
  ...workspace,
  sessionId: "session-one",
};
const topic = conversationTopic(subscribeParams.sessionId);

type SubscribeResult = Awaited<ReturnType<IZCodeAgentService["subscribeConversationV4"]>>;

function ack(subscriptionId: string): SubscribeResult {
  return { ack: { subscriptionId, mode: "snapshot", logEpoch: "epoch-1" } };
}

function frame(subscriptionId: string, seq = 1): ConversationTopicWireCandidate {
  return {
    topic,
    subscriptionId,
    fromSeq: seq - 1,
    toSeq: seq,
    sentAt: "2026-01-01T00:00:00.000Z",
    payload: { kind: "snapshot", snapshot: {} },
  } as unknown as ConversationTopicWireCandidate;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function harness() {
  const upstream = new Emitter<ConversationTopicWireCandidate>();
  const subscribe = vi.fn<IZCodeAgentService["subscribeConversationV4"]>();
  const unsubscribe = vi
    .fn<IZCodeAgentService["unsubscribeConversationV4"]>()
    .mockResolvedValue(undefined);
  const base = {
    subscribeConversationV4: subscribe,
    unsubscribeConversationV4: unsubscribe,
    onDynamicConversationFrame: vi.fn(() => upstream.event),
  } as unknown as IZCodeAgentService;
  const scope = createZCodeAgentConnectionScope(base, {
    connectionId: "conn-a",
    clientMode: "web-remote-replayable",
    role: "trusted-host-relay",
  });
  const received: string[] = [];
  scope.service.onDynamicConversationFrame(subscribeParams)((value) =>
    received.push(value.subscriptionId),
  );
  const subscribeAs = (subscriptionId: string) => {
    subscribe.mockImplementationOnce(async () => ack(subscriptionId));
    return scope.service.subscribeConversationV4(subscribeParams);
  };
  return {
    scope,
    subscribe,
    unsubscribe,
    received,
    subscribeAs,
    emit: (subscriptionId: string, seq = 1) => upstream.fire(frame(subscriptionId, seq)),
  };
}

describe("连接作用域的订阅替换", () => {
  it("同目标二次订阅会退订旧基座订阅，旧 id 幂等且新 id 仍可收帧", async () => {
    const h = harness();
    await h.subscribeAs("sub-1");
    h.emit("sub-1");

    await h.subscribeAs("sub-2");

    expect(h.unsubscribe).toHaveBeenCalledTimes(1);
    const oldParams = h.unsubscribe.mock.calls[0]![0];
    expect(oldParams).toMatchObject({ ...workspace, subscriptionId: "sub-1" });
    expect(readTrustedZCodeAgentV4UnsubscribeRoute(oldParams)).toEqual({
      topic,
      connectionId: "conn-a",
    });
    await h.scope.service.unsubscribeConversationV4({ ...workspace, subscriptionId: "sub-1" });
    expect(h.unsubscribe).toHaveBeenCalledTimes(1);

    h.emit("sub-1");
    h.emit("sub-2");
    expect(h.received).toEqual(["sub-1", "sub-2"]);
    await h.scope.dispose();
  });

  it("清旧在途不挡新订阅 ACK 后的首次快照释放", async () => {
    const h = harness();
    await h.subscribeAs("sub-1");
    const cleanupGate = deferred<void>();
    h.unsubscribe.mockImplementationOnce(() => cleanupGate.promise);
    const ack2 = deferred<SubscribeResult>();
    h.subscribe.mockImplementationOnce(() => ack2.promise);

    const pending = h.scope.service.subscribeConversationV4(subscribeParams);
    h.emit("sub-2"); // ACK 前到达的首帧只暂存
    h.emit("sub-1"); // 新 owner 登记前旧订阅仍持有帧
    expect(h.received).toEqual(["sub-1"]);

    ack2.resolve(ack("sub-2"));
    await pending;
    expect(h.received).toEqual(["sub-1", "sub-2"]);
    expect(h.unsubscribe).toHaveBeenCalledTimes(1);
    expect(h.unsubscribe.mock.calls[0]![0]).toMatchObject({ subscriptionId: "sub-1" });

    cleanupGate.resolve(undefined);
    await h.scope.dispose();
  });

  it("基座返回同一 subscriptionId 时保留订阅且不退订", async () => {
    const h = harness();
    await h.subscribeAs("sub-1");
    await h.subscribeAs("sub-1");

    expect(h.unsubscribe).not.toHaveBeenCalled();
    h.emit("sub-1", 2); // 同 id 确认后，水位推进的新帧仍属于该订阅
    expect(h.received).toEqual(["sub-1"]);
    await h.scope.service.unsubscribeConversationV4({ ...workspace, subscriptionId: "sub-1" });
    expect(h.unsubscribe).toHaveBeenCalledTimes(1);
    await h.scope.dispose();
  });

  it("dispose 后迟到的 ACK 反向退订且不登记 owner", async () => {
    const h = harness();
    const lateAck = deferred<SubscribeResult>();
    h.subscribe.mockImplementationOnce(() => lateAck.promise);
    const pending = h.scope.service.subscribeConversationV4(subscribeParams);

    await h.scope.dispose();
    lateAck.resolve(ack("sub-late"));
    await expect(pending).rejects.toThrow("fault.connection.closed");
    expect(h.unsubscribe).toHaveBeenCalledTimes(1);
    expect(h.unsubscribe.mock.calls[0]![0]).toMatchObject({ subscriptionId: "sub-late" });

    await h.scope.service.unsubscribeConversationV4({ ...workspace, subscriptionId: "sub-late" });
    await h.scope.dispose();
    expect(h.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("清旧在途时 dispose 只释放当前 owner，不重复退订旧 id", async () => {
    const h = harness();
    await h.subscribeAs("sub-1");
    const cleanupGate = deferred<void>();
    h.unsubscribe.mockImplementationOnce((params) =>
      params.subscriptionId === "sub-1" ? cleanupGate.promise : Promise.resolve(),
    );

    await h.subscribeAs("sub-2");
    await h.scope.dispose();

    expect(h.unsubscribe.mock.calls.map(([params]) => params.subscriptionId)).toEqual([
      "sub-1",
      "sub-2",
    ]);
    cleanupGate.resolve(undefined);
  });
});
