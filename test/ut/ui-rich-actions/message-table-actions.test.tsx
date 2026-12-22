// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "bun:test";
import type { IServiceAccessor } from "../../../packages/services/src/index.js";
import {
  MessageBranch,
  MessageBranchContent,
  MessageBranchPage,
  MessageBranchPrevious,
  MessageBranchSelector,
  MessageResponse,
  type MessageFileLinkTarget,
} from "../../../packages/ui/src/components/ai-elements/message.js";
import { UI_MESSAGES } from "../../../packages/ui/src/i18n/localeMessages.js";
import {
  buttonByLabel,
  click,
  createPlatformMock,
  flushAsync,
  pointer,
  Providers,
  renderWithProviders,
} from "../ui-messages/helpers.js";
import { expectToast } from "./browser-fixtures.js";

it("文件菜单重复打开时，旧的 stat 结果或失败不会改写最新菜单的另存为状态", async () => {
  type Stat = { type: "file" | "directory" };
  const oldFile = Promise.withResolvers<Stat>();
  const oldFailure = Promise.withResolvers<Stat>();
  const stat = vi
    .fn<(request: { path: string }) => Promise<Stat>>()
    .mockReturnValueOnce(oldFile.promise)
    .mockResolvedValueOnce({ type: "directory" })
    .mockReturnValueOnce(oldFailure.promise)
    .mockResolvedValueOnce({ type: "file" });
  const open = vi.fn<(target: MessageFileLinkTarget) => void>();
  const services = { fileService: { stat } } as unknown as IServiceAccessor;
  const { container, platform } = renderWithProviders(
    <MessageResponse workspacePath="F:/workspace" onOpenFileLink={open}>
      {"[**Runbook**](./docs/runbook.md:7)"}
    </MessageResponse>,
    { services },
  );
  const trigger = container.querySelector("button")!;
  expect(trigger.textContent).toBe("Runbook");
  const openMenu = () =>
    act(() => {
      trigger.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
  const menuItem = (id: string) =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (item) => item.textContent?.trim() === UI_MESSAGES[id],
    );
  const closeMenu = async () => {
    const active = menuItem("common.open")!;
    act(() => {
      active.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await flushAsync();
    expect(document.querySelector('[role="menu"]')).toBeNull();
  };

  openMenu();
  await closeMenu();
  openMenu();
  await flushAsync();
  await act(async () => {
    oldFile.resolve({ type: "file" });
  });
  expect(menuItem("fileActions.saveAs")).toBeUndefined();
  click(menuItem("fileActions.copyRelativePath")!);
  await flushAsync();
  expect(platform.writeClipboardText.mock.calls).toEqual([["docs/runbook.md"]]);
  expect(open).not.toHaveBeenCalled();

  openMenu();
  await closeMenu();
  openMenu();
  await flushAsync();
  expect(menuItem("fileActions.saveAs")).toBeDefined();
  await act(async () => {
    oldFailure.reject(new Error("stale request"));
  });
  expect(menuItem("fileActions.saveAs")).toBeDefined();
  click(menuItem("common.open")!);
  expect(open.mock.calls[0]?.[0]).toMatchObject({
    label: "Runbook",
    relativePath: "docs/runbook.md",
  });
  expect(stat).toHaveBeenCalledTimes(4);
});

it("显式目录链接把目录类型交给打开回调", () => {
  const open = vi.fn<(target: MessageFileLinkTarget) => void>();
  const { container } = renderWithProviders(
    <MessageResponse workspacePath="F:/workspace" onOpenFileLink={open}>
      {"[Reference files](./reference/)"}
    </MessageResponse>,
  );
  click(container.querySelector("button")!);
  expect(open.mock.calls[0]?.[0]).toMatchObject({
    label: "Reference files",
    relativePath: "reference",
    pathKind: "directory",
  });
});

it("从中间分支选择上一条回到第一条而非绕到末尾", () => {
  const changed = vi.fn<(index: number) => void>();
  const { container } = renderWithProviders(
    <MessageBranch defaultBranch={1} onBranchChange={changed}>
      <MessageBranchContent>
        <p key="a" data-variant="original">
          Original render
        </p>
        <p key="b">Second render</p>
        <p key="c">Third render</p>
      </MessageBranchContent>
      <MessageBranchSelector>
        <MessageBranchPrevious />
        <MessageBranchPage />
      </MessageBranchSelector>
    </MessageBranch>,
  );
  expect(container.textContent).toContain("2 of 3");
  click(buttonByLabel(container, "Previous branch"));
  expect(changed.mock.calls).toEqual([[0]]);
  expect(container.textContent).toContain("1 of 3");
  expect(container.querySelector('[data-variant="original"]')!.closest(".hidden")).toBeNull();
});

it("流式文本保留已上屏的行内代码，并将后续词的浮现和收尾分开", () => {
  const clock = vi.spyOn(performance, "now");
  let time = 100;
  clock.mockImplementation(() => time);
  try {
    const view = renderWithProviders(<MessageResponse streaming>{"Run `stage`"}</MessageResponse>);
    const firstCode = view.container.querySelector("code");
    expect(firstCode?.textContent).toBe("stage");
    const update = (text: string, streaming = true) => {
      time += 30;
      view.rerender(
        <Providers platform={view.platform}>
          <MessageResponse streaming={streaming}>{text}</MessageResponse>
        </Providers>,
      );
    };
    update("Run `stage` with options");
    expect(view.container.querySelector("code")).toBe(firstCode);
    expect(firstCode?.getAttribute("data-zcode-reveal")).toBe("settled");
    update("Run `stage` with options and flags");
    const queued = Array.from(
      view.container.querySelectorAll<HTMLElement>('[data-zcode-reveal="new"]'),
    );
    expect(queued.map((node) => node.textContent)).toEqual(["and", "flags"]);
    const delays = queued.map((node) =>
      Number.parseFloat(node.style.getPropertyValue("--zcode-reveal-delay")),
    );
    expect(delays[0]).toBeGreaterThanOrEqual(0);
    expect(delays[1]).toBeGreaterThan(delays[0]!);
    update("Run `stage` with options and flags", false);
    expect(view.container.textContent).toBe("Run stage with options and flags");
    expect(view.container.querySelectorAll("[data-zcode-reveal]")).toHaveLength(0);
  } finally {
    clock.mockRestore();
  }
});

it("表格复制收到非 Error 的系统拒绝时显示原始原因，再复制使用更新后的单元格", async () => {
  const platform = createPlatformMock();
  platform.writeClipboardText.mockRejectedValueOnce("clipboard lease expired");
  const first = "| Task | State |\n| --- | --- |\n| Build | Pending |";
  const revised = "| Task | State |\n| --- | --- |\n| Build | Passed |";
  const view = renderWithProviders(<MessageResponse>{first}</MessageResponse>, { platform });
  const copyLabel = UI_MESSAGES["markdownTable.copyMarkdown"]!;
  click(buttonByLabel(view.container, copyLabel));
  await expectToast((text) => {
    expect(text).toContain(
      UI_MESSAGES["markdownTable.copyFailed"]!.replace("{error}", "clipboard lease expired"),
    );
    expect(text).not.toContain(UI_MESSAGES["markdownTable.copySucceeded"]);
  });
  view.rerender(
    <Providers platform={platform}>
      <MessageResponse>{revised}</MessageResponse>
    </Providers>,
  );
  click(buttonByLabel(view.container, copyLabel));
  await expectToast((text) => expect(text).toContain<unknown>(UI_MESSAGES["markdownTable.copySucceeded"]));
  expect(platform.writeClipboardText.mock.calls).toEqual([[first], [revised]]);
});

function installLayoutObservers() {
  const observers = new Map<
    ResizeObserver,
    { notify: ResizeObserverCallback; targets: Set<Element> }
  >();
  class TestResizeObserver implements ResizeObserver {
    constructor(notify: ResizeObserverCallback) {
      observers.set(this, { notify, targets: new Set() });
    }
    observe(target: Element) {
      observers.get(this)?.targets.add(target);
    }
    unobserve(target: Element) {
      observers.get(this)?.targets.delete(target);
    }
    disconnect() {
      observers.delete(this);
    }
  }
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  return observers;
}

it("表格取消拖拽后释放指针；尺寸变化钳制滚动、移除已无用的滚动区并放行纵向滚轮", async () => {
  let tableWidth = 1000;
  const rect = HTMLElement.prototype.getBoundingClientRect;
  const layout = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      const width = this.matches('table[data-streamdown="table"]')
        ? tableWidth
        : this.matches("[data-markdown-table-frame], [data-markdown-table-virtual-scroll-track]")
          ? 200
          : undefined;
      if (width === undefined) return rect.call(this);
      return {
        x: 0,
        y: 0,
        left: 0,
        right: width,
        width,
        top: 0,
        bottom: 60,
        height: 60,
        toJSON: () => ({}),
      };
    });
  const observers = installLayoutObservers();
  try {
    const view = renderWithProviders(
      <MessageResponse>{"| Name | Status |\n| --- | --- |\n| Build | Ready |"}</MessageResponse>,
    );
    const table = view.container.querySelector("table")!;
    const viewport = view.container.querySelector<HTMLElement>("[data-markdown-table-viewport]")!;
    const track = view.container.querySelector("[data-markdown-table-virtual-scroll-track]")!;
    const thumb = track.firstElementChild as HTMLElement;
    let capture: number | undefined;
    thumb.setPointerCapture = (id) => {
      capture = id;
    };
    thumb.hasPointerCapture = (id) => capture === id;
    thumb.releasePointerCapture = () => {
      capture = undefined;
    };
    expect(viewport.tabIndex).toBe(0);
    const verticalWheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 30 });
    act(() => {
      viewport.dispatchEvent(verticalWheel);
    });
    expect(verticalWheel.defaultPrevented).toBe(false);
    expect(viewport.scrollLeft).toBe(0);
    pointer(thumb, "pointerdown", 10);
    expect(capture).toBe(1);
    pointer(thumb, "pointermove", 110);
    expect(viewport.scrollLeft).toBe(500);
    pointer(thumb, "pointercancel", 110);
    expect(capture).toBeUndefined();
    pointer(thumb, "pointermove", 170);
    expect(viewport.scrollLeft).toBe(500);

    const resizeTable = async (width: number) => {
      tableWidth = width;
      await act(async () => {
        for (const [observer, { notify, targets }] of observers)
          if (targets.has(table)) notify([], observer);
        const frame = Promise.withResolvers<number>();
        requestAnimationFrame(frame.resolve);
        await frame.promise;
      });
    };
    await resizeTable(450);
    expect(viewport.scrollLeft).toBe(250);
    expect(viewport.querySelector("td")?.textContent).toBe("Build");
    await resizeTable(200);
    expect(viewport.scrollLeft).toBe(0);
    expect(viewport.hasAttribute("tabindex")).toBe(false);
    expect(track.parentElement?.getAttribute("aria-hidden")).toBe("true");
    for (const deltaX of [0, 40]) {
      const wheel = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaX,
        deltaY: 30,
      });
      act(() => {
        viewport.dispatchEvent(wheel);
      });
      expect(wheel.defaultPrevented).toBe(false);
      expect(viewport.scrollLeft).toBe(0);
    }
    view.unmount();
    expect(observers.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
    layout.mockRestore();
  }
});

