// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import {
  CodeCommentAnnotation,
  CodeViewer,
  codeViewerMarkedLinesCss,
  findCodeViewerCommentElement,
  findCodeViewerLineElement,
  formatCodeCommentCancelShortcutLabel,
  formatCodeCommentSubmitShortcutLabel,
  isCodeCommentCancelShortcut,
  isCodeCommentSubmitShortcut,
  resolveCodeViewerColorScheme,
} from "@/components/ui/code-viewer.js";
import type { CodeCommentLabels } from "@/components/ui/code-viewer.js";

const labels: CodeCommentLabels = {
  addComment: "添加评论",
  addCommentTooltip: "点击或拖拽添加评论",
  commentPlaceholder: "写评论…",
  submitComment: "提交评论",
  cancelComment: "取消",
  deleteComment: "删除评论",
  commentLine: "第 {line} 行",
  commentRange: "第 {startLine}-{endLine} 行",
};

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

function click(el: Element | null | undefined) {
  if (!el) throw new Error("missing click target");
  act(() => {
    (el as HTMLElement).click();
  });
}

describe("resolveCodeViewerColorScheme", () => {
  it("no theme follows document dark class", () => {
    document.documentElement.classList.remove("dark");
    expect(resolveCodeViewerColorScheme(undefined)).toBe("light");
    document.documentElement.classList.add("dark");
    expect(resolveCodeViewerColorScheme(undefined)).toBe("dark");
    document.documentElement.classList.remove("dark");
  });

  it("explicit bundled themes map via isDarkCodePreviewTheme", () => {
    expect(resolveCodeViewerColorScheme("github-dark")).toBe("dark");
    expect(resolveCodeViewerColorScheme("github-light")).toBe("light");
    // Only github-dark is in the explicit dark list; other bundled names resolve light.
    expect(resolveCodeViewerColorScheme("vitesse-dark")).toBe("light");
    expect(resolveCodeViewerColorScheme("vitesse-light")).toBe("light");
    // unknown theme strings fall through to light branch of helper
    expect(resolveCodeViewerColorScheme("nonexistent-theme" as never)).toBe("light");
  });
});

describe("codeViewerMarkedLinesCss", () => {
  it("empty/undefined/invalid-only gives empty string", () => {
    expect(codeViewerMarkedLinesCss(undefined)).toBe("");
    expect(codeViewerMarkedLinesCss([])).toBe("");
    expect(codeViewerMarkedLinesCss([0])).toBe("");
    expect(codeViewerMarkedLinesCss([-1, 0])).toBe("");
    expect(codeViewerMarkedLinesCss([1.5, Number.NaN])).toBe("");
  });

  it("dedupes, keeps order, filters non-integers, colors warning", () => {
    const css = codeViewerMarkedLinesCss([3, 1, 3, 0, 2.5, 7, -4]);
    expect(css).toBe(
      '[data-column-number="3"],[data-column-number="1"],[data-column-number="7"]{color:var(--color-warning);}',
    );
  });

  it("single line selector", () => {
    expect(codeViewerMarkedLinesCss([12])).toBe(
      '[data-column-number="12"]{color:var(--color-warning);}',
    );
  });
});

describe("comment shortcuts", () => {
  const apple = { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh)" };
  const windows = { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0)" };

  it("Apple platform requires meta+Enter, Windows requires ctrl+Enter", () => {
    expect(
      isCodeCommentSubmitShortcut({ key: "Enter", ctrlKey: true, metaKey: false }, apple),
    ).toBe(false);
    expect(
      isCodeCommentSubmitShortcut({ key: "Enter", ctrlKey: false, metaKey: true }, apple),
    ).toBe(true);
    expect(
      isCodeCommentSubmitShortcut({ key: "Enter", ctrlKey: true, metaKey: false }, windows),
    ).toBe(true);
    expect(
      isCodeCommentSubmitShortcut({ key: "Enter", ctrlKey: false, metaKey: true }, windows),
    ).toBe(false);
  });

  it("non-Enter keys never submit; key case sensitive", () => {
    expect(isCodeCommentSubmitShortcut({ key: "a", ctrlKey: true, metaKey: true }, windows)).toBe(
      false,
    );
    expect(
      isCodeCommentSubmitShortcut({ key: "enter", ctrlKey: true, metaKey: false }, windows),
    ).toBe(false);
    expect(
      isCodeCommentSubmitShortcut({ key: "Enter", ctrlKey: false, metaKey: false }, windows),
    ).toBe(false);
  });

  it("cancel only on Escape; labels formatting", () => {
    expect(isCodeCommentCancelShortcut({ key: "Escape" })).toBe(true);
    expect(isCodeCommentCancelShortcut({ key: "Esc" })).toBe(false);
    expect(isCodeCommentCancelShortcut({ key: "Enter" })).toBe(false);
    expect(formatCodeCommentCancelShortcutLabel()).toBe("Esc");
    expect(formatCodeCommentSubmitShortcutLabel(apple)).toContain("⌘");
    expect(formatCodeCommentSubmitShortcutLabel(windows)).toContain("Ctrl");
  });
});

