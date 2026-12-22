import { setServiceLogWriter } from "@zcode/services/logger";
import { expect, it, vi, type Mock } from "bun:test";
import type { OmpEngine } from "../../../packages/server/src/production/omp.js";
import { createDraftSession, createHarness } from "../server-native/helpers.js";

it("retires a rejected guide while the parent is still running and returns only undelivered guides", async () => {
  const harness = createHarness("chat");
  const ready = Promise.withResolvers<void>();
  const failures: unknown[] = [];
  setServiceLogWriter((level, _prefix, [message, detail]) => {
    if (level === "warn" && message === "OMP steering input failed") failures.push(detail);
  });
  try {
    const sessionId = await createDraftSession(harness);
    const session = harness.runtime.sessions.get(sessionId)!;
    const { engine } = (harness.service as unknown as { production: { engine: OmpEngine } })
      .production;
    const run = harness.engine.run as unknown as Mock<OmpEngine["run"]>;
    run.mockImplementation((turn) => {
      turn.onReady?.({
        provider: "test-provider",
        model: "test-model",
        thought: "default",
        thoughtLevels: ["default"],
        modelSelection: { providerId: "test-provider", modelId: "test-model" },
      });
      ready.resolve();
      return new Promise((_, reject) => {
        turn.signal.addEventListener("abort", () => reject(turn.signal.reason), { once: true });
      });
    });
    const steer = vi.fn<OmpEngine["steer"]>(async (_key, _input, onDelivered) => {
      session.activeTurn!.controller.signal.addEventListener("abort", onDelivered, { once: true });
    });
    engine.steer = steer;
    steer
      .mockRejectedValueOnce(Object.assign(new Error("steer down"), { code: "EIO" }))
      .mockResolvedValueOnce(undefined);
    const send = (commandId: string, text: string, steering = false) =>
      harness.send(
        harness.envelope({
          type: "sendText",
          sessionId,
          commandId,
          payload: { text, ...(steering && { streamingBehavior: "steer" }) },
        }),
      );

    await expect(send("main", "主任务")).resolves.toMatchObject({ status: "accepted" });
    await ready.promise;
    await send("rejected-guide", "拒绝的引导", true);
    await vi.waitFor(() => expect(steer).toHaveBeenCalledTimes(1));
    const returned = () => session.returnedInputs?.get(harness.actor())?.map((input) => input.text);
    expect(session.activeTurn).not.toBeNull();
    expect(returned()).toEqual(["拒绝的引导"]);
    expect(failures).toEqual([
      expect.objectContaining({
        operation: "steer",
        stage: "admit-input",
        sessionId: expect.any(String),
        turnId: expect.any(String),
        commandId: expect.any(String),
        error: { kind: "Error", code: "EIO", reason: "io-failed" },
      }),
    ]);

    await send("pending-guide", "待交付的引导", true);
    await send("delivered-guide", "已交付的引导", true);
    await vi.waitFor(() => expect(steer).toHaveBeenCalledTimes(3));
    const { foregroundExecutionId } = session.activeTurn!.work;
    await expect(
      harness.send(
        harness.envelope({
          type: "stop",
          sessionId,
          commandId: "stop",
          payload: { expectedForegroundExecutionId: foregroundExecutionId },
        }),
      ),
    ).resolves.toMatchObject({ status: "accepted" });
    await vi.waitFor(() => expect(session.phase).toBe("completedInterrupted"));
    expect(session.queuedInputs).toHaveLength(0);
    expect(returned()).toEqual(["拒绝的引导", "待交付的引导"]);
    expect(session.rows.filter((row) => row.kind === "userInput").map((row) => row.text)).toEqual([
      "主任务",
      "已交付的引导",
    ]);
  } finally {
    setServiceLogWriter(undefined);
    harness.cleanup();
  }
});
