import { describe, expect, it, vi } from "vitest";
import {
  ASSISTANT_PREVIEW_CARD_VISIBLE_LIMIT,
  buildAssistantPreviewCardsFromReferences,
  getAssistantPreviewCardFilePath,
  isValidAssistantPreviewWebsiteUrl,
  requiresAssistantPreviewCardFileStat,
  type AssistantPreviewCard,
  type AssistantPreviewCardFileStatService,
} from "../../../packages/ui/src/lib/assistantPreviewCards.js";
import {
  getAssistantPreviewCardsValidationSignature,
  resolveAssistantPreviewCardsWithoutFileStat,
  resolveValidatedAssistantPreviewCards,
} from "../../../packages/ui/src/lib/assistantPreviewCardValidation.js";
import { extractAssistantFileReferences } from "../../../packages/ui/src/lib/assistantFileReferences.js";

const WS = "F:/work";
const mdCard = (path: string): AssistantPreviewCard => ({
  id: `markdown:${path}`,
  type: "markdown",
  kind: "markdown",
  title: path.split("/").at(-1)!,
  subtitleId: "chat.previewCards.markdown",
  path,
});
const pdfCard = (path: string): AssistantPreviewCard => ({
  id: `file:pdf:${path}`,
  type: "file",
  kind: "pdf",
  title: path.split("/").at(-1)!,
  subtitleId: "chat.previewCards.pdf",
  path,
});
const webCard = (url: string, filePath?: string): AssistantPreviewCard => ({
  id: `website:${url}`,
  type: "website",
  title: "site",
  subtitleId: "chat.previewCards.website",
  url,
  ...(filePath ? { filePath } : {}),
});

describe("isValidAssistantPreviewWebsiteUrl", () => {
  it.each([
    "http://localhost:3000/",
    "https://127.0.0.1/page?x=1#frag",
    "http://localhost",
    "file:///F:/work/a.html",
    "file://localhost/F:/work/a.html",
    "http://localhost:3000/path.", // trailing punctuation normalised away
  ])("accepts %s", (url) => {
    expect(isValidAssistantPreviewWebsiteUrl(url)).toBe(true);
  });

  it.each([
    "https://example.com/",
    "http://localhost:99999/", // port > 65535 still matches regex (5 digits) but range rejected
    "http://user:pass@localhost/",
    "http://localhost.evil.com/",
    "file:///F:/work/a.pdf",
    "file:///F:/work/a.txt",
    "",
    "not a url",
    "ftp://localhost/",
  ])("rejects %s", (url) => {
    expect(isValidAssistantPreviewWebsiteUrl(url)).toBe(false);
  });
});

describe("getAssistantPreviewCardFilePath / requiresAssistantPreviewCardFileStat", () => {
  it("website uses filePath or parses file url; other cards use path (never null)", () => {
    expect(
      getAssistantPreviewCardFilePath(webCard("http://localhost:3000/", "F:/work/a.html")),
    ).toBe("F:/work/a.html");
    expect(getAssistantPreviewCardFilePath(webCard("file:///F:/work/a.html"))).toBe(
      "F:/work/a.html",
    );
    expect(getAssistantPreviewCardFilePath(webCard("http://localhost:3000/x.html"))).toBeNull();
    expect(getAssistantPreviewCardFilePath(mdCard("F:/work/a.md"))).toBe("F:/work/a.md");
    expect(requiresAssistantPreviewCardFileStat(webCard("http://localhost:3000/"))).toBe(false);
    expect(requiresAssistantPreviewCardFileStat(mdCard("F:/work/a.md"))).toBe(true);
  });
});

describe("extractAssistantFileReferences beyond existing coverage", () => {
  it("returns [] for blank content", () => {
    expect(extractAssistantFileReferences("  \n ", WS)).toEqual([]);
  });

  it("quoted paths with spaces, mismatched quotes produce nothing, home paths produce nothing", () => {
    const quoted = extractAssistantFileReferences('See "docs/my report.pdf" ok', WS);
    expect(quoted).toMatchObject([
      { kind: "pdf", path: "F:/work/docs/my report.pdf", raw: "docs/my report.pdf" },
    ]);
    expect(extractAssistantFileReferences("See \"docs/report.pdf' ok", WS)).toEqual([]);
    expect(extractAssistantFileReferences("See ~/secret/report.pdf ok", WS)).toEqual([]);
  });

  it("backtick-quoted and fenced-block bare paths are both extracted as references", () => {
    // A single-backtick span is also the delimited-quote form, so it yields a reference.
    expect(extractAssistantFileReferences("Use `notes.pdf` here", WS)).toMatchObject([
      { kind: "pdf", path: "F:/work/notes.pdf", raw: "notes.pdf" },
    ]);
    // Bare paths are extracted even inside a fenced block: only citation directives
    // are suppressed in code ranges (see conversation-file-references coverage).
    expect(extractAssistantFileReferences("```\nnotes.pdf\n```", WS)).toMatchObject([
      { kind: "pdf", path: "F:/work/notes.pdf", raw: "notes.pdf" },
    ]);
  });

  it("markdown links with angle-bracket hrefs and html files are extracted with ranges", () => {
    const content = "Open [Page](<page.html>) now";
    const refs = extractAssistantFileReferences(content, WS);
    expect(refs).toMatchObject([{ kind: "html", path: "F:/work/page.html" }]);
    expect(content.slice(refs[0]!.start, refs[0]!.end)).toContain("page.html");
  });

  it("duplicate bare mentions of same path are both returned by extractor (dedup is card layer)", () => {
    const refs = extractAssistantFileReferences("a.pdf and a.pdf", WS);
    expect(refs.length).toBeGreaterThanOrEqual(1);
    expect(new Set(refs.map((r) => r.path))).toEqual(new Set(["F:/work/a.pdf"]));
  });

  it("media extensions map to video/audio kinds", () => {
    expect(extractAssistantFileReferences("watch clip.mp4 please", WS)).toMatchObject([
      { kind: "video" },
    ]);
    expect(extractAssistantFileReferences("listen song.flac please", WS)).toMatchObject([
      { kind: "audio" },
    ]);
  });
});

