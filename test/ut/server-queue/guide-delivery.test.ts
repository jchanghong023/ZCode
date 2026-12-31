import { setServiceLogWriter } from "@zcode/services/logger";
import { expect, it, vi } from "bun:test";
import type { OmpEngine } from "../../../packages/server/src/production/omp.js";
import { createDraftSession, createHarness } from "../server-native/helpers.js";

it("persists delivered primary and guide rows on the next commit after their initial writes fail", async () => {
  const h = createHarness();
  const ready = Promise.withResolvers<void>();
  const guideDelivered = Promise.withResolvers<void>();
  const failures: unknown[] = [];
  setServiceLogWriter((level, _prefix, [message, detail]) => {
    if (level === "warn" && message === "OMP delivered input projection failed") failures.push(detail);
  });
  try {
    const sessionId = await createDraftSession(h);
    // 测试替换现有引擎的引导端口，不在服务接口暴露内部执行者。
    const { production: { engine } } = h.service as unknown as { production: { engine: OmpEngine } };
    function failWrite(deliver: () => void) {
      h.store.db.exec(`CREATE TEMP TRIGGER fail_delivery BEFORE INSERT ON native_rows
        WHEN json_extract(NEW.row, '$.kind') = 'userInput'
        BEGIN SELECT RAISE(ABORT, 'user row unavailable'); END`);
      try {
        deliver();
      } finally {
        h.store.db.exec("DROP TRIGGER fail_delivery");
      }
    }
    h.engine.run.mockImplementation((turn) => {
      turn.onReady?.({
        provider: "test-provider", model: "test-model", thought: "default",
        thoughtLevels: ["default"],
        modelSelection: { providerId: "test-provider", modelId: "test-model" },
      });
      failWrite(() => turn.onInputDelivered?.());
      ready.resolve();
      const pending = Promise.withResolvers<string>();
      turn.signal.addEventListener("abort", () => pending.reject(turn.signal.reason), { once: true });
      return pending.promise;
    });
    const steer = vi.fn<OmpEngine["steer"]>(async (_key, _input, onDelivered) => {
      failWrite(onDelivered);
      guideDelivered.resolve();
    });
    engine.steer = steer;
    const send = (commandId: string) => h.send(h.envelope({
      type: "sendText", sessionId, commandId,
      payload: { text: "相同正文", ...(commandId !== "main" && { streamingBehavior: "steer" }) },
    }));
    expect(await send("main")).toMatchObject({ status: "accepted" });
    await ready.promise;
    // 引导的接纳事务先写会话再写回执。回执失败不能提前清除补写标记。
    h.store.db.exec(`CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON records
      WHEN NEW.name LIKE 'native:discussion:receipt:%'
      BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END`);
    await expect(send("guide")).rejects.toThrow("receipt unavailable");
    h.store.db.exec("DROP TRIGGER fail_receipt");
    expect(await send("guide")).toMatchObject({ status: "accepted" });
    await guideDelivered.promise;
    expect(h.store.db.query(
      "SELECT json_extract(row, '$.sourceCommandId') AS command FROM native_rows WHERE json_extract(row, '$.kind') = 'userInput'",
    ).all()).toEqual([{ command: "main" }]);
    await h.service.stop();
    expect(failures).toMatchObject([
      { operation: "run-turn", stage: "persist-delivered-input", error: { reason: "database-constraint" } },
      { operation: "steer", stage: "persist-delivered-input", error: { reason: "database-constraint" } },
    ]);
    h.reopen();
    const session = h.runtime.sessions.get(sessionId)!;
    expect(session.rows.filter((row) => row.kind === "userInput").map((row) => row.sourceCommandId))
      .toEqual(["main", "guide"]);
    expect(session.returnedInputs?.get(h.actor())).toBeUndefined();
    expect(h.engine.run).toHaveBeenCalledTimes(1);
    expect(steer).toHaveBeenCalledTimes(1);
  } finally {
    setServiceLogWriter(undefined);
    await h.service.stop();
    h.cleanup();
  }
});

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
    harness.engine.run.mockImplementation((turn) => {
      turn.onInputDelivered?.();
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
