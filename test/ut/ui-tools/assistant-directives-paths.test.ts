import { describe, expect, it } from "bun:test";
import {
  extractAssistantDirectives,
  findAssistantDirectivePrefixStart,
  findMarkdownCodeRanges,
  findUnclosedAssistantDirectiveStart,
  overlapsAssistantTextRanges,
} from "../../../packages/ui/src/lib/assistantDirectiveParser.js";
import {
  isAssistantPathQuoteCharacter,
  isBalancedAssistantPathQuotePair,
  stripBalancedAssistantPathQuotes,
} from "../../../packages/ui/src/lib/assistantPathQuotes.js";
import {
  cleanAssistantFilePathCandidate,
  getAssistantPreviewFileTypeDefinition,
  isAssistantPreviewHtmlPath,
  parseAssistantFileUrlPath,
  resolveAssistantRawFilePath,
} from "../../../packages/ui/src/lib/assistantFileReferences.js";

describe("extractAssistantDirectives", () => {
  it("parses quoted/unquoted params, commas/space separators, positions and raw", () => {
    const content = 'A ::cite{path="F:/a b.md", note=hello} B';
    const [d] = extractAssistantDirectives(content, "cite");
    expect(d).toMatchObject({
      name: "cite",
      parameters: { path: "F:/a b.md", note: "hello" },
      raw: '::cite{path="F:/a b.md", note=hello}',
    });
    expect(content.slice(d?.start, d?.end)).toBe<unknown>(d?.raw);
  });

  it("handles escapes in quoted values but preserves unknown escapes (windows paths)", () => {
    const [d] = extractAssistantDirectives(
      '::cite{path="C:\\work\\a\\b.txt", q="a\\"b", r="x\\\\y"}',
      "cite",
    );
    expect(d?.parameters).toEqual({ path: "C:\\work\\a\\b.txt", q: 'a"b', r: "x\\y" });
  });

  it("brace inside quotes does not close directive; smart quotes only when opted in", () => {
    const [d] = extractAssistantDirectives('::cite{path="a}b.md"}', "cite");
    expect(d?.parameters?.path).toBe("a}b.md");
    expect(
      extractAssistantDirectives("::cite{path=“a b.md”}", "cite")[0]?.parameters?.path,
    ).not.toBe("a b.md");
    expect(
      extractAssistantDirectives("::cite{path=“a b.md”}", "cite", { allowSmartQuotes: true })[0]
        ?.parameters?.path,
    ).toBe("a b.md");
  });

  it("colon-count options: single/triple only when enabled, never from middle of run", () => {
    expect(extractAssistantDirectives(":cite{path=a}", "cite")).toEqual([]);
    expect(
      extractAssistantDirectives(":cite{path=a}", "cite", { allowSingleColon: true }).length,
    ).toBe(1);
    expect(extractAssistantDirectives(":::cite{path=a}", "cite")).toEqual([]);
    expect(
      extractAssistantDirectives(":::cite{path=a}", "cite", { allowTripleColon: true }).length,
    ).toBe(1);
    expect(
      extractAssistantDirectives("::::cite{path=a}", "cite", { allowTripleColon: true }),
    ).toEqual([]);
  });

  it("malformed params yield null parameters but directive still located; unclosed/nested skipped correctly", () => {
    const [bad] = extractAssistantDirectives("::cite{path}", "cite");
    expect(bad?.parameters).toBeNull();
    const [bad2] = extractAssistantDirectives('::cite{path="unterminated}', "cite");
    expect(bad2).toBeUndefined();
    const nested = extractAssistantDirectives("::cite{path=a} ::cite{path=b}", "cite");
    expect(nested.map((d) => d.parameters?.path)).toEqual(["a", "b"]);
    // a directive-like prefix inside a previous directive's value is consumed once
    const inner = extractAssistantDirectives('::cite{path="::cite{x=1}y"}', "cite");
    expect(inner.length).toBe(1);
    expect(extractAssistantDirectives("", "cite")).toEqual([]);
    expect(extractAssistantDirectives("::cite{path=a}", " ")).toEqual([]);
    expect(extractAssistantDirectives("no directive", "cite")).toEqual([]);
  });

  it("directive name is matched literally (regex chars escaped) and allows space before brace", () => {
    expect(extractAssistantDirectives("::ci.te{path=a}", "ci.te").length).toBe(1);
    expect(extractAssistantDirectives("::cite {path=a}", "cite").length).toBe(1);
    expect(extractAssistantDirectives("::citeX{path=a}", "cite")).toEqual([]);
  });
});

