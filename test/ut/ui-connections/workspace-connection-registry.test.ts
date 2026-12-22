import { afterEach, describe, expect, it, vi } from "bun:test";
import { V4_WIRE_PROTOCOL_VERSION } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  acquireWorkspaceConnection,
  buildWorkspaceConnectionKey,
  WORKSPACE_CONNECTION_KEEP_WARM_MS,
  type WorkspaceConnectionAgentService,
  type WorkspaceConnectionScope,
} from "../../../packages/ui/src/v4/workspaceConnectionRegistry.js";

let wsCounter = 0;
const uniqPath = () => `/conn-ws-${++wsCounter}`;

/** 只记录调用的 agent 服务替身；上游帧注册可计数以观测连接 dispose。 */
class FakeAgentService {
  helloCalls = 0;
  initializeCalls: unknown[] = [];
  subscribeCalls: Array<Record<string, unknown>> = [];
  unsubscribeCalls: Array<Record<string, unknown>> = [];
  sendCalls: Array<Record<string, unknown>> = [];
  upstreamDisposeCount = 0;
  private subCounter = 0;

  async helloConversationV4() {
    this.helloCalls += 1;
    return {
      kind: "hello",
      protocolVersion: V4_WIRE_PROTOCOL_VERSION,
      capabilities: {},
    };
  }

  async initializeConversationV4(params: unknown) {
    this.initializeCalls.push(params);
  }

  async subscribeConversationV4(params: Record<string, unknown>) {
    this.subscribeCalls.push(params);
    this.subCounter += 1;
    return {
      ack: { subscriptionId: `sub-${this.subCounter}`, mode: "snapshot", logEpoch: "epoch-1" },
    };
  }

  async unsubscribeConversationV4(params: Record<string, unknown>) {
    this.unsubscribeCalls.push(params);
  }

  async resyncConversationV4(params: Record<string, unknown>) {
    return { resyncFor: params.subscriptionId };
  }

  async sendConversationCommandV4(params: Record<string, unknown>) {
    this.sendCalls.push(params);
    return { commandId: "cmd-1", status: "accepted" };
  }

  async queryConversationCommandsV4(_params: Record<string, unknown>) {
    return { results: [] };
  }

  async conversationRowsRangeV4() {
    return { status: "success", rows: [], hasMore: false, atLogEpoch: "epoch-1" };
  }

  async attachmentBeginV4() {
    return { state: "pending", nextChunkIndex: 0 };
  }

  async attachmentChunkV4(params: Record<string, unknown>) {
    return { nextChunkIndex: Number(params.chunkIndex) + 1 };
  }

  async attachmentCommitV4() {
    return { ref: "ref-1" };
  }

  async attachmentAbortV4() {}

  async attachmentReadV4() {
    return { dataBase64: "", mediaType: "image/png", totalBytes: 0 };
  }

  onDynamicConversationFrame(_params: Record<string, unknown>) {
    return (_listener: (wire: never) => void) => ({
      dispose: () => {
        this.upstreamDisposeCount += 1;
      },
    });
  }

  asService(): WorkspaceConnectionAgentService {
    return this as unknown as WorkspaceConnectionAgentService;
  }
}

const sendText = (transport: { sendCommand: (e: never) => Promise<unknown> }) =>
  transport.sendCommand({ type: "sendText", payload: { text: "hi" } } as never);

afterEach(() => {
  vi.useRealTimers();
});

describe("buildWorkspaceConnectionKey", () => {
  it("无连接身份：__base__ 前缀 + workspaceIdentity.trim() 或路径", () => {
    expect(buildWorkspaceConnectionKey({ workspacePath: "/a" })).toBe("__base__ /a");
    expect(buildWorkspaceConnectionKey({ workspacePath: "/a", workspaceIdentity: " id-1 " })).toBe(
      "__base__ id-1",
    );
    expect(buildWorkspaceConnectionKey({ workspacePath: "/a", workspaceIdentity: "  " })).toBe(
      "__base__ /a",
    );
  });

  it("有连接身份：JSON [baseConnectionId, workspaceKey]，身份优先于路径", () => {
    expect(buildWorkspaceConnectionKey({ workspacePath: "/a", baseConnectionId: "c1" })).toBe(
      '["c1","/a"]',
    );
    expect(
      buildWorkspaceConnectionKey({
        workspacePath: "/a",
        workspaceIdentity: "id-1",
        baseConnectionId: "c1",
      }),
    ).toBe('["c1","id-1"]');
  });
});

