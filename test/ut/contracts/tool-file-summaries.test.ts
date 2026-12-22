import { expect, it } from "bun:test";
import { projectTranscript } from "../../../packages/server/src/production/omp-transcript.js";
import { readRawToolCallFileSummaries } from "../../../packages/ui/src/ToolCallBlocks/fileSummaries.js";
import { buildReadSummary } from "../../../packages/ui/src/ToolCallBlocks/renderers/read.js";
import { FOLDER_FILE_ICON_SRC } from "../../../packages/ui/src/lib/fileDisplay.js";
import { toolCallRowToToolCallTreeNode } from "../../../packages/ui/src/v4/toolCallRowAdapter.js";

it.each([
  { before: "seed\n", after: "", added: 0, removed: 1, patchLine: "-seed" },
  { before: "", after: "new\n", added: 1, removed: 0, patchLine: "+new" },
  { before: "seed\n", after: "  \n", added: 1, removed: 1, patchLine: "+  " },
])("shows actual edit lines even when one side is blank: $patchLine", (entry) => {
  const { before, after, added, removed, patchLine } = entry;
  const [row] = projectTranscript(
    [
      { role: "user", content: "Edit the fixture" },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "edit", name: "edit" }],
      },
      {
        role: "toolResult",
        toolCallId: "edit",
        toolName: "edit",
        isError: false,
        // OMP keeps the before/after text in result details, not in the tool call arguments.
        details: { path: "fixture.txt", oldText: before, newText: after },
      },
    ],
    1,
  ).rows.filter((row) => row.kind === "toolCall");
  const { toolCall } = toolCallRowToToolCallTreeNode(row!);
  const [summary] = readRawToolCallFileSummaries(toolCall.raw, toolCall);
  expect(summary?.changeStat).toEqual({ added, removed });
  expect(summary?.patch?.split("\n")).toContain(patchLine);
});

it("shows the folder and keeps the requested path when reopening a native directory read", () => {
  const [row] = projectTranscript(
    [
      { role: "user", content: "Read the folder" },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "read", name: "read", arguments: { path: "checks" } }],
      },
      {
        role: "toolResult",
        toolCallId: "read",
        toolName: "read",
        isError: false,
        content: [{ type: "text", text: "checks/\n└── result.txt" }],
        details: { isDirectory: true, resolvedPath: "/project/checks" },
      },
    ],
    1,
  ).rows.filter((row) => row.kind === "toolCall");
  const { toolCall } = toolCallRowToToolCallTreeNode(row!);
  expect(buildReadSummary(toolCall)).toMatchObject({
    path: "checks",
    entryType: "directory",
    fileIconSrc: FOLDER_FILE_ICON_SRC,
  });
});
