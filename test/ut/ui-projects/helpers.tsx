// @vitest-environment jsdom
import { act, type ReactNode, type RefObject } from "react";
import { expect, vi } from "bun:test";
import { createWebPlatform } from "../../../packages/web/src/platform/index.js";
import { render } from "../support/render.js";
import { AIReqProvider, useAIReq } from "@/aireq/AIReqContext.js";
import { AIReqDataSourceProvider } from "@/aireq/data-source.js";
import type { AIReqContextValue } from "@/aireq/context-types.js";
import { setEmployeeId } from "@/aireq/identity.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import type { IPlatformService } from "@zcode/shared";
import { AIReqSidePaneProvider } from "@/aireq/side-pane/AIReqSidePaneContext.js";
import { StoreContext } from "@/store/StoreProvider.js";
import type { ZCodeStore } from "@/store/index.js";
import {
  flush,
  makeRequirement,
  makeSource,
  makeView,
  type FakeSource,
} from "../ui-aireq/helpers.js";

declare module "bun:test" {
  interface Matchers<T> {
    toBeDisabled(): T;
  }
}

expect.extend({
  toBeDisabled(received: unknown) {
    const disabled =
      received instanceof HTMLElement && "disabled" in received ? received.disabled : undefined;
    const pass = disabled === true;
    return {
      pass,
      message: () =>
        `expected element ${pass ? "enabled" : "disabled"}, disabled=${String(disabled)}`,
      actual: disabled,
    };
  },
});

export { flush, makeRequirement, makeSource, makeView };
export type { FakeSource };

// Radix primitives expect pointer capture / observers that jsdom lacks.
function polyfillRadix() {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false;
  if (!proto.setPointerCapture) proto.setPointerCapture = () => {};
  if (!proto.releasePointerCapture) proto.releasePointerCapture = () => {};
  if (!("scrollIntoView" in proto)) proto.scrollIntoView = () => {};
  if (!("scrollTo" in proto)) proto.scrollTo = () => {};
  // Direct assignment (not vi.stubGlobal): per-test unstubAllGlobals must not
  // remove these jsdom gaps for later tests in the same file.
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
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

export function initEmployee(id = "s12345678") {
  setEmployeeId(id);
}

export function deferred<T>() {
  return Promise.withResolvers<T>();
}

export async function wait(ms: number) {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    await promise;
  });
  await flush();
}

export function click(el: Element | null | undefined): HTMLElement {
  if (!el) throw new Error(`missing click target in: ${document.body.textContent?.slice(0, 300)}`);
  act(() => {
    (el as HTMLElement).click();
  });
  return el as HTMLElement;
}

export function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const el = [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.replace(/\s+/g, " ").trim().includes(text),
  );
  if (!el) throw new Error(`button not found: ${text} in ${root.textContent?.slice(0, 300)}`);
  return el;
}

export function buttonByLabel(root: ParentNode, label: string): HTMLButtonElement {
  const el = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.getAttribute("aria-label") === label,
  );
  if (!el) throw new Error(`button aria-label not found: ${label}`);
  return el;
}

export function byLabel(root: ParentNode, label: string): HTMLElement {
  const el = [...root.querySelectorAll<HTMLElement>("[aria-label]")].find(
    (b) => b.getAttribute("aria-label") === label,
  );
  if (!el) throw new Error(`aria-label not found: ${label}`);
  return el;
}

export function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
    el.dispatchEvent(new Event("change", { bubbles: true, cancelable: true }));
  });
}

export function setFiles(input: HTMLInputElement, file: File) {
  act(() => {
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true, cancelable: true }));
    input.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
  });
}

export function submitForm(form: HTMLFormElement) {
  act(() => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

/** Radix Select/Menu triggers open via keyboard in jsdom. */
export function openWithKeyboard(el: Element) {
  act(() => {
    (el as HTMLElement).focus();
  });
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
  });
}

/** Radix menu/select items select on pointerup. */
export function pickItem(el: Element) {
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

export function menuItemByText(root: ParentNode, text: string): HTMLElement {
  const el = [...root.querySelectorAll<HTMLElement>("[role='menuitem'],[role='option']")].find(
    (b) => b.textContent?.replace(/\s+/g, " ").trim().includes(text),
  );
  if (!el) throw new Error(`menu item not found: ${text} in ${root.textContent?.slice(0, 300)}`);
  return el;
}

export type AiBox = RefObject<AIReqContextValue | undefined>;

function Probe({ box }: { box: AiBox }) {
  box.current = useAIReq() ?? undefined;
  return null;
}

export interface MountOptions {
  platform?: Partial<IPlatformService>;
  withSidePane?: boolean;
  /** Real zcode store instance for components bound to useZCodeStore (e.g. workspace footer). */
  store?: ZCodeStore;
}

/**
 * Real provider stack: Intl + platform + data source + AIReqProvider.
 * The AIReqProvider performs the initial readWorkflow against the fake source,
 * so components observe the same loaded/pending/error states as in the app.
 */
export function mount(source: FakeSource, node: ReactNode, options: MountOptions = {}) {
  const box: AiBox = { current: undefined };
  const saveFile = vi.fn<IPlatformService["saveFile"]>().mockResolvedValue({ success: true });
  const platform: IPlatformService = {
    ...createWebPlatform(),
    saveFile,
    ...options.platform,
  };

  function tree(children: ReactNode): ReactNode {
    let inner: ReactNode = (
      <>
        <Probe box={box} />
        {children}
      </>
    );
    if (options.withSidePane) {
      inner = <AIReqSidePaneProvider>{inner}</AIReqSidePaneProvider>;
    }
    if (options.store) {
      inner = <StoreContext.Provider value={options.store}>{inner}</StoreContext.Provider>;
    }
    return (
      <ZCodeIntlProvider>
        <PlatformProvider platform={platform}>
          <AIReqDataSourceProvider source={source}>
            <AIReqProvider>
              <TooltipProvider>{inner}</TooltipProvider>
            </AIReqProvider>
          </AIReqDataSourceProvider>
        </PlatformProvider>
      </ZCodeIntlProvider>
    );
  }

  const rendered = render(tree(node));
  return {
    ...rendered,
    container: rendered.container,
    box,
    saveFile,
    rerender(next: ReactNode) {
      rendered.rerender(tree(next));
    },
  };
}
