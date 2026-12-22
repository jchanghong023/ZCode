import { describe, expect, it } from "bun:test";
import {
  buildConversationPreviewArtifactCandidates,
  buildConversationPreviewArtifactCandidatesFromReferences,
  extractConversationPreviewFileReferences,
  getConversationPreviewFileType,
  resolveConversationPreviewPath,
  CONVERSATION_PREVIEW_CARD_CANDIDATE_LIMIT,
  type ConversationPreviewFileReference,
} from "../../../packages/shared/src/conversation-preview-artifacts.js";
import { getMediaPreviewFormat } from "../../../packages/shared/src/media-preview.js";

const WS = "/workspace/project";

describe("getMediaPreviewFormat", () => {
  it("recognises video and audio extensions case-insensitively", () => {
    expect(getMediaPreviewFormat("/a/CLIP.MP4")).toEqual({
      extension: ".mp4",
      kind: "video",
      mediaType: "video/mp4",
    });
    expect(getMediaPreviewFormat("movie.mov")?.kind).toBe("video");
    expect(getMediaPreviewFormat("song.FLAC")).toEqual({
      extension: ".flac",
      kind: "audio",
      mediaType: "audio/flac",
    });
    expect(getMediaPreviewFormat("voice.weba")?.mediaType).toBe("audio/webm");
  });

  it("normalises Windows separators before matching", () => {
    expect(getMediaPreviewFormat("C:\\media\\clip.webm")?.kind).toBe("video");
  });

  it("returns null for unknown, trailing-suffixed or empty paths", () => {
    expect(getMediaPreviewFormat("/a/photo.png")).toBeNull();
    expect(getMediaPreviewFormat("/a/clip.mp4.txt")).toBeNull();
    expect(getMediaPreviewFormat("")).toBeNull();
    expect(getMediaPreviewFormat("/a/mp4")).toBeNull();
  });
});

describe("resolveConversationPreviewPath", () => {
  it("joins relative paths onto the workspace and normalises dot segments", () => {
    expect(resolveConversationPreviewPath(WS, "docs/a.md")).toBe("/workspace/project/docs/a.md");
    expect(resolveConversationPreviewPath(WS, "./docs/../docs/a.md")).toBe(
      "/workspace/project/docs/a.md",
    );
    expect(resolveConversationPreviewPath(`${WS}/`, "docs\\a.md")).toBe(
      "/workspace/project/docs/a.md",
    );
    expect(resolveConversationPreviewPath(WS, "a/b/../../c.pdf")).toBe("/workspace/project/c.pdf");
  });

  it("returns null when a relative path escapes above the workspace root", () => {
    expect(resolveConversationPreviewPath(WS, "../outside.md")).toBeNull();
    expect(resolveConversationPreviewPath(WS, "a/../../outside.md")).toBeNull();
  });

  it("normalises absolute POSIX and Windows paths", () => {
    expect(resolveConversationPreviewPath(WS, "/other//dir/./x.pdf")).toBe("/other/dir/x.pdf");
    expect(resolveConversationPreviewPath(WS, "/a/b/../c.md")).toBe("/a/c.md");
    expect(resolveConversationPreviewPath(WS, "C:\\work\\sub\\..\\f.docx")).toBe("C:/work/f.docx");
    expect(resolveConversationPreviewPath(WS, "\\\\server\\share\\f.html")).toBe(
      "/server/share/f.html",
    );
  });

  it("resolves file URLs, including Windows drive letters and percent decoding", () => {
    expect(resolveConversationPreviewPath(WS, "file:///F:/work/a%20b.md")).toBe("F:/work/a b.md");
    expect(resolveConversationPreviewPath(WS, "file:///workspace/project/x.pdf")).toBe(
      "/workspace/project/x.pdf",
    );
    expect(resolveConversationPreviewPath(WS, "file://localhost/workspace/project/x.pdf")).toBe(
      "/workspace/project/x.pdf",
    );
    expect(resolveConversationPreviewPath(WS, "file://nas/share/x.pdf")).toBe("/nas/share/x.pdf");
    // Malformed percent-encoding keeps the raw pathname instead of throwing.
    expect(resolveConversationPreviewPath(WS, "file:///%zz.md")).toBe("/%zz.md");
  });

  it("strips line/column suffixes and trailing sentence punctuation", () => {
    expect(resolveConversationPreviewPath(WS, "docs/a.md:12:3")).toBe(
      "/workspace/project/docs/a.md",
    );
    expect(resolveConversationPreviewPath(WS, "docs/a.md:12")).toBe("/workspace/project/docs/a.md");
    expect(resolveConversationPreviewPath(WS, "docs/a.md.")).toBe("/workspace/project/docs/a.md");
    expect(resolveConversationPreviewPath(WS, "docs/a.md,")).toBe("/workspace/project/docs/a.md");
  });

  it("rejects http(s) URLs, home-relative paths and empty input", () => {
    expect(resolveConversationPreviewPath(WS, "https://example.com/a.md")).toBeNull();
    expect(resolveConversationPreviewPath(WS, "http://example.com/a.md")).toBeNull();
    expect(resolveConversationPreviewPath(WS, "~/notes/a.md")).toBeNull();
    expect(resolveConversationPreviewPath(WS, "~alice/notes/a.md")).toBeNull();
    expect(resolveConversationPreviewPath(WS, "")).toBeNull();
    expect(resolveConversationPreviewPath(WS, "   ")).toBeNull();
  });
});

