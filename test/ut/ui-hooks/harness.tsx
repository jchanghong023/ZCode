// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { vi, type Mock } from "bun:test";
import type { IServiceAccessor } from "@zcode/services";
import type { IPlatformService } from "@zcode/shared";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";

/** Radix 期望的指针捕获/观察者能力 jsdom 缺失，补最小无副作用实现。 */
export function polyfillRadix(): void {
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

// Radix 在下一个任务中归还焦点；只跨过该任务，不按动画时长休眠。
export async function settle(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

/** 只等微任务排空，不用 act 的定时器队列（Radix Presence 退场定时器会堵住它）。 */
export async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

export function click(el: Element | null | undefined): HTMLElement {
  if (!el) throw new Error("点击目标不存在");
  const node = el as HTMLElement;
  act(() => {
    node.click();
  });
  return node;
}

/** Radix Menu 在 jsdom 中靠键盘打开（指针打开会被缺失的 capture 语义立刻关掉）。 */
export function openWithKeyboard(el: Element, key: "ArrowDown" | "ArrowRight" = "ArrowDown"): void {
  act(() => {
    (el as HTMLElement).focus();
  });
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

export async function openSubmenu(trigger: HTMLElement): Promise<void> {
  openWithKeyboard(trigger, "ArrowRight");
  await settle();
}
/** Radix 菜单项在 pointerup 上触发 select。 */
export function pickItem(el: Element): void {
  act(() => {
    el.dispatchEvent(
      new MouseEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 10,
        clientY: 10,
      }),
    );
  });
  act(() => {
    el.dispatchEvent(
      new MouseEvent("pointerup", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 10,
        clientY: 10,
      }),
    );
  });
  act(() => {
    (el as HTMLElement).click();
  });
}

export function byText(root: ParentNode, text: string): HTMLElement {
  const el = [
    ...root.querySelectorAll<HTMLElement>(
      "[role='menuitem'],[role='option'],button,[role='menuitemradio'],[role='menuitemcheckbox']",
    ),
  ].find((node) => node.textContent?.trim().includes(text));
  if (!el) {
    throw new Error(`找不到文本为「${text}」的元素，现有文本：${root.textContent?.slice(0, 300)}`);
  }
  return el;
}

export function menuItems(root: ParentNode = document.body): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("[role='menuitem'],[role='menuitemradio']")];
}

export interface FakePlatform extends IPlatformService {
  writeClipboardText: Mock<(text: string) => Promise<void>>;
  openExternal: Mock<(url: string) => void>;
  changeInterfaceZoom: Mock<(command: "in" | "out" | "reset") => void>;
}

export function makePlatform(overrides: Partial<FakePlatform> = {}): FakePlatform {
  return {
    writeClipboardText: vi.fn(async (_text: string) => {}),
    openExternal: vi.fn((_url: string) => {}),
    changeInterfaceZoom: vi.fn((_command: "in" | "out" | "reset") => {}),
    saveFile: vi.fn(async () => ({ success: false, canceled: true })),
    downloadPublishedFile: vi.fn(async (_id: string) => {}),
    reportTelemetryEvent: vi.fn(async () => {}),
    reportArmsCustomEvent: vi.fn(async () => {}),
    ...overrides,
  };
}

/** 只提供各用例实际声明的服务面，其余访问由类型收窄在替身外完成。 */
export function makeServices(partial: Record<string, unknown>): IServiceAccessor {
  return partial as unknown as IServiceAccessor;
}

export function providers(
  platform: IPlatformService,
  services: IServiceAccessor,
  children: ReactNode,
  composerClientNamespace?: string,
): ReactNode {
  return (
    <ZCodeIntlProvider>
      <TooltipProvider>
        <PlatformProvider platform={platform}>
          <ServiceProvider services={services} composerClientNamespace={composerClientNamespace}>
            {children}
          </ServiceProvider>
        </PlatformProvider>
      </TooltipProvider>
    </ZCodeIntlProvider>
  );
}
