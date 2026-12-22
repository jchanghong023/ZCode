// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "bun:test";
import * as highlighting from "@/lib/shikiHighlighter.js";
import { render } from "../support/render.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import {
  getLightweightDiffLineParts,
  LightweightDiffPreview,
} from "@/components/ui/lightweight-diff-preview.js";
import {
  buildHighlightedLightweightDiffCode,
  getHighlightedLightweightDiffLine,
  HighlightedLightweightDiffPreview,
} from "@/components/ui/highlighted-lightweight-diff-preview.js";

const settings = { fontSizePx: 13, showLineNumbers: true, wrapLongLines: false };

function wrap(node: React.ReactNode) {
  return <ZCodeIntlProvider>{node}</ZCodeIntlProvider>;
}

describe("getLightweightDiffLineParts", () => {
  it.each([
    ["+新增行", "added", "+", "新增行"],
    ["-删除行", "removed", "-", "删除行"],
    [" 上下文", "context", " ", "上下文"],
    ["普通行", "context", "", "普通行"],
    ["", "context", "", ""],
    ["+", "added", "+", ""],
    ["++双加号", "added", "+", "+双加号"],
    ["--双减号", "removed", "-", "-双减号"],
    ["  双空格上下文", "context", " ", " 双空格上下文"],
  ] as const)("parses %j as %s kind marker=%j content=%j", (line, kind, marker, content) => {
    const parts = getLightweightDiffLineParts(line);
    expect(parts.kind).toBe(kind);
    expect(parts.marker).toBe(marker);
    expect(parts.content).toBe(content);
    expect(parts.raw).toBe(line);
  });
});

