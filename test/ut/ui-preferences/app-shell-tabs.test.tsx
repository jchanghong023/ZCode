// @vitest-environment jsdom
import { DndContext } from "@dnd-kit/core";
import { SortableContext, horizontalListSortingStrategy } from "@dnd-kit/sortable";
import { afterEach, describe, expect, it, vi, type Mock } from "bun:test";
import { render } from "../support/render.js";
import {
  SidePaneTabPresentationDragOverlay,
  SortableSidePaneTabPresentation,
  type SidePaneTabPresentationProps,
} from "../../../packages/ui/src/app-shell/SidePaneTabTrigger.js";
import { SidePaneTabTitleTooltip } from "../../../packages/ui/src/app-shell/SidePaneTabTitleTooltip.js";
import { Tabs, TabsList } from "../../../packages/ui/src/components/ui/tabs.js";
import {
  byText,
  click,
  contextMenu,
  flush,
  keydown,
  pickItem,
  pointer,
  polyfillDom,
  wrapIntl,
} from "./harness.js";

polyfillDom();

interface TabHandlers {
  onActivateTab: Mock<(tabId: string) => void>;
  onCloseTab: Mock<(tabId: string) => void>;
  onCloseOtherTabs: Mock<(tabId: string) => void>;
  onCloseAllTabs: Mock<() => void>;
  onMoveTab: Mock<(tabId: string, direction: -1 | 1) => void>;
}

function makeHandlers(): TabHandlers {
  return {
    onActivateTab: vi.fn<(tabId: string) => void>(),
    onCloseTab: vi.fn<(tabId: string) => void>(),
    onCloseOtherTabs: vi.fn<(tabId: string) => void>(),
    onCloseAllTabs: vi.fn<() => void>(),
    onMoveTab: vi.fn<(tabId: string, direction: -1 | 1) => void>(),
  };
}

function tabProps(
  handlers: TabHandlers,
  overrides: Partial<SidePaneTabPresentationProps> = {},
): SidePaneTabPresentationProps {
  return {
    id: "tab-1",
    title: "需求文档",
    accessibleTitle: "需求文档（已完成）",
    icon: <span data-testid="tab-icon">图标</span>,
    badge: <span data-testid="tab-badge">3</span>,
    titlePrefix: "文档",
    closeTabLabel: "关闭标签页",
    closeTabMenuLabel: "关闭此标签",
    closeOtherTabsLabel: "关闭其他标签",
    closeAllTabsLabel: "关闭全部标签",
    moveTabLeftLabel: "左移",
    moveTabRightLabel: "右移",
    isActive: true,
    canCloseOtherTabs: true,
    canMoveLeft: true,
    canMoveRight: true,
    ...handlers,
    ...overrides,
  };
}

function renderTab(props: SidePaneTabPresentationProps) {
  return render(
    wrapIntl(
      <DndContext>
        <SortableContext items={[props.id]} strategy={horizontalListSortingStrategy}>
          <Tabs value={props.isActive ? props.id : "some-other-tab"}>
            <TabsList>
              <SortableSidePaneTabPresentation {...props} />
            </TabsList>
          </Tabs>
        </SortableContext>
      </DndContext>,
    ),
  );
}

function tabElement(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>("[data-side-pane-tab-id='tab-1']")!;
}

function closeButton(container: HTMLElement): HTMLButtonElement {
  return Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.getAttribute("aria-label") === "关闭标签页",
  )!;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("SortableSidePaneTabPresentation rendering", () => {
  it("renders icon, prefix, title and badge with the accessible title as aria-label", () => {
    const { container } = renderTab(tabProps(makeHandlers()));
    const tab = tabElement(container);
    expect(tab.getAttribute("aria-label")).toBe("需求文档（已完成）");
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(tab.getAttribute("data-state")).toBe("active");
    expect(container.querySelector("[data-testid='tab-icon']")?.textContent).toBe("图标");
    expect(container.querySelector("[data-testid='tab-badge']")?.textContent).toBe("3");
    expect(container.textContent).toContain("文档");
    expect(container.textContent).toContain("需求文档");
  });

  it("falls back to the visible title as aria-label and reports inactive state", () => {
    const { container } = renderTab(
      tabProps(makeHandlers(), {
        isActive: false,
        accessibleTitle: undefined,
        titlePrefix: undefined,
      }),
    );
    const tab = tabElement(container);
    expect(tab.getAttribute("aria-label")).toBe("需求文档");
    expect(tab.getAttribute("aria-selected")).toBe("false");
    expect(tab.getAttribute("data-state")).toBe("inactive");
    // 未激活时关闭钮默认隐藏（hover/focus 才显形）
    expect(closeButton(container).className).toContain("opacity-0");
  });

  it("propagates trigger and panel ids", () => {
    const { container } = renderTab(
      tabProps(makeHandlers(), { triggerId: "trigger-1", panelId: "panel-1" }),
    );
    const tab = tabElement(container);
    expect(tab.id).toBe("trigger-1");
    expect(tab.getAttribute("aria-controls")).toBe("panel-1");
  });

  it("active tab keeps its close button visible", () => {
    const { container } = renderTab(tabProps(makeHandlers(), { isActive: true }));
    expect(closeButton(container).className).not.toContain("opacity-0");
  });
});

