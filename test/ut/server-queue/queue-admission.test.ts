// 队列入队守卫与退回草稿确认：复用 server-native helpers，不重复其基础入队用例。
import { onTestFinished, afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import type { AIReqNativeReviewWork } from "../../../packages/server/src/aireq/contract.js";
import {
  createDraftSession,
  createHarness,
  logicalFrames,
  makeActiveTurn,
  makeSession,
  userRow,
  type Harness,
} from "../server-native/helpers.js";

let harness: Harness;

beforeEach(() => {
  harness = createHarness("chat");
});

afterEach(() => {
  harness.cleanup();
});

function sessionOf(sessionId: string) {
  const session = harness.runtime.sessions.get(sessionId);
  if (!session) throw new Error(`missing session ${sessionId}`);
  return session;
}

function sendText(sessionId: string, commandId: string, payload: unknown) {
  return harness.send(harness.envelope({ type: "sendText", sessionId, commandId, payload }));
}

async function subscribe(sessionId: string) {
  return harness.service.subscribeConversationV4({
    workspacePath: harness.workspace.workspacePath,
    workspaceIdentity: harness.workspace.workspaceIdentity,
    sessionId,
  });
}

function collectFrames() {
  const frames: ConversationTopicWireCandidate[] = [];
  const disposable = harness.service.onDynamicConversationFrame({
    workspacePath: harness.workspace.workspacePath,
    workspaceIdentity: harness.workspace.workspaceIdentity,
  })((frame) => frames.push(frame));
  return { frames, disposable };
}

describe("sendText guards before queue admission", () => {
  it("rejects empty text, unknown slash commands and unknown skills without queueing", async () => {
    const sessionId = await createDraftSession(harness, "sess-guard", "cmd-guard-1");
    const session = sessionOf(sessionId);
    session.activeTurn = makeActiveTurn("turn-guard");

    const empty = await sendText(sessionId, "cmd-guard-empty", { text: "  \n " });
    expect(empty).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.emptyInput",
    });

    const unsupported = ["/frobnicate 做点什么", "/session info", "/rename 新标题", "/team"];
    for (const [index, text] of unsupported.entries()) {
      const unknownSlash = await sendText(sessionId, `cmd-guard-slash-${index}`, {
        text,
        streamingBehavior: "followUp",
      });
      expect(unknownSlash).toMatchObject({
        status: "rejected",
        reasonCode: "fault.command.unsupportedSlashCommand",
        message: "当前服务不支持此命令。",
      });
    }

    const unknownSkill = await sendText(sessionId, "cmd-guard-skill", {
      text: "/skill:missing 发布",
      streamingBehavior: "steer",
    });
    expect(unknownSkill).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.unsupportedSlashCommand",
      message: "此会话未启用该技能。",
    });

    expect(session.queuedInputs).toEqual([]);
    expect(session.nextAdmissionSeq).toBe(1);
    expect(harness.engine.run).not.toHaveBeenCalled();
  });

  it("admissions with the matching foreground id, rejects idle expected ids, and aborted wins over stale", async () => {
    const sessionId = await createDraftSession(harness, "sess-expect", "cmd-expect-1");
    const session = sessionOf(sessionId);

    const idleExpected = await sendText(sessionId, "cmd-expect-idle", {
      text: "空闲时带执行 id",
      streamingBehavior: "followUp",
      expectedForegroundExecutionId: "turn-gone",
    });
    expect(idleExpected).toMatchObject({
      status: "rejected",
      reasonCode: "guard.chat.executionChanged",
    });
    expect(session.queuedInputs).toEqual([]);

    const active = makeActiveTurn("turn-expect");
    session.activeTurn = active;
    const matched = await sendText(sessionId, "cmd-expect-ok", {
      text: "命中当前执行",
      streamingBehavior: "followUp",
      expectedForegroundExecutionId: "turn-expect",
    });
    expect(matched).toMatchObject({
      status: "accepted",
      result: { type: "inputAccepted", delivery: "queue" },
    });

    active.controller.abort();
    const abortedStale = await sendText(sessionId, "cmd-expect-aborted", {
      text: "停止中的过期提交",
      streamingBehavior: "followUp",
      expectedForegroundExecutionId: "turn-other",
    });
    // aborted 检查在 executionChanged 之前：停止中优先报 busy。
    expect(abortedStale).toMatchObject({
      status: "rejected",
      reasonCode: "guard.session.busy",
    });
    expect(session.queuedInputs.map((queued) => queued.item.text)).toEqual(["命中当前执行"]);
  });
});

