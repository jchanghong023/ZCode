// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "bun:test";
import type {
  IServiceAccessor,
  WebFileMediaPreview,
} from "../../../packages/services/src/index.js";
import type { SaveFileRequest, SaveFileResult } from "../../../packages/shared/src/platform.js";
import { MarkdownImage } from "../../../packages/ui/src/components/ai-elements/markdown-image.js";
import { MessageResponse } from "../../../packages/ui/src/components/ai-elements/message.js";
import { UI_MESSAGES } from "../../../packages/ui/src/i18n/localeMessages.js";
import {
  buttonByLabel,
  click,
  createPlatformMock,
  flushAsync,
  keyDown,
  Providers,
  renderWithProviders,
} from "../ui-messages/helpers.js";
import { expectToast, installJsdomResizeObserver } from "./browser-fixtures.js";

installJsdomResizeObserver();

it("预览下载等待图片解码，宿主取消不报成功，失败后可重试并关闭预览", async () => {
  const canceled = Promise.withResolvers<SaveFileResult>();
  const saveFile = vi
    .fn<(request: SaveFileRequest) => Promise<SaveFileResult>>()
    .mockReturnValueOnce(canceled.promise)
    .mockResolvedValueOnce({ success: false, error: "disk unavailable" })
    .mockResolvedValueOnce({ success: true });
  const platform = createPlatformMock();
  platform.service.saveFile = saveFile;
  const src = "https://images.example/floor-plan.png?size=1200";
  const { container } = renderWithProviders(<MarkdownImage src={src} alt="Floor plan" />, {
    platform,
  });
  const opener = buttonByLabel(container, UI_MESSAGES["chat.attachments.preview.open"]!);
  click(opener);
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const download = buttonByLabel(dialog, UI_MESSAGES["markdownImage.download"]!);
  const close = buttonByLabel(dialog, UI_MESSAGES["common.close"]!);
  expect(download.disabled).toBe(true);
  const preview = dialog.querySelector<HTMLImageElement>('img[alt="Floor plan"]')!;
  Object.defineProperties(preview, {
    naturalWidth: { value: 1200 },
    naturalHeight: { value: 800 },
  });
  act(() => {
    preview.dispatchEvent(new Event("load"));
  });
  expect(download.disabled).toBe(false);
  click(download);
  expect(saveFile.mock.calls).toEqual([[{ sourceUrl: src, suggestedName: "Floor plan.png" }]]);
  expect(download.disabled).toBe(true);
  click(download);
  click(close);
  expect(saveFile).toHaveBeenCalledTimes(1);
  expect(document.body.contains(dialog)).toBe(true);

  await act(async () => {
    canceled.resolve({ success: false, canceled: true });
  });
  expect(download.disabled).toBe(false);
  expect(document.querySelector("#zcode-toast-host")?.textContent ?? "").not.toContain(
    UI_MESSAGES["markdownImage.downloadStarted"],
  );
  expect(document.querySelector("#zcode-toast-host")?.textContent ?? "").not.toContain(
    UI_MESSAGES["markdownImage.downloadFailed"],
  );

  click(download);
  await expectToast((text) => expect(text).toContain<unknown>(UI_MESSAGES["markdownImage.downloadFailed"]));
  expect(download.disabled).toBe(false);
  click(download);
  await expectToast((text) => expect(text).toContain<unknown>(UI_MESSAGES["markdownImage.downloadStarted"]));
  expect(saveFile).toHaveBeenCalledTimes(3);
  click(close);
  await flushAsync();
  expect(document.body.contains(dialog)).toBe(false);
  expect(document.activeElement).toBe(opener);
});

