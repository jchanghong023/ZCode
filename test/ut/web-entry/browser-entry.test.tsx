// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://workbench.example.test/"}
import type { ReactNode } from "react";
import type * as ReactDOMClient from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type { WebSocketConnectionOptions } from "../../../packages/client/src/channelWebSocket.js";
import { EMPLOYEE_ENTRY_STORAGE_KEY } from "../../../packages/web/src/auth/employeeEntryController.js";
import type { ChatConnectionFactory } from "../../../packages/web/src/chat/useAgentConnection.js";
import type * as WebPlatform from "../../../packages/web/src/platform/index.js";
import { click, element, fill, interact } from "./dom.js";

type Services = { workspace: string };
const fixture = vi.hoisted(() => ({
  roots: [] as ReactDOMClient.Root[],
  connect: vi.fn<(url: string, options: WebSocketConnectionOptions) => Promise<Services>>(),
  discuss: vi.fn<(url: string, options: WebSocketConnectionOptions) => Promise<never>>(),
  discussion: undefined as ChatConnectionFactory | undefined,
  fetch: vi.fn<(...args: Parameters<typeof fetch>) => Promise<Response>>(),
  diagnostic: vi.fn(),
  zoom: vi.fn(),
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
vi.mock("@zcode/ui", () => ({
  getV4ClientId: () => "workbench-client",
  loadPerformanceMode: () => true,
  logger: { info: vi.fn(), warn: vi.fn() },
}));
vi.mock("../../../packages/ui/src/openWorkspacePageThemeHero.js", () => ({
  ThemeHeroVisual: () => null,
}));
vi.mock("../../../packages/ui/src/useTheme.js", () => ({
  DEFAULT_AIREQ_THEME: "light",
  useTheme: () => ({ theme: "light" }),
}));
vi.mock("@zcode/client/aireq", () => ({
  connectViaWebSocket: fixture.connect,
  connectFreeDiscussion: fixture.discuss,
}));
vi.mock("../../../packages/web/src/chat/FreeDiscussion.js", () => ({
  FreeDiscussion({ connect }: { connect: ChatConnectionFactory }) {
    fixture.discussion = connect;
    return null;
  },
}));
vi.mock("../../../packages/web/src/chat/useAgentConnection.js", () => ({
  initializeChatConnection: vi.fn(),
  observeAgentConnection: (_page: string, connect: ChatConnectionFactory) => connect,
}));
vi.mock("../../../packages/web/src/platform/index.js", async (load) => ({
  ...(await load<typeof WebPlatform>()),
  createWebPlatform: () => ({ changeInterfaceZoom: fixture.zoom }),
  reportWebConnectionDiagnostic: fixture.diagnostic,
}));
vi.mock("../../../packages/ui/src/aireq/index.js", () => ({
  // The workbench owns draft editing; this consumer reveals whether the entry replaces its DOM.
  AIReqApplication({
    operator,
    services,
    connected,
    freeDiscussion,
  }: {
    operator: { employeeNumber: string; leave(): void };
    services: Services;
    connected: boolean;
    freeDiscussion(active: boolean, newSessionKey: number, theme: string): ReactNode;
  }) {
    return (
      <main>
        <h1>
          {services.workspace}：{operator.employeeNumber}
        </h1>
        <p>{connected ? "工作台在线" : "工作台离线"}</p>
        <label>
          需求草稿
          <textarea />
        </label>
        <button type="button" onClick={operator.leave}>
          离开工作台
        </button>
        {freeDiscussion(true, 0, "aireq-cobalt")}
      </main>
    );
  },
}));

const firstEmployee = "a00000001";
const nextEmployee = "a00000002";
const account = () => element<HTMLInputElement>("#aireq-employee-id");
const content = () => document.body.textContent;
const notice = () => element('[role="alert"]').textContent;
const online = () => interact(() => window.dispatchEvent(new Event("online")));
const advance = (ms: number) => interact(() => vi.advanceTimersByTimeAsync(ms));
const listenerTypes = ["keydown", "storage", "online"];
let entryListeners: { type: string; listener: EventListenerOrEventListenerObject }[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE__", "");
  vi.useFakeTimers();
  document.body.innerHTML = '<div id="root"></div>';
  fixture.connect.mockReset();
  fixture.discuss.mockReset();
  fixture.discussion = undefined;
  fixture.fetch.mockReset().mockResolvedValue(new Response(null, { status: 503 }));
  fixture.diagnostic.mockReset();
  fixture.zoom.mockReset();
  vi.stubGlobal("fetch", fixture.fetch);
  entryListeners = [];
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((...args: Parameters<typeof add>) => {
    const [type, listener, options] = args;
    if (listenerTypes.includes(type)) entryListeners.push({ type, listener });
    add(type, listener, options);
  });
});

afterEach(async () => {
  await interact(() => fixture.roots.splice(0).forEach((root) => root.unmount()));
  for (const { type, listener } of entryListeners) window.removeEventListener(type, listener);
  window.history.replaceState(null, "", "/");
  document.body.replaceChildren();
  document.title = "";
  localStorage.clear();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function mount(employeeNumber?: string) {
  if (employeeNumber) localStorage.setItem(EMPLOYEE_ENTRY_STORAGE_KEY, employeeNumber);
  // Entry execution mounts immediately, so evaluate it only after the tab is initialized.
  await interact(() => import("../../../packages/web/src/main.js"));
}

function attempt(index: number) {
  const call = fixture.connect.mock.calls[index];
  if (!call) throw new Error(`Missing connection attempt ${index}`);
  return { url: new URL(call[0]), options: call[1] };
}

function socket(index: number) {
  const ws = { close: vi.fn() };
  attempt(index).options.onOpenSocket!(ws as unknown as WebSocket);
  return ws;
}

function close(index: number, code: number) {
  return interact(() =>
    attempt(index).options.onClose!({ code, wasClean: code === 1000, reason: "" }),
  );
}

it("从工号入口建立同源连接；退出后忽略已离开工作台的关闭与恢复事件", async () => {
  const ready = Promise.withResolvers<Services>();
  fixture.connect.mockReturnValueOnce(ready.promise);
  await mount();
  expect(document.title).toBe("AIReq · 工号入口");
  expect(fixture.connect).not.toHaveBeenCalled();
  await fill(account(), "A00000001");
  await click("进入工作台");
  expect(document.title).toBe("AIReq · 正在连接");
  expect(account().readOnly).toBe(true);
  const { url, options } = attempt(0);
  expect(url.origin).toBe(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}`);
  expect(url.pathname).toBe("/ws");
  expect(url.searchParams.get("employeeId")).toBe(firstEmployee);
  expect(url.searchParams.get("clientId")).toBe("workbench-client");
  expect(url.searchParams.get("pageId")).toBeTruthy();
  socket(0);
  await interact(() => ready.resolve({ workspace: "需求目录" }));
  expect(document.title).toBe("AIReq · 需求管理");
  expect(content()).toContain(`需求目录：${firstEmployee}`);

  await click("离开工作台");
  expect(localStorage.getItem(EMPLOYEE_ENTRY_STORAGE_KEY)).toBeNull();
  expect(options.signal?.aborted).toBe(true);
  await close(0, 1006);
  await online();
  await advance(60_000);
  expect(document.title).toBe("AIReq · 工号入口");
  expect(content()).not.toContain("需求目录");
  expect(fixture.connect).toHaveBeenCalledOnce();
});

it("讨论连接使用同一标签页身份和当前账号，但保留讨论客户端的标识和取消信号", async () => {
  fixture.connect.mockResolvedValueOnce({ workspace: "需求目录" });
  fixture.discuss.mockRejectedValueOnce(new Error("discussion transport unavailable"));
  await mount(firstEmployee);
  const controller = new AbortController();
  const onClose = vi.fn();
  await expect(
    fixture.discussion!({
      clientId: "discussion-client",
      signal: controller.signal,
      onClose,
    }),
  ).rejects.toThrow("discussion transport unavailable");
  const [rawUrl, options] = fixture.discuss.mock.calls[0]!;
  const url = new URL(rawUrl);
  expect(`${url.origin}${url.pathname}`).toBe(`${attempt(0).url.origin}/ws`);
  expect(url.searchParams.get("pageId")).toBe(attempt(0).url.searchParams.get("pageId"));
  expect(url.searchParams.get("employeeId")).toBe(firstEmployee);
  expect(url.searchParams.get("clientId")).toBe("discussion-client");
  expect(options).toEqual({ signal: controller.signal, onClose });
});

it("旧身份结束时清除工作台写入的对象定位，其他参数不变", async () => {
  fixture.connect.mockResolvedValue({ workspace: "目录" });
  await mount(firstEmployee);
  await interact(() => {
    window.history.replaceState(
      { aiReqBackendId: JSON.stringify(["aireq", "workbench-client", firstEmployee]) },
      "",
      "/?aireqProject=p1&aireqRelease=r1&aireqIr=IR1&aireqSr=SR1&aireqAgent=requirements&keep=1#part",
    );
    localStorage.setItem(EMPLOYEE_ENTRY_STORAGE_KEY, nextEmployee);
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: EMPLOYEE_ENTRY_STORAGE_KEY,
        oldValue: firstEmployee,
        newValue: nextEmployee,
        storageArea: localStorage,
      }),
    );
  });
  // 换号后旧地址不再被新账号当成分享链接，其他地址参数保持不变。
  expect(window.location.pathname).toBe("/");
  expect(window.location.search).toBe("?keep=1");
  expect(window.location.hash).toBe("#part");
  expect(content()).toContain(`目录：${nextEmployee}`);

  await interact(() => {
    window.history.replaceState(
      { aiReqBackendId: JSON.stringify(["aireq", "workbench-client", nextEmployee]) },
      "",
      "/?aireqProject=p1&aireqIr=IR1&keep=1",
    );
    localStorage.removeItem(EMPLOYEE_ENTRY_STORAGE_KEY);
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: EMPLOYEE_ENTRY_STORAGE_KEY,
        oldValue: nextEmployee,
        newValue: null,
        storageArea: localStorage,
      }),
    );
  });
  expect(window.location.search).toBe("?keep=1");
  expect(document.title).toBe("AIReq · 工号入口");
});

it("未登录的显式分享链接在进入账号后仍保留对象目标", async () => {
  fixture.connect.mockResolvedValue({ workspace: "目录" });
  window.history.replaceState(null, "", "/?aireqProject=p1&aireqIr=IR1&keep=1");
  await mount();
  expect(document.title).toBe("AIReq · 工号入口");
  await fill(account(), firstEmployee);
  await click("进入工作台");
  expect(content()).toContain(`目录：${firstEmployee}`);
  expect(window.location.search).toBe("?aireqProject=p1&aireqIr=IR1&keep=1");
});

it("同账号刷新保留历史槽对象定位，从旧账号历史槽登录其他账号时不继承", async () => {
  fixture.connect.mockResolvedValue({ workspace: "目录" });
  const slot = (employeeNumber: string) => ({
    aiReqBackendId: JSON.stringify(["aireq", "workbench-client", employeeNumber]),
  });
  window.history.replaceState(slot(firstEmployee), "", "/?aireqProject=p1&aireqIr=IR1&keep=1");
  await mount(firstEmployee);
  expect(content()).toContain(`目录：${firstEmployee}`);
  expect(window.location.search).toBe("?aireqProject=p1&aireqIr=IR1&keep=1");

  await interact(() => {
    localStorage.removeItem(EMPLOYEE_ENTRY_STORAGE_KEY);
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: EMPLOYEE_ENTRY_STORAGE_KEY,
        oldValue: firstEmployee,
        newValue: null,
        storageArea: localStorage,
      }),
    );
  });
  expect(document.title).toBe("AIReq · 工号入口");
  // 模拟退出后浏览器后退到旧账号写入的历史槽，再在入口登录另一账号。
  window.history.replaceState(slot(firstEmployee), "", "/?aireqProject=p1&aireqIr=IR1&keep=1");
  await fill(account(), nextEmployee);
  await click("进入工作台");
  expect(content()).toContain(`目录：${nextEmployee}`);
  expect(window.location.search).toBe("?keep=1");
});

it("跨标签换账号会撤销握手；旧 socket 和迟到服务不能覆盖新工号工作台", async () => {
  const old = Promise.withResolvers<Services>();
  fixture.connect.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ workspace: "新目录" });
  await mount(firstEmployee);
  await interact(() => {
    localStorage.setItem(EMPLOYEE_ENTRY_STORAGE_KEY, nextEmployee);
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: EMPLOYEE_ENTRY_STORAGE_KEY,
        oldValue: firstEmployee,
        newValue: nextEmployee,
        storageArea: localStorage,
      }),
    );
  });
  expect(attempt(0).options.signal?.aborted).toBe(true);
  expect(attempt(1).url.searchParams.get("employeeId")).toBe(nextEmployee);
  expect(attempt(1).url.searchParams.get("pageId")).toBe(attempt(0).url.searchParams.get("pageId"));
  expect(socket(0).close).toHaveBeenCalledOnce();
  await interact(() => old.resolve({ workspace: "旧目录" }));
  await close(0, 4003);
  expect(content()).toContain(`新目录：${nextEmployee}`);
  expect(content()).not.toContain("旧目录");
  expect(document.title).toBe("AIReq · 需求管理");
});

it.each(["websocket", "http"])(
  "白名单拒绝（%s）不会联网自动重试，用户可以改工号",
  async (source) => {
    const rejected = Promise.withResolvers<Services>();
    fixture.connect
      .mockReturnValueOnce(rejected.promise)
      .mockResolvedValueOnce({ workspace: "已准入" });
    if (source === "http")
      fixture.fetch.mockResolvedValueOnce(
        Response.json(
          {
            error: { code: "NOT_ALLOWLISTED" },
          },
          { status: 403 },
        ),
      );
    await mount(firstEmployee);
    if (source === "websocket") await close(0, 4003);
    await interact(() => rejected.reject(new Error("WebSocket upgrade refused")));
    expect(notice()).toContain("当前账号未加入系统白名单");
    expect(account().readOnly).toBe(false);
    if (source === "http") {
      const [url, request] = fixture.fetch.mock.calls[0]!;
      expect(String(url)).toContain(`${location.origin}/ws?employeeId=${firstEmployee}`);
      expect(request?.cache).toBe("no-store");
    } else {
      expect(fixture.fetch).not.toHaveBeenCalled();
    }
    await online();
    await advance(60_000);
    expect(fixture.connect).toHaveBeenCalledOnce();
    await fill(account(), nextEmployee);
    await click("进入工作台");
    expect(content()).toContain(`已准入：${nextEmployee}`);
  },
);

it("运行中收到白名单撤销时退出旧工作台，只能由用户显式重试", async () => {
  fixture.connect
    .mockResolvedValueOnce({ workspace: "原目录" })
    .mockResolvedValueOnce({ workspace: "恢复的目录" });
  await mount(firstEmployee);
  socket(0);
  await close(0, 4003);
  expect(notice()).toContain("当前账号未加入系统白名单");
  expect(document.querySelector("textarea")).toBeNull();
  await online();
  await advance(30_000);
  expect(fixture.connect).toHaveBeenCalledOnce();
  expect(fixture.fetch).not.toHaveBeenCalled();
  await click("重新连接");
  expect(content()).toContain(`恢复的目录：${firstEmployee}`);
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it("握手前关闭不会展示未就绪工作台；探测超时后能通过联网事件恢复", async () => {
  const first = Promise.withResolvers<Services>();
  const probe = Promise.withResolvers<Response>();
  fixture.connect
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ workspace: "恢复后的目录" });
  fixture.fetch.mockImplementationOnce((_url, init) => {
    init?.signal?.addEventListener("abort", () => probe.reject(init.signal?.reason), {
      once: true,
    });
    return probe.promise;
  });
  await mount(firstEmployee);
  socket(0);
  await close(0, 1006);
  await interact(() => first.resolve({ workspace: "未就绪目录" }));
  await online();
  expect(fixture.connect).toHaveBeenCalledOnce();
  expect(content()).not.toContain("未就绪目录");
  await advance(1999);
  expect(document.title).toBe("AIReq · 正在连接");
  await advance(1);
  expect(document.title).toBe("AIReq · 连接失败");
  expect(notice()).toContain("请检查网络后重新连接");
  await online();
  expect(content()).toContain("恢复后的目录");
  expect(fixture.connect).toHaveBeenCalledTimes(2);
});

it("探测升级失败期间切换账号会取消旧 HTTP 请求，迟到的拒绝不能覆盖新工作台", async () => {
  const probe = Promise.withResolvers<Response>();
  fixture.connect
    .mockRejectedValueOnce(new Error("upgrade failed"))
    .mockResolvedValueOnce({ workspace: "新工作台" });
  fixture.fetch.mockReturnValueOnce(probe.promise);
  await mount(firstEmployee);
  const oldSignal = fixture.fetch.mock.calls[0]?.[1]?.signal;
  expect(oldSignal?.aborted).toBe(false);
  await click("切换账号");
  expect(oldSignal?.aborted).toBe(true);
  await fill(account(), nextEmployee);
  await click("进入工作台");
  await interact(() =>
    probe.resolve(Response.json({ error: { code: "NOT_ALLOWLISTED" } }, { status: 403 })),
  );
  expect(content()).toContain(`新工作台：${nextEmployee}`);
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it("自动恢复会逐级退避，耗尽后手动重连仍保留离线期间编辑的草稿", async () => {
  fixture.connect
    .mockResolvedValueOnce({ workspace: "原目录" })
    .mockRejectedValue(new Error("offline"));
  await mount(firstEmployee);
  socket(0);
  const draft = element<HTMLTextAreaElement>("textarea");
  await fill(draft, "未发送的需求草稿");
  await close(0, 1006);
  expect(document.title).toBe("AIReq · 连接中断");
  expect(content()).toContain("工作台离线");
  expect(notice()).toContain("正在重新连接");
  await online();
  expect(fixture.connect).toHaveBeenCalledOnce();

  const delays = [500, 1000, 2000, 4000, 8000, 15000, 30000];
  for (const [index, delay] of delays.entries()) {
    await advance(delay - 1);
    expect(fixture.connect).toHaveBeenCalledTimes(index + 1);
    await advance(1);
    expect(fixture.connect).toHaveBeenCalledTimes(index + 2);
  }
  expect(notice()).toContain("服务暂时不可用");
  await advance(60_000);
  expect(fixture.connect).toHaveBeenCalledTimes(8);
  await fill(draft, `${draft.value}，离线补充`);
  fixture.connect.mockResolvedValueOnce({ workspace: "更新目录" });
  await click("重新连接");
  expect(content()).toContain("更新目录");
  expect(content()).toContain("工作台在线");
  expect(element<HTMLTextAreaElement>("textarea").value).toBe("未发送的需求草稿，离线补充");
  expect(document.querySelector('[role="alert"]')).toBeNull();
  await close(0, 4003);
  expect(document.title).toBe("AIReq · 需求管理");
});

it("工作台多次连接仍只处理一次缩放快捷键，且尊重平台和已消费的事件", async () => {
  fixture.connect.mockResolvedValue({ workspace: "目录" });
  await mount(firstEmployee);
  socket(0);
  await close(0, 1000);
  await advance(500);
  expect(fixture.connect).toHaveBeenCalledTimes(2);
  const key = (value: string, modifiers: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { key: value, cancelable: true, ...modifiers });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  expect(key("+", { ctrlKey: true, altKey: true })).toBe(false);
  expect(key("=", { metaKey: true })).toBe(false);
  expect(key("=", { ctrlKey: true })).toBe(true);
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  expect(key("-", { ctrlKey: true, metaKey: true })).toBe(false);
  const prevented = new KeyboardEvent("keydown", { key: "-", metaKey: true, cancelable: true });
  prevented.preventDefault();
  window.dispatchEvent(prevented);
  expect(key("-", { metaKey: true })).toBe(true);
  expect(key("0", { metaKey: true })).toBe(true);
  expect(fixture.zoom.mock.calls).toEqual([["in"], ["out"], ["reset"]]);
});