describe("findMarkdownCodeRanges / overlaps", () => {
  it("covers fenced blocks (backtick & tilde, longer closing fence), inline code and html code/pre", () => {
    const content = "a `code` b\n```ts\nx\n````\nc <pre>hi</pre> d";
    const ranges = findMarkdownCodeRanges(content);
    expect(
      overlapsAssistantTextRanges(content.indexOf("code"), content.indexOf("code") + 4, ranges),
    ).toBe(true);
    expect(
      overlapsAssistantTextRanges(
        content.indexOf("\nx\n") + 1,
        content.indexOf("\nx\n") + 2,
        ranges,
      ),
    ).toBe(true);
    expect(
      overlapsAssistantTextRanges(content.indexOf("hi"), content.indexOf("hi") + 2, ranges),
    ).toBe(true);
    expect(overlapsAssistantTextRanges(0, 1, ranges)).toBe(false);
  });

  it("unclosed fence runs to end; double-backtick inline spans single backticks; empty content", () => {
    const ranges = findMarkdownCodeRanges("text\n```\nrest `not inline`");
    expect(overlapsAssistantTextRanges(10, 12, ranges)).toBe(true);
    const dbl = findMarkdownCodeRanges("``a ` b`` tail");
    expect(dbl).toEqual([[0, 9]]);
    expect(findMarkdownCodeRanges("")).toEqual([]);
    expect(findMarkdownCodeRanges("plain")).toEqual([]);
  });

  it("ranges are merged when overlapping and sorted", () => {
    const ranges = findMarkdownCodeRanges("`<pre>x</pre>` after");
    expect(ranges.length).toBe(1);
  });
});

describe("findUnclosedAssistantDirectiveStart", () => {
  it("detects grammatically-valid unclosed prefixes, ignores prose and closed directives", () => {
    const prefix = "See ::cite{";
    expect(findUnclosedAssistantDirectiveStart(prefix + 'path="a.md"', "cite")).toBe(
      prefix.length - "::cite{".length,
    );
    expect(findUnclosedAssistantDirectiveStart(prefix + 'path="a.md"}', "cite")).toBeNull();
    expect(findUnclosedAssistantDirectiveStart(prefix + "normal prose words", "cite")).toBeNull();
    expect(findUnclosedAssistantDirectiveStart(prefix, "cite")).toBe(
      prefix.length - "::cite{".length,
    );
  });

  it("respects protected ranges, custom isParameterPrefix, and smart-quote option", () => {
    const content = '::cite{path="a';
    expect(findUnclosedAssistantDirectiveStart(content, "cite", [[0, content.length]])).toBeNull();
    expect(
      findUnclosedAssistantDirectiveStart("::cite{anything goes here", "cite", [], {
        isParameterPrefix: () => true,
      }),
    ).toBe(0);
    // Without smart-quote opt-in the value is read as unquoted text, which is still a
    // grammatically valid parameter prefix, so the streaming directive is recognised.
    expect(findUnclosedAssistantDirectiveStart("::cite{path=“a", "cite")).toBe(0);
    expect(
      findUnclosedAssistantDirectiveStart("::cite{path=“a", "cite", [], { allowSmartQuotes: true }),
    ).toBe(0);
  });
});

