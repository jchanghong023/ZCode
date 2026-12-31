import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import type {
  AIReqNativeBridge,
  AIReqNativeReviewWork,
  BusinessOmpReview,
} from "../../../packages/server/src/aireq/contract.js";
import type { BusinessOmpTurn } from "../../../packages/server/src/aireq/workflow-state.js";
import type { SessionRecord } from "../../../packages/server/src/native/runtime.js";
import {
  createHarness,
  logicalFrames,
  makeSession,
  sha256Ref,
  type Envelope,
  type Harness,
} from "../server-native/helpers.js";

let harness: Harness;
let session: SessionRecord;
const sessionId = "discussion-queue";

beforeEach(() => {
  harness = createHarness("aireq");
  session = makeSession(harness.workspace, { sessionId });
  harness.runtime.sessions.set(sessionId, session);
});

afterEach(() => {
  harness.cleanup();
});

function send(type: Envelope["type"], commandId: string, payload: unknown) {
  return harness.send(harness.envelope({ type, sessionId, commandId, payload }));
}

function holdTurnPreparation() {
  const gate = Promise.withResolvers<BusinessOmpTurn>();
  const entered = Promise.withResolvers<void>();
  // Only the business preparation port is replaced; the SDK must never be reached.
  const ports = harness.service as unknown as {
    business: Pick<AIReqNativeBridge, "prepareOmpTurn">;
  };
  ports.business.prepareOmpTurn = () => {
    entered.resolve();
    return gate.promise;
  };
  return { gate, entered: entered.promise };
}

function review(id: string, title: string) {
  const gate = Promise.withResolvers<BusinessOmpReview>();
  const entered = Promise.withResolvers<AbortSignal | undefined>();
  const prepareOmp = vi.fn((signal?: AbortSignal) => {
    entered.resolve(signal);
    return gate.promise;
  });
  const settle = vi.fn<AIReqNativeReviewWork["settle"]>((_status, report) => report);
  const work: AIReqNativeReviewWork = {
    sessionId,
    workspace: harness.workspace,
    id,
    title,
    version: 3,
    clientId: "client-1",
    prepareOmp,
    settle,
  };
  return { work, gate, entered: entered.promise, prepareOmp, settle };
}

function activeTurn() {
  if (!session.activeTurn) throw new Error("expected active turn");
  return session.activeTurn;
}

function watchConversation() {
  const frames: ConversationTopicWireCandidate[] = [];
  const listener = harness.service.onDynamicConversationFrame(harness.workspace)((wire) =>
    frames.push(wire),
  );
  return { frames, listener };
}

