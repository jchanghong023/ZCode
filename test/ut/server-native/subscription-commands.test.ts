import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type {
  ConversationTopicFrame,
  ConversationTopicWireCandidate,
} from "@zcode/shared/zcode-protocol-v4";
import type { ZCodeAgentCommandsQueryParams } from "../../../packages/services/src/zcode-agent/zcodeAgent.js";
import type { OmpTurn } from "../../../packages/server/src/production/omp-turn.js";
import {
  createDraftSession,
  createHarness,
  logicalFrames,
  makeActiveTurn,
  makeSession,
  userRow,
  type Harness,
} from "./helpers.js";

let harness: Harness;

beforeEach(() => {
  harness = createHarness("chat");
});

afterEach(() => {
  harness.cleanup();
});

// The actor-scoped feed can carry multiple subscriptions; the transport routes by subscriptionId.
function framesForSubscription(
  frames: ConversationTopicWireCandidate[],
  subscriptionId: string,
): ConversationTopicFrame[] {
  return logicalFrames(frames.filter((frame) => frame.subscriptionId === subscriptionId));
}

function rename(sessionId: string, commandId: string, title: string) {
  return harness.send(
    harness.envelope({ type: "renameSession", sessionId, commandId, payload: { title } }),
  );
}

function collectFrames() {
  const frames: ConversationTopicWireCandidate[] = [];
  const disposable = harness.service.onDynamicConversationFrame({
    workspacePath: harness.workspace.workspacePath,
    workspaceIdentity: harness.workspace.workspaceIdentity,
  })((frame) => frames.push(frame));
  return { frames, disposable };
}

async function subscribe(sessionId: string) {
  return harness.service.subscribeConversationV4({
    workspacePath: harness.workspace.workspacePath,
    workspaceIdentity: harness.workspace.workspaceIdentity,
    sessionId,
  });
}

function sessionOf(sessionId: string) {
  const session = harness.runtime.sessions.get(sessionId);
  if (!session) throw new Error(`missing session ${sessionId}`);
  return session;
}

describe("hello", () => {
  it("advertises the replayable v4 profile with unique connection ids", async () => {
    const first = await harness.service.helloConversationV4();
    const second = await harness.service.helloConversationV4();
    expect(first).toMatchObject({
      kind: "hello",
      protocolVersion: 3,
      clientMode: "web-remote-replayable",
      deliveryProfile: "replayable",
      capabilities: { nativeDialogs: false, binaryFrames: true, compression: "none" },
    });
    expect(first.connectionId).toMatch(/^omp-conn-/);
    expect(second.connectionId).not.toBe(first.connectionId);
    expect(typeof first.serverTime).toBe("number");
    await expect(harness.service.initializeConversationV4({} as never)).resolves.toBeUndefined();
  });
});

describe("createSession command validation", () => {
  it("creates a draft session once and re-acks a repeat create without recreating it", async () => {
    const sessionId = await createDraftSession(harness, "sess-create", "cmd-create-a");
    const session = sessionOf(sessionId);
    expect(session.phase).toBe("draft");
    expect(session.workspaceKey).toBe(harness.workspace.workspaceIdentity);
    expect(harness.engine.run).not.toHaveBeenCalled();

    const again = await harness.send(
      harness.envelope({
        type: "createSession",
        sessionId: null,
        commandId: "cmd-create-b",
        payload: { sessionId },
      }),
    );
    expect(again).toMatchObject({
      status: "accepted",
      result: { type: "createSession", sessionId },
    });
    expect(sessionOf(sessionId)).toBe(session);
  });

  it("rejects firstInput against an existing session deterministically", async () => {
    await createDraftSession(harness, "sess-exists", "cmd-create-c");
    const busy = await harness.send(
      harness.envelope({
        type: "createSession",
        sessionId: null,
        commandId: "cmd-create-d",
        payload: { sessionId: "sess-exists", firstInput: { text: "你好" } },
      }),
    );
    expect(busy).toMatchObject({ status: "rejected", reasonCode: "guard.session.busy" });

    expect(harness.engine.run).not.toHaveBeenCalled();
  });

  it("rejects malformed envelopes, invalid payloads, unsupported and revision-less commands", async () => {
    const malformed = await harness.service.sendConversationCommandV4({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      envelope: { commandId: "cmd-bad-env" },
    } as never);
    expect(malformed).toMatchObject({
      commandId: "cmd-bad-env",
      status: "rejected",
      reasonCode: "fault.command.invalidEnvelope",
      revisionAtDecision: 0,
    });

    const badPayload = await harness.send(
      harness.envelope({
        type: "createSession",
        sessionId: null,
        commandId: "cmd-bad-payload",
        payload: { sessionId: "sess-x", unexpectedKey: true },
      }),
    );
    expect(badPayload).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.invalidEnvelope",
    });
    expect(harness.runtime.sessions.has("sess-x")).toBe(false);

    const unsupported = await harness.send(
      harness.envelope({
        type: "compact",
        sessionId: "sess-whatever",
        commandId: "cmd-compact",
        payload: {},
      }),
    );
    expect(unsupported).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.capabilityUnsupported",
    });

    const noRevision = await harness.send(
      harness.envelope({
        type: "switchModelConfig",
        sessionId: "sess-whatever",
        commandId: "cmd-switch",
        payload: { provider: "p", model: "m", thought: "high" },
      }),
    );
    expect(noRevision).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.invalidEnvelope",
    });
  });
});

