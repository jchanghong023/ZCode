import { describe, expect, it } from "bun:test";
import { parsePromptCodeComments } from "../../../packages/ui/src/lib/codeCommentContext.js";
import { parsePromptWebElementContexts } from "../../../packages/ui/src/lib/webElementContext.js";
import {
  addPptxElementReference,
  buildPromptWithPptxElementReferences,
  getPptxElementReferenceWorkspaceKey,
  isPptxElementReferenceAddToChatEvent,
  isPptxElementReferenceInWorkspaceScope,
  isPptxElementReferencePayload,
  parsePromptPptxElementReferences,
  PPTX_ELEMENT_REFERENCE_ADD_TO_CHAT_EVENT,
  type PptxElementReference,
} from "../../../packages/ui/src/lib/pptxElementReference.js";
import { createPptxElementReferencePreviewSource } from "../../../packages/ui/src/lib/pptxElementReferencePreview.js";
import {
  extractZCodeFileCitationDirectives,
  extractZCodeFileCitations,
  projectZCodeFileCitations,
  resolveZCodeFileCitationPreviewKind,
} from "../../../packages/ui/src/lib/zcodeFileCitation.js";
import { windowsFileLinkEscapeRemarkPlugin } from "../../../packages/ui/src/lib/windowsFileLinkEscapeRemarkPlugin.js";
import { createZCodeFileCitationRemarkPlugin } from "../../../packages/ui/src/lib/zcodeFileCitationRemarkPlugin.js";

const codeCommentPrompt = (
  lines: string,
  file = "src/a.ts",
  text = "const x = 1;",
  comment = "rename this",
) =>
  [
    "please look",
    "",
    "# Code comments:",
    "",
    "## Comment 1",
    `File: ${file}`,
    `Lines: ${lines}`,
    "Selected text:",
    "```ts",
    text,
    "```",
    "Comment:",
    comment,
    "",
  ].join("\n");

