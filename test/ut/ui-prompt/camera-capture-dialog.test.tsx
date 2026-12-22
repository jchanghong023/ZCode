// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  CameraCaptureDialog,
  type CameraCaptureDialogProps,
} from "../../../packages/ui/src/prompt-editor/CameraCaptureDialog.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { render } from "../support/render.js";

function Harness(props: CameraCaptureDialogProps) {
  return (
    <ZCodeIntlProvider>
      <CameraCaptureDialog {...props} />
    </ZCodeIntlProvider>
  );
}

function polyfill() {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
  if (typeof globalThis.ResizeObserver === "undefined") {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  }));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function fakeStream() {
  const track = { stop: vi.fn(), kind: "video" };
  const stream = { getTracks: () => [track] };
  return { stream: stream as unknown as MediaStream, track };
}

type GetUserMedia = MediaDevices["getUserMedia"];
const previousMediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
function setMedia(gum: GetUserMedia | undefined) {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: gum ? { getUserMedia: gum } : undefined,
  });
}

function alertText(): string | null {
  return document.querySelector('[role="alert"]')?.textContent ?? null;
}
function buttonByText(text: string): HTMLButtonElement {
  const el = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.trim().includes(text),
  );
  if (!el)
    throw new Error(`button ${text} not found; body=${document.body.textContent?.slice(0, 300)}`);
  return el;
}
function videoEl(): HTMLVideoElement {
  const el = document.querySelector("video");
  if (!el) throw new Error("video not found");
  return el;
}

function loadedMetadata(video: HTMLVideoElement, width: number, height: number) {
  Object.defineProperties(video, {
    videoWidth: { configurable: true, value: width },
    videoHeight: { configurable: true, value: height },
  });
  act(() => {
    video.dispatchEvent(new Event("loadedmetadata"));
  });
}

beforeEach(polyfill);
afterEach(() => {
  vi.restoreAllMocks();
  if (previousMediaDevices) Object.defineProperty(navigator, "mediaDevices", previousMediaDevices);
  else Reflect.deleteProperty(navigator, "mediaDevices");
});