describe("acquireWorkspaceConnection · 共享与键控", () => {
  it("同 scope 同 service 两次租用共享同一 layer 与 transport，命令只发一次握手", async () => {
    vi.useFakeTimers();
    const agent = new FakeAgentService();
    const scope: WorkspaceConnectionScope = { workspacePath: uniqPath() };
    const lease1 = acquireWorkspaceConnection(scope, agent.asService());
    const lease2 = acquireWorkspaceConnection(scope, agent.asService());
    expect(lease2.layer).toBe(lease1.layer);
    expect(lease2.transport).toBe(lease1.transport);
    await sendText(lease1.transport);
    expect(agent.sendCalls).toHaveLength(1);
    expect(agent.helloCalls).toBe(1);

    lease1.release();
    lease2.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS);
    expect(agent.upstreamDisposeCount).toBeGreaterThan(0);
  });

  it("不同 workspacePath、不同 workspaceIdentity、不同 baseConnectionId 各自分条目", async () => {
    vi.useFakeTimers();
    const agent = new FakeAgentService();
    const path = uniqPath();
    const a = acquireWorkspaceConnection({ workspacePath: path }, agent.asService());
    const b = acquireWorkspaceConnection({ workspacePath: uniqPath() }, agent.asService());
    const c = acquireWorkspaceConnection(
      { workspacePath: path, workspaceIdentity: "other-id" },
      agent.asService(),
    );
    const d = acquireWorkspaceConnection(
      { workspacePath: path, baseConnectionId: "conn-1" },
      agent.asService(),
    );
    const e = acquireWorkspaceConnection(
      { workspacePath: path, baseConnectionId: "conn-2" },
      agent.asService(),
    );
    const transports = [a.transport, b.transport, c.transport, d.transport, e.transport];
    expect(new Set(transports).size).toBe(5);
    for (const lease of [a, b, c, d, e]) lease.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS);
  });

  it("同 workspaceIdentity 不同路径在同一连接身份下命中同一条目（首个路径为准）", async () => {
    vi.useFakeTimers();
    const agent = new FakeAgentService();
    const first = acquireWorkspaceConnection(
      { workspacePath: uniqPath(), workspaceIdentity: "shared-id", baseConnectionId: "conn-x" },
      agent.asService(),
    );
    const second = acquireWorkspaceConnection(
      {
        workspacePath: "/somewhere/else",
        workspaceIdentity: "shared-id",
        baseConnectionId: "conn-x",
      },
      agent.asService(),
    );
    expect(second.transport).toBe(first.transport);
    expect(second.layer).toBe(first.layer);
    await sendText(second.transport);
    expect(agent.sendCalls[0]?.workspacePath).not.toBe("/somewhere/else");
    first.release();
    second.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS);
  });

  it("同一 layer 上两个 session 租约共享同一 store 且只订阅一次", async () => {
    vi.useFakeTimers();
    const agent = new FakeAgentService();
    const lease = acquireWorkspaceConnection({ workspacePath: uniqPath() }, agent.asService());
    const s1 = lease.layer.acquire("sess-1");
    const s2 = lease.layer.acquire("sess-1");
    expect(s2.store).toBe(s1.store);
    await vi.waitFor(() => expect(agent.subscribeCalls).toHaveLength(1));
    expect(agent.subscribeCalls[0]).toMatchObject({ sessionId: "sess-1" });

    s1.release();
    s2.release();
    lease.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS * 2);
  });
});

describe("acquireWorkspaceConnection · keep-warm 与释放", () => {
  it("refCount 归零后 30s 内重租命中同一条目并取消过期计时；再次归零后过期销毁", async () => {
    vi.useFakeTimers();
    const agent = new FakeAgentService();
    const scope: WorkspaceConnectionScope = { workspacePath: uniqPath() };
    const lease1 = acquireWorkspaceConnection(scope, agent.asService());
    const firstTransport = lease1.transport;
    lease1.release();

    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS - 1);
    const lease2 = acquireWorkspaceConnection(scope, agent.asService());
    expect(lease2.transport).toBe(firstTransport);
    expect(agent.upstreamDisposeCount).toBe(0);

    // 原计时已被取消：再推进到原到期点之后仍不销毁（租约持有中）。
    await vi.advanceTimersByTimeAsync(60_000);
    expect(agent.upstreamDisposeCount).toBe(0);

    lease2.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS - 1);
    expect(agent.upstreamDisposeCount).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(agent.upstreamDisposeCount).toBeGreaterThan(0);

    const lease3 = acquireWorkspaceConnection(scope, agent.asService());
    expect(lease3.transport).not.toBe(firstTransport);
    lease3.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS);
  });

  it("release 幂等：重复 release 不提前归零，另一租约仍持有时不进入 keep-warm", async () => {
    vi.useFakeTimers();
    const agent = new FakeAgentService();
    const scope: WorkspaceConnectionScope = { workspacePath: uniqPath() };
    const lease1 = acquireWorkspaceConnection(scope, agent.asService());
    const lease2 = acquireWorkspaceConnection(scope, agent.asService());
    lease1.release();
    lease1.release();
    lease1.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS * 2);
    expect(agent.upstreamDisposeCount).toBe(0);
    await sendText(lease2.transport);
    expect(agent.sendCalls).toHaveLength(1);

    lease2.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS);
    expect(agent.upstreamDisposeCount).toBeGreaterThan(0);
  });
});

