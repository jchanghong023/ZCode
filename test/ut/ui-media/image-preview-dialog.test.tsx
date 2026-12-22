// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import type { IPlatformService } from "@zcode/shared";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@/components/ui/toast.js", () => ({ toast: mocks.toast }));
vi.mock("@/logger.js", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: mocks.warn,
    error: vi.fn(),
  },
}));

import {
  ImagePreviewDialog,
  sanitizeImageSourceForLog,
  type ImagePreviewDialogItem,
} from "../../../packages/ui/src/components/ai-elements/image-preview-dialog.js";

async function flush(times = 5): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function keydown(target: EventTarget, key: string): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

function buttonByLabel(root: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll("button")).find(
    (button) => button.getAttribute("aria-label") === label,
  );
}

const imageItems: ImagePreviewDialogItem[] = [
  {
    src: "https://cdn.example/a.png",
    alt: "First image",
    filename: "a.png",
    mediaType: "image/png",
  },
  {
    src: "https://cdn.example/b.png",
    alt: "Second image",
    filename: "b.png",
    mediaType: "image/png",
  },
  {
    src: "https://cdn.example/c.png",
    alt: "Third image",
    filename: "c.png",
    mediaType: "image/png",
  },
];

function tree(node: React.ReactNode, platform?: IPlatformService): React.ReactNode {
  const inner = <ZCodeIntlProvider>{node}</ZCodeIntlProvider>;
  return platform ? <PlatformProvider platform={platform}>{inner}</PlatformProvider> : inner;
}

beforeEach(() => {
  mocks.toast.mockClear();
  mocks.warn.mockClear();
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
});

describe("sanitizeImageSourceForLog", () => {
  it.each([
    ["data:image/png;base64,secret-bytes", "data-url"],
    ["not a url", "invalid-url"],
    ["/relative/path.png", "invalid-url"],
  ] as const)("maps %s to %s", (source, expected) => {
    expect(sanitizeImageSourceForLog(source)).toBe(expected);
  });

  it("strips credentials, query and fragment from http sources", () => {
    expect(sanitizeImageSourceForLog("https://user:pass@cdn.example/x.png?token=abc#frag")).toBe(
      "https://cdn.example/x.png",
    );
  });
});

describe("ImagePreviewDialog closed and single image", () => {
  it("shows nothing when closed", () => {
    render(
      tree(
        <ImagePreviewDialog
          open={false}
          onOpenChange={vi.fn()}
          items={imageItems}
          initialIndex={0}
        />,
      ),
    );
    expect(document.body.querySelector("[data-testid='preview-img']")).toBeNull();
    expect(document.body.textContent).not.toContain("First image");
  });

  it("renders the active image with its alt as the dialog title", () => {
    render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={imageItems}
          initialIndex={0}
          imageTestId="preview-img"
          dialogTestId="preview-dialog"
        />,
      ),
    );
    const img = document.body.querySelector<HTMLImageElement>("[data-testid='preview-img']");
    expect(img?.getAttribute("src")).toBe("https://cdn.example/a.png");
    expect(img?.getAttribute("alt")).toBe("First image");
    expect(document.body.textContent).toContain("First image");
  });

  it("hides navigation controls and ignores arrow keys for a single item", () => {
    const onActiveIndexChange = vi.fn();
    render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={[imageItems[0] as ImagePreviewDialogItem]}
          initialIndex={0}
          onActiveIndexChange={onActiveIndexChange}
          imageTestId="preview-img"
        />,
      ),
    );
    expect(buttonByLabel(document.body, "上一张图片")).toBeUndefined();
    expect(buttonByLabel(document.body, "下一张图片")).toBeUndefined();
    keydown(window, "ArrowRight");
    expect(onActiveIndexChange).not.toHaveBeenCalled();
  });
});