describe("getConversationPreviewFileType", () => {
  it("maps document extensions to kind, mime type and artifact type", () => {
    expect(getConversationPreviewFileType("/w/a.md")).toMatchObject({
      kind: "markdown",
      mimeType: "text/markdown",
      artifactType: "md",
    });
    expect(getConversationPreviewFileType("/w/a.htm")?.kind).toBe("html");
    expect(getConversationPreviewFileType("/w/a.HTML")?.kind).toBe("html");
    expect(getConversationPreviewFileType("/w/a.docx")).toMatchObject({
      artifactType: "docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    expect(getConversationPreviewFileType("/w/a.xlsx")?.kind).toBe("xlsx");
    expect(getConversationPreviewFileType("/w/a.pptx")?.kind).toBe("pptx");
    expect(getConversationPreviewFileType("/w/a.pdf:3:9")).toMatchObject({ kind: "pdf" });
  });

  it("maps media extensions through the shared media table", () => {
    expect(getConversationPreviewFileType("/w/a.mp4")).toMatchObject({
      kind: "video",
      artifactType: "video",
      mimeType: "video/mp4",
    });
    expect(getConversationPreviewFileType("/w/a.opus")).toMatchObject({
      kind: "audio",
      artifactType: "audio",
      mimeType: "audio/opus",
    });
  });

  it("the final extension wins and unknown extensions return null", () => {
    expect(getConversationPreviewFileType("/w/a.mp4.md")?.kind).toBe("markdown");
    expect(getConversationPreviewFileType("/w/a.md.mp4")?.kind).toBe("video");
    expect(getConversationPreviewFileType("/w/a.txt")).toBeNull();
    expect(getConversationPreviewFileType("/w/no-extension")).toBeNull();
  });
});

describe("extractConversationPreviewFileReferences", () => {
  it("returns no references for blank content", () => {
    expect(extractConversationPreviewFileReferences("", WS)).toEqual([]);
    expect(extractConversationPreviewFileReferences("  \n ", WS)).toEqual([]);
    expect(extractConversationPreviewFileReferences("no files here", WS)).toEqual([]);
  });

  it("extracts a plain relative path with its exact span", () => {
    const content = "See docs/report.pdf for details";
    expect(extractConversationPreviewFileReferences(content, WS)).toEqual([
      {
        start: content.indexOf("docs/report.pdf"),
        end: content.indexOf("docs/report.pdf") + "docs/report.pdf".length,
        kind: "pdf",
        path: "/workspace/project/docs/report.pdf",
        raw: "docs/report.pdf",
      },
    ]);
  });

  it("strips line suffixes from plain paths but keeps the span over the raw text", () => {
    const content = "Open notes.md:42:7 please";
    const refs = extractConversationPreviewFileReferences(content, WS);
    expect(refs).toMatchObject([{ kind: "markdown", path: "/workspace/project/notes.md" }]);
    expect(content.slice(refs[0]!.start, refs[0]!.end)).toBe("notes.md:42:7");
  });

  it("extracts delimited paths so spaces inside backticks survive", () => {
    const content = "Generated `my docs/final deck.pptx` just now";
    const refs = extractConversationPreviewFileReferences(content, WS);
    expect(refs).toMatchObject([
      { kind: "pptx", path: "/workspace/project/my docs/final deck.pptx" },
    ]);
    expect(content.slice(refs[0]!.start, refs[0]!.end)).toBe("my docs/final deck.pptx");
  });

  it("deduplicates by resolved path keeping the latest occurrence, in document order", () => {
    const content = "a.md first, then b.pdf, then a.md again";
    const refs = extractConversationPreviewFileReferences(content, WS);
    // Survivors are ordered by their latest occurrence: b.pdf, then the second a.md.
    expect(refs.map((ref) => ref.path)).toEqual([
      "/workspace/project/b.pdf",
      "/workspace/project/a.md",
    ]);
    expect(refs[1]!.start).toBe(content.indexOf("a.md", 5));
  });

  it("does not double-report a path that appears as a markdown link target", () => {
    const content = "[the deck](slides/deck.pptx) and slides/deck.pptx";
    const refs = extractConversationPreviewFileReferences(content, WS);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ path: "/workspace/project/slides/deck.pptx" });
    expect(refs[0]!.start).toBe(content.lastIndexOf("slides/deck.pptx"));
  });

  it("resolves citation directives for office/pdf/media artifacts only", () => {
    const content =
      '::zcode-file-citation{path="paper.pdf"} and ::zcode-file-citation{path="notes.md"}';
    const refs = extractConversationPreviewFileReferences(content, WS);
    expect(refs).toMatchObject([{ kind: "pdf", path: "/workspace/project/paper.pdf" }]);
  });

  it("citation artifact_kind must agree with the file kind when present", () => {
    const ok =
      ':zcode-file-citation{path="book.xlsx", artifact_kind="workbook"} ' +
      ':zcode-file-citation{path="slides.pptx", artifact_kind="presentation"} ' +
      ':zcode-file-citation{path="letter.docx", artifact_kind="document"}';
    expect(
      extractConversationPreviewFileReferences(ok, WS)
        .map((ref) => ref.kind)
        .sort(),
    ).toEqual(["docx", "pptx", "xlsx"]);

    const mismatched = ':zcode-file-citation{path="paper.pdf", artifact_kind="document"}';
    expect(extractConversationPreviewFileReferences(mismatched, WS)).toEqual([]);
  });

  it("does not turn http(s) markdown links into file references", () => {
    expect(
      extractConversationPreviewFileReferences("[web](https://example.com/a.pdf)", WS),
    ).toEqual([]);
  });

  it("ignores home-relative and escaping references in prose", () => {
    const content = "Home ~/secret/a.pdf and ../outside/b.pdf stay unreferenced";
    // ../outside escapes the workspace root during resolution, so it drops out entirely.
    expect(extractConversationPreviewFileReferences(content, WS)).toEqual([]);
  });
});