describe("acquireWorkspaceConnection · 本地 service 换代（无连接身份）", () => {
  it("新 service 到来时旧条目失效：旧租约末位释放立即销毁，新条目不受影响", async () => {
    vi.useFakeTimers();
    const agentA = new FakeAgentService();
    const agentB = new FakeAgentService();
    const scope: WorkspaceConnectionScope = { workspacePath: uniqPath() };
    const leaseA = acquireWorkspaceConnection(scope, agentA.asService());
    const leaseB = acquireWorkspaceConnection(scope, agentB.asService());
    expect(leaseB.transport).not.toBe(leaseA.transport);
    expect(leaseB.layer).not.toBe(leaseA.layer);

    leaseA.release();
    // stale 条目不等 keep-warm：末位释放当场销毁。
    expect(agentA.upstreamDisposeCount).toBeGreaterThan(0);
    expect(agentB.upstreamDisposeCount).toBe(0);

    await sendText(leaseB.transport);
    expect(agentB.sendCalls).toHaveLength(1);
    expect(agentA.sendCalls).toHaveLength(0);

    leaseB.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS);
    expect(agentB.upstreamDisposeCount).toBeGreaterThan(0);
  });

  it("旧条目在 keep-warm 中被新 service 顶替时立即销毁，不等 30s", async () => {
    vi.useFakeTimers();
    const agentA = new FakeAgentService();
    const agentB = new FakeAgentService();
    const scope: WorkspaceConnectionScope = { workspacePath: uniqPath() };
    const leaseA = acquireWorkspaceConnection(scope, agentA.asService());
    leaseA.release();
    expect(agentA.upstreamDisposeCount).toBe(0);

    const leaseB = acquireWorkspaceConnection(scope, agentB.asService());
    expect(leaseB.transport).not.toBe(leaseA.transport);
    expect(agentA.upstreamDisposeCount).toBeGreaterThan(0);

    leaseB.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS);
  });

  it("无连接身份租约的 activateServiceReplacement 是 no-op（不换代、不抛错）", async () => {
    vi.useFakeTimers();
    const agent = new FakeAgentService();
    const lease = acquireWorkspaceConnection({ workspacePath: uniqPath() }, agent.asService());
    expect(() => lease.activateServiceReplacement()).not.toThrow();
    await sendText(lease.transport);
    expect(agent.sendCalls).toHaveLength(1);
    lease.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS);
  });
});

