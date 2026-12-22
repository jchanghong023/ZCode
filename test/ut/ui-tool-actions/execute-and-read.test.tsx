// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import { ExecuteToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/execute.js";
import type { CodeViewerSource } from "../../../packages/ui/src/lib/codeViewer.js";
import {
  buttonByLabel,
  click,
  dispatch,
  expand,
  makeNode,
  renderDirect,
  renderToolNode,
  textOf,
  toggleButton,
} from "../ui-tool-views/fixtures.js";

describe("execution record details", () => {
  it("shows only the output when a replay contains blank command arguments", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Bash",
        input: ["  ", "\t"],
        output: [false, { stdout: "0 records matched" }],
      }),
    );
    await expand(container);
    expect(container.querySelector("[data-testid='execute-command']")).toBeNull();
    expect(container.querySelector("[data-testid='bash-result-output']")?.textContent).toBe(
      "false\n0 records matched",
    );
  });

  it("falls through empty output envelopes and keeps both the parsed command and underlying log", async () => {
    const command = "printf 'release note'";
    const { container } = renderToolNode(
      makeNode({
        toolName: "Bash",
        input: { parsed_cmd: [{ cmd: `  ${command}  ` }] },
        output: { stdout: "  ", rawOutput: [null, {}], content: [{ text: " " }, 0] },
        raw: { rawOutput: { content: [{ message: " release note " }] } },
      }),
    );
    expect(toggleButton(container).textContent).toContain(command);
    await expand(container);
    expect(container.querySelector("[data-testid='execute-command'] pre")?.textContent).toBe(
      command,
    );
    expect(container.querySelector("[data-testid='bash-result-output']")?.textContent).toBe(
      "release note",
    );
  });

  it.each([
    ["in_progress", "正在执行"],
    ["completed", "已运行命令"],
  ] as const)(
    "uses the concise %s summary while retaining the recorded command and result",
    async (status, label) => {
      const load = vi.fn<(id: string) => boolean>();
      const { container } = renderDirect(
        ExecuteToolCallBlock,
        {
          status,
          toolName: "Bash",
          input: { parsed_cmd: [{ cmd: "pwd" }] },
          output: "/workspace",
          snapshotRefs: [
            {
              field: "output",
              refId: "exec-output",
              hash: "exec-hash",
              fullBytes: 800,
              previewBytes: 100,
            },
          ],
        },
        { isOfficeMode: true, onLoadFullToolCallFields: load },
      );
      expect(toggleButton(container).textContent).toContain(label);
      expect(textOf(container)).not.toContain("加载完整工具数据");
      await expand(container);
      expect(container.querySelector("[data-testid='execute-command'] pre")?.textContent).toBe(
        "pwd",
      );
      expect(container.querySelector("[data-testid='bash-output-scroll'] pre")?.textContent).toBe(
        "/workspace",
      );
    },
  );
});

describe("read record actions", () => {
  it("skips a pathless parsed operation and neither captures the absolute path under cwd nor toggles from the file chip", async () => {
    const open = vi.fn<(source: CodeViewerSource) => void>();
    const { container } = renderToolNode(
      makeNode({
        toolName: "Read",
        input: {
          cwd: "/workspace",
          parsed_cmd: [{ type: "read" }, { type: "read", path: "/archives/release.md" }],
        },
        output: "release checklist",
      }),
      { onOpenCodeViewer: open },
    );
    const trigger = toggleButton(container);
    const chip = buttonByLabel(container, "release.md");
    const mouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    // React handles this at the root; observe above the root to detect leakage into the conversation.
    const caughtByParent = vi.fn();
    const onDocumentMouseDown = (event: MouseEvent) => {
      if (event.target === chip) caughtByParent();
    };
    document.addEventListener("mousedown", onDocumentMouseDown);
    try {
      await dispatch(chip, mouseDown);
      expect(mouseDown.defaultPrevented).toBe(true);
      expect(caughtByParent).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("mousedown", onDocumentMouseDown);
    }
    await click(chip);
    expect(open.mock.calls).toEqual([
      [{ type: "file", title: "release.md", path: "/archives/release.md" }],
    ]);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(textOf(container)).not.toContain("release checklist");
  });

  it("loads a historical excerpt even when the collapsed read has no preview details yet", async () => {
    const load = vi.fn<(id: string) => boolean>().mockReturnValue(true);
    const node = makeNode({
      toolName: "Read",
      input: { parsed_cmd: [{ type: "read", name: "notes.md" }] },
      snapshotRefs: [
        {
          field: "output",
          refId: "read-output",
          hash: "read-hash",
          fullBytes: 2000,
          previewBytes: 100,
        },
      ],
    });
    const { container, update } = renderToolNode(node, { onLoadFullToolCallFields: load });
    expect(textOf(container)).toContain("notes.md");
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
    await click(buttonByLabel(container, "加载完整工具数据"));
    expect(load.mock.calls).toEqual([[node.toolCall.toolId]]);
    update({
      ...node,
      toolCall: { ...node.toolCall, snapshotRefs: [], output: "sign off after smoke checks" },
    });
    expect(textOf(container)).not.toContain("加载完整工具数据");
    await expand(container);
    expect(textOf(container)).toContain("sign off after smoke checks");
  });
});
