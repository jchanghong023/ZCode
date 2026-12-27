import { describe, expect, it } from "bun:test";
import {
  COMMANDS_REQUIRING_BASE_REVISION,
  ROW_TARGETING_COMMANDS,
  commandAckSchema,
  commandKeySchema,
  commandPayloadSchemas,
  commandQueryItemSchema,
  commandResultSchema,
  commandTypeSchema,
  commandsQueryParamsSchema,
  committedPermissionGrantMode,
  conversationCommandCatalogEntrySchema,
  parseCommandEnvelope,
  parseConversationSlashCommand,
  permissionGrantCommittedReasons,
  projectWebCommandAck,
  webCommandAckSchema,
  webCreateSessionPayloadSchema,
  type CommandAck,
} from "../../../packages/shared/src/zcode-protocol-v4/command.js";

const selection = { providerId: "p1", modelId: "m1" };
const execution = { selectionScope: "execution" } as const;
const target = { rowId: 3, entityId: "e1" };

function envelope(type: string, payload: unknown, extra: Record<string, unknown> = {}) {
  return {
    commandId: "cmd-1",
    clientId: "client-1",
    sessionId: "session-1",
    type,
    payload,
    issuedAt: 1000,
    ...extra,
  };
}

describe("parseCommandEnvelope: happy paths", () => {
  it("parses a plain sendText with trimmed payload fields applied", () => {
    const result = parseCommandEnvelope(envelope("sendText", { text: "hello" }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.envelope.type).toBe("sendText");
      expect(result.envelope.payload).toEqual({ text: "hello" });
      expect(result.envelope.sessionId).toBe("session-1");
    }
  });

  it("accepts createSession with null sessionId and no CAS fields", () => {
    const result = parseCommandEnvelope(
      envelope("createSession", { workspaceId: "ws-1" }, { sessionId: null }),
    );
    expect(result.ok).toBe(true);
  });

  it("accepts CAS commands when baseRevision and baseLogEpoch are present", () => {
    const result = parseCommandEnvelope(
      envelope("forkAssistant", { target }, { baseRevision: 7, baseLogEpoch: "epoch-1" }),
    );
    expect(result.ok).toBe(true);
  });

  it("editQueueItem is deliberately not CAS: no baseRevision needed", () => {
    expect(COMMANDS_REQUIRING_BASE_REVISION.has("editQueueItem")).toBe(false);
    const result = parseCommandEnvelope(
      envelope("editQueueItem", { queueItemId: "q1", newText: "x" }),
    );
    expect(result.ok).toBe(true);
  });

  it("web createSession accepts no client-supplied workspace or history project", () => {
    expect(webCreateSessionPayloadSchema.parse({})).toEqual({});
    expect(webCreateSessionPayloadSchema.safeParse({ workspaceId: "ws" }).success).toBe(false);
    expect(webCreateSessionPayloadSchema.safeParse({ historyProjectSessionId: "h1" }).success).toBe(false);
  });
});

describe("parseCommandEnvelope: rejections", () => {
  it("rejects extra envelope keys (strict) and unknown command types", () => {
    expect(parseCommandEnvelope({ ...envelope("sendText", { text: "x" }), bogus: 1 }).ok).toBe(
      false,
    );
    expect(parseCommandEnvelope(envelope("noSuchCommand", {})).ok).toBe(false);
    expect(commandTypeSchema.safeParse("sendText").success).toBe(true);
    expect(commandTypeSchema.safeParse("sendtext").success).toBe(false);
  });

  it("rejects extra payload keys instead of stripping them", () => {
    expect(parseCommandEnvelope(envelope("sendText", { text: "x", sneaky: true })).ok).toBe(false);
    expect(parseCommandEnvelope(envelope("pauseGoal", { reason: "x" })).ok).toBe(false);
    expect(parseCommandEnvelope(envelope("sendText", {})).ok).toBe(false);
    expect(parseCommandEnvelope(envelope("sendText", "not-an-object")).ok).toBe(false);
    expect(parseCommandEnvelope(null).ok).toBe(false);
    expect(parseCommandEnvelope("x").ok).toBe(false);
  });

  it("CAS commands require baseRevision, row-targeting also baseLogEpoch", () => {
    const missingBoth = parseCommandEnvelope(envelope("forkAssistant", { target }));
    expect(missingBoth.ok).toBe(false);
    if (!missingBoth.ok) {
      expect(missingBoth.error.issues[0]?.path).toEqual(["baseRevision"]);
    }
    const missingEpoch = parseCommandEnvelope(
      envelope("editUserQuery", { target, newText: "y" }, { baseRevision: 1 }),
    );
    expect(missingEpoch.ok).toBe(false);
    if (!missingEpoch.ok) {
      expect(missingEpoch.error.issues[0]?.path).toEqual(["baseLogEpoch"]);
    }
    // switchModelConfig needs revision but is not row-targeting: epoch not required.
    expect(ROW_TARGETING_COMMANDS.has("switchModelConfig")).toBe(false);
    expect(
      parseCommandEnvelope(
        envelope(
          "switchModelConfig",
          { provider: "p", model: "m", thought: "t" },
          { baseRevision: 2 },
        ),
      ).ok,
    ).toBe(true);
    // Empty baseLogEpoch string fails envelope trim/min validation.
    expect(
      parseCommandEnvelope(
        envelope("retryTurn", { target }, { baseRevision: 1, baseLogEpoch: "  " }),
      ).ok,
    ).toBe(false);
  });

  it("workflow commands are exempt from CAS", () => {
    for (const t of [
      "cancelBackgroundWork",
      "resumeWorkflowRun",
      "startSavedWorkflow",
      "amendWorkflowRunSettings",
    ]) {
      expect(COMMANDS_REQUIRING_BASE_REVISION.has(t as never)).toBe(false);
    }
    expect(parseCommandEnvelope(envelope("resumeWorkflowRun", { workId: "run-1" })).ok).toBe(true);
    expect(
      parseCommandEnvelope(envelope("startSavedWorkflow", { name: "wf", scope: "global" })).ok,
    ).toBe(true);
  });
});

