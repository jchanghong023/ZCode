// @vitest-environment jsdom
import { act } from "react";
import { beforeAll, expect, it, vi } from "bun:test";
import { ConversationRowView } from "../../../packages/ui/src/v4/ConversationRowView.js";
import type { ConversationTransport } from "../../../packages/ui/src/v4/transport.js";
import {
  buttonByLabel,
  click,
  makeContext,
  renderWith,
  stubMatchMedia,
  stubResizeObserver,
  until,
  user,
} from "../ui-rows/helpers.js";

beforeAll(() => {
  stubMatchMedia();
  stubResizeObserver();
});

function dialog(): HTMLElement {
  const element = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!element) throw new Error("预览对话框未打开");
  return element;
}

it("混合图集复用已就绪视频，切回图片时取消另一段视频的读取并忽略迟到结果", async () => {
  const pending = Promise.withResolvers<{ bytes: Uint8Array; mediaType: string }>();
  const readAttachment = vi
    .fn<ConversationTransport["attachmentRead"]>()
    .mockResolvedValueOnce({ url: "blob:ready-video", mediaType: "video/mp4" })
    .mockResolvedValueOnce({ url: "blob:still-image", mediaType: "image/png" })
    .mockRejectedValueOnce(new Error("prefetch unavailable"))
    .mockImplementationOnce(() => pending.promise);
  const create = vi.spyOn(URL, "createObjectURL");
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  try {
    const row = user({
      rowId: 30,
      entityId: "gallery-message",
      attachments: [
        { ref: "ready", fileName: "ready.mp4", mime: "video/mp4", bytes: 100 },
        { ref: "pdf", fileName: "guide.pdf", mime: "application/pdf", bytes: 20 },
        { ref: "still", fileName: "still.png", mime: "image/png", bytes: 10 },
        { ref: "slow", fileName: "slow.mp4", mime: "video/mp4", bytes: 100 },
      ],
    });
    const { container, unmount } = renderWith(
      <ConversationRowView row={row} context={makeContext({ readAttachment })} />,
    );
    await until(() =>
      expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:still-image"),
    );
    const firstVideo = container.querySelector('[aria-label="打开视频预览"]');
    expect(firstVideo).not.toBeNull();
    await click(firstVideo!);
    expect(dialog().querySelector("video")?.getAttribute("src")).toBe("blob:ready-video");
    expect(readAttachment.mock.calls.map(([request]) => request.ref)).toEqual([
      "ready",
      "still",
      "slow",
    ]);

    await click(buttonByLabel(dialog(), "下一张图片"));
    expect(dialog().querySelector("img")?.getAttribute("src")).toBe("blob:still-image");
    await click(buttonByLabel(dialog(), "下一张图片"));
    expect(dialog().querySelector('[role="status"]')).not.toBeNull();
    const previewRead = readAttachment.mock.calls[3]?.[0];
    expect(previewRead).toEqual({
      sessionId: "session-1",
      ref: "slow",
      mediaType: "video/mp4",
      target: { rowId: 30, entityId: "gallery-message" },
      attachmentIndex: 3,
      signal: expect.any(AbortSignal),
    });

    await click(buttonByLabel(dialog(), "上一张图片"));
    expect(previewRead?.signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ bytes: Uint8Array.of(1), mediaType: "video/mp4" }));
    expect(dialog().querySelector("img")?.getAttribute("src")).toBe("blob:still-image");
    expect(dialog().querySelector('video, [role="alert"]')).toBeNull();
    expect(create).not.toHaveBeenCalled();
    unmount();
  } finally {
    create.mockRestore();
    pause.mockRestore();
  }
});

