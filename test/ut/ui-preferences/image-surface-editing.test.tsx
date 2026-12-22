// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "bun:test";

const mocks = vi.hoisted(() => ({ toast: vi.fn(), warn: vi.fn() }));
vi.mock("@/components/ui/toast.js", () => ({ toast: mocks.toast }));
vi.mock("@/logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: mocks.warn, error: vi.fn() },
}));

import { registerImageComposerTarget } from "../../../packages/ui/src/image-preview-editor/composerTarget.js";
import type { ImageComposerTarget } from "../../../packages/ui/src/image-preview-editor/contract.js";
import {
  buttonByLabel,
  byText,
  click,
  flush,
  keydown,
  pointer,
  polyfillDom,
  setInputValue,
} from "./harness.js";
import {
  drag,
  installSurfaceLayout,
  markImageLoaded,
  renderSurface,
  resetCanvasExport,
  stubCanvasExport,
  surfaceElement,
} from "./image-surface-fixtures.js";

polyfillDom();

beforeEach(() => {
  mocks.toast.mockClear();
  mocks.warn.mockClear();
  installSurfaceLayout();
});

function openEditor(container: HTMLElement): void {
  markImageLoaded(container);
  click(buttonByLabel(container, "圈画")!);
}

function pickTool(container: HTMLElement, tool: string): void {
  click(container.querySelector(`[data-image-preview-tool='${tool}']`)!);
}

function drawRectangle(container: HTMLElement): void {
  pickTool(container, "rectangle");
  drag(container, [80, 60], [240, 180]);
}

function annotationRect(container: HTMLElement): SVGRectElement | null {
  return container.querySelector("svg rect");
}

function saveButton(container: HTMLElement): HTMLButtonElement | undefined {
  return container.querySelector<HTMLButtonElement>("[data-image-preview-save]") ?? undefined;
}

describe("drawing annotations", () => {
  it("a dragged rectangle renders at natural-image coordinates with the current color fallbacks", () => {
    const { container } = renderSurface();
    openEditor(container);
    drawRectangle(container);
    // 像素换算：client (80,60)->(100,100)，(240,180)->(300,300)（自然尺寸 1000x1000，画布 800x600 映射时 fit 不影响坐标换算）
    const rect = annotationRect(container);
    expect(rect).not.toBeNull();
    expect(rect?.getAttribute("x")).toBe("100");
    expect(rect?.getAttribute("y")).toBe("100");
    expect(rect?.getAttribute("width")).toBe("200");
    expect(rect?.getAttribute("height")).toBe("200");
    const group = container.querySelector("svg g[data-annotation-id]");
    expect(group?.getAttribute("stroke")).toBe("#ef4444");
    // 产生标注后出现保存入口
    expect(saveButton(container)?.textContent).toContain("下载标注图片");
  });

  it("a rectangle drawn from bottom-right to top-left is normalized", () => {
    const { container } = renderSurface();
    openEditor(container);
    pickTool(container, "rectangle");
    drag(container, [240, 180], [80, 60]);
    const rect = annotationRect(container);
    expect(rect?.getAttribute("x")).toBe("100");
    expect(rect?.getAttribute("y")).toBe("100");
    expect(rect?.getAttribute("width")).toBe("200");
    expect(rect?.getAttribute("height")).toBe("200");
  });

  it("a zero-size rectangle click does not create an annotation or dirty state", () => {
    const { container } = renderSurface();
    openEditor(container);
    pickTool(container, "rectangle");
    drag(container, [120, 120], [120, 120]);
    expect(container.querySelector("svg g[data-annotation-id]")).toBeNull();
    expect(saveButton(container)).toBeUndefined();
  });

  it("a pen tap without movement leaves a single filled dot", () => {
    const { container } = renderSurface();
    openEditor(container);
    pickTool(container, "pen");
    const surface = surfaceElement(container);
    pointer(surface, "pointerdown", { x: 80, y: 60 });
    pointer(surface, "pointerup", { x: 80, y: 60, buttons: 0 });
    const dot = container.querySelector("svg g[data-annotation-id] circle");
    expect(dot).not.toBeNull();
    expect(dot?.getAttribute("cx")).toBe("100");
    expect(dot?.getAttribute("cy")).toBe("100");
    expect(dot?.getAttribute("fill")).toBe("#ef4444");
  });

  it("a pen drag leaves a polyline through the dragged points", () => {
    const { container } = renderSurface();
    openEditor(container);
    pickTool(container, "pen");
    drag(container, [80, 60], [160, 120]);
    const polyline = container.querySelector("svg g[data-annotation-id] polyline");
    expect(polyline).not.toBeNull();
    expect(polyline?.getAttribute("points")).toContain("100,100");
    expect(polyline?.getAttribute("points")).toContain("200,200");
  });

  it("ellipse and arrow tools render their shapes", () => {
    const { container } = renderSurface();
    openEditor(container);
    pickTool(container, "ellipse");
    drag(container, [80, 60], [240, 180]);
    const ellipse = container.querySelector("svg ellipse");
    expect(ellipse?.getAttribute("cx")).toBe("200");
    expect(ellipse?.getAttribute("cy")).toBe("200");
    expect(ellipse?.getAttribute("rx")).toBe("100");
    expect(ellipse?.getAttribute("ry")).toBe("100");

    pickTool(container, "arrow");
    drag(container, [80, 60], [240, 180]);
    const path = container.querySelectorAll("svg path")[0];
    expect(path?.getAttribute("d")).toContain("M100,100");
    expect(path?.getAttribute("d")).toContain("L300,300");
  });

  it("drawing before entering edit mode only pans/previews and adds nothing", () => {
    const { container } = renderSurface();
    markImageLoaded(container);
    // 未打开编辑轨时工具栏不存在，surface 上拖拽不会生成标注
    drag(container, [80, 60], [240, 180]);
    expect(container.querySelector("svg g[data-annotation-id]")).toBeNull();
    expect(saveButton(container)).toBeUndefined();
  });
});

