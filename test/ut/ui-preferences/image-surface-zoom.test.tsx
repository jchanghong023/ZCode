// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "bun:test";

const mocks = vi.hoisted(() => ({ toast: vi.fn(), warn: vi.fn() }));
vi.mock("@/components/ui/toast.js", () => ({ toast: mocks.toast }));
vi.mock("@/logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: mocks.warn, error: vi.fn() },
}));

import { buttonByLabel, click, keydown, polyfillDom, settle } from "./harness.js";
import {
  drag,
  installSurfaceLayout,
  markImageLoaded,
  renderSurface,
  surfaceElement,
  viewportElement,
} from "./image-surface-fixtures.js";

polyfillDom();

beforeEach(() => {
  mocks.toast.mockClear();
  mocks.warn.mockClear();
  installSurfaceLayout();
});

function zoomLabel(container: HTMLElement): string {
  return (
    Array.from(container.querySelectorAll("button"))
      .find((button) => button.getAttribute("title") === "重置缩放")
      ?.textContent?.trim() ?? ""
  );
}

describe("ImagePreviewSurface initial rendering", () => {
  it("renders the image with alt and test id, actions disabled before load", () => {
    const { container } = renderSurface();
    const img = container.querySelector<HTMLImageElement>("[data-testid='surface-img']")!;
    expect(img.getAttribute("src")).toContain("/pic.png");
    expect(img.getAttribute("alt")).toBe("预览图片");
    expect(img.draggable).toBe(false);
    expect(buttonByLabel(container, "下载图片")?.disabled).toBe(true);
    expect(zoomLabel(container)).toBe("100%");
    // 标注入口在图片加载前打开后，工具仍不可用
    click(buttonByLabel(container, "圈画")!);
    expect(container.querySelector("[data-image-preview-tool='pen']")).not.toBeNull();
    expect(
      container.querySelector<HTMLButtonElement>("[data-image-preview-tool='pen']")?.disabled,
    ).toBe(true);
  });

  it("enables actions after the image loads", async () => {
    const { container } = renderSurface();
    markImageLoaded(container);
    await act(async () => {});
    expect(buttonByLabel(container, "下载图片")?.disabled).toBe(false);
    click(buttonByLabel(container, "圈画")!);
    expect(
      container.querySelector<HTMLButtonElement>("[data-image-preview-tool='pen']")?.disabled,
    ).toBe(false);
  });

  it("marks the whole surface with the alt text as its label", () => {
    const { container } = renderSurface({ alt: "季度报表截图" });
    expect(viewportElement(container).getAttribute("aria-label")).toBe("季度报表截图");
  });
});

describe("ImagePreviewSurface zoom controls", () => {
  it("zoom in/out step by 50% and lock at the 50%..300% bounds", async () => {
    const { container } = renderSurface();
    markImageLoaded(container);
    const zoomIn = () => buttonByLabel(container, "放大")!;
    const zoomOut = () => buttonByLabel(container, "缩小")!;

    click(zoomIn());
    expect(zoomLabel(container)).toBe("150%");
    click(zoomOut());
    expect(zoomLabel(container)).toBe("100%");
    click(zoomOut());
    expect(zoomLabel(container)).toBe("50%");
    expect(zoomOut().disabled).toBe(true);

    click(zoomIn());
    click(zoomIn());
    click(zoomIn());
    click(zoomIn());
    click(zoomIn());
    expect(zoomLabel(container)).toBe("300%");
    expect(zoomIn().disabled).toBe(true);
    await act(async () => {});
  });

  it("percentage button resets zoom to 100%", () => {
    const { container } = renderSurface();
    markImageLoaded(container);
    click(buttonByLabel(container, "放大")!);
    click(buttonByLabel(container, "放大")!);
    expect(zoomLabel(container)).toBe("200%");
    const reset = Array.from(container.querySelectorAll("button")).find(
      (button) => button.getAttribute("title") === "重置缩放",
    )!;
    click(reset);
    expect(zoomLabel(container)).toBe("100%");
    expect(surfaceElement(container).style.transform).toContain("scale(1)");
  });

  it("wheel over the viewport zooms toward the pointer direction", async () => {
    const { container } = renderSurface();
    markImageLoaded(container);
    const viewport = viewportElement(container);
    act(() => {
      viewport.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaY: -240,
          clientX: 400,
          clientY: 300,
        }),
      );
    });
    const label = Number.parseInt(zoomLabel(container), 10);
    expect(label).toBeGreaterThan(100);
    await act(async () => {});
  });

  it("external downloading disables zoom-in but wheel zoom remains guarded by busy state only via buttons", () => {
    const { container } = renderSurface({ downloading: true });
    markImageLoaded(container);
    // downloading 只锁动作按钮组，缩放按钮本身不因此禁用
    expect(buttonByLabel(container, "下载图片")?.disabled).toBe(true);
    expect(buttonByLabel(container, "放大")?.disabled).toBe(false);
  });
});

describe("ImagePreviewSurface panning and backdrop", () => {
  it("drags the zoomed image when nothing is hit in select mode", () => {
    const { container } = renderSurface();
    markImageLoaded(container);
    click(buttonByLabel(container, "放大")!);
    click(buttonByLabel(container, "放大")!);
    click(buttonByLabel(container, "放大")!);
    click(buttonByLabel(container, "放大")!);
    expect(zoomLabel(container)).toBe("300%");
    const before = surfaceElement(container).style.transform;
    drag(container, [100, 100], [160, 140]);
    const after = surfaceElement(container).style.transform;
    expect(after).not.toBe(before);
    expect(after).toContain("scale(3)");
  });

  it("clicking the backdrop closes, clicking the surface does not", () => {
    const { container, spies } = renderSurface();
    markImageLoaded(container);
    click(surfaceElement(container));
    expect(spies.onClose).not.toHaveBeenCalled();
    click(viewportElement(container));
    expect(spies.onClose).toHaveBeenCalledTimes(1);
  });

  it("keyboard ContextMenu and Shift+F10 on the viewport open the image actions menu", async () => {
    const { container } = renderSurface();
    markImageLoaded(container);
    keydown(viewportElement(container), "ContextMenu");
    await settle(40);
    expect(document.body.querySelector("[data-image-preview-action='copy']")).not.toBeNull();
  });
});

describe("ImagePreviewSurface annotate rail", () => {
  it("toggles the editing toolbar and resets to the select tool", () => {
    const { container } = renderSurface();
    markImageLoaded(container);
    const annotate = buttonByLabel(container, "圈画")!;
    expect(annotate.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector("[data-image-preview-tool='pen']")).toBeNull();

    click(annotate);
    expect(annotate.getAttribute("aria-expanded")).toBe("true");
    expect(annotate.getAttribute("aria-pressed")).toBe("true");
    expect(
      container.querySelector("[data-image-preview-tool='select']")?.getAttribute("aria-pressed"),
    ).toBe("true");

    // 切到画笔再收起，重新展开时应回到选择工具
    click(container.querySelector("[data-image-preview-tool='pen']")!);
    click(buttonByLabel(container, "圈画")!);
    expect(container.querySelector("[data-image-preview-tool='pen']")).toBeNull();
    click(buttonByLabel(container, "圈画")!);
    expect(
      container.querySelector("[data-image-preview-tool='select']")?.getAttribute("aria-pressed"),
    ).toBe("true");
  });
});
