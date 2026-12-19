// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import type { IPlatformService } from "../../../packages/shared/src/index.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { render } from "../support/render.js";

let domInstalled = false;
let reducedMotion = false;
const motionListeners = new Set<() => void>();

/** jsdom 缺失的布局/媒体 API；matchMedia 可由测试切换 reduced-motion 并通知监听者。 */
export function installDomStubs(): void {
  if (domInstalled) return;
  domInstalled = true;
  const g = globalThis as unknown as Record<string, unknown>;
  if (typeof g.ResizeObserver === "undefined") {
    g.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  }
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      get matches() {
        return query.includes("prefers-reduced-motion") ? reducedMotion : false;
      },
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: () => void) => motionListeners.add(cb),
      removeEventListener: (_type: string, cb: () => void) => motionListeners.delete(cb),
      addListener: (cb: () => void) => motionListeners.add(cb),
      removeListener: (cb: () => void) => motionListeners.delete(cb),
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList;
  if (typeof Element !== "undefined" && typeof Element.prototype.scrollIntoView !== "function") {
    Element.prototype.scrollIntoView = () => undefined;
  }
}

export function setReducedMotion(value: boolean): void {
  reducedMotion = value;
  for (const cb of motionListeners) cb();
}

export interface PlatformStub {
  service: IPlatformService;
  clipboard: string[];
  failClipboard: () => void;
  allowClipboard: () => void;
}

export function makePlatform(): PlatformStub {
  const clipboard: string[] = [];
  let shouldFail = false;
  const service: IPlatformService = {
    saveFile: async () => ({ success: true }),
    downloadPublishedFile: async () => undefined,
    writeClipboardText: async (value: string) => {
      if (shouldFail) throw new Error("clipboard denied");
      clipboard.push(value);
    },
    changeInterfaceZoom: () => undefined,
    openExternal: () => undefined,
    reportTelemetryEvent: async () => undefined,
    reportArmsCustomEvent: async () => undefined,
  };
  return {
    service,
    clipboard,
    failClipboard: () => {
      shouldFail = true;
    },
    allowClipboard: () => {
      shouldFail = false;
    },
  };
}

export function wrap(node: ReactNode, platform?: IPlatformService): ReactNode {
  installDomStubs();
  return (
    <ZCodeIntlProvider>
      <PlatformProvider platform={platform ?? makePlatform().service}>
        <TooltipProvider>{node}</TooltipProvider>
      </PlatformProvider>
    </ZCodeIntlProvider>
  );
}

export function mount(node: ReactNode, platform?: IPlatformService) {
  return render(wrap(node, platform));
}

let seq = 0;
export function nextId(prefix = "layout"): string {
  seq += 1;
  return `${prefix}-${seq}`;
}

export async function click(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

export async function keyDown(element: Element, key: string): Promise<boolean> {
  let result = true;
  await act(async () => {
    result = element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
  return result;
}

export function textOf(container: HTMLElement): string {
  return container.textContent ?? "";
}

export function byLabel(container: HTMLElement, label: string): HTMLElement {
  const found = [...container.querySelectorAll("[aria-label]")].find(
    (el) => el.getAttribute("aria-label") === label,
  );
  if (!found) {
    throw new Error(
      `missing aria-label ${label}; present: ${[...container.querySelectorAll("[aria-label]")]
        .map((el) => el.getAttribute("aria-label"))
        .join("|")}`,
    );
  }
  return found as HTMLElement;
}

export function buttonByLabel(container: HTMLElement, label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
  );
  if (!found) throw new Error(`button not found: ${label}`);
  return found as HTMLButtonElement;
}

export async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

export function deferred<T>(): Deferred<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  return { promise, resolve, reject };
}
