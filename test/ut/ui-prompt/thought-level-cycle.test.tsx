// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM,
  TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER,
  testId,
} from "@zcode/shared/test-ids";
import type { ZCodeConfigOption } from "@zcode/shared";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import type { IntlInstance } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { ThoughtLevelCycleControl } from "../../../packages/ui/src/chat-input-toolbar/ThoughtLevelCycleControl.js";
import { render } from "../support/render.js";

const intl: IntlInstance = { formatMessage: ({ id }) => `[${id}]` };

function polyfillRadix(coarse = false) {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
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
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: coarse && query.includes("pointer: coarse"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: () => false,
    })),
  );
}

function option(currentValue: string, values = ["off", "low", "high"]): ZCodeConfigOption {
  return {
    id: "thought",
    name: "Thinking",
    category: "thought_level",
    type: "select",
    currentValue,
    options: values.map((value) => ({ value, name: value })),
  };
}

function mount(props: Partial<Parameters<typeof ThoughtLevelCycleControl>[0]> = {}) {
  const onValueChange = vi.fn();
  const view = render(
    <TooltipProvider>
      <textarea data-testid="chat-input" aria-label="Draft" />
      <ThoughtLevelCycleControl
        intl={intl}
        option={option("low")}
        triggerRef={{ current: null }}
        onValueChange={onValueChange}
        {...props}
      />
    </TooltipProvider>,
  );
  return { ...view, onValueChange };
}

