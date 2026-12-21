// @vitest-environment jsdom
import type * as ReactDOMClient from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WebChatProps } from "../../../packages/web/src/chat/index.js";
import { ChatProtocolMismatchError } from "../../../packages/web/src/chat/useAgentConnection.js";
import * as nativeChannel from "../../../android-chat/web/src/native-channel.js";
import { button, click, element, fill, interact } from "./dom.js";

const fixture = vi.hoisted(() => ({
  roots: [] as ReactDOMClient.Root[],
  chat: undefined as WebChatProps | undefined,
  discover: vi.fn<(signal: AbortSignal) => Promise<nativeChannel.LanServer[]>>(),
  connect: vi.fn<(url: string, direct: boolean, signal: AbortSignal) => Promise<object>>(),
  initialize: vi.fn<() => Promise<object>>(),
  modelLevels: vi.fn<() => Promise<object>>(),
  external: vi.fn<(url: string) => Promise<void>>(),
}));

vi.mock("react-dom/client", async (load) => {
  const real = await load<typeof ReactDOMClient>();
  return {
    ...real,
    createRoot(...args: Parameters<typeof real.createRoot>) {
      const root = real.createRoot(...args);
      fixture.roots.push(root);
      return root;
    },
  };
});
vi.mock("../../../packages/web/src/chat/index.js", () => ({
  ChatProtocolMismatchError,
  WebChat(props: WebChatProps) {
    fixture.chat = props;
    return props.connectionSettings;
  },
  getWebChatClientId: () => "android-entry-client",
  initializeChatConnection: fixture.initialize,
}));
vi.mock("@zcode/client/agent", () => ({ createWebChatAgent: (channel: object) => channel }));
vi.mock("../../../android-chat/web/src/native-channel.js", async (load) => ({
  ...(await load<typeof nativeChannel>()),
  connectNativeChannel: fixture.connect,
  discoverLanServers: fixture.discover,
  openNativeExternalLink: fixture.external,
}));

const storageKey = "zcode-android-chat-addresses";
const relay = "https://relay.example.test/";
const lan = { id: "office", name: "办公电脑", address: "http://192.168.1.22:9335/" };
const settings = () => element<HTMLDialogElement>("dialog");
const address = () => element<HTMLInputElement>("#server-address");
const alert = () => element('[role="alert"]').textContent;
const chat = () => fixture.chat!;
const saved = () => JSON.parse(localStorage.getItem(storageKey) ?? "null");

function persist(value: object) {
  localStorage.setItem(storageKey, JSON.stringify(value));
}

function back() {
  if (!("zcodeAndroidBack" in window) || typeof window.zcodeAndroidBack !== "function")
    throw new Error("WebView 未注册系统返回键");
  const callback = window.zcodeAndroidBack;
  return interact(() => callback());
}

async function mount() {
  // The module mounts immediately; evaluate it only after the WebView has restored its preferences.
  await interact(() => import("../../../android-chat/web/src/main.js"));
}

// jsdom versions without native dialog methods still render the real dialog and receive cancel.
const dialogDescriptors = new Map<string, PropertyDescriptor | undefined>();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.innerHTML = '<div id="root"></div>';
  for (const [method, open] of [
    ["showModal", true],
    ["close", false],
  ] as const) {
    if (typeof HTMLDialogElement.prototype[method] === "function") continue;
    dialogDescriptors.set(
      method,
      Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, method),
    );
    Object.defineProperty(HTMLDialogElement.prototype, method, {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = open;
      },
    });
  }
  fixture.discover.mockReset().mockResolvedValue([]);
  fixture.connect.mockReset().mockResolvedValue({});
  fixture.initialize.mockReset().mockResolvedValue({ models: { getModelLevels: fixture.modelLevels } });
  fixture.modelLevels.mockReset().mockResolvedValue({});
  fixture.external.mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  await interact(() => fixture.roots.splice(0).forEach((root) => root.unmount()));
  fixture.chat = undefined;
  Reflect.deleteProperty(window, "zcodeAndroidBack");
  for (const [method, descriptor] of dialogDescriptors) {
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, method, descriptor);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, method);
  }
  dialogDescriptors.clear();
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("损坏的地址配置进入设置；发现故障保留手动入口，切换连接方式不会覆盖未提交地址", async () => {
  localStorage.setItem(storageKey, "{broken");
  fixture.discover.mockRejectedValueOnce(
    new nativeChannel.NativeConnectionError("同一 Wi-Fi 无法发现设备"),
  );
  await mount();
  expect(settings().open).toBe(true);
  expect(element('[role="status"]').textContent).toBe("同一 Wi-Fi 无法发现设备");
  expect(chat().connect).toBeNull();

  await fill(address(), "localhost:9335");
  await click("连接并保存");
  expect(alert()).toContain("手机无法用它连接电脑");
  expect(address().getAttribute("aria-invalid")).toBe("true");
  await click("远程连接");
  await fill(address(), "not a url");
  await click("连接并保存");
  expect(alert()).toContain("请输入 OMP Chat 的根地址");
  await click("局域网");
  expect(address().value).toBe("localhost:9335");
  await click("远程连接");
  expect(address().value).toBe("not a url");
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(fixture.connect).not.toHaveBeenCalled();
  expect(localStorage.getItem(storageKey)).toBe("{broken");
});

