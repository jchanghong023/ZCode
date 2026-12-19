// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../android-chat/web/src/back-navigation.js";

// WebView 从全局回调接收系统返回键。
function back(): boolean {
  if (!("zcodeAndroidBack" in window) || typeof window.zcodeAndroidBack !== "function")
    throw new Error("WebView 未注册系统返回键");
  return window.zcodeAndroidBack();
}
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function runningChat() {
  const input = document.body.appendChild(document.createElement("textarea"));
  const stop = vi.fn((event: KeyboardEvent) => {
    if (event.key === "Escape") event.preventDefault();
  });
  input.addEventListener("keydown", stop);
  input.focus();
  const collapse = document.body.appendChild(document.createElement("button"));
  collapse.setAttribute("data-status-panel-collapse", "");
  vi.spyOn(collapse, "getClientRects").mockReturnValue([
    new DOMRect(0, 0, 50, 30),
  ] as unknown as DOMRectList);
  const hide = vi.fn((event: KeyboardEvent) => {
    if (event.key === "Escape") event.preventDefault();
  });
  collapse.addEventListener("keydown", hide);
  return { input, stop, hide };
}

it("退出确认优先于面板和输入框，不会停止正在生成的内容", () => {
  document.body.innerHTML =
    '<div data-chat-team-exit data-state="open"><button data-chat-team-cancel>取消</button></div>';
  const cancel = vi.fn();
  document.querySelector("button")!.addEventListener("click", cancel);
  const { hide, stop } = runningChat();
  expect(back()).toBe(true);
  expect(cancel).toHaveBeenCalledOnce();
  expect(hide).not.toHaveBeenCalled();
  expect(stop).not.toHaveBeenCalled();
});

it("焦点在正文时先收起面板，焦点在弹层内时先取消弹层", () => {
  const { hide, stop } = runningChat();
  expect(back()).toBe(true);
  expect(hide).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  const menu = document.body.appendChild(document.createElement("div"));
  menu.dataset.state = "open";
  const item = menu.appendChild(document.createElement("button"));
  item.focus();
  const cancel = vi.fn((event: KeyboardEvent) => event.preventDefault());
  menu.addEventListener("keydown", cancel);
  expect(back()).toBe(true);
  expect(cancel).toHaveBeenCalledOnce();
  expect(hide).toHaveBeenCalledOnce();
});

it("原生对话框可以阻止本次关闭；确认后再次返回才关闭", () => {
  const dialog = document.body.appendChild(document.createElement("dialog"));
  dialog.className = "level-dialog";
  dialog.open = true;
  // jsdom 没有实现原生 close；验证 WebView 是否在 cancel 被阻止时仍要求宿主关闭。
  dialog.close = vi.fn();
  dialog.addEventListener("cancel", (event) => event.preventDefault(), { once: true });
  expect(back()).toBe(true);
  expect(dialog.close).not.toHaveBeenCalled();
  expect(back()).toBe(true);
  expect(dialog.close).toHaveBeenCalledOnce();
});

it("隐藏面板不截走侧栏的返回；没有界面消费时交回系统", () => {
  document.body.innerHTML =
    '<button data-status-panel-collapse></button><div class="chat-shell" data-mobile-view="sessions"><div id="chat-sessions"></div></div>';
  const hide = vi.fn((event: Event) => event.preventDefault());
  document.querySelector("button")!.addEventListener("keydown", hide);
  document
    .querySelector("#chat-sessions")!
    .addEventListener("keydown", (event) => event.preventDefault(), { once: true });
  expect(back()).toBe(true);
  expect(back()).toBe(false);
  expect(hide).not.toHaveBeenCalled();
});
