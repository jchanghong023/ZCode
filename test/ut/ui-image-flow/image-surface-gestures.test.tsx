// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it } from "bun:test";
import { UI_MESSAGES } from "../../../packages/ui/src/i18n/localeMessages.js";
import {
  buttonByLabel,
  click,
  keydown,
  pointer,
  setInputValue,
} from "../ui-preferences/harness.js";
import {
  drag,
  installSurfaceLayout,
  markImageLoaded,
  renderSurface,
  surfaceElement,
  viewportElement,
} from "../ui-preferences/image-surface-fixtures.js";

beforeEach(installSurfaceLayout);

function control(root: ParentNode, id: string): HTMLButtonElement {
  const button = buttonByLabel(root, UI_MESSAGES[id] ?? id);
  if (!button) throw new Error(`Missing preview control: ${id}`);
  return button;
}

function editor() {
  const { container } = renderSurface();
  markImageLoaded(container);
  click(control(container, "preview.image.annotate"));
  return { container, surface: surfaceElement(container), viewport: viewportElement(container) };
}

function marks(root: ParentNode) {
  return Array.from(root.querySelectorAll("svg g[data-annotation-id]"));
}

function wheel(viewport: HTMLElement, deltaY: number, deltaMode = 0) {
  const event = new WheelEvent("wheel", {
    bubbles: true,
    cancelable: true,
    clientX: 400,
    clientY: 300,
    deltaY,
    deltaMode,
  });
  act(() => {
    viewport.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

it("cancels only the unfinished stroke when a second touch starts zooming", () => {
  const { container, surface } = editor();
  click(control(container, "imageEditor.rectangle"));
  drag(container, [80, 60], [240, 180]);
  const original = marks(surface)[0];
  click(control(container, "imageEditor.pen"));
  pointer(surface, "pointerdown", { pointerId: 5, x: 100, y: 100 });
  pointer(surface, "pointermove", { pointerId: 5, x: 140, y: 100 });
  expect(marks(surface)).toHaveLength(2);

  pointer(surface, "pointerdown", { pointerId: 8, x: 240, y: 100 });
  expect(marks(surface)).toEqual<unknown>([original]);
  pointer(surface, "pointermove", { pointerId: 8, x: 340, y: 100 });
  expect(control(container, "markdownImage.zoomIn").disabled).toBe(false);
  expect(surface.style.transform).toMatch(/scale\(2\)$/);
  pointer(surface, "pointermove", { pointerId: 8, x: 640, y: 100 });
  expect(control(container, "markdownImage.zoomIn").disabled).toBe(true);
  expect(surface.style.transform).toMatch(/scale\(3\)$/);
  pointer(surface, "pointerup", { pointerId: 8 });
  pointer(surface, "pointermove", { pointerId: 5, x: 180, y: 140 });
  pointer(surface, "pointerup", { pointerId: 5 });
  expect(marks(surface)).toEqual<unknown>([original]);
  click(control(container, "imageEditor.undo"));
  expect(marks(surface)).toHaveLength(0);
});

it("consumes line/page wheel zoom after load, but leaves the active drawing gesture alone", () => {
  const { container } = renderSurface();
  const viewport = viewportElement(container);
  const surface = surfaceElement(container);
  expect(wheel(viewport, -4, WheelEvent.DOM_DELTA_LINE)).toBe(false);
  markImageLoaded(container);
  click(control(container, "preview.image.annotate"));
  click(control(container, "imageEditor.rectangle"));
  pointer(surface, "pointerdown", { x: 80, y: 60 });
  expect(wheel(viewport, -1, WheelEvent.DOM_DELTA_PAGE)).toBe(false);
  expect(surface.style.transform).toMatch(/scale\(1\)$/);
  pointer(surface, "pointermove", { x: 240, y: 180 });
  pointer(surface, "pointerup", { x: 240, y: 180 });
  expect(marks(surface)[0]?.querySelector("rect")?.getAttribute("width")).toBe("200");

  expect(wheel(viewport, -4, WheelEvent.DOM_DELTA_LINE)).toBe(true);
  expect(
    container.querySelector(`[title="${UI_MESSAGES["preview.image.resetZoom"]}"]`)?.textContent,
  ).toBe("114%");
  expect(wheel(viewport, -1, WheelEvent.DOM_DELTA_PAGE)).toBe(true);
  expect(
    container.querySelector(`[title="${UI_MESSAGES["preview.image.resetZoom"]}"]`)?.textContent,
  ).toBe("207%");
});

it("commits release-before-pointerup only once, but rolls back a cancelled move and a mid-press capture loss", () => {
  const { container, surface } = editor();
  click(control(container, "imageEditor.rectangle"));
  pointer(surface, "pointerdown", { x: 80, y: 60 });
  pointer(surface, "pointermove", { x: 240, y: 180 });
  pointer(surface, "lostpointercapture", { buttons: 0 });
  pointer(surface, "pointerup");
  expect(marks(surface)).toHaveLength(1);
  const rect = marks(surface)[0]?.querySelector("rect");
  if (!rect) throw new Error("Missing committed rectangle");
  click(control(container, "imageEditor.select"));
  pointer(rect, "pointerdown", { x: 120, y: 100 });
  pointer(surface, "pointermove", { x: 200, y: 160 });
  expect(Number(rect.getAttribute("x"))).toBeCloseTo(200);
  pointer(surface, "pointercancel");
  expect(rect.getAttribute("x")).toBe("100");

  click(control(container, "imageEditor.pen"));
  pointer(surface, "pointerdown", { x: 320, y: 240 });
  pointer(surface, "pointermove", { x: 400, y: 300 });
  pointer(surface, "lostpointercapture", { buttons: 1 });
  expect(marks(surface)).toHaveLength(1);
  click(control(container, "imageEditor.undo"));
  expect(marks(surface)).toHaveLength(0);
  click(control(container, "imageEditor.redo"));
  expect(marks(surface)[0]?.querySelector("rect")?.getAttribute("x")).toBe("100");
});

it("places successive text labels and commits the last draft if the drawing rail is collapsed", () => {
  const { container, surface } = editor();
  click(control(container, "imageEditor.text"));
  drag(container, [80, 60], [80, 60]);
  setInputValue(container.querySelector("input[type='text'], input:not([type])")!, "First note");
  drag(container, [240, 180], [240, 180]);
  expect(marks(surface).map((mark) => mark.textContent)).toEqual(["First note"]);
  setInputValue(container.querySelector("input[type='text'], input:not([type])")!, "Second note");
  click(control(container, "preview.image.annotate"));
  expect(container.querySelector("input[type='text'], input:not([type])")).toBeNull();
  expect(
    marks(surface).map((mark) => [mark.textContent, mark.querySelector("text")?.getAttribute("x")]),
  ).toEqual([
    ["First note", "100"],
    ["Second note", "300"],
  ]);
  click(control(container, "preview.image.annotate"));
  click(control(container, "imageEditor.undo"));
  expect(marks(surface).map((mark) => mark.textContent)).toEqual(["First note"]);
});

it("keeps native Backspace in an editable field and invalidates redo after a new annotation", () => {
  const { container, surface } = editor();
  click(control(container, "imageEditor.rectangle"));
  drag(container, [80, 60], [240, 180]);
  click(control(container, "imageEditor.select"));
  const rect = marks(surface)[0]?.querySelector("rect");
  if (!rect) throw new Error("Missing rectangle to select");
  pointer(rect, "pointerdown", { x: 120, y: 100 });
  pointer(rect, "pointerup", { x: 120, y: 100 });
  const editable = document.createElement("div");
  editable.setAttribute("contenteditable", "true");
  container.append(editable);
  expect(keydown(editable, "Backspace").defaultPrevented).toBe(false);
  expect(marks(surface)).toHaveLength(1);
  expect(keydown(window, "Backspace").defaultPrevented).toBe(true);
  expect(marks(surface)).toHaveLength(0);
  click(control(container, "imageEditor.undo"));
  expect(marks(surface)).toHaveLength(1);
  expect(control(container, "imageEditor.redo").disabled).toBe(false);
  click(control(container, "imageEditor.pen"));
  drag(container, [320, 240], [400, 300]);
  expect(marks(surface)).toHaveLength(2);
  expect(marks(surface)[1]?.querySelector("polyline")).not.toBeNull();
  expect(control(container, "imageEditor.redo").disabled).toBe(true);
});
