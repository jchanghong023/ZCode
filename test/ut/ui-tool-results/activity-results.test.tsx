// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import type { CodeViewerSource } from "../../../packages/ui/src/lib/codeViewer.js";
import {
  buttonByLabel,
  click,
  expand,
  makeNode,
  makePlatform,
  renderToolNode,
  textOf,
  toggleButton,
} from "../ui-tool-views/fixtures.js";

describe("running agent's latest action", () => {
  it("replaces an empty todo summary with the next pending step and then the final completed step", () => {
    const todo = makeNode({ toolName: "TodoWrite", kind: "todo", title: "TodoWrite", input: {} });
    const parent = makeNode(
      { toolName: "Agent", status: "in_progress", input: { description: "复核交接文档" } },
      [todo],
    );
    const { container, update } = renderToolNode(parent);
    expect(toggleButton(container).textContent).toContain("正在更新待办");
    expect(toggleButton(container).textContent).not.toContain("0/0");
    update({
      ...parent,
      childToolCalls: [
        {
          ...todo,
          toolCall: {
            ...todo.toolCall,
            input: {
              todos: [
                { content: "核对文档", status: "completed" },
                { content: "整理结论", status: "pending" },
              ],
            },
          },
        },
      ],
    });
    expect(toggleButton(container).textContent).toMatch(/正在更新待办.*1\/2.*整理结论/);
    update({
      ...parent,
      childToolCalls: [
        {
          ...todo,
          toolCall: {
            ...todo.toolCall,
            input: {
              todos: [
                { content: "核对文档", status: "completed" },
                { content: "整理结论", status: "completed" },
              ],
            },
          },
        },
      ],
    });
    expect(toggleButton(container).textContent).toMatch(/已更新待办.*2\/2.*整理结论/);
    expect(toggleButton(container).textContent).not.toContain("核对文档");
  });

  it("summarizes a directory read as plain text and restores the normal shell title on a later partial call", () => {
    const open = vi.fn<(source: CodeViewerSource) => void>();
    const directory = makeNode({
      toolName: "Read",
      input: { path: "/workspace/notes", type: "directory" },
    });
    const parent = makeNode(
      { toolName: "Agent", status: "in_progress", input: { description: "检查交接目录" } },
      [directory],
    );
    const { container, update } = renderToolNode(parent, { onOpenCodeViewer: open });
    expect(toggleButton(container).textContent).toMatch(/正在读取.*notes/);
    expect(
      [...container.querySelectorAll("button")].some((button) =>
        button.textContent?.includes("notes"),
      ),
    ).toBe(false);
    const shell = makeNode({
      toolName: "Bash",
      title: "检查暂存区",
      status: "in_progress",
      input: {},
    });
    update({ ...parent, childToolCalls: [directory, shell] });
    expect(toggleButton(container).textContent).toMatch(/正在执行.*检查暂存区/);
    expect(toggleButton(container).textContent).not.toContain("notes");
    const custom = makeNode({ toolName: "PublishReport", kind: "report-audit", status: "pending" });
    update({ ...parent, childToolCalls: [directory, shell, custom] });
    expect(toggleButton(container).textContent).toContain("report-audit");
    expect(toggleButton(container).textContent).not.toContain("检查暂存区");
  });
});