describe("subscription lifecycle", () => {
  it("subscribe emits an initial snapshot frame; unknown sessions and bad bases are rejected", async () => {
    const sessionId = await createDraftSession(harness, "sess-sub", "cmd-sub-1");
    const { frames, disposable } = collectFrames();
    const result = await subscribe(sessionId);
    expect(result.ack).toMatchObject({
      mode: "snapshot",
      logEpoch: sessionOf(sessionId).logEpoch,
    });
    expect(result.ack.subscriptionId).toMatch(/^sub-/);

    const logical = logicalFrames(frames);
    expect(logical).toHaveLength(1);
    expect(logical[0]).toMatchObject({
      topic: `conversation/${sessionId}`,
      subscriptionId: result.ack.subscriptionId,
      payload: { kind: "snapshot" },
    });
    const firstPayload = logical[0]?.payload;
    if (firstPayload?.kind !== "snapshot") throw new Error("expected snapshot");
    expect(firstPayload.snapshot.sessionId).toBe(sessionId);
    expect(firstPayload.snapshot.rows.totalCount).toBe(0);
    disposable.dispose();

    await expect(subscribe("sess-missing")).rejects.toThrow(/会话不存在/);
    await expect(
      harness.service.subscribeConversationV4({
        workspacePath: harness.workspace.workspacePath,
        workspaceIdentity: harness.workspace.workspaceIdentity,
        sessionId,
        base: { logEpoch: "epoch", seq: -1 },
      } as never),
    ).rejects.toThrow();
    await expect(
      harness.service.subscribeConversationV4({
        workspacePath: "/somewhere/else",
        workspaceIdentity: harness.workspace.workspaceIdentity,
        sessionId,
      }),
    ).rejects.toThrow(/会话不存在/);
  });

  it("two subscriptions both receive online deltas; unsubscribe releases the parent only after the last", async () => {
    harness.cleanup();
    harness = createHarness("aireq");
    const sessionId = await createDraftSession(harness, "sess-two", "cmd-two-1");
    const first = collectFrames();
    const second = collectFrames();
    const subA = await subscribe(sessionId);
    const subB = await subscribe(sessionId);
    expect(subA.ack.subscriptionId).not.toBe(subB.ack.subscriptionId);
    first.frames.length = 0;
    second.frames.length = 0;

    const renamed = await rename(sessionId, "cmd-rename-1", "在线改名");
    expect(renamed.status).toBe("accepted");
    expect(sessionOf(sessionId).meta).toEqual({ title: "在线改名", titleSource: "custom" });
    for (const [bucket, sub] of [
      [first.frames, subA.ack.subscriptionId],
      [second.frames, subB.ack.subscriptionId],
    ] as const) {
      const logical = framesForSubscription(bucket, sub);
      expect(logical).toHaveLength(1);
      const payload = logical[0]?.payload;
      if (payload?.kind !== "deltas") throw new Error("expected deltas");
      expect(payload.deltas[0]).toMatchObject({
        op: "state.updated",
        patch: { meta: { title: "在线改名" } },
      });
    }

    harness.engine.releaseUnusedParent.mockClear();
    await harness.service.unsubscribeConversationV4({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      subscriptionId: subA.ack.subscriptionId,
    });
    expect(harness.engine.releaseUnusedParent).not.toHaveBeenCalled();

    first.frames.length = 0;
    second.frames.length = 0;
    await rename(sessionId, "cmd-rename-2", "再次改名");
    expect(framesForSubscription(first.frames, subA.ack.subscriptionId)).toHaveLength(0);
    expect(framesForSubscription(second.frames, subB.ack.subscriptionId).length).toBeGreaterThan(0);

    await harness.service.unsubscribeConversationV4({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      subscriptionId: subB.ack.subscriptionId,
    });
    expect(harness.engine.releaseUnusedParent).toHaveBeenCalledWith("aireq", sessionId);

    // Re-unsubscribing an unknown subscription is a no-op and does not release again.
    harness.engine.releaseUnusedParent.mockClear();
    await harness.service.unsubscribeConversationV4({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      subscriptionId: subB.ack.subscriptionId,
    });
    expect(harness.engine.releaseUnusedParent).not.toHaveBeenCalled();
    first.disposable.dispose();
    second.disposable.dispose();
  });

  it("resync replays a recovery snapshot to the requesting subscription only", async () => {
    const sessionId = await createDraftSession(harness, "sess-resync", "cmd-resync-1");
    const first = collectFrames();
    const second = collectFrames();
    const subA = await subscribe(sessionId);
    const subB = await subscribe(sessionId);
    first.frames.length = 0;
    second.frames.length = 0;

    await expect(
      harness.service.resyncConversationV4({
        workspacePath: harness.workspace.workspacePath,
        workspaceIdentity: harness.workspace.workspaceIdentity,
        subscriptionId: "sub-unknown",
        base: null,
      }),
    ).rejects.toThrow(/unknownSubscription/);

    const resynced = await harness.service.resyncConversationV4({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      subscriptionId: subA.ack.subscriptionId,
      base: null,
    });
    expect(resynced.ack).toMatchObject({
      subscriptionId: subA.ack.subscriptionId,
      mode: "snapshot",
    });
    const recovery = framesForSubscription(first.frames, subA.ack.subscriptionId);
    expect(recovery).toHaveLength(1);
    expect(recovery[0]?.payload.kind).toBe("snapshot");
    expect(
      first.frames
        .filter(
          (frame) => frame.subscriptionId === subA.ack.subscriptionId && frame.kind === "complete",
        )
        .every((frame) => frame.deliveryKind === "recovery"),
    ).toBe(true);
    // No recovery frame is addressed to the other subscription.
    expect(framesForSubscription(second.frames, subB.ack.subscriptionId)).toHaveLength(0);
    first.disposable.dispose();
    second.disposable.dispose();
  });

  it("rows/range pages backwards from the tail and honours beforeRowId plus residency", async () => {
    const sessionId = await createDraftSession(harness, "sess-rows", "cmd-rows-1");
    const session = sessionOf(sessionId);
    session.rows.push(
      userRow(1, "一"),
      userRow(2, "二"),
      userRow(3, "三"),
      userRow(4, "四"),
      userRow(5, "五"),
    );
    const target = {
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      sessionId,
    };

    const tail = await harness.service.conversationRowsRangeV4({
      ...target,
      limit: 2,
      residency: "resident-only",
    });
    expect(tail.rows.map((row) => row.rowId)).toEqual([4, 5]);
    expect(tail.hasMore).toBe(true);
    expect(tail.atRevision).toBe(session.revision);
    expect(tail.atLogEpoch).toBe(session.logEpoch);

    const middle = await harness.service.conversationRowsRangeV4({
      ...target,
      limit: 2,
      beforeRowId: 4,
    });
    expect(middle.rows.map((row) => row.rowId)).toEqual([2, 3]);
    expect(middle.hasMore).toBe(true);

    const head = await harness.service.conversationRowsRangeV4({
      ...target,
      limit: 5,
      beforeRowId: 2,
    });
    expect(head.rows.map((row) => row.rowId)).toEqual([1]);
    expect(head.hasMore).toBe(false);

    const empty = await harness.service.conversationRowsRangeV4({
      ...target,
      limit: 5,
      beforeRowId: 1,
    });
    expect(empty.rows).toEqual([]);
    expect(empty.hasMore).toBe(false);

    await expect(
      harness.service.conversationRowsRangeV4({ ...target, limit: 201 }),
    ).rejects.toThrow();
    const residentQuery = { ...target, limit: 5, residency: "resident-only" as const };
    await expect(
      harness.service.conversationRowsRangeV4({ ...residentQuery, sessionId: "sess-not-resident" }),
    ).rejects.toThrow("会话不存在或当前无法访问。");
    harness.setActor("other-actor");
    await expect(harness.service.conversationRowsRangeV4(residentQuery)).rejects.toThrow(
      "会话不存在或当前无法访问。",
    );
  });
});

