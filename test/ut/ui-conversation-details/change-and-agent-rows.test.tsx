// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import type { V4ConversationFileChangesResult } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { ConversationAgentToolCallRow } from "../../../packages/ui/src/v4/ConversationAgentToolCallRow.js";
import { buildAssistantWorkRenderItems } from "../../../packages/ui/src/v4/conversationAssistantWorkItems.js";
import { ConversationFileSummaryPanel } from "../../../packages/ui/src/v4/ConversationFileSummaryPanel.js";
import {
  buttonByLabel,
  click,
  makeContext,
  renderWith,
  subagent,
  tool,
} from "../ui-rows/helpers.js";

const summary = { files: 2, additions: 2, deletions: 1 };
const changedPath = "/workspace/src/report.txt";
const unavailablePath = "/workspace/src/unavailable.txt";
const details: V4ConversationFileChangesResult = {
  ...summary,
  items: [
    {
      path: changedPath,
      additions: 2,
      deletions: 1,
      toolNames: ["Edit"],
      writeCount: 2,
      patches: [
        {
          oldStart: 3,
          oldLines: 1,
          newStart: 3,
          newLines: 1,
          lines: ["-old report", "+new report"],
        },
        { oldStart: 11, oldLines: 0, newStart: 12, newLines: 1, lines: ["+new appendix"] },
      ],
    },
    {
      path: unavailablePath,
      additions: 0,
      deletions: 0,
      toolNames: ["Write"],
      writeCount: 1,
      patches: [],
    },
  ],
};

function fileRow(container: HTMLElement, path: string) {
  const row = container.querySelector<HTMLElement>(`[title="${path}"]`);
  if (!row) throw new Error(`Missing file row: ${path}`);
  return row;
}

