// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { DiagramPreviewDialog } from "../../../packages/ui/src/components/ai-elements/diagram-preview-dialog.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";

const SVG =
  "<svg viewBox='0 0 200 100' xmlns='http://www.w3.org/2000/svg'><rect x='10' y='10' width='50' height='20' fill='red'/><text x='20' y='50'>Node</text></svg>";

function tree(node: React.ReactNode): React.ReactNode {
  return (
    <ZCodeIntlProvider>
      <TooltipProvider>{node}</TooltipProvider>
    </ZCodeIntlProvider>
  );
}

function buttonByLabel(root: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll("button")).find(
    (button) => button.getAttribute("aria-label") === label,
  );
}

function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function percentLabel(container: HTMLElement): string {
  const button = Array.from(container.querySelectorAll("button")).find((candidate) =>
    /^\d+%$/.test(candidate.textContent?.trim() ?? ""),
  );
  return button?.textContent?.trim() ?? "";
}

function contentElement(container: HTMLElement): HTMLElement {
  const titled = Array.from(container.querySelectorAll<HTMLElement>("[role='img']")).find((el) =>
    el.innerHTML.includes("<svg"),
  );
  if (!titled) throw new Error("diagram content not found");
  return titled;
}

beforeEach(() => {
  // Run the fit frame synchronously so the initial transform settles inside act.
  Object.defineProperty(window, "requestAnimationFrame", {
    configurable: true,
    writable: true,
    value: (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    },
  });
  Object.defineProperty(window, "cancelAnimationFrame", {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
});

describe("DiagramPreviewDialog visibility", () => {
  it("renders nothing while closed and the diagram with its title when open", () => {
    render(
      tree(
        <DiagramPreviewDialog open={false} onOpenChange={vi.fn()} svg={SVG} title="Flow chart" />,
      ),
    );
    expect(document.body.querySelector("svg")).toBeNull();

    render(tree(<DiagramPreviewDialog open onOpenChange={vi.fn()} svg={SVG} title="Flow chart" />));
    expect(document.body.textContent).toContain("Flow chart");
    expect(contentElement(document.body).querySelector("svg rect")).not.toBeNull();
    expect(contentElement(document.body).getAttribute("aria-label")).toBe("Flow chart");
  });

  it("closes through the header close button", () => {
    const onOpenChange = vi.fn();
    render(
      tree(<DiagramPreviewDialog open onOpenChange={onOpenChange} svg={SVG} title="Flow chart" />),
    );
    click(buttonByLabel(document.body, "关闭预览") as Element);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("DiagramPreviewDialog zoom controls", () => {
  it("zooms in and out by button and reports the percentage", () => {
    render(tree(<DiagramPreviewDialog open onOpenChange={vi.fn()} svg={SVG} title="Flow chart" />));
    const before = percentLabel(document.body);
    click(buttonByLabel(document.body, "放大") as Element);
    expect(percentLabel(document.body)).not.toBe(before);
    expect(Number(percentLabel(document.body).replace("%", ""))).toBeGreaterThan(
      Number(before.replace("%", "") || "0"),
    );
    click(buttonByLabel(document.body, "缩小") as Element);
    expect(percentLabel(document.body)).toBe(before);
  });

  it("zooms from the keyboard, ignoring unrelated keys", () => {
    render(tree(<DiagramPreviewDialog open onOpenChange={vi.fn()} svg={SVG} title="Flow chart" />));
    const before = percentLabel(document.body);
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "x", bubbles: true, cancelable: true }),
      );
    });
    expect(percentLabel(document.body)).toBe(before);
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true }),
      );
    });
    expect(Number(percentLabel(document.body).replace("%", ""))).toBeGreaterThan(
      Number(before.replace("%", "") || "0"),
    );
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "-", bubbles: true, cancelable: true }),
      );
    });
    expect(percentLabel(document.body)).toBe(before);
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "=", bubbles: true, cancelable: true }),
      );
    });
    expect(Number(percentLabel(document.body).replace("%", ""))).toBeGreaterThan(
      Number(before.replace("%", "") || "0"),
    );

    // A keydown the page already claimed must not zoom the diagram behind it.
    const zoomed = percentLabel(document.body);
    const claimed = new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true });
    claimed.preventDefault();
    act(() => {
      window.dispatchEvent(claimed);
    });
    expect(percentLabel(document.body)).toBe(zoomed);
  });

  it("clamps repeated zooming at the maximum scale", () => {
    render(tree(<DiagramPreviewDialog open onOpenChange={vi.fn()} svg={SVG} title="Flow chart" />));
    for (let index = 0; index < 12; index += 1) {
      click(buttonByLabel(document.body, "放大") as Element);
    }
    expect(percentLabel(document.body)).toBe("400%");
  });

  it("zooms to a preset scale and resets through the zoom menu", async () => {
    render(tree(<DiagramPreviewDialog open onOpenChange={vi.fn()} svg={SVG} title="Flow chart" />));
    const menuButton = buttonByLabel(document.body, "缩放比例") as Element;
    act(() => {
      menuButton.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
      );
    });
    click(menuButton);
    await act(async () => {
      await Promise.resolve();
    });
    const preset = Array.from(
      document.body.querySelectorAll<HTMLElement>("[role='menuitem']"),
    ).find((item) => item.textContent?.includes("缩放到 200%"));
    expect(preset).toBeDefined();
    click(preset as Element);
    expect(percentLabel(document.body)).toBe("200%");

    const reopenButton = buttonByLabel(document.body, "缩放比例") as Element;
    act(() => {
      reopenButton.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
      );
    });
    click(reopenButton);
    await act(async () => {
      await Promise.resolve();
    });
    const resetItem = Array.from(
      document.body.querySelectorAll<HTMLElement>("[role='menuitem']"),
    ).find((item) => item.textContent?.includes("重置缩放"));
    expect(resetItem).toBeDefined();
    click(resetItem as Element);
    expect(percentLabel(document.body)).toBe("100%");
  });
});

