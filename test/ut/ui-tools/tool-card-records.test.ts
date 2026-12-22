import { expect, it } from "bun:test";
import type { ToolCallRow } from "@zcode/shared/zcode-protocol-v4";
import { readMcpToolPresentation } from "../../../packages/ui/src/ToolCallBlocks/renderers/mcp.js";
import {
  readToolRecordResult,
  readToolRecordSummary,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/toolRecord.js";
import { toolCallRowToToolCallTreeNode } from "../../../packages/ui/src/v4/toolCallRowAdapter.js";

const toolRow: ToolCallRow = {
  rowId: 1,
  createdAt: 1,
  createdAtSeq: 1,
  entityId: "entry",
  turnId: "turn",
  kind: "toolCall",
  toolCallId: "call",
  toolName: "eval",
  inputText: "",
  status: "success",
};

it.each([
  ["success", { text: "" }, "chat.toolCall.fallback.noOutput"],
  ["success", undefined, "chat.toolCall.fallback.noResult"],
  ["success", { text: "\n" }, undefined],
  ["cancelled", undefined, undefined],
  ["running", undefined, undefined],
  ["error", undefined, undefined],
] satisfies [ToolCallRow["status"], ToolCallRow["output"], string | undefined][])(
  "shows the right empty state for a %s tool with output %j",
  (status, output, label) => {
    const toolCallNode = toolCallRowToToolCallTreeNode({ ...toolRow, status, output });
    expect(readToolRecordResult({ toolCallNode }, output?.text).emptyLabel).toBe(label);
  },
);

it("does not mark a background handoff as completed with no output", () => {
  const toolCallNode = toolCallRowToToolCallTreeNode({ ...toolRow, backgrounded: true });
  expect(readToolRecordResult({ toolCallNode })).toMatchObject({
    backgrounded: true,
    emptyLabel: undefined,
  });
});

it("uses an OpenSpec action and change rather than inventing a description", () => {
  expect(
    readToolRecordSummary("openspec", {
      action: "instructions",
      change: "fix-display",
      artifact: "apply",
    }),
  ).toBe("instructions · fix-display · apply");
});

it("keeps an MCP registry identifier intact when the server boundary is not recorded", () => {
  const toolCallNode = toolCallRowToToolCallTreeNode({
    ...toolRow,
    toolName: "mcp__local_documents_find_page",
  });
  const presentation = readMcpToolPresentation({ toolCallNode });
  expect(presentation?.toolName).toBe("local_documents_find_page");
  expect(presentation?.serverName).toBeUndefined();
});
