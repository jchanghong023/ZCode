import { describe, expect, it } from "bun:test";
import {
  countPatchFileDiffs,
  getPlainTextPatchPreview,
} from "../../../packages/ui/src/lib/patchDiffPreview.js";
import {
  findMarkdownCodeRanges,
  overlapsAssistantTextRanges,
} from "../../../packages/ui/src/lib/assistantDirectiveParser.js";
import { extractAssistantFileReferences } from "../../../packages/ui/src/lib/assistantFileReferences.js";
import { buildAssistantPreviewCardsFromReferences } from "../../../packages/ui/src/lib/assistantPreviewCards.js";
import { getToolCallCodePreview } from "../../../packages/ui/src/lib/codeViewer.js";
import { readRawToolCallFileSummaries } from "../../../packages/ui/src/ToolCallBlocks/fileSummaries.js";
import { resolveToolCallIdentity } from "../../../packages/ui/src/lib/toolIdentity.js";
import { buildNodeReplDisplayModel } from "../../../packages/ui/src/lib/nodeReplToolDisplay.js";
import type { TaskChatToolCall } from "../../../packages/ui/src/lib/taskChatMessageTypes.js";

const WS = "F:/work";
function call(patch: Partial<TaskChatToolCall>): TaskChatToolCall {
  return { toolId: "t", kind: "read", status: "completed", input: undefined, ...patch };
}

describe("patch preview edge branches", () => {
  it("header-only patch falls back to a single empty line", () => {
    expect(getPlainTextPatchPreview("--- a/x\n+++ b/x")).toEqual({
      lines: [""],
      lineNumbers: [{ oldLineNumber: null, newLineNumber: null }],
    });
    expect(getPlainTextPatchPreview("diff --git a/x b/x")).toEqual({
      lines: [""],
      lineNumbers: [{ oldLineNumber: null, newLineNumber: null }],
    });
  });

  it("hunk body over-consumption and unknown body lines stop file counting at the truncated file", () => {
    // body has more deletions than the hunk declares -> remaining goes negative -> no valid hunk
    expect(countPatchFileDiffs("--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n-a\n-b\n+c")).toBe(1);
    expect(
      countPatchFileDiffs(
        "--- a/x\n+++ b/x\n@@ -1,2 +1,1 @@\n-a\n\\ No newline at end of file\n+b",
      ),
    ).toBe(1);
    // second file after a well-formed first file is still counted when first hunk body is exact
    const two =
      "--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n-a\n+b\n--- a/y\n+++ b/y\n@@ -1,1 +1,1 @@\n-c\n+d";
    expect(countPatchFileDiffs(two)).toBe(2);
  });
});

describe("markdown code ranges tilde fences", () => {
  it("tilde fence closes only on same-or-longer tilde run, not backticks", () => {
    const content = "~~~ts\ncode\n```\nstill code\n~~~~\nafter `x`";
    const ranges = findMarkdownCodeRanges(content);
    expect(
      overlapsAssistantTextRanges(content.indexOf("still"), content.indexOf("still") + 5, ranges),
    ).toBe(true);
    expect(
      overlapsAssistantTextRanges(content.indexOf("after"), content.indexOf("after") + 5, ranges),
    ).toBe(false);
    expect(
      overlapsAssistantTextRanges(content.indexOf("`x`") + 1, content.indexOf("`x`") + 2, ranges),
    ).toBe(true);
  });
});

describe("preview cards for non-pdf kinds and title cleaning", () => {
  it("office/video/audio references become file cards with kind-specific subtitle ids", () => {
    const content = "a.docx b.xlsx c.pptx d.mp4 e.mp3";
    const refs = extractAssistantFileReferences(content, WS);
    const cards = buildAssistantPreviewCardsFromReferences(content, WS, refs);
    const byKind = new Map(cards.flatMap((c) => (c.type === "file" ? [[c.kind, c] as const] : [])));
    expect(byKind.get("docx")).toMatchObject({
      subtitleId: "chat.previewCards.docx",
      title: "a.docx",
    });
    expect(byKind.get("xlsx")).toMatchObject({ subtitleId: "chat.previewCards.xlsx" });
    expect(byKind.get("pptx")).toMatchObject({ subtitleId: "chat.previewCards.pptx" });
    expect(byKind.get("video")).toMatchObject({ subtitleId: "chat.previewCards.video" });
    expect(byKind.get("audio")).toMatchObject({ subtitleId: "chat.previewCards.audio" });
  });

  it("localhost link titles: overlong or markup titles fall back to path leaf; invalid ports produce no card", () => {
    const longTitle = "x".repeat(90);
    const long = buildAssistantPreviewCardsFromReferences(
      `[${longTitle}](http://localhost:3000/page.html)`,
      WS,
      [],
    );
    expect(long[0]).toMatchObject({ title: "page.html" });
    const markup = buildAssistantPreviewCardsFromReferences(
      "[*star*](http://localhost:3000/app)",
      WS,
      [],
    );
    expect(markup[0]?.type).toBe("website");
    expect(markup[0]).not.toMatchObject({ title: "*star*" });
    expect(
      buildAssistantPreviewCardsFromReferences("go http://localhost:99999/ now", WS, []),
    ).toEqual([]);
    expect(buildAssistantPreviewCardsFromReferences("go http://localhost:0/ now", WS, [])).toEqual(
      [],
    );
  });
});

