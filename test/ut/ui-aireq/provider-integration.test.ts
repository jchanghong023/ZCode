// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { AIReqProvider, useAIReq } from "../../../packages/ui/src/aireq/AIReqContext.js";
import { AIReqDataSourceProvider } from "../../../packages/ui/src/aireq/data-source.js";
import { setEmployeeId } from "../../../packages/ui/src/aireq/identity.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { useRecentReleaseOverview } from "../../../packages/ui/src/aireq/projects/useRecentReleaseOverview.js";
import { ScopedPageTitle } from "../../../packages/ui/src/aireq/shell/ScopedPageTitle.js";
import { AIReqRequirementReturnButton } from "../../../packages/ui/src/aireq/shell/AIReqRequirementNavigation.js";
import {
  AIReqSidePaneProvider,
  useAIReqSidePane,
} from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneContext.js";
import { flush, makeRequirement, makeSource, makeView, renderCapture } from "./helpers.js";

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

function stack(source: ReturnType<typeof makeSource>, children: ReactNode) {
  return createElement(
    ZCodeIntlProvider,
    null,
    createElement(AIReqDataSourceProvider, {
      source,
      children: createElement(AIReqProvider, null, children),
    }),
  );
}

describe("AIReqProvider initial load", () => {
  it("loads the first project into the overview and reports selection ready", async () => {
    const source = makeSource();
    const captured = renderCapture(
      () => useAIReq()!,
      (children) => stack(source, children),
    );
    await flush();
    expect(captured.box.current!.selection.projectId).toBe("project-a");
    expect(captured.box.current!.mainView).toBe("projectProgress");
    expect(captured.box.current!.selectionReady).toBe(true);
    expect(captured.box.current!.pending).toBe(false);
    expect(captured.box.current!.error).toBeUndefined();
    captured.unmount();
  });

  it("read failure surfaces a user-facing error and stays pending-free", async () => {
    const source = makeSource();
    vi.mocked(source.readWorkflow).mockRejectedValue(new Error("boom"));
    const captured = renderCapture(
      () => useAIReq()!,
      (children) => stack(source, children),
    );
    await flush();
    expect(captured.box.current!.pending).toBe(false);
    expect(captured.box.current!.selectionReady).toBe(false);
    expect(captured.box.current!.error).toBe("操作暂时未能完成，请重试。");
    captured.unmount();
  });

  it("returns to the first visible project overview when the selected project leaves the directory", async () => {
    const source = makeSource();
    const captured = renderCapture(
      () => useAIReq()!,
      (children) => stack(source, children),
    );
    await flush();
    captured.box.current!.setMainView("proposals");
    await flush();
    expect(captured.box.current!.mainView).toBe("proposals");
    const refreshed = makeView({
      projects: [{ id: "project-b", name: "项目B", revision: 0, defaultBranch: "main" }],
      releases: [],
      requirements: [],
      srs: [],
      materials: [],
    });
    vi.mocked(source.refreshProjects).mockResolvedValue(refreshed);
    vi.mocked(source.readWorkflow).mockResolvedValue(refreshed);
    await act(async () => {
      await captured.box.current!.refreshProjects();
    });
    await flush();
    expect(captured.box.current!.mainView).toBe("projectProgress");
    expect(captured.box.current!.selection.projectId).toBe("project-b");
    expect(captured.box.current!.selectionReady).toBe(true);
    captured.unmount();
  });

  it("keeps the free discussion and draft when a background read removes its previous project", async () => {
    const source = makeSource();
    const captured = renderCapture(
      () => useAIReq()!,
      (children) => stack(source, children),
    );
    await flush();
    act(() => captured.box.current!.setMainView("freeDiscussion"));
    await flush();
    const draft = captured.box.current!.freeDiscussionKey;
    vi.mocked(source.readWorkflow).mockResolvedValue(
      makeView({ projects: [], releases: [], requirements: [] }),
    );
    act(() => vi.mocked(source.subscribeWorkflow).mock.calls.at(-1)![0]());
    await flush();
    expect(captured.box.current!.view?.projects).toEqual([]);
    expect(captured.box.current!.mainView).toBe("freeDiscussion");
    expect(captured.box.current!.freeDiscussionKey).toBe(draft);
    captured.unmount();
  });

  it("freeDiscussion increments the draft key without dropping the project", async () => {
    const source = makeSource();
    const captured = renderCapture(
      () => useAIReq()!,
      (children) => stack(source, children),
    );
    await flush();
    const keyBefore = captured.box.current!.freeDiscussionKey;
    captured.box.current!.setMainView("freeDiscussion");
    await flush();
    expect(captured.box.current!.freeDiscussionKey).toBe(keyBefore + 1);
    expect(captured.box.current!.mainView).toBe("freeDiscussion");
    expect(captured.box.current!.selection.projectId).toBe("project-a");
    // switching to the same view does not bump again (navigation action no-ops,
    // but the key bump is tied to the call; assert selection stability instead)
    captured.box.current!.setMainView("proposals");
    await flush();
    expect(captured.box.current!.mainView).toBe("proposals");
    captured.unmount();
  });
});

