// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { AIReqSidePaneTabs } from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneTabs.js";
import { AIReqSidePaneHost } from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneHost.js";
import { useAIReq, type AIReqContextValue } from "../../../packages/ui/src/aireq/AIReqContext.js";
import { useAIReqSidePane } from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneContext.js";
import type {
  AIReqSidePaneController,
  AIReqSidePaneTab,
} from "../../../packages/ui/src/aireq/side-pane/contract.js";
import {
  buttonByLabel,
  click,
  flush,
  initEmployee,
  makeSource,
  polyfillDom,
  setControlValue,
  withAIReq,
} from "./helpers.js";

polyfillDom();

beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.restoreAllMocks();
});

function tab(overrides: Partial<AIReqSidePaneTab> = {}): AIReqSidePaneTab {
  return {
    id: "tab-1",
    openSequence: 0,
    title: "发布一 · 导出记录",
    releaseId: "release-1",
    selection: { projectId: "project-a", irId: "IR001" },
    ...overrides,
  };
}

function fakePane(tabs: AIReqSidePaneTab[], overrides: Partial<AIReqSidePaneController> = {}) {
  const pane: AIReqSidePaneController = {
    scopeKey: '["project-a",null]',
    tabs,
    activeTab: tabs[0],
    isOpen: true,
    fullView: false,
    recentClosed: [],
    open: vi.fn(),
    activate: vi.fn(),
    close: vi.fn(),
    closeAll: vi.fn(),
    restore: vi.fn(),
    reorder: vi.fn(),
    expand: vi.fn(),
    collapse: vi.fn(),
    toggleFullView: vi.fn(),
    ...overrides,
  };
  return pane;
}

function setupTabs(pane: AIReqSidePaneController, onCollapse = vi.fn()) {
  const source = makeSource();
  const box: { ai: AIReqContextValue | null } = { ai: null };
  function Probe() {
    box.ai = useAIReq();
    return null;
  }
  const view = render(
    withAIReq(
      source,
      <>
        <Probe />
        <AIReqSidePaneTabs pane={pane} onCollapse={onCollapse} />
      </>,
    ),
  );
  return { ...view, box, onCollapse };
}

async function enterChat(box: { ai: AIReqContextValue | null }) {
  await flush();
  act(() => {
    box.ai!.select({ projectId: "project-a", irId: "IR001", discussionPhase: "requirements" });
  });
  await flush();
}

