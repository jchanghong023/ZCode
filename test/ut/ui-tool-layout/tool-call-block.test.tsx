// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import { isAgentToolCall, ToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks.js";
import type { TaskChatToolCallTreeNode } from "../../../packages/ui/src/lib/toolCallTree.js";
import type { TaskChatToolCall } from "../../../packages/ui/src/lib/taskChatMessageTypes.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "../../../packages/ui/src/lib/codePreviewSettings.js";
import { SummaryIconOnlyContext } from "../../../packages/ui/src/v4/conversationRowContext.js";
import { byLabel, click, nextId, textOf, wrap } from "./harness.js";
import { render } from "../support/render.js";
import type { ComponentProps, ReactNode } from "react";

function call(patch: Partial<TaskChatToolCall> = {}): TaskChatToolCall {
  return {
    toolId: nextId("block"),
    kind: "mystery",
    toolName: "mystery_tool",
    title: "Mystery Title XYZ",
    status: "completed",
    input: { q: "alpha" },
    output: "mystery-output",
    ...patch,
  };
}

function node(
  patch: Partial<TaskChatToolCall> = {},
  children: TaskChatToolCallTreeNode[] = [],
): TaskChatToolCallTreeNode {
  return { toolCall: call(patch), childToolCalls: children };
}

type BlockOverrides = Partial<Omit<ComponentProps<typeof ToolCallBlock>, "toolCallNode">>;

function block(n: TaskChatToolCallTreeNode, extra: BlockOverrides = {}) {
  return (
    <ToolCallBlock
      toolCallNode={n}
      workspacePath="/workspace"
      theme="light"
      codePreviewSettings={DEFAULT_CODE_PREVIEW_SETTINGS}
      {...extra}
    />
  );
}

function renderBlock(
  n: TaskChatToolCallTreeNode,
  extra: BlockOverrides = {},
  outer?: (node: ReactNode) => ReactNode,
) {
  const inner = block(n, extra);
  return render(wrap(outer ? outer(inner) : inner));
}