describe("useRecentReleaseOverview inside the provider", () => {
  it("previews the latest release, honors an explicit choice, and tracks stays expansion", async () => {
    const recent = new Date(Date.now() - 86_400_000).toISOString();
    const view = makeView({
      requirements: [
        makeRequirement({ id: "IR001", releaseId: "release-1", createdAt: recent }),
        makeRequirement({
          id: "IR002",
          releaseId: "release-2",
          process: "完成",
          createdAt: recent,
        }),
      ],
      releases: [
        {
          id: "release-1",
          projectId: "project-a",
          title: "发布一",
          createdAt: recent,
          requirementCount: 1,
          completedRequirementCount: 0,
          confirmedRequirementCount: 0,
        },
        {
          id: "release-2",
          projectId: "project-a",
          title: "发布二",
          createdAt: recent,
          requirementCount: 1,
          completedRequirementCount: 1,
          confirmedRequirementCount: 0,
        },
      ],
    });
    const source = makeSource(view);
    const captured = renderCapture(
      () => useRecentReleaseOverview(),
      (children) => stack(source, children),
    );
    await flush();
    expect(captured.box.current!.recent.map((r) => r.id)).toEqual(
      expect.arrayContaining(["release-1", "release-2"]),
    );
    expect(captured.box.current!.release?.id).toBeDefined();
    const firstId = captured.box.current!.release!.id;
    captured.box.current!.setAllStays(true);
    expect(captured.box.current!.allStays).toBe(true);
    captured.box.current!.setAllStays(false);
    expect(captured.box.current!.allStays).toBe(false);
    // explicit preview choice: the other release wins without navigating
    const other = captured.box.current!.recent.find((r) => r.id !== firstId)!;
    captured.box.current!.selectRelease({ projectId: "project-a", releaseId: other.id });
    expect(captured.box.current!.release?.id).toBe(other.id);
    expect(captured.box.current!.allStays).toBe(false);
    captured.unmount();
  });

  it("is empty outside the overview even when the view has recent releases", async () => {
    const source = makeSource();
    const captured = renderCapture(
      () => ({ ai: useAIReq()!, overview: useRecentReleaseOverview() }),
      (children) => stack(source, children),
    );
    await flush();
    captured.box.current!.ai.setMainView("proposals");
    await flush();
    expect(captured.box.current!.overview.recent).toEqual([]);
    captured.unmount();
  });
});

