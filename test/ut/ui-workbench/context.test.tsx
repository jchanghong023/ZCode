// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import {
  AIReqProvider,
  useAIReq,
  useAIReqProposalPageActions,
  type AIReqContextValue,
} from "../../../packages/ui/src/aireq/AIReqContext.js";
import {
  Providers,
  deferred,
  flush,
  initEmployee,
  makeRequirement,
  makeSource,
  makeView,
  polyfillDom,
} from "./helpers.js";
import type {
  AIReqRequirementListSyncReceipt,
  AIReqWorkflowResult,
  AIReqWorkflowView,
} from "../../../packages/ui/src/aireq/contract.js";

polyfillDom();

type PageActions = ReturnType<typeof useAIReqProposalPageActions>;

interface ProbeBox {
  current: AIReqContextValue | null;
  actions: PageActions;
}

beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

function setup(source = makeSource()) {
  const box: ProbeBox = { current: null, actions: null };
  function Probe() {
    box.current = useAIReq();
    box.actions = useAIReqProposalPageActions();
    return null;
  }
  const view = render(
    <Providers source={source}>
      <AIReqProvider>
        <Probe />
      </AIReqProvider>
    </Providers>,
  );
  return { box, ...view, source };
}

function ctx(box: ProbeBox): AIReqContextValue {
  if (!box.current) throw new Error("context not captured");
  return box.current;
}

describe("AIReqProvider command settlement", () => {
  it("settles an accepted command before its refreshed projection arrives", async () => {
    const { box, source } = setup();
    await flush();
    const nextProjection = deferred<AIReqWorkflowView>();
    vi.mocked(source.readWorkflow).mockReturnValueOnce(nextProjection.promise);
    const readsBefore = vi.mocked(source.readWorkflow).mock.calls.length;
    let result: AIReqWorkflowResult | undefined;
    await act(async () => {
      result = await ctx(box).command({
        type: "confirmDocumentVersion",
        projectId: "project-a",
        irId: "IR001",
        snapshot: "snap-1",
      });
    });
    expect(result?.receipt.status).toBe("completed");
    expect(source.command).toHaveBeenCalledWith(
      expect.objectContaining({ type: "confirmDocumentVersion", snapshot: "snap-1" }),
      expect.objectContaining({ projectId: "project-a" }),
      7,
    );
    expect(ctx(box).error).toBeUndefined();
    expect(ctx(box).pending).toBe(true);
    expect(ctx(box).view?.revision).toBe(7);
    expect(vi.mocked(source.readWorkflow).mock.calls.length).toBe(readsBefore + 1);
    await act(async () => {
      nextProjection.resolve(makeView({ revision: 8 }));
    });
    expect(ctx(box).pending).toBe(false);
    expect(ctx(box).view?.revision).toBe(8);
    expect(ctx(box).error).toBeUndefined();
  });

  it("failed business receipt surfaces its reason, swallows the result, and explicit refresh dismisses it", async () => {
    const source = makeSource();
    vi.mocked(source.command).mockResolvedValue({
      projectId: "project-a",
      irId: "IR001",
      receipt: {
        operationId: "r-fail",
        type: "confirmDocumentVersion",
        status: "failed",
        startedAt: "",
        revision: 7,
        error: "文档已变化，不能定版。",
      },
    });
    const { box } = setup(source);
    await flush();
    let result: Awaited<ReturnType<AIReqContextValue["command"]>>;
    await act(async () => {
      result = await ctx(box).command({
        type: "confirmDocumentVersion",
        projectId: "project-a",
        irId: "IR001",
        snapshot: "snap-stale",
      });
    });
    expect(result).toBeUndefined();
    expect(ctx(box).error).toBe("文档已变化，不能定版。");

    // Background reload alone keeps the command error; only explicit refresh dismisses.
    for (const listener of source.subscribeListeners) listener();
    await flush();
    expect(ctx(box).error).toBe("文档已变化，不能定版。");

    await act(async () => {
      await ctx(box).refresh();
    });
    expect(ctx(box).error).toBeUndefined();
  });

  it("thrown command error is reported generically and does not navigate away", async () => {
    const source = makeSource();
    vi.mocked(source.command).mockRejectedValue(new Error("socket exploded with secret url"));
    const { box } = setup(source);
    await flush();
    const before = ctx(box).selection;
    await act(async () => {
      await ctx(box).command({
        type: "confirmDocumentVersion",
        projectId: "project-a",
        irId: "IR001",
        snapshot: "snap-1",
      });
    });
    expect(ctx(box).error).toBe("操作暂时未能完成，请重试。");
    expect(ctx(box).error).not.toContain("secret");
    expect(ctx(box).selection).toBe(before);
  });

  it("a command completing after the selection moved does not report or reload the old target", async () => {
    const source = makeSource(
      makeView({
        requirements: [
          makeRequirement({ id: "IR001", title: "一" }),
          makeRequirement({
            id: "IR002",
            title: "二",
            documentPath: "docs/areq/IR002/requirements.md",
          }),
        ],
      }),
    );
    const gate = deferred<AIReqWorkflowResult>();
    vi.mocked(source.command).mockReturnValue(gate.promise);
    const { box } = setup(source);
    await flush();
    act(() => {
      ctx(box).select({ projectId: "project-a", irId: "IR001", discussionPhase: "requirements" });
    });
    await flush();

    let settled: Awaited<ReturnType<AIReqContextValue["command"]>> | undefined;
    const flight = ctx(box)
      .command({
        type: "confirmDocumentVersion",
        projectId: "project-a",
        irId: "IR001",
        snapshot: "s",
      })
      .then((r) => {
        settled = r;
      });
    // Move to another discussion while the command is in flight.
    act(() => {
      ctx(box).select({ projectId: "project-a", irId: "IR002", discussionPhase: "requirements" });
    });
    await flush();
    const readsAtMove = vi.mocked(source.readWorkflow).mock.calls.length;
    await act(async () => {
      gate.resolve({
        projectId: "project-a",
        irId: "IR001",
        receipt: {
          operationId: "late",
          type: "confirmDocumentVersion",
          status: "failed",
          startedAt: "",
          revision: 9,
          error: "迟到的失败",
        },
      });
      await flight;
    });
    expect(settled).toBeUndefined();
    expect(ctx(box).error).toBeUndefined();
    expect(ctx(box).selection.irId).toBe("IR002");
    await flush();
    expect(vi.mocked(source.readWorkflow).mock.calls.length).toBe(readsAtMove);
  });
});