describe("SortableSidePaneTabPresentation activation", () => {
  it("clicking the tab activates it with its id", () => {
    const handlers = makeHandlers();
    const { container } = renderTab(tabProps(handlers));
    click(tabElement(container));
    expect(handlers.onActivateTab).toHaveBeenCalledWith("tab-1");
    expect(handlers.onCloseTab).not.toHaveBeenCalled();
  });

  it("Enter and Space activate the tab, other keys do not", () => {
    const handlers = makeHandlers();
    const { container } = renderTab(tabProps(handlers));
    const tab = tabElement(container);
    keydown(tab, "Enter");
    expect(handlers.onActivateTab).toHaveBeenCalledTimes(1);
    keydown(tab, " ");
    expect(handlers.onActivateTab).toHaveBeenCalledTimes(2);
    keydown(tab, "a");
    keydown(tab, "ArrowRight");
    expect(handlers.onActivateTab).toHaveBeenCalledTimes(2);
    expect(handlers.onActivateTab).toHaveBeenCalledWith("tab-1");
  });

  it("keyboard events originating from inner controls do not activate the tab", () => {
    const handlers = makeHandlers();
    const { container } = renderTab(tabProps(handlers));
    keydown(closeButton(container), "Enter");
    expect(handlers.onActivateTab).not.toHaveBeenCalled();
  });

  it("mouse down alone does not activate (activation is click-driven)", () => {
    const handlers = makeHandlers();
    const { container } = renderTab(tabProps(handlers));
    pointer(tabElement(container), "pointerdown", {});
    expect(handlers.onActivateTab).not.toHaveBeenCalled();
  });
});

describe("SortableSidePaneTabPresentation closing", () => {
  it("close button closes without activating", () => {
    const handlers = makeHandlers();
    const { container } = renderTab(tabProps(handlers, { isActive: false }));
    click(closeButton(container));
    expect(handlers.onCloseTab).toHaveBeenCalledWith("tab-1");
    expect(handlers.onActivateTab).not.toHaveBeenCalled();
  });

  it("middle click closes via auxclick without activating first", () => {
    const handlers = makeHandlers();
    const { container } = renderTab(tabProps(handlers, { isActive: false }));
    const tab = tabElement(container);
    // button=1 的 click 应被拦截，不激活
    pointer(tab, "click", { button: 1 });
    expect(handlers.onActivateTab).not.toHaveBeenCalled();
    expect(handlers.onCloseTab).not.toHaveBeenCalled();
    pointer(tab, "auxclick", { button: 1 });
    expect(handlers.onCloseTab).toHaveBeenCalledWith("tab-1");
    expect(handlers.onActivateTab).not.toHaveBeenCalled();
  });

  it("left auxclick does nothing", () => {
    const handlers = makeHandlers();
    const { container } = renderTab(tabProps(handlers));
    pointer(tabElement(container), "auxclick", { button: 0 });
    expect(handlers.onCloseTab).not.toHaveBeenCalled();
  });
});