describe("payload refinements", () => {
  it("modelExecution requires modelSelection on sendText / editUserQuery / sendQueuedNow", () => {
    expect(
      parseCommandEnvelope(envelope("sendText", { text: "x", modelExecution: execution })).ok,
    ).toBe(false);
    expect(
      parseCommandEnvelope(
        envelope("sendText", { text: "x", modelExecution: execution, modelSelection: selection }),
      ).ok,
    ).toBe(true);
    expect(
      parseCommandEnvelope(
        envelope(
          "editUserQuery",
          { target, newText: "y", modelExecution: execution },
          { baseRevision: 1, baseLogEpoch: "e" },
        ),
      ).ok,
    ).toBe(false);
    expect(
      parseCommandEnvelope(
        envelope(
          "sendQueuedNow",
          { queueItemId: "q1", modelExecution: execution },
          { baseRevision: 1 },
        ),
      ).ok,
    ).toBe(false);
    expect(
      parseCommandEnvelope(
        envelope(
          "sendQueuedNow",
          {
            queueItemId: "q1",
            modelExecution: execution,
            modelSelection: selection,
          },
          { baseRevision: 1 },
        ),
      ).ok,
    ).toBe(true);
  });

  it("sendText: automationId and offPeakTaskId are mutually exclusive; offPeakRunType needs task id", () => {
    expect(
      parseCommandEnvelope(
        envelope("sendText", { text: "x", automationId: "a", offPeakTaskId: "o" }),
      ).ok,
    ).toBe(false);
    expect(
      parseCommandEnvelope(envelope("sendText", { text: "x", offPeakRunType: "init" })).ok,
    ).toBe(false);
    expect(
      parseCommandEnvelope(
        envelope("sendText", { text: "x", offPeakTaskId: "o", offPeakRunType: "resume" }),
      ).ok,
    ).toBe(true);
    expect(
      parseCommandEnvelope(
        envelope("sendText", {
          text: "x",
          context_refs: [
            { kind: "shared_context_import", context_id: "c1" },
            { kind: "shared_context_import", context_id: "c2" },
          ],
        }),
      ).ok,
    ).toBe(false);
  });

  it("applyQueueItemsConfig requires at least one of modelSelection/mode", () => {
    expect(
      parseCommandEnvelope(envelope("applyQueueItemsConfig", { queueItemIds: ["q1"] })).ok,
    ).toBe(false);
    expect(
      parseCommandEnvelope(
        envelope("applyQueueItemsConfig", { queueItemIds: ["q1"], mode: "plan" }),
      ).ok,
    ).toBe(true);
    expect(
      parseCommandEnvelope(envelope("applyQueueItemsConfig", { queueItemIds: [], mode: "plan" }))
        .ok,
    ).toBe(false);
  });

  it("createSession bounds additionalDirectories and requires trimmed cwd", () => {
    expect(
      commandPayloadSchemas.createSession.safeParse({
        workspaceId: "w",
        additionalDirectories: ["d"],
      }).success,
    ).toBe(true);
    expect(
      commandPayloadSchemas.createSession.safeParse({
        workspaceId: "w",
        additionalDirectories: Array.from({ length: 257 }, () => "d"),
      }).success,
    ).toBe(false);
    expect(
      commandPayloadSchemas.createSession.safeParse({ workspaceId: "w", cwd: "  " }).success,
    ).toBe(false);
    expect(
      commandPayloadSchemas.createSession.safeParse({
        workspaceId: "w",
        firstInput: { text: "x", extra: 1 },
      }).success,
    ).toBe(false);
  });

  it("misc strict payloads", () => {
    expect(
      commandPayloadSchemas.stopSubagent.safeParse({ taskId: "t", executionId: "e" }).success,
    ).toBe(true);
    expect(commandPayloadSchemas.stopSubagent.safeParse({ taskId: "t" }).success).toBe(false);
    expect(commandPayloadSchemas.switchCollaborationMode.safeParse({ mode: "auto" }).success).toBe(
      false,
    );
    expect(commandPayloadSchemas.switchCollaborationMode.safeParse({ mode: "yolo" }).success).toBe(
      true,
    );
    expect(
      commandPayloadSchemas.setAssistantFeedback.safeParse({ target, feedback: null }).success,
    ).toBe(true);
    expect(
      commandPayloadSchemas.setAssistantFeedback.safeParse({ target, feedback: "meh" }).success,
    ).toBe(false);
    expect(
      commandPayloadSchemas.setHighspeedMetrics.safeParse({
        target,
        regularTps: 0,
        outputTokens: 1,
        durationMs: 1,
        highspeedTps: 2,
        savedDurationMs: 0,
      }).success,
    ).toBe(false);
    expect(
      commandPayloadSchemas.acknowledgeReturnedInputs.safeParse({ commandIds: [] }).success,
    ).toBe(false);
    expect(commandPayloadSchemas.discardSharedContext.parse({ contextId: " c " })).toEqual({
      contextId: "c",
    });
    expect(
      commandPayloadSchemas.amendWorkflowRunSettings.safeParse({ workId: "r", maxConcurrency: 0 })
        .success,
    ).toBe(false);
    expect(
      commandPayloadSchemas.amendWorkflowRunSettings.safeParse({
        workId: "r",
        maxConcurrency: null,
      }).success,
    ).toBe(true);
    expect(
      commandPayloadSchemas.amendWorkflowRunSettings.safeParse({ workId: "r", subagentModel: null })
        .success,
    ).toBe(true);
  });

  it("revokeWorkspaceHookTrust accepts both union shapes but rejects duplicates in digests", () => {
    const digest = "a".repeat(64);
    expect(
      commandPayloadSchemas.revokeWorkspaceHookTrust.safeParse({
        sessionId: "s",
        workspaceIdentity: "w",
        bundleDigest: digest,
        hookDeclarationDigests: [digest],
      }).success,
    ).toBe(true);
    expect(
      commandPayloadSchemas.revokeWorkspaceHookTrust.safeParse({
        sessionId: "s",
        workspaceIdentity: "w",
        bundleDigest: digest,
        hookDeclarationDigests: [digest, digest],
      }).success,
    ).toBe(false);
  });
});

