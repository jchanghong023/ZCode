// @vitest-environment jsdom
import { act } from "react";
import { beforeAll, expect, it, vi } from "bun:test";
import { ConversationRowView } from "../../../packages/ui/src/v4/ConversationRowView.js";
import { TimelineImagePreviewHost } from "../../../packages/ui/src/components/ai-elements/timeline-image-preview.js";
import type {
  ConversationAttachmentReadParams,
  ConversationTransport,
} from "../../../packages/ui/src/v4/transport.js";
import {
  buttonByLabel,
  click,
  makeContext,
  renderWith,
  stubMatchMedia,
  stubResizeObserver,
  until,
  user,
  wrap,
} from "../ui-rows/helpers.js";

beforeAll(() => {
  stubMatchMedia();
  stubResizeObserver();
});

it("rejects a URL-only text preview and discards a late read after the dialog closes", async () => {
  const pending = Promise.withResolvers<{ bytes: Uint8Array; mediaType: string }>();
  const readAttachment = vi
    .fn<ConversationTransport["attachmentRead"]>()
    .mockResolvedValueOnce({ url: "blob:unreadable-text", mediaType: "text/plain" })
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValueOnce({
      bytes: new TextEncoder().encode("本次读取的文本"),
      mediaType: "text/plain",
    });
  const { container } = renderWith(
    <ConversationRowView
      context={makeContext({ readAttachment })}
      row={user({
        attachments: [
          {
            ref: "pasted",
            fileName: "paste.txt",
            mime: "text/plain",
            bytes: 64,
            sourceKind: "clipboard-text",
          },
        ],
      })}
    />,
  );
  const open = container.querySelector('[aria-label="打开文本附件"]')!;
  await click(open);
  let dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.querySelector('[role="alert"]')).not.toBeNull();
  expect(dialog.querySelector("[data-text-attachment-preview]")).toBeNull();
  await click(buttonByLabel(dialog, "关闭"));

  await click(open);
  dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.querySelector('[role="status"]')).not.toBeNull();
  expect(dialog.querySelector('[role="alert"]')).toBeNull();
  const request = readAttachment.mock.calls[1]?.[0];
  expect(request).toEqual({
    sessionId: "session-1",
    ref: "pasted",
    mediaType: "text/plain",
    signal: expect.any(AbortSignal),
  });
  await click(buttonByLabel(dialog, "关闭"));
  expect(request?.signal?.aborted).toBe(true);
  await act(async () =>
    pending.resolve({
      bytes: new TextEncoder().encode("已关闭后的旧文本"),
      mediaType: "text/plain",
    }),
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  await click(open);
  expect(document.querySelector("[data-text-attachment-preview]")?.textContent).toBe(
    "本次读取的文本",
  );
});

it("abandons stale thumbnail reads on reader replacement and revokes the displayed byte URL on unmount", async () => {
  const pending = Promise.withResolvers<{ bytes: Uint8Array; mediaType: string }>();
  const readOld = vi.fn<ConversationTransport["attachmentRead"]>(() => pending.promise);
  const newestBytes = Uint8Array.of(10, 20, 30);
  const readNew = vi
    .fn<ConversationTransport["attachmentRead"]>()
    .mockResolvedValueOnce({ bytes: newestBytes, mediaType: "image/png" });
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:new-thumbnail");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  try {
    const row = user({
      attachments: [{ ref: "screenshot", fileName: "audit.png", mime: "image/png", bytes: 3 }],
    });
    const { container, rerender, unmount } = renderWith(
      <ConversationRowView row={row} context={makeContext({ readAttachment: readOld })} />,
    );
    const oldSignal = readOld.mock.calls[0]?.[0].signal;
    expect(oldSignal?.aborted).toBe(false);
    rerender(
      wrap(<ConversationRowView row={row} context={makeContext({ readAttachment: readNew })} />),
    );
    expect(oldSignal?.aborted).toBe(true);
    await until(() =>
      expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:new-thumbnail"),
    );
    await act(async () => pending.resolve({ bytes: Uint8Array.of(4), mediaType: "image/png" }));
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:new-thumbnail");
    expect(create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: "image/png", size: 3 }),
    );
    expect(revoke).not.toHaveBeenCalled();
    unmount();
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:new-thumbnail");
  } finally {
    create.mockRestore();
    revoke.mockRestore();
  }
});

it("keeps the original image through reader replacement and row eviction until the dialog closes", async () => {
  const row = user({
    attachments: [{ ref: "photo", fileName: "photo.png", mime: "image/png", bytes: 1 }],
  });
  const create = vi.spyOn(URL, "createObjectURL")
    .mockReturnValueOnce("blob:original")
    .mockReturnValueOnce("blob:reconnected");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  const tree = (visible: boolean) => (
    <TimelineImagePreviewHost>
      {visible && (
        <ConversationRowView
          row={row}
          context={makeContext({
            readAttachment: async () => ({ bytes: Uint8Array.of(1), mediaType: "image/png" }),
          })}
        />
      )}
    </TimelineImagePreviewHost>
  );
  const { container, rerender, unmount } = renderWith(tree(true));
  try {
    await until(() =>
      expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:original"),
    );
    await click(container.querySelector('[aria-label="打开图片预览"]')!);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const image = dialog.querySelector("img")!;
    expect(image.getAttribute("src")).toBe("blob:original");
    rerender(wrap(tree(true)));
    await until(() =>
      expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:reconnected"),
    );
    rerender(wrap(tree(false)));
    expect(image.isConnected).toBe(true);
    expect(image.getAttribute("src")).toBe("blob:original");
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:reconnected");
    await click(buttonByLabel(dialog, "关闭"));
    expect(image.isConnected).toBe(false);
    expect(revoke).toHaveBeenLastCalledWith("blob:original");
  } finally {
    unmount();
    create.mockRestore();
    revoke.mockRestore();
  }
});

it("keeps a sent video retryable after failed prefetch and popup reads, using the stable attachment target", async () => {
  const readAttachment = vi
    .fn(async (_request: ConversationAttachmentReadParams) => ({
      url: "blob:authorized-video",
      mediaType: "video/mp4",
    }))
    .mockRejectedValueOnce(new Error("video thumbnail missing"))
    .mockRejectedValueOnce(new Error("video temporarily unavailable"));
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  try {
    const { container, unmount } = renderWith(
      <ConversationRowView
        context={makeContext({ readAttachment })}
        row={user({
          rowId: 32,
          entityId: "sent-video",
          attachments: [
            {
              ref: "original-video",
              previewRef: "preview-video",
              fileName: "audit.mp4",
              mime: "video/mp4",
              bytes: 128,
            },
          ],
        })}
      />,
    );
    await until(() => expect(readAttachment).toHaveBeenCalledTimes(1));
    const opener = container.querySelector('[aria-label="打开视频预览"]')!;
    await click(opener);
    let dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("这个视频已无法预览。");
    await click(buttonByLabel(dialog, "关闭"));

    await click(opener);
    dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.querySelector("video")?.getAttribute("src")).toBe("blob:authorized-video");
    expect(dialog.querySelector('[role="alert"]')).toBeNull();
    expect(readAttachment.mock.calls).toEqual(
      Array.from({ length: 3 }, () => [
        {
          sessionId: "session-1",
          ref: "preview-video",
          mediaType: "video/mp4",
          target: { rowId: 32, entityId: "sent-video" },
          attachmentIndex: 0,
          signal: expect.any(AbortSignal),
        },
      ]),
    );
    unmount();
  } finally {
    pause.mockRestore();
  }
});