it("切换模式和系统返回取消发现；迟到结果不覆盖重新打开的设备列表", async () => {
  const first = Promise.withResolvers<nativeChannel.LanServer[]>();
  const second = Promise.withResolvers<nativeChannel.LanServer[]>();
  fixture.discover
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockResolvedValueOnce([lan]);
  await mount();
  expect(element('[role="status"]').textContent).toBe("正在查找电脑…");
  await click("远程连接");
  expect(fixture.discover.mock.calls[0]?.[0].aborted).toBe(true);
  await click("局域网");
  expect(await back()).toBe(true);
  expect(settings().open).toBe(false);
  expect(fixture.discover.mock.calls[1]?.[0].aborted).toBe(true);
  await click("服务器设置");
  await interact(() => {
    first.resolve([{ ...lan, id: "old", name: "迟到的电脑" }]);
    second.reject(new Error("cancelled"));
  });
  expect(settings().open).toBe(true);
  expect(settings().textContent).not.toContain("迟到的电脑");
  await click("办公电脑192.168.1.22:9335");
  expect(button("连接并保存").disabled).toBe(false);
  await click("手动填写地址");
  await fill(address(), "192.168.1.43:9335");
  await click("连接并保存");
  expect(saved().addresses.lan).toBe("http://192.168.1.43:9335/");
  expect(saved().lanId).toBeUndefined();
  expect(settings().open).toBe(false);
});

it("系统返回取消连接探测；旧请求完成也不能保存或干扰下一次连接", async () => {
  persist({ active: "relay", addresses: { relay } });
  const old = Promise.withResolvers<object>();
  const next = Promise.withResolvers<object>();
  fixture.connect.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
  await mount();
  await click("服务器设置");
  await fill(address(), "https://old.example.test");
  await click("连接并保存");
  expect(address().readOnly).toBe(true);
  const oldSignal = fixture.connect.mock.calls[0]?.[2];
  expect(await back()).toBe(true);
  expect(oldSignal?.aborted).toBe(true);
  expect(settings().open).toBe(false);

  await click("服务器设置");
  expect(address().value).toBe(relay);
  await fill(address(), "https://new.example.test");
  await click("连接并保存");
  await interact(() => old.resolve({}));
  expect(button("正在连接…").disabled).toBe(true);
  expect(saved().addresses.relay).toBe(relay);
  await interact(() => next.resolve({}));
  expect(saved()).toEqual({
    active: "relay",
    addresses: { relay: "https://new.example.test/" },
  });
  expect(settings().open).toBe(false);
  expect(chat().draftScope).toBe("https://new.example.test/");
});

it("握手超时、网络错误和存储失败都保留原地址，并允许重试", async () => {
  persist({ active: "relay", addresses: { relay } });
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  fixture.connect
    .mockImplementationOnce((_url, _direct, signal) => {
      const attempt = Promise.withResolvers<object>();
      signal.addEventListener("abort", () => attempt.reject(signal.reason), { once: true });
      return attempt.promise;
    })
    .mockRejectedValueOnce(new nativeChannel.NativeConnectionError("远程服务不接受连接"));
  fixture.initialize.mockRejectedValueOnce(new Error("private handshake details"));
  await mount();
  await click("服务器设置");
  await fill(address(), "https://replacement.example.test");
  await click("连接并保存");
  await interact(() => deadline.abort());
  expect(alert()).toContain("连接超时");
  expect(alert()).toContain("原连接设置已保留");
  await click("连接并保存");
  expect(alert()).toContain("远程服务不接受连接");
  await click("连接并保存");
  expect(alert()).toContain("未能完成连接");
  expect(alert()).not.toContain("private handshake details");
  fixture.modelLevels.mockRejectedValueOnce(new Error("private model catalog failure"));
  await click("连接并保存");
  expect(alert()).toContain("原连接设置已保留");
  expect(address().value).toBe("https://replacement.example.test");
  expect(saved().addresses.relay).toBe(relay);
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  await click("连接并保存");
  expect(alert()).toContain("无法保存地址");
  expect(settings().open).toBe(true);
  expect(chat().draftScope).toBe(relay);
  expect(saved().addresses.relay).toBe(relay);
  await click("连接并保存");
  expect(settings().open).toBe(false);
  expect(saved().addresses.relay).toBe("https://replacement.example.test/");
});

