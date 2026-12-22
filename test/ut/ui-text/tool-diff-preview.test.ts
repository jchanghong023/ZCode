import { describe, expect, it } from "bun:test";
import { getPlainTextPatchPreview } from "../../../packages/ui/src/lib/patchDiffPreview.js";
import {
  buildUnifiedDiff,
  extractStructuredDiff,
} from "../../../packages/ui/src/lib/toolDiffPreview.js";

describe("tool diff previews", () => {
  it("does not advertise a patch when the content array has no usable diff block", () => {
    expect(
      extractStructuredDiff({ content: [null, { type: "diff", oldText: "old", newText: 42 }] }),
    ).toBeNull();
  });

  it.each([
    {
      before: "head\ntail",
      after: "head\nextra\ntail",
      line: "+extra",
      oldLineNumber: null,
      newLineNumber: 2,
    },
    {
      before: "head\nextra\ntail",
      after: "head\ntail",
      line: "-extra",
      oldLineNumber: 2,
      newLineNumber: null,
    },
  ])(
    "numbers the changed side of a context-free hunk ($line)",
    ({ before, after, line, oldLineNumber, newLineNumber }) => {
      const patch = buildUnifiedDiff(before, after, "notes.txt", { contextLines: 0 });
      expect(getPlainTextPatchPreview(patch!)).toEqual({
        lines: [line],
        lineNumbers: [{ oldLineNumber, newLineNumber }],
      });
    },
  );

  it("accounts for every line when a large replacement has no unique anchors", () => {
    const before = Array.from({ length: 246 }, () => "redacted");
    const after = Array.from({ length: 246 }, () => "restored");
    const patch = buildUnifiedDiff(before.join("\n"), after.join("\n"), "bulk.txt");
    const preview = getPlainTextPatchPreview(patch!);
    expect(preview.lines).toEqual([
      ...before.map((line) => `-${line}`),
      ...after.map((line) => `+${line}`),
    ]);
    expect(preview.lineNumbers[245]).toEqual({ oldLineNumber: 246, newLineNumber: null });
    expect(preview.lineNumbers.at(-1)).toEqual({ oldLineNumber: null, newLineNumber: 246 });
  });

  it("preserves stationary lines in a large diff even when an otherwise unique line was moved", () => {
    const stable = Array.from({ length: 244 }, (_, index) => `section ${index}`);
    const before = ["old heading", "moved paragraph", ...stable, "old footer"];
    const after = ["new heading", ...stable, "moved paragraph", "new footer"];
    const patch = buildUnifiedDiff(before.join("\n"), after.join("\n"), "outline.md");
    const preview = getPlainTextPatchPreview(patch!);
    expect(preview.lines.filter((line) => line.startsWith(" "))).toEqual(
      stable.map((line) => ` ${line}`),
    );
    expect(
      preview.lines.filter((line) => line.startsWith("-")).map((line) => line.slice(1)),
    ).toEqual(["old heading", "moved paragraph", "old footer"]);
    expect(
      preview.lines.filter((line) => line.startsWith("+")).map((line) => line.slice(1)),
    ).toEqual(["new heading", "moved paragraph", "new footer"]);
  });
});