describe("findAssistantDirectivePrefixStart", () => {
  it("detects partial names at tail only", () => {
    expect(findAssistantDirectivePrefixStart("hello ::ci", ["cite"])).toBe(6);
    expect(findAssistantDirectivePrefixStart("hello ::cite ", ["cite"])).toBe(6);
    expect(findAssistantDirectivePrefixStart("hello ::cite done", ["cite"])).toBeNull();
    expect(findAssistantDirectivePrefixStart("hello ::other", ["cite"])).toBeNull();
    expect(findAssistantDirectivePrefixStart("no colon", ["cite"])).toBeNull();
  });

  it("single-colon compatibility requires opt-in and minimum length; triple colon opt-in", () => {
    expect(
      findAssistantDirectivePrefixStart("x :ci", ["cite"], [], {
        singleColonDirectiveNames: ["cite"],
      }),
    ).toBe(2);
    // ":c" has length 2, meeting the default minimum of 2 (colon included)...
    expect(
      findAssistantDirectivePrefixStart("x :c", ["cite"], [], {
        singleColonDirectiveNames: ["cite"],
      }),
    ).toBe(2);
    // ...but an explicit larger minimum rejects it while accepting ":ci".
    expect(
      findAssistantDirectivePrefixStart("x :c", ["cite"], [], {
        singleColonDirectiveNames: ["cite"],
        minimumSingleColonPrefixLength: 3,
      }),
    ).toBeNull();
    expect(
      findAssistantDirectivePrefixStart("x :ci", ["cite"], [], {
        singleColonDirectiveNames: ["cite"],
        minimumSingleColonPrefixLength: 3,
      }),
    ).toBe(2);
    expect(
      findAssistantDirectivePrefixStart("x :::ci", ["cite"], [], {
        tripleColonDirectiveNames: ["cite"],
      }),
    ).toBe(2);
    expect(findAssistantDirectivePrefixStart("x :::ci", ["cite"])).toBeNull();
  });

  it("skips protected ranges and middle colons of a run", () => {
    expect(findAssistantDirectivePrefixStart("::ci", ["cite"], [[0, 4]])).toBeNull();
    expect(findAssistantDirectivePrefixStart(":::ci", ["cite"])).toBeNull();
  });
});

describe("assistant path quotes", () => {
  it.each([
    ['"', '"', true],
    ["'", "'", true],
    ["`", "`", true],
    ["“", "”", true],
    ["‘", "’", true],
    ['"', "'", false],
    ["“", '"', false],
    ["x", "x", false],
  ] as const)("pair %j/%j -> %s", (open, close, expected) => {
    expect(isBalancedAssistantPathQuotePair(open, close)).toBe(expected);
  });

  it("quote character detection covers closers too, rejects others/undefined", () => {
    for (const ch of ['"', "'", "`", "“", "”", "‘", "’"])
      expect(isAssistantPathQuoteCharacter(ch)).toBe(true);
    expect(isAssistantPathQuoteCharacter("a")).toBe(false);
    expect(isAssistantPathQuoteCharacter(undefined)).toBe(false);
    expect(isAssistantPathQuoteCharacter("")).toBe(false);
  });

  it("stripBalancedAssistantPathQuotes strips matched pairs, ./ prefix, encoded pairs, protected slash", () => {
    expect(stripBalancedAssistantPathQuotes('"a/b.md"')).toBe("a/b.md");
    expect(stripBalancedAssistantPathQuotes("“a b.md”")).toBe("a b.md");
    expect(stripBalancedAssistantPathQuotes('./"a.md"')).toBe("./a.md");
    expect(stripBalancedAssistantPathQuotes("%22a.md%22")).toBe("a.md");
    expect(stripBalancedAssistantPathQuotes("%E2%80%9Ca.md%E2%80%9D")).toBe("a.md");
    expect(stripBalancedAssistantPathQuotes("/“a.md”")).toBe("/a.md");
    expect(stripBalancedAssistantPathQuotes("/“./a.md”")).toBe("./a.md");
  });

  it("mismatched/short inputs are preserved (trimmed only)", () => {
    expect(stripBalancedAssistantPathQuotes("\"a.md'")).toBe("\"a.md'");
    expect(stripBalancedAssistantPathQuotes("a")).toBe("a");
    expect(stripBalancedAssistantPathQuotes("  plain.md  ")).toBe("plain.md");
    expect(stripBalancedAssistantPathQuotes('""')).toBe("");
    expect(stripBalancedAssistantPathQuotes('"  spaced.md  "')).toBe("spaced.md");
  });
});