it("does not stop before the receipt commits; a retry stops once and returns drafts only to their senders", async () => {
  const preparation = holdTurnPreparation();
  expect(await send("sendText", "main", { text: "准备中的任务" })).toMatchObject({
    status: "accepted",
    result: { delivery: "startNow" },
  });
  await preparation.entered;
  const owner = activeTurn();
  const expectedForegroundExecutionId = owner.work.foregroundExecutionId;
  const onAbort = vi.fn();
  owner.controller.signal.addEventListener("abort", onAbort);
  const { frames, listener } = watchConversation();

  try {
    harness.setActor("sender-guide");
    const guideSubscription = await harness.service.subscribeConversationV4({
      ...harness.workspace,
      sessionId,
    });
    await expect(
      send("sendText", "guide", { text: "引导草稿", streamingBehavior: "steer" }),
    ).resolves.toMatchObject({ status: "accepted", result: { delivery: "guide" } });

    harness.setActor("sender-followup");
    const followupSubscription = await harness.service.subscribeConversationV4({
      ...harness.workspace,
      sessionId,
    });
    const bytes = Buffer.from("评审资料");
    const upload = { ...harness.workspace, sessionId, uploadId: "queued-note" };
    const meta = { fileName: "note.txt", mime: "text/plain" };
    await harness.service.attachmentBeginV4({
      ...upload,
      ...meta,
      checksum: sha256Ref(bytes),
      totalChunks: 1,
      totalBytes: bytes.length,
    });
    await harness.service.attachmentChunkV4({
      ...upload,
      chunkIndex: 0,
      dataBase64: bytes.toString("base64"),
    });
    const { ref } = await harness.service.attachmentCommitV4(upload);
    const attachment = { ...meta, ref, bytes: bytes.length };
    const conversationQuotes = [{ text: "引用正文" }];
    await expect(
      send("sendText", "followup", {
        text: "随后处理附件",
        attachments: [attachment],
        conversationQuotes,
        streamingBehavior: "followUp",
      }),
    ).resolves.toMatchObject({ status: "accepted", result: { delivery: "queue" } });

    const originalSet = harness.store.set.bind(harness.store);
    const write = vi.spyOn(harness.store, "set").mockImplementation((key, value) => {
      if (key.startsWith("native:team:receipt:")) throw new Error("receipt write failed");
      return originalSet(key, value);
    });
    const stop = harness.envelope({
      type: "stop",
      sessionId,
      commandId: "stop-and-retry",
      payload: { expectedForegroundExecutionId },
    });
    try {
      await expect(harness.send(stop)).rejects.toThrow("receipt write failed");
    } finally {
      write.mockRestore();
    }
    expect(owner.controller.signal.aborted).toBe(false);
    expect(session.queuedInputs.map(({ item }) => item.sourceCommandId)).toEqual([
      "guide",
      "followup",
    ]);

    const accepted = await harness.send(stop);
    expect(accepted.status).toBe("accepted");
    await expect(harness.send(stop)).resolves.toEqual(accepted);
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(activeTurn()).toBe(owner);
    const latestControl = logicalFrames(frames)
      .flatMap(({ payload }) => (payload.kind === "deltas" ? payload.deltas : []))
      .flatMap((delta) =>
        delta.op === "state.updated" && delta.patch.control ? [delta.patch.control] : [],
      )
      .at(-1);
    expect(latestControl).toMatchObject({ stopState: "stopping", canStop: false });

    preparation.gate.reject(owner.controller.signal.reason);
    await vi.waitFor(() => expect(session.activeTurn).toBeNull());
    expect(session.phase).toBe("completedInterrupted");
    expect(session.lastError).toBeUndefined();
    expect(session.queuedInputs).toEqual([]);
    const returnedTo = (subscriptionId: string) =>
      logicalFrames(frames)
        .filter((frame) => frame.subscriptionId === subscriptionId)
        .flatMap(({ payload }) => (payload.kind === "deltas" ? payload.deltas : []))
        .flatMap((delta) =>
          delta.op === "state.updated" ? (delta.patch.queue?.returnedInputs ?? []) : [],
        );
    expect(returnedTo(guideSubscription.ack.subscriptionId)).toEqual([
      { sourceCommandId: "guide", text: "引导草稿", attachments: [] },
    ]);
    expect(returnedTo(followupSubscription.ack.subscriptionId)).toEqual([
      { sourceCommandId: "followup", text: "随后处理附件", attachments: [attachment], conversationQuotes },
    ]);
    expect(session.rows.some((row) => row.kind === "userInput")).toBe(false);
    expect(session.returnedInputs?.get("actor-1")).toEqual([
      { sourceCommandId: "main", text: "准备中的任务", attachments: [] },
    ]);
    expect(harness.engine.run).not.toHaveBeenCalled();
  } finally {
    listener.dispose();
  }
});

