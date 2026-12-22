// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import { AgentToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/agent.js";
import { NodeReplToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/node-repl.js";
import type { CodeViewerSource } from "../../../packages/ui/src/lib/codeViewer.js";
import {
  buttonByLabel,
  buttonsByLabel,
  click,
  expand,
  makeNode,
  makePlatform,
  renderDirect,
  renderToolNode,
  textOf,
  toggleButton,
} from "./fixtures.js";

const mcpDisplayRaw = {
  display: {
    kind: "mcp_tool",
    serverName: "my-server",
    toolName: "do_thing",
    description: "Does the thing carefully",
  },
};

describe("AgentToolCallBlock rendering", () => {
  it("completed agent: summary shows name+description; expand shows prompt, thought, output and child tools", async () => {
    const child = makeNode({
      toolName: "Bash",
      kind: "shell",
      title: "child-cmd",
      input: { command: "echo child-ran" },
      output: "child-ran",
    });
    const { container } = renderToolNode(
      makeNode(
        {
          toolName: "Agent",
          kind: "agent",
          input: {
            subagent_type: "code-reviewer",
            description: "审查这次改动",
            prompt: "请审查登录流程的边界情况",
          },
          content: "审查结论：发现两处边界问题",
          thought: "先看登录入口再看会话过期",
        },
        [child],
      ),
    );
    expect(textOf(container)).toContain("审查这次改动");
    expect(textOf(container)).not.toContain("审查结论");
    await expand(container);
    expect(textOf(container)).toContain("提示词");
    expect(textOf(container)).toContain("请审查登录流程的边界情况");
    expect(textOf(container)).toContain("子代理思考");
    expect(textOf(container)).toContain("先看登录入口再看会话过期");
    expect(textOf(container)).toContain("子代理输出");
    expect(textOf(container)).toContain("审查结论：发现两处边界问题");
    // 子工具经真实嵌套 renderer 渲染在展开区
    expect(textOf(container)).toContain("echo child-ran");
  });

  it("running agent summary previews the latest child file without opening the parent", async () => {
    const open = vi.fn<(source: CodeViewerSource) => void>();
    const child = makeNode({
      toolName: "Read",
      kind: "read",
      status: "in_progress",
      input: { file_path: "/workspace/src/latest.ts" },
    });
    const { container } = renderToolNode(
      makeNode(
        {
          toolName: "Agent",
          kind: "agent",
          status: "in_progress",
          input: { subagent_type: "explorer", description: "探索代码库", prompt: "找入口" },
        },
        [child],
      ),
      { onOpenCodeViewer: open },
    );
    expect(textOf(container)).toContain("latest.ts");
    expect(textOf(container)).toContain("正在读取");
    expect(textOf(container)).not.toContain("找入口");
    await click(buttonByLabel(container, "latest.ts"));
    expect(open.mock.calls).toEqual([
      [{ type: "file", title: "latest.ts", path: "/workspace/src/latest.ts" }],
    ]);
    expect(toggleButton(container).getAttribute("aria-expanded")).toBe("false");
  });

  it("running summary tracks child tool families and skips an incomplete read instead of hiding the last action", () => {
    const node = makeNode(
      {
        toolName: "Agent",
        kind: "agent",
        status: "in_progress",
        input: { prompt: "核对发布过程", subagent_type: "reviewer" },
      },
      [makeNode({ toolName: "WebFetch", input: { url: "https://example.test/release" } })],
    );
    const { container, update } = renderToolNode(node);
    const summary = () => toggleButton(container).textContent;
    expect(summary()).toContain("正在抓取");
    expect(summary()).toContain("https://example.test/release");

    const shell = makeNode({ toolName: "Bash", input: { command: "git status --short" } });
    const read = makeNode({ toolName: "Read", status: "pending", input: {} });
    update({ ...node, childToolCalls: [...node.childToolCalls, shell, read] });
    expect(summary()).toContain("git status --short");
    expect(summary()).not.toContain("https://example.test/release");

    const todo = makeNode({
      toolName: "TodoWrite",
      kind: "todo",
      title: "TodoWrite",
      input: {
        todos: [
          { content: "比对构建产物", status: "completed" },
          { content: "复核发布门禁", status: "in_progress" },
        ],
      },
    });
    update({ ...node, childToolCalls: [todo] });
    expect(summary()).toMatch(/1\/2.*复核发布门禁/);
    update({
      ...node,
      childToolCalls: [makeNode({ toolName: "PublishReport", title: "登记检查结果" })],
    });
    expect(summary()).toContain("登记检查结果");
  });

  it("loads each child tool snapshot by its own ID, never by the enclosing agent ID", async () => {
    const fixtures = [
      {
        toolName: "Read",
        input: { path: "/workspace/config.ts" },
        output: "config excerpt",
        inner: false,
      },
      {
        toolName: "TaskOutput",
        input: { task_id: "job-78" },
        raw: { display: { kind: "task_output", retrievalStatus: "not_ready" } },
        inner: false,
      },
      {
        toolName: "SearchRecords",
        input: { query: "release" },
        output: "first match",
        inner: true,
      },
      {
        toolName: "mcp__docs__query",
        input: { query: "review" },
        output: "docs excerpt",
        inner: true,
      },
      { toolName: "ListModels", output: { models: [] }, inner: false },
      {
        toolName: "ReadSessionContext",
        input: { query: "earlier decision" },
        output: "decision excerpt",
        inner: false,
      },
      { toolName: "Grep", input: { pattern: "release-notes" }, output: "matches", inner: false },
      { toolName: "GoalRead", output: { goal: "Verify release" }, inner: true },
    ] as const;
    const children = fixtures.map(({ inner, ...call }) => ({
      inner,
      node: makeNode({
        ...call,
        snapshotRefs: [
          {
            field: "output",
            refId: `ref-${call.toolName}`,
            hash: "revision-a",
            fullBytes: 1_200_000,
            previewBytes: 200,
          },
        ],
      }),
    }));
    const onLoadFullToolCallFields = vi
      .fn<(id: string) => Promise<boolean>>()
      .mockResolvedValue(true);
    const { container } = renderToolNode(
      makeNode(
        {
          toolName: "Agent",
          kind: "agent",
          input: { description: "准备发布审核证据" },
        },
        children.map(({ node }) => node),
      ),
      { onLoadFullToolCallFields },
    );
    await expand(container);
    for (const { inner, node } of children) {
      const id = node.toolCall.toolId;
      const childCard = container.querySelector<HTMLElement>(`[data-tool-call-id="${id}"]`);
      if (!childCard) throw new Error(`Child ${id} is not rendered`);
      if (inner) await expand(childCard);
      await click(buttonByLabel(childCard, "加载完整工具数据"));
    }
    expect(onLoadFullToolCallFields.mock.calls).toEqual(
      children.map(({ node }) => [node.toolCall.toolId]),
    );
  });

  it("failed agent hides activity output and exposes failure reason with copy", async () => {
    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "Agent",
        kind: "agent",
        status: "failed",
        error: "agent crashed hard",
        input: { subagent_type: "worker", description: "干活", prompt: "做事" },
        content: "hidden-activity-body",
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("执行失败");
    await expand(container);
    expect(textOf(container)).not.toContain("hidden-activity-body");
    await click(buttonByLabel(container, "查看失败原因"));
    expect(textOf(container)).toContain("agent crashed hard");
    await click(buttonByLabel(container, "复制"));
    expect(platform.clipboard).toContain("agent crashed hard");
  });

  it("native task completed with empty output shows no-output notice instead of status", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "task",
        kind: "agent",
        input: { description: "写周报" },
        output: "",
      }),
    );
    expect(textOf(container)).toContain("已完成，无输出");
  });

  it("native task completed with output but no content shows no-result notice", () => {
    // content 缺席时 activityContent 回退到 output 文本；构造 output 为结构化对象使文本为空
    const { container } = renderDirect(AgentToolCallBlock, {
      toolName: "task",
      kind: "agent",
      input: { description: "写周报" },
      output: { weird: true },
      content: undefined,
    });
    expect(textOf(container)).toContain("未记录执行结果");
  });

  it("uses the projected agent type and collapses open child details when the parent completes", async () => {
    const child = makeNode({
      toolName: "Grep",
      kind: "search",
      status: "in_progress",
      input: { pattern: "latest-child-query" },
    });
    const node = makeNode(
      {
        toolName: "Agent",
        kind: "agent",
        status: "in_progress",
        input: { subagent_type: "planned-role", description: "检查新版接口", prompt: "核对合同" },
      },
      [child],
    );
    const { container, update } = renderToolNode(node, {
      authoritativeAgentType: "actual-reviewer",
    });
    expect(textOf(container)).toContain("Actual Reviewer");
    expect(textOf(container)).not.toContain("Planned Role");
    expect(textOf(container)).toContain("latest-child-query");

    await expand(container);
    expect(textOf(container)).toContain("核对合同");
    update({
      ...node,
      toolCall: { ...node.toolCall, status: "completed", content: "核对结束，接口一致" },
    });
    expect(toggleButton(container).getAttribute("aria-expanded")).toBe("false");
    expect(toggleButton(container).textContent).toContain("检查新版接口");
    expect(toggleButton(container).textContent).not.toContain("latest-child-query");

    await expand(container);
    expect(textOf(container)).toContain("核对结束，接口一致");
  });

  it("background agent running: process section shows launched + streaming states and output file", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Agent",
        kind: "agent",
        status: "in_progress",
        input: {
          subagent_type: "worker",
          description: "后台干活",
          prompt: "做",
          run_in_background: true,
        },
        content: "partial activity",
        raw: { _meta: { zcode: { backgroundAgent: { outputFile: "/tmp/agent-out.jsonl" } } } },
      }),
    );
    await expand(container);
    const section = container.querySelector("[data-background-agent-activity-status]");
    expect(section?.getAttribute("data-background-agent-launch-status")).toBe("launched");
    expect(section?.getAttribute("data-background-agent-activity-status")).toBe("streaming");
    expect(textOf(container)).toContain("/tmp/agent-out.jsonl");
    expect(textOf(container)).toContain("后台运行中，正在同步输出");
  });

  it("background agent completed without activity: received/waiting states by activity presence", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Agent",
        kind: "agent",
        status: "completed",
        input: {
          subagent_type: "worker",
          description: "后台干活",
          prompt: "做",
          run_in_background: true,
        },
        raw: { _meta: { zcode: { backgroundAgent: { outputFile: "/tmp/o2.jsonl" } } } },
      }),
    );
    await expand(container);
    const section = container.querySelector("[data-background-agent-activity-status]");
    expect(section?.getAttribute("data-background-agent-activity-status")).toBe("waiting");
    expect(textOf(container)).toContain("等待子代理结果");
  });

  it("pending agent whose summary duplicates its name shows status word in summary", () => {
    const { container } = renderDirect(
      AgentToolCallBlock,
      {
        toolName: "Agent",
        kind: "agent",
        status: "pending",
        input: { subagent_type: "reviewer", description: "reviewer" },
      },
      { statusLabel: "PENDING-WORD", isRunning: false },
    );
    expect(textOf(container)).toContain("PENDING-WORD");
  });

  it("agent without prompt/output/children has no toggle", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Agent",
        kind: "agent",
        title: "待命的工人",
        input: { subagent_type: "worker" },
        content: undefined,
        output: undefined,
      }),
    );
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
  });

  it("agent output truncated flag shows truncation notice in expanded content", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Agent",
        kind: "agent",
        input: { subagent_type: "worker", description: "长输出", prompt: "p" },
        content: "long agent body",
        raw: { outputTruncated: true },
      }),
    );
    await expand(container);
    expect(textOf(container)).toContain("long agent body");
    expect(textOf(container)).toContain("结果已截断");
  });
});

