// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import type { WebSocketConnectionCloseEvent } from "@zcode/client";
import {
  observeAgentConnection,
  useAgentConnection,
  type ChatConnectionFactory,
} from "../../../packages/web/src/chat/useAgentConnection.js";
import { connectBrowserChat } from "../../../packages/web/src/chat/browserConnection.js";
import { deferred, flush, renderHook } from "../web/harness.js";
import { makeFakeConnection } from "../ui-chat/support.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each(["http:", "https:"])(
  "默认浏览器连接沿用页面的 %s 安全级别与原客户端重连",
  async (protocol) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(protocol === "https:" ? "2026-09-01" : "2026-08-01"));
    const fetch = vi.fn(
      async (_url: string, _init: RequestInit) => new Response(null, { status: 202 }),
    );
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("location", new URL(`${protocol}//chat.example.test/`));
    const clientId = "123e4567-e89b-42d3-a456-426614174001";
    const sockets: BrowserSocket[] = [];
    class BrowserSocket extends EventTarget {
      constructor(readonly url: string) {
        super();
        sockets.push(this);
      }
      disconnect() {
        this.dispatchEvent(new CloseEvent("close", { code: 1013, reason: "retry later" }));
      }
      close() {
        this.dispatchEvent(new CloseEvent("close", { code: 1000, wasClean: true }));
      }
    }
    vi.stubGlobal("WebSocket", BrowserSocket);
    const view = renderHook(() => useAgentConnection(connectBrowserChat, clientId), undefined);
    onTestFinished(view.unmount);
    const first = sockets[0];
    if (!first) throw new Error("Missing WebSocket");
    const endpoint = new URL(first.url);
    expect(endpoint.protocol).toBe(protocol === "https:" ? "wss:" : "ws:");
    expect(endpoint.host).toBe("chat.example.test");
    expect(endpoint.pathname).toBe("/ws/chat");
    expect(endpoint.searchParams.get("clientId")).toBe(clientId);
    act(() => first.disconnect());
    await flush();
    expect(view.result.status).toBe("reconnecting");
    const diagnostic = fetch.mock.lastCall?.[1].body;
    expect(typeof diagnostic).toBe("string");
    expect(JSON.parse(String(diagnostic))).toMatchObject({
      payload: { properties: { clientId, surface: "chat", status: "failed" } },
    });
    expect(diagnostic).not.toContain("retry later");
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(sockets.slice(1).map((socket) => socket.url)).toEqual([first.url]);
    expect(view.result.clientId).toBe(clientId);
    view.unmount();
  },
);

it("接入工厂已被替换时，迟到的关闭不会重新排队或上报取消连接", async () => {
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
  const observed = observeAgentConnection("chat", undefined, old);
  const next = makeFakeConnection({ clientId: "123e4567-e89b-42d3-a456-426614174003" });
  const connect = vi.fn<ChatConnectionFactory>(async () => next.connection);
  const view = renderHook(
    (factory: ChatConnectionFactory) => useAgentConnection(factory, next.clientId),
    observed,
  );
  onTestFinished(view.unmount);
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

it("宿主发送抛错会清理失败请求；随后原生操作不消费旧编号的回执", async () => {
  vi.useFakeTimers();
  const requests: Array<{ id: number; type: string; url?: string; text?: string }> = [];
  let offline = true;
  const postMessage = vi.fn((data: string) => {
    requests.push(JSON.parse(data));
    if (offline) throw new Error("host is restarting");
  });
  const host: {
    zcodeAndroidText: { postMessage: typeof postMessage };
    zcodeAndroidReceive?: (data: string) => void;
  } = { zcodeAndroidText: { postMessage } };
  vi.stubGlobal("window", host);
  // Reload the platform module so its cached native sender belongs only to this WebView.
  const native = await import("../../../android-chat/web/src/native-channel.js");
  await expect(native.writeNativeClipboard("初次复制")).rejects.toThrow("host is restarting");
  await expect(native.discoverLanServers(new AbortController().signal)).rejects.toThrow(
    "host is restarting",
  );
  const onDisconnect = vi.fn();
  await expect(
    native.connectNativeChannel("ws://lan.test", true, new AbortController().signal, onDisconnect),
  ).rejects.toThrow("Android WebSocket bridge could not connect");
  expect(onDisconnect).toHaveBeenCalledOnce();
  offline = false;
  const copied = native.writeNativeClipboard("重试复制");
  const [failedCopy, , , currentCopy] = requests;
  if (!failedCopy || !currentCopy || !host.zcodeAndroidReceive)
    throw new Error("Missing native bridge operation");
  const receive = host.zcodeAndroidReceive;
  receive(JSON.stringify({ id: failedCopy.id, type: "copied" }));
  // A well-routed binary frame and a short malformed frame are not action acknowledgements.
  const frame = Buffer.alloc(5);
  frame.writeUInt32BE(currentCopy.id);
  receive(`~${frame.toString("base64")}`);
  receive("~AA==");
  receive(JSON.stringify({ id: currentCopy.id, type: "error" }));
  await expect(copied).rejects.toThrow("无法写入系统剪贴板。");
  expect(currentCopy).toMatchObject({ type: "copy", text: "重试复制" });
  expect(vi.getTimerCount()).toBe(0);
});

it("发现原生网络时保留宿主诊断；无关的操作回执不得冒充服务器列表", async () => {
  const nativeBridge: {
    postMessage: (data: string) => void;
    onmessage?: (event: { data: string }) => void;
  } = { postMessage: vi.fn() };
  vi.stubGlobal("window", { zcodeAndroid: nativeBridge });
  // Reload the platform module to select the binary rather than the previous text bridge.
  const { discoverLanServers, NativeConnectionError } =
    await import("../../../android-chat/web/src/native-channel.js");
  const discover = () => discoverLanServers(new AbortController().signal);
  const emit = (type: string, fields: object = {}) => {
    const call = vi.mocked(nativeBridge.postMessage).mock.lastCall;
    if (!call || !nativeBridge.onmessage) throw new Error("Missing discovery request");
    const { id } = JSON.parse(call[0]) as { id: number };
    nativeBridge.onmessage({ data: JSON.stringify({ id, type, ...fields }) });
  };
  const denied = discover();
  emit("error", { message: "本地网络权限未授权" });
  await expect(denied).rejects.toBeInstanceOf(NativeConnectionError);
  await expect(denied).rejects.toThrow("本地网络权限未授权");
  const mismatch = discover();
  emit("external-opened");
  await expect(mismatch).rejects.toThrow("Unexpected discovery message");
  const retried = discover();
  const servers = [{ id: "pc", name: "开发机", address: "pc.local" }];
  emit("discovered", { servers });
  await expect(retried).resolves.toEqual(servers);
});
