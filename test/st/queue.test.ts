import { expect, it } from "bun:test";
import { connectST, unique, waitUntil, type STClient } from "./client.js";
import { takeRequirement } from "./business.js";
import {
  expectCapabilityRejected,
  expectNativeTurnWork,
  openNative,
  requireAccepted,
  requireRejected,
} from "./native.js";
import { getMaterials, getProposal } from "./proposal-flow.js";

it("rejects an implicit busy send, steers the active turn, and delivers follow-up as its own turn", async () => {
  const c = await connectST();
  let native: Awaited<ReturnType<typeof openNative>> | undefined;
  let peerClient: STClient | undefined;
  let peer: Awaited<ReturnType<typeof openNative>> | undefined;
  try {
    const { remote } = await takeRequirement(c);
    native = await openNative(c, remote);
    peerClient = await connectST(c.identity.employeeId);
    peer = await openNative(peerClient, remote);
    // 预置 IR 可能已有历史；仍精确断言本轮新增行及实时队列帧。
    const previousRowId = (await native.snapshot()).rows.window.at(-1)?.rowId ?? -1;
    const frameStart = native.frames.length;
    const startId = unique("foreground");
    const implicitId = unique("implicit-busy");
    const steerId = unique("steer");
    const followUpId = unique("follow-up");
    const text = "补充需求：验收结果需要可追溯。";
    // One socket sends the initial sequence in order; submit the follow-up from a different actor.
    const [started, implicit, steered] = await Promise.all([
      native.send("sendText", { text: "请梳理验收标准与适用场景。" }, { commandId: startId }),
      native.send("sendText", { text }, { commandId: implicitId }),
      native.send("sendText", { text, streamingBehavior: "steer" }, { commandId: steerId }),
    ]);
    const followed = await peer.send(
      "sendText",
      { text, streamingBehavior: "followUp" },
      { commandId: followUpId },
    );
    requireRejected(implicit);
    for (const [ack, delivery] of [
      [started, "startNow"],
      [steered, "guide"],
      [followed, "queue"],
    ] as const) {
      requireAccepted(ack);
      expect(ack.result).toMatchObject({ type: "inputAccepted", delivery });
    }

    const final = await native.waitIdle();
    expectNativeTurnWork(native, final, startId);
    expectNativeTurnWork(native, final, followUpId);
    expect(final.queue.items).toEqual([]);
    const frames = native.frames.slice(frameStart);
    const deltas = frames.flatMap((frame) =>
      frame.payload.kind === "deltas" ? frame.payload.deltas : [],
    );
    expect(
      deltas.some(
        (delta) =>
          delta.op === "state.updated" && delta.patch.inputRouting?.mode === "streamingChoice",
      ),
    ).toBe(true);
    expect(deltas).toContainEqual(
      expect.objectContaining({
        op: "state.updated",
        patch: expect.objectContaining({
          queue: expect.objectContaining({
            items: expect.arrayContaining([
              expect.objectContaining({ sourceCommandId: steerId, text }),
            ]),
          }),
        }),
      }),
    );
    const delivery = frames.find(
      ({ payload }) =>
        payload.kind === "deltas" &&
        payload.deltas.some(
          (delta) =>
            delta.op === "row.appended" &&
            delta.row.kind === "userInput" &&
            delta.row.sourceCommandId === steerId,
        ),
    )?.payload;
    expect(delivery?.kind === "deltas" ? delivery.deltas : []).toContainEqual(
      expect.objectContaining({
        op: "state.updated",
        patch: expect.objectContaining({
          queue: expect.objectContaining({
            items: expect.not.arrayContaining([
              expect.objectContaining({ sourceCommandId: steerId }),
            ]),
          }),
        }),
      }),
    );

    const newRows = final.rows.window.filter(({ rowId }) => rowId > previousRowId);
    const inputs = newRows.filter((row) => row.kind === "userInput");
    expect(inputs.map((row) => row.sourceCommandId)).toEqual([startId, steerId, followUpId]);
    const [start, steer, followUp] = inputs;
    expect(steer).toMatchObject({ text, turnId: start!.turnId, clientId: c.identity.clientId });
    expect(followUp).toMatchObject({ text, clientId: peerClient.identity.clientId });
    expect(followUp!.turnId).not.toBe(start!.turnId);
    expect(
      newRows.filter((row) => row.kind === "turnHeader").map((row) => row.sourceCommandId),
    ).toEqual([startId, followUpId]);
    const { workspace, sessionId } = native;
    const rejectedKey = { sessionId, commandId: implicitId };
    const steerKey = { sessionId, commandId: steerId };
    const followUpKey = { sessionId, commandId: followUpId };
    const [ownerReceipts, peerReceipts] = await Promise.all([
      c.services.zcodeAgentService.queryConversationCommandsV4({
        ...workspace,
        commands: [rejectedKey, steerKey, followUpKey],
      }),
      peerClient.services.zcodeAgentService.queryConversationCommandsV4({
        ...workspace,
        commands: [followUpKey, steerKey],
      }),
    ]);
    expect(ownerReceipts).toStrictEqual({
      results: [
        { key: rejectedKey, result: implicit },
        { key: steerKey, result: steered },
        { key: followUpKey, result: "unknown" },
      ],
    });
    expect(peerReceipts).toStrictEqual({
      results: [
        { key: followUpKey, result: followed },
        { key: steerKey, result: "unknown" },
      ],
    });
  } finally {
    try {
      await Promise.all([peer?.close(), native?.close()]);
    } finally {
      await Promise.all([peerClient?.close(), c.close()]);
    }
  }
});

