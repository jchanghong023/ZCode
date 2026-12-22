import { describe, expect, it } from "bun:test";
import { toolCallRowToToolCallTreeNode } from "../../../packages/ui/src/v4/toolCallRowAdapter.js";
import { tool } from "./fixtures.js";

describe("toolCallRowToToolCallTreeNode 状态与身份", () => {
  it("v4 status 全量映射到旧词表，raw 保留 v4Status", () => {
    const cases = [
      ["inputStreaming", "pending"],
      ["pendingApproval", "pending"],
      ["running", "in_progress"],
      ["success", "completed"],
      ["error", "failed"],
      ["cancelled", "stopped"],
    ] as const;
    for (const [status, mapped] of cases) {
      const node = toolCallRowToToolCallTreeNode(tool({ status }));
      expect(node.toolCall.status).toBe(mapped);
      expect(node.toolCall.raw).toMatchObject({ status: mapped, v4Status: status });
      expect(node.childToolCalls).toEqual([]);
    }
  });

  it("身份字段直映：toolId/toolName/kind/backgrounded/startedAt", () => {
    const node = toolCallRowToToolCallTreeNode(
      tool({
        toolCallId: "tc-9",
        toolName: "Bash",
        status: "running",
        backgrounded: true,
        startedAt: 777,
      }),
    );
    expect(node.toolCall).toMatchObject({
      toolId: "tc-9",
      toolName: "Bash",
      kind: "Bash",
      backgrounded: true,
      startedAt: 777,
    });
    const noStart = toolCallRowToToolCallTreeNode(tool({}));
    expect(noStart.toolCall.startedAt).toBeUndefined();
    expect(noStart.toolCall.backgrounded).toBeUndefined();
  });
});

describe("输入预览解析", () => {
  it("结构化 input 优先且标记 complete；inputText 长度透出", () => {
    const input = { command: "ls" };
    const node = toolCallRowToToolCallTreeNode(tool({ input, inputText: '{"command":"ls"}' }));
    expect(node.toolCall.input).toBe(input);
    expect(node.toolCall.raw).toMatchObject({
      inputPreviewComplete: true,
      streamingRawInputLength: 16,
      rawInput: input,
    });
    const noText = toolCallRowToToolCallTreeNode(tool({ input }));
    const noTextRaw: Record<string, unknown> = noText.toolCall.raw as Record<string, unknown>;
    expect(noTextRaw["streamingRawInputLength"]).toBeUndefined();
  });

  it("无结构化 input 时从 inputText 还原完整 JSON", () => {
    const textInput = '{"command":"ls -la","timeout":5}';
    const node = toolCallRowToToolCallTreeNode(tool({ inputText: textInput }));
    expect(node.toolCall.input).toEqual({ command: "ls -la", timeout: 5 });
    expect(node.toolCall.raw).toMatchObject({
      inputPreviewComplete: true,
      streamingRawInputLength: textInput.length,
    });
  });

  it("流式半截 JSON：complete=false 并保留已解析部分或回落 undefined", () => {
    const partial = '{"command":"ls';
    const node = toolCallRowToToolCallTreeNode(tool({ inputText: partial }));
    expect(node.toolCall.raw).toMatchObject({
      inputPreviewComplete: false,
      streamingRawInputLength: partial.length,
    });
    const nodeInput = node.toolCall.input as { command?: string } | undefined;
    if (nodeInput !== undefined) {
      expect(nodeInput.command ?? "").toContain("ls");
    }
    const garbage = toolCallRowToToolCallTreeNode(tool({ inputText: "not json at all" }));
    expect(garbage.toolCall.input).toBeUndefined();
    expect(garbage.toolCall.raw).toMatchObject({ inputPreviewComplete: false });
    const empty = toolCallRowToToolCallTreeNode(tool({ inputText: "" }));
    expect(empty.toolCall.input).toBeUndefined();
    const emptyRaw: Record<string, unknown> = empty.toolCall.raw as Record<string, unknown>;
    expect(emptyRaw["inputPreviewComplete"]).toBeUndefined();
  });

  it("空对象预览（{}）视为无输入", () => {
    const node = toolCallRowToToolCallTreeNode(tool({ inputText: "{}" }));
    expect(node.toolCall.input).toBeUndefined();
  });
});

