// @vitest-environment jsdom
import { act } from "react";
import { expect, it, onTestFinished, vi } from "bun:test";
import type { WebSocketConnectionCloseEvent } from "@zcode/client";
import {
  observeAgentConnection,
  useAgentConnection,
  type ChatConnectionFactory,
} from "../../../packages/web/src/chat/useAgentConnection.js";
import { deferred, flush, renderHook } from "../web/harness.js";
import { makeFakeConnection } from "../ui-chat/support.js";

it("接入工厂已被替换时，迟到的关闭不会重新排队或上报取消连接", async () => {
  let unmount: (() => void) | undefined;
  onTestFinished(() => {
    unmount?.();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const fetch = vi.fn(async () => new Response(null, { status: 202 }));
  vi.stubGlobal("fetch", fetch);
  const ready = deferred<never>();
  let closeOld: ((event: WebSocketConnectionCloseEvent) => void) | undefined;
  const old = vi.fn<ChatConnectionFactory>(({ onClose }) => {
    closeOld = onClose;
    return ready.promise;
  });
  const observed = observeAgentConnection(undefined, old);
  const next = makeFakeConnection({ clientId: "123e4567-e89b-42d3-a456-426614174003" });
  const connect = vi.fn<ChatConnectionFactory>(async () => next.connection);
  const view = renderHook(
    (factory: ChatConnectionFactory) => useAgentConnection(factory, next.clientId),
    observed,
  );
  unmount = view.unmount;
  view.rerender(connect);
  await flush();
  act(() => closeOld?.({ code: 1006, reason: "cancelled", wasClean: false }));
  await act(async () => {
    ready.reject(new Error("obsolete connection"));
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(view.result.status).toBe("connected");
  expect(view.result.connection).toBe(next.connection);
  expect(connect).toHaveBeenCalledOnce();
  expect(old).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});