describe("parsePromptCodeComments", () => {
  it("parses a single comment block and strips it from visible content", () => {
    const r = parsePromptCodeComments(codeCommentPrompt("L3-L5"), {
      workspacePath: "/ws",
      workspaceIdentity: "id1",
    });
    expect(r.visibleContent).toBe("please look");
    expect(r.codeCommentAttachments).toEqual([
      expect.objectContaining({
        workspacePath: "/ws",
        workspaceIdentity: "id1",
        sourcePath: "src/a.ts",
        sourceTitle: "a.ts",
        startLine: 3,
        endLine: 5,
        selectedText: "const x = 1;",
        comment: "rename this",
        id: "parsed-code-comment-1-3-5",
      }),
    ]);
  });
  it("parses single-line ranges without L prefix and windows titles", () => {
    const r = parsePromptCodeComments(codeCommentPrompt("7", "C:\\ws\\b.ts"), {
      workspacePath: "/ws",
    });
    expect(r.codeCommentAttachments[0]).toMatchObject({
      startLine: 7,
      endLine: 7,
      sourceTitle: "b.ts",
    });
    expect(r.codeCommentAttachments[0]?.workspaceIdentity).toBeUndefined();
  });
  it("parses multiple comments preserving order and multiline comment text", () => {
    const two = `${codeCommentPrompt("1")}\n## Comment 2\nFile: src/b.ts\nLines: L2\nSelected text:\n\`\`\`\nsecond\n\`\`\`\nComment:\nline one\nline two\n`;
    const r = parsePromptCodeComments(two, { workspacePath: "/ws" });
    expect(r.codeCommentAttachments.map((a) => a.sourcePath)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(r.codeCommentAttachments[1]?.comment).toBe("line one\nline two");
  });
  it("leaves content untouched when there is no block or no valid item", () => {
    expect(parsePromptCodeComments("hello", { workspacePath: "/ws" })).toEqual({
      visibleContent: "hello",
      codeCommentAttachments: [],
    });
    const bad = parsePromptCodeComments(codeCommentPrompt("not-lines"), { workspacePath: "/ws" });
    expect(bad.codeCommentAttachments).toEqual([]);
    expect(bad.visibleContent).toContain("# Code comments:");
    const missingFile =
      "hi\n\n# Code comments:\n\n## Comment 1\nLines: L1\nSelected text:\n```\nx\n```\nComment:\nc\n";
    expect(
      parsePromptCodeComments(missingFile, { workspacePath: "/ws" }).codeCommentAttachments,
    ).toEqual([]);
  });
});

const webPrompt = [
  "check this",
  "",
  "# Web page elements:",
  "",
  "## Element 3",
  "URL: https://example.com/page",
  "Title: (untitled)",
  "Tag: button",
  "Role: button",
  "Accessible name: Save",
  "Selector: #save",
  "XPath: //button[1]",
  "Color: rgb(1, 2, 3)",
  "Background: rgb(255, 255, 255)",
  "Font: 14px Inter, sans-serif",
  "Font weight: 600",
  "Display: flex",
  "Text:",
  "```",
  "Save now",
  "```",
  "Nearby context:",
  "```html",
  "<main>near</main>",
  "```",
  "HTML excerpt:",
  "```html",
  '<button id="save">Save</button>',
  "```",
  "",
].join("\n");

describe("parsePromptWebElementContexts", () => {
  it("parses fields, fenced sections and style summary, keeping the ordinal", () => {
    const r = parsePromptWebElementContexts(webPrompt, {
      workspacePath: "/ws",
      workspaceIdentity: "id1",
    });
    expect(r.visibleContent).toBe("check this");
    expect(r.webElementContexts).toEqual([
      expect.objectContaining({
        ordinal: 3,
        pageUrl: "https://example.com/page",
        pageTitle: "",
        tagName: "button",
        role: "button",
        accessibleName: "Save",
        selector: "#save",
        xpath: "//button[1]",
        text: "Save now",
        nearbyText: "<main>near</main>",
        htmlExcerpt: '<button id="save">Save</button>',
        id: "parsed-web-element-1-button",
        capturedAt: 0,
        style: {
          color: "rgb(1, 2, 3)",
          backgroundColor: "rgb(255, 255, 255)",
          fontSize: "14px",
          fontFamily: "Inter, sans-serif",
          fontWeight: "600",
          display: "flex",
        },
      }),
    ]);
  });
  it("derives inline id from a Reference line and keeps a real title", () => {
    const withRef = webPrompt
      .replace("Tag: button", "Tag: button\nReference: zcode-element://el-42")
      .replace("(untitled)", "Real Title");
    const el = parsePromptWebElementContexts(withRef, { workspacePath: "/ws" })
      .webElementContexts[0];
    expect(el).toMatchObject({ id: "el-42", inline: true, pageTitle: "Real Title" });
  });
  it("falls back to index ordinal, keeps bare font family, and rejects items without url/tag", () => {
    const noOrdinal = webPrompt.replace("## Element 3\n", "## Element\n");
    const el = parsePromptWebElementContexts(noOrdinal, { workspacePath: "/ws" })
      .webElementContexts[0];
    expect(el?.ordinal).toBe(1);
    const bareFont = parsePromptWebElementContexts(
      webPrompt.replace("14px Inter, sans-serif", "Inter"),
      { workspacePath: "/ws" },
    ).webElementContexts[0];
    expect(bareFont?.style).toMatchObject({ fontFamily: "Inter" });
    const noTag = webPrompt.replace("Tag: button\n", "");
    const r = parsePromptWebElementContexts(noTag, { workspacePath: "/ws" });
    expect(r.webElementContexts).toEqual([]);
    expect(r.visibleContent).toContain("# Web page elements:");
    expect(parsePromptWebElementContexts("plain", { workspacePath: "/ws" })).toEqual({
      visibleContent: "plain",
      webElementContexts: [],
    });
  });
});

const fp = `sha256:${"a".repeat(64)}`;
const pptxRef = (over: Partial<PptxElementReference> = {}): PptxElementReference => ({
  id: "r1",
  workspacePath: "/ws",
  sourcePath: "/ws/deck.pptx",
  sourceTitle: "deck.pptx",
  sourceFingerprint: fp,
  slideIndex: 0,
  slidePart: "ppt/slides/slide1.xml",
  nodeId: "n1",
  nodeName: "Title",
  nodeType: "shape",
  bounds: { x: 0, y: 0, width: 10, height: 5 },
  zIndex: 1,
  capturedAt: 123,
  ...over,
});

describe("pptx element references", () => {
  it("validates payloads strictly, including table-cell coordinates", () => {
    expect(isPptxElementReferencePayload(pptxRef())).toBe(true);
    expect(
      isPptxElementReferencePayload(pptxRef({ nodeType: "table-cell", rowIndex: 0, cellIndex: 2 })),
    ).toBe(true);
    expect(isPptxElementReferencePayload(pptxRef({ nodeType: "table-cell" }))).toBe(false);
    expect(
      isPptxElementReferencePayload(
        pptxRef({ nodeType: "table-cell", rowIndex: -1, cellIndex: 0 }),
      ),
    ).toBe(false);
    expect(isPptxElementReferencePayload(pptxRef({ sourceFingerprint: "sha256:XYZ" }))).toBe(false);
    expect(isPptxElementReferencePayload(pptxRef({ textFingerprint: fp }))).toBe(true);
    expect(isPptxElementReferencePayload(pptxRef({ textFingerprint: "nope" }))).toBe(false);
    expect(isPptxElementReferencePayload(pptxRef({ slidePart: "ppt/slides/slide1.xml.bak" }))).toBe(
      false,
    );
    expect(isPptxElementReferencePayload(pptxRef({ slideIndex: 1.5 }))).toBe(false);
    expect(
      isPptxElementReferencePayload(pptxRef({ bounds: { x: 0, y: 0, width: -1, height: 1 } })),
    ).toBe(false);
    expect(isPptxElementReferencePayload(pptxRef({ nodeType: "video" as never }))).toBe(false);
    expect(isPptxElementReferencePayload(null)).toBe(false);
    expect(isPptxElementReferencePayload({ ...pptxRef(), bounds: null })).toBe(false);
    expect(isPptxElementReferencePayload(pptxRef({ id: "" }))).toBe(false);
  });
  it("checks workspace scope by identity-then-path plus remote session", () => {
    expect(getPptxElementReferenceWorkspaceKey("/ws", " id ")).toBe("id");
    const ref = pptxRef({ workspaceIdentity: "id", remoteSessionId: "rs1" });
    expect(
      isPptxElementReferenceInWorkspaceScope(ref, {
        workspacePath: "/other",
        workspaceIdentity: "id",
        remoteSessionId: "rs1",
      }),
    ).toBe(true);
    expect(
      isPptxElementReferenceInWorkspaceScope(ref, {
        workspacePath: "/other",
        workspaceIdentity: "id",
      }),
    ).toBe(false);
    expect(isPptxElementReferenceInWorkspaceScope(pptxRef(), { workspacePath: "/ws" })).toBe(true);
    expect(isPptxElementReferenceInWorkspaceScope(pptxRef(), { workspacePath: "/ws2" })).toBe(
      false,
    );
  });
  it("dedupes by source/slide/node(+cell) replacing the old entry in place", () => {
    const a = pptxRef();
    const sameNode = pptxRef({ id: "r2", comment: "updated" });
    const other = pptxRef({ id: "r3", nodeId: "n2" });
    const list = addPptxElementReference(addPptxElementReference([], a), other);
    expect(list.map((r) => r.id)).toEqual(["r1", "r3"]);
    const replaced = addPptxElementReference(list, sameNode);
    expect(replaced.map((r) => r.id)).toEqual(["r2", "r3"]);
    expect(replaced[0]?.comment).toBe("updated");
    const cellA = pptxRef({ nodeType: "table-cell", rowIndex: 0, cellIndex: 0 });
    const cellB = pptxRef({ nodeType: "table-cell", rowIndex: 0, cellIndex: 1, id: "cell-b" });
    expect(addPptxElementReference([cellA], cellB)).toHaveLength(2);
    expect(
      addPptxElementReference(
        [cellA],
        pptxRef({ nodeType: "table-cell", rowIndex: 0, cellIndex: 0, id: "cell-a2" }),
      ),
    ).toHaveLength(1);
  });
  it("round-trips buildPrompt/parsePrompt and trims empty input", () => {
    const text = "fix headline";
    const built = buildPromptWithPptxElementReferences(text, [pptxRef({ comment: "shorten" })]);
    expect(built.startsWith(text)).toBe(true);
    const parsed = parsePromptPptxElementReferences(built);
    expect(parsed.visibleContent).toBe(text);
    expect(parsed.pptxElementReferences).toEqual([
      expect.objectContaining({ id: "r1", comment: "shorten" }),
    ]);
    expect(buildPromptWithPptxElementReferences("  solo  ", [])).toBe("solo");
    expect(buildPromptWithPptxElementReferences("", [pptxRef()])).toContain(
      "# Presentation element comments:",
    );
  });
  it("parses the legacy block but rejects corrupt or mixed-validity JSON wholesale", () => {
    const legacy = `hi\n\n# Presentation elements:\n\n\`\`\`json\n${JSON.stringify([pptxRef()])}\n\`\`\``;
    expect(parsePromptPptxElementReferences(legacy)).toMatchObject({ visibleContent: "hi" });
    expect(parsePromptPptxElementReferences(legacy).pptxElementReferences).toHaveLength(1);
    const corrupt = `hi\n\n# Presentation elements:\n\n\`\`\`json\n{bad json\n\`\`\``;
    expect(parsePromptPptxElementReferences(corrupt)).toEqual({
      visibleContent: corrupt,
      pptxElementReferences: [],
    });
    const mixed = `hi\n\n# Presentation elements:\n\n\`\`\`json\n${JSON.stringify([pptxRef(), { id: "bad" }])}\n\`\`\``;
    expect(parsePromptPptxElementReferences(mixed).pptxElementReferences).toEqual([]);
    const notArray = `hi\n\n# Presentation elements:\n\n\`\`\`json\n${JSON.stringify({})}\n\`\`\``;
    expect(parsePromptPptxElementReferences(notArray).pptxElementReferences).toEqual([]);
    // a same-titled line in the body must not swallow the real block
    const bodyMentions = `# Presentation element comments:\nthis is body text\n\n${buildPromptWithPptxElementReferences("real", [pptxRef()])}`;
    const parsed = parsePromptPptxElementReferences(bodyMentions);
    expect(parsed.pptxElementReferences).toHaveLength(1);
    expect(parsed.visibleContent).toContain("this is body text");
  });
  it("recognises add-to-chat events only with a valid payload", () => {
    const ev = new CustomEvent(PPTX_ELEMENT_REFERENCE_ADD_TO_CHAT_EVENT, { detail: pptxRef() });
    expect(isPptxElementReferenceAddToChatEvent(ev)).toBe(true);
    expect(
      isPptxElementReferenceAddToChatEvent(
        new CustomEvent(PPTX_ELEMENT_REFERENCE_ADD_TO_CHAT_EVENT, { detail: { id: "x" } }),
      ),
    ).toBe(false);
    expect(
      isPptxElementReferenceAddToChatEvent(new CustomEvent("other", { detail: pptxRef() })),
    ).toBe(false);
  });
  it("creates preview sources only inside the scoped workspace", () => {
    const src = createPptxElementReferencePreviewSource(
      pptxRef({ workspaceIdentity: "id", remoteSessionId: "rs" }),
      { workspacePath: "/other", workspaceIdentity: "id", remoteSessionId: "rs" },
    );
    expect(src).toMatchObject({
      type: "pptx",
      title: "deck.pptx",
      path: "/ws/deck.pptx",
      workspaceRemoteSessionId: "rs",
    });
    expect(src?.referenceNavigation).toMatchObject({ pageIndex: 0, expectedSourceFingerprint: fp });
    expect(typeof src?.referenceNavigation?.requestId).toBe("string");
    expect(
      createPptxElementReferencePreviewSource(pptxRef({ sourcePath: "/outside/deck.pptx" }), {
        workspacePath: "/ws",
      }),
    ).toBeNull();
    expect(
      createPptxElementReferencePreviewSource(pptxRef(), { workspacePath: "/other" }),
    ).toBeNull();
  });
});

describe("zcode file citations", () => {
  const cite = `::zcode-file-citation{path="/ws/report.docx" purpose="source" artifact_kind="document"}`;
  it("extracts directives with parameters and spans", () => {
    const d = extractZCodeFileCitationDirectives(`before ${cite} after`);
    expect(d).toEqual([
      expect.objectContaining({
        path: "/ws/report.docx",
        purpose: "source",
        artifactKind: "document",
      }),
    ]);
    expect(d[0]).toMatchObject({ start: 7, end: 7 + cite.length });
    expect(extractZCodeFileCitations(`before ${cite} after`)).toEqual([
      expect.objectContaining({ path: "/ws/report.docx" }),
    ]);
    expect(extractZCodeFileCitations("no citation")).toEqual([]);
  });
  it("skips citations without a path and accepts single/triple colon and smart quotes", () => {
    expect(extractZCodeFileCitations(`::zcode-file-citation{purpose="x"}`)).toEqual([]);
    expect(extractZCodeFileCitations(`:zcode-file-citation{path="/ws/a.pdf"}`)).toHaveLength(1);
    expect(extractZCodeFileCitations(`:::zcode-file-citation{path="/ws/a.pdf"}`)).toHaveLength(1);
    expect(extractZCodeFileCitations(`::zcode-file-citation{path=“/ws/a.pdf”}`)[0]?.path).toBe(
      "/ws/a.pdf",
    );
  });
  it("projects streaming tails: hides unclosed citations and partial prefixes, keeps completed ones", () => {
    expect(
      projectZCodeFileCitations('hello ::zcode-file-citation{path="/ws/a', { streaming: true })
        .visibleText,
    ).toBe("hello ");
    expect(
      projectZCodeFileCitations("hello :zcode-file-cit", { streaming: true }).visibleText,
    ).toBe("hello ");
    expect(projectZCodeFileCitations(`hello ${cite}`, { streaming: true }).visibleText).toBe(
      `hello ${cite}`,
    );
    expect(
      projectZCodeFileCitations('hello ::zcode-file-citation{path="/ws/a', { streaming: false })
        .visibleText,
    ).toContain("zcode-file-citation");
    expect(projectZCodeFileCitations("", { streaming: true }).visibleText).toBe("");
    // near-complete unclosed directive at a streamed tail is hidden with everything after it
    const mid = 'a ::zcode-file-citation{path="/ws/a\n\nmore answer text';
    expect(projectZCodeFileCitations(mid, { streaming: true }).visibleText).toBe("a ");
    // inside a code fence the protocol example stays visible
    const fenced = '```\n::zcode-file-citation{path="/ws/a\n```';
    expect(projectZCodeFileCitations(fenced, { streaming: true }).visibleText).toBe(fenced);
  });
  it("resolves preview kinds only when artifact kind and extension agree", () => {
    expect(resolveZCodeFileCitationPreviewKind({ path: "/a/b.docx" })).toBe("docx");
    expect(resolveZCodeFileCitationPreviewKind({ path: "/a/b.XLSX" })).toBe("xlsx");
    expect(resolveZCodeFileCitationPreviewKind({ path: "/a/b.mp4" })).toBe("video");
    expect(resolveZCodeFileCitationPreviewKind({ path: "/a/b.mp3", artifactKind: "audio" })).toBe(
      "audio",
    );
    expect(
      resolveZCodeFileCitationPreviewKind({ path: "/a/b.mp3", artifactKind: "video" }),
    ).toBeNull();
    expect(
      resolveZCodeFileCitationPreviewKind({ path: "/a/b.pdf", artifactKind: "document" }),
    ).toBeNull();
    expect(resolveZCodeFileCitationPreviewKind({ path: "/a/b.txt" })).toBeNull();
    expect(
      resolveZCodeFileCitationPreviewKind({ path: "/a/b.pptx", artifactKind: " Presentation " }),
    ).toBe("pptx");
  });
});

type MdNode = {
  type: string;
  url?: string;
  title?: string | null;
  value?: string;
  children?: MdNode[];
  position?: { start: { offset: number }; end: { offset: number } };
};

describe("windows file link escape remark plugin", () => {
  const run = (tree: MdNode, source: string) => {
    const plugin = windowsFileLinkEscapeRemarkPlugin as unknown as () => (
      t: unknown,
      f: unknown,
    ) => void;
    plugin()(tree, { toString: () => source });
  };
  it("restores escaped backslash-dot in windows link destinations only", () => {
    const source = "[x](C:\\Users\\developer\\.zcode\\a.png)";
    // remark would have eaten \. already: url arrives corrupted
    const link: MdNode = {
      type: "link",
      url: "C:\\Users\\developer.zcode\\a.png",
      position: { start: { offset: 0 }, end: { offset: source.length } },
    };
    run({ type: "root", children: [link] }, source);
    expect(link.url).toBe("C:\\Users\\developer\\.zcode\\a.png");
  });
  it("restores definition destinations and nested image destinations", () => {
    const defSource = "[ref]: C:\\a\\.b\\c.txt";
    const def: MdNode = {
      type: "definition",
      url: "C:\\a.b\\c.txt",
      position: { start: { offset: 0 }, end: { offset: defSource.length } },
    };
    run(def, defSource);
    expect(def.url).toBe("C:\\a\\.b\\c.txt");
  });
  it("leaves non-windows urls, titled links and ambiguous slices untouched", () => {
    const http: MdNode = {
      type: "link",
      url: "https://x/.a",
      position: { start: { offset: 0 }, end: { offset: 5 } },
    };
    run(http, "[x](https://x/.a)");
    expect(http.url).toBe("https://x/.a");
    const titled: MdNode = {
      type: "link",
      url: "C:\\a.b",
      title: "t",
      position: { start: { offset: 0 }, end: { offset: 9 } },
    };
    const titledSrc = '[x](C:\\a\\.b "t")';
    run(titled, titledSrc);
    expect(titled.url).toBe("C:\\a.b");
    const noPos: MdNode = { type: "link", url: "C:\\a.b" };
    run(noPos, "[x](C:\\a\\.b)");
    expect(noPos.url).toBe("C:\\a.b");
    const angleSrc = "[x](<C:\\a\\.b>)";
    const angle: MdNode = {
      type: "link",
      url: "C:\\a.b",
      position: { start: { offset: 0 }, end: { offset: angleSrc.length } },
    };
    run(angle, angleSrc);
    expect(angle.url).toBe("C:\\a.b");
    run({ type: "root" }, "");
    const wrapSrc = "[x](C:\\a\\.b)";
    const wrap: MdNode = {
      type: "link",
      url: "C:\\a.b",
      position: { start: { offset: 0 }, end: { offset: wrapSrc.length } },
    };
    run({ type: "root", children: [{ type: "paragraph", children: [wrap] }] }, wrapSrc);
    expect(wrap.url).toBe("C:\\a\\.b");
  });
});

describe("zcode file citation remark plugin", () => {
  it("projects citations in text nodes to leaf-named links and skips code/link parents", () => {
    const value = `see ::zcode-file-citation{path="/ws/docs/report.docx"} done`;
    const tree: MdNode = { type: "paragraph", children: [{ type: "text", value }] };
    const plugin = createZCodeFileCitationRemarkPlugin("/ws") as unknown as () => (
      t: unknown,
    ) => void;
    plugin()(tree);
    expect(tree.children).toEqual([
      { type: "text", value: "see " },
      {
        type: "link",
        url: "/ws/docs/report.docx",
        children: [{ type: "text", value: "report.docx" }],
      },
      { type: "text", value: " done" },
    ]);
    const codeTree: MdNode = { type: "code", children: [{ type: "text", value }] };
    plugin()(codeTree);
    expect(codeTree.children).toEqual([{ type: "text", value }]);
    const plain: MdNode = {
      type: "paragraph",
      children: [{ type: "text", value: "nothing here" }],
    };
    plugin()(plain);
    expect(plain.children).toEqual([{ type: "text", value: "nothing here" }]);
  });
});
