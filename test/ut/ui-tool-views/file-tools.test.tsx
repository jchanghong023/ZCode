// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import type { CodeViewerSource } from "../../../packages/ui/src/lib/codeViewer.js";
import {
  buttonByLabel,
  click,
  dispatch,
  expand,
  makeNode,
  makePlatform,
  renderToolNode,
  textOf,
  toggleButton,
} from "./fixtures.js";

const editRaw = {
  changes: {
    "src/a.ts": { type: "update", oldText: "alpha\nbeta", newText: "alpha\ngamma" },
  },
};

describe("ReadToolCallBlock rendering", () => {
  it("shows file chip, expands excerpt and parameters, chip opens file viewer without toggling", async () => {
    const onOpenCodeViewer = vi.fn<(source: CodeViewerSource) => void>();
    const { container } = renderToolNode(
      makeNode({
        toolName: "Read",
        input: { file_path: "/workspace/src/a.ts", offset: 10, limit: 5 },
        output: "file body line one\nline two secret-excerpt",
      }),
      { onOpenCodeViewer },
    );
    expect(textOf(container)).toContain("a.ts");
    expect(textOf(container)).toContain("已读取");
    // 详情折叠时正文不可见（只渲染在展开区）
    expect(textOf(container)).not.toContain("secret-excerpt");

    await expand(container);
    expect(textOf(container)).toContain("secret-excerpt");
    expect(textOf(container)).toContain("调用参数");
    expect(textOf(container)).toContain("offset");

    const chip = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("a.ts"),
    );
    expect(chip).toBeTruthy();
    await click(chip!);
    expect(onOpenCodeViewer).toHaveBeenCalledWith({
      type: "file",
      title: "a.ts",
      path: "/workspace/src/a.ts",
    });
    // chip 点击不冒泡触发展开/收起：详情仍在
    expect(textOf(container)).toContain("secret-excerpt");
  });

  it("keyboard activates the focused summary but preserves native file-chip activation", async () => {
    const open = vi.fn<(source: CodeViewerSource) => void>();
    const { container } = renderToolNode(
      makeNode({
        toolName: "Read",
        input: { file_path: "/workspace/ledger.txt" },
        output: "reconciled balance",
      }),
      { onOpenCodeViewer: open },
    );
    const row = toggleButton(container);
    const chip = buttonByLabel(container, "ledger.txt");
    const keydown = (key: string) =>
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });

    const chipEnter = keydown("Enter");
    await dispatch(chip, chipEnter);
    expect(chipEnter.defaultPrevented).toBe(false);
    // jsdom doesn't emit the click default action for Enter on a native button.
    await click(chip);
    expect(open.mock.calls).toEqual([
      [{ type: "file", title: "ledger.txt", path: "/workspace/ledger.txt" }],
    ]);
    expect(row.getAttribute("aria-expanded")).toBe("false");

    await dispatch(row, keydown("ArrowDown"));
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await dispatch(row, keydown("Enter"));
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(textOf(container)).toContain("reconciled balance");
    await dispatch(row, keydown(" "));
    expect(row.getAttribute("aria-expanded")).toBe("false");
  });

  it("directory entry renders non-clickable chip and has no toggle without details", () => {
    const onOpenCodeViewer = vi.fn<(source: CodeViewerSource) => void>();
    const { container } = renderToolNode(
      makeNode({
        toolName: "Read",
        input: { file_path: "/workspace/src", type: "directory" },
        output: undefined,
      }),
      { onOpenCodeViewer },
    );
    expect(textOf(container)).toContain("src");
    const chipButton = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("src"),
    );
    expect(chipButton).toBeUndefined();
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
  });

  it("running read shows reading label; stopped shows status word", () => {
    const running = renderToolNode(
      makeNode({
        toolName: "Read",
        status: "in_progress",
        input: { file_path: "/workspace/b.ts" },
      }),
    );
    expect(textOf(running.container)).toContain("正在读取");
    const stopped = renderToolNode(
      makeNode({ toolName: "Read", status: "stopped", input: { file_path: "/workspace/b.ts" } }),
    );
    expect(textOf(stopped.container)).toContain("已停止");
  });

  it("failed read suppresses excerpt equal to error and exposes/copy failure reason", async () => {
    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "Read",
        status: "failed",
        error: "ENOENT no such file",
        input: { file_path: "/workspace/missing.ts" },
        output: "ENOENT no such file",
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("执行失败");
    expect(textOf(container)).toContain("读取文件");
    const reasonToggle = buttonByLabel(container, "查看失败原因");
    await click(reasonToggle);
    expect(textOf(container)).toContain("ENOENT no such file");
    await click(buttonByLabel(container, "复制"));
    expect(platform.clipboard).toContain("ENOENT no such file");
  });

  it("failed read with distinct output keeps excerpt after expanding", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Read",
        status: "failed",
        error: "permission denied",
        input: { file_path: "/workspace/secret.ts" },
        output: "partial head -f",
      }),
    );
    await expand(container);
    expect(textOf(container)).toContain("partial head -f");
  });

  it("read without any path falls back to title text", () => {
    const { container } = renderToolNode(
      makeNode({ toolName: "Read", title: "读取工作区", input: {}, output: undefined }),
    );
    expect(textOf(container)).toContain("读取工作区");
  });

  it("truncated read output shows truncation notice after expand", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Read",
        input: { file_path: "/workspace/big.ts" },
        output: "big body",
        raw: { outputTruncated: true },
      }),
    );
    await expand(container);
    expect(textOf(container)).toContain("big body");
    expect(textOf(container)).toContain("结果已截断");
  });
});