describe("SortableSidePaneTabPresentation context menu", () => {
  it("right-click opens the menu with close actions and triggers them", async () => {
    const handlers = makeHandlers();
    const { container } = renderTab(tabProps(handlers));
    contextMenu(tabElement(container));
    await flush();
    expect(byText(document.body, "关闭此标签", "[role='menuitem']")).toBeTruthy();
    pickItem(byText(document.body, "关闭其他标签", "[role='menuitem']"));
    await flush();
    expect(handlers.onCloseOtherTabs).toHaveBeenCalledWith("tab-1");
  });

  it("close-all menu item invokes the close-all handler", async () => {
    const handlers = makeHandlers();
    const { container } = renderTab(tabProps(handlers));
    contextMenu(tabElement(container));
    await flush();
    pickItem(byText(document.body, "关闭全部标签", "[role='menuitem']"));
    await flush();
    expect(handlers.onCloseAllTabs).toHaveBeenCalledTimes(1);
  });

  it("disables close-others when there is nothing else to close", async () => {
    const handlers = makeHandlers();
    const { container } = renderTab(tabProps(handlers, { canCloseOtherTabs: false }));
    contextMenu(tabElement(container));
    await flush();
    const item = byText(document.body, "关闭其他标签", "[role='menuitem']");
    expect(item.getAttribute("data-disabled")).not.toBeNull();
    expect(item.getAttribute("aria-disabled")).toBe("true");
  });

  it("move items appear only with a move handler and labels, and honor direction/disabled", async () => {
    const handlers = makeHandlers();
    const { container } = renderTab(tabProps(handlers, { canMoveLeft: false, canMoveRight: true }));
    contextMenu(tabElement(container));
    await flush();
    const left = byText(document.body, "左移", "[role='menuitem']");
    expect(left.getAttribute("aria-disabled")).toBe("true");
    pickItem(byText(document.body, "右移", "[role='menuitem']"));
    await flush();
    expect(handlers.onMoveTab).toHaveBeenCalledWith("tab-1", 1);
  });

  it("move items are absent without onMoveTab", async () => {
    const handlers = makeHandlers();
    const { container } = renderTab(
      tabProps(handlers, {
        onMoveTab: undefined,
        moveTabLeftLabel: undefined,
        moveTabRightLabel: undefined,
      }),
    );
    contextMenu(tabElement(container));
    await flush();
    expect(document.body.textContent).not.toContain("左移");
    expect(document.body.textContent).not.toContain("右移");
  });
});

describe("SidePaneTabPresentationDragOverlay", () => {
  it("renders the same content without a close button", () => {
    const { container } = render(
      wrapIntl(
        <SidePaneTabPresentationDragOverlay
          title="拖拽中标题"
          titlePrefix="文件"
          icon={<span data-testid="drag-icon">i</span>}
          badge={<span data-testid="drag-badge">9</span>}
        />,
      ),
    );
    expect(container.textContent).toContain("拖拽中标题");
    expect(container.textContent).toContain("文件");
    expect(container.querySelector("[data-testid='drag-icon']")).not.toBeNull();
    expect(container.querySelector("[data-testid='drag-badge']")?.textContent).toBe("9");
    expect(container.querySelector("button")).toBeNull();
  });
});

describe("SidePaneTabTitleTooltip", () => {
  it("shows the title after the hover delay and hides it while dragging", async () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      wrapIntl(
        <SidePaneTabTitleTooltip title="完整标签标题" isDragging={false}>
          <button type="button">标签</button>
        </SidePaneTabTitleTooltip>,
      ),
    );
    const trigger = container.querySelector<HTMLButtonElement>("button")!;
    trigger.focus();
    await vi.advanceTimersByTimeAsync(1600);
    expect(document.body.textContent).toContain("完整标签标题");

    rerender(
      wrapIntl(
        <SidePaneTabTitleTooltip title="完整标签标题" isDragging>
          <button type="button">标签</button>
        </SidePaneTabTitleTooltip>,
      ),
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(document.body.querySelector("[role='tooltip']")?.textContent ?? "").not.toContain(
      "完整标签标题",
    );
  });

  it("never opens while dragging even after the delay", async () => {
    vi.useFakeTimers();
    const { container } = render(
      wrapIntl(
        <SidePaneTabTitleTooltip title="拖拽时标题" isDragging>
          <button type="button">标签</button>
        </SidePaneTabTitleTooltip>,
      ),
    );
    container.querySelector<HTMLButtonElement>("button")!.focus();
    await vi.advanceTimersByTimeAsync(2000);
    expect(document.body.querySelector("[role='tooltip']")).toBeNull();
  });
});