it("离开视频时只释放播放器的临时 Blob，保留图片缩略图直到消息卸载", async () => {
  const readAttachment = vi
    .fn<ConversationTransport["attachmentRead"]>()
    .mockRejectedValueOnce(new Error("video thumbnail unavailable"))
    .mockResolvedValueOnce({ bytes: Uint8Array.of(1), mediaType: "image/png" })
    .mockResolvedValueOnce({ bytes: Uint8Array.of(2, 3), mediaType: "video/mp4" })
    .mockResolvedValueOnce({ bytes: Uint8Array.of(4, 5), mediaType: "video/mp4" });
  const create = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValueOnce("blob:cover")
    .mockReturnValueOnce("blob:video-first")
    .mockReturnValueOnce("blob:video-second");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  try {
    const { container, unmount } = renderWith(
      <ConversationRowView
        context={makeContext({ readAttachment })}
        row={user({
          attachments: [
            { ref: "movie", fileName: "release.mp4", mime: "video/mp4", bytes: 2 },
            { ref: "cover", fileName: "cover.png", mime: "image/png", bytes: 1 },
          ],
        })}
      />,
    );
    await until(() =>
      expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:cover"),
    );
    await click(container.querySelector('[aria-label="打开视频预览"]')!);
    expect(dialog().querySelector("video")?.getAttribute("src")).toBe("blob:video-first");
    await click(buttonByLabel(dialog(), "下一张图片"));
    expect(dialog().querySelector("img")?.getAttribute("src")).toBe("blob:cover");
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:video-first");

    await click(buttonByLabel(dialog(), "上一张图片"));
    expect(dialog().querySelector("video")?.getAttribute("src")).toBe("blob:video-second");
    await click(buttonByLabel(dialog(), "关闭"));
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:cover");
    expect(revoke.mock.calls).toEqual([["blob:video-first"], ["blob:video-second"]]);
    unmount();
    expect(revoke.mock.calls).toEqual([
      ["blob:video-first"],
      ["blob:video-second"],
      ["blob:cover"],
    ]);
  } finally {
    pause.mockRestore();
    create.mockRestore();
    revoke.mockRestore();
  }
});

it("图片预览重开时共享在途重读，失败后可再次重试并释放恢复的预览资源", async () => {
  const pending = Promise.withResolvers<{ bytes: Uint8Array; mediaType: string }>();
  const readAttachment = vi
    .fn<ConversationTransport["attachmentRead"]>()
    .mockRejectedValueOnce(new Error("thumbnail unavailable"))
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValueOnce({ bytes: Uint8Array.of(10, 20, 30), mediaType: "image/png" });
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:recovered-image");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  try {
    const { container, unmount } = renderWith(
      <ConversationRowView
        context={makeContext({ readAttachment })}
        row={user({
          attachments: [
            {
              ref: "source",
              previewRef: "small",
              fileName: "audit.png",
              mime: "image/png",
              bytes: 3,
            },
          ],
        })}
      />,
    );
    const opener = () => container.querySelector('[aria-label="打开图片预览"]')!;
    await until(() => expect(opener()).not.toBeNull());
    await click(opener());
    await click(buttonByLabel(dialog(), "关闭"));
    await click(opener());
    expect(readAttachment).toHaveBeenCalledTimes(2);
    await act(async () => pending.reject(new Error("still unavailable")));
    expect(dialog().textContent).toContain("这张图片已无法预览");
    expect(dialog().querySelector("img")).toBeNull();
    await click(buttonByLabel(dialog(), "关闭"));

    await click(opener());
    await until(() =>
      expect(dialog().querySelector("img")?.getAttribute("src")).toBe("blob:recovered-image"),
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:recovered-image");
    expect(readAttachment.mock.calls.map(([request]) => request.ref)).toEqual([
      "small",
      "small",
      "small",
    ]);
    expect(create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ size: 3, type: "image/png" }),
    );
    await click(buttonByLabel(dialog(), "关闭"));
    expect(revoke).not.toHaveBeenCalled();
    unmount();
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:recovered-image");
  } finally {
    create.mockRestore();
    revoke.mockRestore();
  }
});
