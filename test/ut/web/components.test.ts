// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecentChatDirectory, RecentChatSession } from "@zcode/client/agent";
import { ChatLocalResult } from "../../../packages/web/src/chat/ChatLocalResult.js";
import { ChatRecentSessionGroups } from "../../../packages/web/src/chat/ChatRecentSessionGroups.js";
import {
  EmployeeEntry,
  type EmployeeEntryConnection,
} from "../../../packages/web/src/auth/EmployeeEntry.js";
import { createEmployeeEntry } from "../../../packages/web/src/auth/employeeEntryController.js";
import type { EmployeeEntryContract } from "../../../packages/web/src/auth/contract.js";
import { flush } from "./harness.js";

interface Mounted {
  container: HTMLDivElement;
  unmount: () => void;
  rerender: (element: ReactElement) => void;
}

function mount(element: ReactElement): Mounted {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (node: ReactElement) =>
    act(() => {
      root.render(node);
    });
  render(element);
  return {
    container,
    rerender: render,
    unmount: () =>
      act(() => {
        root.unmount();
      }),
  };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  document.body.replaceChildren();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function session(partial: Partial<RecentChatSession> & { sessionId: string }): RecentChatSession {
  return {
    workspacePath: "/proj",
    workspaceIdentity: "proj:1",
    title: `会话 ${partial.sessionId}`,
    lastActivityAt: new Date(2026, 6, 18, 9, 5).getTime(),
    running: false,
    ...partial,
  };
}

function group(...sessions: RecentChatSession[]): RecentChatDirectory {
  const [first, ...rest] = sessions;
  return { sessions: [first!, ...rest] };
}

describe("ChatRecentSessionGroups", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 18, 15, 0));
  });

  it("桌面分组只反转渲染顺序，根目录显示默认目录，新建任务携带首个来源会话", () => {
    const onCreate = vi.fn();
    const onSelect = vi.fn();
    const view = mount(
      createElement(ChatRecentSessionGroups, {
        groups: [
          group(
            session({ sessionId: "a1", workspacePath: "." }),
            session({ sessionId: "a2", workspacePath: "." }),
          ),
          group(session({ sessionId: "b1", workspacePath: "/beta" })),
        ],
        selectedId: "a2",
        showRunning: true,
        unread: new Set<string>(),
        presentation: "desktop" as const,
        onCreate,
        onSelect,
      }),
    );

    const sections = [...view.container.querySelectorAll("section.directory-group")];
    expect(sections).toHaveLength(2);
    expect(sections[0]?.querySelector("h3")?.textContent).toContain("/beta");
    expect(sections[1]?.querySelector("h3")?.textContent).toContain("默认目录");
    const titles = [...view.container.querySelectorAll("button")].map((b) =>
      b.getAttribute("aria-label"),
    );
    expect(titles).toContain("新建任务：/beta");

    const defaultRows = [...(sections[1]?.querySelectorAll("li button") ?? [])];
    expect(defaultRows.map((b) => b.getAttribute("aria-label"))).toEqual(["会话 a2", "会话 a1"]);

    const createButton = view.container.querySelector('button[aria-label="新建任务：."]');
    act(() => createButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(onCreate).toHaveBeenCalledWith(".", "a1");

    const rowA2 = defaultRows[0]!;
    expect(rowA2.getAttribute("aria-current")).toBe("true");
    act(() => rowA2.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0]?.[0].sessionId).toBe("a2");
    view.unmount();
  });

  it("运行中优先于未阅读展示状态，桌面同时展示本地时间，空标题回退为会话", () => {
    const view = mount(
      createElement(ChatRecentSessionGroups, {
        groups: [
          group(
            session({ sessionId: "run", running: true, title: "" }),
            session({ sessionId: "unread" }),
            session({ sessionId: "plain", lastActivityAt: new Date(2026, 6, 17, 8, 0).getTime() }),
          ),
        ],
        selectedId: undefined,
        showRunning: true,
        unread: new Set(["run", "unread"]),
        presentation: "desktop" as const,
        onCreate: vi.fn(),
        onSelect: vi.fn(),
      }),
    );

    // 组内行倒序渲染：plain → unread → run。
    const rows = [...view.container.querySelectorAll("li")];
    const statuses = rows.map((li) => li.querySelector(".chat-session-status"));
    expect(statuses.map((s) => s?.textContent)).toEqual([undefined, "未阅读", "运行中"]);
    expect(rows[0]?.querySelector("time")?.textContent).toBe("昨天");
    expect(rows[1]?.querySelector(".chat-session-status")?.getAttribute("data-unread")).toBe(
      "true",
    );
    expect(rows[2]?.querySelector(".chat-session-status")?.getAttribute("data-unread")).toBe(
      "false",
    );
    expect(rows[2]?.querySelector("button")?.getAttribute("aria-label")).toBe("会话");
    expect(rows[2]?.querySelector("time")?.textContent).toBe("09:05");
    view.unmount();
  });

  it("不展示运行状态时运行会话回落到未阅读标记", () => {
    const view = mount(
      createElement(ChatRecentSessionGroups, {
        groups: [group(session({ sessionId: "run", running: true }))],
        selectedId: undefined,
        showRunning: false,
        unread: new Set(["run"]),
        presentation: "desktop" as const,
        onCreate: vi.fn(),
        onSelect: vi.fn(),
      }),
    );
    expect(view.container.querySelector(".chat-session-status")?.textContent).toBe("未阅读");
    view.unmount();
  });

  it("手机普通版不展示时间，手机App版有状态时隐藏时间", () => {
    const base = {
      groups: [group(session({ sessionId: "s1" }))],
      selectedId: undefined,
      showRunning: true,
      unread: new Set<string>(),
      onCreate: vi.fn(),
      onSelect: vi.fn(),
    };
    const mobile = mount(
      createElement(ChatRecentSessionGroups, { ...base, presentation: "mobile" as const }),
    );
    expect(mobile.container.querySelector("time")).toBeNull();
    mobile.unmount();

    const phone = mount(
      createElement(ChatRecentSessionGroups, { ...base, presentation: "phoneApp" as const }),
    );
    expect(phone.container.querySelector("time")?.textContent).toBe("09:05");
    phone.unmount();

    const phoneUnread = mount(
      createElement(ChatRecentSessionGroups, {
        ...base,
        presentation: "phoneApp" as const,
        unread: new Set(["s1"]),
      }),
    );
    expect(phoneUnread.container.querySelector("time")).toBeNull();
    expect(phoneUnread.container.querySelector(".chat-session-status")?.textContent).toBe("未阅读");
    phoneUnread.unmount();
  });

  it("无新建入口时保持来源顺序单列表，空分组渲染为空", () => {
    const view = mount(
      createElement(ChatRecentSessionGroups, {
        groups: [group(session({ sessionId: "first" }), session({ sessionId: "second" }))],
        selectedId: undefined,
        showRunning: true,
        unread: new Set<string>(),
        presentation: "desktop" as const,
        onSelect: vi.fn(),
      }),
    );
    const labels = [...view.container.querySelectorAll("li button")].map((b) =>
      b.getAttribute("aria-label"),
    );
    expect(labels).toEqual(["会话 first", "会话 second"]);
    expect(view.container.querySelector("section")).toBeNull();
    view.unmount();

    const empty = mount(
      createElement(ChatRecentSessionGroups, {
        groups: [],
        selectedId: undefined,
        showRunning: true,
        unread: new Set<string>(),
        presentation: "desktop" as const,
        onSelect: vi.fn(),
      }),
    );
    expect(empty.container.querySelector("ul")).toBeNull();
    empty.unmount();
  });

  it("跨过午夜后桌面时间标签从时刻变为昨天", async () => {
    vi.setSystemTime(new Date(2026, 6, 18, 23, 59, 30));
    const view = mount(
      createElement(ChatRecentSessionGroups, {
        groups: [
          group(
            session({ sessionId: "s1", lastActivityAt: new Date(2026, 6, 18, 22, 0).getTime() }),
          ),
        ],
        selectedId: undefined,
        showRunning: true,
        unread: new Set<string>(),
        presentation: "desktop" as const,
        onCreate: vi.fn(),
        onSelect: vi.fn(),
      }),
    );
    expect(view.container.querySelector("time")?.textContent).toBe("22:00");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(view.container.querySelector("time")?.textContent).toBe("昨天");
    view.unmount();
  });
});

