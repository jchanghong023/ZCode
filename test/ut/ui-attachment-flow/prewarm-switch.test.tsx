// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "bun:test";
import type { CommandAck } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { useDraftSessionPrewarm } from "../../../packages/ui/src/v4/composer/useDraftSessionPrewarm.js";
import { flush, renderHook } from "../ui-compose-hooks/harness.js";

type Props = Parameters<typeof useDraftSessionPrewarm>[0];
type Dispatch = Props["dispatchCommand"];
function accepted(sessionId: string): CommandAck {
  return {
    commandId: `create-${sessionId}`,
    status: "accepted",
    revisionAtDecision: 1,
    result: { type: "createSession", sessionId },
  };
}

function commands() {
  const creates: PromiseWithResolvers<CommandAck>[] = [];
  const dispatch = vi.fn<Dispatch>((type, _payload, target) => {
    if (type === "createSession") {
      const creation = Promise.withResolvers<CommandAck>();
      creates.push(creation);
      return creation.promise;
    }
    return Promise.resolve({
      commandId: `delete-${target}`,
      status: "rejected",
      revisionAtDecision: 2,
    });
  });
  function complete(index: number, sessionId: string) {
    const creation = creates[index];
    if (!creation) throw new Error(`No createSession at index ${index}`);
    return act(async () => creation.resolve(accepted(sessionId)));
  }
  return { dispatch, complete };
}

const owner = (dispatchCommand: Dispatch): Props => ({
  enabled: true,
  workspaceKey: "/prewarm-race",
  paneId: "draft",
  transportIdentity: {},
  dispatchCommand,
  invalidationVersion: 0,
});

afterEach(() => {
  vi.useRealTimers();
});

it("rejects the superseded send but lets the current draft wait for retirement and reuse its own prewarm", async () => {
  vi.useFakeTimers();
  const host = commands();
  const props = owner(host.dispatch);
  const view = renderHook(useDraftSessionPrewarm, props);
  const prior = expect(view.current().waitForSession()).rejects.toThrow("已切换");
  view.rerenderProps({ ...props, invalidationVersion: 1 });
  const current = expect(view.current().waitForSession()).resolves.toMatchObject({
    sessionId: "current-draft",
  });
  expect(host.dispatch.mock.calls).toEqual([["createSession", {}, null]]);
  await host.complete(0, "old-draft");
  await prior;
  expect(host.dispatch.mock.calls).toEqual([
    ["createSession", {}, null],
    ["deleteSession", {}, "old-draft"],
    ["createSession", {}, null],
  ]);
  expect(view.current().binding).toBeNull();
  await host.complete(1, "current-draft");
  await current;
  expect(view.current().binding?.sessionId).toBe("current-draft");
  view.unmount();
  await act(async () => vi.runOnlyPendingTimers());
  expect(host.dispatch).toHaveBeenLastCalledWith("deleteSession", {}, "current-draft");
});

it("shares the newest prewarm across simultaneous subscribers and sends cleanup through the latest live command callback", async () => {
  vi.useFakeTimers();
  const oldHost = commands();
  const props = owner(oldHost.dispatch);
  const old = renderHook(useDraftSessionPrewarm, props);
  await oldHost.complete(0, "first-draft");
  const stale = old.current().binding;
  const newHost = commands();
  const high = renderHook(useDraftSessionPrewarm, {
    ...props,
    invalidationVersion: 3,
    dispatchCommand: newHost.dispatch,
  });
  expect(newHost.dispatch.mock.calls).toEqual([
    ["deleteSession", {}, "first-draft"],
    ["createSession", {}, null],
  ]);
  await expect(old.current().waitForSession()).rejects.toThrow("已切换");
  await newHost.complete(0, "shared-draft");
  expect(old.current().binding).toBeNull();
  expect(stale?.beginPromotion()).toBe(false);
  stale?.promote();
  stale?.discard();
  await expect(high.current().waitForSession()).resolves.toMatchObject({
    sessionId: "shared-draft",
  });
  old.unmount();
  await act(async () => vi.runOnlyPendingTimers());
  expect(newHost.dispatch).toHaveBeenCalledTimes(2);
  const replacementDispatch = vi.fn<Dispatch>(async () => ({
    commandId: "clean-shared",
    status: "noop",
    revisionAtDecision: 3,
  }));
  high.rerenderProps({ ...props, invalidationVersion: 3, dispatchCommand: replacementDispatch });
  await flush();
  expect(high.current().binding?.sessionId).toBe("shared-draft");
  expect(replacementDispatch).not.toHaveBeenCalled();
  high.unmount();
  await act(async () => vi.runOnlyPendingTimers());
  expect(replacementDispatch).toHaveBeenCalledExactlyOnceWith("deleteSession", {}, "shared-draft");
});
