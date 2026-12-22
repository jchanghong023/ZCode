import { describe, expect, it } from "bun:test";
import {
  extractAssistantDirectives,
  findAssistantDirectivePrefixStart,
  findMarkdownCodeRanges,
  findUnclosedAssistantDirectiveStart,
} from "../../../packages/ui/src/lib/assistantDirectiveParser.js";

const name = "cite";

describe("assistant directive boundaries", () => {
  it("keeps an escaped closing smart apostrophe in the value and accepts trailing separators", () => {
    const raw = String.raw`::cite{path = ‘writer\’s draft.pdf’, }`;
    expect(
      extractAssistantDirectives(`Read ${raw} next.`, name, { allowSmartQuotes: true }),
    ).toEqual([
      { name, raw, start: 5, end: 5 + raw.length, parameters: { path: "writer’s draft.pdf" } },
    ]);
  });

  it.each(["123=report.pdf", "path=  ", 'path="one.pdf"purpose=source'])(
    "locates malformed parameter text %s without blocking a following valid directive",
    (parameters) => {
      const bad = `::cite{${parameters}}`;
      const good = "::cite{path=valid.pdf}";
      expect(extractAssistantDirectives(`${bad} ${good}`, name)).toEqual([
        { name, raw: bad, start: 0, end: bad.length, parameters: null },
        {
          name,
          raw: good,
          start: bad.length + 1,
          end: bad.length + 1 + good.length,
          parameters: { path: "valid.pdf" },
        },
      ]);
    },
  );

  it("preserves an unmatched backtick as prose but excludes the HTML code span from tail buffering", () => {
    const source = "literal `` then <CODE class=sample>::cite{path=demo.pdf</CODE>";
    const protectedRanges = findMarkdownCodeRanges(source);
    expect(protectedRanges.map(([start, end]) => source.slice(start, end))).toEqual([
      "<CODE class=sample>::cite{path=demo.pdf</CODE>",
    ]);
    expect(findUnclosedAssistantDirectiveStart(source, name, protectedRanges)).toBeNull();
  });

  it.each([":cite", ":::cite"])(
    "buffers whitespace after the compatible name %s, until prose arrives",
    (prefix) => {
      const options = { singleColonDirectiveNames: [name], tripleColonDirectiveNames: [name] };
      const text = `Read ${prefix} \t`;
      expect(findAssistantDirectivePrefixStart(text, [name], [], options)).toBe(5);
      expect(
        findAssistantDirectivePrefixStart(`${text}report.pdf`, [name], [], options),
      ).toBeNull();
    },
  );
});