describe("AIReqProvider retrySession guards", () => {
  function sessionSource() {
    const source = makeSource();
    vi.mocked(source.resolveSession).mockImplementation((_view, target) =>
      target.projectId && target.irId
        ? {
            projectId: target.projectId,
            irId: target.irId,
            sessionId: "sess-1",
            phase: target.discussionPhase ?? "requirements",
          }
        : undefined,
    );
    return source;
  }

  it("retries only the current selection/session, then reloads the projection", async () => {
    const { box, source } = setup(sessionSource());
    await flush();
    act(() => {
      ctx(box).select({ projectId: "project-a", irId: "IR001", discussionPhase: "requirements" });
    });
    await flush();
    expect(ctx(box).session?.sessionId).toBe("sess-1");
    const target = ctx(box).selection;
    const readsBefore = vi.mocked(source.readWorkflow).mock.calls.length;
    await act(async () => {
      await ctx(box).retrySession(target, "sess-1", () => true);
    });
    expect(source.retrySession).toHaveBeenCalledWith(target, "sess-1");
    await flush();
    expect(vi.mocked(source.readWorkflow).mock.calls.length).toBeGreaterThan(readsBefore);
  });

  it("rejects stale targets, stale panes and foreign sessions without delegating", async () => {
    const { box, source } = setup(sessionSource());
    await flush();
    act(() => {
      ctx(box).select({ projectId: "project-a", irId: "IR001", discussionPhase: "requirements" });
    });
    await flush();
    const target = ctx(box).selection;
    await expect(
      act(async () => {
        await ctx(box).retrySession({ ...target }, "sess-1", () => true);
      }),
    ).rejects.toThrow("会话已切换");
    await expect(
      act(async () => {
        await ctx(box).retrySession(target, "sess-1", () => false);
      }),
    ).rejects.toThrow("会话已切换");
    await expect(
      act(async () => {
        await ctx(box).retrySession(target, "other-session", () => true);
      }),
    ).rejects.toThrow("会话已切换");
    expect(source.retrySession).not.toHaveBeenCalled();
  });

  it("reports and rethrows a retry failure while still current", async () => {
    const source = sessionSource();
    vi.mocked(source.retrySession).mockRejectedValue(new Error("down"));
    const { box } = setup(source);
    await flush();
    act(() => {
      ctx(box).select({ projectId: "project-a", irId: "IR001", discussionPhase: "requirements" });
    });
    await flush();
    await expect(
      act(async () => {
        await ctx(box).retrySession(ctx(box).selection, "sess-1", () => true);
      }),
    ).rejects.toThrow("down");
    await flush();
    expect(ctx(box).error).toBe("操作暂时未能完成，请重试。");
  });
});

