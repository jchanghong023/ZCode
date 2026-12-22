import { afterEach, expect, it, vi } from "bun:test";
import {
  OmpChatRates,
  ompVibeWorkerRate,
} from "../../../packages/server/src/production/omp-rates.js";
import type {
  OmpAgentRef,
  OmpEvent,
  OmpSubagentEventBus,
  OmpWakeState,
} from "../../../packages/server/src/production/omp-native-events.js";
import type { SdkModules, Session } from "../../../packages/server/src/production/omp-sdk.js";

function workerRef(
  id: string,
  rate: number | null,
  overrides: Partial<OmpAgentRef> = {},
): OmpAgentRef {
  return {
    id,
    kind: "sub",
    status: "running",
    parentSessionKey: "key-1",
    sessionFile: null,
    session: {
      isStreaming: true,
      messages: rate === null ? [] : [{ role: "assistant", usage: { output: rate } }],
      subscribe: vi.fn(() => () => {}),
    },
    ...overrides,
  };
}

interface FakeVibeSdk {
  refs: Map<string, OmpAgentRef>;
  hasAgents: boolean;
}

function vibeSdk(fake: FakeVibeSdk) {
  const sdk = {
    VibeSessionRegistry: {
      global: () => ({
        ownerScope: vi.fn((session: unknown) => {
          if (session !== "parent-session") throw new Error("wrong session");
          return { ownerId: "owner-1" };
        }),
        listIdsByOwner: vi.fn(() => [...fake.refs.keys()]),
      }),
    },
    vibeParentSession: vi.fn(() => "parent-session"),
    AgentRegistry: fake.hasAgents
      ? { global: () => ({ get: (id: string) => fake.refs.get(id) }) }
      : undefined,
    calculateTokensPerSecond: (messages: readonly { usage?: { output?: number } }[]) =>
      messages[0]?.usage?.output ?? null,
  };
  return sdk as unknown as SdkModules;
}