describe("ChatLocalResult", () => {
  it("非 session 结果不渲染关闭按钮", () => {
    const view = mount(
      createElement(ChatLocalResult, {
        result: { name: "rename", output: "已改名" },
        focusSelectorOnDismiss: "#composer",
        onDismiss: vi.fn(),
      }),
    );
    expect(view.container.textContent).toContain("/rename");
    expect(view.container.textContent).toContain("已改名");
    expect(view.container.querySelector("button")).toBeNull();
    view.unmount();
  });

  it("键盘关闭（detail=0）把焦点送回编辑区并回调，鼠标关闭不抢焦点", () => {
    const onDismiss = vi.fn();
    const view = mount(
      createElement(
        "main",
        null,
        createElement("button", { id: "composer", type: "button" }, "编辑区"),
        createElement(ChatLocalResult, {
          result: { name: "session", output: "查询结果" },
          focusSelectorOnDismiss: "#composer",
          onDismiss,
        }),
      ),
    );
    const dismiss = view.container.querySelector(".chat-local-command-dismiss");
    expect(dismiss?.getAttribute("aria-label")).toBe("关闭会话查询结果");

    act(() => dismiss?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(document.activeElement?.id).not.toBe("composer");

    act(() => dismiss?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })));
    expect(onDismiss).toHaveBeenCalledTimes(2);
    expect(document.activeElement?.id).toBe("composer");
    view.unmount();
  });
});