describe("AIReqProvider page actions", () => {
  it("refreshProjects dedupes concurrent flights and publishes succeeded state", async () => {
    const source = makeSource();
    const gate = deferred<AIReqWorkflowView>();
    vi.mocked(source.refreshProjects).mockReturnValue(gate.promise);
    const { box } = setup(source);
    await flush();
    let both: Promise<void[]> | undefined;
    act(() => {
      both = Promise.all([ctx(box).refreshProjects(), ctx(box).refreshProjects()]);
    });
    expect(box.actions?.projectRefresh?.status).toBe("pending");
    expect(source.refreshProjects).toHaveBeenCalledTimes(1);
    await act(async () => {
      gate.resolve(makeView());
      await both;
    });
    await flush();
    expect(box.actions?.projectRefresh?.status).toBe("succeeded");
    expect(source.refreshProjects).toHaveBeenCalledTimes(1);
  });

  it("refreshProjects failure is published, reported outside proposals, and rethrown only on request", async () => {
    const source = makeSource();
    vi.mocked(source.refreshProjects).mockRejectedValue(new Error("directory down"));
    const { box } = setup(source);
    await flush();
    await act(async () => {
      await ctx(box).refreshProjects();
    });
    await flush();
    expect(box.actions?.projectRefresh?.status).toBe("failed");
    expect(ctx(box).error).toBe("操作暂时未能完成，请重试。");

    await expect(
      act(async () => {
        await ctx(box).refreshProjects(true);
      }),
    ).rejects.toThrow("directory down");
  });

  it("syncRequirementList dedupes, publishes the receipt, and records failures for retry", async () => {
    const source = makeSource();
    const gate = deferred<AIReqRequirementListSyncReceipt>();
    vi.mocked(source.syncRequirementList).mockReturnValue(gate.promise);
    const { box } = setup(source);
    await flush();
    let both: Promise<void[]> | undefined;
    act(() => {
      both = Promise.all([box.actions!.syncRequirementList(), box.actions!.syncRequirementList()]);
    });
    expect(box.actions?.redSync?.status).toBe("pending");
    expect(source.syncRequirementList).toHaveBeenCalledTimes(1);
    await act(async () => {
      gate.resolve({ status: "confirmed", sequence: 6, projectCount: 2, count: 3, documentCount: 1 });
      await both;
    });
    expect(box.actions?.redSync?.status).toBe("succeeded");
    if (box.actions?.redSync?.status === "succeeded") {
      expect(box.actions.redSync.receipt).toMatchObject({ sequence: 6, status: "confirmed", count: 3 });
    }

    vi.mocked(source.syncRequirementList).mockRejectedValue(new Error("sync down"));
    await act(async () => {
      await box.actions!.syncRequirementList();
    });
    expect(box.actions?.redSync?.status).toBe("failed");
    if (box.actions?.redSync?.status === "failed") {
      expect((box.actions.redSync.cause as Error).message).toBe("sync down");
    }
    // A later attempt is allowed again after failure settlement.
    vi.mocked(source.syncRequirementList).mockResolvedValue({
      status: "confirmed",
      sequence: 7,
      projectCount: 2,
      count: 0,
      documentCount: 0,
    });
    await act(async () => {
      await box.actions!.syncRequirementList();
    });
    expect(box.actions?.redSync?.status).toBe("succeeded");
  });
});