describe("buildAssistantPreviewCardsFromReferences", () => {
  it("empty/blank content yields no cards even with references", () => {
    expect(
      buildAssistantPreviewCardsFromReferences(" ", WS, [
        { start: 0, end: 1, kind: "pdf", path: "F:/work/a.pdf", raw: "a.pdf" },
      ]),
    ).toEqual([]);
  });

  it("markdown/html refs require a matching changed file; pdf refs do not", () => {
    const content = "see a.md b.html c.pdf";
    const refs = [
      { start: 4, end: 8, kind: "markdown" as const, path: "F:/work/a.md", raw: "a.md" },
      { start: 9, end: 15, kind: "html" as const, path: "F:/work/b.html", raw: "b.html" },
      { start: 16, end: 21, kind: "pdf" as const, path: "F:/work/c.pdf", raw: "c.pdf" },
    ];
    const noChanged = buildAssistantPreviewCardsFromReferences(content, WS, refs);
    expect(noChanged.map((c) => c.type)).toEqual(["file"]);
    const changed = buildAssistantPreviewCardsFromReferences(content, WS, refs, {
      changedFilePaths: ["F:/work/a.md", "F:/work/b.html"],
    });
    expect(changed.map((c) => c.type).sort()).toEqual(["file", "markdown", "website"]);
    const html = changed.find((c) => c.type === "website");
    expect(html).toMatchObject({
      subtitleId: "chat.previewCards.htmlWebsite",
      filePath: "F:/work/b.html",
    });
  });

  it("bare-filename markdown ref resolves uniquely by leaf against changed files, ambiguous leaf dropped", () => {
    const content = "see report.md";
    const refs = [
      { start: 4, end: 13, kind: "markdown" as const, path: "F:/work/report.md", raw: "report.md" },
    ];
    const unique = buildAssistantPreviewCardsFromReferences(content, WS, refs, {
      changedFilePaths: ["F:/other/report.md"],
    });
    expect(unique).toMatchObject([{ type: "markdown", path: "F:/other/report.md" }]);
    const ambiguous = buildAssistantPreviewCardsFromReferences(content, WS, refs, {
      changedFilePaths: ["F:/one/report.md", "F:/two/report.md"],
    });
    expect(ambiguous).toEqual([]);
  });

  it("localhost URL cards: markdown-link title preferred, host/path fallback, changed html leaf used as title/filePath", () => {
    const titled = buildAssistantPreviewCardsFromReferences(
      "[My App](http://localhost:3000/)",
      WS,
      [],
    );
    expect(titled).toMatchObject([
      { type: "website", title: "My App", url: "http://localhost:3000/" },
    ]);
    const bare = buildAssistantPreviewCardsFromReferences(
      "open http://localhost:3000/dash.html now",
      WS,
      [],
    );
    expect(bare).toMatchObject([{ type: "website", title: "dash.html" }]);
    const rootOnly = buildAssistantPreviewCardsFromReferences(
      "open http://127.0.0.1:5173/ now",
      WS,
      [],
    );
    expect(rootOnly[0]).toMatchObject({ title: "127.0.0.1:5173" });
  });

  it("localhost html URL suppresses separate html file card for same preview", () => {
    const content = "open http://localhost:3000/page.html and page.html";
    const refs = extractAssistantFileReferences(content, WS);
    const cards = buildAssistantPreviewCardsFromReferences(content, WS, refs, {
      changedFilePaths: ["F:/work/page.html"],
    });
    const websites = cards.filter((c) => c.type === "website");
    expect(websites.length).toBe(1);
    expect(websites[0]).toMatchObject({
      subtitleId: "chat.previewCards.website",
      filePath: "F:/work/page.html",
    });
  });

  it("suppressWebRemoteCards drops localhost and html file cards but keeps pdf", () => {
    const content = "open http://localhost:3000/ page.html doc.pdf";
    const refs = extractAssistantFileReferences(content, WS);
    const cards = buildAssistantPreviewCardsFromReferences(content, WS, refs, {
      changedFilePaths: ["F:/work/page.html"],
      suppressWebRemoteCards: true,
    });
    expect(cards.map((c) => c.type)).toEqual(["file"]);
    expect(cards[0]).toMatchObject({ kind: "pdf" });
  });

  it("duplicate cards (same file/url) collapse to one", () => {
    const content = "a.pdf a.pdf http://localhost:3000/ http://localhost:3000/";
    const refs = extractAssistantFileReferences(content, WS);
    const cards = buildAssistantPreviewCardsFromReferences(content, WS, refs);
    const keys = cards.map((c) => c.id);
    expect(new Set(keys).size).toBe(keys.length);
    expect(cards.filter((c) => c.type === "file").length).toBe(1);
  });
});

