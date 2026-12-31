import { join } from "node:path";
import { expect, it, vi } from "bun:test";
import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import { createDraftSession, createHarness, logicalFrames, sha256Ref } from "./helpers.js";

it("returns admitted follow-ups to their senders if turn setup cannot write, and resumes in the same conversation", async () => {
  const h = createHarness();
  const foreground = Promise.withResolvers<string>();
  const began = Promise.withResolvers<void>();
  h.engine.run.mockImplementationOnce((turn) => {
    turn.onInputDelivered?.();
    began.resolve();
    return foreground.promise;
  }).mockImplementation(async (turn) => {
    turn.onInputDelivered?.();
    return "恢复正常回复";
  });
  h.engine.skills.mockResolvedValue([{
    id: "recovery-skill",
    name: "recovery-skill",
    description: "Test a queued Skill",
    body: "Test instructions",
    path: join(h.root, "SKILL.md"),
    scope: "workspace",
    enabled: true,
  }]);

  try {
    const sessionId = await createDraftSession(h);
    const target = { ...h.workspace, sessionId };
    const send = (commandId: string, payload: unknown) => h.send(h.envelope({
      type: "sendText", sessionId, commandId, payload,
    }));
    async function snapshot(actor: string) {
      h.setActor(actor);
      const frames: ConversationTopicWireCandidate[] = [];
      const listener = h.service.onDynamicConversationFrame(h.workspace)((frame) => frames.push(frame));
      try {
        const { ack: { subscriptionId } } = await h.service.subscribeConversationV4(target);
        const frame = logicalFrames(frames).find((candidate) => candidate.subscriptionId === subscriptionId);
        await h.service.unsubscribeConversationV4({ ...h.workspace, subscriptionId });
        if (frame?.payload.kind !== "snapshot") throw new Error("missing snapshot");
        return frame.payload.snapshot;
      } finally {
        listener.dispose();
      }
    }

    expect(await send("foreground", { text: "正在处理" })).toMatchObject({
      status: "accepted", result: { delivery: "startNow" },
    });
    await began.promise;
    const bytes = Buffer.from("note");
    const upload = { ...target, uploadId: "recovery-note" };
    const meta = { fileName: "note.txt", mime: "text/plain" };
    await h.service.attachmentBeginV4({
      ...upload, ...meta, checksum: sha256Ref(bytes), totalChunks: 1, totalBytes: bytes.length,
    });
    await h.service.attachmentChunkV4({ ...upload, chunkIndex: 0, dataBase64: bytes.toString("base64") });
    const { ref } = await h.service.attachmentCommitV4(upload);
    const attachment = { ...meta, bytes: bytes.length, ref };
    const skillDraft = {
      sourceCommandId: "queued-skill",
      text: "/skill:recovery-skill",
      attachments: [attachment],
    };
    const nextDraft = { sourceCommandId: "queued-text", text: "排队后续", attachments: [] };
    expect(await send(skillDraft.sourceCommandId, {
      text: skillDraft.text,
      streamingBehavior: "followUp",
      attachments: skillDraft.attachments,
    })).toMatchObject({ status: "accepted", result: { delivery: "queue" } });
    h.setActor("actor-2");
    expect(await send(nextDraft.sourceCommandId, { text: nextDraft.text, streamingBehavior: "followUp" }))
      .toMatchObject({ status: "accepted", result: { delivery: "queue" } });

    // Begin the outage only after the foreground terminal projection committed. The follow-ups
    // were already acknowledged, so lost drafts here cannot be recovered by retrying admission.
    const write = h.store.set.bind(h.store);
    let outage = false;
    let attachmentWriteFailed = false;
    const fault = vi.spyOn(h.store, "set").mockImplementation((key, value) => {
      if (outage) {
        attachmentWriteFailed ||= key.startsWith("native:discussion:attachment:");
        throw new Error("test turn storage unavailable");
      }
      return write(key, value);
    });
    const watcher = h.service.onDynamicConversationFrame(h.workspace)((wire) => {
      for (const { payload } of logicalFrames([wire])) {
        if (
          payload.kind === "deltas" &&
          payload.deltas.some((delta) =>
            delta.op === "state.updated" && delta.patch.control?.phase === "completedSuccess"
          )
        ) {
          outage = true;
        }
      }
    });
    let subscriptionId: string | undefined;
    try {
      const { ack } = await h.service.subscribeConversationV4(target);
      subscriptionId = ack.subscriptionId;
      foreground.resolve("正常结束");
      await vi.waitFor(() => expect([...h.service.activeTaskKeys()]).toEqual([]));
      expect(attachmentWriteFailed).toBe(true);
      expect(h.engine.run).toHaveBeenCalledTimes(1);
    } finally {
      watcher.dispose();
      fault.mockRestore();
      if (subscriptionId)
        await h.service.unsubscribeConversationV4({ ...h.workspace, subscriptionId });
    }

    const first = await snapshot("actor-1");
    expect(first.control).toMatchObject({ phase: "error", canStop: false });
    expect(first.queue.items).toEqual([]);
    expect(first.queue.returnedInputs).toEqual([skillDraft]);
    expect((await snapshot("actor-2")).queue.returnedInputs).toEqual([nextDraft]);

    h.setActor("actor-1");
    await h.service.attachmentAbortV4(upload);
    expect(await send("recovered", { text: "恢复后续写", attachments: [attachment] })).toMatchObject({
      status: "accepted", result: { delivery: "startNow" },
    });
    await vi.waitFor(() => expect([...h.service.activeTaskKeys()]).toEqual([]));
    const recovered = await snapshot("actor-1");
    expect(recovered.control.phase).toBe("completedSuccess");
    expect(recovered.rows.window.filter((row) => row.kind === "userInput").map((row) => ({
      commandId: row.sourceCommandId, text: row.text,
    }))).toEqual([
      { commandId: "foreground", text: "正在处理" },
      { commandId: "recovered", text: "恢复后续写" },
    ]);
    const rowIds = recovered.rows.window.map(({ rowId }) => rowId);
    expect(new Set(rowIds).size).toBe(rowIds.length);
  } finally {
    foreground.resolve("结束测试");
    try {
      await h.service.stop();
    } finally {
      h.cleanup();
    }
  }
});
