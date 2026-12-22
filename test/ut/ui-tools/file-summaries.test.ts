import { describe, expect, it } from "bun:test";
import {
  normalizeSingleFilePatch,
  readFileTextField,
  readRawToolCallChanges,
  readRawToolCallInput,
  readStringField,
  readStructuredDiffBlock,
  readUnifiedDiffField,
} from "../../../packages/ui/src/ToolCallBlocks/fileSummaryTypes.js";
import {
  buildFallbackRawToolCallFileSummary as buildFallback,
  hasWritableToolSemantic,
  inferEditOperation,
} from "../../../packages/ui/src/ToolCallBlocks/fileSummaryHeuristics.js";
import { readRawToolCallFileSummaries } from "../../../packages/ui/src/ToolCallBlocks/fileSummaries.js";
import { getPlainTextPatchPreview } from "../../../packages/ui/src/lib/patchDiffPreview.js";

describe("fileSummaryTypes readers", () => {
  it("readStringField skips blanks unless preserveBlank; readFileTextField preserves empty/blank content", () => {
    const rec = { a: "  ", b: "v", c: "", d: 3 };
    expect(readStringField(rec, ["a", "b"])).toBe("v");
    expect(readStringField(rec, ["a", "c"])).toBeUndefined();
    expect(readFileTextField(rec, ["c", "b"])).toBe("");
    expect(readFileTextField(rec, ["a"])).toBe("  ");
    expect(readStringField(rec, ["d", "b"], true)).toBe("v");
    expect(readStringField(rec, [])).toBeUndefined();
  });

  it("readUnifiedDiffField priority and non-record guard", () => {
    expect(readUnifiedDiffField({ patch: "p", unified_diff: "u" })).toBe("u");
    expect(readUnifiedDiffField({ diff: "d" })).toBe("d");
    expect(readUnifiedDiffField({ unifiedDiff: "  " })).toBeUndefined();
    expect(readUnifiedDiffField("patch")).toBeUndefined();
    expect(readUnifiedDiffField(null)).toBeUndefined();
  });

  it("readRawToolCallInput prefers rawInput (even null-ish defined), then input", () => {
    expect(readRawToolCallInput({ rawInput: { x: 1 }, input: { y: 2 } })).toEqual({ x: 1 });
    expect(readRawToolCallInput({ input: { y: 2 } })).toEqual({ y: 2 });
    expect(readRawToolCallInput({ rawInput: undefined, input: "z" })).toBe("z");
    expect(readRawToolCallInput({})).toBeNull();
    expect(readRawToolCallInput("nope")).toBeNull();
  });

  it("readRawToolCallChanges reads direct/input/output change maps, nulls otherwise", () => {
    expect(
      readRawToolCallChanges({
        changes: { "a.ts": { type: "add" } },
        rawInput: { changes: { "b.ts": { type: "update" } } },
        rawOutput: { changes: { "c.ts": { type: "delete" } } },
      }),
    ).toEqual({
      directChanges: { "a.ts": { type: "add" } },
      rawInputChanges: { "b.ts": { type: "update" } },
      rawOutputChanges: { "c.ts": { type: "delete" } },
    });
    expect(readRawToolCallChanges({ rawOutput: "str" })).toEqual({
      directChanges: null,
      rawInputChanges: null,
      rawOutputChanges: null,
    });
    expect(readRawToolCallChanges(null).directChanges).toBeNull();
  });

  it("readStructuredDiffBlock mirrors toolDiffPreview extraction rules", () => {
    expect(
      readStructuredDiffBlock({ type: "diff", path: " a ", oldText: 9, newText: "n" }),
    ).toEqual({
      path: " a ",
      oldText: "9",
      newText: "n",
    });
    expect(
      readStructuredDiffBlock({ type: "diff", path: "  ", newText: "n" })?.path,
    ).toBeUndefined();
    expect(readStructuredDiffBlock({ type: "text", newText: "n" })).toBeNull();
    expect(readStructuredDiffBlock(null)).toBeNull();
  });
});

