// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { vi } from "bun:test";
import type { IPlatformService } from "@zcode/shared";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "../../../packages/ui/src/lib/codePreviewSettings.js";
import type { ConversationRowRenderContext } from "../../../packages/ui/src/v4/conversationRowContext.js";
import { render } from "../support/render.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import {
  header,
  user,
  text,
  reasoning,
  tool,
  subagent,
  marker,
  artifact,
  hook,
} from "../ui-timeline/fixtures.js";

export { header, user, text, reasoning, tool, subagent, marker, artifact, hook };

/** Synthesized unreadable placeholder row (never produced on the wire). */
export function unreadableSentinel(rowId: number, sourceKind = "futureRowKind") {
  return {
    kind: "unreadable" as const,
    rowId,
    turnId: "turn-1",
    createdAt: rowId * 100,
    createdAtSeq: rowId,
    sourceKind,
  };
}

export interface PlatformStub {
  service: IPlatformService;
  clipboard: string[];
  downloads: string[];
  failClipboard: () => void;
}

export function makePlatform(): PlatformStub {
  const clipboard: string[] = [];
  const downloads: string[] = [];
  let shouldFail = false;
  const service = {
    saveFile: async () => ({ kind: "saved" }),
    downloadPublishedFile: async (id: string) => {
      downloads.push(id);
    },
    publishedFilePreviewUrl: (id: string) => `/api/v1/chat/files/${id}/preview`,
    writeClipboardText: async (value: string) => {
      if (shouldFail) throw new Error("clipboard denied");
      clipboard.push(value);
    },
    changeInterfaceZoom: () => undefined,
    openExternal: () => undefined,
    reportTelemetryEvent: async () => undefined,
    reportArmsCustomEvent: async () => undefined,
  } as unknown as IPlatformService;
  return {
    service,
    clipboard,
    downloads,
    failClipboard: () => {
      shouldFail = true;
    },
  };
}

export function makeContext(
  over: Partial<ConversationRowRenderContext> = {},
): ConversationRowRenderContext {
  return {
    workspacePath: "/workspace",
    theme: "light",
    codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
    sessionId: "session-1",
    ...over,
  };
}

/** Wrap with the real intl + platform providers the components require. */
export function wrap(node: ReactNode, platform?: IPlatformService): ReactNode {
  return (
    <ZCodeIntlProvider>
      <PlatformProvider platform={platform ?? makePlatform().service}>
        <TooltipProvider>{node}</TooltipProvider>
      </PlatformProvider>
    </ZCodeIntlProvider>
  );
}

export function renderWith(node: ReactNode, platform?: IPlatformService) {
  return render(wrap(node, platform));
}

export async function click(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

export async function dispatch(el: Element, event: Event): Promise<void> {
  await act(async () => {
    el.dispatchEvent(event);
  });
}

export function buttonByLabel(container: HTMLElement, label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
  );
  if (!found)
    throw new Error(
      `button not found: ${label}; have: ${[...container.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent).join("|")}`,
    );
  return found as HTMLButtonElement;
}

export function textOf(container: HTMLElement): string {
  return container.textContent ?? "";
}

/**
 * Let timers / lazy chunks / RAF-driven state settle inside act.
 * Drives event-loop turns (0ms timers + microtasks) instead of sleeping a
 * fixed wall-clock duration; the turn count scales with the requested budget
 * so RAF callbacks scheduled on the next frame get a chance to run.
 */
export async function flush(ms = 60): Promise<void> {
  const turns = Math.max(6, Math.ceil(ms / 2));
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await Promise.resolve();
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

/**
 * jsdom has no layout; virtualizers read offset* and Timeline reads
 * getBoundingClientRect / clientWidth. Give every element a stable box.
 */
export function stubLayout(
  box: { width: number; height: number } = { width: 800, height: 600 },
): void {
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get: () => box.height,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get: () => box.width,
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => box.height,
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => box.width,
  });
  Element.prototype.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      width: box.width,
      height: box.height,
      top: 0,
      left: 0,
      bottom: box.height,
      right: box.width,
      toJSON: () => ({}),
    }) as DOMRect;
}

export interface MatchMediaStub {
  set: (matches: boolean) => void;
}

/** jsdom lacks matchMedia in some paths (ChatLoading orbs, navigator motion). */
export function stubMatchMedia(initial = false): MatchMediaStub {
  let matches = initial;
  const base = {
    media: "",
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  };
  window.matchMedia = (media: string) =>
    ({
      ...base,
      media,
      get matches() {
        return matches;
      },
    }) as MediaQueryList;
  return {
    set: (next: boolean) => {
      matches = next;
    },
  };
}

/** 这里的布局由 stubLayout 提供，jsdom 不会发出真实的尺寸变更。 */
export function stubResizeObserver(): void {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
}

/**
 * Condition-driven settle: poll the assertion inside act until it holds,
 * instead of sleeping a fixed duration and hoping async work finished.
 */
export async function until(check: () => void): Promise<void> {
  await vi.waitFor(
    async () => {
      await act(async () => {
        await Promise.resolve();
      });
      check();
    },
    { timeout: 4000, interval: 20 },
  );
}

export async function focusElement(element: Element): Promise<void> {
  await act(async () => {
    (element as HTMLElement).focus();
  });
}

export async function blurElement(element: Element): Promise<void> {
  await act(async () => {
    (element as HTMLElement).blur();
  });
}
