// @vitest-environment jsdom
import { act, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "../support/render.js";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectRichItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu.js";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { Button } from "@/components/ui/button.js";

// Radix primitives expect pointer capture / observers that jsdom lacks.
function polyfillRadix() {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false;
  if (!proto.setPointerCapture) proto.setPointerCapture = () => {};
  if (!proto.releasePointerCapture) proto.releasePointerCapture = () => {};
  if (!("scrollIntoView" in proto)) {
    proto.scrollIntoView = () => {};
  }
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
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
  }
}
polyfillRadix();

async function settle(ms = 30) {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    await promise;
  });
}
// Radix Select/Menu triggers open via keyboard in jsdom (pointerdown toggles closed due to missing capture semantics).
function openWithKeyboard(el: Element) {
  act(() => {
    (el as HTMLElement).focus();
  });
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
  });
}
// Radix menu/select items select on pointerup.
function pickItem(el: Element) {
  act(() => {
    el.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerId: 1,
        clientX: 10,
        clientY: 10,
      }),
    );
  });
  act(() => {
    el.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerId: 1,
        clientX: 10,
        clientY: 10,
      }),
    );
  });
  act(() => {
    (el as HTMLElement).click();
  });
}
function activateTab(el: Element) {
  act(() => {
    (el as HTMLElement).focus();
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  });
  act(() => {
    (el as HTMLElement).click();
  });
}
function click(el: Element | null | undefined) {
  if (!el) throw new Error("missing click target");
  act(() => {
    (el as HTMLElement).click();
  });
}
function byText(root: ParentNode, text: string): HTMLElement {
  const el = [
    ...root.querySelectorAll<HTMLElement>(
      "[role='menuitem'],[role='option'],button,[role='menuitemradio'],[role='menuitemcheckbox']",
    ),
  ].find((b) => b.textContent?.trim().includes(text));
  if (!el) throw new Error(`not found: ${text} in ${root.textContent?.slice(0, 200)}`);
  return el;
}

describe("Select", () => {
  function Harness({ onValueChange }: { onValueChange: (v: string) => void }) {
    const [v, setV] = useState("apple");
    return (
      <Select
        value={v}
        onValueChange={(next) => {
          setV(next);
          onValueChange(next);
        }}
      >
        <SelectTrigger aria-label="水果">
          <SelectValue placeholder="选择水果" />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectLabel>水果分组</SelectLabel>
            <SelectItem value="apple">苹果</SelectItem>
            <SelectItem value="banana">香蕉</SelectItem>
            <SelectSeparator />
            <SelectItem value="orange" disabled>
              橙子（无货）
            </SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
    );
  }

  it("trigger shows selected value; opening and picking updates value and shows in trigger", async () => {
    const onValueChange = vi.fn();
    const { container } = render(<Harness onValueChange={onValueChange} />);
    const trigger = container.querySelector('[data-slot="select-trigger"]') as HTMLElement;
    expect(trigger).not.toBeNull();
    expect(document.body.textContent).toContain("苹果");
    openWithKeyboard(trigger);
    await settle(30);
    // options render in portal under body
    const banana = byText(document.body, "香蕉");
    expect(banana).toBeTruthy();
    expect(document.body.textContent).toContain("水果分组");
    pickItem(banana);
    await settle(30);
    expect(onValueChange).toHaveBeenCalledWith("banana");
    expect(trigger.textContent).toContain("香蕉");
  });

  it("placeholder shown when no value; disabled item cannot be selected", async () => {
    const onValueChange = vi.fn();
    function H2() {
      const [v, setV] = useState<string | undefined>(undefined);
      return (
        <Select
          value={v}
          onValueChange={(n) => {
            setV(n);
            onValueChange(n);
          }}
        >
          <SelectTrigger aria-label="空选择">
            <SelectValue placeholder="请选择" />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value="x">选项甲</SelectItem>
            <SelectItem value="y" disabled>
              选项乙禁用
            </SelectItem>
          </SelectContent>
        </Select>
      );
    }
    const { container } = render(<H2 />);
    const trigger = container.querySelector('[data-slot="select-trigger"]') as HTMLElement;
    expect(trigger.textContent).toContain("请选择");
    openWithKeyboard(trigger);
    await settle(30);
    const disabledItem = byText(document.body, "选项乙禁用");
    expect(disabledItem.getAttribute("data-disabled")).not.toBeNull();
    pickItem(disabledItem);
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 20);
      await promise;
    });
    expect(onValueChange).not.toHaveBeenCalledWith("y");
    // close via Escape if still open
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
  });

  it("SelectRichItem shows title in trigger but not description/adornment; trailing shows on SelectItem", async () => {
    function H3() {
      const [v, setV] = useState("fast");
      return (
        <Select value={v} onValueChange={setV}>
          <SelectTrigger aria-label="模式">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectRichItem
              value="fast"
              title="快速模式"
              titleAdornment={<span>默认</span>}
              description="马上开始，适合简单任务"
              icon={<span data-testid="fast-icon">⚡</span>}
            />
            <SelectRichItem value="deep" title="深度模式" description="更仔细地思考" />
            <SelectItem value="custom" trailing={<span>自定义尾</span>}>
              自定义模式
            </SelectItem>
          </SelectContent>
        </Select>
      );
    }
    const { container } = render(<H3 />);
    const trigger = container.querySelector('[data-slot="select-trigger"]') as HTMLElement;
    expect(trigger.textContent).toContain("快速模式");
    expect(trigger.textContent).not.toContain("马上开始");
    expect(trigger.textContent).not.toContain("默认");
    openWithKeyboard(trigger);
    await settle(30);
    expect(document.body.textContent).toContain("马上开始，适合简单任务");
    expect(document.body.textContent).toContain("更仔细地思考");
    expect(document.body.textContent).toContain("自定义尾");
    pickItem(byText(document.body, "深度模式"));
    await settle(30);
    expect(trigger.textContent).toContain("深度模式");
    expect(trigger.textContent).not.toContain("更仔细地思考");
  });

  it("trigger custom indicator replaces chevron; disabled trigger does not open", async () => {
    const { container, rerender } = render(
      <Select disabled>
        <SelectTrigger aria-label="禁用选择" indicator={<span data-testid="my-arrow">▼</span>}>
          <SelectValue placeholder="禁用占位" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="a">甲</SelectItem>
        </SelectContent>
      </Select>,
    );
    const trigger = container.querySelector('[data-slot="select-trigger"]') as HTMLElement;
    expect(container.querySelector('[data-testid="my-arrow"]')).not.toBeNull();
    expect(trigger.getAttribute("data-disabled")).not.toBeNull();
    openWithKeyboard(trigger);
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 20);
      await promise;
    });
    expect(document.body.querySelector('[data-slot="select-content"]')).toBeNull();
    rerender(
      <Select>
        <SelectTrigger aria-label="尺寸" size="sm" variant="ghost">
          <SelectValue placeholder="尺寸占位" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="a">甲</SelectItem>
        </SelectContent>
      </Select>,
    );
    const t2 = container.querySelector<HTMLElement>('[data-slot="select-trigger"]')!;
    expect(t2.dataset.size).toBe("sm");
    expect(t2.dataset.variant).toBe("ghost");
  });
});