describe("findCodeViewerLineElement / findCodeViewerCommentElement", () => {
  it("finds direct children by data-line and data-code-comment-id", () => {
    const host = document.createElement("div");
    host.innerHTML = `<div data-line="5">行五</div><div data-code-comment-id="c1">评论一</div><div data-code-comment-id="c2">评论二</div>`;
    document.body.appendChild(host);
    expect(findCodeViewerLineElement(host, 5)?.textContent).toBe("行五");
    expect(findCodeViewerLineElement(host, 6)).toBeNull();
    expect(findCodeViewerCommentElement(host, "c2")?.textContent).toBe("评论二");
    expect(findCodeViewerCommentElement(host, "missing")).toBeNull();
    host.remove();
  });

  it("searches into shadow roots for lines and comments", () => {
    const host = document.createElement("div");
    const shadowHost = document.createElement("div");
    const shadow = shadowHost.attachShadow({ mode: "open" });
    shadow.innerHTML = `<span data-line="9">影子行</span><span data-code-comment-id="sc1">影子评论</span>`;
    host.appendChild(shadowHost);
    document.body.appendChild(host);
    expect(findCodeViewerLineElement(host, 9)?.textContent).toBe("影子行");
    expect(findCodeViewerCommentElement(host, "sc1")?.textContent).toBe("影子评论");
    host.remove();
  });

  it("nested shadow roots are searched recursively", () => {
    const outer = document.createElement("div");
    const midHost = document.createElement("div");
    const midShadow = midHost.attachShadow({ mode: "open" });
    const innerHost = document.createElement("div");
    const innerShadow = innerHost.attachShadow({ mode: "open" });
    innerShadow.innerHTML = `<span data-line="42">深层行</span>`;
    midShadow.appendChild(innerHost);
    outer.appendChild(midHost);
    document.body.appendChild(outer);
    expect(findCodeViewerLineElement(outer, 42)?.textContent).toBe("深层行");
    outer.remove();
  });
});

describe("CodeCommentAnnotation", () => {
  it("single line shows line label, body, and delete fires with id", () => {
    const onDelete = vi.fn();
    const { container } = render(
      <CodeCommentAnnotation
        comment={{
          id: "c1",
          comment: "这里有问题",
          startLine: 3,
          endLine: 3,
          sourceTitle: "源文件",
          selectedText: "选中文本",
        }}
        labels={labels}
        onDelete={onDelete}
      />,
    );
    expect(container.textContent).toContain("第 3 行");
    expect(container.textContent).toContain("这里有问题");
    expect(container.querySelector('[data-code-comment-id="c1"]')).not.toBeNull();
    const del = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("删除评论"),
    )!;
    click(del);
    expect(onDelete).toHaveBeenCalledWith("c1");
  });

  it("multi-line and reversed ranges normalize to start-end label", () => {
    const { container, rerender } = render(
      <CodeCommentAnnotation
        comment={{
          id: "c2",
          comment: "跨行",
          startLine: 2,
          endLine: 5,
          sourceTitle: "源文件",
          selectedText: "选中文本",
        }}
        labels={labels}
      />,
    );
    expect(container.textContent).toContain("第 2-5 行");
    rerender(
      <CodeCommentAnnotation
        comment={{
          id: "c2",
          comment: "跨行",
          startLine: 5,
          endLine: 2,
          sourceTitle: "源文件",
          selectedText: "选中文本",
        }}
        labels={labels}
      />,
    );
    expect(container.textContent).toContain("第 2-5 行");
  });

  it("showRange=false hides range; whitespace-only comment hides body; no onDelete hides delete", () => {
    const { container } = render(
      <CodeCommentAnnotation
        comment={{
          id: "c3",
          comment: "   \n  ",
          startLine: 1,
          endLine: 1,
          sourceTitle: "源文件",
          selectedText: "选中文本",
        }}
        labels={labels}
        showRange={false}
      />,
    );
    expect(container.textContent).not.toContain("第 1 行");
    expect(container.querySelector("button")).toBeNull();
    // body trimmed empty -> no body div with text
    expect(container.textContent.trim()).toBe("");
  });

  it("multiline comment body preserved verbatim", () => {
    const { container } = render(
      <CodeCommentAnnotation
        comment={{
          id: "c4",
          comment: "第一行\n第二行",
          startLine: 1,
          endLine: 2,
          sourceTitle: "源文件",
          selectedText: "选中文本",
        }}
        labels={labels}
      />,
    );
    expect(container.textContent).toContain("第一行\n第二行");
  });
});

describe("CodeViewer", () => {
  it("changing to an empty file removes the previous review and stale line warning", () => {
    document.documentElement.classList.remove("dark");
    const { container, rerender } = render(
      <CodeViewer
        code={"const a = 1;\nconst b = 2;"}
        language="typescript"
        className="cv-x"
        topComment={{
          id: "top1",
          comment: "顶部评论",
          startLine: 1,
          endLine: 1,
          sourceTitle: "源文件",
          selectedText: "选中文本",
        }}
        topCommentNotice="目标行已变更"
        fontSizePx={14}
      />,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.dataset.language).toBe("typescript");
    expect(root.className).toContain("cv-x");
    expect(container.textContent).toContain("顶部评论");
    expect(container.textContent).toContain("目标行已变更");
    expect(container.querySelector("[data-code-review-target-warning]")?.textContent).toContain(
      "目标行已变更",
    );
    expect(root.style.colorScheme).toBe("light");
    rerender(<CodeViewer code="" language="text" />);
    expect(container.firstElementChild?.getAttribute("data-language")).toBe("text");
    expect(container.textContent).not.toContain("顶部评论");
    expect(container.querySelector("[data-code-review-target-warning]")).toBeNull();
  });

  it("dark theme prop flips colorScheme; topCommentShowRange=false hides range label", () => {
    const { container } = render(
      <CodeViewer
        code="x = 1"
        language="python"
        theme="github-dark"
        topComment={{
          id: "t2",
          comment: "深色评论",
          startLine: 4,
          endLine: 6,
          sourceTitle: "源文件",
          selectedText: "选中文本",
        }}
        topCommentShowRange={false}
      />,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.style.colorScheme).toBe("dark");
    expect(container.textContent).toContain("深色评论");
    expect(container.textContent).not.toContain("Lines 4-6");
    expect(container.textContent).not.toContain("第 4-6 行");
  });
});