describe("EditToolCallBlock rendering", () => {
  it("single-file edit: chip opens patch viewer, expand shows inline diff lines and change stat", async () => {
    const onOpenCodeViewer = vi.fn<(source: CodeViewerSource) => void>();
    const { container } = renderToolNode(
      makeNode({
        toolName: "Edit",
        kind: "edit",
        input: { file_path: "/workspace/src/a.ts" },
        raw: editRaw,
      }),
      { onOpenCodeViewer },
    );
    expect(textOf(container)).toContain("a.ts");
    expect(textOf(container)).toContain("已编辑");
    expect(textOf(container)).toContain("+1");
    expect(textOf(container)).toContain("-1");
    expect(textOf(container)).not.toContain("gamma");

    const chip = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("a.ts"),
    );
    await click(chip!);
    expect(onOpenCodeViewer).toHaveBeenCalledTimes(1);
    expect(onOpenCodeViewer.mock.calls[0]![0]).toMatchObject({
      type: "patch",
      title: "a.ts",
      patch: expect.stringContaining("gamma"),
    });

    await expand(container);
    expect(textOf(container)).toContain("gamma");
    expect(container.querySelector("[data-inline-diff-preview]")).toBeTruthy();
  });

  it("write new file shows wrote kind label", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Write",
        kind: "write",
        input: { file_path: "/workspace/src/new.ts", content: "hello" },
        raw: {
          changes: {
            "src/new.ts": { type: "add", oldText: "", newText: "brand new line" },
          },
        },
      }),
    );
    expect(textOf(container)).toContain("已写入");
    expect(textOf(container)).toContain("new.ts");
  });

  it("multi-file edit collapses to file count when expanded and each file expands its own diff", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Edit",
        kind: "edit",
        raw: {
          changes: {
            "src/a.ts": { type: "update", oldText: "one", newText: "one-edited" },
            "src/b.ts": { type: "update", oldText: "two", newText: "two-edited" },
          },
        },
      }),
    );
    expect(textOf(container)).toContain("a.ts");
    expect(textOf(container)).toContain("b.ts");
    await expand(container);
    expect(textOf(container)).toContain("2 个文件");
    // 子文件块各自可展开，展开第一个应出现其 diff 内容
    const toggles = container.querySelectorAll("[aria-label='展开工具详情']");
    expect(toggles.length).toBeGreaterThanOrEqual(2);
    await click(toggles[0]!);
    expect(textOf(container)).toContain("one-edited");
    expect(textOf(container)).not.toContain("two-edited");
  });

  it("running edit shows editing label", () => {
    const { container } = renderToolNode(
      makeNode({ toolName: "Edit", kind: "edit", status: "in_progress", raw: editRaw }),
    );
    expect(textOf(container)).toContain("正在编辑");
  });

  it("failed edit without summaries falls back to failure disclosure with copy", async () => {
    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "Write",
        status: "failed",
        error: "disk full while writing",
        title: "Write",
        input: { file_path: "/workspace/src/x.ts" },
        output: undefined,
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("执行失败");
    await click(buttonByLabel(container, "查看失败原因"));
    expect(textOf(container)).toContain("disk full while writing");
    await click(buttonByLabel(container, "复制"));
    expect(platform.clipboard).toContain("disk full while writing");
  });

  it("edit without code-viewer handler renders file name as plain text (no dead button)", () => {
    const { container } = renderToolNode(
      makeNode({ toolName: "Edit", kind: "edit", raw: editRaw }),
    );
    const chipButton = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("a.ts"),
    );
    expect(chipButton).toBeUndefined();
    expect(textOf(container)).toContain("a.ts");
    // toggle exists (has patch details) but is the summary toggle only
    expect(toggleButton(container)).toBeTruthy();
  });
});
