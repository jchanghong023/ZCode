// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "bun:test";
import { ExecuteToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/execute.js";
import { ExecuteCommand } from "../../../packages/ui/src/ToolCallBlocks/renderers/ExecuteCommand.js";
import { ExecuteOutput } from "../../../packages/ui/src/ToolCallBlocks/renderers/ExecuteOutput.js";
import { render } from "../support/render.js";
import {
  buttonByLabel,
  click,
  dispatch,
  expand,
  makeNode,
  makePlatform,
  renderDirect,
  renderToolNode,
  textOf,
  wrap,
} from "./fixtures.js";

describe("ExecuteToolCallBlock via ToolCallBlock", () => {
  it("description stays as secondary text after expanding; detail shows real command and output", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Bash",
        kind: "shell",
        input: { command: "ls -la src", description: "列出源码" },
        output: "a.ts\nb.ts",
      }),
    );
    expect(textOf(container)).toContain("列出源码");
    expect(textOf(container)).toContain("已执行");
    await expand(container);
    expect(textOf(container)).toContain("列出源码");
    expect(textOf(container)).toContain("ls -la src");
    expect(textOf(container)).toContain("a.ts");
    const detail = container.querySelector("[data-testid='execute-detail']");
    expect(detail).toBeTruthy();
  });

  it("without description the command summary hides when open (no duplication with detail)", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Bash",
        kind: "shell",
        input: { command: "npm run build" },
        output: "built ok",
      }),
    );
    expect(textOf(container)).toContain("npm run build");
    await expand(container);
    // 展开后摘要行不再重复命令，但详情里仍有命令本体
    const summary = container.querySelector(".tool-summary-content");
    expect(summary?.textContent ?? "").not.toContain("npm run build");
    expect(textOf(container)).toContain("npm run build");
    expect(textOf(container)).toContain("built ok");
  });

  it("running execute shows running label and streaming output after expand", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Bash",
        kind: "shell",
        status: "in_progress",
        input: { command: "sleep 10 && echo done" },
        output: "partial line",
      }),
    );
    expect(textOf(container)).toContain("正在执行");
    await expand(container);
    expect(textOf(container)).toContain("partial line");
    expect(container.querySelector("[data-testid='bash-output-preview-full']")).toBeTruthy();
  });

  it("running execute prefers structured outputPreview fullText over stale output", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Bash",
        kind: "shell",
        status: "in_progress",
        input: { command: "make all" },
        output: "stale",
        raw: {
          outputPreview: {
            text: "tail",
            fullText: "fresh full output",
            totalLines: 3,
            totalBytes: 17,
            linesEstimated: false,
          },
        },
      }),
    );
    await expand(container);
    expect(textOf(container)).toContain("fresh full output");
    expect(textOf(container)).not.toContain("stale");
  });

  it("completed execute prefers bash_output display output over raw output text", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Bash",
        kind: "shell",
        input: { command: "cat log.txt" },
        output: "raw-version",
        raw: { display: { kind: "bash_output", output: "display-version", truncated: false } },
      }),
    );
    await expand(container);
    expect(textOf(container)).toContain("display-version");
    expect(textOf(container)).not.toContain("raw-version");
  });

  it("failed execute exposes failure reason and copy; distinct output stays in detail", async () => {
    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "Bash",
        kind: "shell",
        status: "failed",
        error: "exit code 2: bad flag",
        input: { command: "tool --bad" },
        output: "usage: tool [options]",
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("执行失败");
    await click(buttonByLabel(container, "查看失败原因"));
    expect(textOf(container)).toContain("exit code 2: bad flag");
    await click(buttonByLabel(container, "复制"));
    expect(platform.clipboard).toContain("exit code 2: bad flag");
    await expand(container);
    expect(textOf(container)).toContain("usage: tool [options]");
  });

  it("failed execute whose output equals error shows it once in detail (output, not duplicated)", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Bash",
        kind: "shell",
        status: "failed",
        error: "boom",
        input: { command: "explode" },
        output: "boom",
      }),
    );
    await expand(container);
    const detail = container.querySelector("[data-testid='execute-detail']");
    expect(detail?.textContent ?? "").toContain("explode");
    expect((detail?.textContent ?? "").split("boom").length - 1).toBe(1);
  });

  it("backgrounded completed execute shows background status word", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Bash",
        kind: "shell",
        backgrounded: true,
        input: { command: "long-job" },
        output: "started",
      }),
    );
    expect(textOf(container)).toContain("后台运行中");
  });

  it("execute without command or output has no toggle", () => {
    const { container } = renderToolNode(
      makeNode({ toolName: "Bash", kind: "shell", input: {}, output: undefined }),
    );
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
  });

  it("permission-preview execute hides output entirely (direct context)", async () => {
    const { container } = renderDirect(
      ExecuteToolCallBlock,
      {
        toolName: "Bash",
        kind: "shell",
        status: "in_progress",
        input: { command: "rm -rf build" },
        output: "should-not-show",
      },
      { isPermissionPreview: true, forceOpen: true },
    );
    // forceOpen 渲染详情，但输出被权限预览门控隐藏；命令仍可见供审批确认
    const detail = container.querySelector("[data-testid='execute-detail']");
    expect(detail).toBeTruthy();
    expect(textOf(container)).toContain("rm -rf build");
    expect(textOf(container)).not.toContain("should-not-show");
  });

  it("snapshot notice disables reentry during a load, allows retry, and shows the newly loaded output", async () => {
    const first = Promise.withResolvers<boolean>();
    const onLoadFullToolCallFields = vi
      .fn<(id: string) => Promise<boolean>>()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(true);
    const node = makeNode({
      toolName: "Bash",
      kind: "shell",
      input: { command: "cat big.log" },
      output: "head",
      snapshotRefs: [
        { field: "output", refId: "r1", hash: "h1", fullBytes: 4096, previewBytes: 512 },
      ],
    });
    const { container, update } = renderToolNode(node, { onLoadFullToolCallFields });
    expect(textOf(container)).toContain("512 B");
    expect(textOf(container)).toContain("4 KB");
    await click(buttonByLabel(container, "加载完整工具数据"));
    expect(buttonByLabel(container, "正在加载...").disabled).toBe(true);
    expect(onLoadFullToolCallFields.mock.calls).toEqual([[node.toolCall.toolId]]);
    await act(async () => first.reject(new Error("read timed out")));
    await click(buttonByLabel(container, "加载失败，重试"));
    expect(onLoadFullToolCallFields.mock.calls).toEqual([
      [node.toolCall.toolId],
      [node.toolCall.toolId],
    ]);

    update({
      ...node,
      toolCall: { ...node.toolCall, snapshotRefs: [], output: "head\nrestored tail of request" },
    });
    expect(textOf(container)).not.toContain("加载完整工具数据");
    await expand(container);
    expect(textOf(container)).toContain("restored tail of request");
  });
});

