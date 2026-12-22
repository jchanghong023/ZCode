import { describe, expect, it } from "bun:test";
import { readRawToolCallFileSummaries } from "../../../packages/ui/src/ToolCallBlocks/fileSummaries.js";
import { getPlainTextPatchPreview } from "../../../packages/ui/src/lib/patchDiffPreview.js";

const path = "src/config.toml";

describe("file change summaries from legacy tool snapshots", () => {
  it("uses the completed content object rather than the requested Write operation", () => {
    const raw = {
      status: "completed",
      content: { text: " ", content: "Removed the obsolete config" },
      rawInput: { file_path: path, content: "one\ntwo" },
    };

    expect(readRawToolCallFileSummaries(raw, { toolName: "Write", raw })).toMatchObject([
      {
        path,
        actionLabel: "Deleted",
        operationKind: "delete",
        changeStat: { added: 0, removed: 2 },
        patch: null,
      },
    ]);
  });

  it.each([
    { kind: "updated file" },
    { kind: " ", title: "updated config" },
    { kind: " ", title: " ", rawInput: { path, description: " ", operation: "updated" } },
  ])("recovers the edit action from a legacy record: %j", (legacy) => {
    const raw = {
      ...legacy,
      status: "completed",
      content: [null, { type: "text", text: "…" }],
      rawOutput: { filePath: path },
    };
    expect(readRawToolCallFileSummaries(raw, { toolName: "ApplyPatch", raw })).toMatchObject([
      {
        path,
        actionLabel: "Edited",
        operationKind: "update",
      },
    ]);
  });

  it("preserves the shared line and maps both sides of a shifted snapshot against the original file", () => {
    const raw = { rawOutput: { filePath: path, oldText: "remove\nkeep", newText: "keep\nappend" } };
    const summaries = readRawToolCallFileSummaries(raw, { toolName: "Edit", raw });

    expect(summaries).toMatchObject([
      {
        path,
        operationKind: "edit",
        changeStat: { added: 1, removed: 1 },
        patchLineNumbersKnown: true,
      },
    ]);
    const [summary] = summaries;
    expect(getPlainTextPatchPreview(summary!.patch!, summary!.patchLineNumbersKnown)).toEqual({
      lines: ["-remove", " keep", "+append"],
      lineNumbers: [
        { oldLineNumber: 1, newLineNumber: null },
        { oldLineNumber: 2, newLineNumber: 1 },
        { oldLineNumber: null, newLineNumber: 2 },
      ],
    });
  });

  it("does not invent an operation from an ApplyPatch path without change evidence", () => {
    expect(
      readRawToolCallFileSummaries(undefined, {
        toolName: "ApplyPatch",
        input: { path, description: "…" },
      }),
    ).toEqual([]);
  });

  it("does not give an empty-to-empty edit an expandable patch", () => {
    expect(
      readRawToolCallFileSummaries(undefined, {
        toolName: "Edit",
        input: { path, oldText: "", newText: "" },
      }),
    ).toMatchObject([
      { path, actionLabel: "Edited", changeStat: { added: 0, removed: 0 }, patch: null },
    ]);
  });
});
