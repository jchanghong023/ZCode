import { describe, expect, it } from "bun:test";
import {
  buildUnifiedDiff,
  extractBeforeAfter,
  extractStructuredDiff,
} from "../../../packages/ui/src/lib/toolDiffPreview.js";
import {
  countPatchFileDiffs,
  getPatchPreviewLineContent,
  getPlainTextPatchPreview,
  parseTruncatedMarkerOmittedLineCount,
} from "../../../packages/ui/src/lib/patchDiffPreview.js";

describe("extractBeforeAfter", () => {
  it("accepts aliases and preserves empty-string sides (deletion)", () => {
    expect(extractBeforeAfter({ before: "a", after: "b" })).toEqual({ before: "a", after: "b" });
    expect(extractBeforeAfter({ old_string: "a", new_string: "" })).toEqual({
      before: "a",
      after: "",
    });
    expect(extractBeforeAfter({ oldText: " ", newText: "b" })).toEqual({ before: " ", after: "b" });
    expect(extractBeforeAfter({ oldContent: "a", newContent: "b" })).toEqual({
      before: "a",
      after: "b",
    });
  });
  it("rejects missing side, non-strings and non-records", () => {
    expect(extractBeforeAfter({ before: "a" })).toBeNull();
    expect(extractBeforeAfter({ before: 1, after: "b" })).toBeNull();
    expect(extractBeforeAfter("a")).toBeNull();
    expect(extractBeforeAfter(null)).toBeNull();
    expect(extractBeforeAfter([["a", "b"]])).toBeNull();
  });
});

describe("extractStructuredDiff", () => {
  it("reads direct block, defaults missing/null oldText, stringifies non-string oldText", () => {
    expect(
      extractStructuredDiff({ type: "diff", path: " a.ts ", oldText: "x", newText: "y" }),
    ).toEqual({
      path: " a.ts ",
      oldText: "x",
      newText: "y",
    });
    expect(extractStructuredDiff({ type: "diff", newText: "y" })).toEqual({
      oldText: "",
      newText: "y",
    });
    expect(extractStructuredDiff({ type: "diff", oldText: null, newText: "y" })?.oldText).toBe("");
    expect(extractStructuredDiff({ type: "diff", oldText: 42, newText: "y" })?.oldText).toBe("42");
    expect(extractStructuredDiff({ type: "diff", oldText: "x", newText: 1 })).toBeNull();
  });
  it("searches content array, first match wins, rejects non-diffs", () => {
    expect(
      extractStructuredDiff({
        content: [
          { type: "text", text: "hi" },
          { type: "diff", path: "b", newText: "n" },
        ],
      }),
    ).toMatchObject({ path: "b", newText: "n" });
    expect(extractStructuredDiff({ content: "nope" })).toBeNull();
    expect(extractStructuredDiff({ type: "text", newText: "y" })).toBeNull();
  });
});

