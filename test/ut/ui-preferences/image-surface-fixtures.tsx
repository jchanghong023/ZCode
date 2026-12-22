// @vitest-environment jsdom
import { act } from "react";
import { vi, type Mock } from "bun:test";
import { render } from "../support/render.js";
import { ImagePreviewSurface } from "../../../packages/ui/src/image-preview-editor/ImagePreviewSurface.js";
import { polyfillDom, pointer, wrapIntl } from "./harness.js";

export type SurfaceNavigationGuard = (proceed: () => void) => void;

export interface SurfaceSpies {
  onDownload: Mock<() => Promise<void>>;
  onSaved: Mock<() => void>;
  onClose: Mock<() => void>;
  guards: Array<SurfaceNavigationGuard | null>;
}

/** 图片画布的确定尺寸：jsdom 无布局，统一给视口与元素 800x600、图片自然尺寸 1000x1000，坐标可换算。 */
export function installSurfaceLayout(): void {
  polyfillDom();
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      return 800;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get() {
      return 600;
    },
  });
  Element.prototype.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: 800,
      height: 600,
      right: 800,
      bottom: 600,
      toJSON: () => ({}),
    }) as DOMRect;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        // 只回调图片视口观察者；Radix/Floating UI 的观察回调按 entries 工作，不在此触发以免破坏其内部状态
        if (target.hasAttribute?.("data-image-preview-viewport")) {
          this.callback([], this as unknown as ResizeObserver);
        }
      }
      unobserve() {}
      disconnect() {}
    },
  );
}

export function renderSurface(
  overrides: Partial<{
    src: string;
    alt: string;
    filename: string;
    downloading: boolean;
  }> = {},
) {
  const spies: SurfaceSpies = {
    onDownload: vi.fn(() => Promise.resolve()),
    onSaved: vi.fn(),
    onClose: vi.fn(),
    guards: [],
  };
  const view = render(
    wrapIntl(
      <ImagePreviewSurface
        src={overrides.src ?? "/pic.png"}
        alt={overrides.alt ?? "预览图片"}
        filename={overrides.filename ?? "pic.png"}
        imageTestId="surface-img"
        onDownload={spies.onDownload}
        downloading={overrides.downloading ?? false}
        onSaved={spies.onSaved}
        onClose={spies.onClose}
        onNavigationGuardChange={(guard) => {
          spies.guards.push(guard);
        }}
      />,
    ),
  );
  const currentGuard = () => {
    for (let index = spies.guards.length - 1; index >= 0; index -= 1) {
      const guard = spies.guards[index];
      if (guard) return guard;
    }
    throw new Error("没有注册导航守卫");
  };
  return { ...view, spies, currentGuard };
}

export function markImageLoaded(
  container: HTMLElement,
  width = 1000,
  height = 1000,
): HTMLImageElement {
  const img = container.querySelector<HTMLImageElement>("[data-testid='surface-img']")!;
  Object.defineProperty(img, "naturalWidth", { value: width, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: height, configurable: true });
  act(() => {
    img.dispatchEvent(new Event("load", { bubbles: true }));
  });
  return img;
}

export function surfaceElement(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>("[data-image-preview-surface]")!;
}

export function viewportElement(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>("[data-image-preview-viewport]")!;
}

/** 一次完整拖拽：按下 -> 移动 -> 松手，坐标为视口像素（600x800 画布）。 */
export function drag(container: HTMLElement, from: [number, number], to: [number, number]): void {
  const surface = surfaceElement(container);
  pointer(surface, "pointerdown", { x: from[0], y: from[1] });
  pointer(surface, "pointermove", { x: to[0], y: to[1] });
  pointer(surface, "pointerup", { x: to[0], y: to[1], buttons: 0 });
}

/** 让标注导出链路在 jsdom 里真实走完（canvas 2d 与 SVG 图层解码以替身补齐）。 */
export function stubCanvasExport(): { createObjectURL: ReturnType<typeof vi.fn>; anchorClick: ReturnType<typeof vi.fn> } {
  const drawImage = vi.fn();
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
    drawImage,
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback) {
    callback(new Blob(["png-bytes"], { type: "image/png" }));
  };
  HTMLImageElement.prototype.decode = () => Promise.resolve();
  const createObjectURL = vi.fn(() => "blob:fake-url");
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = vi.fn();
  const anchorClick = vi.fn();
  HTMLAnchorElement.prototype.click = anchorClick;
  return { createObjectURL, anchorClick };
}

export function resetCanvasExport(): void {
  HTMLCanvasElement.prototype.getContext = vi.fn(
    () => null,
  ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
}
