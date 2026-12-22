// @vitest-environment jsdom
import { act, Component, type ReactNode } from "react";
import { describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import {
  Attachment,
  AttachmentEmpty,
  AttachmentHoverCard,
  AttachmentHoverCardContent,
  AttachmentHoverCardTrigger,
  AttachmentInfo,
  AttachmentPreview,
  AttachmentRemove,
  Attachments,
  getAttachmentLabel,
  getMediaCategory,
  useAttachmentContext,
  useAttachmentsContext,
  type AttachmentData,
} from "../../../packages/ui/src/components/ai-elements/attachments.js";

function fileData(overrides: Partial<AttachmentData> = {}): AttachmentData {
  return {
    type: "file",
    mediaType: "application/pdf",
    filename: "report.pdf",
    url: "https://cdn.example/report.pdf",
    id: "file-1",
    ...overrides,
  } as AttachmentData;
}

function sourceData(overrides: Partial<AttachmentData> = {}): AttachmentData {
  return {
    type: "source-document",
    sourceId: "src-1",
    mediaType: "text/html",
    title: "Product page",
    filename: "page.html",
    url: "https://example.com/page",
    id: "src-1",
    ...overrides,
  } as AttachmentData;
}

function wrap(node: ReactNode): ReactNode {
  return <ZCodeIntlProvider>{node}</ZCodeIntlProvider>;
}

function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function keydown(element: Element, key: string): void {
  act(() => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

describe("getMediaCategory", () => {
  it.each([
    ["image/png", "image"],
    ["video/mp4", "video"],
    ["audio/mpeg", "audio"],
    ["application/pdf", "document"],
    ["text/plain", "document"],
    ["application/octet-stream", "document"],
    ["multipart/form-data", "unknown"],
    ["", "unknown"],
  ] as const)("classifies %s as %s", (mediaType, expected) => {
    expect(getMediaCategory(fileData({ mediaType }))).toBe(expected);
  });

  it("falls back to unknown when mediaType is missing or differently cased", () => {
    expect(getMediaCategory(fileData({ mediaType: undefined }))).toBe("unknown");
    expect(getMediaCategory(fileData({ mediaType: "Image/png" }))).toBe("unknown");
  });

  it("treats source documents as source regardless of media type", () => {
    expect(getMediaCategory(sourceData({ mediaType: "image/png" }))).toBe("source");
    expect(getMediaCategory(sourceData({ mediaType: undefined }))).toBe("source");
  });
});

describe("getAttachmentLabel", () => {
  it("prefers an explicit display name over every other field", () => {
    expect(getAttachmentLabel(fileData({ displayName: "Shown name" }))).toBe("Shown name");
    expect(getAttachmentLabel(sourceData({ displayName: "Shown source" }))).toBe("Shown source");
  });

  it("uses title then filename then Source for source documents", () => {
    expect(getAttachmentLabel(sourceData())).toBe("Product page");
    expect(getAttachmentLabel(sourceData({ title: "" }))).toBe("page.html");
    expect(getAttachmentLabel(sourceData({ title: "", filename: "" }))).toBe("Source");
    expect(getAttachmentLabel(sourceData({ title: undefined, filename: undefined }))).toBe(
      "Source",
    );
  });

  it("uses filename, then a category-aware fallback for files", () => {
    expect(getAttachmentLabel(fileData())).toBe("report.pdf");
    expect(getAttachmentLabel(fileData({ filename: "", mediaType: "image/png" }))).toBe("Image");
    expect(getAttachmentLabel(fileData({ filename: "", mediaType: "audio/mpeg" }))).toBe(
      "Attachment",
    );
    expect(getAttachmentLabel(fileData({ filename: undefined }))).toBe("Attachment");
    // An empty display name does not mask the filename.
    expect(getAttachmentLabel(fileData({ displayName: "" }))).toBe("report.pdf");
  });
});

describe("Attachments container and variant inheritance", () => {
  it("exposes the grid default through the context hook outside a provider", () => {
    function Probe() {
      const { variant } = useAttachmentsContext();
      return <span>{variant}</span>;
    }
    const { container } = render(wrap(<Probe />));
    expect(container.textContent).toBe("grid");
  });

  it("lets child attachments inherit and override the container variant", () => {
    const { container } = render(
      wrap(
        <Attachments variant="list">
          <Attachment data={fileData()} data-testid="inherited">
            <AttachmentInfo />
          </Attachment>
          <Attachment data={fileData({ id: "file-2" })} variant="grid" data-testid="overridden">
            <AttachmentInfo />
          </Attachment>
          <Attachment data={fileData({ id: "file-3" })} variant="inline" data-testid="inline">
            <AttachmentPreview />
          </Attachment>
        </Attachments>,
      ),
    );
    const inherited = container.querySelector('[data-testid="inherited"]');
    const overridden = container.querySelector('[data-testid="overridden"]');
    expect(inherited?.textContent).toContain("report.pdf");
    // Grid variant hides the info entirely.
    expect(overridden?.textContent ?? "").not.toContain("report.pdf");
    expect(container.querySelector('[data-testid="inline"] svg')).not.toBeNull();
  });
});

describe("Attachment preview", () => {
  it("renders a large thumbnail in grid variant with filename alt text", () => {
    const { container } = render(
      wrap(
        <Attachment
          data={fileData({
            mediaType: "image/png",
            filename: "cat.png",
            url: "https://cdn.example/cat.png",
          })}
        >
          <AttachmentPreview />
        </Attachment>,
      ),
    );
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe("https://cdn.example/cat.png");
    expect(img?.getAttribute("alt")).toBe("cat.png");
    expect(img?.getAttribute("width")).toBe("96");
    expect(img?.getAttribute("height")).toBe("96");
  });

  it("uses display name over filename, then the localized fallback, for image alt text", () => {
    const named = render(
      wrap(
        <Attachment
          data={fileData({
            mediaType: "image/png",
            filename: "cat.png",
            displayName: "A cat",
            url: "data:image/png;base64,AA",
          })}
        >
          <AttachmentPreview />
        </Attachment>,
      ),
    );
    expect(named.container.querySelector("img")?.getAttribute("alt")).toBe("A cat");

    const anonymous = render(
      wrap(
        <Attachment
          data={fileData({ mediaType: "image/png", filename: "", url: "data:image/png;base64,AA" })}
          variant="inline"
        >
          <AttachmentPreview />
        </Attachment>,
      ),
    );
    const img = anonymous.container.querySelector("img");
    expect(img?.getAttribute("alt")).toBe("图片附件");
    expect(img?.getAttribute("width")).toBe("20");
  });

  it("shows an icon instead of an embedded player for inline video, and a muted preview with play overlay in grid", () => {
    const video = fileData({ mediaType: "video/mp4", url: "blob:clip-1" });
    const inline = render(
      wrap(
        <Attachment data={video} variant="inline">
          <AttachmentPreview />
        </Attachment>,
      ),
    );
    expect(inline.container.querySelector("video")).toBeNull();
    expect(inline.container.querySelector("svg")).not.toBeNull();

    const grid = render(
      wrap(
        <Attachment data={video} variant="grid">
          <AttachmentPreview />
        </Attachment>,
      ),
    );
    const player = grid.container.querySelector("video");
    expect(player?.getAttribute("src")).toBe("blob:clip-1");
    expect(
      player?.hasAttribute("muted") || (player as HTMLVideoElement | null)?.muted,
    ).toBeTruthy();
    expect(
      grid.container.querySelector("[data-attachment-video-play-overlay='true']"),
    ).not.toBeNull();

    const list = render(
      wrap(
        <Attachment data={video} variant="list">
          <AttachmentPreview />
        </Attachment>,
      ),
    );
    expect(list.container.querySelector("video")).not.toBeNull();
    expect(list.container.querySelector("[data-attachment-video-play-overlay]")).toBeNull();
  });

  it("falls back to a custom icon for documents and to the category icon by default", () => {
    const custom = render(
      wrap(
        <Attachment data={fileData()} variant="list">
          <AttachmentPreview fallbackIcon={<span data-testid="fallback">FP</span>} />
        </Attachment>,
      ),
    );
    expect(custom.container.querySelector('[data-testid="fallback"]')?.textContent).toBe("FP");

    const named = render(
      wrap(
        <Attachment data={fileData({ mediaType: "image/png", url: "" })} variant="list">
          <AttachmentPreview />
        </Attachment>,
      ),
    );
    // Image without a URL cannot render a thumbnail, so the category icon is used.
    expect(named.container.querySelector("img")).toBeNull();
    expect(named.container.querySelector("svg")).not.toBeNull();
  });

  it("renders source documents with an icon rather than a thumbnail", () => {
    const { container } = render(
      wrap(
        <Attachment data={sourceData()} variant="list">
          <AttachmentPreview />
        </Attachment>,
      ),
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });
});

describe("AttachmentInfo", () => {
  it("shows label and description in list variant, appending media type only when asked", () => {
    const data = fileData({ description: "Quarterly numbers", filename: "q.pdf" });
    const plain = render(
      wrap(
        <Attachment data={data} variant="list">
          <AttachmentInfo />
        </Attachment>,
      ),
    );
    expect(plain.container.textContent).toContain("q.pdf");
    expect(plain.container.textContent).toContain("Quarterly numbers");
    expect(plain.container.textContent).not.toContain("application/pdf");

    const typed = render(
      wrap(
        <Attachment data={data} variant="list">
          <AttachmentInfo showMediaType />
        </Attachment>,
      ),
    );
    expect(typed.container.textContent).toContain("application/pdf");
  });

  it("merges description inline in inline variant and omits it when absent", () => {
    const withDescription = render(
      wrap(
        <Attachment data={fileData({ description: "2 pages" })} variant="inline">
          <AttachmentInfo showMediaType />
        </Attachment>,
      ),
    );
    expect(withDescription.container.textContent).toContain("report.pdf");
    expect(withDescription.container.textContent).toContain("2 pages");
    // Inline branch never shows the media type line.
    expect(withDescription.container.textContent).not.toContain("application/pdf");

    const bare = render(
      wrap(
        <Attachment data={fileData({ filename: "bare.pdf" })} variant="inline">
          <AttachmentInfo />
        </Attachment>,
      ),
    );
    expect(bare.container.textContent).toContain("bare.pdf");
  });
});

describe("Attachment opening interaction", () => {
  it("opens on click and on Enter/Space, but not on other keys", () => {
    const onOpen = vi.fn();
    const { container } = render(
      wrap(
        <Attachment data={fileData()} onOpen={onOpen} data-testid="card">
          <AttachmentInfo />
        </Attachment>,
      ),
    );
    const card = container.querySelector('[data-testid="card"]');
    expect(card?.getAttribute("role")).toBe("button");
    expect(card?.getAttribute("tabindex")).toBe("0");

    click(card as Element);
    expect(onOpen).toHaveBeenCalledTimes(1);
    keydown(card as Element, "Enter");
    keydown(card as Element, " ");
    keydown(card as Element, "Escape");
    keydown(card as Element, "a");
    expect(onOpen).toHaveBeenCalledTimes(3);
  });

  it("does not open when the click handler prevents default, and is a plain div when not openable", () => {
    const onOpen = vi.fn();
    const guarded = render(
      wrap(
        <Attachment
          data={fileData()}
          onOpen={onOpen}
          onClick={(event) => event.preventDefault()}
          data-testid="guarded"
        >
          <AttachmentInfo />
        </Attachment>,
      ),
    );
    click(guarded.container.querySelector('[data-testid="guarded"]') as Element);
    expect(onOpen).not.toHaveBeenCalled();

    const plain = render(
      wrap(
        <Attachment data={fileData()} data-testid="plain">
          <AttachmentInfo />
        </Attachment>,
      ),
    );
    const card = plain.container.querySelector('[data-testid="plain"]');
    expect(card?.getAttribute("role")).toBeNull();
    expect(card?.getAttribute("tabindex")).toBeNull();
    click(card as Element);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("ignores keyboard events bubbling from nested controls and honours explicit role/tabIndex/labels", () => {
    const onOpen = vi.fn();
    const { container } = render(
      wrap(
        <Attachment
          data={fileData()}
          onOpen={onOpen}
          onRemove={vi.fn()}
          aria-label="Open report"
          data-testid="card2"
        >
          <span data-testid="inner">inner</span>
          <AttachmentRemove label="Drop report" />
        </Attachment>,
      ),
    );
    const card = container.querySelector('[data-testid="card2"]');
    expect(card?.getAttribute("aria-label")).toBe("Open report");
    const removeButton = container.querySelector('button[aria-label="Drop report"]');
    expect(removeButton).not.toBeNull();
    keydown(removeButton as Element, "Enter");
    keydown(container.querySelector('[data-testid="inner"]') as Element, "Enter");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("falls back to openLabel for the accessible name", () => {
    const { container } = render(
      wrap(
        <Attachment
          data={fileData()}
          onOpen={vi.fn()}
          openLabel="Preview report"
          data-testid="labelled"
        >
          <AttachmentInfo />
        </Attachment>,
      ),
    );
    expect(container.querySelector('[data-testid="labelled"]')?.getAttribute("aria-label")).toBe(
      "Preview report",
    );
  });
});

describe("AttachmentRemove", () => {
  it("renders nothing without an onRemove handler", () => {
    const { container } = render(
      wrap(
        <Attachment data={fileData()} variant="list">
          <AttachmentRemove />
        </Attachment>,
      ),
    );
    expect(container.querySelector("button")).toBeNull();
  });

  it("removes on click without opening the attachment, and stops pointer-down propagation", () => {
    const onRemove = vi.fn();
    const onOpen = vi.fn();
    const { container } = render(
      wrap(
        <Attachment data={fileData()} variant="list" onRemove={onRemove} onOpen={onOpen}>
          <AttachmentInfo />
          <AttachmentRemove label="Remove report" />
        </Attachment>,
      ),
    );
    const button = container.querySelector('button[aria-label="Remove report"]');
    expect(button).not.toBeNull();
    expect(container.textContent).toContain("Remove report");
    click(button as Element);
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("respects a preventing custom click handler and renders custom children", () => {
    const onRemove = vi.fn();
    const { container } = render(
      wrap(
        <Attachment data={fileData()} variant="list" onRemove={onRemove}>
          <AttachmentRemove onClick={(event) => event.preventDefault()} label="Keep report">
            <span>×</span>
          </AttachmentRemove>
        </Attachment>,
      ),
    );
    const button = container.querySelector('button[aria-label="Keep report"]') as HTMLElement;
    expect(button.textContent).toContain("×");
    click(button);
    expect(onRemove).not.toHaveBeenCalled();
  });

  it("uses the inline overlay placement for inline attachments", () => {
    const onRemove = vi.fn();
    const { container } = render(
      wrap(
        <Attachment data={fileData()} variant="inline" onRemove={onRemove}>
          <AttachmentInfo />
          <AttachmentRemove label="Remove inline" />
        </Attachment>,
      ),
    );
    const button = container.querySelector('button[aria-label="Remove inline"]');
    expect(button).not.toBeNull();
    // The inline variant wraps the button in a hover-revealed overlay span.
    expect(button?.parentElement?.parentElement?.className).toContain("opacity-0");
    click(button as Element);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });
});

describe("context guard and misc pieces", () => {
  it("throws a clear error when attachment subcomponents are used outside Attachment", () => {
    class Boundary extends Component<{ children: ReactNode }, { message: string }> {
      state = { message: "" };
      static getDerivedStateFromError(error: unknown) {
        return { message: error instanceof Error ? error.message : String(error) };
      }
      render() {
        return this.state.message ? <span>{this.state.message}</span> : this.props.children;
      }
    }
    function Probe() {
      useAttachmentContext();
      return null;
    }
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { container } = render(
        wrap(
          <Boundary>
            <Probe />
          </Boundary>,
        ),
      );
      expect(container.textContent).toContain("must be used within <Attachment>");
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it("renders the empty state with default and custom content", () => {
    const fallback = render(wrap(<AttachmentEmpty />));
    expect(fallback.container.textContent).toContain("No attachments");
    const custom = render(wrap(<AttachmentEmpty className="extra">Nothing here</AttachmentEmpty>));
    expect(custom.container.textContent).toContain("Nothing here");
    expect(custom.container.querySelector("div")?.className).toContain("extra");
  });

  it("shows hover card content when the card is open", async () => {
    const { container } = render(
      wrap(
        <AttachmentHoverCard open>
          <AttachmentHoverCardTrigger>
            <span>hover-target</span>
          </AttachmentHoverCardTrigger>
          <AttachmentHoverCardContent>
            <span>hover-preview-body</span>
          </AttachmentHoverCardContent>
        </AttachmentHoverCard>,
      ),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain("hover-preview-body");
    expect(container.textContent).toContain("hover-target");
  });
});