describe("McpToolCallBlock rendering", () => {
  it("compact result renders as plain surface; call details expand description + parameters", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "custom_mcp",
        kind: "mcp",
        input: { path: "/tmp/x", count: 3 },
        output: "short ok result",
        raw: mcpDisplayRaw,
      }),
    );
    expect(textOf(container)).toContain("MCP");
    expect(textOf(container)).toContain("Do thing");
    await expand(container);
    const surface = container.querySelector("[data-testid='mcp-result-surface']");
    expect(surface?.tagName).toBe("P");
    expect(surface?.textContent).toContain("short ok result");
    expect(textOf(container)).not.toContain("Does the thing carefully");
    await click(buttonByLabel(container, "查看调用详情"));
    expect(textOf(container)).toContain("Does the thing carefully");
    expect(textOf(container)).toContain("调用参数");
    expect(buttonByLabel(container, "查看调用详情").getAttribute("aria-expanded")).toBe("true");
  });

  it("deduplicates the legacy MCP server prefix; result actions copy JSON and change wrapping", async () => {
    const output = JSON.stringify({ env: "prod", region: "eu" }, null, 2);
    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "mcp__firebase__firebase_get_env",
        kind: "mcp",
        input: { project: "demo" },
        output,
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("Firebase");
    expect(textOf(container)).toContain("Get env");
    expect(textOf(container)).not.toContain("Firebase get env");
    await expand(container);
    await click(buttonByLabel(container, "复制结果"));
    expect(platform.clipboard).toEqual([output]);

    const wrapLines = buttonByLabel(container, "切换自动换行");
    expect(wrapLines.getAttribute("aria-pressed")).toBe("true");
    await click(wrapLines);
    expect(wrapLines.getAttribute("aria-pressed")).toBe("false");
  });

  it("running MCP with projected progress shows determinate progressbar with message", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "mcp__srv__long_op",
        kind: "mcp",
        status: "in_progress",
        input: {},
        raw: { progress: { fraction: 0.4, message: "Halfway there", updatedAt: 1 } },
      }),
    );
    const bar = container.querySelector("[role='progressbar']");
    expect(bar?.getAttribute("data-fraction")).toBe("0.400");
    expect(bar?.getAttribute("aria-valuenow")).toBe("0.4");
    expect(textOf(container)).toContain("Halfway there");
  });

  it("running MCP progress without fraction renders indeterminate bar", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "mcp__srv__long_op",
        kind: "mcp",
        status: "in_progress",
        input: {},
        raw: { progress: { message: "Working", updatedAt: 1 } },
      }),
    );
    const bar = container.querySelector("[role='progressbar']");
    expect(bar?.hasAttribute("data-fraction")).toBe(false);
    expect(bar?.hasAttribute("aria-valuenow")).toBe(false);
    expect(container.querySelector(".tool-call-progress-indeterminate")).toBeTruthy();
  });

  it("failed MCP suppresses result equal to error and exposes/copy failure reason", async () => {
    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "mcp__srv__boom",
        kind: "mcp",
        status: "failed",
        error: "mcp exploded",
        input: { a: 1 },
        output: "mcp exploded",
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("执行失败");
    await click(buttonByLabel(container, "查看失败原因"));
    expect(textOf(container)).toContain("mcp exploded");
    await click(buttonByLabel(container, "复制"));
    expect(platform.clipboard).toContain("mcp exploded");
  });

  it("pending MCP has no toggle even with description and parameters", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "custom_mcp",
        kind: "mcp",
        status: "pending",
        input: { path: "/x" },
        raw: mcpDisplayRaw,
      }),
    );
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
  });

  it("stopped MCP removes stale progress and still lets the user inspect the partial result", async () => {
    const node = makeNode({
      toolName: "mcp__docs__search",
      status: "in_progress",
      input: { query: "shipping" },
      raw: { progress: { fraction: 0.25, updatedAt: 1, message: "Indexing" } },
    });
    const { container, update } = renderToolNode(node);
    expect(container.querySelector("[role='progressbar']")?.textContent).toContain("Indexing");
    update({
      ...node,
      toolCall: { ...node.toolCall, status: "stopped", output: "Partial match found" },
    });
    expect(container.querySelector("[role='progressbar']")).toBeNull();
    expect(textOf(container)).toContain("已停止");
    await expand(container);
    expect(textOf(container)).toContain("Partial match found");
  });

  it("completed MCP with empty output shows no-result status word", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "mcp__srv__noop",
        kind: "mcp",
        input: {},
        output: undefined,
      }),
    );
    expect(textOf(container)).toContain("未记录执行结果");
  });
});