describe("assistant file reference helpers", () => {
  const WS = "F:/work";

  it("cleanAssistantFilePathCandidate trims trailing punctuation and line:col suffixes only", () => {
    expect(cleanAssistantFilePathCandidate("  a.md。 ")).toBe("a.md");
    expect(cleanAssistantFilePathCandidate("a.md:10:3")).toBe("a.md");
    expect(cleanAssistantFilePathCandidate("a.md:10")).toBe("a.md");
    expect(cleanAssistantFilePathCandidate("C:\\a.md")).toBe("C:\\a.md");
    expect(cleanAssistantFilePathCandidate("a.md...")).toBe("a.md");
  });

  it("preview file type definitions cover every kind and are case-insensitive", () => {
    expect(getAssistantPreviewFileTypeDefinition("A.MD")?.kind).toBe("markdown");
    expect(getAssistantPreviewFileTypeDefinition("a.htm")?.kind).toBe("html");
    expect(getAssistantPreviewFileTypeDefinition("a.HTML")?.subtitleId).toBe(
      "chat.previewCards.htmlWebsite",
    );
    expect(getAssistantPreviewFileTypeDefinition("a.docx")?.kind).toBe("docx");
    expect(getAssistantPreviewFileTypeDefinition("a.xlsx")?.kind).toBe("xlsx");
    expect(getAssistantPreviewFileTypeDefinition("a.pptx")?.kind).toBe("pptx");
    expect(getAssistantPreviewFileTypeDefinition("a.pdf:3")?.kind).toBe("pdf");
    expect(getAssistantPreviewFileTypeDefinition("a.mp4")?.kind).toBe("video");
    expect(getAssistantPreviewFileTypeDefinition("a.mp3")?.kind).toBe("audio");
    expect(getAssistantPreviewFileTypeDefinition("a.txt")).toBeNull();
    expect(getAssistantPreviewFileTypeDefinition("a.md.txt")).toBeNull();
    expect(isAssistantPreviewHtmlPath("x/y.html")).toBe(true);
    expect(isAssistantPreviewHtmlPath("x/y.pdf")).toBe(false);
  });

  it("parseAssistantFileUrlPath handles windows drive, UNC host, localhost, port-line suffix, rejects http/invalid", () => {
    expect(parseAssistantFileUrlPath("file:///F:/work/a%20b.md:10:2")).toBe("F:/work/a b.md");
    expect(parseAssistantFileUrlPath("file://server/share/a.md")).toBe("//server/share/a.md");
    expect(parseAssistantFileUrlPath("file://localhost/F:/work/a.md")).toBe("F:/work/a.md");
    expect(parseAssistantFileUrlPath("https://example.com/a.md")).toBeNull();
    expect(parseAssistantFileUrlPath("not a url")).toBeNull();
    expect(parseAssistantFileUrlPath("file:///home/u/a.md")).toBe("/home/u/a.md");
  });

  it("resolveAssistantRawFilePath resolves bare, relative, absolute, file-url; rejects http, ~home, empty", () => {
    expect(resolveAssistantRawFilePath(WS, "notes.md")).toBe("F:/work/notes.md");
    expect(resolveAssistantRawFilePath(WS, "./docs/a.pdf")).toBe("F:/work/docs/a.pdf");
    expect(resolveAssistantRawFilePath(WS, "F:/else/a.md")).toBe("F:/else/a.md");
    expect(resolveAssistantRawFilePath(WS, "file:///F:/work/a.md")).toBe("F:/work/a.md");
    expect(resolveAssistantRawFilePath(WS, "https://example.com/a.md")).toBeNull();
    expect(resolveAssistantRawFilePath(WS, "~/a.md")).toBeNull();
    expect(resolveAssistantRawFilePath(WS, "~other/a.md")).toBeNull();
    expect(resolveAssistantRawFilePath(WS, "")).toBeNull();
    expect(resolveAssistantRawFilePath(WS, "  ")).toBeNull();
  });
});
