import { expect, it } from "bun:test";
import type { ToolCallRow } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { UI_MESSAGES } from "../../../packages/ui/src/i18n/localeMessages.js";
import {
  buildAssistantWorkRenderItems,
  formatAssistantSummaryStatistics,
  getAssistantSummaryChangeFiles,
  getAssistantSummaryIconItem,
  getChatToolFileSummary,
  groupConsecutiveAssistantSummaries,
} from "../../../packages/ui/src/v4/conversationAssistantWorkItems.js";
import { makeIntl, subagent, tool } from "../ui-timeline/fixtures.js";

const visibility = { messageStreamShowReasoning: true };
const intl = makeIntl(UI_MESSAGES);

function edit(rowId: number, filePath: string, additions: number, deletions = 0): ToolCallRow {
  return tool({
    rowId,
    toolName: "edit",
    output: {
      text: `Edited ${filePath}`,
      display: { kind: "file_diff", filePath, additions, deletions, structuredPatch: [] },
    },
  });
}

it("只将实际成功的写入计入修改文件数和可展开列表", () => {
  const items = buildAssistantWorkRenderItems(
    [
      edit(1, "saved.ts", 1),
      { ...edit(2, "failed.ts", 2), status: "error" },
      { ...edit(3, "cancelled.ts", 3), status: "cancelled", toolName: "write" },
    ],
    visibility,
  );
  expect(formatAssistantSummaryStatistics(items, intl)).toBe("修改 1 文件");
  expect(getAssistantSummaryChangeFiles(items)?.files.map((file) => file.path)).toEqual([
    "saved.ts",
  ]);
});

it("counts UNC aliases only once without allowing a path to climb above its share root", () => {
  const rows = [
    edit(1, String.raw`\\build-host\share\src\a.ts`, 2),
    edit(2, String.raw`..\src\a.ts`, 4, 1),
    edit(3, "//build-host/share/../../b.ts", 3),
  ];
  const workspace = String.raw`\\build-host\share\workspace`;
  const items = buildAssistantWorkRenderItems(rows, visibility);
  expect(formatAssistantSummaryStatistics(items, intl, workspace)).toBe("修改 2 文件");
  expect(
    getAssistantSummaryChangeFiles(items, workspace)?.files.map(({ path, changeStat }) => ({
      path,
      changeStat,
    })),
  ).toEqual([
    { path: "//build-host/share/src/a.ts", changeStat: { added: 2, removed: 0 } },
    { path: "//build-host/share/b.ts", changeStat: { added: 3, removed: 0 } },
  ]);
  expect(
    getChatToolFileSummary(rows, workspace)?.details.items.map(
      ({ path, additions, deletions }) => ({ path, additions, deletions }),
    ),
  ).toEqual([
    { path: "//build-host/share/src/a.ts", additions: 4, deletions: 1 },
    { path: "//build-host/share/b.ts", additions: 3, deletions: 0 },
  ]);
});

it("does not conflate unresolved parent-relative paths with files in the current folder", () => {
  const items = buildAssistantWorkRenderItems(
    [edit(1, "../src/./a.ts", 1), edit(2, "src/a.ts", 2), edit(3, "./src/../src/a.ts", 3)],
    visibility,
  );
  expect(formatAssistantSummaryStatistics(items, intl)).toBe("修改 2 文件");
  expect(getAssistantSummaryChangeFiles(items)?.files.map((file) => file.path)).toEqual([
    "../src/a.ts",
    "src/a.ts",
  ]);
});

it("preserves the last touched file but hides totals when the latest edit has no line counts", () => {
  const workspace = "/repo";
  const earlier = tool({
    rowId: 1,
    toolName: "write",
    input: { path: "src/a.ts", content: "export const release = 1;\n" },
  });
  const known = edit(2, "src/b.ts", 2, 1);
  const unmeasured = tool({
    rowId: 3,
    toolName: "edit",
    input: { path: "src/a.ts" },
    output: { text: "Edited src/a.ts" },
  });
  expect(
    getChatToolFileSummary([earlier, known], workspace)?.previews.get("/repo/src/a.ts")?.patch,
  ).toContain("+export const release = 1;");

  const summary = getChatToolFileSummary([earlier, known, unmeasured], workspace);
  expect(summary).toMatchObject({
    showTotals: false,
    details: {
      files: 2,
      items: [
        { path: "/repo/src/a.ts", additions: 0, deletions: 0, toolNames: ["edit"] },
        { path: "/repo/src/b.ts", additions: 2, deletions: 1 },
      ],
    },
  });
  expect(summary?.previews.has("/repo/src/a.ts")).toBe(false);
});

it("keeps a single Task with its allocation outside command counts and keeps the first icon among equal-priority edits", () => {
  const task = tool({ rowId: 1, toolName: "Task", status: "success" });
  const child = subagent({ rowId: 2, parentToolCallId: task.toolCallId });
  const first = edit(3, "release-notes.md", 1);
  const second = edit(4, "checklist.md", 1);
  const items = buildAssistantWorkRenderItems([task, child, first, second], visibility);
  expect(items[0]).toEqual({
    kind: "agentToolCall",
    key: "agent:1",
    row: task,
    subagentRows: [child],
  });
  expect(
    groupConsecutiveAssistantSummaries(items).map(({ items: group }) =>
      group.map(({ row }) => row.rowId),
    ),
  ).toEqual([[1], [3, 4]]);
  expect(formatAssistantSummaryStatistics(items, intl)).toBe("修改 2 文件");
  expect(getAssistantSummaryIconItem(items)?.row).toBe(first);
});
