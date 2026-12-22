// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import { EditToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/edit.js";
import type { CodeViewerSource } from "../../../packages/ui/src/lib/codeViewer.js";
import {
  buttonByLabel,
  click,
  expand,
  makeNode,
  makePlatform,
  renderDirect,
  renderToolNode,
  textOf,
  toggleButton,
} from "../ui-tool-views/fixtures.js";

const outputReference = {
  field: "output",
  refId: "saved-output",
  hash: "saved-hash",
  fullBytes: 3200,
  previewBytes: 200,
} as const;

describe("MCP history interaction", () => {
  it("keeps a failed call's distinct multiline response and its failure reason separately copyable", async () => {
    const platform = makePlatform();
    const error = "Subscription rejected";
    const output = "[server reply]\nHTTP 403 while opening the feed";
    const { container } = renderToolNode(
      makeNode({
        toolName: "mcp__plugin_release_hooks__watch",
        status: "failed",
        input: "topic=releases",
        error,
        output,
        raw: {
          outputTruncated: true,
          display: { kind: "mcp_tool", serverName: " ", toolName: "invalid_caption" },
        },
      }),
      { platform: platform.service },
    );
    expect(toggleButton(container).textContent).toContain("Hooks");
    expect(toggleButton(container).textContent).toContain("Watch");
    expect(textOf(container)).not.toContain("Invalid caption");
    await expand(container);
    expect(textOf(container)).toContain("结果已截断");
    await click(buttonByLabel(container, "复制结果"));
    await click(buttonByLabel(container, "查看失败原因"));
    expect(textOf(container)).toContain(error);
    await click(buttonByLabel(container, "复制"));
    expect(platform.clipboard).toEqual([output, error]);
    const details = buttonByLabel(container, "查看调用详情");
    expect(textOf(container)).not.toContain("调用参数");
    await click(details);
    expect(textOf(container)).toContain("调用参数");
    await click(details);
    expect(details.getAttribute("aria-expanded")).toBe("false");
    expect(textOf(container)).not.toContain("调用参数");
    expect(buttonByLabel(container, "复制结果").disabled).toBe(false);
  });

  it("makes a result archived during a pending call accessible only once the call completes", async () => {
    const node = makeNode({
      toolName: "mcp__reports_export_csv",
      status: "pending",
      snapshotRefs: [outputReference],
    });
    const load = vi.fn<(id: string) => boolean>().mockReturnValue(true);
    const { container, update } = renderToolNode(node, { onLoadFullToolCallFields: load });
    expect(textOf(container)).toContain("Reports export csv");
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
    expect(textOf(container)).not.toContain("加载完整工具数据");
    const completed = { ...node.toolCall, status: "completed" as const };
    update({ ...node, toolCall: completed });
    await expand(container);
    await click(buttonByLabel(container, "加载完整工具数据"));
    expect(load.mock.calls).toEqual([[node.toolCall.toolId]]);
    update({
      ...node,
      toolCall: { ...completed, snapshotRefs: [], output: "Report contains 14 rows" },
    });
    expect(container.querySelector("[data-testid='mcp-result-surface']")?.textContent).toBe(
      "Report contains 14 rows",
    );
    expect(textOf(container)).not.toContain("加载完整工具数据");
  });
});

describe("edit record operations", () => {
  it("opens a replacement fragment as a diff without file coordinates and a path-only edit as the actual file", async () => {
    const open = vi.fn<(source: CodeViewerSource) => void>();
    const load = vi.fn<(id: string) => boolean>().mockReturnValue(true);
    const node = makeNode({
      toolName: "Edit",
      kind: "edit",
      snapshotRefs: [outputReference],
      raw: {
        changes: {
          "/workspace/src/settings.ts": {
            type: "update",
            old_string: "const retries = 1;",
            new_string: "const retries = 4;",
          },
          "/workspace/src/metadata.ts": { type: "update" },
        },
      },
    });
    const { container } = renderToolNode(node, {
      onOpenCodeViewer: open,
      onLoadFullToolCallFields: load,
    });
    await expand(container);
    expect(toggleButton(container, true).textContent).toContain("2 个文件");
    const fragmentToggle = toggleButton(container);
    expect(fragmentToggle.textContent).toContain("settings.ts");
    await click(buttonByLabel(container, "metadata.ts"));
    await click(buttonByLabel(container, "settings.ts"));
    expect(open.mock.calls).toEqual([
      [{ type: "file", title: "metadata.ts", path: "/workspace/src/metadata.ts" }],
      [
        {
          type: "patch",
          title: "settings.ts",
          path: "/workspace/src/settings.ts",
          lineNumbersKnown: false,
          patch: expect.stringContaining("+const retries = 4;"),
        },
      ],
    ]);
    expect(fragmentToggle.getAttribute("aria-expanded")).toBe("false");
    expect(textOf(container)).not.toContain("const retries = 4;");
    await click(fragmentToggle);
    expect(container.querySelector("[data-inline-diff-preview]")?.textContent).toContain(
      "const retries = 4;",
    );
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
    await click(buttonByLabel(container, "加载完整工具数据"));
    expect(load.mock.calls).toEqual([[node.toolCall.toolId]]);
  });

  it("an office write failure keeps its write wording and file action without exposing inline changes", async () => {
    const open = vi.fn<(source: CodeViewerSource) => void>();
    const input = { file_path: "/workspace/release.txt" };
    const { container } = renderDirect(
      EditToolCallBlock,
      {
        toolName: "Write",
        kind: "write",
        input,
        raw: {
          status: "failed",
          rawOutput: "Write cancelled by the workspace",
          changes: {
            "/workspace/release.txt": { type: "add", newText: "uncommitted notes" },
          },
        },
      },
      { isOfficeMode: true, onOpenCodeViewer: open },
    );
    expect(textOf(container)).toContain("写入文件");
    expect(textOf(container)).toContain("执行失败");
    expect(textOf(container)).not.toContain("+1");
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
    await click(buttonByLabel(container, "查看失败原因"));
    expect(textOf(container)).toContain("Write cancelled by the workspace");
    await click(buttonByLabel(container, "release.txt"));
    expect(open.mock.calls).toEqual([
      [
        expect.objectContaining({
          type: "patch",
          title: "release.txt",
          path: input.file_path,
          patch: expect.stringContaining("+uncommitted notes"),
        }),
      ],
    ]);
  });

  it.each([
    ["unresolved path", {}],
    ["single path", { file_path: "/workspace/readme.txt" }],
  ] as const)(
    "lets a historical edit with %s retrieve its archived parameters",
    async (_scenario, input) => {
      const load = vi.fn<(id: string) => boolean>().mockReturnValue(true);
      const node = makeNode({
        toolName: "Edit",
        kind: "edit",
        input,
        snapshotRefs: [{ ...outputReference, field: "input" }],
      });
      const { container, update } = renderToolNode(node, { onLoadFullToolCallFields: load });
      await expand(container);
      await click(buttonByLabel(container, "加载完整工具数据"));
      expect(load.mock.calls).toEqual([[node.toolCall.toolId]]);
      update({
        ...node,
        toolCall: {
          ...node.toolCall,
          snapshotRefs: [],
          input: {
            ...input,
            file_path: "/workspace/readme.txt",
            old_string: "pending",
            new_string: "approved",
          },
        },
      });
      expect(textOf(container)).not.toContain("加载完整工具数据");
      expect(container.querySelector("[data-inline-diff-preview]")?.textContent).toContain(
        "approved",
      );
    },
  );
});