function vibeSession(overrides: Record<string, unknown> = {}): Session {
  return { instanceKey: "key-1", ...overrides } as unknown as Session;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("ompVibeWorkerRate 只汇总同一 instanceKey 且正在流式的子代理", () => {
  const refs = new Map<string, OmpAgentRef>([
    ["a", workerRef("a", 10)],
    ["b", workerRef("b", 99, { parentSessionKey: "other-key" })],
    ["c", workerRef("c", 5, { kind: "advisor" })],
    [
      "d",
      workerRef("d", 7, {
        session: {
          isStreaming: false,
          messages: [{ role: "assistant", usage: { output: 7 } }],
          subscribe: vi.fn(() => () => {}),
        },
      }),
    ],
    ["e", workerRef("e", null)],
  ]);
  expect(ompVibeWorkerRate(vibeSdk({ refs, hasAgents: true }), vibeSession())).toBe(10);
});

it("ompVibeWorkerRate 在缺少 AgentRegistry 或 instanceKey 时返回 null", () => {
  const refs = new Map<string, OmpAgentRef>([["a", workerRef("a", 10)]]);
  expect(ompVibeWorkerRate(vibeSdk({ refs, hasAgents: false }), vibeSession())).toBeNull();
  expect(
    ompVibeWorkerRate(vibeSdk({ refs, hasAgents: true }), vibeSession({ instanceKey: undefined })),
  ).toBeNull();
  refs.clear();
  expect(ompVibeWorkerRate(vibeSdk({ refs, hasAgents: true }), vibeSession())).toBeNull();
});

type RunStateListener = Parameters<NonNullable<OmpWakeState["subscribeRunState"]>>[0];

function fakeChatSession(overrides: Record<string, unknown> = {}) {
  const holder = {
    sessionListeners: [] as ((event: OmpEvent) => void)[],
    runListeners: [] as RunStateListener[],
  };
  const session = {
    instanceKey: "key-1",
    isStreaming: true,
    messages: [{ role: "assistant", usage: { output: 100 } }],
    sessionFile: "/chat/root.jsonl",
    sessionManager: { getSessionId: () => "root-id" },
    getVibeModeState: () => undefined,
    subscribe: vi.fn((listener: (event: OmpEvent) => void) => {
      holder.sessionListeners.push(listener);
      return () => {};
    }),
    subscribeRunState: vi.fn((listener: RunStateListener) => {
      holder.runListeners.push(listener);
      return () => {};
    }),
    ...overrides,
  };
  return { session, holder };
}

function makeChatRates(
  options: {
    refs?: OmpAgentRef[];
    observedKinds?: Map<string, string>;
    hasAgents?: boolean;
    vibeEnabled?: boolean;
    ownRate?: number;
    treeBus?: boolean;
  } = {},
) {
  const refs = options.refs ?? [];
  const sessionOverrides = options.vibeEnabled
    ? { getVibeModeState: () => ({ enabled: true }) }
    : {};
  const { session, holder } = fakeChatSession(sessionOverrides);
  const offs = {
    session: vi.fn(),
    run: vi.fn(),
    agents: vi.fn(),
    observersDispose: vi.fn(),
    busArgs: [] as unknown[],
  };
  const agentListeners: ((change: { type: string; ref: OmpAgentRef }) => void)[] = [];
  const observerListeners: ((kind: string) => void)[] = [];

  class FakeObservers {
    subscribeToEventBus(bus: unknown, treeBus: unknown) {
      offs.busArgs.push([bus, treeBus]);
    }
    onChange(listener: (kind: string) => void) {
      observerListeners.push(listener);
    }
    getSession(id: string) {
      const kind = options.observedKinds?.get(id);
      return kind ? { kind } : undefined;
    }
    dispose() {
      offs.observersDispose();
    }
  }
  session.subscribe.mockImplementation((listener) => {
    holder.sessionListeners.push(listener);
    return offs.session;
  });
  session.subscribeRunState.mockImplementation((listener) => {
    holder.runListeners.push(listener);
    return offs.run;
  });
  const agents =
    options.hasAgents === false
      ? undefined
      : {
          global: () => ({
            onChange: (listener: (change: { type: string; ref: OmpAgentRef }) => void) => {
              agentListeners.push(listener);
              return offs.agents;
            },
            list: () => refs,
            get: (id: string) => refs.find((r) => r.id === id),
          }),
        };
  const sdk = {
    SessionObserverRegistry: FakeObservers,
    AgentRegistry: agents,
    VibeSessionRegistry: {
      global: () => ({
        ownerScope: () => ({ ownerId: "owner-1" }),
        listIdsByOwner: () => refs.map((r) => r.id),
      }),
    },
    vibeParentSession: () => session,
    calculateTokensPerSecond: (
      messages: readonly { usage?: { output?: number } }[],
      streaming: boolean,
    ) => (streaming ? (options.ownRate ?? messages[0]?.usage?.output ?? null) : null),
    isSessionTreeRef: () => true,
  } as unknown as SdkModules;
  const eventBus: OmpSubagentEventBus = { on: vi.fn(() => vi.fn()) };
  const treeBus: OmpSubagentEventBus | undefined = options.treeBus
    ? { on: vi.fn(() => vi.fn()) }
    : undefined;
  const rates = new OmpChatRates(
    sdk,
    session as unknown as Session & OmpWakeState,
    eventBus,
    treeBus,
  );
  return { rates, holder, offs, agentListeners, observerListeners, eventBus, treeBus };
}

it("OmpChatRates.read 无 AgentRegistry 时只返回自身速率", () => {
  const { rates } = makeChatRates({ hasAgents: false });
  expect(rates.read()).toBe(100);
  rates.dispose();
});

it("OmpChatRates.read 启用 vibe 时以 vibe 汇总为准，无 vibe 汇总时不叠加任务工人", () => {
  const refs = [workerRef("a", 10), workerRef("b", 20)];
  const vibe = makeChatRates({ refs, vibeEnabled: true });
  expect(vibe.rates.read()).toBe(30);
  vibe.rates.dispose();

  const noVibeWorkers = makeChatRates({ vibeEnabled: true, refs: [] });
  expect(noVibeWorkers.rates.read()).toBe(100);
  noVibeWorkers.rates.dispose();
});

it("OmpChatRates.read 非 vibe 时叠加被观察的任务工人", () => {
  const foreign = workerRef("foreign", 50, {
    history: { rootSessionId: "other-root" },
  } as Partial<OmpAgentRef>);
  const local = workerRef("local", 5);
  const { rates } = makeChatRates({
    refs: [local, foreign],
    observedKinds: new Map([
      ["local", "subagent"],
      ["foreign", "subagent"],
    ]),
  });
  expect(rates.read()).toBe(105);
  rates.dispose();
});

it("观察总线在没有 treeBus 时用同一 bus 订阅两个位置", () => {
  const { rates, offs, eventBus } = makeChatRates();
  expect(offs.busArgs).toEqual([[eventBus, eventBus]]);
  rates.dispose();

  const withTree = makeChatRates({ treeBus: true });
  expect(withTree.offs.busArgs).toEqual([[withTree.eventBus, withTree.treeBus]]);
  withTree.rates.dispose();
});

it("progress 事件在 100ms 内合并为一次 onChange，生命周期事件走微任务立即通知", async () => {
  vi.useFakeTimers();
  const { rates, holder, observerListeners } = makeChatRates();
  const onChange = vi.fn();
  rates.onChange = onChange;

  holder.sessionListeners[0]!({ type: "message_update" });
  holder.sessionListeners[0]!({ type: "message_update" });
  holder.sessionListeners[0]!({ type: "message_update" });
  expect(onChange).not.toHaveBeenCalled();
  vi.advanceTimersByTime(100);
  expect(onChange).toHaveBeenCalledTimes(1);

  holder.sessionListeners[0]!({ type: "agent_start" });
  await Promise.resolve();
  await Promise.resolve();
  expect(onChange).toHaveBeenCalledTimes(2);

  holder.sessionListeners[0]!({ type: "something_else" });
  await Promise.resolve();
  expect(onChange).toHaveBeenCalledTimes(2);

  // observer 的 progress 走合并通道，其余 kind 走即时通道。
  observerListeners[0]!("reset");
  await Promise.resolve();
  await Promise.resolve();
  expect(onChange).toHaveBeenCalledTimes(3);

  observerListeners[0]!("progress");
  observerListeners[0]!("progress");
  vi.advanceTimersByTime(100);
  expect(onChange).toHaveBeenCalledTimes(4);
  rates.dispose();
});

it("独立追问子会话随注册表上线订阅、下线退订，runState 变化立即通知", async () => {
  const { rates, holder, agentListeners } = makeChatRates();
  const onChange = vi.fn();
  rates.onChange = onChange;
  const childOff = vi.fn();
  type ChildSubscribe = NonNullable<NonNullable<OmpAgentRef["session"]>["subscribe"]>;
  const childSubscribe = vi.fn<ChildSubscribe>().mockReturnValue(childOff);
  const child = workerRef("child", 3, {
    session: { isStreaming: true, messages: [], subscribe: childSubscribe },
  });

  agentListeners[0]!({ type: "added", ref: child });
  expect(childSubscribe).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  expect(onChange).toHaveBeenCalledTimes(1);

  // 子会话自身的 message_update 也触发合并采样。
  const childListener = childSubscribe.mock.calls[0]![0];
  vi.useFakeTimers();
  childListener({ type: "message_update" });
  vi.advanceTimersByTime(100);
  expect(onChange).toHaveBeenCalledTimes(2);
  vi.useRealTimers();

  agentListeners[0]!({ type: "removed", ref: { ...child, status: "idle" } });
  expect(childOff).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  await Promise.resolve();
  expect(onChange).toHaveBeenCalledTimes(3);

  holder.runListeners[0]!("idle");
  await Promise.resolve();
  await Promise.resolve();
  expect(onChange).toHaveBeenCalledTimes(4);
  rates.dispose();
});

it("dispose 退订全部来源并清除待触发的 progress 定时器", () => {
  vi.useFakeTimers();
  const { rates, holder, offs, agentListeners } = makeChatRates();
  const onChange = vi.fn();
  rates.onChange = onChange;
  holder.sessionListeners[0]!({ type: "message_update" });
  rates.dispose();
  vi.advanceTimersByTime(500);
  expect(onChange).not.toHaveBeenCalled();
  expect(offs.session).toHaveBeenCalledTimes(1);
  expect(offs.run).toHaveBeenCalledTimes(1);
  expect(offs.agents).toHaveBeenCalledTimes(1);
  expect(offs.observersDispose).toHaveBeenCalledTimes(1);
  expect(agentListeners).toHaveLength(1);
});
