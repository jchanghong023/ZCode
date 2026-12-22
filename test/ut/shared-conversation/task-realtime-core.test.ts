import { describe, expect, it } from "bun:test";
import {
  resolveWorkspaceKey,
  taskOwnerCommandDeliverySchema,
  taskOwnerCommandRequestSchema,
  taskOwnerCommandResultSchema,
  taskRealtimeDeliveredEventSchema,
  taskRealtimeDeliveryPurposeSchema,
  taskRealtimeEventSchema,
  taskRealtimeHostDeliveryKindSchema,
  taskRealtimeReasonSchema,
  taskRunLeaseAcquireRequestSchema,
  taskRunLeaseResultSchema,
  taskSnapshotInvalidatedEventSchema,
  taskStreamMirrorOpSchema,
  taskStreamMirrorPublishOpSchema,
  taskStreamMirrorTargetSchema,
  workspaceTaskListInvalidatedEventSchema,
} from "../../../packages/shared/src/task-realtime-core.js";
import { getZCodeBackgroundTaskControlItemElapsedMs } from "../../../packages/shared/src/background-task-controls.js";
import { resolveExecutionState } from "../../../packages/shared/src/execution-state.js";

const envelope = {
  eventId: "evt-1",
  workspacePath: "/ws",
  workspaceKey: "/ws",
  traceId: "trace-1",
  createdAt: 100,
};

const validMeta = {
  taskId: "task-1",
  traceId: "trace-1",
  title: "A task",
  workspacePath: "/ws",
  createdAt: 0,
  updatedAt: 10,
  mode: "default",
};

describe("resolveWorkspaceKey", () => {
  it("prefers a trimmed identity and falls back to the path", () => {
    expect(resolveWorkspaceKey({ workspacePath: "/ws", workspaceIdentity: "  ws-id " })).toBe(
      "ws-id",
    );
    expect(resolveWorkspaceKey({ workspacePath: "/ws", workspaceIdentity: "   " })).toBe("/ws");
    expect(resolveWorkspaceKey({ workspacePath: "/ws" })).toBe("/ws");
    expect(resolveWorkspaceKey({ workspacePath: "/ws", workspaceIdentity: "" })).toBe("/ws");
  });
});

describe("task realtime enums", () => {
  it("accepts every documented reason and delivery purpose", () => {
    for (const reason of [
      "task_created",
      "user_message_saved",
      "assistant_message_saved",
      "task_status_changed",
      "task_meta_changed",
      "task_model_changed",
      "task_title_changed",
      "task_pinned",
      "task_unpinned",
      "task_archived",
      "task_unarchived",
      "task_deleted",
      "stream_mirror_gap",
      "stream_mirror_owner_lost",
    ]) {
      expect(taskRealtimeReasonSchema.safeParse(reason).success).toBe(true);
    }
    expect(taskRealtimeReasonSchema.safeParse("task_exploded").success).toBe(false);
    expect(taskRealtimeDeliveryPurposeSchema.safeParse("observer").success).toBe(true);
    expect(taskRealtimeDeliveryPurposeSchema.safeParse("relay_owner").success).toBe(true);
    expect(taskRealtimeDeliveryPurposeSchema.safeParse("owner").success).toBe(false);
    expect(taskRealtimeHostDeliveryKindSchema.safeParse("desktop_window").success).toBe(true);
    expect(taskRealtimeHostDeliveryKindSchema.safeParse("relay_bridge").success).toBe(true);
    expect(taskRealtimeHostDeliveryKindSchema.safeParse("web").success).toBe(false);
  });
});

