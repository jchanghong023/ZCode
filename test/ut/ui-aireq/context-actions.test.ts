// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "bun:test";
import { AIReqProvider, useAIReq } from "../../../packages/ui/src/aireq/AIReqContext.js";
import { AIReqDataSourceProvider } from "../../../packages/ui/src/aireq/data-source.js";
import { setEmployeeId } from "../../../packages/ui/src/aireq/identity.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { flush, makeRequirement, makeSource, makeView, renderCapture } from "./helpers.js";
import type { AIReqContextValue } from "../../../packages/ui/src/aireq/context-types.js";

beforeEach(() => {
  try {
    setEmployeeId("s12345678");
  } catch {
    // already initialized in this file's module registry
  }
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup(source: ReturnType<typeof makeSource>) {
  const wrapper = (children: ReactNode) =>
    createElement(
      ZCodeIntlProvider,
      null,
      createElement(AIReqDataSourceProvider, {
        source,
        children: createElement(AIReqProvider, null, children),
      }),
    );
  return renderCapture<AIReqContextValue>(() => useAIReq()!, wrapper);
}

async function ready(captured: ReturnType<typeof setup>) {
  await flush();
  expect(captured.box.current!.selectionReady).toBe(true);
  return captured.box.current!;
}

const receipt = (status: "completed" | "failed", error?: string) => ({
  projectId: "project-a",
  irId: "IR001",
  receipt: {
    id: "op1",
    type: "confirmDocumentVersion",
    status,
    startedAt: "2026-01-01T00:00:00Z",
    revision: 2,
    ...(error ? { error } : {}),
  },
});

describe("navigation guard", () => {
  it("navigate runs immediately without a guard and defers to the guard when set", async () => {
    const captured = setup(makeSource());
    const ai = await ready(captured);
    const action = vi.fn();
    ai.navigate(action);
    expect(action).toHaveBeenCalledTimes(1);

    let deferred: (() => void) | undefined;
    ai.setNavigationGuard((run) => {
      deferred = run;
    });
    action.mockClear();
    ai.navigate(action);
    expect(action).not.toHaveBeenCalled();
    act(() => deferred?.());
    expect(action).toHaveBeenCalledTimes(1);

    ai.setNavigationGuard(null);
    ai.navigate(action);
    expect(action).toHaveBeenCalledTimes(2);
    captured.unmount();
  });

  it("updateProposalQuery only applies on the proposals page without settings open", async () => {
    const captured = setup(makeSource());
    const ai = await ready(captured);
    // still on overview: ignored
    act(() => ai.updateProposalQuery((q) => ({ ...q, query: "ignored" })));
    expect(captured.box.current!.proposalQuery.query).toBe("");
    ai.setMainView("proposals");
    await flush();
    act(() =>
      ai.updateProposalQuery((q) => ({ ...q, query: "导出", filters: { process: ["开发"] } })),
    );
    expect(captured.box.current!.proposalQuery).toEqual({
      query: "导出",
      filters: { process: ["开发"] },
    });
    // opening settings blocks further query edits
    captured.box.current!.openSettings();
    await flush();
    expect(captured.box.current!.settingsOpen).toBe(true);
    act(() => ai.updateProposalQuery(() => ({ query: "nope", filters: {} })));
    expect(captured.box.current!.proposalQuery.query).toBe("导出");
    captured.unmount();
  });
});

it("切换项目清空列表筛选，浏览器前进或后退只恢复对应项目页的筛选", async () => {
  const projectA = makeView().projects[0]!;
  const projectB = { ...projectA, id: "project-b", name: "项目 B" };
  const source = makeSource(makeView({ projects: [projectA, projectB] }));
  const captured = setup(source);
  onTestFinished(captured.unmount);
  const ai = await ready(captured);
  const queryA = { query: "导出审批记录", filters: { process: ["开发"] } };
  const queryB = { query: "更新用户目录", filters: { process: ["测试"] } };
  act(() => ai.setMainView("proposals"));
  await flush();
  act(() => ai.updateProposalQuery(() => queryA));
  expect(captured.box.current!.proposalQuery).toEqual(queryA);

  act(() => ai.switchProject(projectB.id));
  await flush();
  expect(captured.box.current!.mainView).toBe("proposals");
  expect(captured.box.current!.selection.projectId).toBe(projectB.id);
  expect(captured.box.current!.proposalQuery).toEqual({ query: "", filters: {} });
  act(() => ai.updateProposalQuery(() => queryB));

  const historyListener = new window.AbortController();
  onTestFinished(() => historyListener.abort());
  const transitions = [
    [-1, projectA.id, queryA],
    [1, projectB.id, queryB],
  ] as const;
  for (const [delta, projectId, query] of transitions) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      window.addEventListener("popstate", () => resolve(), {
        once: true,
        signal: historyListener.signal,
      });
      window.history.go(delta);
      await promise;
    });
    await flush();
    expect(captured.box.current!.selection.projectId).toBe(projectId);
    expect(captured.box.current!.proposalQuery).toEqual(query);
  }
});

