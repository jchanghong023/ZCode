// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "bun:test";
import { DiagramPreviewDialog } from "../../../packages/ui/src/components/ai-elements/diagram-preview-dialog.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { render } from "../support/render.js";

const diagram = '<svg viewBox="0 0 120 60" xmlns="http://www.w3.org/2000/svg"></svg>';

function preview(svg = diagram, open = true) {
  return (
    <ZCodeIntlProvider>
      <TooltipProvider>
        <DiagramPreviewDialog open={open} onOpenChange={vi.fn()} svg={svg} title="Network map" />
      </TooltipProvider>
    </ZCodeIntlProvider>
  );
}

function required<T>(node: T | null | undefined): T {
  if (node == null) throw new Error("Expected the preview control or content to be visible");
  return node;
}

function canvas() {
  const content = required(
    document.querySelector<HTMLElement>('[role="img"][aria-label="Network map"]'),
  );
  return { content, viewport: required(content.parentElement) };
}

function size(viewport: HTMLElement, width: number, height: number) {
  Object.defineProperties(viewport, {
    clientWidth: { configurable: true, value: width },
    clientHeight: { configurable: true, value: height },
  });
}

function resize() {
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

function zoomMenu() {
  return required(document.querySelector<HTMLButtonElement>('button[aria-label="缩放比例"]'));
}

function wheel(viewport: HTMLElement, init: WheelEventInit) {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  act(() => {
    viewport.dispatchEvent(event);
  });
  return event;
}

// jsdom creates SVG shapes as generic SVGElements and provides no rendered bbox.
function withSvgGeometry(bounds: (element: SVGElement) => DOMRect) {
  vi.stubGlobal("SVGGraphicsElement", SVGElement);
  const prototype = SVGElement.prototype;
  const original = Object.getOwnPropertyDescriptor(prototype, "getBBox");
  Object.defineProperty(prototype, "getBBox", {
    configurable: true,
    value(this: SVGElement) {
      return bounds(this);
    },
  });
  onTestFinished(() => {
    if (original) Object.defineProperty(prototype, "getBBox", original);
    else Reflect.deleteProperty(prototype, "getBBox");
  });
}

beforeEach(() => {
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    callback(0);
    return 1;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Diagram preview viewport", () => {
  it("fits the union of visible geometry in a nonzero viewBox instead of fitting hidden elements or the canvas background", () => {
    const boxes: Record<string, DOMRect> = {
      background: new DOMRect(100, 200, 400, 300),
      definitions: new DOMRect(-500, -500, 1000, 1000),
      hidden: new DOMRect(-500, -500, 1000, 1000),
      transparent: new DOMRect(-500, -500, 1000, 1000),
      empty: new DOMRect(900, 900, 0, 100),
      first: new DOMRect(120, 220, 20, 10),
      second: new DOMRect(170, 260, 30, 20),
    };
    withSvgGeometry((element) => {
      if (element.id === "unmeasurable") throw new Error("No layout for this shape");
      return boxes[element.id] ?? new DOMRect(100, 200, 400, 300);
    });
    render(
      preview(`
      <svg viewBox="100 200 400 300" width="100%" style="max-width: 400px" xmlns="http://www.w3.org/2000/svg">
        <rect id="background" style="opacity:1;stroke:none"/>
        <defs><rect id="definitions" style="opacity:1"/></defs>
        <rect id="hidden" style="opacity:1;visibility:hidden"/>
        <rect id="transparent" style="opacity:0"/>
        <rect id="empty" style="opacity:1"/>
        <path id="unmeasurable" style="opacity:1"/>
        <rect id="first" style="opacity:1"/>
        <text id="second" style="opacity:1">Target</text>
      </svg>
    `),
    );
    const { content, viewport } = canvas();
    size(viewport, 304, 244);
    resize();

    // The visible union is 80 × 60, starts 20 px inside the viewBox, and fits at 3×.
    expect(zoomMenu().textContent).toBe("300%");
    expect(content.style.transform).toBe("translate(-28px, -28px) scale(3)");
    expect(content.style.width).toBe("400px");
    expect(content.style.height).toBe("300px");
  });

  it("fits a replacement drawing from its intrinsic dimensions when its bounds cannot be measured", () => {
    withSvgGeometry(() => new DOMRect());
    // jsdom lacks the browser's SVGAnimatedLength width/height accessors.
    const prototype = SVGSVGElement.prototype;
    for (const dimension of ["width", "height"]) {
      if (dimension in prototype) continue;
      Object.defineProperty(prototype, dimension, {
        configurable: true,
        get(this: SVGSVGElement) {
          return { baseVal: { value: Number(this.getAttribute(dimension)) } };
        },
      });
      onTestFinished(() => {
        Reflect.deleteProperty(prototype, dimension);
      });
    }
    const { rerender } = render(preview());
    const { content, viewport } = canvas();
    size(viewport, 304, 244);
    resize();
    expect(zoomMenu().textContent).toBe("200%");
    wheel(viewport, { deltaX: 20, deltaY: 10 });
    expect(content.style.transform).toBe("translate(12px, 52px) scale(2)");

    rerender(
      preview(
        `<svg width="160" height="120" xmlns="http://www.w3.org/2000/svg"><text>Updated map</text></svg>`,
      ),
    );
    expect(content.textContent).toBe("Updated map");
    expect(zoomMenu().textContent).toBe("150%");
    expect(content.style.transform).toBe("translate(32px, 32px) scale(1.5)");
    expect(content.style.width).toBe("160px");
    expect(content.style.height).toBe("120px");
  });

  it("resumes fitting on resize after the user explicitly switches from manual panning to fit", async () => {
    render(preview());
    const { content, viewport } = canvas();
    size(viewport, 304, 184);
    resize();
    expect(zoomMenu().textContent).toBe("200%");

    wheel(viewport, { deltaX: 36, deltaY: 10 });
    expect(content.style.transform).toBe("translate(-4px, 22px) scale(2)");
    size(viewport, 184, 124);
    resize();
    expect(content.style.transform).toBe("translate(-4px, 22px) scale(2)");

    act(() => {
      zoomMenu().dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );
    });
    const fit = required(
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent === "适应窗口",
      ),
    );
    await act(async () => fit.click());
    expect(zoomMenu().textContent).toBe("100%");
    expect(content.style.transform).toBe("translate(32px, 32px) scale(1)");

    size(viewport, 244, 154);
    resize();
    expect(zoomMenu().textContent).toBe("150%");
    expect(content.style.transform).toBe("translate(32px, 32px) scale(1.5)");
  });

  it("anchors Ctrl+wheel locally, releases the wheel on close, and discards an interrupted drag", () => {
    const { rerender } = render(preview());
    const { content, viewport } = canvas();
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 200, 184, 124));
    size(viewport, 184, 124);
    resize();
    expect(content.style.transform).toBe("translate(32px, 32px) scale(1)");

    // The pointer is at (72, 62) in the viewport, or (40, 30) in the rendered diagram.
    expect(
      wheel(viewport, { ctrlKey: true, clientX: 172, clientY: 262, deltaY: -Math.log(2) * 100 })
        .defaultPrevented,
    ).toBe(true);
    expect(content.style.transform).toBe("translate(-8px, 2px) scale(2)");

    Object.defineProperty(viewport, "setPointerCapture", { value: vi.fn() });
    act(() => {
      viewport.dispatchEvent(
        new PointerEvent("pointerdown", {
          pointerId: 4,
          clientX: 172,
          clientY: 262,
          bubbles: true,
        }),
      );
    });
    rerender(preview(diagram, false));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(wheel(viewport, { deltaY: 10 }).defaultPrevented).toBe(false);

    rerender(preview());
    const reopened = canvas();
    size(reopened.viewport, 184, 124);
    resize();
    act(() => {
      reopened.viewport.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerId: 4,
          clientX: 220,
          clientY: 284,
          bubbles: true,
        }),
      );
    });
    expect(reopened.content.style.transform).toBe("translate(32px, 32px) scale(1)");
    expect(wheel(reopened.viewport, { deltaY: 10 }).defaultPrevented).toBe(true);
    expect(reopened.content.style.transform).toBe("translate(32px, 22px) scale(1)");
  });
});