describe("LightweightDiffPreview", () => {
  it("renders added/removed/context with correct file line numbers per kind", () => {
    const { container } = render(
      wrap(
        <LightweightDiffPreview
          codePreviewSettings={settings}
          lines={[" 上下文行", "-删除行", "+新增行", "-另一删除"]}
          lineNumbers={[
            { oldLineNumber: 10, newLineNumber: 10 },
            { oldLineNumber: 11, newLineNumber: null },
            { oldLineNumber: null, newLineNumber: 11 },
            { oldLineNumber: 12, newLineNumber: null },
          ]}
        />,
      ),
    );
    const rows = [...container.querySelectorAll<HTMLElement>("[data-diff-line-kind]")];
    expect(rows.map((r) => r.dataset.diffLineKind)).toEqual([
      "context",
      "removed",
      "added",
      "removed",
    ]);
    expect(rows[1]?.getAttribute("data-diff-old-line")).toBe("11");
    expect(rows[1]?.hasAttribute("data-diff-new-line")).toBe(false);
    expect(rows[2]?.getAttribute("data-diff-new-line")).toBe("11");
    expect(rows[2]?.hasAttribute("data-diff-old-line")).toBe(false);
    expect(container.textContent).toContain("上下文行");
    expect(container.textContent).toContain("删除行");
    expect(container.textContent).toContain("新增行");
    // sr-only added/removed labels for screen readers (zh-CN dictionary)
    expect(container.textContent).toContain("新增行");
    expect(container.querySelectorAll(".sr-only").length).toBeGreaterThanOrEqual(2);
  });

  it("does not display protocol marker as content", () => {
    const { container } = render(
      wrap(
        <LightweightDiffPreview
          codePreviewSettings={settings}
          lines={["+hello", "-world", " ctx"]}
        />,
      ),
    );
    const codes = [...container.querySelectorAll("code")].map((c) => c.textContent);
    // code text includes sr-only label + content; content after label must not start with marker
    expect(codes[0]).toContain("hello");
    expect(codes[0]).not.toContain("+hello");
    expect(codes[1]).not.toContain("-world");
    expect(codes[2]).not.toContain(" ctx");
  });

  it("showLineNumbers=false hides gutter entirely", () => {
    const { container } = render(
      wrap(
        <LightweightDiffPreview
          codePreviewSettings={{ ...settings, showLineNumbers: false }}
          lines={["+x"]}
          lineNumbers={[{ oldLineNumber: null, newLineNumber: 1 }]}
        />,
      ),
    );
    expect(container.querySelector("[data-diff-line-gutter]")).toBeNull();
    expect(container.textContent).toContain("x");
  });

  it("missing lineNumbers array renders empty gutter cells without inventing numbers", () => {
    const { container } = render(
      wrap(<LightweightDiffPreview codePreviewSettings={settings} lines={[" 上下文", "+新增"]} />),
    );
    const gutters = [...container.querySelectorAll("[data-diff-line-gutter]")];
    expect(gutters).toHaveLength(2);
    for (const g of gutters) {
      expect(g.textContent?.trim()).toBe("");
    }
    expect(
      container.querySelector("[data-diff-line-kind]")?.getAttribute("data-diff-old-line"),
    ).toBeNull();
  });

  it("partial lineNumbers (shorter than lines) leaves trailing rows without numbers", () => {
    const { container } = render(
      wrap(
        <LightweightDiffPreview
          codePreviewSettings={settings}
          lines={[" 第一", " 第二"]}
          lineNumbers={[{ oldLineNumber: 1, newLineNumber: 1 }]}
        />,
      ),
    );
    const rows = [...container.querySelectorAll<HTMLElement>("[data-diff-line-kind]")];
    expect(rows[0]?.getAttribute("data-diff-old-line")).toBe("1");
    expect(rows[1]?.hasAttribute("data-diff-old-line")).toBe(false);
  });

  it("truncated marker renders omitted-count message and no line number/kind", () => {
    const { container } = render(
      wrap(
        <LightweightDiffPreview
          codePreviewSettings={settings}
          lines={[" 上下文", "\\ __ZCODE_DIFF_TRUNCATED__:42", "+尾行"]}
        />,
      ),
    );
    expect(container.textContent).toContain("42");
    expect(container.textContent).toContain("省略");
    // marker row is not a diff line row
    expect(container.querySelectorAll("[data-diff-line-kind]")).toHaveLength(2);
  });

  it("no-newline marker renders notice without line number and is not treated as content", () => {
    const { container } = render(
      wrap(
        <LightweightDiffPreview
          codePreviewSettings={settings}
          lines={["+最后一行", "\\ No newline at end of file"]}
        />,
      ),
    );
    expect(container.textContent).toContain("无换行");
    expect(container.textContent).not.toContain("No newline");
    expect(container.querySelectorAll("[data-diff-line-kind]")).toHaveLength(1);
  });

  it("wrapLongLines toggles whitespace classes; fontSizePx applied", () => {
    const { container, rerender } = render(
      wrap(<LightweightDiffPreview codePreviewSettings={settings} lines={["+长长长长行"]} />),
    );
    const code = container.querySelector("code")!;
    expect(code.className).toContain("whitespace-pre");
    expect(code.className).not.toContain("whitespace-pre-wrap");
    const scroller = container.querySelector(
      "[data-lightweight-diff-scroll-content]",
    ) as HTMLElement;
    expect(scroller.style.fontSize).toBe("13px");
    rerender(
      wrap(
        <LightweightDiffPreview
          codePreviewSettings={{ fontSizePx: 16, showLineNumbers: true, wrapLongLines: true }}
          lines={["+长长长长行"]}
        />,
      ),
    );
    expect(container.querySelector("code")?.className).toContain("whitespace-pre-wrap");
    expect(
      (container.querySelector("[data-lightweight-diff-scroll-content]") as HTMLElement).style
        .fontSize,
    ).toBe("16px");
  });

  it("custom renderLineContent receives parts+index and overrides display", () => {
    const seen: string[] = [];
    const { container } = render(
      wrap(
        <LightweightDiffPreview
          codePreviewSettings={settings}
          lines={["+甲", "-乙"]}
          renderLineContent={(line, index) => {
            seen.push(`${index}:${line.kind}:${line.content}`);
            return `自定义-${line.content}`;
          }}
        />,
      ),
    );
    expect(seen).toEqual(["0:added:甲", "1:removed:乙"]);
    expect(container.textContent).toContain("自定义-甲");
    expect(container.textContent).toContain("自定义-乙");
  });

  it("empty lines renders empty preview without rows; empty content line renders single space code", () => {
    const a = render(wrap(<LightweightDiffPreview codePreviewSettings={settings} lines={[]} />));
    expect(a.container.querySelectorAll("[data-diff-line-kind]")).toHaveLength(0);
    a.unmount();
    const b = render(
      wrap(<LightweightDiffPreview codePreviewSettings={settings} lines={["", "+"]} />),
    );
    const codes = [...b.container.querySelectorAll("code")];
    expect(codes).toHaveLength(2);
    expect(codes[0]?.textContent).toBe(" ");
  });
});