describe("acquireWorkspaceConnection · 远程换代（有连接身份）", () => {
  const remoteScope = (): WorkspaceConnectionScope => ({
    workspacePath: uniqPath(),
    baseConnectionId: "conn-remote",
  });

  it("复用同一条目与 Replaceable transport；activate 前命令仍去旧 service，activate 后去新 service 并触发 onConnectionReplaced", async () => {
    vi.useFakeTimers();
    const agentA = new FakeAgentService();
    const agentB = new FakeAgentService();
    const scope = remoteScope();
    const leaseA = acquireWorkspaceConnection(scope, agentA.asService());
    const leaseB = acquireWorkspaceConnection(scope, agentB.asService());
    expect(leaseB.transport).toBe(leaseA.transport);
    expect(leaseB.layer).toBe(leaseA.layer);

    const replaced = vi.fn();
    const offReplaced = leaseB.transport.onConnectionReplaced?.(replaced);
    expect(offReplaced).toBeTypeOf("function");

    await sendText(leaseB.transport);
    expect(agentA.sendCalls).toHaveLength(1);
    expect(agentB.sendCalls).toHaveLength(0);
    expect(replaced).not.toHaveBeenCalled();

    leaseB.activateServiceReplacement();
    expect(replaced).toHaveBeenCalledTimes(1);
    await sendText(leaseB.transport);
    expect(agentB.sendCalls).toHaveLength(1);

    // hello 按 service 隔离：新 service 首次真正发命令时才握手。
    expect(agentB.helloCalls).toBe(1);
    expect(agentB.initializeCalls).toHaveLength(1);

    // 重复 activate 同一租约不重复换代。
    leaseB.activateServiceReplacement();
    expect(replaced).toHaveBeenCalledTimes(1);

    offReplaced?.();
    leaseA.release();
    leaseB.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS);
  });

  it("换代时旧 service 上的在途订阅被 best-effort 退订", async () => {
    vi.useFakeTimers();
    const agentA = new FakeAgentService();
    const agentB = new FakeAgentService();
    const scope = remoteScope();
    const leaseA = acquireWorkspaceConnection(scope, agentA.asService());
    const subscribed = await leaseA.transport.subscribe({
      topic: "conversation/sess-1",
    } as never);
    const subId = subscribed.ack.subscriptionId;
    expect(agentA.subscribeCalls).toHaveLength(1);

    const leaseB = acquireWorkspaceConnection(scope, agentB.asService());
    leaseB.activateServiceReplacement();
    await vi.waitFor(() =>
      expect(agentA.unsubscribeCalls).toMatchObject([{ subscriptionId: subId }]),
    );

    leaseA.release();
    leaseB.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS);
  });

  it("已 release 的租约 activateServiceReplacement 不换代", async () => {
    vi.useFakeTimers();
    const agentA = new FakeAgentService();
    const agentB = new FakeAgentService();
    const scope = remoteScope();
    const leaseA = acquireWorkspaceConnection(scope, agentA.asService());
    const leaseB = acquireWorkspaceConnection(scope, agentB.asService());
    leaseB.release();
    leaseB.activateServiceReplacement();

    await sendText(leaseA.transport);
    expect(agentA.sendCalls).toHaveLength(1);
    expect(agentB.sendCalls).toHaveLength(0);

    leaseA.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS);
  });

  it("generation 不得回退：旧 service 租约在新代已激活后 activate 为 no-op", async () => {
    vi.useFakeTimers();
    const agentOld = new FakeAgentService();
    const agentNew = new FakeAgentService();
    const scope = remoteScope();
    // 先让 agentOld 取得更小的 generation（在另一 workspace 上预热）。
    const warm = acquireWorkspaceConnection(
      { workspacePath: uniqPath(), baseConnectionId: "conn-warm" },
      agentOld.asService(),
    );
    const leaseNew = acquireWorkspaceConnection(scope, agentNew.asService());
    const leaseOld = acquireWorkspaceConnection(scope, agentOld.asService());
    leaseNew.activateServiceReplacement();
    leaseOld.activateServiceReplacement();

    await sendText(leaseOld.transport);
    expect(agentNew.sendCalls).toHaveLength(1);
    expect(agentOld.sendCalls).toHaveLength(0);

    warm.release();
    leaseNew.release();
    leaseOld.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS);
  });

  it("两级换代单调推进：B 激活后 C 再激活，B 的迟到 activate 不回退", async () => {
    vi.useFakeTimers();
    const agentA = new FakeAgentService();
    const agentB = new FakeAgentService();
    const agentC = new FakeAgentService();
    const scope = remoteScope();
    const leaseA = acquireWorkspaceConnection(scope, agentA.asService());
    const leaseB = acquireWorkspaceConnection(scope, agentB.asService());
    const leaseC = acquireWorkspaceConnection(scope, agentC.asService());
    expect(leaseC.transport).toBe(leaseA.transport);

    leaseB.activateServiceReplacement();
    await sendText(leaseC.transport);
    expect(agentB.sendCalls).toHaveLength(1);

    leaseC.activateServiceReplacement();
    await sendText(leaseC.transport);
    expect(agentC.sendCalls).toHaveLength(1);

    leaseB.activateServiceReplacement();
    await sendText(leaseC.transport);
    expect(agentC.sendCalls).toHaveLength(2);
    expect(agentB.sendCalls).toHaveLength(1);

    leaseA.release();
    leaseB.release();
    leaseC.release();
    await vi.advanceTimersByTimeAsync(WORKSPACE_CONNECTION_KEEP_WARM_MS);
  });
});