describe("EmployeeEntry 登录门禁", () => {
  function stubOwner(initial: Partial<EmployeeEntryContract> = {}): EmployeeEntryContract & {
    listeners: Set<() => void>;
  } {
    const listeners = new Set<() => void>();
    const owner: EmployeeEntryContract & { listeners: Set<() => void> } = {
      employeeNumber: initial.employeeNumber ?? null,
      persistenceError: initial.persistenceError ?? null,
      enter: initial.enter ?? vi.fn(),
      leave: initial.leave ?? vi.fn(),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      listeners,
    };
    return owner;
  }

  function renderEntry(
    owner: EmployeeEntryContract,
    connection: EmployeeEntryConnection | null,
  ): Mounted {
    return mount(
      createElement(EmployeeEntry, {
        owner,
        connection,
        children: createElement("div", { "data-child": "true" }, "工作台内容"),
      }),
    );
  }

  function inputOf(container: HTMLElement): HTMLInputElement {
    return container.querySelector("#aireq-employee-id") as HTMLInputElement;
  }

  function typeInto(input: HTMLInputElement, value: string, paste = false): void {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )!.set!;
    act(() => {
      setter.call(input, value);
      input.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: paste ? "insertFromPaste" : "insertText",
        }),
      );
    });
  }

  function submitForm(container: HTMLElement): void {
    const form = container.querySelector("form")!;
    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  }

  it("未登录显示登录页，输入合法账号提交后进入工作台", async () => {
    const owner = createEmployeeEntry();
    const view = renderEntry(owner, null);
    expect(view.container.querySelector("[data-testid='aireq-entry']")).not.toBeNull();
    expect(view.container.querySelector("[data-child]")).toBeNull();
    const input = inputOf(view.container);
    const submit = view.container.querySelector("button[type='submit']") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    typeInto(input, " A00000001 ");
    expect(
      (view.container.querySelector("button[type='submit']") as HTMLButtonElement).disabled,
    ).toBe(false);

    submitForm(view.container);
    await flush();
    expect(owner.employeeNumber).toBe("a00000001");
    expect(view.container.querySelector("[data-child]")?.textContent).toBe("工作台内容");
    view.unmount();
  });

  it("逐字输入非法账号不立即报错，失焦后显示格式提示，粘贴立即报错", () => {
    const owner = stubOwner();
    const view = renderEntry(owner, null);
    const input = inputOf(view.container);

    typeInto(input, "bad");
    expect(view.container.querySelector("#employee-id-error")).toBeNull();
    act(() => input.blur());
    expect(view.container.querySelector("#employee-id-error")?.textContent).toContain(
      "账号格式不正确。",
    );

    typeInto(input, "still-bad", true);
    expect(view.container.querySelector("#employee-id-error")).not.toBeNull();

    typeInto(input, "a12345678");
    expect(view.container.querySelector("#employee-id-error")).toBeNull();
    view.unmount();
  });

  it("连接中锁定已保存账号并显示连接状态，切换账号退出当前身份", () => {
    const leave = vi.fn();
    const owner = stubOwner({ employeeNumber: "a12345678", leave });
    const view = renderEntry(owner, { status: "connecting" });
    const input = inputOf(view.container);
    expect(input.value).toBe("a12345678");
    expect(input.readOnly).toBe(true);
    expect(view.container.textContent).toContain("正在连接…");
    expect(
      view.container.querySelector("button[type='submit']")?.getAttribute("aria-disabled"),
    ).toBe("true");

    const switchButton = [...view.container.querySelectorAll("button")].find(
      (b) => b.textContent === "切换账号",
    );
    act(() => switchButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(leave).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("连接失败且非准入拒绝时锁定账号并以重连接收，重复提交调用 retry", async () => {
    const retry = vi.fn();
    const owner = stubOwner({ employeeNumber: "a12345678" });
    const view = renderEntry(owner, { status: "failed", message: "连接已断开", retry });
    const input = inputOf(view.container);
    expect(input.readOnly).toBe(true);
    expect(view.container.querySelector("#employee-id-connection-error")?.textContent).toContain(
      "连接已断开",
    );
    const submit = view.container.querySelector("button[type='submit']") as HTMLButtonElement;
    expect(submit.textContent).toBe("重新连接");

    submitForm(view.container);
    await flush();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(owner.enter).not.toHaveBeenCalled();
    view.unmount();
  });

  it("准入拒绝后账号可直接改写且默认全选，改号后提交走进入而非重连", async () => {
    const retry = vi.fn();
    const enter = vi.fn();
    const owner = stubOwner({ employeeNumber: "a12345678", enter });
    const view = renderEntry(owner, {
      status: "failed",
      admissionDenied: true,
      message: "不在白名单",
      retry,
    });
    const input = inputOf(view.container);
    expect(input.readOnly).toBe(false);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
    // 账号未改时仍是重连入口，改号后才切换为重新进入。
    expect(view.container.querySelector("button[type='submit']")?.textContent).toBe("重新连接");

    typeInto(input, "B12345678");
    expect(view.container.querySelector("button[type='submit']")?.textContent).toBe("进入工作台");
    submitForm(view.container);
    await flush();
    expect(enter).toHaveBeenCalledWith("B12345678");
    expect(retry).not.toHaveBeenCalled();
    view.unmount();
  });

  it("进入工作台抛错时展示通用失败提示且不改变登录态", async () => {
    const enter = vi.fn(() => {
      throw new Error("storage exploded");
    });
    const owner = stubOwner({ enter });
    const view = renderEntry(owner, null);
    typeInto(inputOf(view.container), "a12345678");
    submitForm(view.container);
    await flush();
    expect(view.container.textContent).toContain("暂时无法进入工作台，请重试。");
    expect(view.container.querySelector("[data-child]")).toBeNull();
    view.unmount();
  });

  it("保存失败提示在子内容区可见", () => {
    const owner = stubOwner({
      employeeNumber: "a12345678",
      persistenceError: "无法保存当前账号，刷新后可能需要重新输入。",
    });
    const view = renderEntry(owner, null);
    expect(view.container.querySelector("[data-child]")).not.toBeNull();
    expect(view.container.textContent).toContain("无法保存当前账号");
    view.unmount();
  });
});
