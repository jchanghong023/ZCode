// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebSocketConnectionCloseEvent } from "@zcode/client";
import { V4_WIRE_PROTOCOL_VERSION } from "@zcode/shared/zcode-protocol-v4";
import {
  getWebChatClientId,
  initializeChatConnection,
  observeAgentConnection,
  useAgentConnection,
  type AgentConnection,
  type ChatConnectionFactory,
} from "../../../packages/web/src/chat/useAgentConnection.js";
import { deferred, flush, renderHook } from "./harness.js";

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const originalFetch = globalThis.fetch;
let fetchSpy: ReturnType<typeof vi.fn>;

function stubFetch(): void {
  fetchSpy = vi.fn(async (_url: string, _init?: RequestInit) => ({ status: 202 }) as Response);
  globalThis.fetch = fetchSpy as unknown as typeof fetch;
}

function diagnosticBodies(): Record<string, unknown>[] {
  return fetchSpy.mock.calls.map((call) => {
    const body = JSON.parse(String(call[1]?.body)) as {
      payload: { properties: Record<string, unknown> };
    };
    return body.payload.properties;
  });
}

function fakeConnection(clientId = "client-1"): AgentConnection {
  return { agent: {}, models: {}, mentions: {}, clientId } as unknown as AgentConnection;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  stubFetch();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  globalThis.fetch = originalFetch;
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("getWebChatClientId", () => {
  it("复用已保存标识，缺失时生成 UUID 并持久化", () => {
    localStorage.setItem("zcode-web-chat-client", "saved-client");
    expect(getWebChatClientId()).toBe("saved-client");

    localStorage.removeItem("zcode-web-chat-client");
    const generated = getWebChatClientId();
    expect(generated).toMatch(UUID);
    expect(localStorage.getItem("zcode-web-chat-client")).toBe(generated);
    expect(getWebChatClientId()).toBe(generated);
  });

  it("读取失败时每次返回新 UUID，写入失败时也不影响返回", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const first = getWebChatClientId();
    const second = getWebChatClientId();
    expect(first).toMatch(UUID);
    expect(second).toMatch(UUID);
    expect(second).not.toBe(first);
    vi.restoreAllMocks();

    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(getWebChatClientId()).toMatch(UUID);
    expect(localStorage.getItem("zcode-web-chat-client")).toBeNull();
  });
});

describe("initializeChatConnection 握手", () => {
  type ConnectResult = Parameters<typeof initializeChatConnection>[1];

  function result(agent: Record<string, unknown>): ConnectResult {
    return {
      agent,
      models: { model: true },
      mentions: { mention: true },
    } as unknown as ConnectResult;
  }

  it("协议相符时回送 clientHello 并组装连接对象", async () => {
    const agent = {
      helloConversationV4: vi.fn(async () => ({
        kind: "hello",
        protocolVersion: V4_WIRE_PROTOCOL_VERSION,
        capabilities: { historyFirst: true },
      })),
      initializeConversationV4: vi.fn(async () => undefined),
    };
    const input = result(agent);

    const connection = await initializeChatConnection("client-9", input);

    expect(agent.initializeConversationV4).toHaveBeenCalledWith({
      kind: "clientHello",
      protocolVersion: V4_WIRE_PROTOCOL_VERSION,
      clientId: "client-9",
    });
    expect(connection.clientId).toBe("client-9");
    expect(connection.agent).toBe(agent);
    expect(connection.models).toBe(input.models);
    expect(connection.mentions).toBe(input.mentions);
  });

  it("hello 协议版本不符或结构非法时拒绝且不发送 clientHello", async () => {
    const wrongVersion = {
      helloConversationV4: vi.fn(async () => ({
        kind: "hello",
        protocolVersion: "0",
        capabilities: {},
      })),
      initializeConversationV4: vi.fn(async () => undefined),
    };
    await expect(initializeChatConnection("c", result(wrongVersion))).rejects.toThrow();
    expect(wrongVersion.initializeConversationV4).not.toHaveBeenCalled();

    const badCapabilities = {
      helloConversationV4: vi.fn(async () => ({
        kind: "hello",
        protocolVersion: V4_WIRE_PROTOCOL_VERSION,
        capabilities: { historyFirst: true, binaryFrames: true },
      })),
      initializeConversationV4: vi.fn(async () => undefined),
    };
    await expect(initializeChatConnection("c", result(badCapabilities))).rejects.toThrow();
    expect(badCapabilities.initializeConversationV4).not.toHaveBeenCalled();
  });

  it("hello 或 initialize 失败时原样传播", async () => {
    const helloFails = {
      helloConversationV4: vi.fn(async () => {
        throw new Error("hello down");
      }),
      initializeConversationV4: vi.fn(async () => undefined),
    };
    await expect(initializeChatConnection("c", result(helloFails))).rejects.toThrow("hello down");

    const initFails = {
      helloConversationV4: vi.fn(async () => ({
        kind: "hello",
        protocolVersion: V4_WIRE_PROTOCOL_VERSION,
        capabilities: {},
      })),
      initializeConversationV4: vi.fn(async () => {
        throw new Error("init down");
      }),
    };
    await expect(initializeChatConnection("c", result(initFails))).rejects.toThrow("init down");
  });
});

