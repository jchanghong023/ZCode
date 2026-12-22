import { describe, expect, it } from "bun:test";
import {
  ASSISTANT_PREVIEW_CARD_CANDIDATE_LIMIT,
  buildAssistantPreviewCardsFromReferences,
  extractAssistantFileReferences,
} from "../../../packages/ui/src/lib/assistantPreviewCards.js";
import { resolveMarkdownFileLink } from "../../../packages/ui/src/lib/markdownFileLink.js";
import { createZCodeFileCitationRemarkPlugin } from "../../../packages/ui/src/lib/zcodeFileCitationRemarkPlugin.js";

const workspace = "/workspace";

function projectCitationParagraph(value: string) {
  const paragraph = { type: "paragraph", children: [{ type: "text", value }] };
  const plugin = createZCodeFileCitationRemarkPlugin(workspace) as unknown as () => (
    tree: unknown,
  ) => void;
  plugin()({ type: "root", children: [paragraph] });
  return paragraph.children;
}

describe("assistant file targets", () => {
  it("rejects encoded parent segments in root-relative hardened links while keeping contained links navigable", () => {
    expect(resolveMarkdownFileLink(workspace, "/reports/%2e%2e/%2e%2e/private.pdf:12")).toBeNull();
    expect(resolveMarkdownFileLink(workspace, "/reports/%2e%2e/public.pdf:12")).toEqual({
      path: "/workspace/public.pdf",
      lineNumber: 12,
      columnNumber: null,
    });
  });

  it("preserves the remote share and line number in a file URL", () => {
    expect(
      resolveMarkdownFileLink(workspace, "file://fileserver/shared/quarter%20one.pdf#L2"),
    ).toEqual({
      path: "//fileserver/shared/quarter one.pdf",
      lineNumber: 2,
      columnNumber: null,
    });
  });

  it.each([
    [
      workspace,
      "file:///external/reports/quarter%20one.pdf:12:3",
      "/external/reports/quarter one.pdf",
    ],
    [
      String.raw`C:\workspace`,
      "file:///C:/reports/quarter%20one.pdf:12:3",
      "C:/reports/quarter one.pdf",
    ],
  ])("keeps a local file URL absolute even when it points outside %s", (root, url, path) => {
    expect(resolveMarkdownFileLink(root, url)).toEqual({
      path,
      lineNumber: 12,
      columnNumber: 3,
    });
  });

  it("accepts a hardened drive-letter link in a UNC workspace without prefixing the share", () => {
    expect(
      resolveMarkdownFileLink(String.raw`\\fileserver\shared`, "/C:/docs/quarter%20one.pdf#L2"),
    ).toEqual({ path: "C:/docs/quarter one.pdf", lineNumber: 2, columnNumber: null });
  });

  it("keeps escaping citations literal, even next to a valid citation", () => {
    const blocked = '::zcode-file-citation{path="./docs/../../private.pdf"}';
    const valid = '::zcode-file-citation{path="./docs/public.pdf"}';
    expect(projectCitationParagraph(blocked)).toEqual([{ type: "text", value: blocked }]);
    const link = {
      type: "link",
      url: "./docs/public.pdf",
      children: [{ type: "text", value: "public.pdf" }],
    };
    expect(projectCitationParagraph(`${blocked} and ${valid}`)).toEqual<unknown>([
      { type: "text", value: `${blocked} and ` },
      link,
    ]);
    expect(projectCitationParagraph(`${valid} and ${blocked}`)).toEqual<unknown>([
      link,
      { type: "text", value: ` and ${blocked}` },
    ]);
  });

  it("matches relative changed paths exactly without substituting a different folder's file by basename", () => {
    const content = "[Architecture](./docs/architecture.md)";
    const references = extractAssistantFileReferences(content, workspace);
    expect(
      buildAssistantPreviewCardsFromReferences(content, workspace, references, {
        changedFilePaths: ["archive/architecture.md"],
      }),
    ).toEqual([]);
    expect(
      buildAssistantPreviewCardsFromReferences(content, workspace, references, {
        changedFilePaths: ["archive/architecture.md", "docs/architecture.md"],
      }),
    ).toMatchObject([{ type: "markdown", path: "/workspace/docs/architecture.md" }]);
  });

  it("keeps the newest distinct localhost previews within the candidate limit", () => {
    const urls = Array.from(
      { length: ASSISTANT_PREVIEW_CARD_CANDIDATE_LIMIT + 2 },
      (_, index) => `http://localhost:5173/view/${index}`,
    );
    const content = [...urls, urls.at(-1)].join("\n");
    const cards = buildAssistantPreviewCardsFromReferences(content, workspace, []);
    expect(cards.map((card) => (card.type === "website" ? card.url : card.path))).toEqual(
      urls.slice(-ASSISTANT_PREVIEW_CARD_CANDIDATE_LIMIT).reverse(),
    );
  });
});
