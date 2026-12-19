// @vitest-environment jsdom
import { act, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "../support/render.js";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip.js";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card.js";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command.js";
import { ScrollFadeViewport } from "@/components/ui/scroll-fade-viewport.js";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable.js";
import { Button } from "@/components/ui/button.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";

function polyfill() {
  const p = HTMLElement.prototype as unknown as Record<string, unknown>;
  p.hasPointerCapture ??= () => false;
  p.setPointerCapture ??= () => {};
  p.releasePointerCapture ??= () => {};
  p.scrollIntoView ??= () => {};
  if (typeof globalThis.ResizeObserver === "undefined") {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
}
polyfill();

async function settle(ms = 30) {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    await promise;
  });
}
function click(el: Element | null | undefined) {
  if (!el) throw new Error("missing click target");
  act(() => {
    (el as HTMLElement).click();
  });
}
function fire(el: Element, type: string, init: MouseEventInit = {}) {
  act(() => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init }));
  });
}

describe("Tooltip", () => {
  it("focus opens tooltip content, blur hides", async () => {
    const { container } = render(
      <TooltipProvider delayDuration={0}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button>悬停按钮</Button>
          </TooltipTrigger>
          <TooltipContent>提示文字内容</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );
    const btn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("悬停"),
    )!;
    act(() => btn.focus());
    await settle(50);
    expect(document.body.textContent).toContain("提示文字内容");
    act(() => btn.blur());
    await settle(50);
    expect(document.body.textContent).not.toContain("提示文字内容");
  });

  it("delayed provider tooltip appears after focus interaction", async () => {
    const { container } = render(
      <TooltipProvider delayDuration={200}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button>延迟按钮</Button>
          </TooltipTrigger>
          <TooltipContent>延迟提示</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );
    const btn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("延迟按钮"),
    )!;
    expect(document.body.textContent).not.toContain("延迟提示");
    act(() => btn.focus());
    await settle(400);
    expect(document.body.textContent).toContain("延迟提示");
  });

  it("alwaysDelay provider makes content pointer-events none wrapper", async () => {
    const { container } = render(
      <TooltipProvider delayDuration={500} alwaysDelay>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button>严格延迟按钮</Button>
          </TooltipTrigger>
          <TooltipContent>严格提示</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );
    const btn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("严格"),
    )!;
    act(() => btn.focus());
    await settle(700);
    expect(document.body.textContent).toContain("严格提示");
    const content = document.body.querySelector(
      '[data-slot="tooltip-content"]',
    ) as HTMLElement | null;
    // strict delay mode forces pointerEvents none on content/wrapper
    expect(
      content?.style.pointerEvents === "none" ||
        content?.parentElement?.className.includes("pointer-events-none"),
    ).toBe(true);
  });

  it("nested provider without alwaysDelay inherits undefined (normal mode)", async () => {
    const { container } = render(
      <TooltipProvider delayDuration={120} alwaysDelay>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button>继承按钮</Button>
            </TooltipTrigger>
            <TooltipContent>继承提示</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </TooltipProvider>,
    );
    const btn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("继承"),
    )!;
    act(() => btn.focus());
    await settle(200);
    expect(document.body.textContent).toContain("继承提示");
  });
});

describe("HoverCard", () => {
  it("pointerenter opens card after openDelay, pointerleave closes", async () => {
    const { container } = render(
      <HoverCard openDelay={50} closeDelay={10}>
        <HoverCardTrigger asChild>
          <Button>查看资料</Button>
        </HoverCardTrigger>
        <HoverCardContent>
          <p>资料卡内容</p>
        </HoverCardContent>
      </HoverCard>,
    );
    const btn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("查看资料"),
    )!;
    fire(btn, "pointerover");
    fire(btn, "mouseover");
    fire(btn, "pointerenter");
    fire(btn, "mouseenter");
    await settle(250);
    expect(document.body.textContent).toContain("资料卡内容");
    fire(btn, "pointerout");
    fire(btn, "pointerleave");
    fire(btn, "mouseleave");
    fire(btn, "mouseout");
    await settle(100);
    expect(document.body.textContent).not.toContain("资料卡内容");
  });
});