describe("错误文本回落链", () => {
  it("error 状态优先具体 message；通用提示回落 output.text；都无则 undefined", () => {
    const specific = toolCallRowToToolCallTreeNode(
      tool({ status: "error", error: { code: "E", message: "disk full" } }),
    );
    expect(specific.toolCall.error).toBe("disk full");
    expect(specific.toolCall.raw).toMatchObject({ error: { code: "E", message: "disk full" } });

    const genericWithOutput = toolCallRowToToolCallTreeNode(
      tool({
        status: "error",
        error: { code: "E", message: "OMP 工具执行失败。" },
        output: { text: "  boom happened  " } as never,
      }),
    );
    expect(genericWithOutput.toolCall.error).toBe("boom happened");

    const genericOnly = toolCallRowToToolCallTreeNode(
      tool({ status: "error", error: { code: "E", message: "OMP 工具执行失败。" } }),
    );
    expect(genericOnly.toolCall.error).toBeUndefined();
    // raw 仍保留原始 error 供分类。
    expect(genericOnly.toolCall.raw).toMatchObject({
      error: { code: "E", message: "OMP 工具执行失败。" },
    });
  });

  it("非 error 状态即使带 error 字段也不写 toolCall.error；空白 message 不算具体错误", () => {
    const running = toolCallRowToToolCallTreeNode(
      tool({ status: "running", error: { code: "E", message: "x" } }),
    );
    expect(running.toolCall.error).toBeUndefined();
    const blank = toolCallRowToToolCallTreeNode(
      tool({
        status: "error",
        error: { code: "E", message: "   " },
        output: { text: "fallback" } as never,
      }),
    );
    expect(blank.toolCall.error).toBe("fallback");
  });
});

describe("output/display 桥接", () => {
  it("display 优先 output.display，其次顶层，都无则不写键", () => {
    const out = { kind: "published_file", path: "/a" } as never;
    const top = { kind: "file_diff", filePath: "/b" } as never;
    const both = toolCallRowToToolCallTreeNode(
      tool({ output: { display: out } as never, display: top }),
    );
    expect(both.toolCall.raw).toMatchObject({ display: out });
    const topOnly = toolCallRowToToolCallTreeNode(tool({ display: top }));
    expect(topOnly.toolCall.raw).toMatchObject({ display: top });
    const none = toolCallRowToToolCallTreeNode(tool({}));
    expect(none.toolCall.raw).not.toHaveProperty("display");
  });

  it("Agent/Task 行输出文本桥接到 content，其它工具不桥接", () => {
    for (const name of ["Agent", "Task"]) {
      const node = toolCallRowToToolCallTreeNode(
        tool({ toolName: name, output: { text: "subagent report" } as never }),
      );
      expect(node.toolCall.content).toBe("subagent report");
      expect(node.toolCall.output).toBe("subagent report");
    }
    const read = toolCallRowToToolCallTreeNode(
      tool({ toolName: "Read", output: { text: "file body" } as never }),
    );
    expect(read.toolCall.content).toBeUndefined();
    expect(read.toolCall.output).toBe("file body");
    const agentNoOutput = toolCallRowToToolCallTreeNode(tool({ toolName: "Agent" }));
    expect(agentNoOutput.toolCall.content).toBeUndefined();
  });

  it("progress/outputPreview/rawOutput 透传", () => {
    const progress = { percent: 40 } as never;
    const node = toolCallRowToToolCallTreeNode(
      tool({
        status: "running",
        progress,
        outputPreview: { text: "partial" } as never,
        output: { text: "full", truncated: true } as never,
      }),
    );
    expect(node.toolCall.raw).toMatchObject({
      progress,
      outputPreview: { text: "partial" },
      rawOutput: "full",
      outputTruncated: true,
    });
  });
});
