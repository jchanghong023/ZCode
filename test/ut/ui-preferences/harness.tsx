// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { vi } from "bun:test";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";

export function wrapIntl(node: ReactNode): ReactNode {
  return (
    <TooltipProvider>
      <ZCodeIntlProvider>{node}</ZCodeIntlProvider>
    </TooltipProvider>
  );
}

/** Radix / 浏览器 API 在 jsdom 中的确定性替身：仅补缺失能力，不改变被测逻辑。 */
export function polyfillDom(): void {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false;
  if (!proto.setPointerCapture) proto.setPointerCapture = () => {};
  if (!proto.releasePointerCapture) proto.releasePointerCapture = () => {};
  if (!("scrollIntoView" in proto)) proto.scrollIntoView = () => {};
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
    // These tests do not change viewport or color-scheme preferences after mounting.
    window.matchMedia = (media): MediaQueryList => ({
      media,
      matches: false,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: (event) => !event.defaultPrevented,
    });
  }
}

export async function flush(times = 5): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

export async function settle(ms = 30): Promise<void> {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    await promise;
  });
}

export function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

export function mouseDown(element: Element, init: MouseEventInit = {}): void {
  act(() => {
    element.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...init }),
    );
  });
}

export function pointer(
  element: Element,
  type: string,
  init: { x?: number; y?: number; pointerId?: number; button?: number; buttons?: number } = {},
): void {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    buttons: init.buttons ?? (type === "pointerup" ? 0 : 1),
    clientX: init.x ?? 0,
    clientY: init.y ?? 0,
  });
  Object.defineProperty(event, "pointerId", { value: init.pointerId ?? 1 });
  act(() => {
    element.dispatchEvent(event);
  });
}

export function contextMenu(element: Element): void {
  act(() => {
    element.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
    );
  });
}

export function keydown(
  target: EventTarget,
  key: string,
  init: KeyboardEventInit & { keyCode?: number } = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, "keyCode", { value: init.keyCode });
  }
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

export function setInputValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): void {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  act(() => {
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
  });
}

export function buttonByLabel(root: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.getAttribute("aria-label") === label,
  );
}

export function byText(
  root: ParentNode,
  text: string,
  selector = "button,[role='menuitem'],[role='option']",
): HTMLElement {
  const element = Array.from(root.querySelectorAll<HTMLElement>(selector)).find((candidate) =>
    candidate.textContent?.trim().includes(text),
  );
  if (!element)
    throw new Error(`找不到文本为 ${text} 的元素，现有: ${root.textContent?.slice(0, 300)}`);
  return element;
}

/** Radix Select/Menu 在 jsdom 里用键盘打开、pointerup 选中（见 ui-controls 既有套路）。 */
export function openWithKeyboard(element: Element): void {
  act(() => {
    (element as HTMLElement).focus();
  });
  keydown(element, "ArrowDown");
}

export function pickItem(element: Element): void {
  pointer(element, "pointerdown", { x: 10, y: 10 });
  pointer(element, "pointerup", { x: 10, y: 10, buttons: 0 });
  click(element);
}