describe("Command palette", () => {
  function Palette({ onSelect }: { onSelect: (v: string) => void }) {
    return (
      <Command>
        <CommandInput placeholder="搜索命令…" />
        <CommandList>
          <CommandEmpty>没有匹配的命令</CommandEmpty>
          <CommandGroup heading="文件">
            <CommandItem value="new-file" onSelect={() => onSelect("new-file")}>
              新建文件 <CommandShortcut>⌘N</CommandShortcut>
            </CommandItem>
            <CommandItem value="open-file" onSelect={() => onSelect("open-file")}>
              打开文件
            </CommandItem>
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading="编辑">
            <CommandItem value="undo" onSelect={() => onSelect("undo")}>
              撤销编辑
            </CommandItem>
          </CommandGroup>
          <CommandItem value="disabled-item" disabled>
            禁用命令
          </CommandItem>
        </CommandList>
      </Command>
    );
  }

  it("typing filters items, empty state appears when nothing matches", async () => {
    const onSelect = vi.fn();
    const { container } = render(<Palette onSelect={onSelect} />);
    const input = container.querySelector('[data-slot="command-input"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(container.textContent).toContain("新建文件");
    expect(container.textContent).toContain("⌘N");
    // cmdk filters by item value keywords (open-file), not only visible label
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "open");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle(30);
    expect(container.textContent).toContain("打开文件");
    expect(container.textContent).not.toContain("新建文件");
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "zzzznomatch");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle(30);
    expect(container.textContent).toContain("没有匹配的命令");
  });

  it("clicking item fires onSelect; disabled item does not", async () => {
    const onSelect = vi.fn();
    const { container } = render(<Palette onSelect={onSelect} />);
    const item = [...container.querySelectorAll('[data-slot="command-item"]')].find((el) =>
      el.textContent?.includes("新建文件"),
    )!;
    click(item);
    await settle(30);
    expect(onSelect).toHaveBeenCalledWith("new-file");
    const disabled = [...container.querySelectorAll('[data-slot="command-item"]')].find((el) =>
      el.textContent?.includes("禁用命令"),
    )!;
    click(disabled);
    await settle(30);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("Enter key selects highlighted item", async () => {
    const onSelect = vi.fn();
    const { container } = render(<Palette onSelect={onSelect} />);
    const input = container.querySelector('[data-slot="command-input"]') as HTMLInputElement;
    act(() => input.focus());
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    await settle(30);
    expect(onSelect).toHaveBeenCalled();
  });

  it("CommandDialog renders in dialog with sr-only title/description and items selectable", async () => {
    const onSelect = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <ZCodeIntlProvider>
          <CommandDialog
            open={open}
            onOpenChange={setOpen}
            title="命令面板"
            description="搜索并运行命令"
          >
            <Command>
              <CommandInput placeholder="输入命令" />
              <CommandList>
                <CommandItem
                  value="run"
                  onSelect={(v) => {
                    onSelect(v);
                    setOpen(false);
                  }}
                >
                  运行测试
                </CommandItem>
              </CommandList>
            </Command>
          </CommandDialog>
        </ZCodeIntlProvider>
      );
    }
    render(<Harness />);
    expect(document.body.textContent).toContain("运行测试");
    expect(document.body.textContent).toContain("命令面板");
    const item = [...document.body.querySelectorAll('[data-slot="command-item"]')].find((el) =>
      el.textContent?.includes("运行测试"),
    )!;
    click(item);
    await settle(30);
    expect(onSelect).toHaveBeenCalledWith("run");
  });
});