describe("text annotations", () => {
  function startText(container: HTMLElement): HTMLInputElement {
    pickTool(container, "text");
    pointer(surfaceElement(container), "pointerdown", { x: 160, y: 120 });
    pointer(surfaceElement(container), "pointerup", { x: 160, y: 120, buttons: 0 });
    return container.querySelector<HTMLInputElement>("input[aria-label='标注文字']")!;
  }

  it("applying text renders it at the tapped natural coordinate", () => {
    const { container } = renderSurface();
    openEditor(container);
    const input = startText(container);
    expect(input).not.toBeNull();
    setInputValue(input, "中文批注");
    const apply = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "添加文字",
    )!;
    click(apply);
    const text = container.querySelector("svg text");
    expect(text?.textContent).toBe("中文批注");
    expect(text?.getAttribute("x")).toBe("200");
    expect(text?.getAttribute("y")).toBe("200");
    expect(container.querySelector("input[aria-label='标注文字']")).toBeNull();
  });

  it("Enter commits text, Escape discards it, empty Enter closes without annotating", async () => {
    const { container } = renderSurface();
    openEditor(container);
    const input = startText(container);
    setInputValue(input, "回车提交");
    keydown(input, "Enter");
    expect(container.querySelector("svg text")?.textContent).toBe("回车提交");

    const second = startText(container);
    setInputValue(second, "将被丢弃");
    keydown(second, "Escape");
    expect(Array.from(container.querySelectorAll("svg text")).map((t) => t.textContent)).toEqual([
      "回车提交",
    ]);

    const third = startText(container);
    keydown(third, "Enter");
    expect(container.querySelectorAll("svg text")).toHaveLength(1);
    await flush();
  });

  it("whitespace-only text is not committed on apply", () => {
    const { container } = renderSurface();
    openEditor(container);
    const input = startText(container);
    setInputValue(input, "   ");
    const apply = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "添加文字",
    )!;
    click(apply);
    expect(container.querySelector("svg text")).toBeNull();
    expect(saveButton(container)).toBeUndefined();
  });
});

