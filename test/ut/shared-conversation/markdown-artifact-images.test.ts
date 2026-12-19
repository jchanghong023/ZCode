import { describe, expect, it } from "vitest";
import {
  decodeMarkdownArtifactImageSource,
  extractMarkdownArtifactImageRefs,
  rewriteMarkdownArtifactImageSources,
} from "../../../packages/shared/src/markdown-artifact-images.js";

describe("extractMarkdownArtifactImageRefs", () => {
  it("collects distinct artifact image refs in document order", () => {
    const markdown =
      "![one](zcode-artifact://shots/a.png) between ![two](zcode-artifact://shots/b.png) ![again](zcode-artifact://shots/a.png)";
    expect(extractMarkdownArtifactImageRefs(markdown)).toEqual([
      "zcode-artifact://shots/a.png",
      "zcode-artifact://shots/b.png",
    ]);
  });

  it("ignores ordinary images and artifact URLs outside image syntax", () => {
    const markdown =
      "![web](https://example.test/a.png) [link](zcode-artifact://shots/link.png) plain zcode-artifact://shots/text.png";
    expect(extractMarkdownArtifactImageRefs(markdown)).toEqual([]);
  });

  it("finds images nested in blockquotes and lists", () => {
    const markdown =
      "> ![quoted](zcode-artifact://shots/q.png)\n\n- ![listed](zcode-artifact://shots/l.png)";
    expect(extractMarkdownArtifactImageRefs(markdown)).toEqual([
      "zcode-artifact://shots/q.png",
      "zcode-artifact://shots/l.png",
    ]);
  });

  it("keeps query strings that are part of the ref", () => {
    expect(
      extractMarkdownArtifactImageRefs("![a](zcode-artifact://shots/a.png?v=2&size=large)"),
    ).toEqual(["zcode-artifact://shots/a.png?v=2&size=large"]);
  });
});

describe("rewriteMarkdownArtifactImageSources", () => {
  it("rewrites every artifact image while preserving surrounding prose byte-for-byte", () => {
    const markdown =
      'before ![a](zcode-artifact://x/1.png) middle ![b](zcode-artifact://x/2.png "T") after';
    expect(rewriteMarkdownArtifactImageSources(markdown)).toBe(
      "before ![a](/__zcode_artifact_image__/zcode-artifact%3A%2F%2Fx%2F1.png) middle " +
        '![b](/__zcode_artifact_image__/zcode-artifact%3A%2F%2Fx%2F2.png "T") after',
    );
  });

  it("rewrites duplicate refs at every occurrence, unlike extraction", () => {
    const markdown = "![a](zcode-artifact://x/1.png) ![b](zcode-artifact://x/1.png)";
    const rewritten = rewriteMarkdownArtifactImageSources(markdown);
    expect(rewritten.match(/__zcode_artifact_image__/gu)).toHaveLength(2);
    expect(extractMarkdownArtifactImageRefs(markdown)).toHaveLength(1);
  });

  it("returns the input unchanged when there is nothing to rewrite", () => {
    const markdown = "plain ![web](https://example.test/a.png) text";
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
  it("round-trips refs produced by the rewriter", () => {
    const source = "/__zcode_artifact_image__/zcode-artifact%3A%2F%2Fx%2F1.png%3Fv%3D2";
    expect(decodeMarkdownArtifactImageSource(source)).toBe("zcode-artifact://x/1.png?v=2");
    const rewritten = rewriteMarkdownArtifactImageSources("![a](zcode-artifact://x/1.png)");
    const match = /\/__zcode_artifact_image__\/[^\s)]+/u.exec(rewritten);
    expect(match).not.toBeNull();
    expect(decodeMarkdownArtifactImageSource(match![0]!)).toBe("zcode-artifact://x/1.png");
  });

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