it("cancels both a preparing review and an unopened queued review without returning their system text as drafts", async () => {
  const first = review("review-current", "需求评审");
  const later = review("review-later", "方案审查");
  harness.service.enqueueDocumentReview(first.work);
  const signal = await first.entered;
  const { foregroundExecutionId } = activeTurn().work;
  harness.service.enqueueDocumentReview(later.work);
  await expect(
    send("sendText", "review-follow", { text: "补充问题", streamingBehavior: "followUp" }),
  ).resolves.toMatchObject({ status: "accepted", result: { delivery: "queue" } });

  await expect(
    send("stop", "stop-review", { expectedForegroundExecutionId: foregroundExecutionId }),
  ).resolves.toMatchObject({ status: "accepted" });
  expect(signal?.aborted).toBe(true);
  first.gate.resolve({ cwd: harness.root, prompt: "", instructions: "" });
  await vi.waitFor(() => expect(session.activeTurn).toBeNull());

  expect(first.settle).toHaveBeenCalledExactlyOnceWith("failed", "需求评审已停止。");
  expect(later.prepareOmp).not.toHaveBeenCalled();
  expect(later.settle).toHaveBeenCalledExactlyOnceWith(
    "failed",
    "方案审查尚未开始，已随会话中断取消。",
  );
  expect(session.rows.find((row) => row.kind === "turnHeader")).toMatchObject({
    sourceCommandId: "review-current",
    state: "completedInterrupted",
  });
  expect(session.returnedInputs?.get(harness.actor())).toEqual([
    {
      sourceCommandId: "review-follow",
      text: "补充问题",
      attachments: [],
      conversationQuotes: undefined,
    },
  ]);
  expect(harness.engine.run).not.toHaveBeenCalled();
});

it("projects preflight failure, returns pending inputs, and rejects the old stop target after a new turn is admitted", async () => {
  const preparation = holdTurnPreparation();
  await expect(send("sendText", "first", { text: "第一次尝试" })).resolves.toMatchObject({
    status: "accepted",
  });
  await preparation.entered;
  const staleExecution = activeTurn().work.foregroundExecutionId;
  await expect(
    send("sendText", "after-first", { text: "排队补充", streamingBehavior: "followUp" }),
  ).resolves.toMatchObject({ status: "accepted" });
  preparation.gate.reject(new Error("private preparation details"));
  await vi.waitFor(() => expect(session.activeTurn).toBeNull());

  expect(session.phase).toBe("error");
  expect(session.lastError).toMatchObject({ code: "fault.omp.executionFailed", recoverable: true });
  expect(session.lastError?.message).not.toContain("private preparation details");
  expect(session.rows.find((row) => row.kind === "turnHeader")).toMatchObject({
    state: "failed",
    sourceCommandId: "first",
  });
  expect(session.returnedInputs?.get(harness.actor())?.map((input) => input.text)).toEqual([
    "第一次尝试",
    "排队补充",
  ]);

  const retry = holdTurnPreparation();
  await expect(send("sendText", "retry", { text: "重新尝试" })).resolves.toMatchObject({
    status: "accepted",
    result: { delivery: "startNow" },
  });
  await retry.entered;
  const current = activeTurn();
  await expect(
    send("stop", "stop-stale", { expectedForegroundExecutionId: staleExecution }),
  ).resolves.toMatchObject({ status: "rejected", reasonCode: "guard.stop.foregroundChanged" });
  expect(current.controller.signal.aborted).toBe(false);
  expect(session.lastError).toBeUndefined();
  await send("stop", "stop-current", {
    expectedForegroundExecutionId: current.work.foregroundExecutionId,
  });
  retry.gate.reject(current.controller.signal.reason);
  await vi.waitFor(() => expect(session.activeTurn).toBeNull());
  expect(harness.engine.run).not.toHaveBeenCalled();
});

it("records only a confirmed pre-admission refusal, not a failed dependency", async () => {
  const { business } = harness.service as unknown as { business: AIReqNativeBridge };
  business.prepareNativeInput = () => {
    throw Object.assign(new Error("当前方案没有定版依据。"), {
      code: "BUSINESS_RULE_VIOLATION", publicMessage: true,
    });
  };
  const refused = await send("sendText", "basis", { text: "生成方案" });
  expect(refused).toMatchObject({ status: "rejected", message: "当前方案没有定版依据。" });
  business.prepareNativeInput = () => { throw new Error("storage unavailable"); };
  await expect(send("sendText", "basis", { text: "生成方案" })).resolves.toEqual(refused);
  await expect(send("sendText", "uncertain", { text: "生成方案" })).rejects.toThrow("storage unavailable");
  const query = await harness.service.queryConversationCommandsV4({
    ...harness.workspace,
    commands: ["basis", "uncertain"].map((commandId) => ({ sessionId, commandId })),
  });
  expect(query.results.map(({ result }) => result)).toEqual([refused, "unknown"]);
  expect(session.rows).toEqual([]);
});

