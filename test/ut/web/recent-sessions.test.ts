// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { RecentChatDirectory, RecentChatSession } from "@zcode/client/aireq";
import {
  useUnreadSessions,
  useRecentSessions,
} from "../../../packages/web/src/chat/useRecentSessions.js";
import type { AgentConnection } from "../../../packages/web/src/chat/useAgentConnection.js";
import { deferred, flush, renderHook } from "./harness.js";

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

describe("useUnreadSessions 未读跟踪", () => {
  function unreadHarness() {
    let listener: ((change: { completedSessionId: string } | void) => void) | undefined;
    const dispose = vi.fn();
    const subscribe = vi.fn(() => (callback: typeof listener) => {
      listener = callback;
      return { dispose };
    });
    const connection = fakeConnection({ onDynamicFreeDiscussionChanged: subscribe });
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
    const next = fakeConnection({ onDynamicFreeDiscussionChanged: nextSubscribe });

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
