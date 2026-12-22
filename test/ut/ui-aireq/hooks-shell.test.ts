// @vitest-environment jsdom
import { act, createElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { AIReqDataSourceProvider } from "../../../packages/ui/src/aireq/data-source.js";
import { useAIReqNavigationActions } from "../../../packages/ui/src/aireq/shell/useAIReqNavigationActions.js";
import { useOnlinePresence } from "../../../packages/ui/src/aireq/shell/useOnlinePresence.js";
import { useRecentDiscussions } from "../../../packages/ui/src/aireq/shell/useRecentDiscussions.js";
import { flush, makeSource, makeView, renderCapture } from "./helpers.js";
import type {
  AIReqMainView,
  AIReqSelection,
  AIReqWorkflowView,
} from "../../../packages/ui/src/aireq/contract.js";
import type {
  AIReqPresenceSnapshot,
  AIReqRecentDiscussion,
} from "../../../packages/services/src/aireq/index.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useAIReqNavigationActions", () => {
  function setup(opts: {
    mainView: AIReqMainView;
    selection: AIReqSelection;
    view?: AIReqWorkflowView;
  }) {
    const select = vi.fn();
    const navigationRef = { current: { mainView: opts.mainView } };
    const selectionRef = { current: opts.selection };
    const viewRef = { current: opts.view };
    const captured = renderCapture(() =>
      useAIReqNavigationActions({ navigationRef, selectionRef, viewRef, select }),
    );
    return { select, captured, navigationRef, selectionRef, viewRef };
  }

  it("setMainView no-ops on the current view and scopes roles/allowlist to no project", () => {
    const { select, captured } = setup({
      mainView: "proposals",
      selection: { projectId: "p1", releaseId: "r1", irId: "IR1" },
    });
    captured.box.current!.setMainView("proposals");
    expect(select).not.toHaveBeenCalled();
    captured.box.current!.setMainView("roles");
    expect(select).toHaveBeenCalledWith(
      { projectId: undefined, releaseId: undefined },
      true,
      "roles",
    );
    captured.box.current!.setMainView("allowlist");
    expect(select.mock.calls.at(-1)).toEqual([
      { projectId: undefined, releaseId: undefined },
      true,
      "allowlist",
    ]);
    captured.unmount();
  });

  it("projectProgress drops the release, other views keep current scope", () => {
    const { select, captured } = setup({
      mainView: "chat",
      selection: { projectId: "p1", releaseId: "r1" },
    });
    captured.box.current!.setMainView("projectProgress");
    expect(select.mock.calls.at(-1)).toEqual([
      { projectId: "p1", releaseId: undefined },
      true,
      "projectProgress",
    ]);
    captured.box.current!.setMainView("freeDiscussion");
    expect(select.mock.calls.at(-1)).toEqual([
      { projectId: "p1", releaseId: "r1" },
      true,
      "freeDiscussion",
    ]);
    captured.unmount();
  });

  it("openProject validates project and release against the current view", () => {
    const view = makeView();
    const { select, captured } = setup({ mainView: "projectProgress", selection: {}, view });
    expect(captured.box.current!.openProject("ghost")).toBeUndefined();
    expect(captured.box.current!.openProject("project-a", "ghost-release")).toBeUndefined();
    expect(select).not.toHaveBeenCalled();
    expect(captured.box.current!.openProject("project-a", "release-1")).toBe(true);
    expect(select.mock.calls.at(-1)).toEqual([
      { projectId: "project-a", releaseId: "release-1" },
      true,
      "proposals",
    ]);
    expect(captured.box.current!.openProject("project-a")).toBe(true);
    expect(select.mock.calls.at(-1)).toEqual([
      { projectId: "project-a", releaseId: undefined },
      true,
      "proposals",
    ]);
    captured.unmount();
  });

  it("openProject without a loaded view never selects", () => {
    const { select, captured } = setup({ mainView: "proposals", selection: {} });
    expect(captured.box.current!.openProject("project-a")).toBeUndefined();
    expect(select).not.toHaveBeenCalled();
    captured.unmount();
  });

  it("switchProject leaves chat for proposals but keeps other views, and no-ops when unchanged", () => {
    const fromChat = setup({ mainView: "chat", selection: { projectId: "p1", irId: "IR1" } });
    fromChat.captured.box.current!.switchProject("p2");
    expect(fromChat.select).toHaveBeenCalledWith({ projectId: "p2" }, true, "proposals");
    fromChat.captured.box.current!.switchProject("p1");
    expect(fromChat.select).toHaveBeenCalledTimes(1);
    fromChat.captured.unmount();

    const fromOverview = setup({ mainView: "projectProgress", selection: { projectId: "p1" } });
    fromOverview.captured.box.current!.switchProject("p9");
    expect(fromOverview.select).toHaveBeenCalledWith({ projectId: "p9" }, true, "projectProgress");
    fromOverview.captured.unmount();
  });
});