it("accepts a quote alone and returns it if stopped before delivery", async () => {
  const preparation = holdTurnPreparation();
  const conversationQuotes = [{ text: "引用正文" }];
  await expect(send("sendText", "quote", { text: "", conversationQuotes })).resolves.toMatchObject({
    status: "accepted",
  });
  await preparation.entered;
  const owner = activeTurn();
  await send("stop", "stop-quote", { expectedForegroundExecutionId: owner.work.foregroundExecutionId });
  preparation.gate.reject(owner.controller.signal.reason);
  await vi.waitFor(() => expect(session.activeTurn).toBeNull());
  expect(session.returnedInputs?.get(harness.actor())).toEqual([
    { sourceCommandId: "quote", text: "", attachments: [], conversationQuotes },
  ]);
});

it("distinguishes an unconfigured model from an inaccessible workspace", async () => {
  const { business } = harness.service as unknown as { business: AIReqNativeBridge };
  business.getDiscussionWorkspace = () => ({
    path: harness.workspace.workspacePath,
    identity: harness.workspace.workspaceIdentity,
    directory: harness.root,
  });
  const target = { ...harness.workspace, sessionId: "unbound" };
  await expect(harness.service.subscribeConversationV4(target)).rejects.toThrow(/默认模型不可用.*重试/);
  await expect(harness.service.subscribeConversationV4({ ...target, workspaceIdentity: "other" }))
    .rejects.toThrow(/会话不存在/);
});

it("counts an admitted review while a model write blocks its start", async () => {
  const { business, production } = harness.service as unknown as {
    business: AIReqNativeBridge;
    production: { engine: { models: { refreshSessionModelCatalogue(): Promise<boolean> } } };
  };
  business.getDiscussionWorkspace = () => ({
    path: harness.workspace.workspacePath,
    identity: harness.workspace.workspaceIdentity,
    directory: harness.root,
  });
  const gate = Promise.withResolvers<boolean>();
  const entered = Promise.withResolvers<void>();
  production.engine.models.refreshSessionModelCatalogue = () => {
    entered.resolve();
    return gate.promise;
  };
  const switching = harness.send(harness.envelope({
    type: "switchModelConfig", sessionId, commandId: "change-model",
    payload: { provider: "new-provider", model: "new-model", thought: "high" },
    baseRevision: session.revision,
  }));
  await entered.promise;
  const pending = review("blocked-review", "评审");
  harness.service.enqueueDocumentReview(pending.work);
  expect([...harness.service.activeTaskKeys()]).toHaveLength(1);
  expect(pending.prepareOmp).not.toHaveBeenCalled();
  gate.resolve(false);
  await switching;
  await pending.entered;
  pending.gate.reject(new Error("review unavailable"));
  await vi.waitFor(() => expect([...harness.service.activeTaskKeys()]).toEqual([]));
  expect(pending.settle).toHaveBeenCalledWith("failed", expect.any(String));
});

it("settles a review preflight error and projects the report returned by the workflow", async () => {
  const work = review("review-unavailable", "方案审查");
  work.settle.mockReturnValueOnce("方案审查失败：请重新生成材料。");
  harness.service.enqueueDocumentReview(work.work);
  await work.entered;
  work.gate.reject(Object.assign(new Error("评审材料已变化"), { publicMessage: true }));
  await vi.waitFor(() => expect(session.activeTurn).toBeNull());
  expect(work.settle).toHaveBeenCalledExactlyOnceWith("failed", "评审材料已变化");
  expect(session.lastError?.message).toBe("方案审查失败：请重新生成材料。");
  expect(session.rows.find((row) => row.kind === "assistantText")).toMatchObject({
    state: "failed",
    text: "方案审查失败：请重新生成材料。",
  });
  expect(session.returnedInputs).toBeUndefined();
  expect(harness.engine.run).not.toHaveBeenCalled();
});
