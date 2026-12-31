// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "bun:test";
import type { IServiceAccessor } from "../../../packages/services/src/index.js";
import { UI_MESSAGES } from "../../../packages/ui/src/i18n/localeMessages.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "../../../packages/ui/src/lib/codePreviewSettings.js";
import { MarkdownDocument } from "../../../packages/ui/src/previewPaneMarkdownContent.js";
import {
  buttonByLabel,
  click,
  flushAsync,
  Providers,
  renderWithProviders,
} from "../ui-messages/helpers.js";
import { installJsdomResizeObserver } from "./browser-fixtures.js";

installJsdomResizeObserver();

it("文档锚点只在当前阅读器中跳转，识别编码片段且不改浏览器 URL", () => {
  const source = [
    '<h3 id="交付记录" tabindex="-1">交付记录</h3>',
    "[移到标题](#%E4%BA%A4%E4%BB%98%E8%AE%B0%E5%BD%95) · [缺失标题](#missing)",
  ].join("\n\n");
  const { container } = renderWithProviders(
    <>
      <MarkdownDocument allowSanitizedHtml>{source}</MarkdownDocument>
      <MarkdownDocument allowSanitizedHtml>{source}</MarkdownDocument>
    </>,
  );
  const [first, second] = container.querySelectorAll<HTMLElement>("[data-markdown-document]");
  const firstTarget = first!.querySelector<HTMLElement>("h3")!;
  const secondTarget = second!.querySelector<HTMLElement>("h3")!;
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  try {
    const originalHash = location.hash;
    const dispatchLink = (label: string) => {
      const link = Array.from(second!.querySelectorAll("a")).find((a) => a.textContent === label)!;
      const event = new MouseEvent("click", { bubbles: true, cancelable: true });
      act(() => {
        link.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(true);
    };
    dispatchLink("移到标题");
    expect(scroll.mock.contexts).toEqual([secondTarget]);
    expect(scroll).toHaveBeenCalledWith({ block: "start" });
    expect(document.activeElement).toBe(secondTarget);
    expect(document.activeElement).not.toBe(firstTarget);
    dispatchLink("缺失标题");
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(secondTarget);
    expect(location.hash).toBe(originalHash);
  } finally {
    scroll.mockRestore();
  }
});

it("重新渲染时更新文档主题、标题层级与外链接管，禁用导出不影响预览", async () => {
  const source = [
    "# Guide",
    "###### Limits",
    "[Spec](https://docs.example/spec) · [Archive](ftp://docs.example/old)",
    "```\nline one\nline two\n```",
    "| Stage |\n| --- |\n| Ready |",
  ].join("\n\n");
  const open = vi.fn<(url: string) => void>();
  const view = renderWithProviders(<MarkdownDocument>{source}</MarkdownDocument>);
  expect(
    view.container.querySelector("[data-markdown-document]")?.getAttribute("data-color-mode"),
  ).toBe("light");
  expect(view.container.querySelector("h1")?.textContent?.trim()).toBe("Guide");
  expect(view.container.querySelector('span[title="https://docs.example/spec"]')?.textContent).toBe(
    "Spec",
  );
  expect(view.container.querySelector('a[href^="ftp:"]')).toBeNull();
  expect(view.container.textContent).toContain("Archive");
  expect(buttonByLabel(view.container, UI_MESSAGES["markdownTable.copyMarkdown"]!).disabled).toBe(
    false,
  );

  view.rerender(
    <Providers platform={view.platform}>
      <MarkdownDocument
        theme="dark"
        headingLevelOffset={2}
        showExportActions={false}
        onOpenExternalUrl={open}
        codePreviewSettings={{ ...DEFAULT_CODE_PREVIEW_SETTINGS, wrapLongLines: true }}
      >
        {source}
      </MarkdownDocument>
    </Providers>,
  );
  expect(
    view.container.querySelector("[data-markdown-document]")?.getAttribute("data-color-mode"),
  ).toBe("dark");
  expect(view.container.querySelector("h1")).toBeNull();
  expect(view.container.querySelector("h3")?.textContent?.trim()).toBe("Guide");
  expect(view.container.querySelector("h6")?.textContent?.trim()).toBe("Limits");
  const link = view.container.querySelector<HTMLAnchorElement>(
    'a[href="https://docs.example/spec"]',
  )!;
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  act(() => {
    link.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);
  expect(open.mock.calls).toEqual([["https://docs.example/spec"]]);
  const code = view.container.querySelector<HTMLElement>('[data-language="text"]')!;
  await vi.waitFor(() => {
    const body = code.querySelector("diffs-container")?.shadowRoot?.querySelector("pre");
    expect(body?.textContent).toContain("line one");
    expect(body?.textContent).toContain("line two");
  });
  expect(
    buttonByLabel(code, UI_MESSAGES["codeBlock.wrapLines"]!).getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    Array.from(view.container.querySelectorAll("button"), (b) => b.getAttribute("aria-label")),
  ).not.toContain(UI_MESSAGES["markdownTable.copyMarkdown"]);
  click(buttonByLabel(view.container, UI_MESSAGES["markdownTable.openPreview"]!));
  await flushAsync();
  expect(document.querySelector('[role="dialog"] table')?.textContent).toBe("StageReady");
});

it("静态阅读器保留图文混排、两图画廊和工作区图片，只有代码 pre 进入代码块", async () => {
  const readMediaPreview = vi.fn(async () => ({
    mediaType: "image/png",
    dataBase64: "iVBORw0KGgo=",
  }));
  const services = { fileService: { readMediaPreview } } as unknown as IServiceAccessor;
  const text = [
    "Overview: ![Local](./assets/layout.png)",
    "![One](https://img.example/one.png)",
    "![Two](http://img.example/two.png)",
    "<pre>unformatted fixture</pre>",
    "<pre>before <code>inline</code>  after</pre>",
    "    retained output",
    "A total of $x^2$ records.",
  ].join("\n\n");
  const { container } = renderWithProviders(
    <MarkdownDocument allowSanitizedHtml workspacePath="F:/project">
      {text}
    </MarkdownDocument>,
    { services },
  );
  expect(
    container.querySelector('[role="status"][title]')?.getAttribute("title")?.replaceAll("\\", "/"),
  ).toBe("F:/project/assets/layout.png");
  await flushAsync();
  expect(readMediaPreview.mock.calls).toEqual<unknown>([
    [{ path: expect.stringMatching(/assets[/\\]layout\.png$/) }],
  ]);
  const local = container.querySelector<HTMLImageElement>('img[alt="Local"]')!;
  expect(local.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
  expect(local.closest("p")).toBeNull();
  expect(local.closest("[data-markdown-image-gallery]")).toBeNull();
  expect(container.textContent).toContain("Overview:");
  expect(
    Array.from(container.querySelectorAll("[data-markdown-image-gallery] img"), (img) =>
      img.getAttribute("alt"),
    ),
  ).toEqual(["One", "Two"]);
  expect(Array.from(container.querySelectorAll("pre"), (pre) => pre.textContent)).toEqual(
    expect.arrayContaining(["unformatted fixture", "before inline  after"]),
  );
  await vi.waitFor(() => {
    const code = container
      .querySelector('[data-language="text"] diffs-container')
      ?.shadowRoot?.querySelector("pre");
    expect(code?.textContent).toContain("retained output");
  });
  expect(container.querySelector(".katex")).not.toBeNull();
});

it("从文档表格复制的 Markdown 可作为粘贴内容重开，保留单元格语义和反引号边界", async () => {
  const source = [
    "| Label | Token | Notes |",
    "| :--- | ---: | --- |",
    "| <a>ticket</a> | `` `lead `` | <strong></strong>**resolved** |",
  ].join("\n");
  const { container, platform } = renderWithProviders(
    <MarkdownDocument allowSanitizedHtml>{source}</MarkdownDocument>,
  );
  click(buttonByLabel(container, UI_MESSAGES["markdownTable.copyMarkdown"]!));
  await flushAsync();
  expect(platform.writeClipboardText.mock.calls).toEqual([
    ["| Label | Token | Notes |\n| :--- | ---: | --- |\n| ticket | `` `lead `` | **resolved** |"],
  ]);
  const pasted = platform.writeClipboardText.mock.calls[0]![0];
  const otherReader = renderWithProviders(<MarkdownDocument>{pasted}</MarkdownDocument>);
  expect(otherReader.container.querySelector("td a")).toBeNull();
  expect(otherReader.container.querySelector("td code")?.textContent).toBe("`lead");
  expect(otherReader.container.querySelector("td strong")?.textContent).toBe("resolved");
});