describe("ack / result projection", () => {
  const ack: CommandAck = {
    commandId: "c1",
    status: "accepted",
    revisionAtDecision: 3,
    memoryEnabled: true,
    ttftExcluded: "capacity",
  };

  it("projectWebCommandAck strips web-hidden fields without mutating the original", () => {
    const web = projectWebCommandAck(ack);
    expect(web).toEqual({ commandId: "c1", status: "accepted", revisionAtDecision: 3 });
    expect(ack.memoryEnabled).toBe(true);
    expect(ack.ttftExcluded).toBe("capacity");
    expect(webCommandAckSchema.parse(web)).toEqual(web);
  });

  it("projectWebCommandAck returns the identical object when nothing to strip", () => {
    const plain: CommandAck = {
      commandId: "c2",
      status: "noop",
      revisionAtDecision: 0,
      reasonCode: "x",
    };
    expect(projectWebCommandAck(plain)).toBe(plain);
    const onlyMemory: CommandAck = { ...plain, memoryEnabled: false };
    const projected = projectWebCommandAck(onlyMemory);
    expect(projected).not.toBe(onlyMemory);
    expect("memoryEnabled" in projected).toBe(false);
  });

  it("ack schema accepts statuses and optional result; committed mode mapping is exact", () => {
    expect(commandAckSchema.parse(ack).status).toBe("accepted");
    expect(commandAckSchema.safeParse({ ...ack, status: "maybe" }).success).toBe(false);
    expect(committedPermissionGrantMode(permissionGrantCommittedReasons.guarded)).toBe("guarded");
    expect(committedPermissionGrantMode(permissionGrantCommittedReasons.yolo)).toBe("yolo");
    expect(committedPermissionGrantMode("fault.permissionGrant.committed.other")).toBeUndefined();
    expect(committedPermissionGrantMode(undefined)).toBeUndefined();
  });

  it("commandResult discriminated union accepts each shape and rejects mismatches", () => {
    expect(
      commandResultSchema.parse({ type: "inputAccepted", delivery: "queue", inputId: "i1" }).type,
    ).toBe("inputAccepted");
    expect(
      commandResultSchema.parse({
        type: "createSession",
        sessionId: "s1",
        input: { delivery: "startNow", inputId: "i1" },
      }).type,
    ).toBe("createSession");
    expect(
      commandResultSchema.safeParse({ type: "inputAccepted", delivery: "later", inputId: "i1" })
        .success,
    ).toBe(false);
    expect(commandResultSchema.safeParse({ type: "what", sessionId: "s" }).success).toBe(false);
    expect(
      commandResultSchema.parse({ type: "startSavedWorkflow", runId: "r1", toolCallId: "launch-1" })
        .type,
    ).toBe("startSavedWorkflow");
    expect(
      commandResultSchema.safeParse({ type: "startSavedWorkflow", runId: "", toolCallId: "t" })
        .success,
    ).toBe(false);
  });
});