describe("buildConversationPreviewArtifactCandidatesFromReferences", () => {
  const ref = (
    path: string,
    kind: ConversationPreviewFileReference["kind"],
    start: number,
  ): ConversationPreviewFileReference => ({
    end: start + path.length,
    kind,
    path,
    raw: path,
    start,
  });

  it("orders candidates latest-first and derives display fields from the path", () => {
    const candidates = buildConversationPreviewArtifactCandidatesFromReferences({
      references: [ref(`${WS}/early.pdf`, "pdf", 0), ref(`${WS}/late.mp4`, "video", 50)],
      productTurnId: "turn-1",
      workspacePath: WS,
    });
    expect(candidates.map((candidate) => candidate.displayName)).toEqual(["late.mp4", "early.pdf"]);
    expect(candidates[0]).toMatchObject({
      artifactType: "video",
      mimeType: "video/mp4",
      previewKind: "video",
      productTurnId: "turn-1",
      sourceKind: "assistant_preview_card",
      sourceRef: `${WS}/late.mp4`,
      requiresFileChanges: false,
    });
  });

  it("markdown and html candidates require an active file change; others do not", () => {
    const references = [
      ref(`${WS}/doc.md`, "markdown", 0),
      ref(`${WS}/page.html`, "html", 10),
      ref(`${WS}/data.xml.pdf`, "pdf", 20),
    ];
    expect(
      buildConversationPreviewArtifactCandidatesFromReferences({
        references,
        productTurnId: "t",
        workspacePath: WS,
      }).map((candidate) => candidate.displayName),
    ).toEqual(["data.xml.pdf"]);

    const withChanges = buildConversationPreviewArtifactCandidatesFromReferences({
      references,
      productTurnId: "t",
      workspacePath: WS,
      // Relative change paths resolve against the workspace exactly like references.
      fileChanges: [{ path: "doc.md" }, { path: "page.html", state: "active" }],
    });
    expect(withChanges.map((candidate) => candidate.displayName).sort()).toEqual([
      "data.xml.pdf",
      "doc.md",
      "page.html",
    ]);
    expect(withChanges.find((candidate) => candidate.displayName === "doc.md")).toMatchObject({
      requiresFileChanges: true,
      artifactType: "md",
      mimeType: "text/markdown",
    });
  });

  it("a reverted change suppresses a markdown candidate even if also listed active", () => {
    const candidates = buildConversationPreviewArtifactCandidatesFromReferences({
      references: [ref(`${WS}/doc.md`, "markdown", 0)],
      productTurnId: "t",
      workspacePath: WS,
      fileChanges: [
        { path: "doc.md", state: "active" },
        { path: "doc.md", state: "reverted" },
      ],
    });
    expect(candidates).toEqual([]);
  });

  it("enforces the workspace boundary unless explicitly disabled, and drops unknown types", () => {
    const references = [
      ref("/outside/report.pdf", "pdf", 0),
      ref(`${WS}/notes.txt`, "pdf", 10),
      ref(`${WS}/inside.pdf`, "pdf", 20),
    ];
    const input = { references, productTurnId: "t", workspacePath: WS };
    expect(
      buildConversationPreviewArtifactCandidatesFromReferences(input).map(
        (candidate) => candidate.displayName,
      ),
    ).toEqual(["inside.pdf"]);
    expect(
      buildConversationPreviewArtifactCandidatesFromReferences({
        ...input,
        enforceWorkspaceBoundary: false,
      })
        .map((candidate) => candidate.displayName)
        .sort(),
    ).toEqual(["inside.pdf", "report.pdf"]);
  });

  it("deduplicates repeated references to the same normalised path", () => {
    const candidates = buildConversationPreviewArtifactCandidatesFromReferences({
      references: [ref(`${WS}/a.pdf`, "pdf", 0), ref(`${WS}/sub/../a.pdf`, "pdf", 10)],
      productTurnId: "t",
      workspacePath: WS,
    });
    expect(candidates).toHaveLength(1);
  });

  it("caps the candidate list at the shared limit, keeping the latest references", () => {
    const references = Array.from(
      { length: CONVERSATION_PREVIEW_CARD_CANDIDATE_LIMIT + 5 },
      (_, i) => ref(`${WS}/file-${i}.pdf`, "pdf", i * 10),
    );
    const candidates = buildConversationPreviewArtifactCandidatesFromReferences({
      references,
      productTurnId: "t",
      workspacePath: WS,
    });
    expect(candidates).toHaveLength(CONVERSATION_PREVIEW_CARD_CANDIDATE_LIMIT);
    expect(candidates[0]?.displayName).toBe(
      `file-${CONVERSATION_PREVIEW_CARD_CANDIDATE_LIMIT + 4}.pdf`,
    );
  });

  it("buildConversationPreviewArtifactCandidates runs extraction end to end", () => {
    const candidates = buildConversationPreviewArtifactCandidates({
      assistantText: "Wrote notes.md and exported report.pdf",
      productTurnId: "turn-9",
      workspacePath: WS,
      fileChanges: [{ path: "/workspace/project/notes.md" }],
    });
    expect(candidates.map((candidate) => candidate.displayName).sort()).toEqual([
      "notes.md",
      "report.pdf",
    ]);
    // Without the file change, the markdown card disappears but the pdf remains.
    const without = buildConversationPreviewArtifactCandidates({
      assistantText: "Wrote notes.md and exported report.pdf",
      productTurnId: "turn-9",
      workspacePath: WS,
    });
    expect(without.map((candidate) => candidate.displayName)).toEqual(["report.pdf"]);
  });
});
