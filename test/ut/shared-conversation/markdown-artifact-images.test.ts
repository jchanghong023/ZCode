import { describe, expect, it } from "bun:test";
import {
  decodeMarkdownArtifactImageSource,
  extractMarkdownArtifactImageRefs,
  rewriteMarkdownArtifactImageSources,
} from "@zcode/shared";

describe("Markdown artifact images", () => {
  it("collects refs once in document order but rewrites every occurrence without changing prose", () => {
    const firstRef = "zcode-artifact://shots/a.png?v=2&size=large";
    const secondRef = "zcode-artifact://shots/b.png";
    const firstSource =
      "/__zcode_artifact_image__/zcode-artifact%3A%2F%2Fshots%2Fa.png%3Fv%3D2%26size%3Dlarge";
    const secondSource = "/__zcode_artifact_image__/zcode-artifact%3A%2F%2Fshots%2Fb.png";
    const markdown = `> before ![quoted](${firstRef}) after\n\n- ![listed](${secondRef} "T") ![again](${firstRef})`;

    expect(extractMarkdownArtifactImageRefs(markdown)).toEqual([firstRef, secondRef]);
    expect(rewriteMarkdownArtifactImageSources(markdown)).toBe(
      `> before ![quoted](${firstSource}) after\n\n- ![listed](${secondSource} "T") ![again](${firstSource})`,
    );
    expect(decodeMarkdownArtifactImageSource(firstSource)).toBe(firstRef);
  });

  it("extracts and rewrites image syntax only, not code, escapes, links or plain URLs", () => {
    const examples = [
      "`![行内](zcode-artifact://sample/inline.png)`",
      "",
      "多行 `` 保留 ` ![跨行](zcode-artifact://sample/multiline.png)",
      "直到匹配分隔符 ``",
      "",
      "> ```text",
      "> ![引用块中的围栏](zcode-artifact://sample/fenced.png)",
      "> ```",
      "",
      "    ![缩进代码块](zcode-artifact://sample/indented.png)",
      "",
      "\\![转义](zcode-artifact://sample/escaped.png)",
      "[普通链接](zcode-artifact://sample/link.png)",
      "普通文本 zcode-artifact://sample/text.png",
      "![普通图片](https://example.test/image.png)",
      "",
      "未闭合的 ``` 后面仍有图片：",
    ].join("\n");
    const markdown = `${examples} ![zcode-artifact://sample/photo.png](<zcode-artifact://sample/photo.png> "标题")`;

    expect(extractMarkdownArtifactImageRefs(markdown)).toEqual([
      "zcode-artifact://sample/photo.png",
    ]);
    expect(rewriteMarkdownArtifactImageSources(markdown)).toBe(
      `${examples} ![zcode-artifact://sample/photo.png](</__zcode_artifact_image__/zcode-artifact%3A%2F%2Fsample%2Fphoto.png> "标题")`,
    );
  });

  it("returns the input unchanged when there is nothing to rewrite", () => {
    const markdown =
      "plain ![web](https://example.test/a.png) [link](zcode-artifact://shots/link.png)";
    expect(extractMarkdownArtifactImageRefs(markdown)).toEqual([]);
    expect(rewriteMarkdownArtifactImageSources(markdown)).toBe(markdown);
    expect(rewriteMarkdownArtifactImageSources("")).toBe("");
  });

  it("preserves single-quoted and parenthesised titles around the rewritten source", () => {
    expect(rewriteMarkdownArtifactImageSources("![a](zcode-artifact://x/1.png 'one')")).toBe(
      "![a](/__zcode_artifact_image__/zcode-artifact%3A%2F%2Fx%2F1.png 'one')",
    );
    expect(rewriteMarkdownArtifactImageSources("![a](zcode-artifact://x/1.png (one))")).toBe(
      "![a](/__zcode_artifact_image__/zcode-artifact%3A%2F%2Fx%2F1.png (one))",
    );
  });
});

describe("decodeMarkdownArtifactImageSource", () => {
  it("rejects sources without the render prefix or with a non-artifact payload", () => {
    expect(decodeMarkdownArtifactImageSource("zcode-artifact://x/1.png")).toBeNull();
    expect(decodeMarkdownArtifactImageSource("/other/route")).toBeNull();
    expect(decodeMarkdownArtifactImageSource("")).toBeNull();
    const foreign = `/__zcode_artifact_image__/${encodeURIComponent("https://example.test/a.png")}`;
    expect(decodeMarkdownArtifactImageSource(foreign)).toBeNull();
    expect(decodeMarkdownArtifactImageSource("/__zcode_artifact_image__/")).toBeNull();
  });

  it("returns null instead of throwing on malformed percent encoding", () => {
    expect(decodeMarkdownArtifactImageSource("/__zcode_artifact_image__/%E0%A4%A")).toBeNull();
    expect(decodeMarkdownArtifactImageSource("/__zcode_artifact_image__/%zz")).toBeNull();
  });
});