it("stops only the expected execution and returns undispatched inputs to their authors", async () => {
  const c = await connectST();
  let native: Awaited<ReturnType<typeof openNative>> | undefined;
  let peerClient: STClient | undefined;
  let peer: Awaited<ReturnType<typeof openNative>> | undefined;
  try {
    const requirement = await takeRequirement(c);
    native = await openNative(c, requirement.remote);
    peerClient = await connectST(c.identity.employeeId);
    peer = await openNative(peerClient, requirement.remote);
    const before = getProposal(requirement.remote, requirement);
    const previousRowId = (await native.snapshot()).rows.window.at(-1)?.rowId ?? -1;
    const startId = unique("stop-target");
    const followUpId = unique("pending-at-stop");
    const secondId = unique("second-pending-at-stop");
    const peerId = unique("peer-pending-at-stop");
    const laterId = unique("later-work");
    const text = "补充需求：记录人工验收人的角色。";
    const secondText = "补充需求：保留验收记录。";
    const peerText = "补充需求：附上错误处理流程。";
    const [started, queued, running] = await Promise.all([
      native.send("sendText", { text: "请梳理范围和边界条件。" }, { commandId: startId }),
      native.send("sendText", { text, streamingBehavior: "followUp" }, { commandId: followUpId }),
      native.snapshot(),
    ]);
    requireAccepted(started);
    requireAccepted(queued);
    expect(queued.result).toMatchObject({ type: "inputAccepted", delivery: "queue" });
    const expectedForegroundExecutionId = running.control.activeWorks.find(
      (work) => work.kind === "primaryTurn" && work.sourceCommandId === startId,
    )?.foregroundExecutionId;
    expect(expectedForegroundExecutionId).toEqual(expect.any(String));
    expect(running.control.canStop).toBe(true);
    const preview = [
      expect.objectContaining({
        sourceCommandId: followUpId,
        clientId: c.identity.clientId,
        text,
      }),
    ];
    expect(running.queue.items).toEqual(preview);

    // Use the actual queued item and an active primary turn rather than a missing target.
    const queueItem = running.queue.items[0]!;
    expect(queueItem).not.toHaveProperty("inputOrigin");
    const [deleteQueue, deleteSession] = await Promise.all([
      native.send(
        "deleteQueueItem",
        { queueItemId: queueItem.queueItemId },
        { baseRevision: running.revision },
      ),
      native.send("deleteSession", {}),
    ]);
    expectCapabilityRejected(deleteQueue);
    expectCapabilityRejected(deleteSession);
    const afterRejected = await native.snapshot();
    expect(afterRejected.control.activeWorks).toEqual(running.control.activeWorks);
    expect(afterRejected.queue).toEqual(running.queue);

    requireAccepted(
      await peer.send(
        "sendText",
        { text: peerText, streamingBehavior: "followUp" },
        { commandId: peerId },
      ),
    );
    requireAccepted(
      await native.send(
        "sendText",
        { text: secondText, streamingBehavior: "followUp" },
        { commandId: secondId },
      ),
    );
    // 此例验证已交付主输入不退回，必须等到实际交付，而非刚接纳即停止。
    await waitUntil("主输入已进入原生历史", native.snapshot, ({ rows }) =>
      rows.window.some((row) => row.kind === "userInput" && row.sourceCommandId === startId),
    );
    requireAccepted(await native.send("stop", { expectedForegroundExecutionId }));
    const stopped = await native.waitIdle();
    expect(stopped.control.phase).toBe("completedInterrupted");
    expect(stopped.queue.items).toEqual([]);
    const returned = (sourceCommandId: string, text: string) => ({
      sourceCommandId,
      text,
      attachments: [],
    });
    expect(stopped.queue.returnedInputs).toEqual([
      returned(followUpId, text),
      returned(secondId, secondText),
    ]);
    expect((await peer.snapshot()).queue.returnedInputs).toEqual([returned(peerId, peerText)]);
    expect(
      (await peer.send("acknowledgeReturnedInputs", { commandIds: [followUpId, secondId] })).status,
    ).toBe("noop");
    expect((await native.snapshot()).queue.returnedInputs).toEqual(stopped.queue.returnedInputs);
    requireAccepted(
      await native.send("acknowledgeReturnedInputs", { commandIds: [followUpId, secondId] }),
    );
    expect((await native.snapshot()).queue.returnedInputs).toBeUndefined();
    expect((await peer.snapshot()).queue.returnedInputs).toEqual([returned(peerId, peerText)]);
    expect(stopped.availability.queueEdit.allowed).toBe(false);
    expect(stopped.availability.sendQueuedNow.allowed).toBe(false);
    expect(stopped.availability.setFollowupMode.allowed).toBe(false);
    expect(
      stopped.rows.window.flatMap((row) =>
        row.kind === "userInput" && row.rowId > previousRowId ? [row.sourceCommandId] : [],
      ),
    ).toEqual([startId]);
    const afterStop = await c.read(requirement.selection);
    expect(getMaterials(afterStop, requirement)).toEqual(
      getMaterials(requirement.remote, requirement),
    );
    expect(getProposal(afterStop, requirement).documentVersion).toEqual(before.documentVersion);

    const [later, laterRunning] = await Promise.all([
      native.send("sendText", { text: "用户显式发送一条新需求。" }, { commandId: laterId }),
      native.snapshot(),
      native.send("stop", { expectedForegroundExecutionId }),
    ]);
    requireAccepted(later);
    const laterWork = laterRunning.control.activeWorks.find(
      (work) => work.sourceCommandId === laterId,
    );
    expect(laterWork?.foregroundExecutionId).toEqual(expect.any(String));
    expect(laterWork?.foregroundExecutionId).not.toBe(expectedForegroundExecutionId);
    const final = await native.waitIdle();
    expectNativeTurnWork(native, final, laterId);
    expect(
      final.rows.window.find((row) => row.kind === "turnHeader" && row.sourceCommandId === startId),
    ).toMatchObject({ state: "completedInterrupted" });
  } finally {
    try {
      await Promise.all([peer?.close(), native?.close()]);
    } finally {
      await Promise.all([peerClient?.close(), c.close()]);
    }
  }
});