describe("ExecuteCommand overflow toggle", () => {
  it("long command offers expand/collapse that toggles expanded state and scrolls to top", async () => {
    // jsdom 无布局：给 execute-command 元素报告“内容溢出”的尺寸
    const elProto = Element.prototype as unknown as Record<string, unknown>;
    const origScrollHeight = Object.getOwnPropertyDescriptor(elProto, "scrollHeight");
    const origClientHeight = Object.getOwnPropertyDescriptor(elProto, "clientHeight");
    Object.defineProperty(elProto, "scrollHeight", {
      configurable: true,
      get(this: Element) {
        return this.getAttribute?.("data-testid") === "execute-command" ? 100 : 0;
      },
    });
    Object.defineProperty(elProto, "clientHeight", {
      configurable: true,
      get() {
        return 10;
      },
    });
    try {
      const { container } = render(wrap(<ExecuteCommand command={"line1\nline2\nline3\nline4"} />));
      const toggle = buttonByLabel(container, "展开命令");
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      await click(toggle);
      const collapse = buttonByLabel(container, "收起");
      expect(collapse.getAttribute("aria-expanded")).toBe("true");
      const region = container.querySelector("[data-testid='execute-command']");
      expect(region?.getAttribute("tabindex")).toBe("0");
      await click(collapse);
      expect(buttonByLabel(container, "展开命令").getAttribute("aria-expanded")).toBe("false");
    } finally {
      if (origScrollHeight) Object.defineProperty(elProto, "scrollHeight", origScrollHeight);
      else delete elProto.scrollHeight;
      if (origClientHeight) Object.defineProperty(elProto, "clientHeight", origClientHeight);
      else delete elProto.clientHeight;
    }
  });

  it("short command renders prompt and text without toggle", () => {
    const { container } = render(wrap(<ExecuteCommand command="ls" />));
    expect(container.querySelector("[data-testid='execute-command-prompt']")?.textContent).toBe(
      "$",
    );
    expect(textOf(container)).toContain("ls");
    expect(container.querySelector("[data-command-preview-toggle]")).toBeNull();
  });
});