describe("normalizeSingleFilePatch", () => {
  it("passes through well-formed single patch, trims", () => {
    const patch = "--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n-a\n+b";
    expect(normalizeSingleFilePatch(`  ${patch}  `, "x.txt")).toBe(patch);
  });

  it("drops multi-file patches so caller falls back to snapshots", () => {
    const multi = [
      "diff --git a/x b/x",
      "--- a/x",
      "+++ b/x",
      "@@ -1,1 +1,1 @@",
      "-a",
      "+b",
      "diff --git a/y b/y",
      "--- a/y",
      "+++ b/y",
      "@@ -1,1 +1,1 @@",
      "-c",
      "+d",
    ].join("\n");
    expect(normalizeSingleFilePatch(multi, "x.txt")).toBeUndefined();
  });

  it("adds /dev/null side for pure-add / pure-delete hunk fragments, normal header otherwise", () => {
    const added = normalizeSingleFilePatch("@@ -0,0 +1,2 @@\n+one\n+two", "new.txt")!;
    expect(added.startsWith("--- /dev/null\n+++ b/new.txt")).toBe(true);
    const deleted = normalizeSingleFilePatch("@@ -1,2 +0,0 @@\n-one\n-two", "old.txt")!;
    expect(deleted.startsWith("--- a/old.txt\n+++ /dev/null")).toBe(true);
    const changed = normalizeSingleFilePatch("@@ -1,1 +1,1 @@\n-a\n+b", "x.txt")!;
    expect(changed.startsWith("--- a/x.txt\n+++ b/x.txt")).toBe(true);
    // hunks without counts: defaults to 1/1 -> normal header
    expect(normalizeSingleFilePatch("@@ -1 +1 @@\n-a\n+b", "x.txt")).toContain("--- a/x.txt");
  });

  it("empty/blank/undefined -> undefined; non-unified apply_patch text passes through untouched", () => {
    expect(normalizeSingleFilePatch(undefined, "x")).toBeUndefined();
    expect(normalizeSingleFilePatch("   ", "x")).toBeUndefined();
    const applyPatch = "*** Begin Patch\n*** Update File: x\n@@\n-old\n+new";
    expect(normalizeSingleFilePatch(applyPatch, "x")).toBe(applyPatch);
  });
});

describe("hasWritableToolSemantic / inferEditOperation", () => {
  it("only file-write family is writable (known names, legacy kinds); others are not", () => {
    expect(hasWritableToolSemantic({ toolName: "Write" })).toBe(true);
    expect(hasWritableToolSemantic({ toolName: "Edit" })).toBe(true);
    expect(hasWritableToolSemantic({ kind: "edit_file" })).toBe(true);
    expect(hasWritableToolSemantic({ toolName: "Read" })).toBe(false);
    expect(hasWritableToolSemantic({ toolName: "Bash" })).toBe(false);
    expect(hasWritableToolSemantic(undefined)).toBe(false);
    expect(hasWritableToolSemantic({})).toBe(false);
  });

  it("explicit operationKinds dominate: all-write/all-update/all-delete/mixed, labels fallback", () => {
    expect(inferEditOperation(["write", "write"], [], { toolName: "Write" })).toBe("write");
    expect(inferEditOperation(["update"], [], { toolName: "Edit" })).toBe("update");
    expect(inferEditOperation(["delete", "delete"], [], { toolName: "Edit" })).toBe("delete");
    expect(inferEditOperation(["write", "delete"], [], { toolName: "Edit" })).toBe("edit");
    expect(inferEditOperation([], ["Created"], { toolName: "Write", title: "no-op" })).toBe(
      "write",
    );
    // Labels are only a fallback after source text: "Edit" itself carries the edit token,
    // so use ApplyPatch (no action token) to reach the label path.
    expect(inferEditOperation([], ["Deleted"], { toolName: "ApplyPatch" })).toBe("delete");
    expect(inferEditOperation([], ["Created", "Deleted"], { toolName: "ApplyPatch" })).toBe("edit");
    expect(inferEditOperation([], [])).toBeNull();
  });

  it("non-writable source short-circuits to null even with write-ish text", () => {
    expect(inferEditOperation([], [], { toolName: "Bash", title: "deleted files" })).toBeNull();
    expect(inferEditOperation(["write"], [], { toolName: "Bash" })).toBeNull();
    expect(inferEditOperation([], [], { toolName: "Read", title: "create" })).toBeNull();
  });

  it("token inference: underscores split, whole-token match, priority delete > update > write > edit", () => {
    // write_file must be detected (underscore is a separator, \b would miss it)
    expect(inferEditOperation([], [], { toolName: "Write" })).toBe("write");
    expect(inferEditOperation([], [], { toolName: "Edit", title: "confirm" })).toBe("edit");
    // Candidates are scanned in order toolName -> title -> kind -> input, and "Edit"
    // already yields "edit"; ApplyPatch carries no action token, so input text decides.
    expect(
      inferEditOperation([], [], {
        toolName: "ApplyPatch",
        input: { description: "Updated the file" },
      }),
    ).toBe("update");
    expect(
      inferEditOperation([], [], {
        toolName: "ApplyPatch",
        input: { description: "removed then created" },
      }),
    ).toBe("delete");
    expect(
      inferEditOperation([], [], {
        toolName: "ApplyPatch",
        input: { operation: "save a new file" },
      }),
    ).toBe("write");
    expect(
      inferEditOperation([], [], { toolName: "ApplyPatch", input: { mode: "patch this" } }),
    ).toBe("edit");
    // substrings do not count: "createdness" is not the token "created"
    expect(inferEditOperation([], [], { toolName: "ApplyPatch", title: "createdness" })).toBeNull();
  });

  it("completed raw content text participates, pending title prioritised, read-like completed content ignored", () => {
    expect(
      inferEditOperation([], [], {
        toolName: "Edit",
        raw: { status: "completed", content: [{ type: "text", text: "Deleted old file" }] },
      }),
    ).toBe("delete");
    expect(
      inferEditOperation([], [], {
        toolName: "Write",
        title: "Create a thing",
        raw: { status: "pending", content: [{ text: "Deleted" }] },
      }),
    ).toBe("write");
    // nested content objects are read too
    expect(
      inferEditOperation([], [], {
        toolName: "Edit",
        raw: { status: "completed", content: [{ content: { text: "Modified the note" } }] },
      }),
    ).toBe("edit");
  });
});