describe("session commands", () => {
  it("rejects unsupported slash commands, missing skills and empty input", async () => {
    const sessionId = await createDraftSession(harness, "sess-input-guards", "cmd-guard-1");
    const unknown = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId,
        commandId: "cmd-unknown-slash",
        payload: { text: "/frobnicate hi" },
      }),
    );
    expect(unknown).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.unsupportedSlashCommand",
    });

    const missingSkill = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId,
        commandId: "cmd-missing-skill",
        payload: { text: "/skill:not-enabled do it" },
      }),
    );
    expect(missingSkill).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.unsupportedSlashCommand",
      message: "此会话未启用该技能。",
    });

    const empty = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId,
        commandId: "cmd-empty",
        payload: { text: "   " },
      }),
    );
    expect(empty).toMatchObject({ status: "rejected", reasonCode: "fault.command.emptyInput" });
    expect(harness.engine.run).not.toHaveBeenCalled();
  });

  it("stop is a noop when idle, rejects stale executions, and aborts only the matching turn", async () => {
    const sessionId = await createDraftSession(harness, "sess-stop", "cmd-stop-1");
    const session = sessionOf(sessionId);

    const noop = await harness.send(
      harness.envelope({
        type: "stop",
        sessionId,
        commandId: "cmd-stop-noop",
        payload: {},
      }),
    );
    expect(noop).toMatchObject({ status: "noop", revisionAtDecision: session.revision });

    const active = makeActiveTurn("turn-stop-1");
    session.activeTurn = active;
    const stale = await harness.send(
      harness.envelope({
        type: "stop",
        sessionId,
        commandId: "cmd-stop-stale",
        payload: { expectedForegroundExecutionId: "turn-other" },
      }),
    );
    expect(stale).toMatchObject({ status: "rejected", reasonCode: "guard.stop.foregroundChanged" });
    expect(active.controller.signal.aborted).toBe(false);

    const accepted = await harness.send(
      harness.envelope({
        type: "stop",
        sessionId,
        commandId: "cmd-stop-ok",
        payload: { expectedForegroundExecutionId: "turn-stop-1" },
      }),
    );
    expect(accepted.status).toBe("accepted");
    expect(active.controller.signal.aborted).toBe(true);
  });

});

