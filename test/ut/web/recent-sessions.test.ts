// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecentChatDirectory, RecentChatSession } from "@zcode/client/agent";
import {
  useRecentSessionFilter,
  useUnreadSessions,
  useRecentSessions,
} from "../../../packages/web/src/chat/useRecentSessions.js";
import type { AgentConnection } from "../../../packages/web/src/chat/useAgentConnection.js";
import { deferred, flush, renderHook } from "./harness.js";

const TWO_HOURS = 2 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

function session(id: string, lastActivityAt: number): RecentChatSession {
  return {
    sessionId: id,
    workspacePath: `/project-${id}`,
    workspaceIdentity: `project:${id}`,
    title: `会话 ${id}`,
    lastActivityAt,
    running: false,
  };
}

function group(...sessions: RecentChatSession[]): RecentChatDirectory {
  const [first, ...rest] = sessions;
  return { sessions: [first!, ...rest] };
}

function fakeConnection(agent: Record<string, unknown>): AgentConnection {
  return { agent, clientId: "client-1" } as unknown as AgentConnection;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("useRecentSessionFilter 最近两小时筛选", () => {
  it("开关关闭或列表不可见时原样透传列表", () => {
    const list = [group(session("old", NOW - TWO_HOURS - 1))];
    const view = renderHook((p: { visible: boolean }) => useRecentSessionFilter(list, p.visible), {
      visible: true,
    });
    expect(view.result.groups).toBe(list);
    expect(view.result.enabled).toBe(false);
    view.unmount();
  });

  it("只恢复开关不恢复旧窗口：恰在两小时前的一毫秒仍在范围内", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    localStorage.setItem("zcode.chat.recentOnly", "true");
    const boundary = session("boundary", NOW - TWO_HOURS);
    const inside = session("inside", NOW - 1000);
    const outside = session("outside", NOW - TWO_HOURS - 1);
    const list = [group(outside, boundary), group(inside)];
    const deadGroup = group(session("dead", NOW - TWO_HOURS - 5));

    const view = renderHook(
      (p: { list: RecentChatDirectory[]; visible: boolean }) =>
        useRecentSessionFilter(p.list, p.visible),
      { list: [deadGroup, ...list], visible: true },
    );

    expect(view.result.enabled).toBe(true);
    expect(view.result.groups).toHaveLength(2);
    expect(view.result.groups[0]!.sessions).toEqual([boundary]);
    expect(view.result.groups[1]!.sessions).toEqual([inside]);
    // 标签页隐藏时即使其它会话存在，也需可见才过滤。
    view.rerender({ list: view.result.groups, visible: false });
    expect(view.result.enabled).toBe(true);
    view.unmount();
  });

  it("隐藏面板恢复可见后恢复过滤且会话对象不被改写", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    localStorage.setItem("zcode.chat.recentOnly", "true");
    const old = session("old", NOW - TWO_HOURS - 1);
    const fresh = session("fresh", NOW - 10);
    const list = [group(old, fresh)];
    const view = renderHook((p: { visible: boolean }) => useRecentSessionFilter(list, p.visible), {
      visible: false,
    });
    expect(view.result.groups).toBe(list);

    view.rerender({ visible: true });
    expect(view.result.groups).toEqual([group(fresh)]);
    expect(list[0]!.sessions).toEqual([old, fresh]);
    view.unmount();
  });

  it("最早会话到期时自动刷新使恰好逾龄的会话移出，无匹配会话则不排程", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    localStorage.setItem("zcode.chat.recentOnly", "true");
    const expiring = session("expiring", NOW - TWO_HOURS + 5_000);
    const list = [group(expiring)];
    const view = renderHook((p: { visible: boolean }) => useRecentSessionFilter(list, p.visible), {
      visible: true,
    });
    expect(view.result.groups).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_999);
    });
    expect(view.result.groups).toHaveLength(1);

    // 到期点为 lastActivityAt + 两小时 + 1ms，此刻仍在范围内，下一毫秒移出。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(view.result.groups).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(view.result.groups).toEqual([]);
    view.unmount();
  });

  it("页面隐藏期间不排程，重新可见时按当前时刻立即校正", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    localStorage.setItem("zcode.chat.recentOnly", "true");
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    const expiring = session("expiring", NOW - TWO_HOURS + 1_000);
    const list = [group(expiring)];
    const view = renderHook((p: { visible: boolean }) => useRecentSessionFilter(list, p.visible), {
      visible: true,
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(view.result.groups).toHaveLength(1);

    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(view.result.groups).toEqual([]);
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    view.unmount();
  });

  it("切换开关写回存储，后续启动恢复且开关在存储写入失败时仍生效于本页", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const old = session("old", NOW - TWO_HOURS - 1);
    const list = [group(old)];
    const view = renderHook((p: { visible: boolean }) => useRecentSessionFilter(list, p.visible), {
      visible: true,
    });
    expect(view.result.enabled).toBe(false);
    act(() => view.result.toggle());
    expect(view.result.enabled).toBe(true);
    expect(view.result.groups).toEqual([]);
    expect(localStorage.getItem("zcode.chat.recentOnly")).toBe("true");

    act(() => view.result.toggle());
    expect(view.result.enabled).toBe(false);
    expect(localStorage.getItem("zcode.chat.recentOnly")).toBe("false");
    expect(view.result.groups).toBe(list);
    view.unmount();

    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    const second = renderHook(
      (p: { visible: boolean }) => useRecentSessionFilter(list, p.visible),
      { visible: true },
    );
    act(() => second.result.toggle());
    expect(second.result.enabled).toBe(true);
    expect(second.result.groups).toEqual([]);
    second.unmount();
  });

  it("读取存储开关失败默认关闭", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const list = [group(session("a", NOW))];
    const view = renderHook((p: { visible: boolean }) => useRecentSessionFilter(list, p.visible), {
      visible: true,
    });
    expect(view.result.enabled).toBe(false);
    expect(view.result.groups).toBe(list);
    view.unmount();
  });
});

