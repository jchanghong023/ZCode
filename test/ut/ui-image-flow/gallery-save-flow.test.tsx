// @vitest-environment jsdom
import { act } from "react";
import type { IPlatformService, SaveFileResult } from "@zcode/shared";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import {
  ImagePreviewDialog,
  type ImagePreviewDialogItem,
} from "../../../packages/ui/src/components/ai-elements/image-preview-dialog.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import { UI_MESSAGES } from "../../../packages/ui/src/i18n/localeMessages.js";
import { registerImageComposerTarget } from "../../../packages/ui/src/image-preview-editor/composerTarget.js";
import { render } from "../support/render.js";
import {
  buttonByLabel,
  byText,
  click,
  flush,
  keydown,
  openWithKeyboard,
  pickItem,
  pointer,
  wrapIntl,
} from "../ui-preferences/harness.js";
import {
  drag,
  installSurfaceLayout,
  markImageLoaded,
  stubCanvasExport,
  surfaceElement,
  viewportElement,
} from "../ui-preferences/image-surface-fixtures.js";

const { toast, warn } = vi.hoisted(() => ({ toast: vi.fn(), warn: vi.fn() }));
vi.mock("@/components/ui/toast.js", () => ({ toast }));
vi.mock("@/logger.js", () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() } }));