describe("ImagePreviewDialog navigation", () => {
  it("navigates with buttons, wrapping around at both ends", async () => {
    const onActiveIndexChange = vi.fn();
    render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={imageItems}
          initialIndex={0}
          onActiveIndexChange={onActiveIndexChange}
          imageTestId="preview-img"
        />,
      ),
    );
    const src = () =>
      document.body
        .querySelector<HTMLImageElement>("[data-testid='preview-img']")
        ?.getAttribute("src");
    click(buttonByLabel(document.body, "下一张图片") as Element);
    await flush();
    expect(src()).toContain("b.png");
    expect(onActiveIndexChange).toHaveBeenCalledWith(1);
    click(buttonByLabel(document.body, "下一张图片") as Element);
    await flush();
    expect(src()).toContain("c.png");
    click(buttonByLabel(document.body, "下一张图片") as Element);
    await flush();
    expect(src()).toContain("a.png");
    click(buttonByLabel(document.body, "上一张图片") as Element);
    await flush();
    expect(src()).toContain("c.png");
  });

  it("navigates with arrow keys but not while typing in a textarea", async () => {
    const onActiveIndexChange = vi.fn();
    const { container } = render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={imageItems}
          initialIndex={0}
          onActiveIndexChange={onActiveIndexChange}
          imageTestId="preview-img"
        />,
      ),
    );
    keydown(window, "ArrowRight");
    await flush();
    expect(onActiveIndexChange).toHaveBeenCalledWith(1);

    const textarea = document.createElement("textarea");
    container.appendChild(textarea);
    keydown(textarea, "ArrowRight");
    await flush();
    expect(onActiveIndexChange).toHaveBeenCalledTimes(1);
  });

  it("clamps the initial index into range and resets it on reopen", async () => {
    const { rerender } = render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={imageItems}
          initialIndex={99}
          imageTestId="preview-img"
        />,
      ),
    );
    const src = () =>
      document.body
        .querySelector<HTMLImageElement>("[data-testid='preview-img']")
        ?.getAttribute("src");
    expect(src()).toContain("c.png");

    rerender(
      tree(
        <ImagePreviewDialog
          open={false}
          onOpenChange={vi.fn()}
          items={imageItems}
          initialIndex={0}
          imageTestId="preview-img"
        />,
      ),
    );
    rerender(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={imageItems}
          initialIndex={-3}
          imageTestId="preview-img"
        />,
      ),
    );
    await flush();
    expect(src()).toContain("a.png");
  });

  it("stops responding to arrow keys when closed", async () => {
    const onActiveIndexChange = vi.fn();
    render(
      tree(
        <ImagePreviewDialog
          open={false}
          onOpenChange={vi.fn()}
          items={imageItems}
          initialIndex={0}
          onActiveIndexChange={onActiveIndexChange}
        />,
      ),
    );
    keydown(window, "ArrowRight");
    await flush();
    expect(onActiveIndexChange).not.toHaveBeenCalled();
  });
});

describe("ImagePreviewDialog video items", () => {
  const videoItems: ImagePreviewDialogItem[] = [
    { src: "https://cdn.example/clip.mp4", alt: "Clip", mediaType: "video/mp4" },
    { src: "https://cdn.example/two.mp4", alt: "Second clip", mediaType: "video/mp4" },
  ];

  it("shows a loading notice until metadata loads, then reveals the player", () => {
    render(
      tree(<ImagePreviewDialog open onOpenChange={vi.fn()} items={videoItems} initialIndex={0} />),
    );
    expect(document.body.textContent).toContain("正在加载视频预览…");
    const video = document.body.querySelector("video");
    expect(video?.getAttribute("src")).toBe("https://cdn.example/clip.mp4");
    expect(video?.className).toContain("invisible");
    act(() => {
      video?.dispatchEvent(new Event("loadedmetadata", { bubbles: true }));
    });
    expect(document.body.textContent).not.toContain("正在加载视频预览…");
    expect(document.body.querySelector("video")?.className).not.toContain("invisible");
  });

  it("replaces an undecodable video with the unsupported notice without closing the dialog", () => {
    render(
      tree(<ImagePreviewDialog open onOpenChange={vi.fn()} items={videoItems} initialIndex={0} />),
    );
    act(() => {
      document.body.querySelector("video")?.dispatchEvent(new Event("error", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("不支持预览此视频");
    expect(document.body.querySelector("video")).toBeNull();
    expect(buttonByLabel(document.body, "下一张图片")).toBeDefined();
  });

  it("ignores arrow keys while the video player has focus", async () => {
    const onActiveIndexChange = vi.fn();
    render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={videoItems}
          initialIndex={0}
          onActiveIndexChange={onActiveIndexChange}
        />,
      ),
    );
    const video = document.body.querySelector("video") as Element;
    keydown(video, "ArrowRight");
    await flush();
    expect(onActiveIndexChange).not.toHaveBeenCalled();
  });

  it("shows unavailable and loading notices for src-less video items", () => {
    const failed = render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={[{ alt: "Broken", mediaType: "video/mp4", error: true }]}
          initialIndex={0}
        />,
      ),
    );
    expect(document.body.textContent).toContain("这个视频已无法预览。");
    failed.unmount();

    render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={[{ alt: "Pending", mediaType: "video/mp4", loading: true }]}
          initialIndex={0}
        />,
      ),
    );
    expect(document.body.textContent).toContain("正在加载视频预览…");
  });
});