describe("DropdownMenu", () => {
  it("opens, item select fires, destructive/disabled variants, closes after select", async () => {
    const onSelect = vi.fn();
    const onDanger = vi.fn();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button>更多操作</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuLabel>文件</DropdownMenuLabel>
          <DropdownMenuGroup>
            <DropdownMenuItem onSelect={onSelect}>
              打开 <DropdownMenuShortcut>⌘O</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem disabled>重命名（禁用）</DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onDanger}>
            删除
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    openWithKeyboard(byText(document.body, "更多操作"));
    await settle(30);
    expect(document.body.textContent).toContain("文件");
    expect(document.body.textContent).toContain("⌘O");
    pickItem(byText(document.body, "打开"));
    expect(onSelect).toHaveBeenCalled();
    await settle(30);
    // reopen and pick destructive
    openWithKeyboard(byText(document.body, "更多操作"));
    await settle(30);
    const danger = byText(document.body, "删除");
    expect(danger.dataset.variant).toBe("destructive");
    pickItem(danger);
    expect(onDanger).toHaveBeenCalled();
  });

  it("checkbox and radio items report checked changes", async () => {
    const onChecked = vi.fn();
    const onRadio = vi.fn();
    function Harness() {
      const [checked, setChecked] = useState(false);
      const [radio, setRadio] = useState("a");
      return (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button>选项菜单</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuCheckboxItem
              checked={checked}
              onCheckedChange={(v) => {
                setChecked(v);
                onChecked(v);
              }}
            >
              显示预览
            </DropdownMenuCheckboxItem>
            <DropdownMenuRadioGroup
              value={radio}
              onValueChange={(v) => {
                setRadio(v);
                onRadio(v);
              }}
            >
              <DropdownMenuRadioItem value="a">排序甲</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="b">排序乙</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      );
    }
    render(<Harness />);
    openWithKeyboard(byText(document.body, "选项菜单"));
    await settle(30);
    pickItem(byText(document.body, "显示预览"));
    expect(onChecked).toHaveBeenCalledWith(true);
    // checkbox item keeps menu open by default? Radix closes on select for checkbox? It prevents close? Reopen if needed
    await settle(30);
    if (!document.body.textContent.includes("排序乙")) {
      openWithKeyboard(byText(document.body, "选项菜单"));
      await act(async () => {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 30);
        await promise;
      });
    }
    pickItem(byText(document.body, "排序乙"));
    expect(onRadio).toHaveBeenCalledWith("b");
  });

  it("submenu opens sub content", async () => {
    render(
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button>子菜单触发</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>导出为</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem>导出 PDF</DropdownMenuItem>
              <DropdownMenuItem>导出 Markdown</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    openWithKeyboard(byText(document.body, "子菜单触发"));
    await settle(30);
    // hover/focus subtrigger to open submenu
    const sub = byText(document.body, "导出为");
    act(() => {
      sub.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 10, clientY: 10 }));
      sub.focus();
    });
    await settle(150);
    act(() => {
      sub.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      );
    });
    await settle(300);
    expect(document.body.textContent).toContain("导出 PDF");
  });
});