describe("queue item projection", () => {
  it("projects admission order, delivery, steer state, frozen model selection and skill context", async () => {
    const sessionId = await createDraftSession(harness, "sess-proj", "cmd-proj-1");
    const session = sessionOf(sessionId);
    session.config.modelSelection = {
      providerId: "prov-a",
      modelId: "model-a",
      options: { reasoningLevel: "high" },
    };
    session.skills = [
      {
        id: "skill-deploy",
        name: "deploy",
        description: "部署",
        body: "执行部署说明",
        path: "/skills/deploy/SKILL.md",
        scope: "user",
        enabled: true,
      },
    ];
    session.activeTurn = makeActiveTurn("turn-proj");

    await sendText(sessionId, "cmd-proj-1", {
      text: "/skill:deploy 发布 v2",
      streamingBehavior: "steer",
    });
    await sendText(sessionId, "cmd-proj-2", {
      text: "随后处理",
      streamingBehavior: "followUp",
    });

    const [guide, followUp] = session.queuedInputs;
    expect(guide?.item).toMatchObject({
      kind: "sendText",
      sourceCommandId: "cmd-proj-1",
      clientId: "client-1",
      delivery: { requested: "guide", admitted: "guide" },
      order: { admissionSeq: 1, queuePosition: 0 },
      steer: { state: "steering" },
      dispatch: { state: "queued" },
      modelSelection: { providerId: "prov-a", modelId: "model-a" },
    });
    expect(guide?.item.queueItemId).toMatch(/^input_/);
    expect(guide?.context).toMatchObject({ args: "发布 v2", skill: { name: "deploy" } });
    expect(followUp?.item).toMatchObject({
      sourceCommandId: "cmd-proj-2",
      delivery: { requested: "queue", admitted: "queue" },
      order: { admissionSeq: 2, queuePosition: 1 },
      steer: { state: "notRequested" },
    });
    expect(followUp?.context).toBeUndefined();
    expect(session.nextAdmissionSeq).toBe(3);

    const { frames, disposable } = collectFrames();
    const sub = await subscribe(sessionId);
    disposable.dispose();
    const snapshot = logicalFrames(frames).find(
      (frame) => frame.subscriptionId === sub.ack.subscriptionId,
    )?.payload;
    if (snapshot?.kind !== "snapshot") throw new Error("expected snapshot");
    expect(snapshot.snapshot.queue.items.map((item) => item.sourceCommandId)).toEqual([
      "cmd-proj-1",
      "cmd-proj-2",
    ]);
    expect(snapshot.snapshot.queue.items.map((item) => item.order.queuePosition)).toEqual([0, 1]);
    expect(snapshot.snapshot.queue.autoDrain).toBe(true);
  });
});