describe("ImagePreviewDialog image placeholders and closing", () => {
  it("shows unavailable and loading notices for src-less image items", async () => {
    const failed = render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={[{ alt: "Gone", error: true }]}
          initialIndex={0}
        />,
      ),
    );
    expect(document.body.textContent).toContain("这张图片已无法预览。");
    failed.unmount();

    render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={[{ alt: "Wait", loading: true }]}
          initialIndex={0}
        />,
      ),
    );
    expect(document.body.textContent).toContain("正在加载图片预览…");
  });

  it("closes via the close button", () => {
    const onOpenChange = vi.fn();
    render(
      tree(
        <ImagePreviewDialog open onOpenChange={onOpenChange} items={imageItems} initialIndex={0} />,
      ),
    );
    click(buttonByLabel(document.body, "关闭") as Element);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("closes when the empty backdrop around the image is clicked", () => {
    const onOpenChange = vi.fn();
    render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={onOpenChange}
          items={imageItems}
          initialIndex={0}
          dialogTestId="preview-dialog"
        />,
      ),
    );
    const dialog = document.body.querySelector('[data-testid="preview-dialog"]') as Element;
    expect(dialog).not.toBeNull();
    click(dialog);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("renders nothing for an item with no source, error or loading flag", () => {
    render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={[{ alt: "Empty item" }]}
          initialIndex={0}
        />,
      ),
    );
    expect(document.body.textContent).toContain("Empty item");
    expect(document.body.textContent).not.toContain("无法预览");
    expect(document.body.textContent).not.toContain("正在加载图片预览");
    expect(document.body.querySelector("video")).toBeNull();
  });

  it("uses the generic preview title when the active item has no alt text", () => {
    render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={[{ src: "https://cdn.example/x.png", alt: "" }]}
          initialIndex={0}
        />,
      ),
    );
    expect(document.body.textContent).toContain("图片预览");
  });
});

function markImageLoaded(): void {
  const img = Array.from(document.body.querySelectorAll("img")).find((candidate) =>
    (candidate.getAttribute("src") ?? "").includes("cdn.example"),
  );
  if (!img) throw new Error("preview image not found");
  Object.defineProperty(img, "naturalWidth", { configurable: true, get: () => 800 });
  Object.defineProperty(img, "naturalHeight", { configurable: true, get: () => 600 });
  act(() => {
    img.dispatchEvent(new Event("load", { bubbles: true }));
  });
}

describe("ImagePreviewDialog download wiring", () => {
  it("saves through the platform with a media-compatible filename", async () => {
    const saveFile = vi.fn(async () => ({ success: true, canceled: false }));
    const platform = { saveFile } as unknown as IPlatformService;
    render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={[
            {
              src: "https://user:pass@cdn.example/cat.png?sig=secret",
              alt: "Cat",
              filename: "cat.png",
              mediaType: "image/jpeg",
            },
          ]}
          initialIndex={0}
        />,
        platform,
      ),
    );
    markImageLoaded();
    const downloadButton = buttonByLabel(document.body, "下载图片") as HTMLButtonElement;
    expect(downloadButton.disabled).toBe(false);
    click(downloadButton);
    await flush();
    expect(saveFile).toHaveBeenCalledTimes(1);
    const args = (saveFile.mock.calls[0] as unknown[])[0] as {
      sourceUrl?: string;
      suggestedName?: string;
    };
    expect(args.sourceUrl).toContain("cdn.example/cat.png");
    // PNG suffix is incompatible with the declared JPEG type, so it is corrected.
    expect(args.suggestedName).toBe("cat.jpg");
    expect(mocks.toast).toHaveBeenCalledWith("图片下载已开始");
  });

  it("reports failure with a toast and logs only the sanitized source", async () => {
    const saveFile = vi.fn(async () => ({ success: false, canceled: false, error: "disk full" }));
    const platform = { saveFile } as unknown as IPlatformService;
    render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={[
            {
              src: "https://user:pass@cdn.example/cat.png?sig=secret#x",
              alt: "Cat",
              filename: "cat.png",
              mediaType: "image/png",
            },
          ]}
          initialIndex={0}
        />,
        platform,
      ),
    );
    markImageLoaded();
    click(buttonByLabel(document.body, "下载图片") as Element);
    await flush();
    expect(mocks.toast).toHaveBeenCalledWith("下载图片失败");
    const logged = JSON.stringify(mocks.warn.mock.calls);
    expect(logged).toContain("https://cdn.example/cat.png");
    expect(logged).not.toContain("pass");
    expect(logged).not.toContain("secret");
  });

  it("does not offer a download action for video items", () => {
    render(
      tree(
        <ImagePreviewDialog
          open
          onOpenChange={vi.fn()}
          items={[{ src: "https://cdn.example/clip.mp4", alt: "Clip", mediaType: "video/mp4" }]}
          initialIndex={0}
        />,
      ),
    );
    expect(buttonByLabel(document.body, "下载图片")).toBeUndefined();
  });
});
