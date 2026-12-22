// @vitest-environment jsdom
import type { IPlatformService } from "@zcode/shared";
import { afterEach, expect, it, vi } from "bun:test";
import { copyPreviewImage } from "../../../packages/ui/src/lib/copyPreviewImage.js";
import { downloadImagePreview } from "../../../packages/ui/src/lib/imagePreviewDownload.js";

const image = { alt: "Screenshot", src: "https://images.example.test/photo.jpeg" };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("cuts off an oversized stream with no Content-Length and never delegates to a native download", async () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const cancel = vi.fn();
  const chunk = new Uint8Array(1024 * 1024);
  let pulledBytes = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulledBytes += chunk.byteLength;
        if (pulledBytes <= 53 * chunk.byteLength) controller.enqueue(chunk);
        else controller.close();
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  vi.stubGlobal("fetch", async () => new Response(body));

  await expect(downloadImagePreview(image)).rejects.toThrow("file_too_large");
  expect(pulledBytes).toBe(51 * chunk.byteLength);
  expect(cancel).toHaveBeenCalledOnce();
  expect(click).not.toHaveBeenCalled();
});

it("releases a stalled HTTP preview to a protected native download after the fetch deadline", async () => {
  vi.useFakeTimers();
  const targets: Array<{ href: string; rel: string; target: string }> = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
    function (this: HTMLAnchorElement) {
      targets.push({ href: this.href, rel: this.rel, target: this.target });
    },
  );
  vi.stubGlobal("fetch", (_source: string, { signal }: { signal: AbortSignal }) => {
    const { promise, reject } = Promise.withResolvers<Response>();
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    return promise;
  });

  const pending = downloadImagePreview(image);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(targets).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await expect(pending).resolves.toEqual({ kind: "started" });
  expect(targets).toEqual([{ href: image.src, rel: "noopener noreferrer", target: "_blank" }]);
  expect(document.querySelector(`a[href="${image.src}"]`)).toBeNull();
});

it.each([
  { canceled: true as const, success: false as const },
  { canceled: false as const, success: false as const, error: "Destination is read-only" },
])("forwards the local image bytes and reports the save result: %j", async (result) => {
  const save = vi.fn<NonNullable<IPlatformService["saveFile"]>>().mockResolvedValue(result);
  const action = downloadImagePreview(
    { alt: "Receipt", src: "data:image/jpeg;base64,/9j/2Q==", filename: ".jpeg" },
    save,
  );
  if (result.canceled) await expect(action).resolves.toEqual({ kind: "canceled" });
  else await expect(action).rejects.toThrow("Destination is read-only");
  expect(save).toHaveBeenCalledExactlyOnceWith({
    data: Uint8Array.of(255, 216, 255, 217).buffer,
    suggestedName: "image.jpeg",
  });
});

it.each([
  { canvasAvailable: false, message: "Image canvas is unavailable" },
  { canvasAvailable: true, message: "PNG encoding failed" },
])(
  "reports $message and releases the cross-origin object URL",
  async ({ canvasAvailable, message }) => {
    const original = document.createElement("img");
    original.src = "http://images.example.test/wrapped.svg";
    Object.defineProperties(original, {
      complete: { value: true },
      naturalWidth: { value: 4 },
      naturalHeight: { value: 3 },
    });
    const createObjectURL = vi.fn(() => "blob:clipboard-preview");
    const revokeObjectURL = vi.fn();
    const drawImage = vi.fn();
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL = createObjectURL;
        static override revokeObjectURL = revokeObjectURL;
      },
    );
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        naturalWidth = 4;
        naturalHeight = 3;
        async decode() {}
      },
    );
    const fetchImage = vi.fn(
      async () =>
        new Response("<svg/>", {
          headers: { "content-type": "image/svg+xml" },
        }),
    );
    vi.stubGlobal("fetch", fetchImage);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      canvasAvailable ? ({ drawImage } as unknown as CanvasRenderingContext2D) : null,
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) =>
      callback(null),
    );

    class BrowserClipboardItem {
      constructor(readonly data: Record<string, Promise<Blob>>) {}
    }
    vi.stubGlobal("ClipboardItem", BrowserClipboardItem);
    vi.stubGlobal("navigator", {
      clipboard: {
        async write([item]: BrowserClipboardItem[]) {
          const png = item?.data["image/png"];
          if (!png) throw new Error("Missing PNG clipboard payload");
          await png;
        },
      },
    });

    await expect(copyPreviewImage(original)).rejects.toThrow(message);
    expect(fetchImage).toHaveBeenCalledWith(
      original.src,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:clipboard-preview");
    expect(original.getAttribute("crossorigin")).toBeNull();
  },
);