describe("AIReqSidePaneTabs", () => {
  it("strips the release prefix from the visible title only inside the matching chat", async () => {
    const pane = fakePane([tab()]);
    const { box } = setupTabs(pane);
    await flush();
    const tabElement = () => document.querySelector("[data-side-pane-tab-id='tab-1']");
    // Overview: full title is needed to distinguish objects. The accessible
    // label always keeps the full title; only the visible text is stripped.
    expect(tabElement()?.getAttribute("aria-label")).toBe("发布一 · 导出记录 · 需求文档");
    expect(tabElement()?.textContent).toContain("发布一 · 导出记录");
    await enterChat(box);
    expect(tabElement()?.getAttribute("aria-label")).toBe("发布一 · 导出记录 · 需求文档");
    expect(tabElement()?.textContent).toContain("导出记录");
    expect(tabElement()?.textContent).not.toContain("发布一");
  });

  it("clicking and Enter-activating a tab delegates activation; close does not activate", async () => {
    const pane = fakePane([
      tab(),
      tab({ id: "tab-2", title: "第二篇", selection: { projectId: "project-a", irId: "IR002" } }),
    ]);
    setupTabs(pane);
    await flush(2);
    const second = document.querySelector<HTMLElement>("[data-side-pane-tab-id='tab-2']");
    expect(second).toBeTruthy();
    await click(second as HTMLElement);
    expect(pane.activate).toHaveBeenCalledWith("tab-2");

    vi.mocked(pane.activate).mockClear();
    act(() => {
      (second as HTMLElement).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(pane.activate).toHaveBeenCalledWith("tab-2");

    vi.mocked(pane.activate).mockClear();
    await click(buttonByLabel(document.body, "关闭 第二篇 · 需求文档"));
    expect(pane.close).toHaveBeenCalledWith("tab-2");
    expect(pane.activate).not.toHaveBeenCalled();
  });

  it("middle-click closes the tab without activating it", async () => {
    const pane = fakePane([
      tab(),
      tab({ id: "tab-2", title: "第二篇", selection: { projectId: "project-a", irId: "IR002" } }),
    ]);
    setupTabs(pane);
    await flush(2);
    const second = document.querySelector<HTMLElement>("[data-side-pane-tab-id='tab-2']")!;
    act(() => {
      second.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    });
    expect(pane.close).toHaveBeenCalledWith("tab-2");
    expect(pane.activate).not.toHaveBeenCalled();
  });

  it("full-view and collapse buttons delegate to the pane owner", async () => {
    const pane = fakePane([tab()]);
    const { onCollapse } = setupTabs(pane);
    await flush(2);
    await click(document.querySelector("[data-testid='aireq-enter-full-view']") as HTMLElement);
    expect(pane.toggleFullView).toHaveBeenCalledTimes(1);
    await click(buttonByLabel(document.body, "收起文档"));
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it("full-view pane swaps the enter button for exit-full-view", async () => {
    const pane = fakePane([tab()], { fullView: true });
    setupTabs(pane);
    await flush(2);
    expect(document.querySelector("[data-testid='aireq-enter-full-view']")).toBeNull();
    await click(document.querySelector("[data-testid='aireq-exit-full-view']") as HTMLElement);
    expect(pane.toggleFullView).toHaveBeenCalledTimes(1);
  });

  it("overview searches open tabs and restores recently closed ones", async () => {
    const closed = tab({
      id: "tab-closed",
      title: "已关闭的导出",
      selection: { projectId: "project-a", irId: "IR009" },
    });
    const pane = fakePane(
      [
        tab(),
        tab({ id: "tab-2", title: "第二篇", selection: { projectId: "project-a", irId: "IR002" } }),
      ],
      { recentClosed: [closed] },
    );
    setupTabs(pane);
    await flush(2);
    await click(buttonByLabel(document.body, "标签总览"));
    await flush(3);
    expect(document.body.textContent).toContain("已打开");
    expect(document.body.textContent).toContain("最近关闭");

    const input = document.querySelector<HTMLInputElement>("input[placeholder='搜索标签…']");
    expect(input).toBeTruthy();
    setControlValue(input as HTMLInputElement, "已关闭");
    await flush(2);
    expect(document.body.textContent).not.toContain("已打开");

    const item = [...document.querySelectorAll("[cmdk-item], [role='option']")].find((el) =>
      el.textContent?.includes("已关闭的导出"),
    );
    expect(item).toBeTruthy();
    await click(item as Element);
    await flush(2);
    expect(pane.restore).toHaveBeenCalledWith("tab-closed");
    expect(pane.activate).not.toHaveBeenCalledWith("tab-closed");
  });

  it("overview with no matches shows the empty hint", async () => {
    const pane = fakePane([
      tab(),
      tab({ id: "tab-2", title: "第二篇", selection: { projectId: "project-a", irId: "IR002" } }),
    ]);
    setupTabs(pane);
    await flush(2);
    await click(buttonByLabel(document.body, "标签总览"));
    await flush(3);
    const input = document.querySelector<HTMLInputElement>("input[placeholder='搜索标签…']")!;
    setControlValue(input, "不存在的标签xyz");
    await flush(2);
    expect(document.body.textContent).toContain("没有匹配的标签");
  });
});

describe("AIReqSidePaneHost", () => {
  function setupHost() {
    const source = makeSource();
    const box: { ai: AIReqContextValue | null; pane: AIReqSidePaneController | null } = {
      ai: null,
      pane: null,
    };
    function Probe() {
      box.ai = useAIReq();
      box.pane = useAIReqSidePane();
      return null;
    }
    const view = render(
      withAIReq(
        source,
        <AIReqSidePaneHost>
          <Probe />
          <button type="button" data-aireq-open-agent-documents="true">
            打开文档
          </button>
          <p>主区内容</p>
        </AIReqSidePaneHost>,
      ),
    );
    return { ...view, box, source };
  }

  it("closed pane keeps the main area and hides the document workspace", async () => {
    setupHost();
    await flush(3);
    expect(document.body.textContent).toContain("主区内容");
    expect(
      document.querySelector("aside[data-testid='aireq-side-pane']")?.getAttribute("data-open"),
    ).toBe("false");
  });

  it("opening a document tab in proposals loads its materials into the side pane", async () => {
    const { box } = setupHost();
    await flush(3);
    act(() => {
      box.ai!.setMainView("proposals");
    });
    await flush(2);
    act(() => {
      box.pane!.open({
        selection: { projectId: "project-a", irId: "IR001" },
        releaseId: "release-1",
        title: "导出记录",
      });
    });
    await flush(5);
    expect(
      document.querySelector("aside[data-testid='aireq-side-pane']")?.getAttribute("data-open"),
    ).toBe("true");
    expect(document.querySelector("[data-testid='aireq-side-pane-tabs']")).not.toBeNull();
    expect(document.body.textContent).toContain("导出完整记录。");
  });

  it("opening an original-IR tab fetches and displays the original request instead of the generated document", async () => {
    const { box, source } = setupHost();
    await flush(3);
    act(() => {
      box.ai!.setMainView("proposals");
    });
    await flush(2);
    act(() => {
      box.pane!.open({
        kind: "original",
        selection: { projectId: "project-a", irId: "IR001" },
        releaseId: "release-1",
        title: "导出记录",
      });
    });
    await flush(4);
    expect(source.readRequirementDetails).toHaveBeenCalledWith({
      projectId: "project-a",
      irId: "IR001",
    });
    const original = document.querySelector("article[aria-label='云龙原文']");
    expect(original?.textContent).toContain("云龙原文 · IR001");
    expect(original?.textContent).toContain("原始正文");
    expect(document.querySelector("[data-testid='material-document']")).toBeNull();
  });

  it("leaving chat for proposals in the same scope collapses the pane", async () => {
    const { box } = setupHost();
    await flush(3);
    act(() => {
      box.ai!.select({ projectId: "project-a", irId: "IR001", discussionPhase: "requirements" });
    });
    await flush(3);
    act(() => {
      box.pane!.open({
        selection: { projectId: "project-a", irId: "IR001" },
        releaseId: "release-1",
        title: "导出记录",
      });
    });
    await flush(4);
    expect(
      document.querySelector("aside[data-testid='aireq-side-pane']")?.getAttribute("data-open"),
    ).toBe("true");
    act(() => {
      box.ai!.setMainView("proposals");
    });
    await flush(3);
    expect(box.pane!.isOpen).toBe(false);
    expect(
      document.querySelector("aside[data-testid='aireq-side-pane']")?.getAttribute("data-open"),
    ).toBe("false");
  });

  it("full view inerts the main area, moves focus to exit, and Escape returns to split", async () => {
    const { box } = setupHost();
    await flush(3);
    act(() => {
      box.ai!.setMainView("proposals");
    });
    await flush(2);
    act(() => {
      box.pane!.open({
        selection: { projectId: "project-a", irId: "IR001" },
        releaseId: "release-1",
        title: "导出记录",
      });
    });
    await flush(4);
    await click(document.querySelector("[data-testid='aireq-enter-full-view']") as HTMLElement);
    await flush(3);
    expect(box.pane!.fullView).toBe(true);
    const exit = document.querySelector<HTMLElement>("[data-testid='aireq-exit-full-view']");
    expect(exit).not.toBeNull();
    expect(document.activeElement).toBe(exit);

    act(() => {
      exit!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await flush(3);
    expect(box.pane!.fullView).toBe(false);
    expect(document.querySelector("[data-testid='aireq-enter-full-view']")).not.toBeNull();
  });

  it("collapsing from the toolbar returns focus to the documents opener in the main area", async () => {
    const { box } = setupHost();
    await flush(3);
    act(() => {
      box.ai!.setMainView("proposals");
    });
    await flush(2);
    act(() => {
      box.pane!.open({
        selection: { projectId: "project-a", irId: "IR001" },
        releaseId: "release-1",
        title: "导出记录",
      });
    });
    await flush(4);
    const opener = document.querySelector<HTMLElement>("[data-aireq-open-agent-documents]");
    expect(opener).toBeTruthy();
    await click(buttonByLabel(document.body, "收起文档"));
    await flush(3);
    expect(box.pane!.isOpen).toBe(false);
    expect(document.activeElement).toBe(opener);
  });
});
