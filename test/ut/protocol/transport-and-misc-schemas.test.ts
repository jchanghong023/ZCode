import { describe, expect, it } from "bun:test";
import { z } from "zod";
import {
  clientHelloSchema,
  clientSupportsWorkspaceHookReview,
  clientSupportsWorkflowRunDeltas,
  conversationOpenTimingSchema,
  conversationResyncParamsSchema,
  conversationTopic,
  conversationTopicFrameSchema,
  createTopicFrameSchema,
  helloMessageSchema,
  hostCapabilitiesSchema,
  hostSupportsWorkflowRunDeltas,
  hostSupportsWorkspaceHookReview,
  parseConversationTopic,
  subscribeParamsSchema,
  v4AttachmentBeginParamsSchema,
  v4AttachmentBeginResultSchema,
  v4AttachmentChunkParamsSchema,
  v4AttachmentPreviewSourceResultSchema,
  v4AttachmentReadParamsSchema,
  v4AttachmentReadResultSchema,
  v4ConversationAttachmentStatResultSchema,
  v4ConversationRowsRangeParamsSchema,
  v4ConversationSubscribeParamsSchema,
  webClientHelloSchema,
  webConversationResyncResultSchema,
  webHelloMessageSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/transport.js";
import {
  PROTOCOL_V4_LIMITS,
  V4_WIRE_PROTOCOL_VERSION,
} from "../../../packages/shared/src/zcode-protocol-v4/core.js";
import {
  parseSessionsIndexTopic,
  sessionsIndexReconcileParamsSchema,
  sessionsIndexTopic,
  sessionsIndexDeltaSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/sessions-index.js";
import {
  parseWorkspaceConfigTopic,
  workspaceConfigDeltaSchema,
  workspaceConfigSnapshotSchema,
  workspaceConfigTopic,
} from "../../../packages/shared/src/zcode-protocol-v4/workspace-config.js";
import {
  contextCompositionCategoryIdSchema,
  contextCompositionItemSchema,
  contextCompositionSchema,
  contextCompositionUsageSource,
  truncateContextCompositionItemName,
  v4ConversationContextCompositionResultSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/context-composition/contract.js";
import {
  emptyInputPredictionResult,
  v4ConversationInputPredictionParamsSchema,
  v4ConversationInputPredictionResultSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/input-prediction/contract.js";
import {
  v4SessionDataParamsSchema,
  v4SessionDataPurgeResultSchema,
  v4SessionDeletionExecuteParamsSchema,
  v4SessionDeletionParamsSchema,
  v4SessionDeletionPreviewSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/session-data/contract.js";
import {
  ompKnowledgeOperation,
  toolCallDisplaySchema,
  toolResultDisplaySchema,
} from "../../../packages/shared/src/zcode-protocol-v4/toolDisplay.js";
import {
  presentWorkspaceHookReviewRequestSchema,
  workspaceHookReviewDecisionSchema,
  workspaceHookReviewRequestPayloadSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/workspace-hook-review.js";
import {
  conversationTelemetryFactSchema,
  modelRequestMetricsFactSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/telemetry.js";
import {
  conversationInputIntentSchema,
  conversationInputSourceSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/input-intent.js";
import { toolCallResumeWorkflowRunDisplaySchema } from "../../../packages/shared/src/zcode-protocol-v4/workflow-observation-display.js";

const capabilities = {
  nativeDialogs: true,
  localTerminal: false,
  binaryFrames: true,
  compression: "none" as const,
};

describe("hello / capabilities negotiation", () => {
  it("hello requires clientMode <-> deliveryProfile pairing", () => {
    const ok = {
      kind: "hello",
      protocolVersion: V4_WIRE_PROTOCOL_VERSION,
      capabilities,
      connectionId: "c1",
      clientMode: "desktop-continuous",
      deliveryProfile: "continuous",
      serverTime: 5,
      auth: {},
    };
    expect(helloMessageSchema.parse(ok).clientMode).toBe("desktop-continuous");
    expect(helloMessageSchema.safeParse({ ...ok, deliveryProfile: "replayable" }).success).toBe(
      false,
    );
    expect(
      helloMessageSchema.safeParse({ ...ok, clientMode: "web-remote-replayable" }).success,
    ).toBe(false);
    expect(
      helloMessageSchema.safeParse({
        ...ok,
        clientMode: "web-remote-replayable",
        deliveryProfile: "replayable",
      }).success,
    ).toBe(true);
    expect(helloMessageSchema.safeParse({ ...ok, protocolVersion: 2 }).success).toBe(false);
  });

  it("capability probes are ===true only (absent/false/undefined all unsupported)", () => {
    expect(hostSupportsWorkspaceHookReview({})).toBe(false);
    expect(hostSupportsWorkspaceHookReview({ workspaceHookReview: false })).toBe(false);
    expect(hostSupportsWorkspaceHookReview({ workspaceHookReview: true })).toBe(true);
    expect(hostSupportsWorkflowRunDeltas({})).toBe(false);
    expect(hostSupportsWorkflowRunDeltas({ workflowRunDeltas: true })).toBe(true);
    const hello = (caps?: object) =>
      clientHelloSchema.parse({
        kind: "clientHello",
        protocolVersion: V4_WIRE_PROTOCOL_VERSION,
        clientId: "c",
        appVersion: "1",
        ...(caps === undefined ? {} : { capabilities: caps }),
      });
    expect(clientSupportsWorkspaceHookReview(hello())).toBe(false);
    expect(clientSupportsWorkspaceHookReview(hello({ workspaceHookReviewUi: true }))).toBe(true);
    expect(clientSupportsWorkflowRunDeltas({ capabilities: undefined })).toBe(false);
    expect(clientSupportsWorkflowRunDeltas(hello({ workflowRunDeltas: true }))).toBe(true);
    expect(clientSupportsWorkflowRunDeltas(hello({ workflowRunDeltas: false }))).toBe(false);
  });

  it("web variants narrow capabilities and reject desktop-only additions", () => {
    expect(
      webHelloMessageSchema.safeParse({
        kind: "hello",
        protocolVersion: V4_WIRE_PROTOCOL_VERSION,
        capabilities: { historyFirst: true },
      }).success,
    ).toBe(true);
    expect(
      webHelloMessageSchema.safeParse({
        kind: "hello",
        protocolVersion: V4_WIRE_PROTOCOL_VERSION,
        capabilities: { historyFirst: true, binaryFrames: true },
      }).success,
    ).toBe(false);
    expect(hostCapabilitiesSchema.safeParse({ ...capabilities, compression: "gzip" }).success).toBe(
      false,
    );
    expect(
      webClientHelloSchema.safeParse({
        kind: "clientHello",
        protocolVersion: V4_WIRE_PROTOCOL_VERSION,
        clientId: "c",
      }).success,
    ).toBe(true);
    expect(
      webClientHelloSchema.safeParse({
        kind: "clientHello",
        protocolVersion: V4_WIRE_PROTOCOL_VERSION,
        clientId: "c",
        appVersion: "1",
      }).success,
    ).toBe(false);
    expect(
      clientHelloSchema.safeParse({
        kind: "clientHello",
        protocolVersion: V4_WIRE_PROTOCOL_VERSION,
        clientId: "c",
        appVersion: "1",
        capabilities: { unknownCap: true },
      }).success,
    ).toBe(false);
  });

  it("conversation subscribe params: legacy task ids bounded, workspace optional ref strict", () => {
    const base = { topic: "conversation/s1", connectionId: "c1", clientMode: "desktop-continuous" };
    expect(v4ConversationSubscribeParamsSchema.parse(base)).toEqual<typeof base>(base);
    expect(
      v4ConversationSubscribeParamsSchema.safeParse({
        ...base,
        legacyTaskIds: Array.from({ length: 201 }, (_, i) => `t${i}`),
      }).success,
    ).toBe(false);
    expect(
      v4ConversationSubscribeParamsSchema.safeParse({ ...base, additionalDirectories: ["  "] })
        .success,
    ).toBe(false);
    expect(
      v4ConversationSubscribeParamsSchema.safeParse({
        ...base,
        workspace: { workspacePath: "p", workspaceKey: "k" },
      }).success,
    ).toBe(true);
    expect(
      v4ConversationSubscribeParamsSchema.safeParse({ ...base, workspace: { workspacePath: "p" } })
        .success,
    ).toBe(false);
    expect(subscribeParamsSchema.safeParse({ topic: "t", visibility: "sideways" }).success).toBe(
      false,
    );
    expect(
      subscribeParamsSchema.safeParse({ topic: "t", base: { logEpoch: "e", seq: 0, extra: 1 } })
        .success,
    ).toBe(false);
  });

  it("resync + web resync result shapes and conversation topic frame prefix", () => {
    expect(
      conversationResyncParamsSchema.parse({ subscriptionId: "s", base: null }).base,
    ).toBeNull();
    expect(
      conversationResyncParamsSchema.safeParse({
        subscriptionId: "s",
        base: { logEpoch: "", seq: 0 },
      }).success,
    ).toBe(false);
    expect(
      conversationResyncParamsSchema.safeParse({ subscriptionId: "s".repeat(1025), base: null })
        .success,
    ).toBe(false);
    expect(
      webConversationResyncResultSchema.parse({ ack: { subscriptionId: "s", mode: "resume" } }).ack
        .mode,
    ).toBe("resume");
    expect(
      webConversationResyncResultSchema.safeParse({
        ack: { subscriptionId: "s", mode: "resume", logEpoch: "e" },
      }).success,
    ).toBe(false);

    const frame = {
      topic: "conversation/s1",
      subscriptionId: "sub",
      fromSeq: 0,
      toSeq: 0,
      sentAt: 0,
      payload: { kind: "deltas", deltas: [] },
    };
    // Inner snapshot schema is the real conversation snapshot, so deltas:[] with empty patch list parses.
    expect(conversationTopicFrameSchema.safeParse(frame).success).toBe(true);
    expect(
      conversationTopicFrameSchema.safeParse({ ...frame, topic: "sessions-index/w" }).success,
    ).toBe(false);
    expect(
      conversationTopicFrameSchema.safeParse({ ...frame, topic: "conversation/" }).success,
    ).toBe(false);
    expect(
      conversationTopicFrameSchema.safeParse({
        ...frame,
        payload: { kind: "snapshot", snapshot: {} },
      }).success,
    ).toBe(false);
  });

  it("openTiming is strict and version-locked", () => {
    expect(conversationOpenTimingSchema.parse({ version: 1, cliProcessState: "spawned" })).toEqual({
      version: 1,
      cliProcessState: "spawned",
    });
    expect(conversationOpenTimingSchema.safeParse({ version: 2 }).success).toBe(false);
    expect(conversationOpenTimingSchema.safeParse({ version: 1, hostPrepareMs: -1 }).success).toBe(
      false,
    );
    expect(conversationOpenTimingSchema.safeParse({ version: 1, surprise: 1 }).success).toBe(false);
  });

  it("generic topic frame factory validates envelope + payload union", () => {
    const schema = createTopicFrameSchema(z.object({ v: z.number() }), z.object({ d: z.string() }));
    const good = {
      topic: "t",
      subscriptionId: "s",
      fromSeq: 0,
      toSeq: 1,
      sentAt: 0,
      payload: { kind: "snapshot", snapshot: { v: 1 } },
    };
    expect(schema.parse(good)).toEqual<typeof good>(good);
    expect(
      schema.safeParse({ ...good, payload: { kind: "deltas", deltas: [{ d: 1 }] } }).success,
    ).toBe(false);
    expect(schema.safeParse({ ...good, payload: { kind: "later" } }).success).toBe(false);
    expect(schema.safeParse({ ...good, subscriptionId: "" }).success).toBe(false);
  });
});

describe("topic key roundtrips", () => {
  it("conversation / sessions-index / workspace-config topics are duals", () => {
    expect(parseConversationTopic(conversationTopic("s/1"))).toBe("s/1");
    expect(parseConversationTopic("conversation/")).toBeNull();
    expect(parseConversationTopic("conversation")).toBeNull();
    expect(parseConversationTopic("sessions-index/w")).toBeNull();
    expect(parseSessionsIndexTopic(sessionsIndexTopic("w1"))).toBe("w1");
    expect(parseSessionsIndexTopic("sessions-index/")).toBeNull();
    expect(parseSessionsIndexTopic("conversation/s")).toBeNull();
    expect(parseWorkspaceConfigTopic(workspaceConfigTopic("w/2"))).toBe("w/2");
    expect(parseWorkspaceConfigTopic("workspace-config/")).toBeNull();
    expect(parseWorkspaceConfigTopic("workspace-config")).toBeNull();
  });

  it("sessions-index reconcile params are strict and bounded; delta union discriminates", () => {
    expect(
      sessionsIndexReconcileParamsSchema.parse({ workspaceId: "w", sessionIds: ["s"] }),
    ).toEqual({ workspaceId: "w", sessionIds: ["s"] });
    expect(
      sessionsIndexReconcileParamsSchema.safeParse({
        workspaceId: "w",
        sessionIds: Array.from({ length: 257 }, () => "s"),
      }).success,
    ).toBe(false);
    expect(
      sessionsIndexReconcileParamsSchema.safeParse({ workspaceId: "", sessionIds: [] }).success,
    ).toBe(false);
    const session = {
      sessionId: "s",
      workspaceId: "w",
      title: "t",
      phase: "draft",
      sessionEnded: false,
      hasBackgroundWork: false,
      lastActivityAt: 0,
      createdAt: 0,
    };
    expect(sessionsIndexDeltaSchema.parse({ op: "session.upserted", session }).op).toBe(
      "session.upserted",
    );
    expect(sessionsIndexDeltaSchema.parse({ op: "session.removed", sessionId: "s" }).op).toBe(
      "session.removed",
    );
    expect(
      sessionsIndexDeltaSchema.safeParse({
        op: "session.upserted",
        session: { ...session, phase: "sleeping" },
      }).success,
    ).toBe(false);
  });

  it("workspace-config snapshot/delta are whole-replace shapes", () => {
    const snap = {
      protocolVersion: 1,
      workspaceId: "w",
      logEpoch: "e",
      config: {
        configOptions: [{ id: "model", name: "Model", type: "select", currentValue: "m" }],
        slashCommands: [],
      },
    };
    expect(workspaceConfigSnapshotSchema.parse(snap)).toEqual<typeof snap>(snap);
    expect(workspaceConfigSnapshotSchema.safeParse({ ...snap, protocolVersion: 2 }).success).toBe(
      false,
    );
    expect(workspaceConfigDeltaSchema.parse({ op: "config.updated", config: snap.config }).op).toBe(
      "config.updated",
    );
    expect(
      workspaceConfigDeltaSchema.safeParse({ op: "config.patched", config: snap.config }).success,
    ).toBe(false);
  });
});

describe("transport attachment + rows-range bounds", () => {
  const begin = {
    connectionId: "c",
    uploadId: "up-1",
    sessionId: "s",
    fileName: "a.png",
    mime: "image/png",
    totalBytes: 10,
    totalChunks: 1,
    checksum: `sha256:${"a".repeat(64)}`,
  };

  it("begin: id/mime/checksum formats and zero-byte<->zero-chunks pairing", () => {
    expect(v4AttachmentBeginParamsSchema.parse(begin)).toEqual(begin);
    expect(v4AttachmentBeginParamsSchema.safeParse({ ...begin, uploadId: "-bad" }).success).toBe(
      false,
    );
    expect(
      v4AttachmentBeginParamsSchema.safeParse({ ...begin, uploadId: "u".repeat(129) }).success,
    ).toBe(false);
    expect(v4AttachmentBeginParamsSchema.safeParse({ ...begin, mime: "imagepng" }).success).toBe(
      false,
    );
    expect(v4AttachmentBeginParamsSchema.safeParse({ ...begin, mime: "image/" }).success).toBe(
      false,
    );
    expect(v4AttachmentBeginParamsSchema.safeParse({ ...begin, fileName: "a\nb" }).success).toBe(
      false,
    );
    expect(v4AttachmentBeginParamsSchema.safeParse({ ...begin, fileName: "a\0b" }).success).toBe(
      false,
    );
    expect(
      v4AttachmentBeginParamsSchema.safeParse({ ...begin, totalBytes: 0, totalChunks: 1 }).success,
    ).toBe(false);
    expect(
      v4AttachmentBeginParamsSchema.safeParse({ ...begin, totalBytes: 5, totalChunks: 0 }).success,
    ).toBe(false);
    expect(
      v4AttachmentBeginParamsSchema.safeParse({ ...begin, totalBytes: 0, totalChunks: 0 }).success,
    ).toBe(true);
    expect(
      v4AttachmentBeginParamsSchema.safeParse({ ...begin, checksum: "a".repeat(64) }).success,
    ).toBe(false);
    expect(
      v4AttachmentBeginParamsSchema.safeParse({
        ...begin,
        totalBytes: PROTOCOL_V4_LIMITS.attachmentMaxBytes + 1,
      }).success,
    ).toBe(false);
  });

  it("begin result discriminates staging vs committed (ref only on committed)", () => {
    expect(
      v4AttachmentBeginResultSchema.parse({ uploadId: "u1", state: "staging", nextChunkIndex: 0 })
        .state,
    ).toBe("staging");
    expect(
      v4AttachmentBeginResultSchema.safeParse({
        uploadId: "u1",
        state: "staging",
        nextChunkIndex: 0,
        ref: "r",
      }).success,
    ).toBe(false);
    expect(
      v4AttachmentBeginResultSchema.parse({
        uploadId: "u1",
        state: "committed",
        nextChunkIndex: 1,
        ref: "r1",
      }).state,
    ).toBe("committed");
  });

  it("chunk params validate base64 shape and decoded size bound", () => {
    const chunk = {
      connectionId: "c",
      uploadId: "u1",
      sessionId: "s",
      chunkIndex: 0,
      dataBase64: "QUJD",
    };
    expect(v4AttachmentChunkParamsSchema.parse(chunk)).toEqual(chunk);
    expect(
      v4AttachmentChunkParamsSchema.safeParse({ ...chunk, dataBase64: "QUJDRA" }).success,
    ).toBe(false); // len % 4 != 0
    expect(v4AttachmentChunkParamsSchema.safeParse({ ...chunk, dataBase64: "QU*D" }).success).toBe(
      false,
    );
    expect(v4AttachmentChunkParamsSchema.safeParse({ ...chunk, dataBase64: "" }).success).toBe(
      true,
    ); // zero decoded bytes allowed by schema
    const huge = Buffer.alloc(PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes + 1).toString("base64");
    expect(v4AttachmentChunkParamsSchema.safeParse({ ...chunk, dataBase64: huge }).success).toBe(
      false,
    );
  });

  it("read params require target+attachmentIndex together; preview source result is video-only local", () => {
    const read = { sessionId: "s", ref: "r", offset: 0, limit: 10 };
    expect(v4AttachmentReadParamsSchema.parse(read)).toEqual(read);
    expect(v4AttachmentReadParamsSchema.safeParse({ ...read, attachmentIndex: 0 }).success).toBe(
      false,
    );
    expect(
      v4AttachmentReadParamsSchema.safeParse({ ...read, target: { rowId: 1, entityId: "e" } })
        .success,
    ).toBe(false);
    expect(
      v4AttachmentReadParamsSchema.safeParse({
        ...read,
        target: { rowId: 1, entityId: "e" },
        attachmentIndex: 0,
      }).success,
    ).toBe(true);
    expect(
      v4AttachmentReadParamsSchema.safeParse({
        ...read,
        limit: PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes + 1,
      }).success,
    ).toBe(false);
    expect(
      v4AttachmentPreviewSourceResultSchema.parse({
        kind: "local_path",
        path: "/v.mp4",
        mediaType: "video/mp4",
      }).kind,
    ).toBe("local_path");
    expect(
      v4AttachmentPreviewSourceResultSchema.safeParse({
        kind: "local_path",
        path: "/p.png",
        mediaType: "image/png",
      }).success,
    ).toBe(false);
    expect(v4AttachmentPreviewSourceResultSchema.parse({ kind: "chunked" }).kind).toBe("chunked");
  });

  it("read result: media allowlist, nextOffset within total, decoded chunk bound, stat upper bound", () => {
    const ok = { dataBase64: "QUJD", mediaType: "image/png", totalBytes: 100, nextOffset: 3 };
    expect(v4AttachmentReadResultSchema.parse(ok)).toEqual(ok);
    expect(
      v4AttachmentReadResultSchema.safeParse({ ...ok, mediaType: "application/zip" }).success,
    ).toBe(false);
    expect(
      v4AttachmentReadResultSchema.safeParse({ ...ok, mediaType: "Application/PDF; x=1" }).success,
    ).toBe(true);
    expect(v4AttachmentReadResultSchema.safeParse({ ...ok, nextOffset: 101 }).success).toBe(false);
    expect(v4AttachmentReadResultSchema.safeParse({ ...ok, dataBase64: "!" }).success).toBe(false);
    expect(
      v4ConversationAttachmentStatResultSchema.parse({
        mediaType: "x/y",
        totalBytes: PROTOCOL_V4_LIMITS.attachmentStatMaxBytes,
      }).totalBytes,
    ).toBe(PROTOCOL_V4_LIMITS.attachmentStatMaxBytes);
    expect(
      v4ConversationAttachmentStatResultSchema.safeParse({
        mediaType: "x/y",
        totalBytes: PROTOCOL_V4_LIMITS.attachmentStatMaxBytes + 1,
      }).success,
    ).toBe(false);
    expect(
      v4ConversationRowsRangeParamsSchema.safeParse({ sessionId: "s", limit: 0 }).success,
    ).toBe(false);
    expect(
      v4ConversationRowsRangeParamsSchema.safeParse({
        sessionId: "s",
        limit: PROTOCOL_V4_LIMITS.rowsRangeMaxLimit + 1,
      }).success,
    ).toBe(false);
    expect(
      v4ConversationRowsRangeParamsSchema.safeParse({ sessionId: "s", limit: 1, residency: "cold" })
        .success,
    ).toBe(false);
  });
});

describe("context composition contract", () => {
  it("maps fine categories to coarse usage sources, deferred by tool origin", () => {
    expect(contextCompositionUsageSource("system_prompt")).toBe("system_prompt");
    expect(contextCompositionUsageSource("app_tool_schemas")).toBe("system_tool_schemas");
    expect(contextCompositionUsageSource("reminders")).toBe("meta_user_context");
    expect(contextCompositionUsageSource("compact_summary")).toBe("messages");
    expect(contextCompositionUsageSource("deferred_tool_schemas")).toBe("system_tool_schemas");
    expect(contextCompositionUsageSource("deferred_tool_schemas", "mcp")).toBe("mcp_tool_schemas");
    expect(contextCompositionCategoryIdSchema.safeParse("deferred_tool_schemas").success).toBe(
      true,
    );
    expect(contextCompositionCategoryIdSchema.safeParse("other").success).toBe(false);
  });

  it("item/category/composition bounds and truncation helper", () => {
    expect(contextCompositionItemSchema.parse({ name: "n", tokens: 0 })).toEqual({
      name: "n",
      tokens: 0,
    });
    expect(
      contextCompositionItemSchema.safeParse({ name: "n".repeat(201), tokens: 0 }).success,
    ).toBe(false);
    expect(contextCompositionItemSchema.safeParse({ name: "n", tokens: -1 }).success).toBe(false);
    expect(truncateContextCompositionItemName("x".repeat(200))).toHaveLength(200);
    expect(truncateContextCompositionItemName("x".repeat(201))).toHaveLength(200);
    expect(truncateContextCompositionItemName("short")).toBe("short");

    const category = { id: "messages", tokens: 10, chars: 40, items: [{ name: "a", tokens: 1 }] };
    const composition = {
      sessionId: "s",
      revision: 1,
      phase: "request",
      measuredAt: 0,
      model: { providerId: "p", modelId: "m", contextWindow: null },
      tokenMethod: "estimated",
      estimatedTokens: 10,
      freeTokens: null,
      categories: [category],
    };
    expect(contextCompositionSchema.parse(composition)).toEqual<typeof composition>(composition);
    expect(
      contextCompositionSchema.safeParse({ ...composition, tokenMethod: "exact" }).success,
    ).toBe(false);
    expect(
      contextCompositionSchema.safeParse({
        ...composition,
        model: { providerId: "p", modelId: "m", contextWindow: 0 },
      }).success,
    ).toBe(false);
    expect(v4ConversationContextCompositionResultSchema.parse({ composition: null })).toEqual({
      composition: null,
    });
    expect(
      v4ConversationContextCompositionResultSchema.safeParse({ composition: undefined }).success,
    ).toBe(false);
  });
});

describe("input prediction contract", () => {
  it("params bounds: draft/request arrays, revision", () => {
    const params = { sessionId: "s", revision: 0, draft: "hi", requestId: "r1" };
    expect(v4ConversationInputPredictionParamsSchema.parse(params)).toEqual(params);
    expect(
      v4ConversationInputPredictionParamsSchema.safeParse({ ...params, draft: "x".repeat(4001) })
        .success,
    ).toBe(false);
    expect(
      v4ConversationInputPredictionParamsSchema.safeParse({ ...params, requestId: "x".repeat(129) })
        .success,
    ).toBe(false);
    expect(
      v4ConversationInputPredictionParamsSchema.safeParse({ ...params, revision: -1 }).success,
    ).toBe(false);
    expect(
      v4ConversationInputPredictionParamsSchema.safeParse({ sessionId: "s", revision: 0 }).success,
    ).toBe(true);
  });

  it("candidates: single-line non-blank max 40 chars, confidence in [0,1], max 3", () => {
    const result = {
      decision: "show",
      candidates: [{ text: " continue", confidence: 0.5 }],
      topConfidence: 0.5,
    };
    expect(v4ConversationInputPredictionResultSchema.parse(result)).toEqual<typeof result>(result);
    for (const text of ["", "   ", "a\nb", "x".repeat(41)]) {
      expect(
        v4ConversationInputPredictionResultSchema.safeParse({
          ...result,
          candidates: [{ text, confidence: 1 }],
        }).success,
        JSON.stringify(text),
      ).toBe(false);
    }
    expect(
      v4ConversationInputPredictionResultSchema.safeParse({
        ...result,
        candidates: [{ text: "ok", confidence: 1.01 }],
      }).success,
    ).toBe(false);
    expect(
      v4ConversationInputPredictionResultSchema.safeParse({
        ...result,
        candidates: Array.from({ length: 4 }, () => ({ text: "ok", confidence: 0.5 })),
      }).success,
    ).toBe(false);
    expect(
      v4ConversationInputPredictionResultSchema.safeParse({ ...result, decision: "maybe" }).success,
    ).toBe(false);
  });

  it("emptyInputPredictionResult builds schema-valid non-show results with echoed id", () => {
    expect(emptyInputPredictionResult("unavailable")).toEqual({
      decision: "unavailable",
      candidates: [],
      topConfidence: 0,
    });
    expect(emptyInputPredictionResult("cancelled", "req-9")).toEqual({
      decision: "cancelled",
      candidates: [],
      topConfidence: 0,
      requestId: "req-9",
    });
    expect(
      v4ConversationInputPredictionResultSchema.parse(
        emptyInputPredictionResult("suppress_no_context", "r"),
      ),
    ).toBeTruthy();
  });
});

describe("session data contracts", () => {
  it("measure/purge params and results are strict with bounded bytes", () => {
    expect(v4SessionDataParamsSchema.parse({ sessionIds: [], directories: [] })).toEqual({
      sessionIds: [],
      directories: [],
    });
    expect(v4SessionDataParamsSchema.safeParse({ sessionIds: [""], directories: [] }).success).toBe(
      false,
    );
    const purge = {
      deleted: [{ sessionId: "s", bytes: 3 }],
      kept: [{ sessionId: "s2", reason: "running" }],
      failed: [{ code: "io" }],
      memory: [],
    };
    expect(v4SessionDataPurgeResultSchema.parse(purge)).toEqual<typeof purge>(purge);
    expect(
      v4SessionDataPurgeResultSchema.safeParse({
        ...purge,
        kept: [{ sessionId: "s", reason: "archived" }],
      }).success,
    ).toBe(false);
    expect(
      v4SessionDataPurgeResultSchema.safeParse({
        ...purge,
        deleted: [{ sessionId: "s", bytes: -1 }],
      }).success,
    ).toBe(false);
  });

  it("deletion: session id charset is the path-safety gate; execute needs revision+operationId", () => {
    const del = { sessionId: "sess_ABC-123", workspace: { workspacePath: "/w" } };
    expect(v4SessionDeletionParamsSchema.parse(del)).toEqual(del);
    for (const id of ["", "a/b", "a\\b", "..", "a.b", "a b"]) {
      expect(v4SessionDeletionParamsSchema.safeParse({ ...del, sessionId: id }).success, id).toBe(
        false,
      );
    }
    expect(v4SessionDeletionExecuteParamsSchema.safeParse(del).success).toBe(false);
    expect(
      v4SessionDeletionExecuteParamsSchema.parse({ ...del, revision: "r1", operationId: "op1" })
        .operationId,
    ).toBe("op1");
    const preview = {
      sessionId: "s",
      revision: "r",
      sessionIds: ["s"],
      forks: [],
      retainedArtifacts: [],
      deletedFiles: 0,
      incomplete: false,
      completed: true,
    };
    expect(v4SessionDeletionPreviewSchema.parse(preview)).toEqual(preview);
    expect(
      v4SessionDeletionPreviewSchema.safeParse({ ...preview, blockedReason: "nope" }).success,
    ).toBe(false);
    expect(v4SessionDeletionPreviewSchema.safeParse({ ...preview, deletedFiles: -1 }).success).toBe(
      false,
    );
  });
});

describe("input intent / sources", () => {
  const intentBase = {
    sourceCommandId: "c1",
    queueItemId: "q1",
    clientId: "cl1",
    kind: "sendText",
    text: "hello",
    delivery: { requested: "auto", admitted: "queue" },
    order: { admissionSeq: 0 },
    steer: { state: "notRequested" },
    dispatch: { state: "queued" },
    admittedAt: 10,
  };

  it("minimal intent parses with attachments defaulted; strict about extra keys and enums", () => {
    const parsed = conversationInputIntentSchema.parse(intentBase);
    expect(parsed.attachments).toEqual([]);
    expect(
      conversationInputIntentSchema.safeParse({ ...intentBase, kind: "sendFile" }).success,
    ).toBe(false);
    expect(conversationInputIntentSchema.safeParse({ ...intentBase, extra: 1 }).success).toBe(
      false,
    );
    expect(
      conversationInputIntentSchema.safeParse({
        ...intentBase,
        sharedContextRefs: [
          { kind: "shared_context_import", context_id: "a" },
          { kind: "shared_context_import", context_id: "b" },
        ],
      }).success,
    ).toBe(false);
    expect(
      conversationInputIntentSchema.safeParse({
        ...intentBase,
        delivery: { requested: "auto", admitted: "auto" },
      }).success,
    ).toBe(false);
    expect(
      conversationInputIntentSchema.safeParse({ ...intentBase, order: { admissionSeq: -1 } })
        .success,
    ).toBe(false);
  });

  it("sources discriminate by kind with their own required fields", () => {
    expect(
      conversationInputSourceSchema.parse({ kind: "pluginUi", pluginId: "p", toolCallId: "t" })
        .kind,
    ).toBe("pluginUi");
    expect(
      conversationInputSourceSchema.safeParse({ kind: "pluginUi", pluginId: "p" }).success,
    ).toBe(false);
    expect(conversationInputSourceSchema.parse({ kind: "extension", pluginId: "p" }).kind).toBe(
      "extension",
    );
    expect(conversationInputSourceSchema.parse({ kind: "session", sessionId: "s" }).kind).toBe(
      "session",
    );
    expect(
      conversationInputSourceSchema.safeParse({ kind: "genUi", path: "p".repeat(4097) }).success,
    ).toBe(false);
    expect(conversationInputSourceSchema.safeParse({ kind: "human" }).success).toBe(false);
  });
});

describe("toolDisplay omp knowledge + display unions", () => {
  it("ompKnowledgeOperation extracts search/fetch from mcp tool names only", () => {
    expect(ompKnowledgeOperation("mcp__knowledge_search")).toBe("search");
    expect(ompKnowledgeOperation("mcp__acme_knowledge_fetch")).toBe("fetch");
    // Regex is case-insensitive but the capture comparison is not: uppercase names are not recognised.
    expect(ompKnowledgeOperation("MCP__KNOWLEDGE_SEARCH")).toBeUndefined();
    expect(ompKnowledgeOperation("knowledge_search")).toBeUndefined();
    expect(ompKnowledgeOperation("mcp__knowledge_delete")).toBeUndefined();
    expect(ompKnowledgeOperation("mcp__knowledge_search_extra")).toBeUndefined();
  });

  it("display unions discriminate and reject extra keys on strict members", () => {
    expect(
      toolCallResumeWorkflowRunDisplaySchema.parse({ kind: "resume_workflow_run", runId: "r1" })
        .runId,
    ).toBe("r1");
    expect(
      toolCallResumeWorkflowRunDisplaySchema.safeParse({ kind: "resume_workflow_run", runId: "" })
        .success,
    ).toBe(false);
    expect(
      toolResultDisplaySchema.safeParse({
        kind: "knowledge_search",
        status: "ok",
        matches: [],
        hasNext: false,
      }).success,
    ).toBe(true);
    expect(
      toolResultDisplaySchema.safeParse({
        kind: "knowledge_search",
        status: "ok",
        matches: [],
        hasNext: false,
        extra: 1,
      }).success,
    ).toBe(false);
    expect(
      toolCallDisplaySchema.safeParse({ kind: "resume_workflow_run", runId: "r1" }).success,
    ).toBe(true);
  });
});

describe("workspace hook review payload consistency", () => {
  const digest = "b".repeat(64);
  const item = (id: string, event: string, trustState: string) => ({
    reviewItemId: id,
    event,
    type: "command",
    displayName: "Hook",
    displayCommand: "run.sh",
    sourcePath: "/w/.zcode/hooks/x",
    resolvedTimeoutMs: 1000,
    resolvedMaxOutputBytes: 2048,
    executionMode: "foreground",
    configuredEnabled: true,
    editable: true,
    trustState,
  });
  const payload = {
    kind: "workspaceHookReview",
    reviewFlowId: "flow1",
    generation: 1,
    interactionId: "i1",
    sessionId: "s1",
    taskId: "t1",
    runId: "r1",
    workspaceIdentity: "w1",
    workspaceLabel: "W",
    bundleDigest: digest,
    createdAt: 100,
    deadlineAt: 200,
    sourceFiles: [{ path: "/w/x", displayPath: "x", editable: true }],
    summary: { eventCount: 2, hookCount: 2, pendingCount: 1 },
    items: [item("a", "SessionStart", "pending_trust"), item("b", "Stop", "trusted_persistent")],
    warningCode: "workspace_hooks_execute_code",
  };

  it("consistent payload parses; each summary counter is independently enforced", () => {
    expect(workspaceHookReviewRequestPayloadSchema.parse(payload)).toEqual<typeof payload>(payload);
    expect(
      workspaceHookReviewRequestPayloadSchema.safeParse({
        ...payload,
        summary: { ...payload.summary, hookCount: 3 },
      }).success,
    ).toBe(false);
    expect(
      workspaceHookReviewRequestPayloadSchema.safeParse({
        ...payload,
        summary: { ...payload.summary, eventCount: 1 },
      }).success,
    ).toBe(false);
    expect(
      workspaceHookReviewRequestPayloadSchema.safeParse({
        ...payload,
        summary: { ...payload.summary, pendingCount: 2 },
      }).success,
    ).toBe(false);
    expect(
      workspaceHookReviewRequestPayloadSchema.safeParse({ ...payload, deadlineAt: 50 }).success,
    ).toBe(false);
    expect(
      workspaceHookReviewRequestPayloadSchema.safeParse({ ...payload, bundleDigest: "zz" }).success,
    ).toBe(false);
    const dup = {
      ...payload,
      items: [payload.items[0], payload.items[0]],
      summary: { eventCount: 1, hookCount: 2, pendingCount: 2 },
    };
    expect(workspaceHookReviewRequestPayloadSchema.safeParse(dup).success).toBe(false);
  });

  it("decision + present-request schemas enforce uniqueness and fixed literals", () => {
    expect(
      workspaceHookReviewDecisionSchema.parse({ action: "trust_selected", reviewItemIds: ["a"] }),
    ).toEqual({
      action: "trust_selected",
      reviewItemIds: ["a"],
    });
    expect(
      workspaceHookReviewDecisionSchema.safeParse({
        action: "trust_selected",
        reviewItemIds: ["a", "a"],
      }).success,
    ).toBe(false);
    expect(
      workspaceHookReviewDecisionSchema.safeParse({ action: "trust_selected", reviewItemIds: [] })
        .success,
    ).toBe(false);
    const present = {
      reviewFlowId: "f",
      generation: 1,
      interactionId: "i",
      sessionId: "s",
      workspaceIdentity: "w",
      bundleDigest: digest,
      settingsSection: "hooks",
      settingsScope: "workspace",
    };
    expect(presentWorkspaceHookReviewRequestSchema.parse(present)).toEqual<typeof present>(present);
    expect(
      presentWorkspaceHookReviewRequestSchema.safeParse({ ...present, settingsScope: "user" })
        .success,
    ).toBe(false);
  });
});

describe("telemetry facts", () => {
  const base = { version: 1, eventId: "e1", eventSeq: 0, occurredAt: 5, sessionId: "s1" };

  it("turn.started parses; workflow.lifecycle conditional requirements enforced", () => {
    expect(conversationTelemetryFactSchema.parse({ ...base, kind: "turn.started" }).kind).toBe(
      "turn.started",
    );
    expect(
      conversationTelemetryFactSchema.safeParse({ ...base, kind: "turn.started", version: 2 })
        .success,
    ).toBe(false);
    expect(
      conversationTelemetryFactSchema.safeParse({
        ...base,
        kind: "workflow.lifecycle",
        phase: "actor-spawned",
        runId: "r1",
      }).success,
    ).toBe(false);
    expect(
      conversationTelemetryFactSchema.safeParse({
        ...base,
        kind: "workflow.lifecycle",
        phase: "actor-spawned",
        runId: "r1",
        agentId: "a",
        childSessionId: "c",
      }).success,
    ).toBe(true);
    expect(
      conversationTelemetryFactSchema.safeParse({
        ...base,
        kind: "workflow.lifecycle",
        phase: "run-settled",
        runId: "r1",
      }).success,
    ).toBe(false);
    expect(
      conversationTelemetryFactSchema.safeParse({
        ...base,
        kind: "workflow.lifecycle",
        phase: "run-settled",
        runId: "r1",
        status: "completed",
      }).success,
    ).toBe(true);
    expect(conversationTelemetryFactSchema.safeParse({ ...base, kind: "nope" }).success).toBe(
      false,
    );
  });

  it("model.request.status hostname rules and metrics fact bounds", () => {
    const status = {
      ...base,
      kind: "model.request.status",
      requestId: "r1",
      status: "model_request_completed",
      providerId: "p",
      modelId: "m",
      transport: "https",
      attempt: 0,
      maxAttempts: 1,
      providerHostname: "api.example.com",
    };
    expect(conversationTelemetryFactSchema.parse(status).kind).toBe("model.request.status");
    for (const host of [
      "https://api.example.com",
      "api.example.com:443",
      "api.example.com/path",
      " api.example.com",
      "a b.com",
    ]) {
      expect(
        conversationTelemetryFactSchema.safeParse({ ...status, providerHostname: host }).success,
        host,
      ).toBe(false);
    }
    expect(
      conversationTelemetryFactSchema.safeParse({ ...status, providerHostname: "[2001:db8::1]" })
        .success,
    ).toBe(true);

    const metrics = {
      ...base,
      kind: "model.request.metrics",
      requestId: "r1",
      providerId: "p",
      modelId: "m",
      durationMs: 10,
    };
    expect(modelRequestMetricsFactSchema.parse(metrics)).toEqual<typeof metrics>(metrics);
    expect(modelRequestMetricsFactSchema.safeParse({ ...metrics, outputTokens: -1 }).success).toBe(
      false,
    );
    expect(modelRequestMetricsFactSchema.safeParse({ ...metrics, extra: 1 }).success).toBe(false);
  });
});
