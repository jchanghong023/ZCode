import { expect, it, vi } from "bun:test";
import { OmpDocumentModeLease } from "../../../packages/server/src/production/omp-discussion-turn.js";
import { projectTranscript } from "../../../packages/server/src/production/omp-transcript.js";
import type { OmpTranscriptMessage } from "../../../packages/server/src/production/omp-transcript-tools.js";

it("keeps the OMP discussion available across sixteen minutes of Scout work", async () => {
  vi.useFakeTimers();
  const expire = vi.fn(async () => {});
  const lease = new OmpDocumentModeLease(async () => {});
  let scoutRunning = true;
  try {
    lease.keepWarm(expire, () => scoutRunning);
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    expect(expire).not.toHaveBeenCalled();

    scoutRunning = false;
    await vi.advanceTimersByTimeAsync(119_999);
    expect(expire).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(expire).toHaveBeenCalledTimes(1);
  } finally {
    await lease.close();
    vi.useRealTimers();
  }
});

const start: OmpTranscriptMessage[] = [
  { role: "user", content: "Delegate a background task." },
  { role: "assistant", content: [{ type: "toolCall", id: "task-1", name: "task" }] },
  {
    role: "toolResult",
    toolCallId: "task-1",
    toolName: "task",
    isError: false,
    details: {
      async: { type: "task", jobId: "pending" },
      progress: [
        { id: "pending", agent: "task", status: "pending" },
        { id: "finished", agent: "task", status: "pending" },
      ],
      results: [{ id: "finished", agent: "task", exitCode: 0, output: "Original result" }],
    },
  },
  { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Dispatched." }] },
];

const delivery = (jobs: unknown[]): OmpTranscriptMessage => ({
  role: "custom",
  customType: "async-result",
  timestamp: 100,
  details: { jobs },
});

function children(messages: readonly OmpTranscriptMessage[]) {
  return projectTranscript(messages, 1).rows.filter((row) => row.kind === "subagent");
}

it("keeps the original Task pairing and restores a structured background result only once", () => {
  expect(children(start).map((child) => child.status)).toEqual(["unknown", "success"]);
  const completed = delivery([
    { type: "task", jobId: "pending", agentId: "pending", status: "completed" },
    { type: "task", jobId: "finished", agentId: "finished", status: "failed" },
  ]);
  expect(children([...start, completed, completed])).toMatchObject([
    { agentId: "pending", parentToolCallId: "task-1", status: "success", endedAt: 100 },
    {
      agentId: "finished",
      parentToolCallId: "task-1",
      status: "success",
      summaryText: "Original result",
    },
  ]);
});

it("重建父会话时保留已确认模型，迟到结果和同名新分配不能串用", () => {
  const priorRows = projectTranscript(start, 1).rows.map((row) =>
    row.kind === "subagent" && row.agentId === "finished" ? { ...row, actualModel: "flash" } : row,
  );
  const late = delivery([
    { type: "task", jobId: "finished", agentId: "finished", status: "failed", model: "configured" },
  ]);
  const next: OmpTranscriptMessage[] = [
    { role: "user", content: "Review another task." },
    { role: "assistant", content: [{ type: "toolCall", id: "task-2", name: "task" }] },
    {
      role: "toolResult",
      toolCallId: "task-2",
      isError: true,
      toolName: "task",
      details: {
        results: [{ id: "finished", agent: "task", exitCode: 1, output: "Launch failed" }],
      },
    },
  ];
  const rows = projectTranscript([...start, late, ...next], 1, { priorRows }).rows.filter(
    (row) => row.kind === "subagent",
  );
  expect(
    rows.map((row) => [row.parentToolCallId, row.agentId, row.status, row.actualModel]),
  ).toEqual([
    ["task-1", "pending", "unknown", undefined],
    ["task-1", "finished", "success", "flash"],
    ["task-2", "finished", "failed", undefined],
  ]);
});

it("先匹配后台作业，再解析本项失败原因；重建时也保留，不能把其他任务的异常当成原因", () => {
  const failed = delivery([
    { type: "task", jobId: "pending", agentId: "pending", status: "failed" },
  ]);
  const block = (id: string) =>
    '<task-result id="' +
    id +
    '" agent="reviewer" status="failed (exit 1)" duration="136ms">\n<output>\nError: Agent "' +
    id +
    '" is already owned by another session generation.\n    at private/path\n</output>\n</task-result>';
  const content = block("other") + "\n" + block("pending");
  const messages = [...start, { ...failed, content }];
  const { rows } = projectTranscript(messages, 1);
  const replay = projectTranscript(messages, 1, { priorRows: rows });
  for (const list of [rows, replay.rows]) {
    const assigned = list.filter((row) => row.kind === "subagent");
    expect(assigned[0]).toMatchObject({ status: "failed", failureReason: "nameConflict" });
    expect(assigned[1]?.failureReason).toBeUndefined();
    expect(JSON.stringify(list)).not.toContain("private/path");
  }
  expect(
    children([...start, { ...failed, content: block("other") }])[0]?.failureReason,
  ).toBeUndefined();
  expect(children([...start, { role: "user", content }])[0]?.status).toBe("unknown");
});

it("ignores unbound reports and restores cancellation from the exact Task job", () => {
  const unrelated = delivery([
    { type: "bash", jobId: "pending", agentId: "pending", status: "completed" },
    { type: "task", jobId: "different-job", agentId: "pending", status: "completed" },
  ]);
  const cancelled = delivery([
    { type: "task", jobId: "pending", agentId: "pending", status: "cancelled" },
  ]);
  expect(children([...start, unrelated])[0]?.status).toBe("unknown");
  expect(children([cancelled, ...start])[0]?.status).toBe("unknown");
  expect(children([...start, unrelated, cancelled])[0]?.status).toBe("cancelled");
});

it("工作池只按已绑定的代理恢复批次，排队或错配的回执不生成子代理", () => {
  const request = { role: "user", timestamp: 1, content: "Inspect two items" };
  const reports = delivery([
    { type: "task", jobId: "pool-1-b1", agentId: "pool-1", status: "completed" },
    { type: "task", jobId: "pool-1-b2", agentId: "pool-2", status: "failed" },
    { type: "task", jobId: "pool-3-b1", agentId: "pool-3", status: "completed" },
  ]);
  const workers = ["pool-1", "pool-2"].map((agentId, index) => ({
    agentId,
    subagentType: "task",
    status: "unknown" as const,
    createdAt: 10 + index,
  }));
  const replay = (messages: OmpTranscriptMessage[]) =>
    projectTranscript([request, ...messages], 1, { workers }).rows.filter(
      (row) => row.kind === "subagent",
    );
  expect(replay([reports])).toMatchObject([
    { agentId: "pool-1", status: "success", endedAt: 100 },
    { agentId: "pool-2", status: "unknown" },
  ]);
  const next = delivery([
    { type: "task", jobId: "pool-1-b2", agentId: "pool-1", status: "cancelled" },
  ]);
  expect(replay([reports, { ...next, timestamp: 200 }, reports])).toMatchObject([
    { agentId: "pool-1", status: "cancelled", endedAt: 200 },
    { agentId: "pool-2", status: "unknown" },
  ]);
});

it("projects live child reasoning and pending tools without interrupting the active turn", () => {
  const request: OmpTranscriptMessage = { role: "user", content: "Inspect the evidence." };
  const partial: OmpTranscriptMessage = {
    role: "assistant",
    content: [{ type: "thinking", thinking: "Checking the evidence." }],
  };
  const live = projectTranscript([request], 1, {
    childTranscript: true,
    live: { message: partial },
  });
  expect(live.rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "turnHeader", state: "running" }),
      expect.objectContaining({
        kind: "reasoning",
        state: "streaming",
        text: "Checking the evidence.",
      }),
    ]),
  );

  const invocation: OmpTranscriptMessage = {
    role: "assistant",
    stopReason: "toolUse",
    content: [
      { type: "thinking", thinking: "Checking the evidence.", duration: 1234 },
      { type: "toolCall", id: "inspect-1", name: "read" },
    ],
  };
  const waiting = projectTranscript([request, invocation], 1, {
    childTranscript: true,
    live: { pendingToolCalls: new Set(["inspect-1"]) },
  });
  expect(waiting.rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "turnHeader", state: "running" }),
      expect.objectContaining({ kind: "toolCall", toolCallId: "inspect-1", status: "running" }),
    ]),
  );
  expect(waiting.rows[0]).not.toHaveProperty("endedAt");
  const history = projectTranscript([request, invocation], 1, { childTranscript: true });
  expect(history.rows[0]).toMatchObject({ state: "completedInterrupted" });
  expect(live.rows.find((row) => row.kind === "reasoning")).not.toHaveProperty("durationMs");
  for (const snapshot of [waiting, history]) {
    expect(snapshot.rows.find((row) => row.kind === "reasoning")).toMatchObject({
      durationMs: 1234,
    });
  }
  const recordedCall = history.rows.find((row) => row.kind === "toolCall");
  expect(recordedCall).toMatchObject({ toolCallId: "inspect-1" });
  expect(recordedCall).not.toHaveProperty("output");
});