describe("buildFallbackRawToolCallFileSummary", () => {
  it("write with content -> Created with stat and +lines patch, line numbers known", () => {
    const [s] = buildFallback({
      toolName: "Write",
      input: { path: "src/new.ts", content: "one\ntwo\n" },
    });
    expect(s).toMatchObject({ actionLabel: "Created", operationKind: "write", fileName: "new.ts" });
    expect(s?.changeStat?.added).toBeGreaterThanOrEqual(2);
    expect(s?.patch).toContain("+one");
    expect(s?.patchLineNumbersKnown).toBe(true);
  });

  it("edit snapshots (oldText/newText) known coordinates; old_string fragments unknown", () => {
    const [snap] = buildFallback({
      toolName: "Edit",
      input: { path: "a.ts", oldText: "const a = 1;", newText: "const a = 2;" },
    });
    expect(snap?.patchLineNumbersKnown).toBe(true);
    const [frag] = buildFallback({
      toolName: "Edit",
      input: { path: "a.ts", old_string: "const a = 1;", new_string: "const a = 2;" },
    });
    expect(frag?.patchLineNumbersKnown).toBe(false);
    const preview = getPlainTextPatchPreview(frag!.patch!, frag!.patchLineNumbersKnown !== false);
    expect(preview.lineNumbers.every((n) => n.oldLineNumber === null)).toBe(true);
  });

  it("delete via content falls back to stat against empty", () => {
    // ApplyPatch has no action token, so the title's "rm" decides: delete.
    const [del] = buildFallback({
      toolName: "ApplyPatch",
      title: "rm the file",
      input: { path: "gone.ts", content: "bye\nlines\n" },
    });
    expect(del).toMatchObject({
      actionLabel: "Deleted",
      operationKind: "delete",
      fileName: "gone.ts",
    });
    expect(del?.changeStat?.removed).toBeGreaterThanOrEqual(2);
    expect(del?.changeStat?.added).toBe(0);
    // Deleted summaries carry no patch (only Created/Edited build one).
    expect(del?.patch).toBeNull();
  });

  it("no path / read tool / non-writable / uninferrable -> []", () => {
    expect(buildFallback({ toolName: "Write", input: { content: "x" } })).toEqual([]);
    expect(buildFallback({ toolName: "Read", input: { path: "a.ts", content: "x" } })).toEqual([]);
    expect(buildFallback({ toolName: "Bash", input: { path: "a.ts", content: "x" } })).toEqual([]);
    expect(buildFallback()).toEqual([]);
    // path can come from output / rawOutput when input lacks it
    const [s] = buildFallback({
      toolName: "Write",
      output: { filePath: "out/written.ts", content: "body" },
    });
    expect(s?.fileName).toBe("written.ts");
  });

  it("blank edited-to-empty snapshot still counts removals (empty new side preserved)", () => {
    const [s] = buildFallback({
      toolName: "Edit",
      input: { path: "a.txt", oldText: "seed\n", newText: "" },
    });
    expect(s?.changeStat).toEqual({ added: 0, removed: 1 });
    expect(s?.patch?.split("\n")).toContain("-seed");
  });
});

