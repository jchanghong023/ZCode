import {
  conversationTopic,
  parseConversationTopic,
  type CommandAck,
  type CommandEnvelope,
  type CommandsQueryParams,
  type CommandsQueryResult,
  type ConversationSnapshot,
  type ConversationTopicFrame,
  type TopicFrameDeliveryKind,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { ConversationTransport } from "../../../packages/ui/src/v4/transport.js";

type FrameListener = (
  frame: ConversationTopicFrame,
  context?: { deliveryKind: TopicFrameDeliveryKind },
) => void;

const ALLOW_ALL = {
  fork: { allowed: true },
  compact: { allowed: true },
  switchModelConfig: { allowed: true },
  setFollowupMode: { allowed: true },
  queueEdit: { allowed: true },
  sendQueuedNow: { allowed: true },
  pauseGoal: { allowed: true },
  resumeGoal: { allowed: true },
} as const;

/** 构造满足 SessionPane/投影读取路径的最小真实快照（字段缺失会直接暴露在断言里）。 */
export function makeSnapshot(
  sessionId: string,
  rows: readonly unknown[],
  over: Record<string, unknown> = {},
): ConversationSnapshot {
  const window = rows as ConversationSnapshot["rows"]["window"];
  return {
    protocolVersion: 1,
    sessionId,
    logEpoch: "epoch-1",
    seq: 100,
    revision: 1,
    control: {
      phase: "completedSuccess",
      sessionEnded: true,
      canStop: false,
      stopState: "idle",
      stopTargetKind: "unknown",
      activeWorks: [],
      lastError: null,
      apiRetry: null,
    },
    availability: { ...ALLOW_ALL },
    inputRouting: { mode: "startNow" },
    meta: { title: `会话 ${sessionId}`, titleSource: "custom" },
    config: {
      provider: "provider-1",
      model: "model-1",
      thought: "medium",
      thoughtLevels: ["low", "medium", "high"],
      followupMode: "queue",
      mode: "build",
    },
    modelTransition: null,
    usage: {
      contextWindow: null,
      cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    queue: { items: [], returnedInputs: [] },
    pendingInteractions: [],
    pendingCommands: [],
    backgroundWorks: [],
    subagents: { revision: 0, running: [] },
    goal: null,
    plan: null,
    workspaceHookAdmission: null,
    rows: {
      window,
      totalCount: window.length,
      firstRowId: window[0]?.rowId ?? null,
    },
    ...over,
  } as unknown as ConversationSnapshot;
}

function rowIdOf(over: Record<string, unknown>): number {
  return typeof over.rowId === "number" ? over.rowId : 1;
}

function row_base(rowId: number, over: Record<string, unknown>) {
  return { rowId, turnId: "turn-1", createdAt: rowId * 100, createdAtSeq: rowId, ...over };
}

export function headerRow(over: Record<string, unknown> = {}) {
  return row_base(rowIdOf(over), {
    kind: "turnHeader",
    origin: "userInput",
    executionKind: "agent",
    state: "completedSuccess",
    startedAt: 1000,
    ...over,
  });
}

export function userRow(over: Record<string, unknown> = {}) {
  return row_base(rowIdOf(over), {
    kind: "userInput",
    text: "question",
    origin: "realUser",
    ...over,
  });
}

export function textRow(over: Record<string, unknown> = {}) {
  return row_base(rowIdOf(over), {
    kind: "assistantText",
    text: "answer",
    state: "complete",
    ...over,
  });
}

/**
 * 受控传输接缝：subscribe 只回 ACK，activate 时按订阅代际发出该会话的初始快照帧。
 * 后续用 emitSnapshot/emitFrame 推动真实投影 store，不伪造任何命令执行结果。
 */
export class FakeTransport {
  readonly snapshots = new Map<string, ConversationSnapshot>();
  readonly subscribeCalls: Array<{ topic: string; base?: unknown }> = [];
  readonly unsubscribeCalls: string[] = [];
  readonly activated: string[] = [];
  readonly sentCommands: CommandEnvelope[] = [];
  readonly queryCalls: CommandsQueryParams[] = [];
  subscribeError: Error | null = null;
  /** 订阅门控：置为未决 Promise 时 subscribe 挂起，供竞态用例手动放行。 */
  subscribeGate: Promise<void> | null = null;
  /** 按 commandId 返回对账结果；缺省全部 unknown（账本保持待定）。 */
  queryResults: CommandsQueryResult | null = null;
  sendCommandImpl: ((envelope: CommandEnvelope) => Promise<CommandAck>) | null = null;
  private readonly listeners = new Set<FrameListener>();
  private readonly assemblyFaultListeners = new Set<(fault: never) => void>();
  private readonly subByTopic = new Map<string, string>();
  private readonly topicBySub = new Map<string, string>();
  private counter = 0;

  setSnapshot(sessionId: string, snapshot: ConversationSnapshot): void {
    this.snapshots.set(sessionId, snapshot);
  }

  subscriptionIdFor(sessionId: string): string | null {
    return this.subByTopic.get(conversationTopic(sessionId)) ?? null;
  }

  async subscribe(params: { topic: string; base?: unknown }) {
    this.subscribeCalls.push(params);
    if (this.subscribeGate) await this.subscribeGate;
    if (this.subscribeError) throw this.subscribeError;
    const subId = `sub-${++this.counter}`;
    this.subByTopic.set(params.topic, subId);
    this.topicBySub.set(subId, params.topic);
    const sessionId = parseConversationTopic(params.topic) ?? undefined;
    const snapshot = sessionId ? this.snapshots.get(sessionId) : undefined;
    return {
      ack: {
        subscriptionId: subId,
        mode: "snapshot" as const,
        logEpoch: snapshot?.logEpoch ?? "epoch-1",
      },
    };
  }

  activate(subscriptionId: string): void {
    this.activated.push(subscriptionId);
    const topic = this.topicBySub.get(subscriptionId);
    if (!topic) return;
    const sessionId = parseConversationTopic(topic) ?? undefined;
    const snapshot = sessionId ? this.snapshots.get(sessionId) : undefined;
    if (!snapshot) return;
    this.emit(topic, subscriptionId, { kind: "snapshot", snapshot }, snapshot.seq, "initial");
  }

  async resync() {
    throw new Error("FakeTransport: resync 未配置");
  }

  async unsubscribe(subscriptionId: string): Promise<void> {
    this.unsubscribeCalls.push(subscriptionId);
  }

  async sendCommand(envelope: CommandEnvelope): Promise<CommandAck> {
    this.sentCommands.push(envelope);
    if (this.sendCommandImpl) return this.sendCommandImpl(envelope);
    return {
      commandId: envelope.commandId,
      status: "accepted",
      revisionAtDecision: 0,
    };
  }

  async queryCommands(params: CommandsQueryParams): Promise<CommandsQueryResult> {
    this.queryCalls.push(params);
    if (this.queryResults) return this.queryResults;
    return { results: [] } as unknown as CommandsQueryResult;
  }

  async rowsRange() {
    return { rows: [], atRevision: 1, atLogEpoch: "epoch-1", hasMore: false, status: "success" };
  }

  async attachmentPut(_params?: unknown) {
    void _params;
    throw new Error("FakeTransport: attachmentPut 未配置");
  }

  async attachmentRead(_params?: unknown) {
    void _params;
    throw new Error("FakeTransport: attachmentRead 未配置");
  }

  async attachmentReadRange(_params?: unknown) {
    void _params;
    throw new Error("FakeTransport: attachmentReadRange 未配置");
  }

  onFrame(listener: FrameListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onAssemblyFault(listener: (fault: never) => void): () => void {
    this.assemblyFaultListeners.add(listener);
    return () => {
      this.assemblyFaultListeners.delete(listener);
    };
  }

  onConnectionReplaced(): () => void {
    return () => {};
  }

  asTransport(): ConversationTransport {
    return this as unknown as ConversationTransport;
  }

  /** 向某个会话的当前订阅推一帧（默认按 snapshot seq 对齐的后续快照）。 */
  emitSnapshot(
    sessionId: string,
    snapshot: ConversationSnapshot,
    deliveryKind: TopicFrameDeliveryKind = "online",
  ): void {
    const topic = conversationTopic(sessionId);
    const subId = this.subByTopic.get(topic);
    if (!subId) throw new Error(`FakeTransport: 会话 ${sessionId} 尚未订阅`);
    this.snapshots.set(sessionId, snapshot);
    this.emit(topic, subId, { kind: "snapshot", snapshot }, snapshot.seq, deliveryKind);
  }

  emitFrame(
    sessionId: string,
    payload: unknown,
    options: { fromSeq?: number; toSeq?: number; deliveryKind?: TopicFrameDeliveryKind } = {},
  ): void {
    const topic = conversationTopic(sessionId);
    const subId = this.subByTopic.get(topic);
    if (!subId) throw new Error(`FakeTransport: 会话 ${sessionId} 尚未订阅`);
    this.emit(
      topic,
      subId,
      payload,
      options.toSeq ?? 100,
      options.deliveryKind ?? "online",
      options.fromSeq ?? 100,
    );
  }

  private emit(
    topic: string,
    subscriptionId: string,
    payload: unknown,
    toSeq: number,
    deliveryKind: TopicFrameDeliveryKind,
    fromSeq = 0,
  ): void {
    const frame = {
      topic,
      subscriptionId,
      fromSeq,
      toSeq,
      sentAt: 1,
      payload,
    } as unknown as ConversationTopicFrame;
    for (const listener of this.listeners) listener(frame, { deliveryKind });
  }
}

/** jsdom 缺失的浏览器 API 桩：仅补 Observe/matchMedia/scroll，不改变产品逻辑。 */
export function installDomStubs(): void {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.ResizeObserver === "undefined") {
    g.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof g.IntersectionObserver === "undefined") {
    g.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    };
  }
  if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
  }
  if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
  if (typeof g.requestAnimationFrame === "undefined" && typeof window !== "undefined") {
    const timers = new Map<number, ReturnType<typeof setTimeout>>();
    let nextId = 0;
    g.requestAnimationFrame = (cb: FrameRequestCallback) => {
      nextId += 1;
      const id = nextId;
      timers.set(
        id,
        setTimeout(() => {
          timers.delete(id);
          cb(performance.now());
        }, 0),
      );
      return id;
    };
    g.cancelAnimationFrame = (id: number) => {
      clearTimeout(timers.get(id) as ReturnType<typeof setTimeout>);
      timers.delete(id);
    };
  }
}