describe("AIReqSidePaneProvider tab lifecycle", () => {
  const request = (irId: string, title = "需求文档") => ({
    selection: { projectId: "project-a", irId },
    releaseId: "release-1",
    title,
  });

  function setup() {
    const source = makeSource();
    return renderCapture(
      () => useAIReqSidePane(),
      (children) => stack(source, createElement(AIReqSidePaneProvider, null, children)),
    );
  }

  it("open, dedupe by identity, activate, close, restore, and closeAll", async () => {
    const captured = setup();
    await flush();
    expect(captured.box.current!.isOpen).toBe(false);
    captured.box.current!.open(request("IR001"));
    expect(captured.box.current!.tabs).toHaveLength(1);
    expect(captured.box.current!.isOpen).toBe(true);
    const firstId = captured.box.current!.tabs[0]!.id;
    const firstSeq = captured.box.current!.tabs[0]!.openSequence;

    // same identity: same tab, sequence bumped, latest title wins
    captured.box.current!.open(request("IR001", "新标题"));
    expect(captured.box.current!.tabs).toHaveLength(1);
    expect(captured.box.current!.tabs[0]!.id).toBe(firstId);
    expect(captured.box.current!.tabs[0]!.openSequence).toBe(firstSeq + 1);
    expect(captured.box.current!.activeTab?.title).toBe("新标题");

    captured.box.current!.open(request("IR002"));
    expect(captured.box.current!.tabs).toHaveLength(2);
    const secondId = captured.box.current!.tabs[1]!.id;
    expect(captured.box.current!.activeTab?.id).toBe(secondId);

    captured.box.current!.activate(firstId);
    expect(captured.box.current!.activeTab?.id).toBe(firstId);
    captured.box.current!.activate("missing-id");
    expect(captured.box.current!.activeTab?.id).toBe(firstId);

    captured.box.current!.close(firstId);
    expect(captured.box.current!.tabs.map((t) => t.id)).toEqual([secondId]);
    expect(captured.box.current!.recentClosed.map((t) => t.id)).toContain(firstId);

    captured.box.current!.restore(firstId);
    expect(captured.box.current!.tabs).toHaveLength(2);
    expect(captured.box.current!.activeTab?.id).toBe(firstId);
    expect(captured.box.current!.recentClosed.map((t) => t.id)).not.toContain(firstId);

    // restore appended the closed tab at the end: [second, first];
    // moving second onto first's index puts it last.
    captured.box.current!.reorder(secondId, firstId);
    expect(captured.box.current!.tabs.map((t) => t.id)).toEqual([firstId, secondId]);

    captured.box.current!.closeAll();
    expect(captured.box.current!.tabs).toEqual([]);
    expect(captured.box.current!.activeTab).toBeUndefined();
    expect(captured.box.current!.recentClosed.length).toBeGreaterThanOrEqual(2);
    captured.unmount();
  });

  it("close({others}) keeps only the target; expand/collapse toggle full view correctly", async () => {
    const captured = setup();
    await flush();
    captured.box.current!.open(request("IR001"));
    captured.box.current!.open(request("IR002"));
    const keepId = captured.box.current!.tabs[0]!.id;
    captured.box.current!.close(keepId, { others: true });
    expect(captured.box.current!.tabs.map((t) => t.id)).toEqual([keepId]);

    captured.box.current!.toggleFullView();
    expect(captured.box.current!.fullView).toBe(true);
    expect(captured.box.current!.isOpen).toBe(true);
    captured.box.current!.collapse();
    expect(captured.box.current!.isOpen).toBe(false);
    expect(captured.box.current!.fullView).toBe(false);
    captured.box.current!.expand();
    expect(captured.box.current!.isOpen).toBe(true);
    captured.unmount();
  });

  it("reuses one tab for the same IR when SR is only a reading locator", async () => {
    const captured = setup();
    await flush();
    captured.box.current!.open({
      ...request("IR001"),
      selection: {
        projectId: "project-a",
        irId: "IR001",
        srId: "SR-001",
        discussionPhase: "solution",
      },
    });
    const tabId = captured.box.current!.tabs[0]!.id;
    // 从列表不带 SR 打开同一 IR：复用原标签并保留 SR 定位。
    captured.box.current!.open(request("IR001"));
    expect(captured.box.current!.tabs).toHaveLength(1);
    expect(captured.box.current!.tabs[0]!.id).toBe(tabId);
    expect(captured.box.current!.tabs[0]!.selection.srId).toBe("SR-001");
    expect(captured.box.current!.tabs[0]!.selection.discussionPhase).toBe("solution");
    // 显式定位到另一 SR 也只更新原标签内的定位。
    captured.box.current!.open({
      ...request("IR001"),
      selection: { projectId: "project-a", irId: "IR001", srId: "SR-002" },
    });
    expect(captured.box.current!.tabs).toHaveLength(1);
    expect(captured.box.current!.tabs[0]!.selection.srId).toBe("SR-002");
    captured.unmount();
  });

  it("open with a mismatched destination release is rejected", async () => {
    const captured = setup();
    await flush();
    captured.box.current!.open(request("IR001"), "another-release");
    expect(captured.box.current!.tabs).toEqual([]);
    captured.unmount();
  });
});

describe("shell widgets inside the provider", () => {
  it("return button goes back to co-creation list and updates the main view", async () => {
    const source = makeSource();
    const captured = renderCapture(
      () => useAIReq()!,
      (children) =>
        stack(
          source,
          createElement(
            TooltipProvider,
            null,
            createElement("div", null, children, createElement(AIReqRequirementReturnButton, null)),
          ),
        ),
    );
    await flush();
    const button = captured.container.querySelector<HTMLButtonElement>("[data-aireq-agent-back]");
    expect(button).not.toBeNull();
    expect(button!.getAttribute("aria-label")).toBe("返回需求共创");
    captured.box.current!.setMainView("chat");
    await flush();
    act(() => button!.click());
    await flush();
    expect(captured.box.current!.mainView).toBe("proposals");
    captured.unmount();
  });

  it("scoped page title shows the IR count for the selected project", async () => {
    const source = makeSource();
    const captured = renderCapture(
      () => useAIReq()!,
      (children) =>
        stack(
          source,
          createElement(
            "div",
            null,
            children,
            createElement(ScopedPageTitle, {
              title: "需求共创",
              showCount: true,
              withRelease: true,
            }),
          ),
        ),
    );
    await flush();
    expect(captured.container.textContent).toContain("1 条 IR");
    expect(captured.container.textContent).toContain("需求共创");
    captured.unmount();
  });
});