describe("codeViewer content field priority", () => {
  it("extracts content/result/value string fields from records in priority order", () => {
    expect(
      getToolCallCodePreview(
        call({ toolName: "Bash", output: { value: "V", result: "R", content: "C" } }),
        WS,
      ),
    ).toMatchObject({ type: "text", content: "C" });
    expect(
      getToolCallCodePreview(call({ toolName: "Bash", input: { fileContent: "FC" } }), WS),
    ).toMatchObject({ type: "text", content: "FC" });
    expect(
      getToolCallCodePreview(call({ toolName: "Bash", output: { code: "CODE" } }), WS),
    ).toMatchObject({ type: "text", content: "CODE" });
  });

  it("diff text in non-string fields: patch field of a record in input", () => {
    const preview = getToolCallCodePreview(
      call({ toolName: "Edit", input: { path: "x.ts", diff: "@@ -1,1 +1,1 @@\n-a\n+b" } }),
      WS,
    );
    expect(preview).toMatchObject({ type: "patch" });
  });
});

describe("file summaries remaining branches", () => {
  it("unknown change type defaults to edit; add-only and delete-only stats need one side only", () => {
    const [unknownType] = readRawToolCallFileSummaries(
      { changes: { "u.ts": { type: "rename", oldText: "a", newText: "b" } } },
      { toolName: "Edit" },
    );
    expect(unknownType).toMatchObject({ actionLabel: "Edited", operationKind: "edit" });
    const [addOnly] = readRawToolCallFileSummaries(
      { changes: { "n.ts": { type: "add", newText: "one\ntwo" } } },
      { toolName: "Write" },
    );
    expect(addOnly?.changeStat).toMatchObject({ added: 2, removed: 0 });
    const [delOnly] = readRawToolCallFileSummaries(
      { changes: { "o.ts": { type: "delete", oldText: "one" } } },
      { toolName: "Edit" },
    );
    expect(delOnly?.changeStat).toMatchObject({ added: 0, removed: 1 });
  });

  it("malformed display shapes are ignored and fall through to changes/fallback", () => {
    expect(
      readRawToolCallFileSummaries(
        {
          display: { kind: "file_diffs", files: "nope" },
          changes: { "a.ts": { type: "update", oldText: "x", newText: "y" } },
        },
        { toolName: "Edit" },
      ),
    ).toMatchObject([{ path: "a.ts" }]);
    expect(
      readRawToolCallFileSummaries(
        { display: { kind: "other", filePath: "z.ts" } },
        { toolName: "Write", output: { path: "w.ts", content: "c" } },
      ),
    ).toMatchObject([{ fileName: "w.ts" }]);
  });

  it("rawInput changes are used when direct changes absent; rawOutput changes beat rawInput", () => {
    const [fromInput] = readRawToolCallFileSummaries(
      { rawInput: { changes: { "i.ts": { type: "update", oldText: "1", newText: "2" } } } },
      { toolName: "Edit" },
    );
    expect(fromInput?.path).toBe("i.ts");
    const [fromOutput] = readRawToolCallFileSummaries(
      {
        rawInput: { changes: { "i.ts": { type: "update", oldText: "1", newText: "2" } } },
        rawOutput: { changes: { "i.ts": { type: "update", oldText: "1", newText: "22" } } },
      },
      { toolName: "Edit" },
    );
    expect(fromOutput?.patch).toContain("+22");
  });
});

describe("identity remaining legacy tokens", () => {
  it("todo/goal tokens via raw kind/title and ask via title", () => {
    expect(resolveToolCallIdentity({ raw: { title: "TodoWrite" } })).toMatchObject({
      family: "todo",
    });
    expect(resolveToolCallIdentity({ raw: { kind: "GoalUpdate" } })).toMatchObject({
      family: "goal",
    });
    expect(resolveToolCallIdentity({ title: "AskUserQuestion" })).toMatchObject({
      family: "ask-user-question",
    });
    expect(resolveToolCallIdentity({ raw: { kind: "todo_write" } }).family).toBe("todo");
  });
});

describe("nodeRepl display remaining branches", () => {
  it("src-only images keep empty base64; deeply nested errors unwrap; deep text beyond depth ignored", () => {
    const srcOnly = buildNodeReplDisplayModel(
      call({ output: { images: [{ src: "data:image/png;base64,AA", mimeType: "image/png" }] } }),
    );
    expect(srcOnly.images).toEqual([
      { base64: "", mimeType: "image/png", src: "data:image/png;base64,AA" },
    ]);

    const nestedError = buildNodeReplDisplayModel(
      call({
        status: "failed",
        output: { error: { error: { message: "deep fail", name: "RangeError" } } },
      }),
    );
    expect(nestedError.error).toEqual({ summary: "RangeError: deep fail" });

    let deep: Record<string, unknown> = { value: "too deep" };
    for (let i = 0; i < 8; i += 1) deep = { value: deep };
    const deepModel = buildNodeReplDisplayModel(call({ output: deep }));
    expect(deepModel.resultText).toBeUndefined();
  });

  it("empty/blank outputs yield no result text and no error when completed", () => {
    const model = buildNodeReplDisplayModel(
      call({ toolName: "js", input: { code: "  " }, output: "   " }),
    );
    expect(model.resultText).toBeUndefined();
    expect(model.error).toBeUndefined();
    expect(model.code).toBeUndefined();
  });
});