describe("undo/redo and keyboard editing", () => {
  it("toolbar undo/redo remove and restore the last annotation", () => {
    const { container } = renderSurface();
    openEditor(container);
    drawRectangle(container);
    expect(buttonByLabel(container, "撤销")?.disabled).toBe(false);
    expect(buttonByLabel(container, "重做")?.disabled).toBe(true);

    click(buttonByLabel(container, "撤销")!);
    expect(container.querySelector("svg g[data-annotation-id]")).toBeNull();
    expect(buttonByLabel(container, "重做")?.disabled).toBe(false);
    expect(saveButton(container)).toBeUndefined();

    click(buttonByLabel(container, "重做")!);
    expect(container.querySelector("svg g[data-annotation-id]")).not.toBeNull();
    expect(saveButton(container)).not.toBeUndefined();
  });

  it("Ctrl+Z undoes and Ctrl+Shift+Z redoes", () => {
    const { container } = renderSurface();
    openEditor(container);
    drawRectangle(container);
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(container.querySelector("svg g[data-annotation-id]")).toBeNull();
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Z",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(container.querySelector("svg g[data-annotation-id]")).not.toBeNull();
  });

  it("selecting an annotation and pressing Delete removes it and clears dirty state", () => {
    const { container } = renderSurface();
    openEditor(container);
    drawRectangle(container);
    pickTool(container, "select");
    const rect = container.querySelector("svg rect")!;
    pointer(rect, "pointerdown", { x: 120, y: 100 });
    pointer(rect, "pointerup", { x: 120, y: 100, buttons: 0 });
    // 选中框出现
    expect(container.querySelector("svg [data-selection]")).not.toBeNull();
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }),
      );
    });
    expect(container.querySelector("svg g[data-annotation-id]")).toBeNull();
    expect(saveButton(container)).toBeUndefined();
  });

  it("moving a selected annotation by dragging updates its position without adding a new one", () => {
    const { container } = renderSurface();
    openEditor(container);
    drawRectangle(container);
    pickTool(container, "select");
    const rect = container.querySelector("svg rect")!;
    pointer(rect, "pointerdown", { x: 120, y: 100 });
    pointer(rect, "pointermove", { x: 200, y: 160 });
    pointer(rect, "pointerup", { x: 200, y: 160, buttons: 0 });
    const groups = container.querySelectorAll("svg g[data-annotation-id]");
    expect(groups).toHaveLength(1);
    const moved = container.querySelector("svg rect");
    // 位移 (80,60) 画布像素 -> 自然坐标 (100,100)（浮点换算容差）
    expect(Number(moved?.getAttribute("x"))).toBeCloseTo(200);
    expect(Number(moved?.getAttribute("y"))).toBeCloseTo(200);
  });
});