function trigger(container: HTMLElement): HTMLElement {
  const el = container.querySelector<HTMLElement>(
    `[data-testid="${TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER}"]`,
  );
  if (!el) throw new Error(`thought trigger not found: ${container.innerHTML.slice(0, 400)}`);
  return el;
}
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
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30);
  });
}
function itemByTestId(value: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(
    `[data-testid="${testId(TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM, value)}"]`,
  );
  if (!el)
    throw new Error(`thought item ${value} not found: ${document.body.textContent?.slice(0, 300)}`);
  return el;
}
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
        pointerType: "mouse",
        clientX: 10,
        clientY: 10,
      }),
    );
  });
  act(() => {
    (el as HTMLElement).click();
  });
}
function progressHeight(container: HTMLElement): string {
  const bar = [...container.querySelectorAll<HTMLElement>("span")].find(
    (s) => s.getAttribute("aria-hidden") === "true",
  );
  return bar?.querySelector<HTMLElement>("span")?.style.height ?? "";
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  polyfillRadix();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("ThoughtLevelCycleControl rendering", () => {
  it("renders nothing for a non-select option or an empty option list", () => {
    const a = mount({
      option: { id: "thought", name: "Thinking", type: "boolean", currentValue: true },
    });
    expect(a.container.textContent).toBe("");
    const b = mount({ option: option("low", []) });
    expect(b.container.textContent).toBe("");
  });

  it("does not offer nonexistent levels while the select options are still absent", () => {
    const { container } = mount({
      option: { id: "thought", name: "Thinking", type: "select", currentValue: "" },
    });
    expect(container.querySelector('[role="combobox"]')).toBeNull();
  });

  it("a single valid level renders a fixed non-interactive label without a combobox", () => {
    const { container } = mount({ option: option("low", ["low"]) });
    const fixed = container.querySelector(
      `[data-testid="${TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER}"][data-thought-level-fixed="true"]`,
    );
    expect(fixed).toBeTruthy();
    expect(fixed?.textContent).toContain("[chat.toolbar.thoughtLevel.value.low]");
    expect(container.querySelector('[role="combobox"]')).toBeNull();
  });

  it("multiple levels render a combobox trigger labelled with the current level", () => {
    const { container } = mount({});
    const t = trigger(container);
    expect(t.getAttribute("role")).toBe("combobox");
    expect(t.getAttribute("aria-label")).toContain("[chat.toolbar.thoughtLevel.value.low]");
    expect(container.textContent).toContain("[chat.toolbar.thoughtLevel.value.low]");
  });

  it("progress is 0% for the off level and scaled among thinking levels otherwise", () => {
    const off = mount({ option: option("off") });
    expect(progressHeight(off.container)).toBe("0%");
    const low = mount({ option: option("low") });
    expect(progressHeight(low.container)).toBe("50%");
    const high = mount({ option: option("high") });
    expect(progressHeight(high.container)).toBe("100%");
  });

  it("an unknown current value shows the placeholder unless invalid values are shown raw", () => {
    const hidden = mount({ option: option("mystery-level") });
    expect(trigger(hidden.container).getAttribute("aria-label")).toContain(
      "[chat.toolbar.thoughtLevel.placeholder]",
    );
    expect(progressHeight(hidden.container)).toBe("0%");
    const shown = mount({ option: option("mystery-level"), showInvalidCurrentValue: true });
    expect(trigger(shown.container).getAttribute("aria-label")).toContain("mystery-level");
  });

  it("composerCollapsePriority is stamped on the trigger for the toolbar fit owner", () => {
    const { container } = mount({ composerCollapsePriority: 2 });
    const t = trigger(container);
    expect(t.getAttribute("data-composer-collapse-priority")).toBe("2");
    expect(t.getAttribute("data-composer-thought-control")).toBe("true");
  });

  it("disabled state disables the trigger", () => {
    const { container } = mount({ disabled: true });
    const t = trigger(container);
    expect(t.getAttribute("aria-disabled") ?? (t as HTMLButtonElement).disabled).toBeTruthy();
  });
});

describe("ThoughtLevelCycleControl interaction", () => {
  it("opening lists every level and picking one calls onValueChange once", async () => {
    const { container, onValueChange } = mount({});
    openWithKeyboard(trigger(container));
    await settle();
    expect(itemByTestId("off")).toBeTruthy();
    expect(itemByTestId("low")).toBeTruthy();
    expect(itemByTestId("high").textContent).toContain("[chat.toolbar.thoughtLevel.value.high]");
    pickItem(itemByTestId("high"));
    await settle();
    expect(onValueChange).toHaveBeenCalledWith("high");
    expect(onValueChange).toHaveBeenCalledTimes(1);
  });

  it("reports open/close transitions through onOpenChange", async () => {
    const onOpenChange = vi.fn();
    const { container } = mount({ onOpenChange });
    openWithKeyboard(trigger(container));
    await settle();
    expect(onOpenChange).toHaveBeenCalledWith(true);
    act(() => {
      itemByTestId("low").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await settle();
    // either Escape on the item or the subsequent close already reported false
    expect(onOpenChange.mock.calls).toContainEqual([false]);
  });

  it("re-selecting the current value commits it through onCurrentValueCommit on close", async () => {
    const onCurrentValueCommit = vi.fn();
    const { container } = mount({ onCurrentValueCommit });
    openWithKeyboard(trigger(container));
    await settle();
    pickItem(itemByTestId("low"));
    await settle();
    expect(onCurrentValueCommit).toHaveBeenCalledWith("low");
  });

  it("reports a keyboard open request but waits for the owner in controlled mode", async () => {
    const onOpenChange = vi.fn();
    const { container } = mount({ open: false, onOpenChange });
    openWithKeyboard(trigger(container));
    await settle();
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(true);
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });

  it.each([
    { device: "desktop", coarse: false, restoreFocusSelector: undefined, expected: "draft" },
    { device: "touch", coarse: true, restoreFocusSelector: undefined, expected: "body" },
    { device: "without an input", coarse: false, restoreFocusSelector: null, expected: "trigger" },
  ])("Escape focus policy on $device", async ({ coarse, restoreFocusSelector, expected }) => {
    polyfillRadix(coarse);
    const { container } = mount({ restoreFocusSelector });
    const control = trigger(container);
    openWithKeyboard(control);
    await settle();
    act(() => {
      itemByTestId("low").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await settle();
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    const destinations = {
      draft: container.querySelector("textarea"),
      body: document.body,
      trigger: control,
    };
    expect(document.activeElement).toBe(destinations[expected as keyof typeof destinations]);
  });

  it("touching a different level changes it without committing the previous level", async () => {
    const onCurrentValueCommit = vi.fn();
    const { container, onValueChange } = mount({ onCurrentValueCommit });
    openWithKeyboard(trigger(container));
    await settle();
    const high = itemByTestId("high");
    act(() => {
      high.dispatchEvent(new PointerEvent("pointerup", { pointerType: "touch", bubbles: true }));
      high.click();
    });
    await settle();
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("high");
    expect(onCurrentValueCommit).not.toHaveBeenCalled();
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });

  it("commits the current item once on Enter instead of sending a value change", async () => {
    const onCurrentValueCommit = vi.fn();
    const { container, onValueChange } = mount({ onCurrentValueCommit });
    openWithKeyboard(trigger(container));
    await settle();
    act(() => {
      itemByTestId("low").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    await settle();
    expect(onValueChange).not.toHaveBeenCalled();
    expect(onCurrentValueCommit).toHaveBeenCalledExactlyOnceWith("low");
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });
});
