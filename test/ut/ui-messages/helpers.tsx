import { act, type ReactNode } from "react";
import { vi, type Mock } from "bun:test";
import type { IServiceAccessor } from "../../../packages/services/src/index.js";
import type { IPlatformService } from "../../../packages/shared/src/platform.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { render } from "../support/render.js";

export interface PlatformMock {
  service: IPlatformService;
  writeClipboardText: Mock<(text: string) => Promise<void>>;
  openExternal: Mock<(url: string) => void>;
}

export function createPlatformMock(
  overrides: {
    writeClipboardText?: (text: string) => Promise<void>;
    openExternal?: (url: string) => void;
  } = {},
): PlatformMock {
  const writeClipboardText = vi.fn(overrides.writeClipboardText ?? (async () => undefined)) as Mock<
    (text: string) => Promise<void>
  >;
  const openExternal = vi.fn(overrides.openExternal ?? (() => undefined)) as Mock<
    (url: string) => void
  >;
  const service = {
    writeClipboardText,
    openExternal,
    saveFile: vi.fn(async () => ({})),
    downloadPublishedFile: vi.fn(async () => undefined),
    changeInterfaceZoom: vi.fn(),
    reportTelemetryEvent: vi.fn(async () => undefined),
    reportArmsCustomEvent: vi.fn(async () => undefined),
  } as unknown as IPlatformService;
  return { service, writeClipboardText, openExternal };
}

export interface MatchMediaOptions {
  dark?: boolean;
  reducedMotion?: boolean;
  narrow?: boolean;
}

/** jsdom 没有 matchMedia；按查询内容返回确定性匹配，供主题与流式浮现分支使用。 */
export function installMatchMedia(options: MatchMediaOptions = {}): void {
  const { dark = false, reducedMotion = false, narrow = false } = options;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches:
        (query.includes("prefers-color-scheme: dark") && dark) ||
        (query.includes("prefers-reduced-motion") && reducedMotion) ||
        (query.includes("max-width") && narrow),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    }),
  });
  installDomStubs();
}

/** jsdom 缺少指针捕获与 Web Animations 接口；表格拖拽/宽度动画测试需要可控替身。 */
export function installDomStubs(): void {
  const proto = HTMLElement.prototype as HTMLElement & {
    setPointerCapture?: (pointerId: number) => void;
    releasePointerCapture?: (pointerId: number) => void;
    hasPointerCapture?: (pointerId: number) => boolean;
  };
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.hasPointerCapture ??= () => false;
  const elementProto = Element.prototype as Element & {
    getAnimations?: () => Animation[];
  };
  elementProto.getAnimations ??= () => [];
  const scrollProto = Element.prototype as Element & {
    scrollIntoView?: (options?: boolean | ScrollIntoViewOptions) => void;
  };
  scrollProto.scrollIntoView ??= () => undefined;
  // 注意：不在此安装 ResizeObserver——表格组件对缺失观察者有窗口 resize 回退路径，
  // 图片预览等需要观察者的用例在各自文件内局部安装。
}

export function Providers({
  children,
  platform,
  services,
}: {
  children: ReactNode;
  platform?: PlatformMock;
  services?: IServiceAccessor;
}) {
  const inner = (
    <ZCodeIntlProvider>
      <TooltipProvider>{children}</TooltipProvider>
    </ZCodeIntlProvider>
  );
  const withPlatform = platform ? (
    <PlatformProvider platform={platform.service}>{inner}</PlatformProvider>
  ) : (
    inner
  );
  return services ? (
    <ServiceProvider services={services}>{withPlatform}</ServiceProvider>
  ) : (
    withPlatform
  );
}

export function renderWithProviders(
  node: ReactNode,
  options: {
    platform?: PlatformMock;
    services?: IServiceAccessor;
    matchMedia?: MatchMediaOptions;
  } = {},
) {
  installMatchMedia(options.matchMedia ?? {});
  const platform = options.platform ?? createPlatformMock();
  const rendered = render(
    <Providers platform={platform} services={options.services}>
      {node}
    </Providers>,
  );
  return { ...rendered, platform };
}

export function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

/** 等待挂载后的 Promise（本地图片/制品读取、toast 回执）落定。 */
export async function flushAsync(rounds = 3): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await act(async () => {
      await delay(0);
    });
  }
}

export function click(element: Element, init: MouseEventInit & { button?: number } = {}): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
  });
}

export function keyDown(element: Element, key: string): void {
  act(() => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

export function pointer(
  element: Element,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  clientX: number,
  pointerId = 1,
): void {
  act(() => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX });
    Object.defineProperty(event, "pointerId", { value: pointerId });
    element.dispatchEvent(event);
  });
}

export function buttonByLabel(container: HTMLElement, label: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button")).find(
    (button) => button.getAttribute("aria-label") === label,
  );
  if (!found) {
    throw new Error(
      `missing button aria-label=${label}; have: ${Array.from(container.querySelectorAll("button"))
        .map((button) => button.getAttribute("aria-label"))
        .join(",")}`,
    );
  }
  return found;
}

export function buttonsByLabel(container: HTMLElement, label: string): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll("button")).filter(
    (button) => button.getAttribute("aria-label") === label,
  );
}