describe("buildUnifiedDiff", () => {
  it("creates /dev/null headers for created and deleted files", () => {
    expect(buildUnifiedDiff("", "one\ntwo", "a.txt")).toContain("--- /dev/null");
    expect(buildUnifiedDiff("", "one\ntwo", "a.txt")).toContain("+++ b/a.txt");
    expect(buildUnifiedDiff("one", "", "a.txt")).toContain("+++ /dev/null");
    expect(buildUnifiedDiff("one", "", "a.txt")).toContain("-one");
  });

  it("keeps common prefix/suffix as context and emits additions before deletions in a hunk (LCS tie-break)", () => {
    const patch = buildUnifiedDiff("a\nb\nc", "a\nB\nc", "a.txt")!;
    expect(patch.startsWith("diff --git a/a.txt b/a.txt")).toBe(true);
    expect(patch).toContain("@@ -1,3 +1,3 @@");
    expect(patch.split("\n").slice(4)).toEqual([" a", "+B", "-b", " c"]);
  });

  it("identical texts yield a context-only patch with headers, empty texts yield headers only", () => {
    expect(buildUnifiedDiff("same", "same", "a.txt")!.split("\n")).toContain(" same");
    const empty = buildUnifiedDiff("", "", "a.txt")!;
    expect(empty).toContain("@@ -0,0 +0,0 @@");
  });

  it("a removed SQL comment line does not look like a second file header", () => {
    const patch = buildUnifiedDiff("-- old comment\nkeep", "keep", "q.sql")!;
    expect(countPatchFileDiffs(patch)).toBe(1);
    expect(patch.split("\n")).toContain("--- old comment");
  });

  it("contextLines trims context, floors and clamps negatives, ignores non-finite", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line-${i}`).join("\n");
    const after = before.replace("line-10", "CHANGED");
    const limited = buildUnifiedDiff(before, after, "a.txt", { contextLines: 2 })!;
    const lines = limited.split("\n");
    expect(lines).toContain("+CHANGED");
    expect(lines.filter((l) => l.startsWith(" ")).length).toBeLessThanOrEqual(4);
    expect(lines.some((l) => l === " line-2")).toBe(false);
    // 0 context: only the change
    const zero = buildUnifiedDiff(before, after, "a.txt", { contextLines: 0 })!;
    expect(zero.split("\n").filter((l) => l.startsWith(" "))).toEqual([]);
    // fractional floored, negative clamped to 0, NaN treated as unlimited (full context present)
    const frac = buildUnifiedDiff("a\nb\nc\nd", "a\nB\nc\nd", "a.txt", { contextLines: 1.9 })!;
    expect(frac.split("\n").filter((l) => l.startsWith(" ")).length).toBe(2);
    const inf = buildUnifiedDiff("a\nb", "a\nB", "a.txt", {
      contextLines: Number.POSITIVE_INFINITY,
    })!;
    expect(inf).toContain(" a");
    expect(inf).toContain("@@ -1,2 +1,2 @@");
  });

  it("large-segment fallback anchors on unique lines instead of deleting everything", () => {
    // >60k LCS cells forces the anchor path: before 300 lines, after 300 lines mostly changed at ends
    const beforeLines = Array.from({ length: 300 }, (_, i) => `common-${i}`);
    const afterLines = [...beforeLines];
    afterLines[0] = "CHANGED-FIRST";
    afterLines[299] = "CHANGED-LAST";
    const patch = buildUnifiedDiff(beforeLines.join("\n"), afterLines.join("\n"), "big.txt")!;
    expect(patch).toContain("-common-0");
    expect(patch).toContain("+CHANGED-FIRST");
    expect(patch).toContain("-common-299");
    // unique middle anchors survive as context, not as delete+add pairs
    expect(patch.split("\n")).toContain(" common-150");
    expect(patch.split("\n")).not.toContain("-common-150");
  });

  it("pure insertion/deletion in the middle keeps surrounding context", () => {
    const ins = buildUnifiedDiff("a\nc", "a\nb\nc", "x")!;
    expect(ins.split("\n").slice(4)).toEqual([" a", "+b", " c"]);
    const del = buildUnifiedDiff("a\nb\nc", "a\nc", "x")!;
    expect(del.split("\n").slice(4)).toEqual([" a", "-b", " c"]);
  });
});

describe("countPatchFileDiffs", () => {
  it("counts git headers, header pairs, defaults omitted counts to 1", () => {
    expect(countPatchFileDiffs("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b")).toBe(
      1,
    );
    const two = [
      "--- a/x",
      "+++ b/x",
      "@@ -1,1 +1,1 @@",
      "-a",
      "+b",
      "--- a/y",
      "+++ b/y",
      "@@ -1 +1 @@",
      "-c",
      "+d",
    ].join("\n");
    expect(countPatchFileDiffs(two)).toBe(2);
    expect(countPatchFileDiffs("plain text")).toBe(0);
    expect(countPatchFileDiffs("")).toBe(0);
    // header pair without hunk is not a file diff
    expect(countPatchFileDiffs("--- a/x\n+++ b/x\nno hunk here")).toBe(0);
  });

  it("does not eat the next file header when hunk counts overrun (LLM off-by-one)", () => {
    // first hunk claims 5 old lines but only 2 body lines before next file header
    const patch = [
      "--- a/x",
      "+++ b/x",
      "@@ -1,5 +1,1 @@",
      "-a",
      "+b",
      "--- a/y",
      "+++ b/y",
      "@@ -1,1 +1,1 @@",
      "-c",
      "+d",
    ].join("\n");
    expect(countPatchFileDiffs(patch)).toBe(2);
  });

  it("truncated hunk after a header still counts conservatively, bad body lines stop the hunk", () => {
    expect(countPatchFileDiffs("--- a/x\n+++ b/x\n@@ -1,9 +1,9 @@\n-a")).toBe(1);
    expect(countPatchFileDiffs("--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n???")).toBe(1);
  });

  it("handles CRLF and no-newline markers inside hunks", () => {
    const patch =
      "--- a/x\r\n+++ b/x\r\n@@ -1,1 +1,1 @@\r\n-a\r\n+b\r\n\\ No newline at end of file";
    expect(countPatchFileDiffs(patch)).toBe(1);
  });
});

describe("getPlainTextPatchPreview beyond existing coverage", () => {
  it("metadata-only patch keeps meaningful lines unnumbered and drops headers/index/blanks", () => {
    const preview = getPlainTextPatchPreview(
      [
        "diff --git a/x b/y",
        "index 123..456",
        "similarity index 90%",
        "rename from x",
        "rename to y",
        "--- a/x",
        "+++ b/y",
        "",
      ].join("\n"),
    );
    expect(preview.lines).toEqual(["similarity index 90%", "rename from x", "rename to y"]);
    expect(
      preview.lineNumbers.every((n) => n.oldLineNumber === null && n.newLineNumber === null),
    ).toBe(true);
  });

  it("empty patch yields a single empty unnumbered line", () => {
    expect(getPlainTextPatchPreview("")).toEqual({
      lines: [""],
      lineNumbers: [{ oldLineNumber: null, newLineNumber: null }],
    });
  });

  it("trailing blank body lines are trimmed but interior blanks stay", () => {
    const preview = getPlainTextPatchPreview("@@ -1,3 +1,3 @@\n a\n\n-b\n+c\n\n");
    // interior empty line is an unnumbered body line; trailing empties removed
    expect(preview.lines.at(-1)).toBe("+c");
    expect(preview.lines).toContain("");
  });

  it("truncation keeps head+tail with marker counting omitted lines, marker unnumbered", () => {
    const body = Array.from({ length: 900 }, (_, i) => ` line-${i + 1}`);
    const preview = getPlainTextPatchPreview(["@@ -1,900 +1,900 @@", ...body].join("\n"));
    expect(preview.lines.length).toBe(800);
    const marker = preview.lines.findIndex((l) => l.includes("__ZCODE_DIFF_TRUNCATED__"));
    expect(marker).toBeGreaterThan(0);
    expect(parseTruncatedMarkerOmittedLineCount(preview.lines[marker]!)).toBe(900 - 799);
    expect(preview.lines[0]).toBe(" line-1");
    expect(preview.lines.at(-1)).toBe(" line-900");
    expect(preview.lineNumbers.at(-1)).toEqual({ oldLineNumber: 900, newLineNumber: 900 });
  });

  it("parseTruncatedMarkerOmittedLineCount rejects malformed markers", () => {
    expect(parseTruncatedMarkerOmittedLineCount("\\ __ZCODE_DIFF_TRUNCATED__:7")).toBe(7);
    expect(parseTruncatedMarkerOmittedLineCount("\\ __ZCODE_DIFF_TRUNCATED__:0")).toBeNull();
    expect(parseTruncatedMarkerOmittedLineCount("\\ __ZCODE_DIFF_TRUNCATED__:-3")).toBeNull();
    expect(parseTruncatedMarkerOmittedLineCount("\\ __ZCODE_DIFF_TRUNCATED__:abc")).toBeNull();
    expect(parseTruncatedMarkerOmittedLineCount(" __ZCODE_DIFF_TRUNCATED__:7")).toBeNull();
    expect(parseTruncatedMarkerOmittedLineCount("")).toBeNull();
  });

  it("getPatchPreviewLineContent strips exactly one diff prefix", () => {
    expect(getPatchPreviewLineContent("+added")).toBe("added");
    expect(getPatchPreviewLineContent("-removed")).toBe("removed");
    expect(getPatchPreviewLineContent(" context")).toBe("context");
    expect(getPatchPreviewLineContent("++double")).toBe("+double");
    expect(getPatchPreviewLineContent("plain")).toBe("plain");
    expect(getPatchPreviewLineContent("")).toBe("");
  });

  it("lines before first hunk are ignored once a hunk exists; body lines starting with -- are kept", () => {
    const preview = getPlainTextPatchPreview(
      [
        "preamble junk",
        "--- a/x",
        "+++ b/x",
        "@@ -5,2 +5,2 @@",
        "--- not a header",
        "+++ also body",
      ].join("\n"),
    );
    expect(preview.lines).toEqual(["--- not a header", "+++ also body"]);
    expect(preview.lineNumbers).toEqual([
      { oldLineNumber: 5, newLineNumber: null },
      { oldLineNumber: null, newLineNumber: 5 },
    ]);
  });
});