describe("saving annotated images", () => {
  it("save without a composer downloads via an anchor and reports saved", async () => {
    const { createObjectURL, anchorClick } = stubCanvasExport();
    const { container, spies } = renderSurface({ filename: "screenshot.png" });
    openEditor(container);
    drawRectangle(container);
    const save = saveButton(container)!;
    expect(save.textContent).toContain("下载标注图片");
    click(save);
    await flush();
    expect(mocks.toast).toHaveBeenCalledWith("已开始下载标注图片。");
    expect(anchorClick).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalled();
    expect(spies.onSaved).toHaveBeenCalledTimes(1);
  });

  it("save with a composer appends an -edited.png file to the composer", async () => {
    stubCanvasExport();
    const append = vi.fn<ImageComposerTarget["append"]>().mockReturnValue(true);
    const unregister = registerImageComposerTarget({ append });
    try {
      const { container, spies } = renderSurface({ filename: "my shot.png" });
      openEditor(container);
      drawRectangle(container);
      const save = saveButton(container)!;
      expect(save.textContent).toContain("添加到聊天");
      click(save);
      await flush();
      expect(append).toHaveBeenCalledTimes(1);
      const file = append.mock.calls[0]?.[0];
      expect(file).toBeInstanceOf(File);
      expect(file?.name).toBe("my shot-edited.png");
      expect(file?.type).toBe("image/png");
      expect(mocks.toast).toHaveBeenCalledWith("已添加，发送前还可移除");
      expect(spies.onSaved).toHaveBeenCalledTimes(1);
      expect(mocks.toast).not.toHaveBeenCalledWith("已开始下载标注图片。");
    } finally {
      unregister();
    }
  });

  it("composer rejection surfaces the save failure toast and keeps editing alive", async () => {
    stubCanvasExport();
    const append = vi.fn(() => false);
    const unregister = registerImageComposerTarget({ append });
    try {
      const { container, spies } = renderSurface();
      openEditor(container);
      drawRectangle(container);
      click(saveButton(container)!);
      await flush();
      expect(mocks.toast).toHaveBeenCalledWith("图片保存失败，请重试");
      expect(spies.onSaved).not.toHaveBeenCalled();
      expect(saveButton(container)).not.toBeUndefined();
    } finally {
      unregister();
    }
  });

  it("canvas export failure surfaces the save failure toast", async () => {
    resetCanvasExport();
    const { container, spies } = renderSurface();
    openEditor(container);
    drawRectangle(container);
    click(saveButton(container)!);
    await flush();
    expect(mocks.toast).toHaveBeenCalledWith("图片保存失败，请重试");
    expect(spies.onSaved).not.toHaveBeenCalled();
  });

  it("cross-origin images cannot be annotated-saved: save entry is disabled with the reason", () => {
    const { container } = renderSurface({ src: "https://other.example/pic.png" });
    openEditor(container);
    drawRectangle(container);
    const save = saveButton(container)!;
    expect(save.disabled).toBe(true);
    expect(save.getAttribute("title")).toBe(
      "远端图片受跨域限制，无法合成标注；可下载原图或改用同源图片。",
    );
  });
});

describe("navigation guard for unsaved annotations", () => {
  it("proceeds immediately when clean", () => {
    const { container, spies, currentGuard } = renderSurface();
    void container;
    const proceed = vi.fn();
    currentGuard()(proceed);
    expect(proceed).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain("标注尚未保存");
    expect(spies.onClose).not.toHaveBeenCalled();
  });

  it("dirty exit asks first; keep-editing cancels, discard proceeds", async () => {
    const { container, currentGuard } = renderSurface();
    openEditor(container);
    drawRectangle(container);
    const proceed = vi.fn();
    currentGuard()(proceed);
    await flush();
    expect(document.body.textContent).toContain("标注尚未保存");
    expect(document.body.textContent).toContain("要下载标注图片吗？");

    click(byText(document.body, "继续编辑", "button"));
    await flush();
    expect(proceed).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("标注尚未保存");
    expect(container.querySelector("svg g[data-annotation-id]")).not.toBeNull();

    currentGuard()(proceed);
    await flush();
    click(byText(document.body, "放弃修改", "button"));
    await flush();
    expect(proceed).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain("标注尚未保存");
  });

  it("saving from the exit dialog proceeds after a successful export", async () => {
    stubCanvasExport();
    const { container, currentGuard, unmount } = renderSurface();
    openEditor(container);
    drawRectangle(container);
    // 真实宿主在 proceed 后卸载预览（切图/关闭），对话框随之消失
    const proceed = vi.fn(() => unmount());
    currentGuard()(proceed);
    await flush();
    const dialogSave = byText(document.body, "下载标注图片", "button") as HTMLButtonElement;
    click(dialogSave);
    await flush();
    expect(mocks.toast).toHaveBeenCalledWith("已开始下载标注图片。");
    expect(proceed).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain("标注尚未保存");
  });

  it("Escape in the exit dialog keeps editing without proceeding", async () => {
    const { container, currentGuard } = renderSurface();
    openEditor(container);
    drawRectangle(container);
    const proceed = vi.fn();
    currentGuard()(proceed);
    await flush();
    const dialog = Array.from(document.body.querySelectorAll("[role='alertdialog']")).find(
      (element) => element.textContent?.includes("标注尚未保存"),
    );
    expect(dialog).toBeTruthy();
    keydown(dialog!, "Escape");
    await flush();
    expect(proceed).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("标注尚未保存");
  });
});