describe("queue admission while a turn is active", () => {
  it("queues followUps, guides steers, and rejects stale or stopping submissions without running the engine", async () => {
    const sessionId = await createDraftSession(harness, "sess-queue", "cmd-q-create");
    const session = sessionOf(sessionId);
    const { frames, disposable } = collectFrames();
    await subscribe(sessionId);
    frames.length = 0;

    const active = makeActiveTurn("turn-queue-1");
    session.activeTurn = active;

    const followUp = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId,
        commandId: "cmd-q-1",
        payload: { text: "后续一", streamingBehavior: "followUp" },
      }),
    );
    expect(followUp).toMatchObject({
      status: "accepted",
      result: { type: "inputAccepted", delivery: "queue" },
    });

    const steer = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId,
        commandId: "cmd-q-2",
        payload: { text: "插一句", streamingBehavior: "steer" },
      }),
    );
    expect(steer).toMatchObject({
      status: "accepted",
      result: { type: "inputAccepted", delivery: "guide" },
    });

    // Chat mode accepts a plain submission while busy as a queued follow-up.
    const plain = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId,
        commandId: "cmd-q-3",
        payload: { text: "后续三" },
      }),
    );
    expect(plain).toMatchObject({
      status: "accepted",
      result: { type: "inputAccepted", delivery: "queue" },
    });

    expect(session.queuedInputs.map((queued) => queued.item.text)).toEqual([
      "后续一",
      "插一句",
      "后续三",
    ]);
    expect(session.queuedInputs.map((queued) => queued.item.delivery.admitted)).toEqual([
      "queue",
      "guide",
      "queue",
    ]);
    expect(session.queuedInputs[1]?.item.steer).toMatchObject({ state: "steering" });
    expect(session.nextAdmissionSeq).toBe(4);
    expect(harness.engine.run).not.toHaveBeenCalled();

    const stale = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId,
        commandId: "cmd-q-stale",
        payload: {
          text: "过期执行",
          streamingBehavior: "followUp",
          expectedForegroundExecutionId: "turn-old",
        },
      }),
    );
    expect(stale).toMatchObject({ status: "rejected", reasonCode: "guard.chat.executionChanged" });
    expect(session.queuedInputs).toHaveLength(3);

    active.controller.abort();
    const stopping = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId,
        commandId: "cmd-q-stopping",
        payload: { text: "停止中", streamingBehavior: "followUp" },
      }),
    );
    expect(stopping).toMatchObject({ status: "rejected", reasonCode: "guard.session.busy" });
    expect(session.queuedInputs).toHaveLength(3);
    disposable.dispose();
  });

  it("acknowledgeReturnedInputs removes only the caller's acknowledged ids and noops otherwise", async () => {
    const sessionId = await createDraftSession(harness, "sess-ack", "cmd-ack-1");
    const session = sessionOf(sessionId);
    const actor = harness.actor();
    session.returnedInputs = new Map([
      [
        actor,
        [
          { sourceCommandId: "cmd-ret-1", text: "退回一", attachments: [] },
          { sourceCommandId: "cmd-ret-2", text: "退回二", attachments: [] },
        ],
      ],
      ["other-actor", [{ sourceCommandId: "cmd-ret-9", text: "别人的", attachments: [] }]],
    ]);

    const unknownIds = await harness.send(
      harness.envelope({
        type: "acknowledgeReturnedInputs",
        sessionId,
        commandId: "cmd-ack-unknown",
        payload: { commandIds: ["cmd-nope"] },
      }),
    );
    expect(unknownIds.status).toBe("noop");
    expect(session.returnedInputs?.get(actor)).toHaveLength(2);

    const partial = await harness.send(
      harness.envelope({
        type: "acknowledgeReturnedInputs",
        sessionId,
        commandId: "cmd-ack-partial",
        payload: { commandIds: ["cmd-ret-1"] },
      }),
    );
    expect(partial.status).toBe("accepted");
    expect(session.returnedInputs?.get(actor)?.map((input) => input.sourceCommandId)).toEqual([
      "cmd-ret-2",
    ]);
    expect(session.returnedInputs?.get("other-actor")).toHaveLength(1);

    const rest = await harness.send(
      harness.envelope({
        type: "acknowledgeReturnedInputs",
        sessionId,
        commandId: "cmd-ack-rest",
        payload: { commandIds: ["cmd-ret-2"] },
      }),
    );
    expect(rest.status).toBe("accepted");
    expect(session.returnedInputs?.has(actor)).toBe(false);
    expect(session.returnedInputs?.get("other-actor")).toHaveLength(1);
  });
});