describe("NodeReplToolCallBlock rendering", () => {
  it("compact result keeps technical code behind a second disclosure", async () => {
    const platform = makePlatform();
    const code = "console.log(40 + 2)";
    const { container } = renderToolNode(
      makeNode({
        toolName: "js",
        kind: "node-repl",
        input: { code, title: "计算答案" },
        output: "42",
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("计算答案");
    await expand(container);
    const surface = container.querySelector("[data-testid='node-repl-result-surface']");
    expect(surface?.textContent).toContain("42");
    expect(buttonsByLabel(container, "复制执行细节")).toHaveLength(0);
    await click(buttonByLabel(container, "查看执行细节"));
    await click(buttonByLabel(container, "复制执行细节"));
    expect(platform.clipboard).toEqual([code]);
  });

  it("copies the multiline result, not the executed command", async () => {
    const platform = makePlatform();
    const output = "row one\nrow two\nrow three";
    const { container } = renderToolNode(
      makeNode({
        toolName: "js",
        kind: "node-repl",
        input: { code: "printRows()" },
        output,
      }),
      { platform: platform.service },
    );
    await expand(container);
    await click(buttonByLabel(container, "复制结果"));
    expect(platform.clipboard).toEqual([output]);
  });

  it("failed node-repl shows human-readable error and lets the user copy the code and stack separately", async () => {
    const platform = makePlatform();
    const stack = "at eval (workspace.ts:22:7)";
    const { container } = renderToolNode(
      makeNode({
        toolName: "js",
        kind: "node-repl",
        status: "failed",
        input: { code: "x + 1" },
        output: { error: { message: "x is not defined", name: "ReferenceError", stack } },
      }),
      { platform: platform.service },
    );
    await expand(container);
    expect(textOf(container)).toContain("ReferenceError: x is not defined");
    await click(buttonByLabel(container, "查看执行细节"));
    const copyButtons = buttonsByLabel(container, "复制执行细节");
    expect(copyButtons).toHaveLength(2);
    for (const copy of copyButtons) await click(copy);
    expect(platform.clipboard).toEqual(["x + 1", stack]);
  });

  it("reset operation completed shows reset title and no toggle", () => {
    const { container } = renderToolNode(
      makeNode({ toolName: "js_reset", kind: "node-repl", input: {}, output: undefined }),
    );
    expect(textOf(container)).toContain("已重置操作环境");
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
  });

  it("add-module-dir shows configured title with directory detail in summary", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "js_add_node_module_dir",
        kind: "node-repl",
        input: { path: "/workspace/node_modules/custom" },
        output: undefined,
      }),
    );
    expect(textOf(container)).toContain("/workspace/node_modules/custom");
  });

  it("completed run without result shows no-result placeholder after expand (forceOpen direct)", () => {
    const { container } = renderDirect(
      NodeReplToolCallBlock,
      { toolName: "js", kind: "node-repl", input: { code: "void 0" }, output: undefined },
      { forceOpen: true },
    );
    expect(textOf(container)).toContain("没有可展示的结果。");
  });

  it("image gallery opens the selected result, navigates to the next one, and restores focus to that thumbnail", async () => {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+l6A0AAAAASUVORK5CYII=";
    const icon =
      "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2010%2010'%3E%3Ccircle%20cx='5'%20cy='5'%20r='3'/%3E%3C/svg%3E";
    const { container } = renderToolNode(
      makeNode({
        toolName: "js",
        kind: "node-repl",
        input: { code: "screenshot()" },
        output: [
          { type: "text", text: "[Attached image/png]\n[Attached image/svg+xml]" },
          { type: "image", data: png, mimeType: "image/png" },
          { type: "image", src: icon, mimeType: "image/svg+xml" },
        ],
      }),
    );
    await expand(container);
    const [first, second] = container.querySelectorAll<HTMLButtonElement>(
      "[data-image-thumbnail-trigger]",
    );
    expect(first?.querySelector("img")?.getAttribute("src")).toBe(`data:image/png;base64,${png}`);
    expect(second?.querySelector("img")?.getAttribute("src")).toBe(icon);
    expect(textOf(container)).not.toContain("[Attached image/");
    await click(first!);
    const activeImage = () =>
      document.querySelector("[data-testid='node-repl-image-lightbox-image']");
    expect(activeImage()?.getAttribute("src")).toBe(`data:image/png;base64,${png}`);
    await click(buttonByLabel(document.body, "下一张图片"));
    expect(activeImage()?.getAttribute("src")).toBe(icon);
    await click(buttonByLabel(document.body, "关闭"));
    expect(activeImage()).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe<typeof second>(second));
  });

  it("browser turn-end images remain available directly in the transcript without a synthetic tool disclosure", () => {
    const src = "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E";
    const { container } = renderToolNode(
      makeNode({
        toolName: "mcp__node_repl__js",
        raw: {
          display: {
            kind: "node_repl_images",
            source: "browser_turn_end",
            images: [{ src, mimeType: "image/svg+xml" }],
          },
        },
      }),
    );
    expect(container.querySelector("[data-image-thumbnail-trigger] img")?.getAttribute("src")).toBe(
      src,
    );
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
  });

  it("persisted-output result offers open-full-result button wired to code viewer", async () => {
    const onOpenCodeViewer = vi.fn<(source: CodeViewerSource) => void>();
    const persisted = [
      "<persisted-output>",
      "Output too large (2.5 MB). Full output saved to: /tmp/full-result.txt",
      "",
      "Preview (first lines):",
      "preview head line",
      "</persisted-output>",
    ].join("\n");
    const { container } = renderToolNode(
      makeNode({
        toolName: "js",
        kind: "node-repl",
        input: { code: "dumpEverything()" },
        output: persisted,
      }),
      { onOpenCodeViewer },
    );
    await expand(container);
    expect(textOf(container)).toContain("preview head line");
    const openBtn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("查看完整结果"),
    );
    expect(openBtn).toBeTruthy();
    await click(openBtn!);
    expect(onOpenCodeViewer).toHaveBeenCalledWith({
      type: "file",
      title: expect.any(String),
      path: "/tmp/full-result.txt",
    });
  });
});
