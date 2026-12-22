// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import type { CodeViewerSource } from "../../../packages/ui/src/lib/codeViewer.js";
import {
  buttonByLabel,
  click,
  expand,
  makeNode,
  renderToolNode,
  textOf,
  toggleButton,
} from "./fixtures.js";

describe("replayed execute and file tools", () => {
  it.each([
    [
      "shell wrapper",
      "/bin/zsh -lc printf release",
      "printf release",
      { stdout: "release-1" },
      "release-1",
    ],
    [
      "shell argv",
      ["bash", "-lc", "git status"],
      "git status",
      { rawOutput: { message: "clean worktree" } },
      "clean worktree",
    ],
    [
      "direct argv",
      ["git", "diff", "--stat"],
      "git diff --stat",
      [null, "src/core.ts | 2", { text: "2 insertions" }],
      "src/core.ts | 2\n2 insertions",
    ],
    [
      "script field",
      { script: "echo staged", description: "检查暂存区" },
      "echo staged",
      { content: [0, " staged ", { text: "ready" }] },
      "staged\nready",
    ],
    [
      "legacy cmd field",
      { cmd: "git rev-list --count HEAD" },
      "git rev-list --count HEAD",
      47,
      "47",
    ],
    [
      "parsed string",
      { parsed_cmd: [null, "  ", "git branch --show-current"] },
      "git branch --show-current",
      "release",
      "release",
    ],
    [
      "parsed record",
      { parsed_cmd: [false, { cmd: "  " }, { command: "git rev-parse HEAD" }] },
      "git rev-parse HEAD",
      "abcd123",
      "abcd123",
    ],
    [
      "parsed script record",
      { parsed_cmd: [{ script: "printf ready" }] },
      "printf ready",
      "ready",
      "ready",
    ],
  ] as const)(
    "expands the complete command and output after replay of %s",
    async (_case, input, command, output, result) => {
      const { container } = renderToolNode(makeNode({ toolName: "Bash", input, output }));
      await expand(container);
      expect(container.querySelector("[data-testid='execute-command'] pre")?.textContent).toBe(
        command,
      );
      expect(container.querySelector("[data-testid='bash-result-output']")?.textContent).toBe(
        result,
      );
    },
  );

  it("missing command stays absent for a result-only replay of a failed invocation", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Bash",
        status: "failed",
        input: ["bash", "-lc"],
        raw: { rawOutput: { output: "No script was specified" }, outputTruncated: true },
      }),
    );
    await expand(container);
    expect(container.querySelector("[data-testid='execute-command']")).toBeNull();
    expect(textOf(container)).toContain("No script was specified");
    expect(textOf(container)).toContain("结果已截断");
  });

  it.each([
    [
      "command working directory",
      {
        cwd: "/workspace/",
        parsed_cmd: [null, { type: "read", name: "entry.ts", path: "src/entry.ts" }],
      },
      undefined,
      "/workspace/src/entry.ts",
      "entry.ts",
    ],
    [
      "legacy raw input",
      undefined,
      { rawInput: { filePath: "/workspace/README.md" } },
      "/workspace/README.md",
      "README.md",
    ],
    [
      "tagged legacy result",
      undefined,
      {
        rawInput: { filePath: "/wrong/path.ts" },
        rawOutput: { text: "<path>/workspace/actual.ts</path><type>file</type>" },
      },
      "/workspace/actual.ts",
      "actual.ts",
    ],
    [
      "nested tagged result",
      undefined,
      { content: ["", { content: { text: "<path>/workspace/index.md</path>" } }] },
      "/workspace/index.md",
      "index.md",
    ],
  ] as const)(
    "opens the original resolved file from %s",
    async (_case, input, raw, path, title) => {
      const open = vi.fn<(source: CodeViewerSource) => void>();
      const { container } = renderToolNode(
        makeNode({ toolName: "Read", input, raw, output: "stored excerpt" }),
        { onOpenCodeViewer: open },
      );
      await click(buttonByLabel(container, title));
      expect(open.mock.calls).toEqual([[{ type: "file", title, path }]]);
      expect(toggleButton(container).getAttribute("aria-expanded")).toBe("false");
      await expand(container);
      expect(textOf(container)).toContain("stored excerpt");
    },
  );

  it("tagged directory is not a file preview target when legacy input lacked a type", () => {
    const open = vi.fn<(source: CodeViewerSource) => void>();
    const { container } = renderToolNode(
      makeNode({
        toolName: "Read",
        raw: {
          rawInput: { filePath: "/workspace/config" },
          rawOutput: { text: "<path>/workspace/config</path><type>folder</type>" },
        },
      }),
      { onOpenCodeViewer: open },
    );
    expect(textOf(container)).toContain("config");
    expect(
      [...container.querySelectorAll("button")].some((button) =>
        button.textContent?.includes("config"),
      ),
    ).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    [{ parsed_cmd: [null, { type: "list_files" }], cwd: "/workspace/src/" }, "列出 /workspace/src"],
    [{ parsed_cmd: [{ type: "grep", query: "delayed-retry" }] }, "查找 delayed-retry"],
    ["  invoice_id  ", "查找 invoice_id"],
  ] as const)("preserves replayed search scope in the one-line summary", async (input, summary) => {
    const { container } = renderToolNode(
      makeNode({ toolName: "Grep", input, output: "src/billing.ts" }),
    );
    expect(toggleButton(container).textContent).toContain(summary);
    expect(textOf(container)).not.toContain("src/billing.ts");
    await expand(container);
    expect(textOf(container)).toContain("src/billing.ts");
  });
});

