// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import type {
  CommandAck,
  CommandType,
  SessionConfigState,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  startDraftSessionPrewarm,
  useDraftSessionPrewarm,
} from "../../../packages/ui/src/v4/composer/useDraftSessionPrewarm.js";
import { flush, renderHook } from "./harness.js";

type Dispatch = (
  type: CommandType,
  payload: Record<string, unknown>,
  targetSessionId: string | null,
) => Promise<CommandAck>;

function ack(partial: Record<string, unknown>): CommandAck {
  return {
    commandId: "cmd-1",
    status: "accepted",
    revisionAtDecision: 1,
    ...partial,
  } as unknown as CommandAck;
}

function createAccepted(sessionId: string): CommandAck {
  return ack({ result: { type: "createSession", sessionId } });
}

interface RecordedCall {
  type: CommandType;
  payload: Record<string, unknown>;
  targetSessionId: string | null;
}

function deferred<T>() {
  return Promise.withResolvers<T>();
}

async function tick(ms = 10): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

describe("startDraftSessionPrewarm (pure controller)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("creates a draft session and reports ready with the created id", async () => {
    const calls: RecordedCall[] = [];
    const dispatch: Dispatch = async (type, payload, targetSessionId) => {
      calls.push({ type, payload, targetSessionId });
      return createAccepted("draft-1");
    };
    const ready = vi.fn();
    const settled = vi.fn();
    const controller = startDraftSessionPrewarm({
      workspaceKey: "/ws-prewarm",
      dispatchCommand: dispatch,
      onReady: ready,
      onSettled: settled,
    });
    await flush();
    expect(calls).toEqual([{ type: "createSession", payload: {}, targetSessionId: null }]);
    expect(ready).toHaveBeenCalledWith("draft-1");
    expect(settled).toHaveBeenCalledTimes(1);
    controller.dispose();
    await flush();
    expect(calls.some((call) => call.type === "deleteSession")).toBe(true);
    expect(calls.find((call) => call.type === "deleteSession")?.targetSessionId).toBe("draft-1");
  });

  it("carries the resolved initial config into createSession only when non-empty", async () => {
    const payloads: Record<string, unknown>[] = [];
    const dispatch: Dispatch = async (_type, payload) => {
      payloads.push(payload);
      return createAccepted("draft-cfg");
    };
    startDraftSessionPrewarm({
      workspaceKey: "/ws-prewarm",
      dispatchCommand: dispatch,
      onReady: () => undefined,
      resolveInitialConfig: () => ({ provider: "glm", model: "m1" }) as Partial<SessionConfigState>,
    });
    await flush();
    expect(payloads).toEqual([{ config: { provider: "glm", model: "m1" } }]);

    payloads.length = 0;
    startDraftSessionPrewarm({
      workspaceKey: "/ws-prewarm",
      dispatchCommand: dispatch,
      onReady: () => undefined,
      resolveInitialConfig: () => ({}),
    });
    await flush();
    expect(payloads).toEqual([{}]);
  });

  it("does not delete a promoted session on dispose", async () => {
    const calls: RecordedCall[] = [];
    const dispatch: Dispatch = async (type, _payload, targetSessionId) => {
      calls.push({ type, payload: {}, targetSessionId });
      return createAccepted("draft-promoted");
    };
    const controller = startDraftSessionPrewarm({
      workspaceKey: "/ws-prewarm",
      dispatchCommand: dispatch,
      onReady: () => undefined,
    });
    await flush();
    controller.markPromoted();
    controller.dispose();
    await flush();
    expect(calls.some((call) => call.type === "deleteSession")).toBe(false);
  });

  it("does not delete while promotion admission is still pending (unknown outcome)", async () => {
    const calls: RecordedCall[] = [];
    const dispatch: Dispatch = async (type, _payload, targetSessionId) => {
      calls.push({ type, payload: {}, targetSessionId });
      return createAccepted("draft-pending");
    };
    const controller = startDraftSessionPrewarm({
      workspaceKey: "/ws-prewarm",
      dispatchCommand: dispatch,
      onReady: () => undefined,
    });
    await flush();
    controller.markPromotionPending();
    controller.dispose();
    await flush();
    expect(calls.some((call) => call.type === "deleteSession")).toBe(false);
  });

  it("never deletes after the session was discarded as already-gone", async () => {
    const calls: RecordedCall[] = [];
    const dispatch: Dispatch = async (type, _payload, targetSessionId) => {
      calls.push({ type, payload: {}, targetSessionId });
      return createAccepted("draft-gone");
    };
    const controller = startDraftSessionPrewarm({
      workspaceKey: "/ws-prewarm",
      dispatchCommand: dispatch,
      onReady: () => undefined,
    });
    await flush();
    controller.markDiscarded();
    controller.dispose();
    await flush();
    expect(calls.some((call) => call.type === "deleteSession")).toBe(false);
  });

  it("keeps promoted sessions promoted even if discard races afterwards", async () => {
    const calls: RecordedCall[] = [];
    const dispatch: Dispatch = async (type, _payload, targetSessionId) => {
      calls.push({ type, payload: {}, targetSessionId });
      return createAccepted("draft-race");
    };
    const controller = startDraftSessionPrewarm({
      workspaceKey: "/ws-prewarm",
      dispatchCommand: dispatch,
      onReady: () => undefined,
    });
    await flush();
    controller.markPromoted();
    controller.markDiscarded();
    controller.dispose();
    await flush();
    expect(calls.some((call) => call.type === "deleteSession")).toBe(false);
  });

  it("deletes the created session as soon as a late ACK arrives after dispose", async () => {
    const create = deferred<CommandAck>();
    const calls: RecordedCall[] = [];
    const dispatch: Dispatch = (type, _payload, targetSessionId) => {
      calls.push({ type, payload: {}, targetSessionId });
      return type === "createSession"
        ? create.promise
        : Promise.resolve(ack({ status: "accepted" }));
    };
    const ready = vi.fn();
    const controller = startDraftSessionPrewarm({
      workspaceKey: "/ws-prewarm",
      dispatchCommand: dispatch,
      onReady: ready,
    });
    controller.dispose();
    await act(async () => {
      create.resolve(createAccepted("draft-late"));
    });
    await flush();
    expect(ready).not.toHaveBeenCalled();
    expect(calls.filter((call) => call.type === "deleteSession")).toEqual([
      { type: "deleteSession", payload: {}, targetSessionId: "draft-late" },
    ]);
  });

  it("dispose is idempotent: a second dispose sends no second delete", async () => {
    const calls: RecordedCall[] = [];
    const dispatch: Dispatch = async (type, _payload, targetSessionId) => {
      calls.push({ type, payload: {}, targetSessionId });
      return createAccepted("draft-once");
    };
    const controller = startDraftSessionPrewarm({
      workspaceKey: "/ws-prewarm",
      dispatchCommand: dispatch,
      onReady: () => undefined,
    });
    await flush();
    controller.dispose();
    controller.dispose();
    await flush();
    expect(calls.filter((call) => call.type === "deleteSession")).toHaveLength(1);
  });

  it("reports nothing when createSession is rejected, but still settles exactly once", async () => {
    const ready = vi.fn();
    const settled = vi.fn();
    const dispatch: Dispatch = async () =>
      ack({ status: "rejected", reasonCode: "capacity", result: undefined });
    startDraftSessionPrewarm({
      workspaceKey: "/ws-prewarm",
      dispatchCommand: dispatch,
      onReady: ready,
      onSettled: settled,
    });
    await flush();
    expect(ready).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("swallows a thrown createSession failure and still settles", async () => {
    const ready = vi.fn();
    const settled = vi.fn();
    const dispatch: Dispatch = async () => {
      throw new Error("transport closed");
    };
    startDraftSessionPrewarm({
      workspaceKey: "/ws-prewarm",
      dispatchCommand: dispatch,
      onReady: ready,
      onSettled: settled,
    });
    await flush();
    expect(ready).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("keeps draft cleanup local when the host does not expose deleteSession", async () => {
    const calls: RecordedCall[] = [];
    const dispatch: Dispatch = async (type, _payload, targetSessionId) => {
      calls.push({ type, payload: {}, targetSessionId });
      return createAccepted("draft-local");
    };
    const controller = startDraftSessionPrewarm({
      workspaceKey: "/ws-prewarm",
      dispatchCommand: dispatch,
      onReady: () => undefined,
      deleteUnusedSession: false,
    });
    await flush();
    controller.dispose();
    await flush();
    expect(calls.some((call) => call.type === "deleteSession")).toBe(false);
  });

  it("still attempts cleanup when deleteSession rejects (failure stays local)", async () => {
    const deletes: Array<string | null> = [];
    const dispatch: Dispatch = async (type, _payload, targetSessionId) => {
      if (type === "deleteSession") {
        deletes.push(targetSessionId);
        throw new Error("already gone");
      }
      return createAccepted("draft-cleanfail");
    };
    const controller = startDraftSessionPrewarm({
      workspaceKey: "/ws-prewarm",
      dispatchCommand: dispatch,
      onReady: () => undefined,
    });
    await flush();
    controller.dispose();
    await flush();
    expect(deletes).toEqual(["draft-cleanfail"]);
  });
});

let ownerCounter = 0;
type PrewarmProps = Parameters<typeof useDraftSessionPrewarm>[0];

function prewarmProps(overrides: Partial<PrewarmProps> = {}): PrewarmProps {
  ownerCounter += 1;
  return {
    enabled: true,
    workspaceKey: `/ws-prewarm-hook-${ownerCounter}`,
    paneId: `pane-${ownerCounter}`,
    transportIdentity: {},
    dispatchCommand: async () => createAccepted("draft-hook"),
    ...overrides,
  };
}

describe("useDraftSessionPrewarm", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("never creates while disabled, and waitForSession explains why", async () => {
    const dispatch = vi.fn(async () => createAccepted("draft-never"));
    const hooked = renderHook(
      (props: PrewarmProps) => useDraftSessionPrewarm(props),
      prewarmProps({ enabled: false, dispatchCommand: dispatch as Dispatch }),
    );
    await flush();
    expect(dispatch).not.toHaveBeenCalled();
    expect(hooked.current().binding).toBeNull();
    await expect(hooked.current().waitForSession()).rejects.toThrow("草稿会话尚未启用");
  });

  it("publishes the prewarmed binding and resolves waitForSession with it", async () => {
    const calls: RecordedCall[] = [];
    const dispatch: Dispatch = async (type, payload, targetSessionId) => {
      calls.push({ type, payload, targetSessionId });
      return createAccepted("draft-hook-ready");
    };
    const hooked = renderHook(
      (props: PrewarmProps) => useDraftSessionPrewarm(props),
      prewarmProps({ dispatchCommand: dispatch }),
    );
    await flush();
    expect(hooked.current().binding?.sessionId).toBe("draft-hook-ready");
    await expect(hooked.current().waitForSession()).resolves.toMatchObject({
      sessionId: "draft-hook-ready",
    });
    expect(calls.filter((call) => call.type === "createSession")).toHaveLength(1);
  });

  it("waitForSession waits for the in-flight creation instead of creating a second session", async () => {
    const create = deferred<CommandAck>();
    let createCount = 0;
    const dispatch: Dispatch = () => {
      createCount += 1;
      return create.promise;
    };
    const hooked = renderHook(
      (props: PrewarmProps) => useDraftSessionPrewarm(props),
      prewarmProps({ dispatchCommand: dispatch }),
    );
    let settledBinding: string | null = null;
    const waiting = hooked
      .current()
      .waitForSession()
      .then((binding) => {
        settledBinding = binding.sessionId;
      });
    await flush();
    expect(settledBinding).toBeNull();
    expect(createCount).toBe(1);
    await act(async () => {
      create.resolve(createAccepted("draft-waited"));
    });
    await waiting;
    expect(settledBinding).toBe<unknown>("draft-waited");
    expect(createCount).toBe(1);
  });

  it("deletes the unused prewarm on unmount, but not when the host has no deleteSession", async () => {
    const calls: RecordedCall[] = [];
    const dispatch: Dispatch = async (type, _payload, targetSessionId) => {
      calls.push({ type, payload: {}, targetSessionId });
      return createAccepted("draft-unmount");
    };
    const hooked = renderHook(
      (props: PrewarmProps) => useDraftSessionPrewarm(props),
      prewarmProps({ dispatchCommand: dispatch }),
    );
    await flush();
    expect(hooked.current().binding?.sessionId).toBe("draft-unmount");
    hooked.unmount();
    await tick();
    expect(
      calls.filter((call) => call.type === "deleteSession").map((call) => call.targetSessionId),
    ).toEqual(["draft-unmount"]);

    calls.length = 0;
    const local = renderHook(
      (props: PrewarmProps) => useDraftSessionPrewarm(props),
      prewarmProps({ dispatchCommand: dispatch, deleteUnusedSession: false }),
    );
    await flush();
    local.unmount();
    await tick();
    expect(calls.some((call) => call.type === "deleteSession")).toBe(false);
  });

  it("a promoted binding survives unmount (the pane keeps the promoted session)", async () => {
    const calls: RecordedCall[] = [];
    const dispatch: Dispatch = async (type, _payload, targetSessionId) => {
      calls.push({ type, payload: {}, targetSessionId });
      return createAccepted("draft-promote-hook");
    };
    const hooked = renderHook(
      (props: PrewarmProps) => useDraftSessionPrewarm(props),
      prewarmProps({ dispatchCommand: dispatch }),
    );
    await flush();
    const binding = hooked.current().binding;
    expect(binding).not.toBeNull();
    expect(binding?.beginPromotion()).toBe(true);
    act(() => binding?.promote());
    hooked.unmount();
    await tick();
    expect(calls.some((call) => call.type === "deleteSession")).toBe(false);
  });

  it("discard drops the binding and blocks recreation until the invalidation version moves", async () => {
    let created = 0;
    const dispatch: Dispatch = async (type) => {
      if (type === "createSession") {
        created += 1;
        return createAccepted(`draft-rebuild-${created}`);
      }
      return ack({ status: "accepted" });
    };
    const base = prewarmProps({ dispatchCommand: dispatch, invalidationVersion: 3 });
    const hooked = renderHook((props: PrewarmProps) => useDraftSessionPrewarm(props), base);
    await flush();
    expect(hooked.current().binding?.sessionId).toBe("draft-rebuild-1");

    act(() => hooked.current().binding?.discard());
    await flush();
    expect(hooked.current().binding).toBeNull();
    expect(created).toBe(1);

    hooked.rerenderProps({ ...base, invalidationVersion: 4 });
    await flush();
    expect(hooked.current().binding?.sessionId).toBe("draft-rebuild-2");
    expect(created).toBe(2);
  });

  it("a stale binding from the previous generation can no longer begin promotion", async () => {
    let created = 0;
    const dispatch: Dispatch = async (type) => {
      if (type === "createSession") {
        created += 1;
        return createAccepted(`draft-gen-${created}`);
      }
      return ack({ status: "accepted" });
    };
    const base = prewarmProps({ dispatchCommand: dispatch, invalidationVersion: 0 });
    const hooked = renderHook((props: PrewarmProps) => useDraftSessionPrewarm(props), base);
    await flush();
    const stale = hooked.current().binding;
    expect(stale?.sessionId).toBe("draft-gen-1");

    hooked.rerenderProps({ ...base, invalidationVersion: 1 });
    await flush();
    expect(hooked.current().binding?.sessionId).toBe("draft-gen-2");
    expect(stale?.beginPromotion()).toBe(false);
  });

  it("retries a transiently failed creation with backoff until it succeeds", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const dispatch: Dispatch = async (type) => {
      if (type === "createSession") {
        attempts += 1;
        if (attempts === 1) return ack({ status: "failed", reasonCode: "client disposed" });
        return createAccepted("draft-retried");
      }
      return ack({ status: "accepted" });
    };
    const hooked = renderHook(
      (props: PrewarmProps) => useDraftSessionPrewarm(props),
      prewarmProps({ dispatchCommand: dispatch }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await flush();
    expect(attempts).toBe(1);
    expect(hooked.current().binding).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(499);
    });
    expect(attempts).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await flush();
    expect(attempts).toBe(2);
    expect(hooked.current().binding?.sessionId).toBe("draft-retried");
  });

  it("gives up after the bounded retries, then a fresh waitForSession (user retry) creates again", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const dispatch: Dispatch = async (type) => {
      if (type === "createSession") {
        attempts += 1;
        if (attempts <= 4) return ack({ status: "failed", reasonCode: "client disposed" });
        return createAccepted("draft-after-retry");
      }
      return ack({ status: "accepted" });
    };
    const hooked = renderHook(
      (props: PrewarmProps) => useDraftSessionPrewarm(props),
      prewarmProps({ dispatchCommand: dispatch }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await flush();
    // Backoff ladder: 500ms, then 1000ms, then 2000ms — four attempts in total.
    for (const delay of [500, 1000, 2000]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delay);
      });
      await flush();
    }
    expect(attempts).toBe(4);
    expect(hooked.current().binding).toBeNull();

    // The user's next send (waitForSession) starts a fresh owner creation instead of
    // staying permanently broken after the background retries ran out.
    await expect(act(async () => hooked.current().waitForSession())).resolves.toMatchObject({
      sessionId: "draft-after-retry",
    });
    expect(hooked.current().binding?.sessionId).toBe("draft-after-retry");
    expect(attempts).toBe(5);
  });

  it("waitForSession rejects with a retryable message when creation keeps failing", async () => {
    vi.useFakeTimers();
    const dispatch: Dispatch = async (type) =>
      type === "createSession"
        ? ack({ status: "failed", reasonCode: "capacity" })
        : ack({ status: "accepted" });
    const hooked = renderHook(
      (props: PrewarmProps) => useDraftSessionPrewarm(props),
      prewarmProps({ dispatchCommand: dispatch }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await flush();
    for (const delay of [500, 1000, 2000]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delay);
      });
      await flush();
    }
    expect(hooked.current().binding).toBeNull();
    await expect(hooked.current().waitForSession()).rejects.toThrow("创建失败");
    expect(hooked.current().binding).toBeNull();
  });

  it("switching generation while creation is in flight deletes the late session and starts the new one", async () => {
    const creates: Array<PromiseWithResolvers<CommandAck>> = [];
    const deleted: Array<string | null> = [];
    const dispatch: Dispatch = (type, _payload, targetSessionId) => {
      if (type === "createSession") {
        const next = deferred<CommandAck>();
        creates.push(next);
        return next.promise;
      }
      if (type === "deleteSession") deleted.push(targetSessionId);
      return Promise.resolve(ack({ status: "accepted" }));
    };
    const base = prewarmProps({ dispatchCommand: dispatch, invalidationVersion: 0 });
    const hooked = renderHook((props: PrewarmProps) => useDraftSessionPrewarm(props), base);
    await flush();
    expect(creates).toHaveLength(1);

    hooked.rerenderProps({ ...base, invalidationVersion: 1 });
    await flush();
    // The in-flight creation cannot be cancelled; the new generation waits for it to settle.
    expect(creates).toHaveLength(1);
    expect(hooked.current().binding).toBeNull();

    await act(async () => {
      creates[0]?.resolve(createAccepted("draft-superseded"));
    });
    await flush();
    expect(deleted).toEqual(["draft-superseded"]);
    expect(creates).toHaveLength(2);

    await act(async () => {
      creates[1]?.resolve(createAccepted("draft-current"));
    });
    await flush();
    expect(hooked.current().binding?.sessionId).toBe("draft-current");
    expect(hooked.current().binding?.beginPromotion()).toBe(true);
  });

  it("switching transport identity abandons the old owner and prewarms on the new one", async () => {
    const firstTransport = {};
    const secondTransport = {};
    let firstCount = 0;
    let secondCount = 0;
    const dispatchFirst: Dispatch = async (type) => {
      if (type === "createSession") {
        firstCount += 1;
        return createAccepted("draft-old-transport");
      }
      return ack({ status: "accepted" });
    };
    const dispatchSecond: Dispatch = async (type) => {
      if (type === "createSession") {
        secondCount += 1;
        return createAccepted("draft-new-transport");
      }
      return ack({ status: "accepted" });
    };
    const base = prewarmProps({
      dispatchCommand: dispatchFirst,
      transportIdentity: firstTransport,
    });
    const hooked = renderHook((props: PrewarmProps) => useDraftSessionPrewarm(props), base);
    await flush();
    expect(hooked.current().binding?.sessionId).toBe("draft-old-transport");
    const staleWait = hooked.current().waitForSession;

    hooked.rerenderProps({
      ...base,
      transportIdentity: secondTransport,
      dispatchCommand: dispatchSecond,
    });
    await flush();
    expect(secondCount).toBe(1);
    expect(hooked.current().binding?.sessionId).toBe("draft-new-transport");
    expect(firstCount).toBe(1);
    await expect(staleWait()).rejects.toThrow("已切换");
  });

  it("does not create a second session when the same owner remounts synchronously", async () => {
    let creates = 0;
    const dispatch: Dispatch = async (type) => {
      if (type === "createSession") {
        creates += 1;
        return createAccepted("draft-single-flight");
      }
      return ack({ status: "accepted" });
    };
    const base = prewarmProps({ dispatchCommand: dispatch });
    const first = renderHook((props: PrewarmProps) => useDraftSessionPrewarm(props), base);
    await flush();
    expect(first.current().binding?.sessionId).toBe("draft-single-flight");
    first.unmount();
    const second = renderHook((props: PrewarmProps) => useDraftSessionPrewarm(props), base);
    await flush();
    expect(second.current().binding?.sessionId).toBe("draft-single-flight");
    expect(creates).toBe(1);
    second.unmount();
    await tick();
  });
});