it("画廊预览从实际点击的图片开始，跳过读取失败的图，键盘循环仍可用于正常图片", async () => {
  const readMediaPreview = vi.fn(async () => {
    throw "workspace image deleted";
  });
  const services = { fileService: { readMediaPreview } } as unknown as IServiceAccessor;
  const { container } = renderWithProviders(
    <MessageResponse workspacePath="F:/project">
      {
        "![First](https://images.example/one.png)\n\n![Missing](./removed.png)\n\n![Last](https://images.example/last.png)"
      }
    </MessageResponse>,
    { services },
  );
  await flushAsync();
  const gallery = container.querySelector("[data-markdown-image-gallery]")!;
  expect(
    gallery.querySelector('[data-markdown-local-image="error"]')?.getAttribute("aria-label"),
  ).toBe(UI_MESSAGES["codeViewer.imageUnavailable"]);
  const last = gallery.querySelector('img[alt="Last"]')!.closest("button")!;
  click(last);
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.querySelector("img")?.getAttribute("alt")).toBe("Last");
  keyDown(dialog, "ArrowRight");
  expect(dialog.querySelector("img")?.getAttribute("alt")).toBe("First");
  keyDown(dialog, "ArrowLeft");
  expect(dialog.querySelector("img")?.getAttribute("alt")).toBe("Last");
});

it("旧本地图片请求迟到失败不会覆盖新图片，同一节点切换来源后可从加载继续到成功", async () => {
  const stale = Promise.withResolvers<WebFileMediaPreview>();
  const current = Promise.withResolvers<WebFileMediaPreview>();
  const readMediaPreview = vi
    .fn<(params: { path: string }) => Promise<WebFileMediaPreview>>()
    .mockReturnValueOnce(stale.promise)
    .mockReturnValueOnce(current.promise);
  const services = { fileService: { readMediaPreview } } as unknown as IServiceAccessor;
  const view = renderWithProviders(
    <MarkdownImage src="./previous.png" alt="Previous" workspacePath="F:/project" />,
    { services },
  );
  view.rerender(
    <Providers platform={view.platform} services={services}>
      <MarkdownImage src="./current.png" alt="Current" workspacePath="F:/project" />
    </Providers>,
  );
  await act(async () => {
    stale.reject(new Error("old image disappeared"));
  });
  const state = view.container.querySelector<HTMLElement>("[data-markdown-local-image]");
  expect(state?.getAttribute("data-markdown-local-image")).toBe("loading");
  expect(state?.title.replaceAll("\\", "/")).toBe("F:/project/current.png");
  await act(async () => {
    current.resolve({ mediaType: "image/gif", dataBase64: "R0lGODlh" });
  });
  const image = view.container.querySelector<HTMLImageElement>('img[alt="Current"]')!;
  expect(image.getAttribute("src")).toBe("data:image/gif;base64,R0lGODlh");
  act(() => {
    image.dispatchEvent(new Event("load"));
  });
  expect(view.container.querySelector("[data-markdown-image-state]")).toBeNull();
});

it("同一会话更新制品读取权限时重新请求，旧请求的失败不能替换新图片", async () => {
  type AttachmentResult = { url: string; mediaType: string };
  const stale = Promise.withResolvers<AttachmentResult>();
  const current = Promise.withResolvers<AttachmentResult>();
  const previousReader = vi.fn(() => stale.promise);
  const currentReader = vi.fn(() => current.promise);
  const source = "![Diagram](zcode-artifact://images/overview)";
  const view = renderWithProviders(
    <MessageResponse sessionId="active" readAttachment={previousReader}>
      {source}
    </MessageResponse>,
  );
  expect(view.container.querySelector('[data-markdown-local-image="loading"]')).not.toBeNull();
  view.rerender(
    <Providers platform={view.platform}>
      <MessageResponse sessionId="active" readAttachment={currentReader}>
        {source}
      </MessageResponse>
    </Providers>,
  );
  expect(previousReader.mock.calls).toEqual<unknown>([
    [{ sessionId: "active", ref: "zcode-artifact://images/overview" }],
  ]);
  expect(currentReader.mock.calls).toEqual<unknown>([
    [{ sessionId: "active", ref: "zcode-artifact://images/overview" }],
  ]);
  await act(async () => {
    current.resolve({ url: "https://cdn.example/overview.png", mediaType: "image/png" });
  });
  const currentImage = view.container.querySelector<HTMLImageElement>('img[alt="Diagram"]')!;
  expect(currentImage.getAttribute("src")).toBe("https://cdn.example/overview.png");
  act(() => {
    currentImage.dispatchEvent(new Event("load"));
  });
  await act(async () => {
    stale.reject("previous attachment access expired");
  });
  expect(view.container.querySelector('img[alt="Diagram"]')).toBe(currentImage);
  expect(
    view.container.querySelector("[data-markdown-local-image], [data-markdown-image-state]"),
  ).toBeNull();
});
