import { expect, it, vi } from "vitest";
import { OmpDocumentModeLease } from "../../packages/server/src/production/omp-discussion-turn.js";
import {
  projectTranscript,
  type OmpTuiMessage,
} from "../../packages/server/src/production/tui-chat-history.js";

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

const start: OmpTuiMessage[] = [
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

const delivery = (jobs: unknown[]): OmpTuiMessage => ({
  role: "custom",
  customType: "async-result",
  timestamp: 100,
  details: { jobs },
});

function children(messages: readonly OmpTuiMessage[]) {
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

it("projects live child reasoning and pending tools without interrupting the active turn", () => {
  const request: OmpTuiMessage = { role: "user", content: "Inspect the evidence." };
  const partial: OmpTuiMessage = {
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

  const invocation: OmpTuiMessage = {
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
  expect(history.rows.some((row) => row.kind === "toolCall")).toBe(false);
});
