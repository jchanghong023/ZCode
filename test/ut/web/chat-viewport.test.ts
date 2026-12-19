// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatViewport } from "../../../packages/web/src/chat/useChatViewport.js";

interface FakeViewport {
  height: number;
  offsetTop: number;
  scale: number;
  listeners: Map<string, Set<() => void>>;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  fire: (type: string) => void;
}

function fakeViewport(height = 812.6, offsetTop = 12.4): FakeViewport {
  const listeners = new Map<string, Set<() => void>>();
  return {
    height,
    offsetTop,
    scale: 1,
    listeners,
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    fire(type) {
      for (const listener of listeners.get(type) ?? []) listener();
    },
  };
}

let narrow: boolean;
let mediaListeners: Set<() => void>;
let viewport: FakeViewport | null;
let rafQueue: Map<number, FrameRequestCallback>;
let rafSequence: number;

function mount(phoneApp: boolean) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let compact = false;
  function Probe() {
    const value = useChatViewport(phoneApp);
    compact = value.compact;
    return createElement("div", { ref: value.shellRef, "data-shell": "true" });
  }
  const render = () =>
    act(() => {
      root.render(createElement(Probe));
    });
  render();
  return {
    container,
    shell: () => container.querySelector("[data-shell]") as HTMLElement,
    compact: () => compact,
    rerender: render,
    unmount: () =>
      act(() => {
        root.unmount();
      }),
  };
}

function runFrame(): void {
  const callbacks = [...rafQueue.values()];
  rafQueue.clear();
  act(() => {
    for (const callback of callbacks) callback(0);
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  narrow = false;
  mediaListeners = new Set();
  viewport = fakeViewport();
  rafQueue = new Map();
  rafSequence = 0;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      media: query,
      matches: narrow,
      addEventListener: (_type: string, listener: () => void) => mediaListeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => mediaListeners.delete(listener),
    }),
  });
  Object.defineProperty(window, "visualViewport", {
    configurable: true,
    get: () => viewport,
  });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = ++rafSequence;
    rafQueue.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    rafQueue.delete(id);
  });
  document.documentElement.removeAttribute("data-chat-compact");
  document.body.replaceChildren();
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-chat-compact");
  document.body.replaceChildren();
});

function fireMediaChange(): void {
  act(() => {
    for (const listener of mediaListeners) listener();
  });
}

describe("useChatViewport 紧凑判定", () => {
  it("宽屏且非手机应用时不紧凑、不写根标记、不订阅视觉视口", () => {
    const view = mount(false);
    expect(view.compact()).toBe(false);
    expect(document.documentElement.hasAttribute("data-chat-compact")).toBe(false);
    expect(viewport!.listeners.size).toBe(0);
    view.unmount();
  });

  it("窄屏媒体查询命中时进入紧凑并同步视觉视口尺寸（取整）", () => {
    narrow = true;
    const view = mount(false);
    expect(view.compact()).toBe(true);
    expect(document.documentElement.hasAttribute("data-chat-compact")).toBe(true);
    expect(view.shell().style.getPropertyValue("--chat-viewport-height")).toBe("813px");
    expect(view.shell().style.getPropertyValue("--chat-viewport-top")).toBe("12px");
    expect(viewport!.listeners.get("resize")?.size).toBe(1);
    expect(viewport!.listeners.get("scroll")?.size).toBe(1);
    view.unmount();
  });

  it("手机应用横屏强制紧凑，媒体查询变化不影响该判定", () => {
    const view = mount(true);
    expect(view.compact()).toBe(true);
    narrow = true;
    fireMediaChange();
    expect(view.compact()).toBe(true);
    narrow = false;
    fireMediaChange();
    expect(view.compact()).toBe(true);
    view.unmount();
  });

  it("媒体查询在窄屏与宽屏间切换时增删根标记，卸载后无标记", () => {
    narrow = true;
    const view = mount(false);
    expect(document.documentElement.hasAttribute("data-chat-compact")).toBe(true);
    narrow = false;
    fireMediaChange();
    expect(view.compact()).toBe(false);
    expect(document.documentElement.hasAttribute("data-chat-compact")).toBe(false);
    narrow = true;
    fireMediaChange();
    expect(document.documentElement.hasAttribute("data-chat-compact")).toBe(true);
    view.unmount();
    expect(document.documentElement.hasAttribute("data-chat-compact")).toBe(false);
  });
});

describe("useChatViewport 视觉视口跟随", () => {
  it("resize 与 scroll 连续触发只排一帧，应用帧内最新尺寸", () => {
    narrow = true;
    const view = mount(false);
    viewport!.height = 400;
    viewport!.fire("resize");
    viewport!.height = 500;
    viewport!.offsetTop = 40;
    viewport!.fire("scroll");
    viewport!.fire("resize");
    expect(rafQueue.size).toBe(1);
    expect(view.shell().style.getPropertyValue("--chat-viewport-height")).toBe("813px");

    runFrame();
    expect(view.shell().style.getPropertyValue("--chat-viewport-height")).toBe("500px");
    expect(view.shell().style.getPropertyValue("--chat-viewport-top")).toBe("40px");
    view.unmount();
  });

  it("尺寸未变化时不重复写样式，仅变化的维度更新", () => {
    narrow = true;
    const view = mount(false);
    const setProperty = vi.spyOn(view.shell().style, "setProperty");
    viewport!.fire("resize");
    runFrame();
    expect(setProperty).not.toHaveBeenCalled();

    viewport!.height = 600;
    viewport!.fire("resize");
    runFrame();
    expect(setProperty).toHaveBeenCalledTimes(1);
    expect(setProperty).toHaveBeenCalledWith("--chat-viewport-height", "600px");
    view.unmount();
  });

  it("缩放手势（scale≠1）时撤下视口变量", () => {
    narrow = true;
    const view = mount(false);
    viewport!.scale = 2;
    viewport!.fire("resize");
    runFrame();
    expect(view.shell().style.getPropertyValue("--chat-viewport-height")).toBe("");
    expect(view.shell().style.getPropertyValue("--chat-viewport-top")).toBe("");
    view.unmount();
  });

  it("缺少 visualViewport 时紧凑布局仍工作且不抛错", () => {
    narrow = true;
    viewport = null;
    const view = mount(false);
    expect(view.compact()).toBe(true);
    expect(view.shell().style.getPropertyValue("--chat-viewport-height")).toBe("");
    view.unmount();
  });

  it("切换回宽屏与卸载都撤销监听、取消待定帧并清样式", () => {
    narrow = true;
    const view = mount(false);
    viewport!.height = 300;
    viewport!.fire("resize");
    expect(rafQueue.size).toBe(1);

    narrow = false;
    fireMediaChange();
    expect(rafQueue.size).toBe(0);
    expect(viewport!.listeners.get("resize")?.size).toBe(0);
    expect(viewport!.listeners.get("scroll")?.size).toBe(0);
    expect(view.shell().style.getPropertyValue("--chat-viewport-height")).toBe("");

    narrow = true;
    fireMediaChange();
    expect(view.shell().style.getPropertyValue("--chat-viewport-height")).toBe("300px");
    const shell = view.shell();
    view.unmount();
    expect(shell.style.getPropertyValue("--chat-viewport-height")).toBe("");
    expect(viewport!.listeners.get("resize")?.size).toBe(0);
  });
});
