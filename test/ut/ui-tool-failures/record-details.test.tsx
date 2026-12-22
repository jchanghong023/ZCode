// @vitest-environment jsdom
import { expect, it, vi } from "bun:test";
import { FallbackToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/fallback.js";
import { SkillToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/skill.js";
import type { CodeViewerSource } from "../../../packages/ui/src/lib/codeViewer.js";
import {
  buttonByLabel,
  buttonsByLabel,
  click,
  directContext,
  expand,
  makeNode,
  makePlatform,
  makeToolCall,
  renderDirect,
  renderToolNode,
  textOf,
  toggleButton,
  wrap,
} from "../ui-tool-views/fixtures.js";

it("shows a positional request during permission review without disclosing an old result", async () => {
  const input = ["release-checklist", { includeDrafts: false }];
  const output = "Archived private checklist";
  const platform = makePlatform();
  const { container } = renderDirect(
    FallbackToolCallBlock,
    {
      toolName: "InspectRegistry",
      input,
      output,
      raw: { outputTruncated: true },
    },
    { isPermissionPreview: true, forceOpen: true },
    platform.service,
  );

  expect(container.querySelector("[data-fallback-details] pre")?.textContent).toBe(
    JSON.stringify(input, null, 2),
  );
  expect(textOf(container)).not.toContain(output);
  expect(textOf(container)).not.toContain("结果已截断");
  expect(buttonsByLabel(container, "复制 结果")).toEqual([]);
  await click(buttonByLabel(container, "复制 调用参数"));
  expect(platform.clipboard).toEqual([JSON.stringify(input, null, 2)]);
});

it("uses the saved directory type after skipping unrecognizable content entries", async () => {
  const open = vi.fn<(source: CodeViewerSource) => void>();
  const { container } = renderToolNode(
    makeNode({
      toolName: "Read",
      raw: {
        rawInput: { path: "/workspace/reports", type: "directory" },
        content: [{ type: "image" }, { text: "An archived directory listing" }],
      },
      output: "weekly.md\nmonthly.md",
    }),
    { onOpenCodeViewer: open },
  );

  expect(toggleButton(container).textContent).toContain("reports");
  expect(buttonsByLabel(container, "reports")).toEqual([]);
  await expand(container);
  expect(container.querySelector("pre")?.textContent).toBe("weekly.md\nmonthly.md");
  expect(open).not.toHaveBeenCalled();
});

it("uses a type-only directory result with the path from the original read request", async () => {
  const open = vi.fn<(source: CodeViewerSource) => void>();
  const { container } = renderToolNode(
    makeNode({
      toolName: "Read",
      raw: {
        rawInput: { path: "/workspace/reports" },
        rawOutput: { text: "<type>directory</type>weekly.md" },
      },
      output: "weekly.md",
    }),
    { onOpenCodeViewer: open },
  );

  expect(toggleButton(container).textContent).toContain("reports");
  expect(buttonsByLabel(container, "reports")).toEqual([]);
  await expand(container);
  expect(container.querySelector("pre")?.textContent).toBe("weekly.md");
  expect(open).not.toHaveBeenCalled();
});

it("keeps read-only multi-file edit diffs available without offering a dead file action", async () => {
  const oldText = "revision before review\n";
  const newText = "revision after review\n";
  const { container } = renderToolNode(
    makeNode({
      toolName: "Edit",
      raw: {
        changes: {
          "docs/report.md": { type: "update", oldText, newText },
          "docs/checklist.md": { type: "update" },
        },
      },
    }),
  );

  await expand(container);
  expect(textOf(container)).toContain("checklist.md");
  expect(buttonsByLabel(container, "report.md")).toEqual([]);
  expect(buttonsByLabel(container, "checklist.md")).toEqual([]);
  expect(
    Array.from(
      container.querySelectorAll('[aria-label="展开工具详情"]'),
      (toggle) => toggle.textContent,
    ),
  ).toEqual([expect.stringContaining("report.md")]);
  await expand(container);
  expect(textOf(container)).toContain(oldText.trim());
  expect(textOf(container)).toContain(newText.trim());
});

it("keeps permission preview distinct from an empty skill result, then recovers archived error text", () => {
  const toolCall = makeToolCall({
    toolName: "Skill",
    title: "Summarize report",
    input: { skill: " ", args: " ", path: "weekly.md" },
  });
  const { container, rerender } = renderDirect(SkillToolCallBlock, toolCall, {
    isPermissionPreview: true,
    forceOpen: true,
  });

  expect(textOf(container)).toContain("Summarize report");
  expect(container.querySelector("pre")?.textContent).toBe("weekly.md");
  expect(textOf(container)).not.toContain("没有输出。");
  const failed = {
    ...toolCall,
    status: "failed",
    output: { content: [null, { text: " " }] },
    raw: {
      rawOutput: {
        content: [{ content: { text: "Template missing" } }, "Choose another template"],
      },
    },
  };
  rerender(
    wrap(
      <SkillToolCallBlock {...directContext(failed, { forceOpen: true, errorText: undefined })} />,
    ),
  );
  expect(Array.from(container.querySelectorAll("pre"), (pre) => pre.textContent)).toEqual([
    "weekly.md",
    "Template missing\nChoose another template",
  ]);
  expect(textOf(container)).not.toContain("没有输出。");
});

it("restores a false goal result, skipping duplicate envelope fields without losing distinct context", async () => {
  const { container } = renderToolNode(
    makeNode({
      toolName: "GoalRead",
      status: "completed",
      output: " \n ",
      content: "false",
      thought: '{"reason":"No active goal"}',
      raw: {
        result: ["Obsolete result envelope"],
        rawOutput: "false",
        content: '{"reason":"No active goal"}',
        output: '"stale goal"',
      },
    }),
  );

  await expand(container);
  expect(JSON.parse(container.querySelector("pre")?.textContent ?? "")).toEqual({
    status: "completed",
    result: false,
    content: { reason: "No active goal" },
  });
});

it("keeps a denied coordinator reply from showing a stale delivery failure", () => {
  const node = makeNode({
    toolName: "RespondToCoordinator",
    status: "in_progress",
    input: '["draft"]',
    title: "Report delivery",
  });
  const { container, update } = renderToolNode(node);
  expect(textOf(container)).toContain("正在回复");
  expect(textOf(container)).toContain("Report delivery");

  update({
    ...node,
    toolCall: {
      ...node.toolCall,
      status: "denied",
      input: '{"summary":"Revised report"}',
      raw: { display: { kind: "respond_to_coordinator", status: "failed" } },
      error: "Stale network error",
    },
  });
  expect(textOf(container)).toContain("Revised report");
  expect(textOf(container)).toContain("已拒绝");
  expect(textOf(container)).not.toContain("正在回复");
  expect(textOf(container)).not.toContain("Stale network error");
  expect(buttonsByLabel(container, "查看失败原因")).toEqual([]);
});