describe("CameraCaptureDialog", () => {
  it("renders nothing while closed and never requests the camera", () => {
    const gum = vi.fn(async () => fakeStream().stream);
    setMedia(gum);
    render(<Harness open={false} onOpenChange={vi.fn()} onCapture={vi.fn()} />);
    expect(document.querySelector("video")).toBeNull();
    expect(gum).not.toHaveBeenCalled();
  });

  it("shows unsupported-browser error when getUserMedia is missing", async () => {
    setMedia(undefined);
    render(<Harness open onOpenChange={vi.fn()} onCapture={vi.fn()} />);
    await flush();
    expect(alertText()).toBe("当前浏览器不支持相机预览。");
    expect(buttonByText("拍摄").disabled).toBe(true);
  });

  it.each([
    ["NotAllowedError", "相机权限被拒绝，请允许后重试。"],
    ["PermissionDeniedError", "相机权限被拒绝，请允许后重试。"],
    ["NotFoundError", "没有可用的相机，无法拍照。"],
    ["DevicesNotFoundError", "没有可用的相机，无法拍照。"],
    ["OverconstrainedError", "无法打开相机，请重试。"],
  ])("maps %s rejection to a user-readable error", async (name, message) => {
    const err = new Error("boom");
    err.name = name;
    setMedia(vi.fn(async () => Promise.reject(err)));
    render(<Harness open onOpenChange={vi.fn()} onCapture={vi.fn()} />);
    await flush();
    expect(alertText()).toBe(message);
  });

  it("maps a non-Error rejection to the generic error", async () => {
    setMedia(vi.fn(async () => Promise.reject("nope")));
    render(<Harness open onOpenChange={vi.fn()} onCapture={vi.fn()} />);
    await flush();
    expect(alertText()).toBe("无法打开相机，请重试。");
  });

  it("captures a PNG file after metadata loads and stops the tracks on close", async () => {
    const { stream, track } = fakeStream();
    setMedia(vi.fn(async () => stream));
    const onCapture = vi.fn<(file: File) => void>();
    const onOpenChange = vi.fn();
    const view = render(<Harness open onOpenChange={onOpenChange} onCapture={onCapture} />);
    await flush();
    const video = videoEl();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const blob = new Blob(["test image"], { type: "image/png" });
    const pending = Promise.withResolvers<BlobCallback>();
    const encode = vi
      .spyOn(HTMLCanvasElement.prototype, "toBlob")
      .mockImplementation(function (this: HTMLCanvasElement, callback, type) {
        expect([this.width, this.height, type]).toEqual([640, 480, "image/png"]);
        pending.resolve(callback);
      });
    loadedMetadata(video, 640, 0);
    act(() => {
      buttonByText("拍摄").click();
    });
    expect(encode).not.toHaveBeenCalled();
    loadedMetadata(video, 640, 480);
    await flush();
    expect(buttonByText("拍摄").disabled).toBe(false);
    act(() => {
      buttonByText("拍摄").click();
    });
    expect(onCapture).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(encode).toHaveBeenCalledTimes(1);
    const pngReady = await pending.promise;
    act(() => {
      pngReady(blob);
    });
    expect(onCapture).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: "image/png",
        name: expect.stringMatching(/^camera-\d+\.png$/),
        size: blob.size,
      }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
    view.rerender(<Harness open={false} onOpenChange={onOpenChange} onCapture={onCapture} />);
    await flush();
    expect(track.stop).toHaveBeenCalled();
  });

  it("shows capture failure when canvas produces no blob", async () => {
    const { stream } = fakeStream();
    setMedia(vi.fn(async () => stream));
    render(<Harness open onOpenChange={vi.fn()} onCapture={vi.fn()} />);
    await flush();
    const video = videoEl();
    loadedMetadata(video, 320, 240);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => {
      callback(null);
    });
    await flush();
    act(() => {
      buttonByText("拍摄").click();
    });
    expect(alertText()).toBe("拍摄失败，请重试。");
  });

  it("cancel closes without capturing", async () => {
    setMedia(vi.fn(async () => fakeStream().stream));
    const onOpenChange = vi.fn();
    const onCapture = vi.fn();
    render(<Harness open onOpenChange={onOpenChange} onCapture={onCapture} />);
    await flush();
    act(() => {
      buttonByText("取消").click();
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onCapture).not.toHaveBeenCalled();
  });

  it("stops a late-arriving stream when closed before getUserMedia resolves", async () => {
    const pending = Promise.withResolvers<MediaStream>();
    setMedia(vi.fn(() => pending.promise));
    const onOpenChange = vi.fn();
    const onCapture = vi.fn();
    const view = render(<Harness open onOpenChange={onOpenChange} onCapture={onCapture} />);
    view.rerender(<Harness open={false} onOpenChange={onOpenChange} onCapture={onCapture} />);
    const { stream, track } = fakeStream();
    await act(async () => {
      pending.resolve(stream);
      await Promise.resolve();
    });
    expect(track.stop).toHaveBeenCalled();
    expect(alertText()).toBeNull();
  });

  it("does not surface a cancelled request's permission error over a later preview", async () => {
    const original = Promise.withResolvers<MediaStream>();
    const current = fakeStream();
    const gum = vi
      .fn<GetUserMedia>()
      .mockReturnValueOnce(original.promise)
      .mockResolvedValueOnce(current.stream);
    setMedia(gum);
    const onOpenChange = vi.fn();
    const onCapture = vi.fn();
    const view = render(<Harness open onOpenChange={onOpenChange} onCapture={onCapture} />);
    view.rerender(<Harness open={false} onOpenChange={onOpenChange} onCapture={onCapture} />);
    view.rerender(<Harness open onOpenChange={onOpenChange} onCapture={onCapture} />);
    await act(async () => {
      original.reject(new DOMException("Cancelled", "NotAllowedError"));
    });
    expect(alertText()).toBeNull();
    expect(videoEl().srcObject).toBe(current.stream);
    expect(current.track.stop).not.toHaveBeenCalled();
  });

  it("keeps the preview open if browser autoplay rejects the initial play call", async () => {
    const { stream } = fakeStream();
    setMedia(vi.fn(async () => stream));
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(
      new DOMException("Autoplay", "NotAllowedError"),
    );
    render(<Harness open onOpenChange={vi.fn()} onCapture={vi.fn()} />);
    await flush();
    expect(videoEl().srcObject).toBe(stream);
    expect(alertText()).toBeNull();
    expect(buttonByText("拍摄").disabled).toBe(true);
  });

  it("reopening after an error clears it and requests a fresh stream", async () => {
    const err = new Error("denied");
    err.name = "NotAllowedError";
    const gum = vi
      .fn<GetUserMedia>()
      .mockRejectedValueOnce(err)
      .mockResolvedValueOnce(fakeStream().stream);
    setMedia(gum);
    const view = render(<Harness open onOpenChange={vi.fn()} onCapture={vi.fn()} />);
    await flush();
    expect(alertText()).toContain("权限被拒绝");
    view.rerender(<Harness open={false} onOpenChange={vi.fn()} onCapture={vi.fn()} />);
    await flush();
    view.rerender(<Harness open onOpenChange={vi.fn()} onCapture={vi.fn()} />);
    await flush();
    expect(alertText()).toBeNull();
    expect(gum).toHaveBeenCalledTimes(2);
    expect(gum).toHaveBeenCalledWith({ video: true, audio: false });
  });
});