describe("openProject through the context", () => {
  it("applies the query and callback only for a valid target", async () => {
    const captured = setup(makeSource());
    const ai = await ready(captured);
    const onOpened = vi.fn();
    const query = { query: "导出", filters: { release: [""] } };
    act(() => ai.openProject("project-a", "release-1", query, onOpened));
    await flush();
    expect(onOpened).toHaveBeenCalledTimes(1);
    expect(captured.box.current!.selection).toMatchObject({
      projectId: "project-a",
      releaseId: "release-1",
    });
    expect(captured.box.current!.mainView).toBe("proposals");
    expect(captured.box.current!.proposalQuery).toEqual(query);

    onOpened.mockClear();
    act(() => ai.openProject("ghost", undefined, query, onOpened));
    await flush();
    expect(onOpened).not.toHaveBeenCalled();
    expect(captured.box.current!.selection.projectId).toBe("project-a");
    captured.unmount();
  });
});

describe("command settlement", () => {
  it("successful command reloads the current selection", async () => {
    const source = makeSource();
    vi.mocked(source.command).mockResolvedValue(receipt("completed") as never);
    const captured = setup(source);
    const ai = await ready(captured);
    const readsBefore = vi.mocked(source.readWorkflow).mock.calls.length;
    const result = await act(async () => {
      return captured.box.current!.command({
        type: "reviewDocuments",
        projectId: "project-a",
        irId: "IR001",
        agent: "requirements",
      } as never);
    });
    expect(result).toMatchObject({ receipt: { status: "completed" } });
    await flush();
    expect(vi.mocked(source.readWorkflow).mock.calls.length).toBeGreaterThan(readsBefore);
    expect(captured.box.current!.error).toBeUndefined();
    void ai;
    captured.unmount();
  });

  it("failed receipt reports its business message and returns undefined", async () => {
    const source = makeSource();
    vi.mocked(source.command).mockResolvedValue(
      receipt("failed", "定版版本已变化，请重新核对。") as never,
    );
    const captured = setup(source);
    await ready(captured);
    const result = await act(async () =>
      captured.box.current!.command({
        type: "reviewDocuments",
        projectId: "project-a",
        irId: "IR001",
        agent: "requirements",
      } as never),
    );
    expect(result).toBeUndefined();
    expect(captured.box.current!.error).toBe("定版版本已变化，请重新核对。");
    captured.unmount();
  });

  it("late completion for a previous selection does not navigate or error the new one", async () => {
    const source = makeSource();
    const gate = Promise.withResolvers<ReturnType<typeof receipt>>();
    vi.mocked(source.command).mockReturnValue(gate.promise as never);
    const captured = setup(source);
    await ready(captured);
    const pending = captured.box.current!.command({
      type: "reviewDocuments",
      projectId: "project-a",
      irId: "IR001",
      agent: "requirements",
    } as never);
    // user moves to the proposals list while the command is in flight
    captured.box.current!.setMainView("proposals");
    await flush();
    const readsBeforeResolve = vi.mocked(source.readWorkflow).mock.calls.length;
    gate.resolve(receipt("completed"));
    const result = await pending;
    expect(result).toMatchObject({ receipt: { status: "completed" } });
    await flush();
    expect(captured.box.current!.mainView).toBe("proposals");
    expect(captured.box.current!.error).toBeUndefined();
    // no reload was triggered for the stale target
    expect(vi.mocked(source.readWorkflow).mock.calls.length).toBe(readsBeforeResolve);
    captured.unmount();
  });

  it("report() formats unknown errors through the shared fallback", async () => {
    const captured = setup(makeSource());
    await ready(captured);
    act(() => captured.box.current!.report(new Error("stack secret token=abc")));
    expect(captured.box.current!.error).toBe("操作暂时未能完成，请重试。");
    captured.unmount();
  });
});

