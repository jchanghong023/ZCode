import { onTestFinished, expect, it } from "bun:test";
import { setServiceLogWriter } from "@zcode/services/logger";
import { PROTOCOL_V4_LIMITS, type WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import { join, resolve } from "node:path";
import { NativeRows } from "../../../packages/server/src/production/native-rows.js";

function conversation(filePreviewRoot?: string) {
  const rows = new Map<number, WireConversationRow>();
  let seq = 0;
  const publish = (row: WireConversationRow) => {
    rows.set(row.rowId, row);
  };
  const live = new NativeRows({
    turnId: "turn-review",
    filePreviewRoot,
    base: () => ({ rowId: ++seq, createdAt: 100, createdAtSeq: seq }),
    append: publish,
    upsert: publish,
  });
  const start = (toolName: string, toolCallId: string, args?: unknown) =>
    live.event({ type: "tool_execution_start", toolName, toolCallId, args });
  const end = (toolName: string, toolCallId: string, result: unknown, isError = false) =>
    live.event({ type: "tool_execution_end", toolName, toolCallId, result, isError });
  const tools = () => [...rows.values()].filter((row) => row.kind === "toolCall");
  const children = () => [...rows.values()].filter((row) => row.kind === "subagent");
  return { live, start, end, tools, children };
}

it("shows a workspace-relative directory and edit paths without leaking external or oversized changes", () => {
  const workspace = resolve("document-workspace");
  const { start, end, tools } = conversation(workspace);
  start("read", "root", { path: workspace });
  end("read", "root", { details: { resolvedPath: workspace, isDirectory: true } });
  start("edit", "batch", { path: "summary.md" });
  end("edit", "batch", {
    details: {
      perFileResults: [
        {
          path: resolve(workspace, "../other/private.md"),
          oldText: "private old",
          newText: "private new",
        },
        { path: "file:///private/delegated.md", oldText: "URI old", newText: "URI new" },
        {
          path: join(workspace, "large.md"),
          oldText: "界".repeat(Math.floor(PROTOCOL_V4_LIMITS.toolOutputFinalHeadBytes / 3) + 1),
          newText: "large",
        },
        { path: join(workspace, "summary.md"), oldText: "draft", newText: "reviewed" },
      ],
    },
  });
  start("edit", "single", { path: "checklist.md" });
  end("edit", "single", {
    details: {
      perFileResults: [
        { path: "~/private/checklist.md", oldText: "private old", newText: "private new" },
      ],
    },
  });

  expect(tools().map(({ toolCallId, input, status }) => ({ toolCallId, input, status }))).toEqual([
    { toolCallId: "root", input: { path: ".", entryType: "directory" }, status: "success" },
    {
      toolCallId: "batch",
      input: {
        changes: { "large.md": {}, "summary.md": { oldText: "draft", newText: "reviewed" } },
      },
      status: "success",
    },
    { toolCallId: "single", input: { path: "checklist.md" }, status: "success" },
  ]);
});

it("pairs out-of-order Scout send receipts with the matching submitted messages", () => {
  const { start, end, tools } = conversation();
  start("vibe_send", "send-one", { session: "reviewer-1", message: "  Check the budget  " });
  start("vibe_send", "send-two", { session: "reviewer-2", message: "Check sources" });
  end("vibe_send", "send-two", { details: { send: { id: "reviewer-2", mode: "queued" } } });
  end("vibe_send", "send-one", { details: { send: { id: "reviewer-1", mode: "steered" } } });
  expect(tools().map(({ output }) => output)).toEqual([
    {
      text: "",
      display: {
        kind: "vibe",
        result: { op: "send", id: "reviewer-1", mode: "steered", message: "Check the budget" },
      },
    },
    {
      text: "",
      display: {
        kind: "vibe",
        result: { op: "send", id: "reviewer-2", mode: "queued", message: "Check sources" },
      },
    },
  ]);
});

it("diagnoses an unclassified delivery once, then applies a corrected failure without reopening the aborted sibling", () => {
  const warnings: unknown[] = [];
  setServiceLogWriter((_level, _prefix, args) => {
    warnings.push(args[1]);
  });
  onTestFinished(() => setServiceLogWriter(undefined));
  const { live, start, end, children, tools } = conversation();
  start("task", "review-task");
  live.subagent({
    parentToolCallId: "review-task",
    id: "stopped",
    agent: "review",
    status: "aborted",
  });
  live.subagent({
    parentToolCallId: "review-task",
    id: "reviewer",
    agent: "review",
    status: "started",
    task: "Review claims",
  });
  live.subagent({
    parentToolCallId: "review-task",
    id: "stopped",
    agent: "review",
    status: "running",
  });
  end("task", "review-task", { content: "Worker result unavailable" }, true);
  const job = { type: "task", jobId: "reviewer", agentId: "reviewer", status: "failed" };
  const delivery = (jobs: unknown, line: string) =>
    live.event({
      type: "message_end",
      message: {
        role: "custom",
        customType: "async-result",
        details: { jobs },
        content: `<task-result id="reviewer" agent="review" status="failed (exit 1)">\n<output>\n${line}\n</output>\n</task-result>`,
      },
    });
  delivery(undefined, "Model not found: model-a");
  delivery([{ ...job, jobId: "someone-else" }], "Model not found: model-a");
  delivery([job], "Worker connection closed");
  delivery([job], "Worker connection closed");
  expect(children()).toMatchObject([
    { agentId: "stopped", status: "cancelled" },
    { agentId: "reviewer", status: "failed" },
  ]);
  expect(
    children().find((row) => row.kind === "subagent" && row.agentId === "reviewer")?.failureReason,
  ).toBeUndefined();
  delivery([job], "Model not found: model-a");
  live.finish("failed");
  expect(children()).toMatchObject([
    { agentId: "stopped", status: "cancelled" },
    {
      agentId: "reviewer",
      status: "failed",
      taskText: "Review claims",
      failureReason: "modelUnavailable",
    },
  ]);
  expect(tools()).toMatchObject([
    { toolCallId: "review-task", status: "error", error: { code: "fault.omp.toolFailed" } },
  ]);
  expect(warnings).toMatchObject([
    { operation: "task", stage: "execute-task-tool", reason: "task-failed" },
    { operation: "task", stage: "async-result", reason: "task-failed" },
  ]);
});

it("does not attach a background failure to either of two assignments with the same worker name", () => {
  const { live, start, end, children } = conversation();
  for (const parentToolCallId of ["original", "retry"]) {
    start("task", parentToolCallId);
    live.subagent({
      parentToolCallId,
      id: "reviewer",
      agent: "review",
      status: "running",
      task: parentToolCallId,
    });
  }
  live.event({
    type: "message_end",
    message: {
      role: "custom",
      customType: "async-result",
      details: {
        jobs: [{ type: "task", status: "failed", jobId: "reviewer", agentId: "reviewer" }],
      },
      content:
        '<task-result id="reviewer" agent="review" status="failed (exit 1)">\n<output>\nModel not found: model-a\n</output>\n</task-result>',
    },
  });
  expect(
    children().map(({ parentToolCallId, status, failureReason }) => [
      parentToolCallId,
      status,
      failureReason,
    ]),
  ).toEqual([
    ["original", "running", undefined],
    ["retry", "running", undefined],
  ]);
  end("task", "retry", {
    details: {
      results: [{ id: "reviewer", agent: "review", exitCode: 0, output: "References checked" }],
    },
  });
  live.finish("complete");
  expect(children()).toMatchObject([
    { parentToolCallId: "original", status: "unknown", taskText: "original" },
    {
      parentToolCallId: "retry",
      status: "success",
      summaryText: "References checked",
      taskText: "retry",
    },
  ]);
});

it("keeps a diagnostic learned from the child lifecycle when the final Task result contains only an exit code", () => {
  const warnings: unknown[] = [];
  setServiceLogWriter((_level, _prefix, args) => {
    warnings.push(args[1]);
  });
  onTestFinished(() => setServiceLogWriter(undefined));
  const { live, start, end, children } = conversation();
  start("task", "review-task");
  for (const id of ["bad-schema", "unknown-error"]) {
    live.subagent({
      parentToolCallId: "review-task",
      id,
      agent: "review",
      status: "started",
      task: `Review ${id}`,
    });
  }
  live.subagent({
    parentToolCallId: "review-task",
    id: "bad-schema",
    agent: "review",
    status: "failed",
    error: "Output schema validation failed",
  });
  end("task", "review-task", {
    details: {
      results: [
        { id: "bad-schema", agent: "review", exitCode: 1 },
        { id: "unknown-error", agent: "review", exitCode: 1, error: "Worker exited" },
      ],
    },
  });
  expect(
    children().map(({ agentId, status, failureReason, taskText }) => [
      agentId,
      status,
      failureReason,
      taskText,
    ]),
  ).toEqual([
    ["bad-schema", "failed", "invalidResult", "Review bad-schema"],
    ["unknown-error", "failed", undefined, "Review unknown-error"],
  ]);
  expect(warnings).toMatchObject([
    { operation: "task", stage: "task-result", reason: "invalidResult" },
    { operation: "task", stage: "task-result", reason: "task-failed" },
  ]);
});