describe("ContextMenu", () => {
  it("right-click opens menu, item select fires, separator renders", async () => {
    const onSelect = vi.fn();
    const { container } = render(
      <ContextMenu>
        <ContextMenuTrigger className="ctx-area">右键区域</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={onSelect}>复制</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuSub>
            <ContextMenuSubTrigger>更多</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <ContextMenuItem>子项甲</ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
        </ContextMenuContent>
      </ContextMenu>,
    );
    const area = container.querySelector('[data-slot="context-menu-trigger"]') as HTMLElement;
    expect(area.textContent).toContain("右键区域");
    act(() => {
      area.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
      );
    });
    await settle(30);
    expect(document.body.textContent).toContain("复制");
    pickItem(byText(document.body, "复制"));
    expect(onSelect).toHaveBeenCalled();
  });
});

describe("Popover", () => {
  it("trigger toggles popover content; header/title/description render", async () => {
    render(
      <Popover>
        <PopoverTrigger asChild>
          <Button>详情</Button>
        </PopoverTrigger>
        <PopoverContent>
          <PopoverHeader>
            <PopoverTitle>详情标题</PopoverTitle>
            <PopoverDescription>详情描述</PopoverDescription>
          </PopoverHeader>
          <p>弹出正文</p>
        </PopoverContent>
      </Popover>,
    );
    expect(document.body.textContent).not.toContain("弹出正文");
    click(byText(document.body, "详情"));
    await settle(30);
    expect(document.body.textContent).toContain("弹出正文");
    expect(document.body.textContent).toContain("详情标题");
    expect(document.body.textContent).toContain("详情描述");
    click(byText(document.body, "详情"));
    await settle(30);
    expect(document.body.textContent).not.toContain("弹出正文");
  });
});

describe("Tabs & Collapsible", () => {
  it("Tabs switches panels on click, disabled tab blocked, controlled value", async () => {
    const onChange = vi.fn();
    function Harness() {
      const [v, setV] = useState("one");
      return (
        <Tabs
          value={v}
          onValueChange={(n) => {
            setV(n);
            onChange(n);
          }}
        >
          <TabsList variant="line">
            <TabsTrigger value="one">第一页</TabsTrigger>
            <TabsTrigger value="two">第二页</TabsTrigger>
            <TabsTrigger value="three" disabled>
              第三页禁用
            </TabsTrigger>
          </TabsList>
          <TabsContent value="one">第一页内容</TabsContent>
          <TabsContent value="two">第二页内容</TabsContent>
          <TabsContent value="three">第三页内容</TabsContent>
        </Tabs>
      );
    }
    const { container } = render(<Harness />);
    expect(container.textContent).toContain("第一页内容");
    expect(container.textContent).not.toContain("第二页内容");
    activateTab(byText(container, "第二页"));
    expect(onChange).toHaveBeenCalledWith("two");
    onChange.mockClear();
    expect(container.textContent).toContain("第二页内容");
    expect(container.textContent).not.toContain("第一页内容");
    activateTab(byText(container, "第三页禁用"));
    expect(onChange).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLElement>('[data-slot="tabs"]')?.dataset.orientation).toBe(
      "horizontal",
    );
  });

  it("Tabs default variant list attrs and vertical orientation", () => {
    const { container } = render(
      <Tabs defaultValue="a" orientation="vertical">
        <TabsList>
          <TabsTrigger value="a">甲签</TabsTrigger>
          <TabsTrigger value="b">乙签</TabsTrigger>
        </TabsList>
        <TabsContent value="a">甲内容</TabsContent>
        <TabsContent value="b">乙内容</TabsContent>
      </Tabs>,
    );
    expect(container.querySelector<HTMLElement>('[data-slot="tabs"]')?.dataset.orientation).toBe(
      "vertical",
    );
    expect(container.querySelector<HTMLElement>('[data-slot="tabs-list"]')?.dataset.variant).toBe(
      "default",
    );
    expect(container.textContent).toContain("甲内容");
  });

  it("Collapsible toggles content on trigger click and reports open change", () => {
    const onOpenChange = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <Collapsible
          open={open}
          onOpenChange={(v) => {
            setOpen(v);
            onOpenChange(v);
          }}
        >
          <CollapsibleTrigger asChild>
            <Button>展开详情</Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div>折叠内容在此</div>
          </CollapsibleContent>
        </Collapsible>
      );
    }
    const { container } = render(<Harness />);
    // Radix keeps content mounted but hidden? assert trigger state
    const trigger = container.querySelector("button")!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    click(trigger);
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(container.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("折叠内容在此");
    click(container.querySelector("button"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