describe("pending-input budget accounting", () => {
  it("counts the largest per-actor returned draft (not the sum) plus freshly queued items", async () => {
    const aireq = createHarness("aireq");
    try {
      const session = makeSession(aireq.workspace, { sessionId: "sess-budget" });
      aireq.runtime.sessions.set(session.sessionId, session);
      session.activeTurn = makeActiveTurn("turn-budget");

      const fiveMiB = "x".repeat(5 * 1024 * 1024);
      session.returnedInputs = new Map([
        ["actor-a", [{ sourceCommandId: "cmd-big-a", text: fiveMiB, attachments: [] }]],
        ["actor-b", [{ sourceCommandId: "cmd-big-b", text: fiveMiB, attachments: [] }]],
      ]);

      // 单订阅仅附带一人的草稿；两份草稿不应叠加计入该投影。
      const queuedText = "y".repeat(2 * 1024 * 1024);
      const accepted = await aireq.send(
        aireq.envelope({
          type: "sendText",
          sessionId: session.sessionId,
          commandId: "cmd-budget-ok",
          payload: { text: queuedText, streamingBehavior: "followUp" },
        }),
      );
      expect(accepted).toMatchObject({
        status: "accepted",
        result: { type: "inputAccepted", delivery: "queue" },
      });
      expect(session.queuedInputs).toHaveLength(1);

      // 如果漏计既有排队项，第二条消息仍可进入。
      const seqBefore = session.nextAdmissionSeq;
      const rejected = await aireq.send(
        aireq.envelope({
          type: "sendText",
          sessionId: session.sessionId,
          commandId: "cmd-budget-full",
          payload: { text: queuedText, streamingBehavior: "followUp" },
        }),
      );
      expect(rejected).toMatchObject({ status: "rejected", reasonCode: "guard.chat.queueFull" });
      expect(session.queuedInputs).toHaveLength(1);
      expect(session.nextAdmissionSeq).toBe(seqBefore);
      expect(aireq.engine.run).not.toHaveBeenCalled();
    } finally {
      aireq.cleanup();
    }
  });

  it("queues ordinary aireq chat during a review turn, keeping explicit steer as a guide", async () => {
    const aireq = createHarness("aireq");
    try {
      const session = makeSession(aireq.workspace, { sessionId: "sess-review-queue" });
      aireq.runtime.sessions.set(session.sessionId, session);
      session.activeTurn = { ...makeActiveTurn("turn-review"), documentReview: true };
      const send = (commandId: string, payload: unknown) =>
        aireq.send(
          aireq.envelope({
            type: "sendText",
            sessionId: session.sessionId,
            commandId,
            payload,
          }),
        );
      await expect(send("cmd-review-plain", { text: "评审期间普通聊天" })).resolves.toMatchObject({
        status: "accepted",
        result: { type: "inputAccepted", delivery: "queue" },
      });
      await expect(
        send("cmd-review-steer", { text: "显式引导", streamingBehavior: "steer" }),
      ).resolves.toMatchObject({
        status: "accepted",
        result: { type: "inputAccepted", delivery: "guide" },
      });
      expect(session.queuedInputs.map(({ item }) => item.delivery.admitted)).toEqual([
        "queue",
        "guide",
      ]);
    } finally {
      aireq.cleanup();
    }
  });

  it("enqueueDocumentReview over budget throws and queues nothing", async () => {
    const sessionId = await createDraftSession(harness, "sess-review-budget", "cmd-rvb-1");
    const session = sessionOf(sessionId);
    session.activeTurn = makeActiveTurn("turn-rvb");
    session.returnedInputs = new Map([
      [
        harness.actor(),
        [{ sourceCommandId: "cmd-rvb-big", text: "z".repeat(9 * 1024 * 1024), attachments: [] }],
      ],
    ]);
    const work: AIReqNativeReviewWork = {
      sessionId,
      workspace: harness.workspace,
      id: "review-budget-1",
      clientId: "client-1",
      title: "需求评审",
      version: 1,
      prepareOmp: vi.fn(async () => ({ cwd: harness.root, prompt: "p", instructions: "i" })),
      settle: vi.fn((_status, report) => report),
    };
    expect(() => harness.service.enqueueDocumentReview(work)).toThrow(/待发送的消息过多/);
    expect(session.queuedInputs).toEqual([]);
    expect(harness.engine.run).not.toHaveBeenCalled();
  });
});

it("preserves a returned draft when acknowledging it cannot commit, then accepts the same acknowledgement on retry", async () => {
  const sessionId = await createDraftSession(harness);
  sessionOf(sessionId).activeTurn = makeActiveTurn();
  const draft = { sourceCommandId: "draft-to-keep", text: "掉线前排队的正文", attachments: [] };
  await expect(
    sendText(sessionId, draft.sourceCommandId, { text: draft.text, streamingBehavior: "followUp" }),
  ).resolves.toMatchObject({ status: "accepted", result: { delivery: "queue" } });
  harness.reopen();

  async function snapshot() {
    const feed = collectFrames();
    try {
      const { ack } = await subscribe(sessionId);
      const frame = logicalFrames(feed.frames).find(({ subscriptionId }) => subscriptionId === ack.subscriptionId);
      await harness.service.unsubscribeConversationV4({
        ...harness.workspace,
        subscriptionId: ack.subscriptionId,
      });
      if (frame?.payload.kind !== "snapshot") throw new Error("missing snapshot");
      return frame.payload.snapshot;
    } finally {
      feed.disposable.dispose();
    }
  }

  const confirmation = harness.envelope({
    type: "acknowledgeReturnedInputs",
    sessionId,
    commandId: "confirm-returned",
    payload: { commandIds: [draft.sourceCommandId] },
  });
  const query = () => harness.service.queryConversationCommandsV4({
    ...harness.workspace,
    commands: [{ sessionId, commandId: confirmation.commandId }],
  });
  expect((await snapshot()).queue.returnedInputs).toEqual([draft]);
  const feed = collectFrames();
  const { ack: subscription } = await subscribe(sessionId);
  feed.frames.length = 0;
  const write = harness.store.set.bind(harness.store);
  const failing = vi.spyOn(harness.store, "set").mockImplementation((key, value) => {
    if (key.startsWith("native:discussion:receipt:")) throw new Error("receipt write failed");
    return write(key, value);
  });
  try {
    await expect(harness.send(confirmation)).rejects.toThrow("receipt write failed");
    expect(feed.frames).toEqual([]);
  } finally {
    failing.mockRestore();
    feed.disposable.dispose();
    await harness.service.unsubscribeConversationV4({ ...harness.workspace, subscriptionId: subscription.subscriptionId });
  }

  expect((await snapshot()).queue.returnedInputs).toEqual([draft]);
  expect((await query()).results[0]?.result).toBe("unknown");
  const accepted = await harness.send(confirmation);
  expect(accepted.status).toBe("accepted");
  harness.reopen();
  expect((await snapshot()).queue.returnedInputs ?? []).toEqual([]);
  expect((await query()).results[0]?.result).toEqual(accepted);
});