describe("preview card validation", () => {
  it("signature distinguishes every card field and ordering", () => {
    const a = mdCard("F:/work/a.md");
    expect(getAssistantPreviewCardsValidationSignature([a])).toBe(
      getAssistantPreviewCardsValidationSignature([mdCard("F:/work/a.md")]),
    );
    expect(getAssistantPreviewCardsValidationSignature([a])).not.toBe(
      getAssistantPreviewCardsValidationSignature([mdCard("F:/work/b.md")]),
    );
    expect(getAssistantPreviewCardsValidationSignature([webCard("http://localhost/")])).not.toBe(
      getAssistantPreviewCardsValidationSignature([webCard("http://localhost/", "F:/a.html")]),
    );
    expect(getAssistantPreviewCardsValidationSignature([])).toBe("");
    expect(getAssistantPreviewCardsValidationSignature([a, pdfCard("F:/x.pdf")])).not.toBe(
      getAssistantPreviewCardsValidationSignature([pdfCard("F:/x.pdf"), a]),
    );
  });

  it("without-file-stat path only when no card needs stat; filters invalid urls and caps visible", () => {
    expect(resolveAssistantPreviewCardsWithoutFileStat([mdCard("F:/a.md")])).toBeNull();
    const cards = [
      webCard("http://localhost:3000/"),
      webCard("https://example.com/"),
      webCard("file:///F:/a.html"), // needs stat (file path) -> whole thing null
    ];
    expect(resolveAssistantPreviewCardsWithoutFileStat(cards)).toBeNull();
    const statFree = resolveAssistantPreviewCardsWithoutFileStat([
      webCard("http://localhost:3000/"),
      webCard("https://example.com/"),
    ]);
    expect(statFree).toMatchObject([{ url: "http://localhost:3000/" }]);
    const many = Array.from({ length: ASSISTANT_PREVIEW_CARD_VISIBLE_LIMIT + 5 }, (_, i) =>
      webCard(`http://localhost:${4000 + i}/`),
    );
    expect(resolveAssistantPreviewCardsWithoutFileStat(many)?.length).toBe(
      ASSISTANT_PREVIEW_CARD_VISIBLE_LIMIT,
    );
    expect(resolveAssistantPreviewCardsWithoutFileStat([])).toEqual([]);
  });

  it("validated cards call checkFilesExist once with candidate paths (capped), drop missing & invalid, cap visible", async () => {
    const checkFilesExist = vi.fn(async ({ paths }: { paths: string[] }) =>
      paths.filter((p) => !p.includes("missing")),
    );
    const service = { checkFilesExist } as unknown as AssistantPreviewCardFileStatService;
    const cards = [
      mdCard("F:/work/ok.md"),
      mdCard("F:/work/missing.md"),
      webCard("https://example.com/nope", "F:/work/ok2.html"),
      webCard("http://localhost:3000/", "F:/work/ok3.html"),
    ];
    const result = await resolveValidatedAssistantPreviewCards(cards, service);
    expect(result.map((c) => c.id)).toEqual([
      "markdown:F:/work/ok.md",
      "website:http://localhost:3000/",
    ]);
    expect(checkFilesExist).toHaveBeenCalledTimes(1);
    const calledPaths = checkFilesExist.mock.calls[0]![0].paths;
    expect(calledPaths).toContain("F:/work/ok.md");
    expect(calledPaths).toContain("F:/work/missing.md");
  });

  it("validated cards short-circuit without calling the service when stat-free, and propagate service errors", async () => {
    const checkFilesExist = vi.fn(async () => [] as string[]);
    const service = { checkFilesExist } as unknown as AssistantPreviewCardFileStatService;
    await expect(
      resolveValidatedAssistantPreviewCards([webCard("http://localhost/")], service),
    ).resolves.toMatchObject([{ url: "http://localhost/" }]);
    expect(checkFilesExist).not.toHaveBeenCalled();

    const failing = {
      checkFilesExist: vi.fn(async () => {
        throw new Error("stat down");
      }),
    } as unknown as AssistantPreviewCardFileStatService;
    await expect(
      resolveValidatedAssistantPreviewCards([mdCard("F:/a.md")], failing),
    ).rejects.toThrow("stat down");
  });
});