describe("command receipts", () => {
  it("replays the identical envelope, rejects commandId reuse with different input, and answers queries", async () => {
    harness.cleanup();
    harness = createHarness("aireq");
    const sessionId = await createDraftSession(harness, "sess-receipt", "cmd-rc-1");
    const envelope = harness.envelope({
      type: "renameSession",
      sessionId,
      commandId: "cmd-rc-rename",
      payload: { title: "回执标题" },
    });
    const first = await harness.send(envelope);
    expect(first.status).toBe("accepted");
    const revisionAfterFirst = sessionOf(sessionId).revision;
    expect(harness.engine.rename).toHaveBeenCalledTimes(1);

    const replayed = await harness.send(envelope);
    expect(replayed).toEqual(first);
    expect(sessionOf(sessionId).revision).toBe(revisionAfterFirst);
    expect(harness.engine.rename).toHaveBeenCalledTimes(1);

    await expect(
      harness.send(
        harness.envelope({
          type: "renameSession",
          sessionId,
          commandId: "cmd-rc-rename",
          payload: { title: "不同标题" },
        }),
      ),
    ).rejects.toThrow(/不能用于不同输入/);
    expect(sessionOf(sessionId).meta.title).toBe("回执标题");

    const query = await harness.service.queryConversationCommandsV4({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      commands: [
        { sessionId, commandId: "cmd-rc-rename" },
        { sessionId, commandId: "cmd-never-sent" },
        { sessionId: null, commandId: "cmd-rc-1" },
      ],
    } satisfies ZCodeAgentCommandsQueryParams);
    expect(query.results).toHaveLength(3);
    expect(query.results[0]).toMatchObject({
      key: { sessionId, commandId: "cmd-rc-rename" },
      result: first,
    });
    expect(query.results[1]).toMatchObject({ result: "unknown" });
    expect(query.results[2]?.result).not.toBe("unknown");
  });

  it("recovers separate receipts for the same command ID in two discussions", async () => {
    harness.cleanup();
    harness = createHarness("aireq");
    const first = "discussion-a";
    const second = "discussion-b";
    for (const sessionId of [first, second]) {
      harness.runtime.sessions.set(sessionId, makeSession(harness.workspace, {
        sessionId, phase: "completedSuccess", rows: [userRow(1, "已发布的讨论")],
      }));
    }
    expect((await rename(second, "rename-b-earlier", "初始标题")).status).toBe("accepted");
    const commandId = "rename-from-each-discussion";
    const renameA = await rename(first, commandId, "讨论甲");
    expect(renameA.status).toBe("accepted");
    const commands = [{ sessionId: first, commandId }, { sessionId: second, commandId }];
    const receipts = async () => {
      const { results } = await harness.service.queryConversationCommandsV4({
        ...harness.workspace, commands,
      });
      return results.map(({ result }) => result);
    };
    expect(await receipts()).toEqual([renameA, "unknown"]);

    const renameB = await rename(second, commandId, "讨论乙");
    expect(renameB.status).toBe("accepted");
    expect(renameB.revisionAtDecision).not.toBe(renameA.revisionAtDecision);
    harness.reopen();
    expect(await receipts()).toEqual([renameA, renameB]);
    expect(await rename(first, commandId, "讨论甲")).toEqual(renameA);
    expect(await rename(second, commandId, "讨论乙")).toEqual(renameB);

    const { frames, disposable } = collectFrames();
    try {
      const a = await subscribe(first);
      const b = await subscribe(second);
      expect(framesForSubscription(frames, a.ack.subscriptionId)[0]?.payload).toMatchObject({
        kind: "snapshot", snapshot: { sessionId: first, meta: { title: "讨论甲" } },
      });
      expect(framesForSubscription(frames, b.ack.subscriptionId)[0]?.payload).toMatchObject({
        kind: "snapshot", snapshot: { sessionId: second, meta: { title: "讨论乙" } },
      });
    } finally {
      disposable.dispose();
    }
  });
});

