import { expect, it } from "bun:test";
import { buildFallbackRawToolCallFileSummary } from "../../../packages/ui/src/ToolCallBlocks/fileSummaryHeuristics.js";
import { getPlainTextPatchPreview } from "../../../packages/ui/src/lib/patchDiffPreview.js";

const patch = [
  "diff --git a/file.txt b/file.txt",
  "--- a/file.txt",
  "+++ b/file.txt",
  "@@ -40,3 +40,4 @@",
  " keep-40",
  "-old-41",
  "+new-41",
  "+new-42",
  " keep-43",
  "@@ -90,2 +91,2 @@",
  " keep-90",
  "-old-91",
  "+new-91",
].join("\n");

it("counts each hunk from its own file coordinates", () => {
  const preview = getPlainTextPatchPreview(patch);

  expect(preview.lineNumbers).toEqual([
    { oldLineNumber: 40, newLineNumber: 40 },
    { oldLineNumber: 41, newLineNumber: null },
    { oldLineNumber: null, newLineNumber: 41 },
    { oldLineNumber: null, newLineNumber: 42 },
    { oldLineNumber: 42, newLineNumber: 43 },
    { oldLineNumber: 90, newLineNumber: 91 },
    { oldLineNumber: 91, newLineNumber: null },
    { oldLineNumber: null, newLineNumber: 92 },
  ]);
  expect(preview.lines).toEqual([
    " keep-40",
    "-old-41",
    "+new-41",
    "+new-42",
    " keep-43",
    " keep-90",
    "-old-91",
    "+new-91",
  ]);
});

it("numbers a created file only on the new side", () => {
  const preview = getPlainTextPatchPreview(
    ["--- /dev/null", "+++ b/new.txt", "@@ -0,0 +1,2 @@", "+first", "+second"].join("\n"),
  );

  expect(preview.lineNumbers).toEqual([
    { oldLineNumber: null, newLineNumber: 1 },
    { oldLineNumber: null, newLineNumber: 2 },
  ]);
});

it("keeps fragments without trusted start out of file numbering", () => {
  const preview = getPlainTextPatchPreview(
    ["@@ -1,1 +1,1 @@", "-old fragment", "+new fragment"].join("\n"),
    false,
  );

  expect(preview.lines).toEqual(["-old fragment", "+new fragment"]);
  expect(preview.lineNumbers).toEqual([
    { oldLineNumber: null, newLineNumber: null },
    { oldLineNumber: null, newLineNumber: null },
  ]);
});

it("distinguishes snapshots from local replacement fragments", () => {
  const [snapshot] = buildFallbackRawToolCallFileSummary({
    toolName: "edit",
    input: { path: "src/a.ts", oldText: "const a = 1;", newText: "const a = 2;" },
  });
  expect(snapshot?.patch).toContain("+const a = 2;");
  expect(snapshot?.patchLineNumbersKnown).toBe(true);

  const [fragment] = buildFallbackRawToolCallFileSummary({
    toolName: "edit",
    input: { path: "src/a.ts", old_string: "const a = 1;", new_string: "const a = 2;" },
  });
  expect(fragment?.patch).toContain("+const a = 2;");
  expect(fragment?.patchLineNumbersKnown).toBe(false);
  const preview = getPlainTextPatchPreview(
    fragment!.patch!,
    fragment!.patchLineNumbersKnown !== false,
  );
  expect(preview.lineNumbers.every((line) => line.oldLineNumber === null)).toBe(true);
  expect(preview.lineNumbers.every((line) => line.newLineNumber === null)).toBe(true);
});

it("does not number metadata, no-newline notices or truncation markers", () => {
  const metadata = getPlainTextPatchPreview(["rename from a.txt", "rename to b.txt"].join("\n"));
  expect(metadata.lineNumbers.every((line) => line.oldLineNumber === null)).toBe(true);
  expect(metadata.lineNumbers.every((line) => line.newLineNumber === null)).toBe(true);

  const noNewline = getPlainTextPatchPreview(
    ["@@ -7,1 +7,1 @@", "-old", "+new", "\\ No newline at end of file"].join("\n"),
  );
  expect(noNewline.lineNumbers.at(-1)).toEqual({ oldLineNumber: null, newLineNumber: null });

  const longHunk = [
    "--- a/file.txt",
    "+++ b/file.txt",
    "@@ -1,900 +1,900 @@",
    ...Array.from({ length: 900 }, (_, index) => ` line-${index + 1}`),
  ].join("\n");
  const truncated = getPlainTextPatchPreview(longHunk);
  const markerIndex = truncated.lines.findIndex((line) =>
    line.includes("__ZCODE_DIFF_TRUNCATED__"),
  );
  expect(markerIndex).toBeGreaterThan(0);
  expect(truncated.lineNumbers[markerIndex]).toEqual({
    oldLineNumber: null,
    newLineNumber: null,
  });
  expect(truncated.lineNumbers.at(-1)).toEqual({ oldLineNumber: 900, newLineNumber: 900 });
});
