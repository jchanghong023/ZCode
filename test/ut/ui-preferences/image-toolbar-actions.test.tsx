// @vitest-environment jsdom
import { useRef } from "react";
import { Pencil } from "lucide-react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import type { copyPreviewImage } from "../../../packages/ui/src/lib/copyPreviewImage.js";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  warn: vi.fn(),
  copyPreviewImage: vi.fn<typeof copyPreviewImage>().mockResolvedValue(undefined),
  readBoundedImageBlob: vi.fn(() => Promise.resolve(new Blob(["x"], { type: "image/png" }))),
}));

vi.mock("@/components/ui/toast.js", () => ({ toast: mocks.toast }));
vi.mock("@/logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: mocks.warn, error: vi.fn() },
}));
vi.mock("@/lib/copyPreviewImage.js", () => ({ copyPreviewImage: mocks.copyPreviewImage }));
vi.mock("@/lib/imagePreviewDownload.js", () => ({
  readBoundedImageBlob: mocks.readBoundedImageBlob,
}));

import { render } from "../support/render.js";
import { ImageEditorToolbar } from "../../../packages/ui/src/image-preview-editor/ImageEditorToolbar.js";
import { ImagePreviewActions } from "../../../packages/ui/src/image-preview-editor/ImagePreviewActions.js";
import { registerImageComposerTarget } from "../../../packages/ui/src/image-preview-editor/composerTarget.js";
import type { ImageComposerTarget } from "../../../packages/ui/src/image-preview-editor/contract.js";
import type { AnnotationTool } from "../../../packages/ui/src/image-preview-editor/geometry.js";
import {
  buttonByLabel,
  click,
  contextMenu,
  flush,
  openWithKeyboard,
  pickItem,
  polyfillDom,
  setInputValue,
  settle,
  wrapIntl,
} from "./harness.js";

polyfillDom();

beforeEach(() => {
  mocks.toast.mockClear();
  mocks.warn.mockClear();
  mocks.copyPreviewImage.mockClear();
  mocks.copyPreviewImage.mockResolvedValue(undefined);
  mocks.readBoundedImageBlob.mockClear();
  mocks.readBoundedImageBlob.mockResolvedValue(new Blob(["x"], { type: "image/png" }));
});

const TOOLS: Array<[AnnotationTool, string]> = [
  ["select", "选择与移动"],
  ["pen", "画笔"],
  ["text", "文字"],
  ["rectangle", "矩形"],
  ["ellipse", "椭圆"],
  ["arrow", "箭头"],
];