describe("useUnreadSessions 未读跟踪", () => {
  function unreadHarness() {
    let listener: ((change: { completedSessionId: string } | void) => void) | undefined;
    const dispose = vi.fn();
    const subscribe = vi.fn(() => (callback: typeof listener) => {
      listener = callback;
      return { dispose };
    });
    const connection = fakeConnection({ onDynamicRecentChatSessionsChanged: subscribe });
    const invalidate = vi.fn();
    const view = renderHook(
      (p: {
        connection: AgentConnection | null;
        selectedId: string | undefined;
        invalidate: () => void;
      }) => useUnreadSessions(p.connection, p.selectedId, p.invalidate),
      { connection, selectedId: "selected" as string | undefined, invalidate },
    );
    return {
      view,
      connection,
      invalidate,
      subscribe,
      dispose,
      emit: (change: { completedSessionId: string } | void) => {
        act(() => listener?.(change));
      },
    };
  }

  it("无连接时不订阅", () => {
    const subscribe = vi.fn(() => () => ({ dispose: vi.fn() }));
    const view = renderHook(
      (p: { connection: AgentConnection | null }) =>
        useUnreadSessions(p.connection, "s", () => undefined),
      { connection: null },
    );
    expect(view.result.size).toBe(0);
    expect(subscribe).not.toHaveBeenCalled();
    view.unmount();
  });

  it("其它会话完成记未读、当前选中会话不记、每次变更都失效列表且不改写旧集合", () => {
    const harness = unreadHarness();
    harness.emit({ completedSessionId: "other" });
    const first = harness.view.result;
    expect(first.has("other")).toBe(true);
    expect(harness.invalidate).toHaveBeenCalledTimes(1);

    harness.emit({ completedSessionId: "selected" });
    expect(harness.view.result.has("selected")).toBe(false);
    expect(harness.invalidate).toHaveBeenCalledTimes(2);

    harness.emit({ completedSessionId: "another" });
    expect(harness.view.result.has("another")).toBe(true);
    expect(first.has("another")).toBe(false);

    harness.emit(undefined);
    expect(harness.invalidate).toHaveBeenCalledTimes(4);
    expect(harness.view.result.size).toBe(2);
    harness.view.unmount();
    expect(harness.dispose).toHaveBeenCalledTimes(1);
  });

  it("切换选中会话清掉该会话未读且不重建订阅；切换回来可再次标记", () => {
    const harness = unreadHarness();
    harness.emit({ completedSessionId: "other" });
    expect(harness.subscribe).toHaveBeenCalledTimes(1);

    harness.view.rerender({
      connection: harness.connection,
      selectedId: "other",
      invalidate: harness.invalidate,
    });
    expect(harness.view.result.has("other")).toBe(false);
    expect(harness.subscribe).toHaveBeenCalledTimes(1);

    harness.emit({ completedSessionId: "other" });
    expect(harness.view.result.has("other")).toBe(false);

    harness.view.rerender({
      connection: harness.connection,
      selectedId: undefined,
      invalidate: harness.invalidate,
    });
    harness.emit({ completedSessionId: "other" });
    expect(harness.view.result.has("other")).toBe(true);
    harness.view.unmount();
  });

  it("更换连接或 invalidate 身份时退订旧订阅并订阅新连接", () => {
    const harness = unreadHarness();
    const nextSubscribe = vi.fn(() => (_callback: unknown) => ({ dispose: vi.fn() }));
    const next = fakeConnection({ onDynamicRecentChatSessionsChanged: nextSubscribe });

    harness.view.rerender({
      connection: next,
      selectedId: "selected",
      invalidate: harness.invalidate,
    });
    expect(harness.dispose).toHaveBeenCalledTimes(1);
    expect(nextSubscribe).toHaveBeenCalledTimes(1);

    const otherInvalidate = vi.fn();
    harness.view.rerender({
      connection: next,
      selectedId: "selected",
      invalidate: otherInvalidate,
    });
    expect(nextSubscribe).toHaveBeenCalledTimes(2);
    harness.view.unmount();
  });
});