describe("ToolCallBlock 根入口", () => {
  it("外层带 data-testid/tool-call-id/tool-name/status，渲染通用回退标题", () => {
    const n = node({
      toolId: "blk-1",
      status: "failed",
      title: "炸掉的操作",
      error: "失败细节文本",
    });
    const view = renderBlock(n);
    const wrapEl = view.container.querySelector('[data-testid$="blk-1"]');
    expect(wrapEl).toBeTruthy();
    expect(wrapEl?.getAttribute("data-tool-call-id")).toBe("blk-1");
    expect(wrapEl?.getAttribute("data-tool-name")).toBe("mystery_tool");
    expect(wrapEl?.getAttribute("data-status")).toBe("failed");
    expect(textOf(view.container)).toContain("炸掉的操作");
  });

  it("toolName 缺失时 data-tool-name 回退到 kind", () => {
    const n = node({ toolId: "blk-2", toolName: undefined, kind: "legacy-kind" });
    const view = renderBlock(n);
    expect(
      view.container.querySelector('[data-tool-call-id="blk-2"]')?.getAttribute("data-tool-name"),
    ).toBe("legacy-kind");
  });

  it("showTodoToolCalls=false 时 todo 家族工具整卡不渲染（且切换不崩溃）", () => {
    const todoNode = node({
      toolId: "todo-1",
      toolName: "TodoWrite",
      kind: "TodoWrite",
      input: { todos: [] },
    });
    const hidden = renderBlock(todoNode, { showTodoToolCalls: false });
    expect(textOf(hidden.container).trim()).toBe("");
    const shown = renderBlock(todoNode, { showTodoToolCalls: true });
    expect(shown.container.querySelector('[data-tool-call-id="todo-1"]')).toBeTruthy();
  });

  it("同一棵树从隐藏切到显示不触发 hooks 顺序崩溃，反之亦然", () => {
    const n = node({
      toolId: "todo-2",
      toolName: "TodoWrite",
      kind: "TodoWrite",
      input: { todos: [] },
    });
    const view = renderBlock(n, { showTodoToolCalls: false });
    expect(textOf(view.container).trim()).toBe("");
    view.rerender(wrap(block(n, { showTodoToolCalls: true })));
    expect(view.container.querySelector('[data-tool-call-id="todo-2"]')).toBeTruthy();
    view.rerender(wrap(block(n, { showTodoToolCalls: false })));
    expect(textOf(view.container).trim()).toBe("");
  });

  it("后台运行中的工具状态词为后台运行中（优先于运行中）", () => {
    const n = node({ status: "in_progress", backgrounded: true });
    const view = renderBlock(n);
    expect(textOf(view.container)).toContain("后台运行中");
  });

  it("嵌套子工具：展开父卡后子卡出现并带子代理来源徽标，父卡无此徽标", async () => {
    const child = node({
      toolId: "child-1",
      title: "Child Mystery Title",
      parentToolUseId: "parent-1",
    });
    const parent = node({ toolId: "parent-1", title: "Parent Mystery Title" }, [child]);
    const view = renderBlock(parent);
    expect(textOf(view.container)).toContain("Parent Mystery Title");
    await click(byLabel(view.container, "展开工具详情"));
    expect(textOf(view.container)).toContain("Child Mystery Title");
    expect(view.container.querySelector('[data-tool-call-id="child-1"]')).toBeTruthy();
    // 子卡来源徽标恰好一份（父卡无）
    const badges = [...view.container.querySelectorAll("span")].filter(
      (s) => s.textContent === "子代理",
    );
    expect(badges.length).toBe(1);
  });

  it("suppressSourceLabel 时子卡不显示来源徽标", async () => {
    const child = node({ toolId: "child-2", title: "Child Two", parentToolUseId: "p2" });
    const parent = node({ toolId: "p2", title: "Parent Two" }, [child]);
    const view = renderBlock(parent, { suppressSourceLabel: true });
    await click(byLabel(view.container, "展开工具详情"));
    expect(textOf(view.container)).toContain("Child Two");
    expect(textOf(view.container)).not.toContain("子代理");
  });

  it("depth>0 的子卡即使无 parentToolUseId 也标记为子代理来源", async () => {
    const child = node({ toolId: "child-3", title: "Deep Child" });
    const parent = node({ toolId: "p3", title: "Deep Parent" }, [child]);
    const view = renderBlock(parent);
    await click(byLabel(view.container, "展开工具详情"));
    expect(
      [...view.container.querySelectorAll("span")].some((s) => s.textContent === "子代理"),
    ).toBe(true);
  });

  it("SummaryIconOnlyContext 时无外层工具卡 div（图标投影不重复身份节点）", () => {
    const n = node({ toolId: "icononly-1" });
    const view = renderBlock(n, {}, (inner) => (
      <SummaryIconOnlyContext.Provider value={true}>{inner}</SummaryIconOnlyContext.Provider>
    ));
    expect(view.container.querySelector('[data-tool-call-id="icononly-1"]')).toBeNull();
  });

  it("onOpenWorkflowRun 等根回调不丢给子卡渲染上下文的关键路径：子卡仍可独立渲染", async () => {
    const onOpenWorkflowRun = vi.fn();
    const child = node({ toolId: "child-4", title: "WF Child" });
    const parent = node({ toolId: "p4", title: "WF Parent" }, [child]);
    const view = renderBlock(parent, { onOpenWorkflowRun });
    await click(byLabel(view.container, "展开工具详情"));
    expect(textOf(view.container)).toContain("WF Child");
    expect(onOpenWorkflowRun).not.toHaveBeenCalled();
  });

  it("rerender 到另一 toolId 时外层身份属性同步更新", () => {
    const view = renderBlock(node({ toolId: "swap-1", title: "第一卡" }));
    expect(view.container.querySelector('[data-tool-call-id="swap-1"]')).toBeTruthy();
    view.rerender(wrap(block(node({ toolId: "swap-2", title: "第二卡" }))));
    expect(view.container.querySelector('[data-tool-call-id="swap-1"]')).toBeNull();
    expect(
      view.container.querySelector('[data-tool-call-id="swap-2"]')?.getAttribute("data-status"),
    ).toBe("completed");
    expect(textOf(view.container)).toContain("第二卡");
  });
});

describe("isAgentToolCall", () => {
  it("agent 家族工具判 true，其余工具判 false", () => {
    expect(isAgentToolCall(call({ toolName: "Agent", kind: "agent" }))).toBe(true);
    expect(isAgentToolCall(call({ toolName: "Task", kind: "think", title: "Task" }))).toBe(true);
    expect(isAgentToolCall(call({ toolName: "read", kind: "read" }))).toBe(false);
    expect(isAgentToolCall(call({ toolName: "mystery_tool", kind: "mystery" }))).toBe(false);
  });
});