it("旧页面地址不恢复成 WebSocket；候选协议不匹配时保留当前连接和输入", async () => {
  persist({
    active: "relay",
    addresses: { relay, lan: "http://192.168.1.10:9335/chat" },
    lanId: lan.id,
  });
  await mount();
  const connect = chat().connect;
  fixture.initialize.mockRejectedValueOnce(new ChatProtocolMismatchError());
  await click("服务器设置");
  await click("局域网");
  expect(address().value).toBe("");
  await click("远程连接");
  await fill(address(), "https://old-protocol.example.test/");
  await click("连接并保存");
  expect(alert()).toContain("请安装与电脑端 OMP Chat 配套的版本");
  expect(address().value).toBe("https://old-protocol.example.test/");
  expect(chat().connect).toBe(connect);
  expect(chat().draftScope).toBe(relay);
  expect(saved().addresses.relay).toBe(relay);
});

it("没有可用的已存地址时仍可进入设置，普通发现故障提供手动录入", async () => {
  persist({ active: "relay", addresses: { relay: null, lan: 99 }, lanId: 42 });
  fixture.discover.mockRejectedValueOnce(new Error("internal bridge detail"));
  await mount();
  expect(settings().open).toBe(true);
  expect(button("远程连接").getAttribute("aria-pressed")).toBe("true");
  expect(chat().connect).toBeNull();
  expect(fixture.discover).not.toHaveBeenCalled();
  await click("局域网");
  expect(element('[role="status"]').textContent).toBe("局域网发现不可用，可以手动填写地址。");
  expect(address().value).toBe("");
});

it("保存发现的设备标识；后续设置探测失败不会改变既有文件下载地址", async () => {
  fixture.discover.mockResolvedValue([lan]);
  await mount();
  await click("办公电脑192.168.1.22:9335");
  await click("连接并保存");
  expect(saved()).toEqual({ active: "lan", addresses: { lan: lan.address }, lanId: lan.id });
  expect(chat().draftScope).toBe("lan:office");
  const active = new AbortController();
  await chat().connect!({ clientId: "active-client", signal: active.signal, onClose() {} });
  await click("服务器设置");
  await click("远程连接");
  await fill(address(), "https://unavailable.example.test");
  fixture.initialize.mockRejectedValueOnce(new Error("handshake failed"));
  await click("连接并保存");
  expect(alert()).toContain("原连接设置已保留");
  await chat().downloadPublishedFile!("report");
  expect(fixture.external).toHaveBeenCalledWith(
    "http://192.168.1.22:9335/api/v1/chat/files/report",
  );
  active.abort();
});

it("恢复保存的电脑时按设备标识定位，下载只使用握手完成的地址", async () => {
  persist({
    active: "lan",
    addresses: { lan: "http://192.168.1.10:9335/", relay },
    lanId: lan.id,
  });
  fixture.discover.mockResolvedValueOnce([{ ...lan, id: "other" }]).mockResolvedValueOnce([lan]);
  await mount();
  expect(settings().open).toBe(false);
  expect(chat().draftScope).toBe("lan:office");
  const download = chat().downloadPublishedFile!;
  const connect = chat().connect!;
  const connection = new AbortController();
  const options = { clientId: "restored-client", signal: connection.signal, onClose() {} };
  await expect(download("report")).rejects.toThrow("未连接到聊天服务器");
  await expect(connect(options)).rejects.toThrow("未发现已保存的电脑");
  expect(fixture.connect).not.toHaveBeenCalled();
  const initializing = Promise.withResolvers<object>();
  fixture.initialize.mockReturnValueOnce(initializing.promise);
  const connected = connect(options);
  await expect(download("report")).rejects.toThrow("未连接到聊天服务器");
  initializing.resolve({});
  await connected;
  expect(fixture.connect).toHaveBeenCalledWith(
    "ws://192.168.1.22:9335/ws/chat?clientId=restored-client",
    true,
    connection.signal,
    options.onClose,
    JSON.stringify(["lan", "lan:office"]),
  );
  await download("报告/2026 #1");
  expect(fixture.external).toHaveBeenCalledWith(
    "http://192.168.1.22:9335/api/v1/chat/files/%E6%8A%A5%E5%91%8A%2F2026%20%231",
  );
  expect(chat().publishedFilePreviewUrl?.("report")).toBeUndefined();
  connection.abort();
  await expect(download("report")).rejects.toThrow("未连接到聊天服务器");
  expect(fixture.external).toHaveBeenCalledOnce();
});