describe("useRecentSessions 列表读取", () => {
  it("无连接保持加载态，连接后成功进入就绪并展示运行标记", async () => {
    const list = [group(session("a", NOW))];
    const agent = { listRecentChatSessions: vi.fn(async () => list) };
    const connection = fakeConnection(agent);
    const view = renderHook(
      (p: { connection: AgentConnection | null }) => useRecentSessions(p.connection),
      { connection: null as AgentConnection | null },
    );
    expect(view.result.status).toBe("loading");
    expect(view.result.showRunning).toBe(false);
    expect(agent.listRecentChatSessions).not.toHaveBeenCalled();

    view.rerender({ connection });
    await flush();
    expect(view.result.list).toBe(list);
    expect(view.result.status).toBe("ready");
    expect(view.result.showRunning).toBe(true);
    view.unmount();
  });

  it("失败进入错误态，invalidate 重读成功，读取中保留在途旧列表", async () => {
    const first = deferred<RecentChatDirectory[]>();
    const list = [group(session("a", NOW))];
    let call = 0;
    const agent = {
      listRecentChatSessions: vi.fn(() => {
        call += 1;
        if (call === 1) return Promise.reject(new Error("down"));
        if (call === 2) return first.promise;
        return Promise.resolve(list);
      }),
    };
    const connection = fakeConnection(agent);
    const view = renderHook(
      (p: { connection: AgentConnection | null }) => useRecentSessions(p.connection),
      { connection },
    );
    await flush();
    expect(view.result.status).toBe("error");
    expect(view.result.list).toEqual([]);
    expect(view.result.showRunning).toBe(false);

    act(() => view.result.invalidate());
    await flush();
    expect(view.result.status).toBe("error");
    first.resolve(list);
    await flush();
    expect(view.result.status).toBe("ready");
    expect(view.result.list).toBe(list);

    act(() => view.result.invalidate());
    // 刷新进行中旧快照仍可读，运行标记依赖当前连接与就绪状态。
    expect(view.result.list).toBe(list);
    await flush();
    expect(agent.listRecentChatSessions).toHaveBeenCalledTimes(3);
    view.unmount();
  });

  it("连接切换后旧连接迟到结果与失败不污染新连接状态", async () => {
    const stale = deferred<RecentChatDirectory[]>();
    const freshList = [group(session("fresh", NOW))];
    const staleAgent = { listRecentChatSessions: vi.fn(() => stale.promise) };
    const freshAgent = { listRecentChatSessions: vi.fn(async () => freshList) };
    const view = renderHook(
      (p: { connection: AgentConnection | null }) => useRecentSessions(p.connection),
      { connection: fakeConnection(staleAgent) },
    );
    view.rerender({ connection: fakeConnection(freshAgent) });
    await flush();
    expect(view.result.list).toBe(freshList);
    expect(view.result.status).toBe("ready");

    stale.reject(new Error("too late"));
    await flush();
    expect(view.result.status).toBe("ready");
    expect(view.result.list).toBe(freshList);
    view.unmount();
  });

  it("窗口聚焦触发重读，卸载后监听移除且 invalidate 身份稳定", async () => {
    const list = [group(session("a", NOW))];
    const agent = { listRecentChatSessions: vi.fn(async () => list) };
    const view = renderHook(
      (p: { connection: AgentConnection | null }) => useRecentSessions(p.connection),
      { connection: fakeConnection(agent) },
    );
    await flush();
    const invalidate = view.result.invalidate;
    expect(agent.listRecentChatSessions).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await flush();
    expect(agent.listRecentChatSessions).toHaveBeenCalledTimes(2);
    expect(view.result.invalidate).toBe(invalidate);

    view.unmount();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await flush();
    expect(agent.listRecentChatSessions).toHaveBeenCalledTimes(2);
  });
});