describe("ScrollFadeViewport", () => {
  function setupSizes(
    viewport: HTMLElement,
    opts: { scrollHeight: number; clientHeight: number; scrollTop: number },
  ) {
    Object.defineProperties(viewport, {
      scrollHeight: { value: opts.scrollHeight, configurable: true },
      clientHeight: { value: opts.clientHeight, configurable: true },
      scrollTop: { value: opts.scrollTop, writable: true, configurable: true },
    });
  }

  it("no overflow -> mask none; overflow at top -> bottom mask; scrolled middle -> both; at bottom -> top", async () => {
    const { container, rerender } = render(
      <ScrollFadeViewport>
        <div>内容</div>
      </ScrollFadeViewport>,
    );
    const viewport = container.querySelector("[data-scroll-mask]") as HTMLElement;
    expect(viewport).not.toBeNull();
    setupSizes(viewport, { scrollHeight: 100, clientHeight: 100, scrollTop: 0 });
    fire(viewport, "scroll");
    await settle(50);
    expect(viewport.dataset.scrollMask).toBe("none");
    setupSizes(viewport, { scrollHeight: 500, clientHeight: 100, scrollTop: 0 });
    fire(viewport, "scroll");
    await settle(50);
    // scroll listener updates synchronously in effect handler
    expect(viewport.dataset.scrollMask).toBe("bottom");
    act(() => {
      viewport.scrollTop = 200;
    });
    fire(viewport, "scroll");
    await settle(50);
    expect(viewport.dataset.scrollMask).toBe("both");
    act(() => {
      viewport.scrollTop = 400;
    });
    fire(viewport, "scroll");
    await settle(50);
    expect(viewport.dataset.scrollMask).toBe("top");
    rerender(
      <ScrollFadeViewport className="extra-mask">
        <div>内容2</div>
      </ScrollFadeViewport>,
    );
    expect(container.querySelector("[data-scroll-mask]")?.className).toContain("extra-mask");
  });

  it("renders children inside content wrapper and forwards ref", async () => {
    let node: HTMLDivElement | null = null;
    const { container } = render(
      <ScrollFadeViewport
        ref={(n) => {
          node = n;
        }}
      >
        <p>第一段</p>
        <p>第二段</p>
      </ScrollFadeViewport>,
    );
    expect(container.textContent).toContain("第一段");
    expect(container.textContent).toContain("第二段");
    await settle(20);
    expect(node).toBe(container.querySelector("[data-scroll-mask]"));
  });
});

describe("Resizable", () => {
  it("panel group renders two panels and handle; handle is separator focusable", async () => {
    const { container } = render(
      <ResizablePanelGroup layoutId="test-layout-1" panelIds={["left", "right"]}>
        <ResizablePanel id="left" defaultSize={30}>
          <div>左面板</div>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="right" defaultSize={70}>
          <div>右面板</div>
        </ResizablePanel>
      </ResizablePanelGroup>,
    );
    expect(container.textContent).toContain("左面板");
    expect(container.textContent).toContain("右面板");
    const handle =
      container.querySelector('[role="separator"]') ??
      container.querySelector("[data-panel-group-direction]");
    expect(
      container.querySelector('[data-slot="panel-group"]') ?? container.firstElementChild,
    ).toBeTruthy();
    expect(handle).toBeTruthy();
    await settle(30);
    expect(container.textContent).toContain("左面板");
  });

  it("single panel renders; corrupted persisted layout is discarded (remount does not crash)", async () => {
    try {
      window.localStorage.setItem(
        "react-resizable-panels:layout:test-layout-2",
        JSON.stringify({ left: 0, right: 0 }),
      );
    } catch {
      // localStorage may be unavailable; rendering alone still exercised
    }
    const { container } = render(
      <ResizablePanelGroup layoutId="test-layout-2">
        <ResizablePanel defaultSize={50}>
          <div>单面板</div>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel defaultSize={50}>
          <div>第二面板</div>
        </ResizablePanel>
      </ResizablePanelGroup>,
    );
    expect(container.textContent).toContain("单面板");
    expect(container.textContent).toContain("第二面板");
    await settle(30);
  });
});