describe("ExecuteOutput follow/freeze", () => {
  it("streaming output auto-scrolls, user scroll-up freezes, scroll-to-bottom resumes following", async () => {
    const scroll = render(wrap(<ExecuteOutput text="v1" running={true} />));
    const viewport = scroll.container.querySelector(
      "[data-testid='bash-output-scroll']",
    ) as HTMLElement;
    expect(viewport).toBeTruthy();
    expect(
      scroll.container.querySelector("[data-testid='bash-output-preview-full']")?.textContent,
    ).toBe("v1");

    // 程序吸底后浏览器位置被记为 previousTop；用定义属性模拟可滚动视口
    Object.defineProperties(viewport, {
      scrollHeight: { configurable: true, get: () => 100 },
      clientHeight: { configurable: true, get: () => 50 },
    });
    viewport.scrollTop = 90;
    await act(async () => {
      scroll.rerender(wrap(<ExecuteOutput text="v2-longer-output" running={true} />));
    });
    expect(
      scroll.container.querySelector("[data-testid='bash-output-preview-full']")?.textContent,
    ).toBe("v2-longer-output");

    // 上滚离开底部 -> 冻结当前文本
    viewport.scrollTop = 10;
    await dispatch(viewport, new Event("scroll"));
    expect(viewport.getAttribute("data-following")).toBe("false");
    await act(async () => {
      scroll.rerender(wrap(<ExecuteOutput text="v3-should-not-replace" running={true} />));
    });
    expect(scroll.container.textContent).toContain("v2-longer-output");
    expect(scroll.container.textContent).not.toContain("v3-should-not-replace");

    // 滚回底部 -> 恢复跟随并显示最新文本
    viewport.scrollTop = 50;
    await dispatch(viewport, new Event("scroll"));
    expect(viewport.getAttribute("data-following")).toBe("true");
    expect(scroll.container.textContent).toContain("v3-should-not-replace");
  });

  it("completed output uses result testid and does not freeze on scroll", async () => {
    const { container } = render(wrap(<ExecuteOutput text="final result" running={false} />));
    expect(container.querySelector("[data-testid='bash-result-output']")?.textContent).toBe(
      "final result",
    );
    const viewport = container.querySelector("[data-testid='bash-output-scroll']") as HTMLElement;
    Object.defineProperties(viewport, {
      scrollHeight: { configurable: true, get: () => 100 },
      clientHeight: { configurable: true, get: () => 50 },
    });
    viewport.scrollTop = 80;
    await dispatch(viewport, new Event("scroll"));
    expect(viewport.getAttribute("data-following")).toBe("true");
  });
});

describe("Search / ToolSearch rendering", () => {
  it("grep card shows query summary and expands parameters + result sections with copy affordances", async () => {
    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "Grep",
        kind: "search",
        input: { pattern: "TODO-fixme", path: "src" },
        output: "src/a.ts:1: TODO-fixme here",
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("TODO-fixme");
    expect(textOf(container)).toContain("已搜索");
    await expand(container);
    expect(textOf(container)).toContain("调用参数");
    expect(textOf(container)).toContain("结果");
    expect(textOf(container)).toContain("src/a.ts:1: TODO-fixme here");
    // ToolDetailSection 复制按钮以区块标签命名，复制的是参数文本
    const copyButtons = [...container.querySelectorAll("button")].filter((b) =>
      (b.getAttribute("aria-label") ?? "").startsWith("复制"),
    );
    expect(copyButtons.length).toBeGreaterThanOrEqual(2);
    await click(copyButtons[0]!);
    expect(platform.clipboard.length).toBeGreaterThan(0);
    expect(platform.clipboard[0]).toContain("TODO-fixme");
  });

  it("tool search select: query renders tool names, plain query renders query text", () => {
    const selected = renderToolNode(
      makeNode({
        toolName: "ToolSearch",
        kind: "search",
        input: { query: "select:Read, Write" },
        output: "ok",
      }),
    );
    expect(textOf(selected.container)).toContain("搜索工具：Read, Write");

    const plain = renderToolNode(
      makeNode({
        toolName: "LocalToolSearch",
        kind: "search",
        input: { query: "web search" },
        output: "ok",
      }),
    );
    expect(textOf(plain.container)).toContain("搜索工具：web search");

    const empty = renderToolNode(
      makeNode({ toolName: "ToolSearch", kind: "search", input: {}, output: undefined }),
    );
    expect(textOf(empty.container)).toContain("搜索工具");
  });

  it("failed search shows failure status and keeps distinct output in detail", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Glob",
        kind: "search",
        status: "failed",
        error: "rg exited 2",
        input: { pattern: "**/*.ts" },
        output: "partial matches",
      }),
    );
    expect(textOf(container)).toContain("执行失败");
    await expand(container);
    expect(textOf(container)).toContain("partial matches");
  });

  it("search running label and toggle absent without details", () => {
    const running = renderToolNode(
      makeNode({
        toolName: "Grep",
        kind: "search",
        status: "in_progress",
        input: { pattern: "needle" },
      }),
    );
    expect(textOf(running.container)).toContain("正在搜索");
    const bare = renderToolNode(
      makeNode({ toolName: "Grep", kind: "search", input: {}, output: undefined }),
    );
    expect(bare.container.querySelector("[aria-label='展开工具详情']")).toBeNull();
  });
});