describe("retrySession guards", () => {
  function withSession() {
    const view = makeView({
      requirements: [
        makeRequirement({
          sessions: [
            { projectId: "project-a", irId: "IR001", sessionId: "sess-1", phase: "requirements" },
          ],
        }),
      ],
    });
    const source = makeSource(view);
    vi.mocked(source.resolveSession).mockReturnValue({
      projectId: "project-a",
      irId: "IR001",
      sessionId: "sess-1",
      phase: "requirements",
    });
    return { source, captured: setup(source) };
  }

  it("retries only when the pane is still current and the session still resolves", async () => {
    const { source, captured } = withSession();
    const ai = await ready(captured);
    // retrySession identity-checks against the live selection object, exactly
    // as AIReqSessionPane passes aireq.selection through.
    const target = captured.box.current!.selection;
    await captured.box.current!.retrySession(target, "sess-1", () => true);
    expect(source.retrySession).toHaveBeenCalledWith(target, "sess-1");

    vi.mocked(source.retrySession).mockClear();
    await expect(captured.box.current!.retrySession(target, "sess-1", () => false)).rejects.toThrow(
      "会话已切换，请在当前会话中重试。",
    );
    expect(source.retrySession).not.toHaveBeenCalled();

    await expect(
      captured.box.current!.retrySession(target, "other-session", () => true),
    ).rejects.toThrow("会话已切换，请在当前会话中重试。");
    expect(source.retrySession).not.toHaveBeenCalled();
    void ai;
    captured.unmount();
  });
});

describe("object links on first load", () => {
  it("incomplete link reports the incomplete message in zh-CN", async () => {
    window.history.replaceState(null, "", "/?aireqIr=IR001");
    const captured = setup(makeSource());
    await flush();
    expect(captured.box.current!.linkError).toBe("需求链接无效：缺少项目或需求标识。");
    act(() => captured.box.current!.clearLinkError());
    expect(captured.box.current!.linkError).toBeUndefined();
    captured.unmount();
  });

  it("link to a missing IR reports not-found and stays on the overview", async () => {
    window.history.replaceState(null, "", "/?aireqProject=project-a&aireqIr=IR404");
    const captured = setup(makeSource());
    await flush();
    expect(captured.box.current!.linkError).toBe(
      "需求链接无效或目标已不存在，请核对项目和需求归属。",
    );
    expect(captured.box.current!.selection.irId).toBeUndefined();
    expect(captured.box.current!.mainView).toBe("projectProgress");
    captured.unmount();
  });

  it("keeps an unresolved address until the page recovers its catalogue", async () => {
    const query = "?aireqProject=project-a&aireqIr=IR001&aireqAgent=requirements";
    window.history.replaceState(null, "", `/${query}`);
    const source = makeSource();
    vi.mocked(source.readWorkflow).mockResolvedValueOnce(
      makeView({ projects: [], requirements: [], releases: [], cloudCatalogue: "unavailable" }),
    );
    const captured = setup(source);
    await flush();
    expect(window.location.search).toBe(query);
    expect(captured.box.current!.linkError).toBeUndefined();
    await act(async () => captured.box.current!.refreshProjects());
    await flush();
    expect(captured.box.current!.mainView).toBe("chat");
    expect(captured.box.current!.selection.irId).toBe("IR001");
    expect(window.location.search).toContain("aireqRelease=release-1");
    captured.unmount();
  });

  it("updates a specific discussion range on PI migration without narrowing all requirements", async () => {
    const source = makeSource();
    const captured = setup(source);
    await flush();
    const target = { projectId: "project-a", irId: "IR001" };
    for (const releaseId of ["release-1", undefined]) {
      act(() => captured.box.current!.openProject(target.projectId, releaseId));
      await flush();
      act(() => captured.box.current!.select(target));
      await flush();
      vi.mocked(source.readWorkflow).mockResolvedValueOnce(
        makeView({ requirements: [makeRequirement({ releaseId: "release-2" })] }),
      );
      await act(async () => captured.box.current!.refresh());
      expect(captured.box.current!.mainView).toBe("chat");
      expect(captured.box.current!.selection.releaseId).toBe(releaseId && "release-2");
      expect(new URL(window.location.href).searchParams.get("aireqRelease")).toBe(
        releaseId ? "release-2" : null,
      );
    }
    captured.unmount();
  });

  it("valid link opens the IR chat with its actual release", async () => {
    window.history.replaceState(
      null,
      "",
      "/?aireqProject=project-a&aireqIr=IR001&aireqAgent=solution",
    );
    const captured = setup(makeSource());
    await flush();
    expect(captured.box.current!.linkError).toBeUndefined();
    expect(captured.box.current!.mainView).toBe("chat");
    expect(captured.box.current!.selection).toMatchObject({
      projectId: "project-a",
      irId: "IR001",
      releaseId: "release-1",
      discussionPhase: "solution",
    });
    // in chat the address bar carries the canonical object link (with the
    // IR's actual release), so the discussion stays shareable
    expect(window.location.search).toContain("aireqIr=IR001");
    expect(window.location.search).toContain("aireqRelease=release-1");
    captured.unmount();
  });
});