describe("commands/query schemas", () => {
  it("commandKey: null session only for global bucket, commandId non-empty", () => {
    expect(commandKeySchema.parse({ sessionId: null, commandId: "c" })).toEqual({
      sessionId: null,
      commandId: "c",
    });
    expect(commandKeySchema.safeParse({ sessionId: "s", commandId: "" }).success).toBe(false);
    expect(commandKeySchema.safeParse({ commandId: "c" }).success).toBe(false);
  });

  it("clock probes cannot query session commands; 1..64 keys", () => {
    expect(
      commandsQueryParamsSchema.parse({
        commands: [{ sessionId: null, commandId: "c" }],
        clock: true,
      }).clock,
    ).toBe(true);
    expect(
      commandsQueryParamsSchema.safeParse({
        commands: [{ sessionId: "s1", commandId: "c" }],
        clock: true,
      }).success,
    ).toBe(false);
    expect(commandsQueryParamsSchema.safeParse({ commands: [] }).success).toBe(false);
    expect(
      commandsQueryParamsSchema.safeParse({
        commands: Array.from({ length: 65 }, (_, i) => ({ sessionId: null, commandId: `c${i}` })),
      }).success,
    ).toBe(false);
  });

  it("query item turn is forbidden on global (null session) keys", () => {
    const turn = { turnId: "t1", state: "running" };
    expect(
      commandQueryItemSchema.parse({
        key: { sessionId: "s", commandId: "c" },
        result: "unknown",
        turn,
      }).turn,
    ).toEqual<typeof turn>(turn);
    expect(
      commandQueryItemSchema.safeParse({
        key: { sessionId: null, commandId: "c" },
        result: "unknown",
        turn,
      }).success,
    ).toBe(false);
    expect(
      commandQueryItemSchema.parse({ key: { sessionId: null, commandId: "c" }, result: "unknown" })
        .result,
    ).toBe("unknown");
  });

  it("parses a leading skill token without consuming or rewriting its arguments", () => {
    expect(parseConversationSlashCommand("  /skill:ns/review\t查看 /team\n检查权限  ")).toEqual({
      kind: "skill",
      name: "ns/review",
      args: "查看 /team\n检查权限",
    });
    expect(parseConversationSlashCommand("请检查 /session")).toEqual({ kind: "text" });
    expect(parseConversationSlashCommand("$review")).toEqual({ kind: "text" });
    expect(parseConversationSlashCommand(" /skill: 查看")).toEqual({ kind: "unsupported" });
  });

  it("catalog only accepts skill commands", () => {
    expect(
      conversationCommandCatalogEntrySchema.safeParse({
        name: "skill:review",
        description: "d",
        source: "builtin",
      }).success,
    ).toBe(false);
    expect(
      conversationCommandCatalogEntrySchema.parse({
        name: "skill:review",
        description: "d",
        source: "skill",
      }).name,
    ).toBe("skill:review");
    expect(
      conversationCommandCatalogEntrySchema.parse({
        name: "skill:ns/review",
        description: "d",
        source: "skill",
      }).name,
    ).toBe("skill:ns/review");
    expect(
      conversationCommandCatalogEntrySchema.safeParse({
        name: "review",
        description: "d",
        source: "skill",
      }).success,
    ).toBe(false);
    expect(
      conversationCommandCatalogEntrySchema.safeParse({
        name: "skill:a/b/c",
        description: "d",
        source: "skill",
      }).success,
    ).toBe(false);
    expect(
      conversationCommandCatalogEntrySchema.safeParse({
        name: "skill:",
        description: "d",
        source: "skill",
      }).success,
    ).toBe(false);
  });
});