describe("Node REPL transcript results", () => {
  it("retains diagnostics in a failed reset without fabricating an executed script", async () => {
    const platform = makePlatform();
    const stack = "at resetRuntime (workspace.ts:8:3)";
    const { container } = renderToolNode(
      makeNode({
        toolName: "js_reset",
        status: "failed",
        output: { error: { name: "RuntimeError", message: "environment unavailable", stack } },
      }),
      { platform: platform.service },
    );
    expect(toggleButton(container).textContent).toContain("重置操作环境失败");
    await expand(container);
    expect(textOf(container)).toContain("RuntimeError: environment unavailable");
    expect(textOf(container)).not.toContain(stack);
    await click(buttonByLabel(container, "查看执行细节"));
    expect(textOf(container)).not.toContain("执行内容");
    await click(buttonByLabel(container, "复制执行细节"));
    expect(platform.clipboard).toEqual([stack]);
  });

  it.each([
    ["js_reset", {}, "正在重置操作环境", "重置操作环境失败"],
    [
      "js_add_node_module_dir",
      { path: "/workspace/modules" },
      "正在配置运行目录",
      "配置运行目录失败",
    ],
  ] as const)(
    "shows %s progress, then expands only the recorded failure",
    async (toolName, input, running, failed) => {
      const node = makeNode({ toolName, input, status: "in_progress" });
      const { container, update } = renderToolNode(node);
      expect(textOf(container)).toContain(running);
      expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
      update({
        ...node,
        toolCall: { ...node.toolCall, status: "failed", error: "操作环境不可用" },
      });
      expect(toggleButton(container).textContent).toContain(failed);
      await expand(container);
      const details = container.querySelector("[data-testid='node-repl-expanded-content']");
      expect(details?.querySelector("p")?.textContent).toBe("操作环境不可用");
      expect(details?.textContent).not.toContain("查看执行细节");
    },
  );

  it.each([
    ["denied", "操作未执行"],
    ["stopped", "操作已停止"],
  ] as const)("replaces the running title with the %s operation outcome", (status, label) => {
    const node = makeNode({ toolName: "js", status: "in_progress", input: { title: "核对表格" } });
    const { container, update } = renderToolNode(node);
    expect(textOf(container)).toMatch(/核对表格.*正在执行代码/);
    update({ ...node, toolCall: { ...node.toolCall, status } });
    expect(textOf(container)).toContain(label);
    expect(textOf(container)).not.toMatch(/正在执行代码|核对表格/);
  });

  it("makes a JSON result copyable and wrappable while an invalid JSON-like short result remains prose", async () => {
    const output = '{"entries":["alpha","beta"]}';
    const platform = makePlatform();
    const node = makeNode({ toolName: "js", output });
    const { container, update } = renderToolNode(node, { platform: platform.service });
    await expand(container);
    const result = () => container.querySelector("[data-testid='node-repl-result-surface']");
    expect(result()?.querySelector('[data-language="json"]')).not.toBeNull();
    const wrap = buttonByLabel(container, "切换自动换行");
    expect(wrap.getAttribute("aria-pressed")).toBe("true");
    await click(wrap);
    expect(wrap.getAttribute("aria-pressed")).toBe("false");
    await click(buttonByLabel(container, "复制结果"));
    expect(platform.clipboard).toEqual([output]);
    update({ ...node, toolCall: { ...node.toolCall, output: "[pending records]" } });
    expect(result()?.tagName).toBe("P");
    expect(result()?.textContent).toBe("[pending records]");
    expect(container.querySelector("[aria-label='复制结果']")).toBeNull();
  });

  it("keeps details available during a running operation without claiming there is no result yet", async () => {
    const code = "Math.round(1.5)";
    const platform = makePlatform();
    const node = makeNode({ toolName: "js", status: "in_progress", input: { code } });
    const { container, update } = renderToolNode(node, { platform: platform.service });
    expect(toggleButton(container).textContent).toContain("正在执行代码");
    await expand(container);
    expect(textOf(container)).not.toContain("没有可展示的结果。");
    const disclosure = buttonByLabel(container, "查看执行细节");
    await click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    update({ ...node, toolCall: { ...node.toolCall, status: "completed" } });
    expect(textOf(container)).toContain("没有可展示的结果。");
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    await click(buttonByLabel(container, "复制执行细节"));
    expect(platform.clipboard).toEqual([code]);
  });

  it("keeps the persisted-result preview and size usable when no file viewer was supplied", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "js",
        output: [
          "<persisted-output>",
          "Output too large (2.5 MB). Full output saved to: /tmp/report.txt",
          "",
          "Preview (first lines):",
          "three reports saved",
          "</persisted-output>",
        ].join("\n"),
      }),
    );
    await expand(container);
    expect(container.querySelector("[data-testid='node-repl-result-surface']")?.textContent).toBe(
      "three reports saved",
    );
    expect(textOf(container)).toContain("完整结果已保存（2.5 MB）");
    expect(
      [...container.querySelectorAll("button")].some((button) =>
        button.textContent?.includes("查看完整结果"),
      ),
    ).toBe(false);
  });

  it("loads the full result by its transcript tool ID and removes the snapshot notice on refresh", async () => {
    const node = makeNode({
      toolName: "js",
      output: "preview only",
      snapshotRefs: [
        {
          field: "output",
          refId: "node-result",
          hash: "revision-a",
          fullBytes: 4096,
          previewBytes: 128,
        },
      ],
    });
    const platform = makePlatform();
    const load = vi.fn<(id: string) => void>();
    const { container, update } = renderToolNode(node, {
      onLoadFullToolCallFields: load,
      platform: platform.service,
    });
    await expand(container);
    await click(buttonByLabel(container, "加载完整工具数据"));
    expect(load.mock.calls).toEqual([[node.toolCall.toolId]]);
    update({
      ...node,
      toolCall: { ...node.toolCall, output: "preview only\nrestored result", snapshotRefs: [] },
    });
    await click(buttonByLabel(container, "复制结果"));
    expect(platform.clipboard).toEqual(["preview only\nrestored result"]);
    expect(textOf(container)).not.toContain("加载完整工具数据");
  });
});