describe("DiagramPreviewDialog pan and wheel", () => {
  it("pans by dragging with a pointer", () => {
    render(tree(<DiagramPreviewDialog open onOpenChange={vi.fn()} svg={SVG} title="Flow chart" />));
    const content = contentElement(document.body);
    const before = content.style.transform;
    const viewport = content.parentElement as Element;
    act(() => {
      viewport.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }),
      );
    });
    act(() => {
      viewport.dispatchEvent(
        new MouseEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          clientX: 60,
          clientY: 45,
        }),
      );
    });
    expect(content.style.transform).not.toBe(before);
    expect(content.style.transform).toContain("translate(50px, 35px)");
    act(() => {
      viewport.dispatchEvent(
        new MouseEvent("pointerup", { bubbles: true, cancelable: true, clientX: 60, clientY: 45 }),
      );
    });
    // After release, stray moves no longer pan.
    const settled = content.style.transform;
    act(() => {
      viewport.dispatchEvent(
        new MouseEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          clientX: 200,
          clientY: 200,
        }),
      );
    });
    expect(content.style.transform).toBe(settled);
  });

  it("pans on plain wheel and zooms on ctrl wheel", () => {
    render(tree(<DiagramPreviewDialog open onOpenChange={vi.fn()} svg={SVG} title="Flow chart" />));
    const content = contentElement(document.body);
    const viewport = content.parentElement as Element;
    const wheel = (init: WheelEventInit) =>
      act(() => {
        viewport.dispatchEvent(
          new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init }),
        );
      });
    const initialTransform = content.style.transform;
    const initialPercent = percentLabel(document.body);
    wheel({ deltaX: -30, deltaY: -20, clientX: 100, clientY: 80 });
    expect(content.style.transform).not.toBe(initialTransform);
    expect(percentLabel(document.body)).toBe(initialPercent);
    wheel({ deltaY: -100, ctrlKey: true, clientX: 100, clientY: 80 });
    expect(Number(percentLabel(document.body).replace("%", ""))).toBeGreaterThan(
      Number(initialPercent.replace("%", "") || "0"),
    );
  });
});

function pointerEvent(
  type: string,
  pointerId: number,
  clientX: number,
  clientY: number,
): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  return event;
}

