import { expect, it } from "bun:test";
import type { WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import { NativeRows } from "../../../packages/server/src/production/native-rows.js";
import { projectTranscript } from "../../../packages/server/src/production/omp-transcript.js";
import type { OmpTranscriptMessage } from "../../../packages/server/src/production/omp-transcript-tools.js";
import { toolCallRowToToolCallTreeNode } from "../../../packages/ui/src/v4/toolCallRowAdapter.js";

it("并行 Eval 逆序结束：实时和重开看到各自代码、结果和脱敏原因", () => {
  const rows: WireConversationRow[] = [];
  const live = new NativeRows({
    turnId: "turn",
    showChatToolDetails: true,
    base: () => ({ rowId: rows.length, createdAt: 1, createdAtSeq: rows.length }),
    append: (row) => rows.push(row),
    upsert: (row) => {
      rows[row.rowId] = row;
    },
  });
  const calls = [
    {
      id: "first",
      name: "eval",
      type: "toolCall",
      arguments: { language: "js", title: "计算总数", code: "print(21 + 21)" },
    },
    {
      id: "second",
      name: "eval",
      type: "toolCall",
      arguments: { language: "py", code: "token = 'sensitive-value'\nprint(missing)" },
    },
  ];
  for (const call of calls) {
    live.event({
      type: "tool_execution_start",
      toolCallId: call.id,
      toolName: call.name,
      args: call.arguments,
    });
  }
  expect(rows[0]).toMatchObject({ status: "running", input: calls[0]!.arguments });
  expect(JSON.stringify(rows)).not.toContain("sensitive-value");
  const messages: OmpTranscriptMessage[] = [
    { role: "user", content: "计算" },
    { role: "assistant", content: calls },
  ];
  for (const [toolCallId, isError, text] of [
    ["second", true, "NameError: missing\nhttps://private.invalid/path?api_key=sensitive-value"],
    ["first", false, "42"],
  ] as const) {
    const content = [{ type: "text", text }];
    live.event({
      type: "tool_execution_end",
      toolCallId,
      toolName: "eval",
      isError,
      result: { content },
    });
    messages.push({ role: "toolResult", toolCallId, toolName: "eval", isError, content });
  }
  for (const snapshot of [rows, projectTranscript(messages, 1, { personal: true }).rows]) {
    const tools = snapshot.filter((row) => row.kind === "toolCall");
    expect(JSON.stringify(tools)).not.toMatch(/sensitive-value|private\.invalid/);
    expect(tools.map((row) => toolCallRowToToolCallTreeNode(row).toolCall)).toMatchObject([
      { toolId: "first", status: "completed", input: calls[0]!.arguments, output: "42" },
      { toolId: "second", status: "failed", error: expect.stringContaining("NameError: missing") },
    ]);
  }
});

it("只恢复真正执行过的调用，取消与历史缺失结果不冒充正常空输出", () => {
  const calls = ["cancelled", "missing", "empty", "synthetic", "unmatched"].map((id) => ({
    id,
    type: "toolCall",
    name: "eval",
    arguments: { language: "js", code: "let answer = 42" },
  }));
  const result = { role: "toolResult", toolName: "eval", isError: false };
  const { rows } = projectTranscript(
    [
      { role: "user", content: "核对执行记录" },
      { role: "assistant", content: calls },
      { ...result, toolCallId: "empty", content: [{ type: "text", text: "" }] },
      { ...result, toolCallId: "missing" },
      { ...result, toolCallId: "cancelled", cancelled: true, isError: true },
      { ...result, toolCallId: "synthetic", details: { __synthetic: true } },
      { ...result, toolCallId: "unmatched", toolName: "read", content: "other result" },
    ],
    1,
    { personal: true },
  );
  const tools = rows.filter((row) => row.kind === "toolCall");
  expect(tools.map((row) => [row.toolCallId, row.status, row.output?.text])).toEqual([
    ["cancelled", "cancelled", undefined],
    ["missing", "success", undefined],
    ["empty", "success", ""],
  ]);
});

it("业务子对话保留 Eval 操作摘要，不下发执行代码和未授权的原始结果", () => {
  const { rows } = projectTranscript(
    [
      { role: "user", content: "核对材料" },
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "business",
            name: "eval",
            arguments: { language: "js", title: "校验条目", code: "print(internalRecord)" },
          },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "business",
        toolName: "eval",
        content: "private field value",
        isError: false,
      },
    ],
    1,
    { childTranscript: true, personal: false },
  );
  const tool = rows.find((row) => row.kind === "toolCall");
  expect(tool?.input).toMatchObject({ title: "校验条目" });
  expect(JSON.stringify(tool)).not.toMatch(/internalRecord|private field value/);
});

it("旧失败记录优先展示实际错误输出，不把通用失败提示当作原因", () => {
  const { toolCall } = toolCallRowToToolCallTreeNode({
    rowId: 1,
    createdAt: 1,
    createdAtSeq: 1,
    entityId: "entry",
    turnId: "turn",
    kind: "toolCall",
    toolName: "eval",
    toolCallId: "failure",
    inputText: "",
    status: "error",
    error: { code: "fault.omp.toolFailed", message: "OMP 工具执行失败。" },
    output: { text: "<tool_use_error>SyntaxError: unexpected token</tool_use_error>" },
  });
  expect(toolCall.error).toBe("SyntaxError: unexpected token");
});