describe("model switching", () => {
  it("switchModelConfig commits the new selection with a modelChange marker and rejects stale revisions", async () => {
    const sessionId = await createDraftSession(harness, "sess-model", "cmd-model-1");
    const session = sessionOf(sessionId);
    const revision = session.revision;

    const stale = await harness.send(
      harness.envelope({
        type: "switchModelConfig",
        sessionId,
        commandId: "cmd-model-stale",
        payload: { provider: "new-provider", model: "new-model", thought: "high" },
        baseRevision: revision + 3,
      }),
    );
    expect(stale).toMatchObject({ status: "rejected", reasonCode: "proto.staleRevision" });
    expect(session.config.model).toBe("test-model");

    const ack = await harness.send(
      harness.envelope({
        type: "switchModelConfig",
        sessionId,
        commandId: "cmd-model-switch",
        payload: { provider: "new-provider", model: "new-model", thought: "high" },
        baseRevision: revision,
      }),
    );
    expect(ack.status).toBe("accepted");
    expect(session.config).toMatchObject({
      provider: "new-provider",
      model: "new-model",
      thought: "high",
    });
    expect(session.explicitModelSelection).toBe(true);
    const marker = session.rows.at(-1);
    expect(marker).toMatchObject({
      kind: "timelineMarker",
      marker: {
        type: "modelChange",
        fromProvider: "test-provider",
        fromModel: "test-model",
        fromThought: "default",
        toProvider: "new-provider",
        toModel: "new-model",
        toThought: "high",
      },
    });
    expect(harness.engine.run).not.toHaveBeenCalled();

    await expect(
      harness.send(
        harness.envelope({
          type: "switchModelConfig",
          sessionId: "sess-model-missing",
          commandId: "cmd-model-missing",
          payload: { provider: "p", model: "m", thought: "high" },
          baseRevision: 0,
        }),
      ),
    ).rejects.toThrow(/会话不存在/);
  });
});