describe("DiagramPreviewDialog pinch gesture", () => {
  it("pinches to zoom around the gesture centre and keeps dragging with the remaining finger", () => {
    render(tree(<DiagramPreviewDialog open onOpenChange={vi.fn()} svg={SVG} title="Flow chart" />));
    const content = contentElement(document.body);
    const viewport = content.parentElement as Element;
    const fire = (event: MouseEvent) =>
      act(() => {
        viewport.dispatchEvent(event);
      });
    fire(pointerEvent("pointerdown", 1, 10, 10));
    fire(pointerEvent("pointerdown", 2, 30, 10));
    fire(pointerEvent("pointermove", 2, 50, 10));
    expect(content.style.transform).toContain("translate(-10px, -10px) scale(2)");
    fire(pointerEvent("pointerup", 2, 50, 10));
    fire(pointerEvent("pointermove", 1, 25, 25));
    expect(content.style.transform).toContain("translate(5px, 5px) scale(2)");
    fire(pointerEvent("pointerup", 1, 25, 25));
  });

  it("keeps the scale when a pinch starts from a single point, and stops dragging on cancel", () => {
    render(tree(<DiagramPreviewDialog open onOpenChange={vi.fn()} svg={SVG} title="Flow chart" />));
    const content = contentElement(document.body);
    const viewport = content.parentElement as Element;
    const fire = (event: MouseEvent) =>
      act(() => {
        viewport.dispatchEvent(event);
      });
    fire(pointerEvent("pointerdown", 1, 10, 10));
    fire(pointerEvent("pointerdown", 2, 10, 10));
    fire(pointerEvent("pointermove", 2, 30, 10));
    expect(content.style.transform).toContain("translate(10px, 0px) scale(1)");
    fire(pointerEvent("pointercancel", 2, 30, 10));
    // The surviving finger keeps dragging from where the pinch ended.
    fire(pointerEvent("pointermove", 1, 30, 10));
    expect(content.style.transform).toContain("translate(30px, 0px) scale(1)");
    fire(pointerEvent("pointercancel", 1, 30, 10));
    fire(pointerEvent("pointermove", 1, 90, 90));
    expect(content.style.transform).toContain("translate(30px, 0px) scale(1)");
  });

  it("ignores moves from pointers that never pressed down", () => {
    render(tree(<DiagramPreviewDialog open onOpenChange={vi.fn()} svg={SVG} title="Flow chart" />));
    const content = contentElement(document.body);
    const viewport = content.parentElement as Element;
    const before = content.style.transform;
    act(() => {
      viewport.dispatchEvent(pointerEvent("pointermove", 9, 120, 120));
    });
    expect(content.style.transform).toBe(before);
  });
});

describe("DiagramPreviewDialog bounds measurement", () => {
  const originalGetBBox = SVGGraphicsElement.prototype.getBBox;

  function stubGetBBox(implementation: (element: Element) => DOMRect) {
    SVGGraphicsElement.prototype.getBBox = function (this: Element) {
      return implementation(this);
    };
  }

  function restoreGetBBox() {
    SVGGraphicsElement.prototype.getBBox = originalGetBBox;
  }

  it("fits the diagram using its measured bounds inside the stubbed viewport", () => {
    // jsdom reports no per-element geometry, so the dialog measures the root
    // SVG. A 40x30 diagram at (20,20) in a 240x180 viewport fits at
    // min((240-64)/40, (180-64)/30) = 3.866..., i.e. 387%.
    stubGetBBox(() => new DOMRect(20, 20, 40, 30));
    try {
      render(tree(<DiagramPreviewDialog open onOpenChange={vi.fn()} svg={SVG} title="Measured" />));
      const content = contentElement(document.body);
      const viewport = content.parentElement as HTMLElement;
      Object.defineProperty(viewport, "clientWidth", { configurable: true, get: () => 240 });
      Object.defineProperty(viewport, "clientHeight", { configurable: true, get: () => 180 });
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      expect(percentLabel(document.body)).toBe("387%");
      expect(content.style.transform).toContain("scale(3.8666666666666667)");
    } finally {
      restoreGetBBox();
    }
  });

  it("falls back to the declared size when no element can be measured", () => {
    stubGetBBox(() => {
      throw new Error("not laid out");
    });
    try {
      const svg =
        "<svg width='120' height='80' xmlns='http://www.w3.org/2000/svg'><rect width='10' height='10'/></svg>";
      render(
        tree(<DiagramPreviewDialog open onOpenChange={vi.fn()} svg={svg} title="Unmeasured" />),
      );
      expect(contentElement(document.body).querySelector("svg rect")).not.toBeNull();
      expect(percentLabel(document.body)).toMatch(/^\d+%$/);
    } finally {
      restoreGetBBox();
    }
  });
});

describe("DiagramPreviewDialog fit on resize", () => {
  it("refits after a window resize until the user adjusts the view manually", () => {
    render(tree(<DiagramPreviewDialog open onOpenChange={vi.fn()} svg={SVG} title="Flow chart" />));
    const content = contentElement(document.body);
    const viewport = content.parentElement as HTMLElement;
    Object.defineProperty(viewport, "clientWidth", { configurable: true, get: () => 400 });
    Object.defineProperty(viewport, "clientHeight", { configurable: true, get: () => 300 });

    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    const fitted = percentLabel(document.body);
    // Manual zoom pins the view: a later resize must not snap back to fit.
    click(buttonByLabel(document.body, "放大") as Element);
    const manual = percentLabel(document.body);
    expect(manual).not.toBe(fitted);
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(percentLabel(document.body)).toBe(manual);
  });
});