describe("taskSnapshotInvalidatedEventSchema", () => {
  const valid = {
    ...envelope,
    type: "task_snapshot_invalidated",
    taskId: "task-1",
    reason: "task_created",
  };

  it("accepts a well-formed event and trims non-empty string fields", () => {
    const parsed = taskSnapshotInvalidatedEventSchema.safeParse({ ...valid, eventId: "  evt-9  " });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.eventId).toBe("evt-9");
  });

  it("the realtime event union rejects a workspaceKey that disagrees with the identity fallback rule", () => {
    expect(taskRealtimeEventSchema.safeParse({ ...valid, workspaceKey: "/other" }).success).toBe(
      false,
    );
    expect(
      taskRealtimeEventSchema.safeParse({
        ...valid,
        workspaceIdentity: "ws-id",
        workspaceKey: "/ws",
      }).success,
    ).toBe(false);
    expect(
      taskRealtimeEventSchema.safeParse({
        ...valid,
        workspaceIdentity: "ws-id",
        workspaceKey: "ws-id",
      }).success,
    ).toBe(true);
    expect(taskRealtimeEventSchema.safeParse(valid).success).toBe(true);
  });

  it("rejects blank ids, negative or fractional counters, unknown keys and bad watermarks", () => {
    expect(taskSnapshotInvalidatedEventSchema.safeParse({ ...valid, eventId: "   " }).success).toBe(
      false,
    );
    expect(taskSnapshotInvalidatedEventSchema.safeParse({ ...valid, createdAt: -1 }).success).toBe(
      false,
    );
    expect(taskSnapshotInvalidatedEventSchema.safeParse({ ...valid, createdAt: 1.5 }).success).toBe(
      false,
    );
    expect(taskSnapshotInvalidatedEventSchema.safeParse({ ...valid, surprise: true }).success).toBe(
      false,
    );
    expect(
      taskSnapshotInvalidatedEventSchema.safeParse({ ...valid, taskId: undefined }).success,
    ).toBe(false);
    expect(
      taskSnapshotInvalidatedEventSchema.safeParse({
        ...valid,
        streamWatermark: { runId: "run-1", opSeq: 3 },
      }).success,
    ).toBe(true);
    expect(
      taskSnapshotInvalidatedEventSchema.safeParse({
        ...valid,
        streamWatermark: { runId: " ", opSeq: 3 },
      }).success,
    ).toBe(false);
    expect(
      taskSnapshotInvalidatedEventSchema.safeParse({
        ...valid,
        streamWatermark: { runId: "run-1", opSeq: -1 },
      }).success,
    ).toBe(false);
  });
});