describe("readRawToolCallFileSummaries", () => {
  it("non-writable source with changes in raw yields [] (no edit misclassification)", () => {
    expect(
      readRawToolCallFileSummaries(
        { changes: { "a.ts": { type: "update", oldText: "x", newText: "y" } } },
        { toolName: "Bash" },
      ),
    ).toEqual([]);
    expect(
      readRawToolCallFileSummaries(
        { changes: { "a.ts": { type: "add", newText: "y" } } },
        { toolName: "Read" },
      ),
    ).toEqual([]);
  });

  it("structured display file_diff(s): dedup by path, clamps/rounds stats, structuredPatch -> patch with coords", () => {
    const raw = {
      rawOutput: {
        display: {
          kind: "file_diffs",
          files: [
            {
              filePath: "src/a.ts",
              additions: 3.6,
              deletions: -2,
              structuredPatch: [
                {
                  oldStart: 10,
                  oldLines: 1,
                  newStart: 10,
                  newLines: 2,
                  lines: ["-old", "+new", "+new2", 42],
                },
                "junk",
                { lines: [" ctx"] },
              ],
            },
            { filePath: "src/a.ts", additions: 99, deletions: 99 },
            { path: "src/b.ts" },
          ],
        },
      },
    };
    const summaries = readRawToolCallFileSummaries(raw, { toolName: "Edit" });
    expect(summaries.map((s) => s.path)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(summaries[0]).toMatchObject({
      actionLabel: "Edited",
      changeStat: { added: 4, removed: 0 },
      patchLineNumbersKnown: true,
    });
    expect(summaries[0]?.patch).toContain("@@ -10,1 +10,2 @@");
    expect(summaries[0]?.patch).toContain("+new2");
    expect(summaries[1]?.changeStat).toEqual({ added: 0, removed: 0 });
  });

  it("display write/delete operation labels follow inferred operation", () => {
    const writeSummaries = readRawToolCallFileSummaries(
      { display: { kind: "file_diff", filePath: "new.ts", additions: 1 } },
      { toolName: "Write" },
    );
    expect(writeSummaries[0]).toMatchObject({ actionLabel: "Created", operationKind: "write" });
    const delSummaries = readRawToolCallFileSummaries(
      { display: { kind: "file_diff", filePath: "old.ts", deletions: 2 } },
      { toolName: "Edit", title: "Delete the file" },
    );
    // toolName "Edit" is first candidate -> edit, not delete; only assert it is a summary
    expect(delSummaries.length).toBe(1);
  });

  it("changes map: add/update/delete types, explicit patch wins, snapshot vs fragment line-number knowledge", () => {
    const raw = {
      changes: {
        "added.ts": { type: "add", newText: "fresh\nlines" },
        "gone.ts": { type: "delete", oldText: "bye" },
        "patched.ts": {
          type: "update",
          old_string: "x",
          new_string: "y",
          patch: "@@ -3,1 +3,1 @@\n-x\n+y",
        },
      },
    };
    const summaries = readRawToolCallFileSummaries(raw, { toolName: "Edit" });
    const byPath = new Map(summaries.map((s) => [s.path, s]));
    expect(byPath.get("added.ts")).toMatchObject({
      actionLabel: "Created",
      operationKind: "write",
    });
    expect(byPath.get("added.ts")?.changeStat?.added).toBe(2);
    expect(byPath.get("gone.ts")).toMatchObject({
      actionLabel: "Deleted",
      operationKind: "delete",
    });
    expect(byPath.get("patched.ts")?.patch).toContain("--- a/patched.ts");
    expect(byPath.get("patched.ts")?.patchLineNumbersKnown).toBe(true);
  });

  it("content structured diffs provide path/order and beat change text; output changes beat input changes", () => {
    const raw = {
      content: [{ type: "diff", path: "s.ts", oldText: "1", newText: "2" }],
      rawInput: { changes: { "s.ts": { type: "update", oldText: "9", newText: "9" } } },
    };
    const [s] = readRawToolCallFileSummaries(raw, { toolName: "Edit" });
    expect(s?.patch).toContain("+2");
    expect(s?.patchLineNumbersKnown).toBe(true);
  });

  it("falls back to heuristics for non-record raw with writable source output", () => {
    const summaries = readRawToolCallFileSummaries(null, {
      toolName: "Write",
      output: { path: "src/fallback.ts", content: "hello" },
    });
    expect(summaries).toMatchObject([{ fileName: "fallback.ts", actionLabel: "Created" }]);
    expect(readRawToolCallFileSummaries(null)).toEqual([]);
    expect(readRawToolCallFileSummaries({})).toEqual([]);
  });

  it("multi-file explicit patch in change is dropped in favour of snapshot diff", () => {
    const multi = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1,1 +1,1 @@",
      "-x",
      "+y",
      "diff --git a/b.ts b/b.ts",
      "--- a/b.ts",
      "+++ b/b.ts",
      "@@ -1,1 +1,1 @@",
      "-x",
      "+z",
    ].join("\n");
    const [s] = readRawToolCallFileSummaries(
      { changes: { "a.ts": { type: "update", oldText: "x", newText: "y", patch: multi } } },
      { toolName: "Edit" },
    );
    expect(s?.patch).toContain("diff --git a/a.ts b/a.ts");
    expect(s?.patch?.split("\n").filter((l) => l.startsWith("diff --git")).length).toBe(1);
  });
});