describe("background completion", () => {
  it("updates the existing subagent row and delays completion until background work settles", async () => {
    const sessionId = "sess-background";
    const existingChild = {
      rowId: 2,
      kind: "subagent" as const,
      turnId: "old-turn",
      createdAt: 100,
      createdAtSeq: 1,
      parentToolCallId: "task-1",
      agentId: "child-1",
      subagentType: "task",
      taskText: "后台任务",
      summaryText: "",
      status: "unknown" as const,
    };
    const session = makeSession(harness.workspace, {
      sessionId,
      chatDirectory: harness.root,
      phase: "completedSuccess",
      rows: [userRow(1, "旧消息"), existingChild],
      seq: 2,
      revision: 1,
    });
    harness.runtime.sessions.set(sessionId, session);
    let captured: OmpTurn | undefined;
    harness.engine.run.mockImplementationOnce(async (turn) => {
      captured = turn;
      turn.onInputDelivered?.();
      return "回复完成";
    });
    const background = (
      harness.service as unknown as {
        production: { engine: { hasBackgroundWork: ReturnType<typeof vi.fn> } };
      }
    ).production.engine.hasBackgroundWork;
    background.mockReturnValue(true);
    const changes: Array<{ completedSessionId: string } | undefined> = [];
    const listener = harness.service.onDynamicFreeDiscussionChanged()((change) =>
      changes.push(change ?? undefined),
    );
    try {
      const ack = await harness.send(
        harness.envelope({
          type: "sendText",
          sessionId,
          commandId: "cmd-background",
          payload: { text: "继续" },
        }),
      );
      expect(ack.status).toBe("accepted");
      await vi.waitFor(() => expect(session.activeTurn).toBeNull());
      expect(changes).toContainEqual(undefined);
      expect(changes.some((change) => change !== undefined)).toBe(false);
      expect(captured).toBeDefined();
      captured!.onSubagent?.({
        parentToolCallId: "task-1",
        id: "child-1",
        agent: "task",
        status: "completed",
      });
      expect(
        session.rows.find((row) => row.kind === "subagent" && row.agentId === "child-1"),
      ).toMatchObject({ status: "success", endedAt: expect.any(Number) });

      background.mockReturnValue(false);
      captured!.onChatWorkChanged?.();
      await vi.waitFor(() =>
        expect(changes).toContainEqual({ completedSessionId: sessionId }),
      );
    } finally {
      listener.dispose();
    }
  });
});

describe("recent sessions and snapshot tail", () => {
  it("lists sessions with real user input as not-running recent entries", async () => {
    const sessionId = await createDraftSession(harness, "sess-recent", "cmd-recent-1");
    expect(await harness.service.listRecentChatSessions?.()).toEqual([]);

    const session = sessionOf(sessionId);
    session.meta = { title: "最近会话", titleSource: "generated" };
    session.rows.push(userRow(1, "第一句"));
    const recent = await harness.service.listRecentChatSessions?.();
    expect(recent).toHaveLength(1);
    expect(recent?.[0]?.sessions).toMatchObject([{ sessionId, title: "最近会话", running: false }]);
  });

  it("initial snapshot carries only the last 60 rows with the full total", async () => {
    const sessionId = await createDraftSession(harness, "sess-tail", "cmd-tail-1");
    const session = sessionOf(sessionId);
    for (let rowId = 1; rowId <= 70; rowId += 1) session.rows.push(userRow(rowId, `第${rowId}行`));
    const { frames, disposable } = collectFrames();
    await subscribe(sessionId);
    disposable.dispose();
    const logical = logicalFrames(frames);
    const payload = logical[0]?.payload;
    if (payload?.kind !== "snapshot") throw new Error("expected snapshot");
    expect(payload.snapshot.rows.totalCount).toBe(70);
    expect(payload.snapshot.rows.window).toHaveLength(60);
    expect(payload.snapshot.rows.window[0]?.rowId).toBe(11);
    expect(payload.snapshot.rows.firstRowId).toBe(1);
  });
});