describe("HighlightedLightweightDiffPreview helpers", () => {
  it("getHighlightedLightweightDiffLine strips marker, keeps marker separate", () => {
    expect(getHighlightedLightweightDiffLine("+新增")).toEqual({ code: "新增", marker: "+" });
    expect(getHighlightedLightweightDiffLine("-删除")).toEqual({ code: "删除", marker: "-" });
    expect(getHighlightedLightweightDiffLine(" 上下文")).toEqual({ code: "上下文", marker: " " });
    expect(getHighlightedLightweightDiffLine("裸行")).toEqual({ code: "裸行", marker: "" });
    expect(getHighlightedLightweightDiffLine("")).toEqual({ code: "", marker: "" });
  });

  it("buildHighlightedLightweightDiffCode joins stripped contents with newline", () => {
    expect(buildHighlightedLightweightDiffCode(["+a", "-b", " c", "d"])).toBe("a\nb\nc\nd");
    expect(buildHighlightedLightweightDiffCode([])).toBe("");
    expect(buildHighlightedLightweightDiffCode(["+only"])).toBe("only");
  });

  it("component renders lines with language/theme data attrs (highlight may stay plain for text)", () => {
    const { container } = render(
      wrap(
        <HighlightedLightweightDiffPreview
          codePreviewSettings={settings}
          language="text"
          theme="github-light"
          lines={["+新增代码", "-旧代码"]}
        />,
      ),
    );
    const root = container.querySelector("[data-lightweight-diff-preview]")!;
    expect(root.getAttribute("data-lightweight-diff-highlight-language")).toBe("text");
    expect(root.getAttribute("data-lightweight-diff-highlight-theme")).toBe("github-light");
    expect(container.textContent).toContain("新增代码");
    expect(container.textContent).toContain("旧代码");
  });

  it("shows the new diff immediately and ignores a late highlight for the previous file", () => {
    const highlighter = vi.spyOn(highlighting, "highlightCode").mockReturnValue(null);
    const preview = (file: string, code: string) =>
      wrap(
        <HighlightedLightweightDiffPreview
          codePreviewSettings={settings}
          language="typescript"
          theme="github-dark"
          path={file}
          lines={[`+${code}`]}
        />,
      );
    try {
      const { container, rerender } = render(preview("a.ts", "const a = 1;"));
      const first = highlighter.mock.calls[0]![3]!;
      rerender(preview("b.ts", "const b = 2;"));
      const second = highlighter.mock.calls[1]![3]!;
      const diff = container.querySelector("[data-lightweight-diff-preview]")!;
      expect(diff.querySelector("code")?.textContent).toContain("const b = 2;");
      expect(diff.getAttribute("data-lightweight-diff-highlighted")).toBe("false");
      act(() => second(highlighting.createRawCodeTokens("const b = 2;")));
      expect(diff.getAttribute("data-lightweight-diff-highlighted")).toBe("true");
      act(() => first(highlighting.createRawCodeTokens("const a = 1;")));
      expect(diff.querySelector("code")?.textContent).toContain("const b = 2;");
      expect(diff.textContent).not.toContain("const a = 1;");
    } finally {
      highlighter.mockRestore();
    }
  });

  it("oversized code (>120k chars) still renders plain lines without hanging", () => {
    const long = "+" + "x".repeat(200_000);
    const { container } = render(
      wrap(
        <HighlightedLightweightDiffPreview
          codePreviewSettings={settings}
          language="typescript"
          theme="github-light"
          lines={[long]}
        />,
      ),
    );
    expect(
      container
        .querySelector("[data-lightweight-diff-preview]")
        ?.getAttribute("data-lightweight-diff-highlighted"),
    ).toBe("false");
    expect(container.textContent).toContain("x".repeat(100));
  });
});