describe("ImageEditorToolbar", () => {
  function renderToolbar(
    overrides: Partial<
      Pick<Parameters<typeof ImageEditorToolbar>[0], "canUndo" | "canRedo" | "disabled">
    > = {},
  ) {
    const props = {
      tool: "pen" as const,
      onTool: vi.fn<(tool: AnnotationTool) => void>(),
      color: "#ef4444",
      onColor: vi.fn(),
      undo: vi.fn(),
      redo: vi.fn(),
      canUndo: true,
      canRedo: false,
      disabled: false,
      ...overrides,
    };
    const view = render(wrapIntl(<ImageEditorToolbar {...props} />));
    return { ...view, props };
  }

  it("renders every tool with the active one pressed", () => {
    const { container } = renderToolbar();
    const toolbar = container.querySelector("[role='toolbar']");
    expect(toolbar?.getAttribute("aria-label")).toBe("图片编辑工具");
    for (const [tool, label] of TOOLS) {
      const button = container.querySelector<HTMLButtonElement>(
        `[data-image-preview-tool='${tool}']`,
      )!;
      expect(button.getAttribute("aria-label")).toBe(label);
      expect(button.getAttribute("title")).toBe(label);
      expect(button.getAttribute("aria-pressed")).toBe(tool === "pen" ? "true" : "false");
      expect(button.disabled).toBe(false);
    }
  });

  it("reports tool selection and reflects rerendered active tool", () => {
    const { container, props, rerender } = renderToolbar();
    for (const [tool] of TOOLS) {
      click(container.querySelector(`[data-image-preview-tool='${tool}']`)!);
    }
    expect(props.onTool.mock.calls.map((call) => call[0])).toEqual(TOOLS.map(([tool]) => tool));

    rerender(wrapIntl(<ImageEditorToolbar {...props} tool="arrow" />));
    expect(
      container.querySelector("[data-image-preview-tool='arrow']")?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      container.querySelector("[data-image-preview-tool='pen']")?.getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("color input reports new colors and shows the current swatch", () => {
    const { container, props } = renderToolbar();
    const input = container.querySelector<HTMLInputElement>("input[type='color']")!;
    expect(input.getAttribute("aria-label")).toBe("标注颜色");
    expect(input.value.toLowerCase()).toBe("#ef4444");
    setInputValue(input, "#22c55e");
    expect(props.onColor).toHaveBeenCalledWith("#22c55e");
  });

  it("undo/redo buttons follow canUndo/canRedo and invoke handlers", () => {
    const { container, props } = renderToolbar({ canUndo: true, canRedo: false });
    const undo = buttonByLabel(container, "撤销")!;
    const redo = buttonByLabel(container, "重做")!;
    expect(undo.disabled).toBe(false);
    expect(redo.disabled).toBe(true);
    click(undo);
    expect(props.undo).toHaveBeenCalledTimes(1);
    expect(props.redo).not.toHaveBeenCalled();
  });

  it("disabled state disables tools, color, undo and redo alike", () => {
    const { container } = renderToolbar({ disabled: true, canUndo: true, canRedo: true });
    for (const [tool] of TOOLS) {
      expect(
        container.querySelector<HTMLButtonElement>(`[data-image-preview-tool='${tool}']`)?.disabled,
      ).toBe(true);
    }
    expect(container.querySelector<HTMLInputElement>("input[type='color']")?.disabled).toBe(true);
    expect(buttonByLabel(container, "撤销")?.disabled).toBe(true);
    expect(buttonByLabel(container, "重做")?.disabled).toBe(true);
  });
});

interface ActionsHarnessProps {
  ready?: boolean;
  downloading?: boolean;
  onDownload?: () => Promise<void>;
  onAdded?: () => void;
  editedAction?: { label: string; Icon: typeof Pencil; disabled: boolean; select: () => void };
  withImage?: boolean;
}

function ActionsHarness(props: ActionsHarnessProps) {
  const imageRef = useRef<HTMLImageElement>(null);
  return (
    <>
      {props.withImage ? <img ref={imageRef} src="/pic.png" alt="pic" /> : null}
      <ImagePreviewActions
        src="/pic.png"
        alt="pic"
        filename="pic.png"
        imageRef={imageRef}
        ready={props.ready ?? true}
        onAdded={props.onAdded ?? vi.fn()}
        onDownload={props.onDownload ?? (() => Promise.resolve())}
        downloading={props.downloading ?? false}
        editedAction={props.editedAction}
        zoomControls={<span data-testid="zoom-controls">缩放区</span>}
      >
        <div data-testid="preview-child">图片本体</div>
      </ImagePreviewActions>
    </>
  );
}

async function openActionsMenu(container: HTMLElement): Promise<void> {
  const trigger = buttonByLabel(container, "图片操作")!;
  openWithKeyboard(trigger);
  await settle(40);
}

function menuItem(actionId: string): HTMLElement {
  const item = document.body.querySelector<HTMLElement>(
    `[data-image-preview-action='${actionId}']`,
  );
  if (!item)
    throw new Error(
      `找不到动作菜单项 ${actionId}，现有文本: ${document.body.textContent?.slice(0, 300)}`,
    );
  return item;
}

describe("ImagePreviewActions chrome", () => {
  it("renders children, zoom controls and a download shortcut", () => {
    const { container } = render(wrapIntl(<ActionsHarness />));
    expect(container.querySelector("[data-testid='preview-child']")?.textContent).toBe("图片本体");
    expect(container.querySelector("[data-testid='zoom-controls']")).not.toBeNull();
    const download = buttonByLabel(container, "下载图片")!;
    expect(download.disabled).toBe(false);
  });

  it("disables download and menu actions until the image is ready", async () => {
    const { container } = render(wrapIntl(<ActionsHarness ready={false} />));
    expect(buttonByLabel(container, "下载图片")?.disabled).toBe(true);
    await openActionsMenu(container);
    for (const id of ["add", "copy", "download"]) {
      expect(menuItem(id).getAttribute("aria-disabled")).toBe("true");
      expect(menuItem(id).getAttribute("data-disabled")).not.toBeNull();
    }
  });

  it("dropdown lists add, copy and download with localized labels", async () => {
    const { container } = render(wrapIntl(<ActionsHarness />));
    await openActionsMenu(container);
    expect(menuItem("add").textContent).toContain("添加到聊天");
    expect(menuItem("copy").textContent).toContain("复制图片");
    expect(menuItem("download").textContent).toContain("下载图片");
  });

  it("context menu on the image exposes the same actions", async () => {
    const { container } = render(wrapIntl(<ActionsHarness />));
    contextMenu(container.querySelector("[data-testid='preview-child']")!);
    await settle(40);
    expect(menuItem("copy").textContent).toContain("复制图片");
    expect(menuItem("download").textContent).toContain("下载图片");
  });
});

describe("ImagePreviewActions download", () => {
  it("download button delegates to onDownload and toggles busy state", async () => {
    const downloadGate = Promise.withResolvers<void>();
    const onDownload = vi.fn(() => downloadGate.promise);
    const busyChanges: boolean[] = [];
    const { container } = render(
      wrapIntl(
        <ImagePreviewActions
          src="/pic.png"
          alt="pic"
          imageRef={{ current: null }}
          ready
          onAdded={vi.fn()}
          onDownload={onDownload}
          downloading={false}
          onBusyChange={(busy) => busyChanges.push(busy)}
          zoomControls={null}
        >
          <div>图片</div>
        </ImagePreviewActions>,
      ),
    );
    click(buttonByLabel(container, "下载图片")!);
    await flush();
    expect(onDownload).toHaveBeenCalledTimes(1);
    expect(busyChanges).toEqual([true]);
    expect(buttonByLabel(container, "下载图片")?.disabled).toBe(true);

    // 忙碌期间重复触发被运行锁挡住
    click(buttonByLabel(container, "下载图片")!);
    await flush();
    expect(onDownload).toHaveBeenCalledTimes(1);

    downloadGate.resolve();
    await flush();
    expect(busyChanges).toEqual([true, false]);
    expect(buttonByLabel(container, "下载图片")?.disabled).toBe(false);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("download failure toasts the generic action failure and releases busy state", async () => {
    const onDownload = vi.fn(() => Promise.reject(new Error("network down")));
    const { container } = render(wrapIntl(<ActionsHarness onDownload={onDownload} />));
    click(buttonByLabel(container, "下载图片")!);
    await flush();
    expect(mocks.toast).toHaveBeenCalledWith("图片操作失败，请重试");
    expect(mocks.warn).toHaveBeenCalledTimes(1);
    expect(buttonByLabel(container, "下载图片")?.disabled).toBe(false);
  });

  it("external downloading state blocks the download action entirely", async () => {
    const onDownload = vi.fn(() => Promise.resolve());
    const { container } = render(wrapIntl(<ActionsHarness onDownload={onDownload} downloading />));
    const download = buttonByLabel(container, "下载图片")!;
    expect(download.disabled).toBe(true);
    click(download);
    await flush();
    expect(onDownload).not.toHaveBeenCalled();
  });
});

describe("ImagePreviewActions copy and add", () => {
  it("copy delegates to the clipboard helper and toasts success", async () => {
    const { container } = render(wrapIntl(<ActionsHarness withImage />));
    await openActionsMenu(container);
    pickItem(menuItem("copy"));
    await flush();
    expect(mocks.copyPreviewImage).toHaveBeenCalledTimes(1);
    expect(mocks.copyPreviewImage.mock.calls[0]?.[0]).toBeInstanceOf(HTMLImageElement);
    expect(mocks.toast).toHaveBeenCalledWith("图片已复制");
  });

  it("copy failure toasts the clipboard-specific failure", async () => {
    mocks.copyPreviewImage.mockRejectedValue(new Error("denied"));
    const { container } = render(wrapIntl(<ActionsHarness withImage />));
    await openActionsMenu(container);
    pickItem(menuItem("copy"));
    await flush();
    expect(mocks.toast).toHaveBeenCalledWith("复制图片失败，请检查剪贴板权限后重试。");
  });

  it("copy without a mounted image element is a no-op", async () => {
    const { container } = render(wrapIntl(<ActionsHarness withImage={false} />));
    await openActionsMenu(container);
    pickItem(menuItem("copy"));
    await flush();
    expect(mocks.copyPreviewImage).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("add without a composer toasts the no-composer notice and never reads the blob", async () => {
    const { container } = render(wrapIntl(<ActionsHarness />));
    await openActionsMenu(container);
    pickItem(menuItem("add"));
    await flush();
    expect(mocks.toast).toHaveBeenCalledWith("当前没有可接收图片的输入框");
    expect(mocks.readBoundedImageBlob).not.toHaveBeenCalled();
  });

  it("add with a composer appends the bounded blob as a named file and notifies", async () => {
    const append = vi.fn<ImageComposerTarget["append"]>().mockReturnValue(true);
    const onAdded = vi.fn();
    const unregister = registerImageComposerTarget({ append });
    try {
      const { container } = render(wrapIntl(<ActionsHarness onAdded={onAdded} />));
      await openActionsMenu(container);
      pickItem(menuItem("add"));
      await flush();
      expect(mocks.readBoundedImageBlob).toHaveBeenCalledWith("/pic.png");
      expect(append).toHaveBeenCalledTimes(1);
      const file = append.mock.calls[0]?.[0];
      expect(file).toBeInstanceOf(File);
      expect(file?.name).toBe("pic.png");
      expect(file?.type).toBe("image/png");
      expect(onAdded).toHaveBeenCalledTimes(1);
      expect(mocks.toast).not.toHaveBeenCalledWith("图片操作失败，请重试");
    } finally {
      unregister();
    }
  });

  it("composer rejection surfaces as an action failure without notifying added", async () => {
    const append = vi.fn(() => false);
    const onAdded = vi.fn();
    const unregister = registerImageComposerTarget({ append });
    try {
      const { container } = render(wrapIntl(<ActionsHarness onAdded={onAdded} />));
      await openActionsMenu(container);
      pickItem(menuItem("add"));
      await flush();
      expect(mocks.toast).toHaveBeenCalledWith("图片操作失败，请重试");
      expect(onAdded).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });
});

describe("ImagePreviewActions edited action", () => {
  it("replaces the add entry with the edited action label and select handler", async () => {
    const select = vi.fn();
    const { container } = render(
      wrapIntl(
        <ActionsHarness
          editedAction={{ label: "下载标注图片", Icon: Pencil, disabled: false, select }}
        />,
      ),
    );
    await openActionsMenu(container);
    const item = menuItem("save-annotated");
    expect(item.textContent).toContain("下载标注图片");
    expect(document.body.querySelector("[data-image-preview-action='add']")).toBeNull();
    pickItem(item);
    await flush();
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("edited action disabled state propagates to its menu item", async () => {
    const { container } = render(
      wrapIntl(
        <ActionsHarness
          editedAction={{ label: "保存标注", Icon: Pencil, disabled: true, select: vi.fn() }}
        />,
      ),
    );
    await openActionsMenu(container);
    expect(menuItem("save-annotated").getAttribute("aria-disabled")).toBe("true");
    // 其余动作仍可用
    expect(menuItem("copy").getAttribute("aria-disabled")).not.toBe("true");
  });
});