describe("observeAgentConnection 连接诊断", () => {
  let clock = 1_800_000_000_000;

  function freshClock(): void {
    // 诊断在同 surface+phase 间有 10 秒节流；每例推进到新窗口。
    vi.useFakeTimers();
    clock += 60_000;
    vi.setSystemTime(clock);
  }

  it("就绪前关闭 4003 记 denied、其它关闭码记 failed，并转发关闭事件", async () => {
    freshClock();
    const pending = deferred<AgentConnection>();
    let capturedOnClose: ((event: WebSocketConnectionCloseEvent) => void) | undefined;
    const connect: ChatConnectionFactory = ({ onClose }) => {
      capturedOnClose = onClose;
      return pending.promise;
    };
    const observed = observeAgentConnection("chat", undefined, connect);
    const parentClose = vi.fn();
    const attempt = observed({
      clientId: "123e4567-e89b-42d3-a456-426614174001",
      signal: new AbortController().signal,
      onClose: parentClose,
    });
    attempt.catch(() => undefined);

    act(() => capturedOnClose?.({ code: 4003, reason: "denied", wasClean: false }));
    expect(parentClose).toHaveBeenCalledWith({ code: 4003, reason: "denied", wasClean: false });
    expect(diagnosticBodies()).toEqual([
      expect.objectContaining({ phase: "initial", status: "denied", surface: "chat" }),
    ]);
    pending.resolve(fakeConnection());
    await attempt;
  });

  it("就绪后异常关闭记 close 诊断，正常关闭不报", async () => {
    freshClock();
    let capturedOnClose: (event: WebSocketConnectionCloseEvent) => void;
    const connection = fakeConnection();
    const observed = observeAgentConnection("discussion", undefined, async ({ onClose }) => {
      capturedOnClose = onClose;
      return connection;
    });
    await observed({
      clientId: "123e4567-e89b-42d3-a456-426614174777",
      signal: new AbortController().signal,
      onClose: () => undefined,
    });

    act(() => capturedOnClose({ code: 1000, reason: "", wasClean: true }));
    expect(fetchSpy).not.toHaveBeenCalled();

    act(() => capturedOnClose({ code: 1006, reason: "lost", wasClean: false }));
    expect(diagnosticBodies()).toEqual([
      expect.objectContaining({ phase: "close", status: "abnormal", closeCode: 1006 }),
    ]);
  });

  it("连接失败记 initial failed；同一观察器第二次尝试记 reconnect", async () => {
    freshClock();
    const observed = observeAgentConnection("chat", undefined, async () => {
      throw new Error("connect down");
    });
    const options = () => ({
      clientId: "123e4567-e89b-42d3-a456-426614174002",
      signal: new AbortController().signal,
      onClose: () => undefined,
    });

    await expect(observed(options())).rejects.toThrow("connect down");
    await expect(observed(options())).rejects.toThrow("connect down");
    expect(diagnosticBodies()).toEqual([
      expect.objectContaining({ phase: "initial", status: "failed" }),
      expect.objectContaining({ phase: "reconnect", status: "failed" }),
    ]);
  });

  it("信号已中止时关闭与失败都不上报诊断", async () => {
    freshClock();
    const observed = observeAgentConnection("chat", undefined, async () => {
      throw new Error("aborted failure");
    });
    const controller = new AbortController();
    controller.abort();
    await expect(
      observed({
        clientId: "123e4567-e89b-42d3-a456-426614174003",
        signal: controller.signal,
        onClose: () => undefined,
      }),
    ).rejects.toThrow("aborted failure");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("useAgentConnection 重连状态机", () => {
  interface Attempt {
    signal: AbortSignal;
    onClose: (event: { code: number; reason: string; wasClean: boolean }) => void;
    result: ReturnType<typeof deferred<AgentConnection>>;
  }

  function controllableFactory() {
    const attempts: Attempt[] = [];
    const factory: ChatConnectionFactory = ({ signal, onClose }) => {
      const result = deferred<AgentConnection>();
      attempts.push({ signal, onClose, result });
      return result.promise;
    };
    return { factory, attempts };
  }

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it("无工厂时为未配置状态且不发连接", async () => {
    const view = renderHook(
      (p: { connect: ChatConnectionFactory | null; clientId: string }) =>
        useAgentConnection(p.connect, p.clientId),
      { connect: null, clientId: "fixed-client" },
    );
    expect(view.result.status).toBe("unconfigured");
    expect(view.result.connection).toBeNull();
    expect(view.result.clientId).toBe("fixed-client");
    view.unmount();
  });

  it("连接成功经历 connecting→connected，关闭后以 500ms 起重新连接并重置退避", async () => {
    vi.useFakeTimers();
    const { factory, attempts } = controllableFactory();
    const view = renderHook(
      (p: { connect: ChatConnectionFactory }) => useAgentConnection(p.connect, "client-x"),
      { connect: factory },
    );
    expect(view.result.status).toBe("connecting");
    expect(attempts).toHaveLength(1);

    const first = fakeConnection("client-x");
    await act(async () => attempts[0]!.result.resolve(first));
    expect(view.result.status).toBe("connected");
    expect(view.result.connection).toBe(first);

    // 两次失败把退避推高后由人工重连恢复的语义已在下方覆盖；此处验证就绪后关闭的即时退避起点。
    await act(async () => attempts[0]!.onClose({ code: 1006, reason: "lost", wasClean: false }));
    expect(view.result.status).toBe("reconnecting");
    expect(view.result.connection).toBeNull();
    expect(attempts[0]!.signal.aborted).toBe(true);
    expect(attempts).toHaveLength(1);

    await advance(499);
    expect(attempts).toHaveLength(1);
    await advance(1);
    expect(attempts).toHaveLength(2);

    const second = fakeConnection("client-x");
    await act(async () => attempts[1]!.result.resolve(second));
    expect(view.result.status).toBe("connected");
    expect(view.result.connection).toBe(second);
    view.unmount();
    expect(attempts[1]!.signal.aborted).toBe(true);
  });

  it("连续失败按 0.5/1/2/4/8 秒退避，耗尽后离线且不再重试", async () => {
    vi.useFakeTimers();
    const factory = vi.fn<ChatConnectionFactory>(async () => {
      throw new Error("down");
    });
    const view = renderHook(
      (p: { connect: ChatConnectionFactory }) => useAgentConnection(p.connect, "client-x"),
      { connect: factory },
    );
    await flush();
    expect(factory).toHaveBeenCalledTimes(1);
    expect(view.result.status).toBe("reconnecting");

    for (const delay of [500, 1000, 2000, 4000, 8000]) {
      await advance(delay - 1);
      const before = factory.mock.calls.length;
      await advance(1);
      expect(factory).toHaveBeenCalledTimes(before + 1);
      await flush();
    }
    expect(view.result.status).toBe("offline");
    const calls = factory.mock.calls.length;
    await advance(60_000);
    expect(factory).toHaveBeenCalledTimes(calls);
    view.unmount();
  });

  it("未就绪连接被关闭后迟到的成功结果被忽略", async () => {
    vi.useFakeTimers();
    const { factory, attempts } = controllableFactory();
    const view = renderHook(
      (p: { connect: ChatConnectionFactory }) => useAgentConnection(p.connect, "client-x"),
      { connect: factory },
    );

    await act(async () => attempts[0]!.onClose({ code: 1006, reason: "lost", wasClean: false }));
    await advance(500);
    expect(attempts).toHaveLength(2);

    const fresh = fakeConnection("client-x");
    await act(async () => attempts[1]!.result.resolve(fresh));
    expect(view.result.connection).toBe(fresh);

    await act(async () => attempts[0]!.result.resolve(fakeConnection("stale")));
    expect(view.result.connection).toBe(fresh);
    expect(view.result.status).toBe("connected");
    view.unmount();
  });

  it("人工 reconnect 重建连接；离线后人工 reconnect 亦可恢复", async () => {
    vi.useFakeTimers();
    let failing = false;
    const factory = vi.fn<ChatConnectionFactory>(async ({ clientId }) => {
      if (failing) throw new Error("down");
      return fakeConnection(clientId);
    });
    const view = renderHook(
      (p: { connect: ChatConnectionFactory }) => useAgentConnection(p.connect, "client-x"),
      { connect: factory },
    );
    await flush();
    expect(view.result.status).toBe("connected");
    expect(factory).toHaveBeenCalledTimes(1);

    act(() => view.result.reconnect());
    expect(view.result.status).toBe("reconnecting");
    await flush();
    expect(factory).toHaveBeenCalledTimes(2);
    expect(view.result.status).toBe("connected");

    failing = true;
    await act(async () => view.result.reconnect());
    await flush();
    for (const delay of [500, 1000, 2000, 4000, 8000]) {
      await advance(delay);
      await flush();
    }
    expect(view.result.status).toBe("offline");

    failing = false;
    act(() => view.result.reconnect());
    await flush();
    expect(view.result.status).toBe("connected");
    view.unmount();
  });

  it("卸载清除待定重试并中止在途连接", async () => {
    vi.useFakeTimers();
    const { factory, attempts } = controllableFactory();
    const view = renderHook(
      (p: { connect: ChatConnectionFactory }) => useAgentConnection(p.connect, "client-x"),
      { connect: factory },
    );
    await act(async () => attempts[0]!.result.reject(new Error("down")));
    expect(view.result.status).toBe("reconnecting");

    view.unmount();
    expect(attempts[0]!.signal.aborted).toBe(true);
    await advance(60_000);
    expect(attempts).toHaveLength(1);
  });

  it("工厂身份变化中止旧尝试并改用新工厂", async () => {
    vi.useFakeTimers();
    const first = controllableFactory();
    const second = controllableFactory();
    const view = renderHook(
      (p: { connect: ChatConnectionFactory }) => useAgentConnection(p.connect, "client-x"),
      { connect: first.factory },
    );
    view.rerender({ connect: second.factory });
    expect(first.attempts[0]!.signal.aborted).toBe(true);
    expect(second.attempts).toHaveLength(1);

    const connection = fakeConnection("client-x");
    await act(async () => second.attempts[0]!.result.resolve(connection));
    expect(view.result.connection).toBe(connection);
    view.unmount();
  });

  it("默认客户端标识来自持久化存储且跨重渲染稳定", async () => {
    localStorage.setItem("zcode-web-chat-client", "persisted-id");
    const { factory, attempts } = controllableFactory();
    const view = renderHook(
      (p: { connect: ChatConnectionFactory }) => useAgentConnection(p.connect),
      { connect: factory },
    );
    expect(view.result.clientId).toBe("persisted-id");
    view.rerender({ connect: factory });
    expect(view.result.clientId).toBe("persisted-id");
    expect(attempts).toHaveLength(1);
    view.unmount();
  });
});