describe("historical skill and session records", () => {
  it("keeps skill stdout in order, falls back to recorded raw output, and labels missing names", async () => {
    const node = makeNode({
      toolName: "Skill",
      input: { skill: "report-summary", arg: "weekly.md" },
      output: {
        content: [
          null,
          { type: "text", text: "Collected 2 notes" },
          { content: "  Report ready  " },
        ],
      },
    });
    const { container, update } = renderToolNode(node);
    await expand(container);
    expect([...container.querySelectorAll("pre")].map((el) => el.textContent)).toEqual([
      "weekly.md",
      "Collected 2 notes\nReport ready",
    ]);
    update({
      ...node,
      toolCall: {
        ...node.toolCall,
        input: undefined,
        output: [false, " "],
        raw: { rawOutput: { message: "Recovered previous run" } },
      },
    });
    expect(textOf(container)).toContain("未知技能");
    expect(textOf(container)).toContain("Recovered previous run");
    expect(textOf(container)).not.toContain("Collected 2 notes");
  });

  it("reads session query and ID from original input and reconstructs historical output blocks", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "ReadSessionContext",
        raw: {
          rawInput: { session_id: "handoff-5", question: "上轮决定了什么？" },
          rawOutput: {
            output: { content: [{ message: "采用逐批发布" }, { text: "保留回滚窗口" }, null, 2] },
          },
        },
      }),
    );
    expect(textOf(container)).toMatch(/上轮决定了什么？.*handoff-5/);
    await expand(container);
    expect(textOf(container)).toMatch(/采用逐批发布[\s\S]*保留回滚窗口/);
    expect(textOf(container)).not.toContain("handoff-5");
  });

  it.each([
    [{ rawOutput: "## 先确认范围" }, "先确认范围"],
    [{ rawOutput: { output: "## 只读作业" } }, "只读作业"],
    [{ content: [false, { content: { text: "## 最后审批" } }] }, "最后审批"],
  ] as const)(
    "restores markdown plan guidance even when the live result was not recorded",
    async (raw, heading) => {
      const { container } = renderToolNode(makeNode({ title: "EnterPlanMode", raw }));
      expect(textOf(container)).toContain("已开启 Plan Mode");
      await expand(container);
      expect(container.querySelector("h2")?.textContent).toBe(heading);
    },
  );

  it("decodes a legacy stop result with a hook trailer without revealing the local agent's entire prompt", async () => {
    const prompt = "Long task prompt, with a private note in the historical result";
    const { container } = renderToolNode(
      makeNode({
        toolName: "TaskStop",
        raw: { rawInput: '{"shell_id":"index-14"}' },
        output:
          JSON.stringify({
            task_type: "local_agent",
            command: prompt,
            message: `Successfully stopped task: index-14 (${prompt})`,
          }) + "\n\n[Hook additional context]\ninternal hook metadata",
      }),
    );
    expect(textOf(container)).toContain("index-14");
    await expand(container);
    expect(textOf(container)).toContain("Successfully stopped task: index-14");
    expect(textOf(container)).not.toContain(prompt);
    expect(textOf(container)).not.toContain("internal hook metadata");
  });

  it("recovers a historical send summary and delivery error stored in the original envelope", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "SendMessage",
        raw: {
          rawInput: '{"to":"reviewer-7","summary":"核对复盘","message":"请验收本次修复"}',
          result: { content: '{"status":"failed","message":"reviewer session expired"}' },
        },
      }),
    );
    expect(textOf(container)).toContain("核对复盘");
    expect(textOf(container)).toContain("reviewer-7");
    await expand(container);
    expect(textOf(container)).toContain("请验收本次修复");
    await click(buttonByLabel(container, "查看失败原因"));
    expect(textOf(container)).toContain("reviewer session expired");
  });

  it("denial of a task output request takes precedence over the historical task state", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "TaskOutput",
        status: "denied",
        input: '{"task_id":"job-16"}',
        raw: { display: { kind: "task_output", retrievalStatus: "success", taskStatus: "lost" } },
      }),
    );
    expect(textOf(container)).toContain("job-16");
    expect(textOf(container)).toContain("已拒绝");
    expect(textOf(container)).not.toMatch(/任务失败|已获取/);
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
  });
});