const snapshot = (revision: number): AIReqPresenceSnapshot => ({
  revision,
  rows: [{ employeeId: "s12345678", ip: "10.0.0.1" }] as AIReqPresenceSnapshot["rows"],
});

describe("useOnlinePresence", () => {
  function setup(presence: ReturnType<typeof makePresence> | undefined) {
    const source = makeSource();
    if (presence) {
      Object.assign(source, { presence });
    }
    const wrapper = (children: ReactNode): ReactElement =>
      createElement(AIReqDataSourceProvider, { source, children });
    return renderCapture(() => useOnlinePresence(), wrapper);
  }

  function makePresence(read: () => Promise<AIReqPresenceSnapshot>) {
    let listener: ((s: AIReqPresenceSnapshot) => void) | undefined;
    const subscribe = vi.fn((fn: (s: AIReqPresenceSnapshot) => void) => {
      listener = fn;
      return () => {
        listener = undefined;
      };
    });
    return {
      read: vi.fn(read),
      subscribe,
      push: (s: AIReqPresenceSnapshot) => listener?.(s),
      hasListener: () => listener !== undefined,
    };
  }

  it("without a presence port reports error immediately", async () => {
    const captured = setup(undefined);
    await flush();
    expect(captured.box.current).toEqual({ error: true });
    captured.unmount();
  });

  it("loads, accepts newer revisions, ignores older ones, and de-dupes equal revision", async () => {
    vi.useFakeTimers();
    const presence = makePresence(async () => snapshot(2));
    const captured = setup(presence);
    await flush();
    expect(captured.box.current).toMatchObject({ error: false, snapshot: { revision: 2 } });
    const stableSnapshot = captured.box.current?.snapshot;
    act(() => presence.push(snapshot(2)));
    expect(captured.box.current?.snapshot).toBe(stableSnapshot);
    act(() => presence.push(snapshot(1)));
    expect(captured.box.current?.snapshot).toBe(stableSnapshot);
    act(() => presence.push(snapshot(3)));
    expect(captured.box.current).toMatchObject({ snapshot: { revision: 3 }, error: false });
    captured.unmount();
  });

  it("initial read failure reports error; a pushed snapshot recovers it", async () => {
    const presence = makePresence(async () => {
      throw new Error("down");
    });
    const captured = setup(presence);
    await flush();
    expect(captured.box.current).toMatchObject({ error: true });
    expect(captured.box.current?.snapshot).toBeUndefined();
    act(() => presence.push(snapshot(1)));
    await flush();
    expect(captured.box.current).toMatchObject({ error: false, snapshot: { revision: 1 } });
    captured.unmount();
  });

  it("interval refresh failure drops the snapshot and unmount unsubscribes", async () => {
    vi.useFakeTimers();
    let fail = false;
    const presence = makePresence(async () => {
      if (fail) throw new Error("down");
      return snapshot(1);
    });
    const captured = setup(presence);
    await flush();
    expect(captured.box.current?.snapshot?.revision).toBe(1);
    fail = true;
    await vi.advanceTimersByTimeAsync(15_000);
    await flush();
    expect(captured.box.current).toMatchObject({ error: true });
    expect(captured.box.current?.snapshot).toBeUndefined();
    captured.unmount();
    expect(presence.hasListener()).toBe(false);
    const reads = presence.read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(presence.read.mock.calls.length).toBe(reads);
  });
});