describe("per-actor returned drafts in frames", () => {
  it("snapshot and queue deltas carry each subscriber only its own returned inputs", async () => {
    const session = makeSession(harness.workspace, {
      chatDirectory: harness.root,
      rows: [userRow(1, "已发布的讨论")],
      phase: "completedSuccess",
    });
    harness.runtime.sessions.set(session.sessionId, session);
    const { sessionId } = session;
    session.returnedInputs = new Map([
      [
        "actor-a",
        [
          { sourceCommandId: "cmd-ret-a1", text: "A 一", attachments: [] },
          { sourceCommandId: "cmd-ret-a2", text: "A 二", attachments: [] },
        ],
      ],
      ["actor-b", [{ sourceCommandId: "cmd-ret-b1", text: "B 一", attachments: [] }]],
    ]);

    harness.setActor("actor-a");
    const feedA = collectFrames();
    onTestFinished(() => feedA.disposable.dispose());
    const subA = await subscribe(sessionId);
    harness.setActor("actor-b");
    const feedB = collectFrames();
    onTestFinished(() => feedB.disposable.dispose());
    const subB = await subscribe(sessionId);

    const snapshotFor = (frames: ConversationTopicWireCandidate[], subscriptionId: string) => {
      const frame = logicalFrames(frames).find(
        (candidate) =>
          candidate.subscriptionId === subscriptionId && candidate.payload.kind === "snapshot",
      );
      if (!frame || frame.payload.kind !== "snapshot") throw new Error("expected snapshot");
      return frame.payload.snapshot;
    };
    const idA = subA.ack.subscriptionId;
    const idB = subB.ack.subscriptionId;
    expect(snapshotFor(feedA.frames, idA).queue.returnedInputs?.map((i) => i.text)).toEqual([
      "A 一",
      "A 二",
    ]);
    expect(snapshotFor(feedB.frames, idB).queue.returnedInputs?.map((i) => i.text)).toEqual(["B 一"]);

    feedA.frames.length = 0;
    feedB.frames.length = 0;
    harness.setActor("actor-a");
    const ack = await harness.send(
      harness.envelope({
        type: "acknowledgeReturnedInputs",
        sessionId,
        commandId: "cmd-frames-ack",
        payload: { commandIds: ["cmd-ret-a1", "cmd-ret-a1"] },
      }),
    );
    expect(ack.status).toBe("accepted");

    const queuePatchFor = (frames: ConversationTopicWireCandidate[], subscriptionId: string) => {
      const patches = logicalFrames(frames).flatMap((frame) =>
        frame.subscriptionId === subscriptionId && frame.payload.kind === "deltas"
          ? frame.payload.deltas.filter(
              (delta) => delta.op === "state.updated" && delta.patch.queue !== undefined,
            )
          : [],
      );
      const patch = patches.at(-1);
      if (!patch || patch.op !== "state.updated") throw new Error("expected queue patch");
      return patch.patch.queue?.returnedInputs;
    };
    expect(queuePatchFor(feedA.frames, idA)?.map((i) => i.sourceCommandId)).toEqual(["cmd-ret-a2"]);
    // B 的订阅收到同一队列补丁，但投影仍是 B 自己的退回草稿。
    expect(queuePatchFor(feedB.frames, idB)?.map((i) => i.sourceCommandId)).toEqual(["cmd-ret-b1"]);
    expect(feedA.frames.map(({ subscriptionId }) => subscriptionId)).not.toContain(idB);
    expect(feedB.frames.map(({ subscriptionId }) => subscriptionId)).not.toContain(idA);
  });
});
