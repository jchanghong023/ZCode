import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import { expect, it, vi } from "bun:test";
import {
  createDraftSession,
  createHarness,
  logicalFrames,
  makeActiveTurn,
} from "../server-native/helpers.js";

it("rolls back a guide whose receipt cannot be saved and recovers only durably queued guides", async () => {
  const harness = createHarness("chat");
  try {
    const sessionId = await createDraftSession(harness);
    const session = harness.runtime.sessions.get(sessionId);
    if (!session) throw new Error("missing session");
    const active = makeActiveTurn();
    session.activeTurn = active;
    session.phase = "running";
    const target = { ...harness.workspace, sessionId };
    const expectedForegroundExecutionId = active.work.foregroundExecutionId;
    const guide = (commandId: string, text: string) =>
      harness.envelope({
        type: "sendText",
        sessionId,
        commandId,
        payload: { text, streamingBehavior: "steer", expectedForegroundExecutionId },
      });

    const frames: ConversationTopicWireCandidate[] = [];
    const listener = harness.service.onDynamicConversationFrame(harness.workspace)((frame) =>
      frames.push(frame),
    );
    try {
      await harness.service.subscribeConversationV4(target);
      const first = guide("first-guide", "已排队的引导");
      const accepted = await harness.send(first);
      expect(accepted).toMatchObject({ status: "accepted", result: { delivery: "guide" } });
      frames.length = 0;

      const write = harness.store.set.bind(harness.store);
      const failingWrite = vi.spyOn(harness.store, "set").mockImplementation((key, value) => {
        if (key.startsWith("native:discussion:receipt:")) throw new Error("receipt write failed");
        return write(key, value);
      });
      try {
        await expect(harness.send(guide("guide-not-saved", "提交失败的引导"))).rejects.toThrow(
          "receipt write failed",
        );
      } finally {
        failingWrite.mockRestore();
      }
      expect(frames).toEqual([]);
      expect(session.queuedInputs.map(({ item }) => item.sourceCommandId)).toEqual(["first-guide"]);
      expect(active.controller.signal.aborted).toBe(false);

      const third = guide("third-guide", "随后排队的引导");
      await expect(harness.send(third)).resolves.toMatchObject({
        status: "accepted",
        result: { delivery: "guide" },
      });
      expect(session.queuedInputs.map(({ item }) => item.order.admissionSeq)).toEqual([1, 2]);
      await expect(harness.send(first)).resolves.toEqual(accepted);
    } finally {
      listener.dispose();
    }

    harness.reopen();
    const recoveredFrames: ConversationTopicWireCandidate[] = [];
    const recoveredListener = harness.service.onDynamicConversationFrame(harness.workspace)(
      (wire) => recoveredFrames.push(wire),
    );
    try {
      await harness.service.subscribeConversationV4(target);
    } finally {
      recoveredListener.dispose();
    }
    expect(logicalFrames(recoveredFrames)[0]?.payload).toMatchObject({
      kind: "snapshot",
      snapshot: {
        control: { phase: "completedInterrupted", canStop: false },
        queue: {
          items: [],
          returnedInputs: [
            { sourceCommandId: "first-guide", text: "已排队的引导" },
            { sourceCommandId: "third-guide", text: "随后排队的引导" },
          ],
        },
        rows: { totalCount: 0 },
      },
    });
    const commands = ["first-guide", "guide-not-saved", "third-guide"].map((commandId) => ({
      sessionId,
      commandId,
    }));
    const queried = await harness.service.queryConversationCommandsV4({
      ...harness.workspace,
      commands,
    });
    expect(queried.results.map(({ result }) => result)).toEqual([
      expect.objectContaining({
        status: "accepted",
        result: expect.objectContaining({ delivery: "guide" }),
      }),
      "unknown",
      expect.objectContaining({
        status: "accepted",
        result: expect.objectContaining({ delivery: "guide" }),
      }),
    ]);
    expect(harness.engine.run).not.toHaveBeenCalled();
  } finally {
    harness.cleanup();
  }
});