describe("command catalog", () => {
  it("lists no slash commands in a workspace or discussion without skills", async () => {
    const sessionId = await createDraftSession(harness, "sess-catalog", "cmd-cat-1");
    const skillCalls = harness.engine.skills.mock.calls.length;
    const sessionCatalog = await harness.service.getConversationCommandCatalog({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      sessionId,
    });
    expect(sessionCatalog.commands).toEqual([]);
    expect(harness.engine.skills.mock.calls.length).toBe(skillCalls);

    const workspaceCatalog = await harness.service.getConversationCommandCatalog({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
    });
    expect(workspaceCatalog.commands.map((command) => command.name)).toEqual([]);

    await expect(
      harness.service.getConversationCommandCatalog({
        workspacePath: harness.workspace.workspacePath,
        workspaceIdentity: harness.workspace.workspaceIdentity,
        sessionId: "sess-missing",
      }),
    ).rejects.toThrow(/会话不存在/);
  });
});

describe("aireq-mode command set", () => {
  it("renameSession remains a first-class aireq command without enabling deleteSession", async () => {
    const aireq = createHarness("aireq");
    try {
      const session = makeSession(aireq.workspace, { sessionId: "sess-aireq-rename" });
      aireq.runtime.sessions.set(session.sessionId, session);
      const ack = await aireq.send(
        aireq.envelope({
          type: "renameSession",
          sessionId: session.sessionId,
          commandId: "cmd-ar-1",
          payload: { title: "AIReq 改名" },
        }),
      );
      expect(ack.status).toBe("accepted");
      expect(session.meta).toEqual({ title: "AIReq 改名", titleSource: "custom" });

      const del = await aireq.send(
        aireq.envelope({
          type: "deleteSession",
          sessionId: session.sessionId,
          commandId: "cmd-ar-2",
          payload: {},
        }),
      );
      expect(del).toMatchObject({
        status: "rejected",
        reasonCode: "fault.command.capabilityUnsupported",
      });
    } finally {
      aireq.cleanup();
    }
  });
});

describe("aireq-mode queue guards (business harness)", () => {
  it("busy aireq submissions without streamingBehavior are rejected, and an over-budget queue is refused", async () => {
    const aireq = createHarness("aireq");
    try {
      const session = makeSession(aireq.workspace, { sessionId: "sess-aireq-q" });
      aireq.runtime.sessions.set(session.sessionId, session);
      session.activeTurn = makeActiveTurn("turn-aireq-1");

      const noBehavior = await aireq.send(
        aireq.envelope({
          type: "sendText",
          sessionId: session.sessionId,
          commandId: "cmd-aq-1",
          payload: { text: "没有行为选择" },
        }),
      );
      expect(noBehavior).toMatchObject({
        status: "rejected",
        reasonCode: "guard.command.streamingBehaviorRequired",
      });
      expect(session.queuedInputs).toEqual([]);

      // Already-returned drafts count towards the pending-input budget.
      session.returnedInputs = new Map([
        [
          aireq.actor(),
          [{ sourceCommandId: "cmd-big", text: "x".repeat(9 * 1024 * 1024), attachments: [] }],
        ],
      ]);
      const full = await aireq.send(
        aireq.envelope({
          type: "sendText",
          sessionId: session.sessionId,
          commandId: "cmd-aq-2",
          payload: { text: "挤不进去", streamingBehavior: "followUp" },
        }),
      );
      expect(full).toMatchObject({ status: "rejected", reasonCode: "guard.chat.queueFull" });
      expect(session.queuedInputs).toEqual([]);
      expect(aireq.engine.run).not.toHaveBeenCalled();
    } finally {
      aireq.cleanup();
    }
  });
});