describe("conversation file review", () => {
  it("opens the exact multi-hunk patch from either review entry without bubbling a duplicate open", async () => {
    const open = vi.fn();
    const context = makeContext({
      onOpenCodeViewer: open,
      workspaceIdentity: "workspace-42",
      workspaceRemoteSessionId: "remote-17",
    });
    const { container } = renderWith(
      <ConversationFileSummaryPanel
        header={{ fileChanges: summary }}
        context={context}
        details={details}
      />,
    );
    await click(buttonByLabel(container, "展开已更改文件"));
    const row = fileRow(container, changedPath);
    expect(row.textContent).toContain("+2");
    expect(row.textContent).toContain("-1");
    const expected = {
      type: "patch",
      title: "src/report.txt",
      path: changedPath,
      workspacePath: "/workspace",
      workspaceIdentity: "workspace-42",
      workspaceRemoteSessionId: "remote-17",
      patch: [
        `--- a/${changedPath}`,
        `+++ b/${changedPath}`,
        "@@ -3,1 +3,1 @@",
        "-old report",
        "+new report",
        "@@ -11,0 +12,1 @@",
        "+new appendix",
      ].join("\n"),
    };
    await click(buttonByLabel(row, "审查"));
    expect(open).toHaveBeenCalledExactlyOnceWith(expected);
    await click(row);
    expect(open.mock.calls).toEqual([[expected], [expected]]);

    const unavailable = fileRow(container, unavailablePath);
    expect(buttonByLabel(unavailable, "审查").disabled).toBe(true);
    await click(unavailable);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("can review a saved patch inline without a viewer or fabricated line numbers", async () => {
    const open = vi.fn();
    const saved = new Map([
      [
        changedPath,
        { patch: "@@ -52,1 +52,1 @@\n-old draft\n+saved revision", lineNumbersKnown: false },
      ],
    ]);
    const { container } = renderWith(
      <ConversationFileSummaryPanel
        header={{ fileChanges: summary }}
        context={makeContext({ onOpenCodeViewer: open })}
        details={details}
        readOnlyPatches={saved}
        showTotals={false}
      />,
    );
    const expand = buttonByLabel(container, "展开已更改文件");
    expect(expand.textContent).toBe("2 个文件已更改");
    await click(expand);
    expect(fileRow(container, unavailablePath).querySelector("button")).toBeNull();
    const row = fileRow(container, changedPath);
    await click(row);
    expect(open).not.toHaveBeenCalled();
    const review = buttonByLabel(row, "审查");
    await click(review);
    expect(review.getAttribute("aria-expanded")).toBe("true");
    const preview = container.querySelector("[data-inline-diff-preview]");
    expect(preview?.textContent).toContain("old draft");
    expect(preview?.textContent).toContain("saved revision");
    expect(preview?.textContent).not.toContain("52");
    expect(open).not.toHaveBeenCalled();
    await click(review);
    expect(review.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector("[data-inline-diff-preview]")).toBeNull();
  });

  it("distinguishes unavailable file details from a turn with no file changes", async () => {
    const context = makeContext();
    const { container } = renderWith(
      <>
        <section aria-label="no edits">
          <ConversationFileSummaryPanel header={{}} context={context} />
        </section>
        <ConversationFileSummaryPanel
          header={{ fileChanges: summary }}
          details={{ ...summary, items: [] }}
          context={context}
        />
      </>,
    );
    expect(container.querySelector('[aria-label="no edits"]')?.textContent).toBe("");
    await click(buttonByLabel(container, "展开已更改文件"));
    expect(container.textContent).toContain("暂时无法预览这份 Diff。");
    expect(container.querySelector('button[aria-label="审查"]')).toBeNull();
  });
});

describe("nested agent tool rows", () => {
  it("recovers the worker name from spawn output and opens its direct child under the original root", async () => {
    const host = tool({
      toolName: "vibe_spawn",
      output: { text: "", display: { kind: "vibe", result: { op: "spawn", id: "report-worker" } } },
    });
    const child = subagent({
      parentToolCallId: host.toolCallId,
      childSessionId: "review-child",
      subagentType: "reviewer",
      taskText: "Inspect the second hunk",
      actualModel: "review-model",
      summaryText: "Found one missing test",
    });
    const item = buildAssistantWorkRenderItems([host, child], {}).find(
      (candidate) => candidate.kind === "agentToolCall",
    );
    if (!item) throw new Error("Spawn and its child were not paired");
    const open = vi.fn();
    const { container } = renderWith(
      <ConversationAgentToolCallRow
        item={item}
        context={makeContext({
          sessionId: "delegating-parent",
          rootSessionId: "original-root",
          onOpenSubagentSession: open,
        })}
      />,
    );
    const entry = container.querySelector('button[title="在右侧打开"]');
    if (!entry) throw new Error("Missing child conversation action");
    expect(entry.textContent).toContain("report-worker · reviewer");
    expect(entry.textContent).toContain("review-model");
    expect(container.textContent).toContain("提示词: Inspect the second hunk");
    expect(container.textContent).toContain("结果: Found one missing test");
    await click(entry);
    expect(open).toHaveBeenCalledExactlyOnceWith({
      rootSessionId: "original-root",
      parentSessionId: "delegating-parent",
      childSessionId: "review-child",
      subagentType: "reviewer",
      title: "report-worker",
    });
  });

  it("displays an unnamed child by its type without offering navigation from a detached transcript", () => {
    const host = tool({ toolName: "Agent" });
    const child = subagent({
      parentToolCallId: host.toolCallId,
      childSessionId: "detached-child",
      subagentType: "explorer",
      taskText: "Find the broken link",
      summaryText: "Link is stale",
    });
    const item = buildAssistantWorkRenderItems([host, child], {}).find(
      (candidate) => candidate.kind === "agentToolCall",
    );
    if (!item) throw new Error("Agent call and its child were not paired");
    const { container } = renderWith(
      <ConversationAgentToolCallRow
        item={item}
        context={makeContext({ sessionId: undefined, onOpenSubagentSession: vi.fn() })}
      />,
    );
    expect(container.textContent).toContain("explorer ·");
    expect(container.textContent).not.toContain("explorer · explorer");
    expect(container.textContent).toContain("提示词: Find the broken link");
    expect(container.textContent).toContain("结果: Link is stale");
    expect(
      [...container.querySelectorAll("button")].some((button) =>
        button.textContent?.startsWith("explorer ·"),
      ),
    ).toBe(false);
  });

  it("recovers legacy assignments by child ID rather than by batch position", async () => {
    const host = tool({
      toolName: "Agent",
      input: {
        tasks: [
          { name: "lint", task: "Review lint output" },
          { name: "schema", task: "Verify schema migration" },
        ],
      },
    });
    const rows = [
      host,
      subagent({
        rowId: 7,
        parentToolCallId: host.toolCallId,
        childSessionId: "schema-session",
        subagentType: "reviewer",
        agentId: "schema",
      }),
      subagent({
        rowId: 8,
        parentToolCallId: host.toolCallId,
        childSessionId: "lint-session",
        subagentType: "reviewer",
        agentId: "lint",
      }),
    ];
    const item = buildAssistantWorkRenderItems(rows, {}).find(
      (candidate) => candidate.kind === "agentToolCall",
    );
    if (!item) throw new Error("Agent call and its children were not paired");
    const open = vi.fn();
    const { container } = renderWith(
      <ConversationAgentToolCallRow
        item={item}
        context={makeContext({ sessionId: "batch-parent", onOpenSubagentSession: open })}
      />,
    );
    const links = [...container.querySelectorAll('button[title="在右侧打开"]')];
    const schema = links.find((button) => button.textContent?.startsWith("schema ·"));
    const lint = links.find((button) => button.textContent?.startsWith("lint ·"));
    if (!schema || !lint) throw new Error("Missing one or both child conversation actions");
    expect(schema.parentElement?.textContent).toContain("提示词: Verify schema migration");
    expect(schema.parentElement?.textContent).not.toContain("Review lint output");
    expect(lint.parentElement?.textContent).toContain("提示词: Review lint output");
    await click(lint);
    expect(open).toHaveBeenCalledExactlyOnceWith({
      rootSessionId: "batch-parent",
      parentSessionId: "batch-parent",
      childSessionId: "lint-session",
      subagentType: "reviewer",
      title: "lint",
    });
  });
});