it("聊天输入栏延后挂载或替换后，长表吸底横滚条始终避让当前输入栏", async () => {
  const observers = installLayoutObservers();
  let dockHeight = 40;
  const rect = HTMLElement.prototype.getBoundingClientRect;
  const layout = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      let width = 800;
      let height: number;
      if (this.matches('table[data-streamdown="table"]')) {
        width = 1000;
        height = 600;
      } else if (this.matches("[data-markdown-table-layout-root]")) {
        height = 400;
      } else if (this.matches("[data-markdown-table-frame]")) {
        width = 380;
        height = 500;
      } else if (this.matches("[data-markdown-table-virtual-scroll-visible]")) {
        width = 380;
        height = 20;
      } else if (this.matches("[data-v4-composer-dock]")) {
        height = dockHeight;
      } else {
        return rect.call(this);
      }
      return {
        x: 0,
        y: 0,
        left: 0,
        right: width,
        width,
        top: 0,
        bottom: height,
        height,
        toJSON: () => ({}),
      };
    });
  const conversation = (dockKey?: string) => (
    <div data-markdown-table-layout-root="true">
      <MessageResponse>{"| Milestone |\n| --- |\n| Review |"}</MessageResponse>
      {dockKey && (
        <div key={dockKey} data-v4-composer-dock="true">
          <textarea aria-label={dockKey} />
        </div>
      )}
    </div>
  );
  try {
    const view = renderWithProviders(conversation());
    const scrollbar = view.container.querySelector<HTMLElement>(
      '[data-markdown-table-virtual-scroll-visible="true"]',
    )!;
    expect(scrollbar.style.transform).toBe("translateY(-100px)");

    view.rerender(<Providers platform={view.platform}>{conversation("Draft")}</Providers>);
    await vi.waitFor(async () => {
      await flushAsync(1);
      expect(scrollbar.style.transform).toBe("translateY(-140px)");
    });

    dockHeight = 64;
    view.rerender(<Providers platform={view.platform}>{conversation("Reply")}</Providers>);
    const dock = view.container.querySelector<HTMLElement>("[data-v4-composer-dock]")!;
    await vi.waitFor(async () => {
      await flushAsync(1);
      expect(scrollbar.style.transform).toBe("translateY(-164px)");
    });

    dockHeight = 96;
    await act(async () => {
      for (const [observer, { notify, targets }] of observers)
        if (targets.has(dock)) notify([], observer);
      const frame = Promise.withResolvers<number>();
      requestAnimationFrame(frame.resolve);
      await frame.promise;
    });
    expect(scrollbar.style.transform).toBe("translateY(-196px)");
    view.unmount();
  } finally {
    layout.mockRestore();
    vi.unstubAllGlobals();
  }
});