describe("workspaceTaskListInvalidatedEventSchema taskMeta", () => {
  const valid = {
    ...envelope,
    type: "workspace_task_list_invalidated",
    reason: "task_meta_changed",
    taskMeta: validMeta,
  };

  it("accepts a full taskMeta including optional status, errors and change summary", () => {
    const parsed = workspaceTaskListInvalidatedEventSchema.safeParse({
      ...valid,
      taskMeta: {
        ...validMeta,
        titleOverridden: true,
        workspaceIdentity: "ws-id",
        runtimeEpoch: 2,
        migrationSource: "claudeCode",
        forkedFromTaskId: "task-0",
        unreadAt: 5,
        status: "error",
        lastError: {
          code: "E_CONN",
          message: "connection lost",
          traceId: "trace-1",
          taskId: "task-1",
          attribution: { source: "network", reason: "socket closed" },
        },
        changeSummary: {
          fileCount: 1,
          added: 4,
          removed: 2,
          files: [{ path: "a.ts", added: 4, removed: 2, writeCount: 3, lastTurnIndex: 1 }],
        },
      },
    });
    expect(parsed.success).toBe(true);
  });

  it("normalises legacy provider values to glm", () => {
    for (const provider of ["claude", "opencode", "gemini", "codex", "glm"]) {
      const parsed = workspaceTaskListInvalidatedEventSchema.safeParse({
        ...valid,
        taskMeta: { ...validMeta, provider },
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.taskMeta?.provider).toBe("glm");
    }
    expect(
      workspaceTaskListInvalidatedEventSchema.safeParse({
        ...valid,
        taskMeta: { ...validMeta, provider: "chatgpt" },
      }).success,
    ).toBe(false);
  });

  it("rejects invalid mode, migration source, status and malformed nested objects", () => {
    const withMeta = (taskMeta: unknown) =>
      workspaceTaskListInvalidatedEventSchema.safeParse({ ...valid, taskMeta });
    expect(withMeta({ ...validMeta, mode: "turbo" }).success).toBe(false);
    expect(withMeta({ ...validMeta, migrationSource: "cursor" }).success).toBe(false);
    expect(withMeta({ ...validMeta, status: "paused" }).success).toBe(false);
    expect(withMeta({ ...validMeta, lastError: { message: "" } }).success).toBe(false);
    expect(
      withMeta({ ...validMeta, lastError: { message: "boom", attribution: { source: "aliens" } } })
        .success,
    ).toBe(false);
    expect(
      withMeta({
        ...validMeta,
        changeSummary: {
          fileCount: 1,
          added: 0,
          removed: 0,
          files: [{ path: "a.ts", added: 0, removed: 0, writeCount: 0, lastTurnIndex: 0 }],
        },
      }).success,
    ).toBe(false);
    expect(
      withMeta({
        ...validMeta,
        changeSummary: {
          fileCount: 1,
          added: 0,
          removed: 0,
          files: [
            { path: "a.ts", added: 0, removed: 0, writeCount: 1, lastTurnIndex: 0, extra: 1 },
          ],
        },
      }).success,
    ).toBe(false);
  });

  it("taskMeta is optional on list-invalidation events", () => {
    const { taskMeta: _meta, ...withoutMeta } = valid;
    expect(workspaceTaskListInvalidatedEventSchema.safeParse(withoutMeta).success).toBe(true);
    expect(
      taskRealtimeEventSchema.safeParse({ ...withoutMeta, workspaceKey: "/elsewhere" }).success,
    ).toBe(false);
  });

  it("taskMeta itself tolerates (and strips) unknown fields", () => {
    const parsed = workspaceTaskListInvalidatedEventSchema.safeParse({
      ...valid,
      taskMeta: { ...validMeta, futureField: "ignored" },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect("futureField" in (parsed.data.taskMeta ?? {})).toBe(false);
  });
});

describe("task stream mirror ops", () => {
  it("publish ops have no seq; mirror ops require a positive seq", () => {
    const userMessage = { kind: "user_message", messageId: "m1", content: "", timestamp: 12.5 };
    expect(taskStreamMirrorPublishOpSchema.safeParse(userMessage).success).toBe(true);
    expect(taskStreamMirrorPublishOpSchema.safeParse({ ...userMessage, seq: 1 }).success).toBe(
      false,
    );
    expect(taskStreamMirrorOpSchema.safeParse({ ...userMessage, seq: 1 }).success).toBe(true);
    expect(taskStreamMirrorOpSchema.safeParse({ ...userMessage, seq: 0 }).success).toBe(false);
    expect(taskStreamMirrorOpSchema.safeParse(userMessage).success).toBe(false);
  });

  it("user message timestamps must be finite", () => {
    const base = { kind: "user_message", messageId: "m1", content: "hi" };
    expect(
      taskStreamMirrorPublishOpSchema.safeParse({ ...base, timestamp: Number.NaN }).success,
    ).toBe(false);
    expect(
      taskStreamMirrorPublishOpSchema.safeParse({ ...base, timestamp: Number.POSITIVE_INFINITY })
        .success,
    ).toBe(false);
  });

  it("stream events pass through extra event fields", () => {
    const parsed = taskStreamMirrorPublishOpSchema.safeParse({
      kind: "stream_event",
      event: { type: "text_delta", taskId: "task-1", traceId: "trace-1", delta: "he", index: 3 },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success && parsed.data.kind === "stream_event") {
      expect(parsed.data.event).toMatchObject({ delta: "he", index: 3 });
    }
    expect(
      taskStreamMirrorPublishOpSchema.safeParse({
        kind: "stream_event",
        event: { type: "text_delta", taskId: "task-1" },
      }).success,
    ).toBe(false);
  });

  it("attachment variants keep their per-kind requirements", () => {
    const withAttachment = (attachments: unknown[]) =>
      taskStreamMirrorPublishOpSchema.safeParse({
        kind: "user_message",
        messageId: "m1",
        content: "",
        timestamp: 1,
        attachments,
      });
    expect(
      withAttachment([{ kind: "image", filename: "a.png", mimeType: "image/png" }]).success,
    ).toBe(true);
    expect(
      withAttachment([{ kind: "video", filename: "a.mp4", mimeType: "video/mp4" }]).success,
    ).toBe(true);
    expect(
      withAttachment([{ kind: "pdf", filename: "a.pdf", mimeType: "application/pdf" }]).success,
    ).toBe(true);
    // file attachments require sizeBytes; audio forbids it (strict, no such field).
    expect(
      withAttachment([{ kind: "file", filename: "a.txt", mimeType: "text/plain" }]).success,
    ).toBe(false);
    expect(
      withAttachment([{ kind: "file", filename: "a.txt", mimeType: "text/plain", sizeBytes: 0 }])
        .success,
    ).toBe(true);
    expect(
      withAttachment([{ kind: "audio", filename: "a.mp3", mimeType: "audio/mpeg", sizeBytes: 3 }])
        .success,
    ).toBe(false);
    expect(
      withAttachment([{ kind: "archive", filename: "a.zip", mimeType: "application/zip" }]).success,
    ).toBe(false);
  });
});

describe("taskRealtimeEventSchema stream mirror batches", () => {
  const batch = {
    ...envelope,
    type: "task_stream_mirror_batch",
    taskId: "task-1",
    runId: "trace-1",
    batchSeq: 1,
    fromSeq: 1,
    toSeq: 2,
    ops: [
      { kind: "user_message", seq: 1, messageId: "m1", content: "hi", timestamp: 5 },
      {
        kind: "stream_event",
        seq: 2,
        event: { type: "done", taskId: "task-1", traceId: "trace-1" },
      },
    ],
    terminal: true,
  };

  it("accepts a consistent batch and rejects runId/traceId drift", () => {
    expect(taskRealtimeEventSchema.safeParse(batch).success).toBe(true);
    expect(taskRealtimeEventSchema.safeParse({ ...batch, runId: "other-run" }).success).toBe(false);
  });

  it("rejects non-positive sequence counters and missing terminal flag", () => {
    expect(taskRealtimeEventSchema.safeParse({ ...batch, batchSeq: 0 }).success).toBe(false);
    expect(taskRealtimeEventSchema.safeParse({ ...batch, fromSeq: 1.5 }).success).toBe(false);
    const { terminal: _terminal, ...withoutTerminal } = batch;
    expect(taskRealtimeEventSchema.safeParse(withoutTerminal).success).toBe(false);
    expect(taskRealtimeEventSchema.safeParse({ ...batch, workspaceKey: "/nope" }).success).toBe(
      false,
    );
    expect(taskRealtimeEventSchema.safeParse({ ...batch, type: "something_else" }).success).toBe(
      false,
    );
  });

  it("delivered events additionally require originHostId and a known purpose", () => {
    const delivered = { ...batch, originHostId: "host-1" };
    expect(taskRealtimeDeliveredEventSchema.safeParse(delivered).success).toBe(true);
    expect(
      taskRealtimeDeliveredEventSchema.safeParse({ ...delivered, deliveryPurpose: "relay_owner" })
        .success,
    ).toBe(true);
    expect(
      taskRealtimeDeliveredEventSchema.safeParse({ ...delivered, deliveryPurpose: "owner" })
        .success,
    ).toBe(false);
    expect(taskRealtimeEventSchema.safeParse(delivered).success).toBe(false);
    const snapshotDelivered = {
      ...envelope,
      type: "task_snapshot_invalidated",
      taskId: "task-1",
      reason: "task_deleted",
      originHostId: "host-2",
    };
    expect(taskRealtimeDeliveredEventSchema.safeParse(snapshotDelivered).success).toBe(true);
  });
});

describe("stream mirror target and run lease schemas", () => {
  const target = {
    workspacePath: "/ws",
    workspaceKey: "/ws",
    taskId: "task-1",
    runId: "run-1",
    traceId: "run-1",
  };

  it("target requires matching runId/traceId and workspaceKey", () => {
    expect(taskStreamMirrorTargetSchema.safeParse(target).success).toBe(true);
    expect(taskStreamMirrorTargetSchema.safeParse({ ...target, traceId: "run-2" }).success).toBe(
      false,
    );
    expect(
      taskStreamMirrorTargetSchema.safeParse({ ...target, workspaceKey: "/elsewhere" }).success,
    ).toBe(false);
    expect(
      taskStreamMirrorTargetSchema.safeParse({
        ...target,
        workspaceIdentity: "ws-id",
        workspaceKey: "ws-id",
        ownerClientId: "client-1",
      }).success,
    ).toBe(true);
  });

  it("lease acquire adds leaseRequestId and keeps the same invariants", () => {
    expect(
      taskRunLeaseAcquireRequestSchema.safeParse({ ...target, leaseRequestId: "lease-1" }).success,
    ).toBe(true);
    expect(taskRunLeaseAcquireRequestSchema.safeParse(target).success).toBe(false);
    expect(
      taskRunLeaseAcquireRequestSchema.safeParse({
        ...target,
        leaseRequestId: "lease-1",
        traceId: "drift",
      }).success,
    ).toBe(false);
  });

  it("lease results are strict about the acquired flag and reason", () => {
    expect(
      taskRunLeaseResultSchema.safeParse({
        leaseRequestId: "l1",
        acquired: true,
        ownerHostId: "h1",
      }).success,
    ).toBe(true);
    expect(
      taskRunLeaseResultSchema.safeParse({
        leaseRequestId: "l1",
        acquired: true,
        ownerHostId: "h1",
        reason: "owned_by_other_host",
      }).success,
    ).toBe(false);
    expect(
      taskRunLeaseResultSchema.safeParse({
        leaseRequestId: "l1",
        acquired: false,
        ownerHostId: "h1",
        reason: "owned_by_other_host",
      }).success,
    ).toBe(true);
    expect(
      taskRunLeaseResultSchema.safeParse({
        leaseRequestId: "l1",
        acquired: false,
        ownerHostId: "h1",
        reason: "lost",
      }).success,
    ).toBe(false);
    expect(
      taskRunLeaseResultSchema.safeParse({ leaseRequestId: "l1", acquired: false }).success,
    ).toBe(false);
  });
});

describe("taskOwnerCommandRequestSchema", () => {
  const base = {
    commandRequestId: "cmd-1",
    workspacePath: "/ws",
    workspaceKey: "/ws",
    taskId: "task-1",
    runId: "run-1",
  };

  it("accepts each command variant", () => {
    expect(
      taskOwnerCommandRequestSchema.safeParse({ ...base, type: "stop_generation" }).success,
    ).toBe(true);
    expect(
      taskOwnerCommandRequestSchema.safeParse({
        ...base,
        type: "respond_permission",
        permissionRequestId: "p1",
        optionId: "allow",
        response: { decision: "allow" },
      }).success,
    ).toBe(true);
    expect(
      taskOwnerCommandRequestSchema.safeParse({
        ...base,
        type: "respond_permission",
        permissionRequestId: "p1",
        optionId: "deny",
        response: {
          decision: "deny",
          reason: "no",
          permissionUpdates: [
            {
              type: "addRules",
              behavior: "deny",
              rules: [{ toolName: "Bash", ruleContent: "rm" }],
            },
          ],
        },
      }).success,
    ).toBe(true);
    expect(
      taskOwnerCommandRequestSchema.safeParse({
        ...base,
        type: "respond_elicitation",
        elicitationRequestId: "e1",
        action: "accept",
        content: { answer_0: ["yes"] },
      }).success,
    ).toBe(true);
    expect(
      taskOwnerCommandRequestSchema.safeParse({
        ...base,
        type: "promote_task_command",
        commandId: "c1",
        clientMode: "web-remote-replayable",
      }).success,
    ).toBe(true);
    expect(
      taskOwnerCommandRequestSchema.safeParse({
        ...base,
        type: "cancel_task_command",
        commandId: "c1",
        clientMode: "web-remote-replayable",
      }).success,
    ).toBe(true);
  });

  it("rejects wrong workspaceKey, decisions, actions and client modes", () => {
    expect(
      taskOwnerCommandRequestSchema.safeParse({
        ...base,
        workspaceKey: "/other",
        type: "stop_generation",
      }).success,
    ).toBe(false);
    expect(
      taskOwnerCommandRequestSchema.safeParse({
        ...base,
        type: "respond_permission",
        permissionRequestId: "p1",
        optionId: "x",
        response: { decision: "maybe" },
      }).success,
    ).toBe(false);
    expect(
      taskOwnerCommandRequestSchema.safeParse({
        ...base,
        type: "respond_elicitation",
        elicitationRequestId: "e1",
        action: "submit",
      }).success,
    ).toBe(false);
    expect(
      taskOwnerCommandRequestSchema.safeParse({
        ...base,
        type: "respond_elicitation",
        elicitationRequestId: "e1",
        action: "accept",
        content: ["not", "a", "record"],
      }).success,
    ).toBe(false);
    expect(
      taskOwnerCommandRequestSchema.safeParse({
        ...base,
        type: "promote_task_command",
        commandId: "c1",
        clientMode: "desktop-continuous",
      }).success,
    ).toBe(false);
  });

  const hookReviewBase = {
    ...base,
    type: "respond_workspace_hook_review",
    sessionId: "session-1",
    bundleDigest: "a".repeat(64),
    reviewFlowId: "flow-1",
    generation: 1,
    interactionId: "interaction-1",
    decision: { action: "trust_selected", reviewItemIds: ["hook-1"] },
  };

  it("hook review requires a lowercase sha256 digest and unique decision items", () => {
    expect(taskOwnerCommandRequestSchema.safeParse(hookReviewBase).success).toBe(true);
    expect(
      taskOwnerCommandRequestSchema.safeParse({ ...hookReviewBase, bundleDigest: "A".repeat(64) })
        .success,
    ).toBe(false);
    expect(
      taskOwnerCommandRequestSchema.safeParse({ ...hookReviewBase, bundleDigest: "abc123" })
        .success,
    ).toBe(false);
    expect(
      taskOwnerCommandRequestSchema.safeParse({ ...hookReviewBase, generation: 0 }).success,
    ).toBe(false);
    expect(
      taskOwnerCommandRequestSchema.safeParse({
        ...hookReviewBase,
        decision: { action: "trust_selected", reviewItemIds: ["hook-1", "hook-1"] },
      }).success,
    ).toBe(false);
  });

  it("a remote hook review response also requires a workspace identity", () => {
    expect(
      taskOwnerCommandRequestSchema.safeParse({ ...hookReviewBase, remoteSessionId: "remote-1" })
        .success,
    ).toBe(false);
    expect(
      taskOwnerCommandRequestSchema.safeParse({
        ...hookReviewBase,
        remoteSessionId: "remote-1",
        workspaceIdentity: "ws-id",
        workspaceKey: "ws-id",
      }).success,
    ).toBe(true);
  });

  const runtimeCommand = {
    commandId: "c1",
    taskId: "task-1",
    traceId: "trace-1",
    workspacePath: "/ws",
    workspaceKey: "/ws",
    status: "accepted",
    createdAt: 0,
    updatedAt: 0,
    type: "send_prompt",
    content: "hello",
  };

  it("enqueue accepts send_prompt commands and rejects unknown runtime statuses", () => {
    expect(
      taskOwnerCommandRequestSchema.safeParse({
        ...base,
        type: "enqueue_task_command",
        taskCommand: runtimeCommand,
      }).success,
    ).toBe(true);
    expect(
      taskOwnerCommandRequestSchema.safeParse({
        ...base,
        type: "enqueue_task_command",
        taskCommand: { ...runtimeCommand, status: "queued" },
      }).success,
    ).toBe(false);
  });

  it("deliveries require requesterHostId; results discriminate on success", () => {
    expect(
      taskOwnerCommandDeliverySchema.safeParse({ ...base, type: "stop_generation" }).success,
    ).toBe(false);
    expect(
      taskOwnerCommandDeliverySchema.safeParse({
        ...base,
        type: "stop_generation",
        requesterHostId: "host-9",
      }).success,
    ).toBe(true);
    expect(
      taskOwnerCommandResultSchema.safeParse({ commandRequestId: "cmd-1", success: true }).success,
    ).toBe(true);
    expect(
      taskOwnerCommandResultSchema.safeParse({
        commandRequestId: "cmd-1",
        success: true,
        taskCommand: runtimeCommand,
      }).success,
    ).toBe(true);
    expect(
      taskOwnerCommandResultSchema.safeParse({
        commandRequestId: "cmd-1",
        success: false,
        error: "boom",
        code: "OWNER_COMMAND_FAILED",
      }).success,
    ).toBe(true);
    expect(
      taskOwnerCommandResultSchema.safeParse({ commandRequestId: "cmd-1", success: false }).success,
    ).toBe(false);
    expect(
      taskOwnerCommandResultSchema.safeParse({
        commandRequestId: "cmd-1",
        success: false,
        error: "boom",
        code: "WHATEVER",
      }).success,
    ).toBe(false);
    expect(
      taskOwnerCommandResultSchema.safeParse({
        commandRequestId: "cmd-1",
        success: true,
        error: "boom",
      }).success,
    ).toBe(false);
  });
});

describe("getZCodeBackgroundTaskControlItemElapsedMs", () => {
  const job = {
    jobId: "j1",
    command: "sleep 1",
    taskKind: "bash" as const,
    status: "running" as const,
  };

  it("takes the larger of wall-clock elapsed and reported elapsed", () => {
    expect(getZCodeBackgroundTaskControlItemElapsedMs({ ...job, startedAt: 1_000 }, 4_500)).toBe(
      3_500,
    );
    expect(getZCodeBackgroundTaskControlItemElapsedMs({ ...job, elapsedMs: 9_000 }, 4_500)).toBe(
      9_000,
    );
    expect(
      getZCodeBackgroundTaskControlItemElapsedMs(
        { ...job, startedAt: 1_000, elapsedMs: 8_000 },
        4_500,
      ),
    ).toBe(8_000);
  });

  it("clamps future starts and defaults to zero with no timing data", () => {
    expect(getZCodeBackgroundTaskControlItemElapsedMs({ ...job, startedAt: 9_999 }, 1_000)).toBe(0);
    expect(getZCodeBackgroundTaskControlItemElapsedMs(job, 1_000)).toBe(0);
    expect(
      getZCodeBackgroundTaskControlItemElapsedMs({ ...job, startedAt: 0, elapsedMs: 0 }, 0),
    ).toBe(0);
  });
});

describe("resolveExecutionState", () => {
  it("keeps the current mode for unknown modes and the current plan flag", () => {
    expect(resolveExecutionState({ mode: "turbo" }, { mode: "yolo", planEnabled: true })).toEqual({
      mode: "yolo",
      planEnabled: true,
    });
    expect(resolveExecutionState({})).toEqual({ mode: "build", planEnabled: false });
  });

  it("an accepted mode resets planEnabled unless explicitly supplied", () => {
    expect(resolveExecutionState({ mode: "edit" }, { mode: "build", planEnabled: true })).toEqual({
      mode: "edit",
      planEnabled: false,
    });
    expect(resolveExecutionState({ mode: "edit", planEnabled: true })).toEqual({
      mode: "edit",
      planEnabled: true,
    });
  });

  it("legacy plan mode enables planning, but an explicit flag still wins", () => {
    expect(resolveExecutionState({ mode: "plan" })).toEqual({ mode: "build", planEnabled: true });
    expect(resolveExecutionState({ mode: "plan", planEnabled: false })).toEqual({
      mode: "build",
      planEnabled: false,
    });
    expect(
      resolveExecutionState({ planEnabled: false }, { mode: "guarded", planEnabled: true }),
    ).toEqual({
      mode: "guarded",
      planEnabled: false,
    });
  });
});