describe("AIReqProvider navigation scopes", () => {
  it("selection from the overview follows the IR's current release; all requirements stays unfiltered", async () => {
    const { box } = setup();
    await flush();
    act(() => {
      ctx(box).setMainView("proposals");
    });
    await flush();
    act(() => {
      ctx(box).select({ projectId: "project-a", irId: "IR001", releaseId: "release-2" });
    });
    await flush();
    expect(ctx(box).mainView).toBe("chat");
    expect(ctx(box).selection.releaseId).toBeUndefined();

    act(() => {
      ctx(box).setMainView("projectProgress");
    });
    await flush();
    act(() => {
      ctx(box).select({ projectId: "project-a", irId: "IR001", releaseId: "release-2" });
    });
    await flush();
    // 旧入口记录的是 release-2，当前目录的 IR001 实际属于 release-1。
    expect(ctx(box).selection.releaseId).toBe("release-1");
    expect(ctx(box).discussionFromOverview).toBe(true);
  });

  it("navigation guard can hold a selection until the guarded action runs", async () => {
    const { box } = setup();
    await flush();
    const guard = vi.fn<(navigate: () => void) => void>();
    act(() => {
      ctx(box).setNavigationGuard(guard);
    });
    act(() => {
      ctx(box).select({ projectId: "project-b" });
    });
    await flush();
    expect(ctx(box).selection.projectId).not.toBe("project-b");
    expect(guard).toHaveBeenCalledTimes(1);
    const run = guard.mock.calls[0]?.[0];
    if (!run) throw new Error("navigation was not held by the guard");
    await act(async () => {
      run();
    });
    await flush();
    expect(ctx(box).selection.projectId).toBe("project-b");
  });

  it("settings overlay opens through history and a restored slot closes it", async () => {
    const { box } = setup();
    await flush();
    act(() => {
      ctx(box).openSettings();
    });
    await flush();
    expect(ctx(box).settingsOpen).toBe(true);
    const state = window.history.state as Record<string, unknown>;
    expect(state.aiReqOverlay).toEqual({ kind: "settings" });

    await act(async () => {
      window.dispatchEvent(
        new PopStateEvent("popstate", {
          state: { ...state, aiReqOverlay: null, aiReqNavigationIndex: 0 },
        }),
      );
    });
    await flush();
    expect(ctx(box).settingsOpen).toBe(false);
  });

  it("a superseded load cannot overwrite the newer selection's projection", async () => {
    const viewA = makeView({ revision: 10 });
    const viewB = makeView({ revision: 20, requirements: [] });
    const gateA = deferred<typeof viewA>();
    const source = makeSource();
    vi.mocked(source.readWorkflow).mockImplementation(async (target) => {
      if (target.projectId === "project-b") return viewB;
      if (target.irId === "IR001") return gateA.promise;
      return makeView();
    });
    const { box } = setup(source);
    await flush();
    act(() => {
      ctx(box).select({ projectId: "project-a", irId: "IR001" });
    });
    act(() => {
      ctx(box).select({ projectId: "project-b" });
    });
    await flush();
    expect(ctx(box).selection.projectId).toBe("project-b");
    expect(ctx(box).view?.revision).toBe(20);
    gateA.resolve(viewA);
    await flush();
    expect(ctx(box).selection.projectId).toBe("project-b");
    expect(ctx(box).view?.revision).toBe(20);
    expect(ctx(box).pending).toBe(false);
  });

  it("default-project fallback failure keeps the directory view usable and reports the error", async () => {
    const directory = makeView();
    const source = makeSource();
    let calls = 0;
    vi.mocked(source.readWorkflow).mockImplementation(async (target) => {
      calls += 1;
      if (target.projectId) throw new Error("project read down");
      void calls;
      return directory;
    });
    const { box } = setup(source);
    await flush();
    expect(ctx(box).view).toBe(directory);
    expect(ctx(box).pending).toBe(false);
    expect(ctx(box).selectionReady).toBe(false);
    expect(ctx(box).error).toBe("操作暂时未能完成，请重试。");
  });

  it("clearDiscussionHistory delegates with the selection current at call time", async () => {
    const { box, source } = setup();
    await flush();
    act(() => {
      ctx(box).select({ projectId: "project-a", irId: "IR001", discussionPhase: "solution" });
    });
    await flush();
    await act(async () => {
      await ctx(box).clearDiscussionHistory("sess-9", "epoch-2", 41);
    });
    expect(source.clearDiscussionHistory).toHaveBeenCalledWith(
      expect.objectContaining({ irId: "IR001", discussionPhase: "solution" }),
      "sess-9",
      "epoch-2",
      41,
    );
  });
});