describe("useRecentDiscussions", () => {
  const entry = {
    projectId: "project-a",
    irId: "IR001",
    releaseId: "release-1",
    phase: "requirements" as const,
    projectName: "项目A",
    title: "导出记录",
    lastActivityAt: 1,
    running: false,
    participated: true,
  };

  function setup(list: () => Promise<AIReqRecentDiscussion[]>) {
    const source = makeSource();
    vi.mocked(source.listRecentDiscussions).mockImplementation(list);
    const wrapper = (children: ReactNode): ReactElement =>
      createElement(AIReqDataSourceProvider, { source, children });
    return renderCapture(() => useRecentDiscussions(), wrapper);
  }

  it("stays idle while closed, loads on open, and refreshes every four seconds", async () => {
    vi.useFakeTimers();
    const list = vi.fn(async () => [entry]);
    const captured = setup(list);
    expect(captured.box.current!.open).toBe(false);
    expect(list).not.toHaveBeenCalled();
    act(() => captured.box.current!.onOpenChange(true));
    await flush();
    expect(list).toHaveBeenCalledTimes(1);
    expect(captured.box.current!.list).toMatchObject({ state: "ready", entries: [entry] });
    await vi.advanceTimersByTimeAsync(4_000);
    await flush();
    expect(list).toHaveBeenCalledTimes(2);
    act(() => captured.box.current!.onOpenChange(false));
    await flush();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(list).toHaveBeenCalledTimes(2);
    captured.unmount();
  });

  it("failure keeps ready entries marked failed; retry reloads immediately", async () => {
    vi.useFakeTimers();
    const list = vi.fn(async () => [entry]).mockRejectedValueOnce(new Error("down"));
    // first call succeeds via initial impl? mockRejectedValueOnce applies to first call:
    // reorder: make first succeed, second fail, then succeed again
    list.mockReset();
    list
      .mockResolvedValueOnce([entry])
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue([entry]);
    const captured = setup(list);
    act(() => captured.box.current!.onOpenChange(true));
    await flush();
    expect(captured.box.current!.list.state).toBe("ready");
    await vi.advanceTimersByTimeAsync(4_000);
    await flush();
    expect(captured.box.current!.list).toMatchObject({
      state: "ready",
      entries: [entry],
      refresh: "failed",
    });
    act(() => captured.box.current!.retry());
    expect(captured.box.current!.list).toMatchObject({ refresh: "retrying" });
    await flush();
    expect(captured.box.current!.list).toMatchObject({ state: "ready" });
    expect(captured.box.current!.list).not.toHaveProperty("refresh");
    act(() => captured.box.current!.retry()); // no-op when healthy
    await flush();
    expect(list).toHaveBeenCalledTimes(3);
    captured.unmount();
  });

  it("initial failure is an error state; retry marks retrying and recovers", async () => {
    vi.useFakeTimers();
    const list = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue([entry]);
    const captured = setup(list as never);
    act(() => captured.box.current!.onOpenChange(true));
    await flush();
    expect(captured.box.current!.list).toMatchObject({ state: "error" });
    act(() => captured.box.current!.retry());
    expect(captured.box.current!.list).toMatchObject({ state: "error", retrying: true });
    await flush();
    expect(captured.box.current!.list).toMatchObject({ state: "ready", entries: [entry] });
    captured.unmount();
  });

  it("reopening resets to loading before the fetch resolves", async () => {
    vi.useFakeTimers();
    const gate = Promise.withResolvers<(typeof entry)[]>();
    const list = vi.fn(async () => [entry]).mockReturnValueOnce(gate.promise) as never;
    const captured = setup(list as never);
    act(() => captured.box.current!.onOpenChange(true));
    expect(captured.box.current!.list).toMatchObject({ state: "loading" });
    gate.resolve([entry]);
    await flush();
    expect(captured.box.current!.list.state).toBe("ready");
    act(() => captured.box.current!.onOpenChange(false));
    act(() => captured.box.current!.onOpenChange(true));
    expect(captured.box.current!.list).toMatchObject({ state: "loading" });
    await flush();
    expect(captured.box.current!.list.state).toBe("ready");
    captured.unmount();
  });
});