beforeEach(() => {
  installSurfaceLayout();
  toast.mockClear();
  warn.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const items = [
  { src: "/first.png", alt: "First photo" },
  { src: "/second.png", alt: "Second photo" },
] as const satisfies readonly ImagePreviewDialogItem[];

function gallery(
  media: readonly ImagePreviewDialogItem[] = items,
  saveFile?: IPlatformService["saveFile"],
) {
  const onOpenChange = vi.fn();
  const onActiveIndexChange = vi.fn();
  const dialog = (
    <ImagePreviewDialog
      open
      items={media}
      initialIndex={0}
      imageTestId="surface-img"
      onOpenChange={onOpenChange}
      onActiveIndexChange={onActiveIndexChange}
    />
  );
  const view = render(
    wrapIntl(
      saveFile ? (
        <PlatformProvider platform={{ saveFile } as IPlatformService}>{dialog}</PlatformProvider>
      ) : (
        dialog
      ),
    ),
  );
  return { ...view, onOpenChange, onActiveIndexChange, portal: document.body };
}

function control(root: ParentNode, id: string): HTMLButtonElement {
  const button = buttonByLabel(root, UI_MESSAGES[id] ?? id);
  if (!button) throw new Error(`Missing gallery control: ${id}`);
  return button;
}

function edit(root: HTMLElement, tool: string) {
  markImageLoaded(root);
  click(control(root, "preview.image.annotate"));
  click(control(root, `imageEditor.${tool}`));
}

function menuAction(root: HTMLElement, action: string) {
  openWithKeyboard(control(root, "preview.image.actions"));
  const item = root.querySelector(`[data-image-preview-action="${action}"]`);
  if (!item) throw new Error(`Missing image menu item: ${action}`);
  pickItem(item);
}

function exitDialog(): HTMLElement {
  const dialog = document.querySelector<HTMLElement>("[role='alertdialog']");
  if (!dialog) throw new Error("Expected an unsaved edits confirmation");
  return dialog;
}

it("holds keyboard navigation and drawing while the original download is pending, then lets a cancelled download be retried", async () => {
  const pending = Promise.withResolvers<SaveFileResult>();
  const saveFile = vi
    .fn<IPlatformService["saveFile"]>()
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValueOnce({ success: true });
  const source = "https://cdn.example/first.png";
  const { portal, onActiveIndexChange, onOpenChange } = gallery(
    [{ ...items[0], src: source, filename: "original.png", mediaType: "image/png" }, items[1]],
    saveFile,
  );
  edit(portal, "pen");
  menuAction(portal, "download");
  await flush();
  expect(saveFile).toHaveBeenCalledExactlyOnceWith({
    sourceUrl: source,
    suggestedName: "original.png",
  });
  expect(control(portal, "markdownImage.download").disabled).toBe(true);
  keydown(window, "ArrowRight");
  click(control(portal, "common.close"));
  const wheel = new WheelEvent("wheel", { cancelable: true, deltaY: -100 });
  act(() => {
    viewportElement(portal).dispatchEvent(wheel);
  });
  drag(portal, [80, 60], [240, 180]);
  expect(wheel.defaultPrevented).toBe(false);
  expect(portal.querySelector("svg g[data-annotation-id]")).toBeNull();
  expect(onActiveIndexChange).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalled();

  pending.resolve({ success: false, canceled: true });
  await flush();
  expect(toast).not.toHaveBeenCalled();
  expect(control(portal, "markdownImage.download").disabled).toBe(false);
  click(control(portal, "markdownImage.download"));
  await flush();
  expect(toast).toHaveBeenCalledExactlyOnceWith(UI_MESSAGES["markdownImage.downloadStarted"]);
  keydown(window, "ArrowLeft");
  expect(onActiveIndexChange).toHaveBeenCalledExactlyOnceWith(1);
  expect(portal.querySelector("[data-testid='surface-img']")?.getAttribute("src")).toBe(
    "/second.png",
  );
});

it("freezes an active stroke on exit, retains it on cancel, and only switches images after a successful retry", async () => {
  const append = vi.fn<(file: File) => boolean>().mockReturnValue(true);
  const unregister = registerImageComposerTarget({ append });
  try {
    const { portal, onActiveIndexChange, onOpenChange } = gallery();
    edit(portal, "rectangle");
    stubCanvasExport();
    const encode = vi
      .spyOn(HTMLCanvasElement.prototype, "toBlob")
      .mockImplementationOnce((callback) => callback(null));
    const surface = surfaceElement(portal);
    const release = vi.fn();
    Object.defineProperties(surface, {
      hasPointerCapture: { value: (id: number) => id === 4 },
      releasePointerCapture: { value: release },
    });
    pointer(surface, "pointerdown", { pointerId: 4, x: 80, y: 60 });
    pointer(surface, "pointermove", { pointerId: 4, x: 240, y: 180 });
    keydown(window, "ArrowRight");
    expect(exitDialog().textContent).toContain<unknown>(UI_MESSAGES["imageEditor.unsavedTitle"]);
    expect(release).toHaveBeenCalledExactlyOnceWith(4);
    pointer(surface, "pointermove", { pointerId: 4, x: 400, y: 300 });
    pointer(surface, "pointerup", { pointerId: 4 });
    keydown(exitDialog(), "Escape");
    await flush();
    expect(portal.querySelector("[role='alertdialog']")).toBeNull();
    expect(surface.querySelector("svg g[data-annotation-id] rect")?.getAttribute("width")).toBe(
      "200",
    );
    expect(onActiveIndexChange).not.toHaveBeenCalled();

    click(control(portal, "markdownImage.next"));
    const confirm = byText(exitDialog(), UI_MESSAGES["workspaceFileTree.addToChat"]!, "button");
    click(confirm);
    await flush();
    expect(toast).toHaveBeenCalledWith(UI_MESSAGES["imageEditor.saveFailed"]);
    expect(append).not.toHaveBeenCalled();
    expect(onActiveIndexChange).not.toHaveBeenCalled();
    expect(exitDialog().contains(confirm)).toBe(true);
    click(confirm);
    await flush();
    expect(encode).toHaveBeenCalledTimes(2);
    const saved = append.mock.calls[0]?.[0];
    expect(saved?.name).toBe("First photo-edited.png");
    expect(saved?.type).toBe("image/png");
    expect(onActiveIndexChange).toHaveBeenCalledExactlyOnceWith(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(portal.querySelector("[role='alertdialog']")).toBeNull();
    expect(portal.querySelector("[data-testid='surface-img']")?.getAttribute("src")).toBe(
      "/second.png",
    );
    expect(surfaceElement(portal).querySelector("[data-annotation-id]")).toBeNull();
  } finally {
    act(() => unregister());
  }
});

it("saves from the edited menu without rasterizing the visible selection affordance", async () => {
  const append = vi.fn<(file: File) => boolean>().mockReturnValue(true);
  const unregister = registerImageComposerTarget({ append });
  try {
    const { portal, onOpenChange } = gallery([{ src: "/first.png", alt: ".png" }]);
    edit(portal, "rectangle");
    drag(portal, [80, 60], [240, 180]);
    click(control(portal, "imageEditor.select"));
    const rect = surfaceElement(portal).querySelector("svg g[data-annotation-id] rect")!;
    pointer(rect, "pointerdown", { x: 120, y: 100 });
    pointer(rect, "pointerup", { x: 120, y: 100 });
    expect(portal.querySelector("[data-selection]")).not.toBeNull();
    stubCanvasExport();
    const serialize = vi.spyOn(XMLSerializer.prototype, "serializeToString");
    menuAction(portal, "save-annotated");
    await flush();
    const rasterLayer = serialize.mock.calls[0]?.[0] as SVGSVGElement | undefined;
    expect(rasterLayer).toBeInstanceOf(SVGSVGElement);
    expect(rasterLayer?.getAttribute("width")).toBe("1000");
    expect(rasterLayer?.querySelector("g[data-annotation-id] rect")?.getAttribute("width")).toBe(
      "200",
    );
    expect(rasterLayer?.querySelector("[data-selection]")).toBeNull();
    const file = append.mock.calls[0]?.[0];
    expect(file?.name).toBe("image-edited.png");
    expect(file?.type).toBe("image/png");
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  } finally {
    act(() => unregister());
  }
});

it("reports a tainted export as a cross-origin failure without closing or losing the annotation", async () => {
  const { portal, onOpenChange } = gallery();
  edit(portal, "pen");
  drag(portal, [80, 60], [240, 180]);
  const { anchorClick } = stubCanvasExport();
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementationOnce(() => {
    // Match the browser error's name and Error ancestry; jsdom uses a separate DOMException realm.
    throw Object.assign(new Error("Canvas bitmap is not origin-clean"), { name: "SecurityError" });
  });
  const save = portal.querySelector<HTMLButtonElement>("[data-image-preview-save]")!;
  click(save);
  await flush();
  expect(toast).toHaveBeenCalledExactlyOnceWith(UI_MESSAGES["imageEditor.crossOriginBlocked"]);
  expect(anchorClick).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(save.disabled).toBe(false);
  expect(surfaceElement(portal).querySelector("svg polyline")?.getAttribute("points")).toBe(
    "100,100 300,300",
  );
  expect(control(portal, "markdownImage.download").disabled).toBe(false);
});

it("does not attach a completed export after the gallery host has removed the preview", async () => {
  const append = vi.fn<(file: File) => boolean>().mockReturnValue(true);
  const unregister = registerImageComposerTarget({ append });
  try {
    const { portal, unmount, onOpenChange } = gallery();
    edit(portal, "pen");
    drag(portal, [80, 60], [240, 180]);
    stubCanvasExport();
    const pending = Promise.withResolvers<BlobCallback>();
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(pending.resolve);
    const save = portal.querySelector<HTMLButtonElement>("[data-image-preview-save]")!;
    click(save);
    const finishEncoding = await pending.promise;
    expect(save.disabled).toBe(true);
    unmount();
    finishEncoding(new Blob(["encoded"], { type: "image/png" }));
    await flush();
    expect(append).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:fake-url");
  } finally {
    unregister();
  }
});

it("drops the original-image attachment when its fetch finishes after the preview has closed", async () => {
  const fetchGate = Promise.withResolvers<Response>();
  const fetchImage = vi.fn<typeof fetch>().mockReturnValue(fetchGate.promise);
  vi.stubGlobal("fetch", fetchImage);
  const append = vi.fn<(file: File) => boolean>().mockReturnValue(true);
  const unregister = registerImageComposerTarget({ append });
  try {
    const { portal, unmount, onOpenChange } = gallery();
    markImageLoaded(portal);
    menuAction(portal, "add");
    expect(fetchImage).toHaveBeenCalledWith("/first.png", { signal: expect.any(AbortSignal) });
    unmount();
    const response = new Response(new Uint8Array([137, 80, 78, 71]), {
      headers: { "content-type": "image/png" },
    });
    fetchGate.resolve(response);
    await flush();
    expect(response.bodyUsed).toBe(true);
    expect(append).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  } finally {
    unregister();
  }
});

it("pauses the previous player when keyboard gallery navigation replaces it", async () => {
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const { portal, onActiveIndexChange, unmount } = gallery([
    { alt: "First clip", src: "/first.mp4", mediaType: "video/mp4" },
    { alt: "Second clip", src: "/second.mp4", mediaType: "video/mp4" },
  ]);
  const first = portal.querySelector("video")!;
  act(() => {
    first.dispatchEvent(new Event("loadedmetadata"));
  });
  expect(first.classList.contains("invisible")).toBe(false);
  keydown(window, "ArrowRight");
  await flush();
  expect(pause.mock.contexts[0]).toBe(first);
  expect(onActiveIndexChange).toHaveBeenCalledExactlyOnceWith(1);
  expect(portal.querySelector("video")?.getAttribute("src")).toBe("/second.mp4");
  expect(portal.querySelector("[role='status']")?.textContent).toBe(
    UI_MESSAGES["chat.attachments.preview.videoLoading"],
  );
  const second = portal.querySelector("video");
  unmount();
  expect(pause.mock.contexts).toEqual([first, second]);
});
