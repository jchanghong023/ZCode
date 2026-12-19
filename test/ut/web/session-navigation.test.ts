// @vitest-environment jsdom
import { act, createElement, type TouchEvent as ReactTouchEvent } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionNavigation } from "../../../packages/web/src/chat/useSessionNavigation.js";

type Navigation = ReturnType<typeof useSessionNavigation>;

interface Mount {
  latest: () => Navigation;
  rerender: (props: { compact: boolean; swipe: boolean | undefined }) => void;
  unmount: () => void;
  wrapper: HTMLDivElement;
  main: HTMLElement;
  content: HTMLDivElement;
  openButton: HTMLButtonElement;
  closeButton: HTMLButtonElement;
}

function mount(onOpen: () => void): Mount {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let props = { compact: true, swipe: true as boolean | undefined };
  let latest: Navigation | undefined;
  function Probe() {
    latest = useSessionNavigation(props.compact, props.swipe, onOpen);
    return createElement(
      "div",
      { ...latest.gestures, "data-wrapper": "true" },
      createElement("button", { ref: latest.openSessionsButton }, "打开列表"),
      createElement(
        "main",
        null,
        createElement("button", { ref: latest.closeSessionsButton }, "关闭列表"),
        createElement("div", { "data-content": "true" }, "聊天内容"),
      ),
    );
  }
  const render = () =>
    act(() => {
      root.render(createElement(Probe));
    });
  render();
  const wrapper = container.querySelector("[data-wrapper]") as HTMLDivElement;
  return {
    latest: () => latest!,
    rerender(next) {
      props = next;
      render();
    },
    unmount: () =>
      act(() => {
        root.unmount();
      }),
    wrapper,
    main: container.querySelector("main") as HTMLElement,
    content: container.querySelector("[data-content]") as HTMLDivElement,
    openButton: container.querySelectorAll("button")[0] as HTMLButtonElement,
    closeButton: container.querySelectorAll("button")[1] as HTMLButtonElement,
  };
}

interface FakeTouchEvent {
  target: unknown;
  currentTarget: HTMLElement;
  touches: { clientX: number; clientY: number }[];
  changedTouches: { clientX: number; clientY: number }[];
}

function touchEvent(
  view: Mount,
  target: Element,
  from: { x: number; y: number },
  to?: { x: number; y: number },
): FakeTouchEvent {
  return {
    target,
    currentTarget: view.wrapper,
    // 结束事件里已抬起的触点只剩 changedTouches；测试可再覆写 touches 模拟未抬起。
    touches: to ? [] : [{ clientX: from.x, clientY: from.y }],
    changedTouches: [to ? { clientX: to.x, clientY: to.y } : { clientX: from.x, clientY: from.y }],
  };
}

function start(view: Mount, event: FakeTouchEvent): void {
  const handler = view.latest().gestures.onTouchStartCapture;
  act(() => {
    handler?.(event as unknown as ReactTouchEvent<HTMLDivElement>);
  });
}

function end(view: Mount, event: FakeTouchEvent): void {
  const handler = view.latest().gestures.onTouchEndCapture;
  act(() => {
    handler?.(event as unknown as ReactTouchEvent<HTMLDivElement>);
  });
}

function swipeRight(view: Mount, target: Element, dx: number, dy: number): void {
  start(view, touchEvent(view, target, { x: 10, y: 100 }));
  end(view, touchEvent(view, target, { x: 10, y: 100 }, { x: 10 + dx, y: 100 + dy }));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.replaceChildren();
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("useSessionNavigation 手势开关", () => {
  it("仅在紧凑、开启滑动且列表未打开时提供手势，打开后撤下", () => {
    const onOpen = vi.fn();
    const view = mount(onOpen);
    expect(view.latest().gestures.onTouchStartCapture).toBeTypeOf("function");

    act(() => view.latest().openSessions());
    expect(view.latest().showSessions).toBe(true);
    expect(view.latest().gestures.onTouchStartCapture).toBeUndefined();
    view.unmount();
  });

  it.each([
    [{ compact: false, swipe: true }, "非紧凑布局"],
    [{ compact: true, swipe: undefined }, "未配置滑动开关"],
    [{ compact: true, swipe: false }, "滑动开关关闭"],
  ])("条件 %j（%s）时不提供手势，但程序化打开仍可用", (props, _label) => {
    const onOpen = vi.fn();
    const view = mount(onOpen);
    view.rerender(props);
    expect(view.latest().gestures.onTouchStartCapture).toBeUndefined();

    act(() => view.latest().openSessions());
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(view.latest().showSessions).toBe(true);
    view.unmount();
  });

  it("程序化打开每次都通知宿主，直接设置可见性不通知", () => {
    const onOpen = vi.fn();
    const view = mount(onOpen);
    act(() => view.latest().setShowSessions(true));
    expect(onOpen).not.toHaveBeenCalled();
    act(() => view.latest().openSessions());
    act(() => view.latest().openSessions());
    expect(onOpen).toHaveBeenCalledTimes(2);
    view.unmount();
  });
});

describe("useSessionNavigation 右滑手势", () => {
  it("向右至少 56px 且横向占优时打开列表", () => {
    const onOpen = vi.fn();
    const view = mount(onOpen);
    swipeRight(view, view.content, 56, 27);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(view.latest().showSessions).toBe(true);
    view.unmount();
  });

  it.each([
    [55, 0],
    [56, 28],
    [100, 60],
    [-80, 0],
  ])("位移 dx=%d dy=%d 不构成有效右滑", (dx, dy) => {
    const onOpen = vi.fn();
    const view = mount(onOpen);
    swipeRight(view, view.content, dx, dy);
    expect(onOpen).not.toHaveBeenCalled();
    expect(view.latest().showSessions).toBe(false);
    view.unmount();
  });

  it("没有起始触摸的结束事件不打开，取消后状态清零", () => {
    const onOpen = vi.fn();
    const view = mount(onOpen);
    end(view, touchEvent(view, view.content, { x: 10, y: 100 }, { x: 200, y: 100 }));
    expect(onOpen).not.toHaveBeenCalled();

    start(view, touchEvent(view, view.content, { x: 10, y: 100 }));
    const cancel = view.latest().gestures.onTouchCancelCapture;
    cancel?.({} as ReactTouchEvent<HTMLDivElement>);
    end(view, touchEvent(view, view.content, { x: 10, y: 100 }, { x: 200, y: 100 }));
    expect(onOpen).not.toHaveBeenCalled();
    view.unmount();
  });

  it("多点触摸不记录起点，结束时仍有触点也不判定", () => {
    const onOpen = vi.fn();
    const view = mount(onOpen);
    const multiStart = touchEvent(view, view.content, { x: 10, y: 100 });
    multiStart.touches.push({ clientX: 20, clientY: 100 });
    start(view, multiStart);
    end(view, touchEvent(view, view.content, { x: 10, y: 100 }, { x: 200, y: 100 }));
    expect(onOpen).not.toHaveBeenCalled();

    start(view, touchEvent(view, view.content, { x: 10, y: 100 }));
    const endWithTouch = touchEvent(view, view.content, { x: 10, y: 100 }, { x: 200, y: 100 });
    endWithTouch.touches = [{ clientX: 200, clientY: 100 }];
    end(view, endWithTouch);
    expect(onOpen).not.toHaveBeenCalled();
    view.unmount();
  });

  it.each(["input", "dialog", "composer"])("从 %s 内部开始的手势不打开列表", (kind) => {
    const onOpen = vi.fn();
    const view = mount(onOpen);
    let target: Element;
    if (kind === "input") {
      target = document.createElement("input");
    } else if (kind === "dialog") {
      target = document.createElement("div");
      target.setAttribute("role", "dialog");
    } else {
      target = document.createElement("div");
      target.setAttribute("data-v4-composer-dock-content", "");
    }
    const leaf = document.createElement("span");
    target.append(leaf);
    view.main.append(target);

    swipeRight(view, leaf, 120, 0);
    expect(onOpen).not.toHaveBeenCalled();
    view.unmount();
  });

  it("目标不在主区内、或主区不在当前容器内时不记录手势", () => {
    const onOpen = vi.fn();
    const view = mount(onOpen);
    const outside = document.createElement("div");
    view.wrapper.append(outside);
    swipeRight(view, outside, 120, 0);
    expect(onOpen).not.toHaveBeenCalled();

    const detachedMain = document.createElement("main");
    const inner = document.createElement("span");
    detachedMain.append(inner);
    document.body.append(detachedMain);
    swipeRight(view, inner, 120, 0);
    expect(onOpen).not.toHaveBeenCalled();
    view.unmount();
  });

  it("横向可滚动祖先内的手势保留给内容滚动，hidden 溢出则不拦截", () => {
    const onOpen = vi.fn();
    const view = mount(onOpen);
    const scroller = document.createElement("div");
    scroller.style.overflowX = "auto";
    Object.defineProperties(scroller, {
      scrollWidth: { value: 400, configurable: true },
      clientWidth: { value: 100, configurable: true },
    });
    const leaf = document.createElement("span");
    scroller.append(leaf);
    view.main.append(scroller);

    swipeRight(view, leaf, 120, 0);
    expect(onOpen).not.toHaveBeenCalled();

    scroller.style.overflowX = "hidden";
    swipeRight(view, leaf, 120, 0);
    expect(onOpen).toHaveBeenCalledTimes(1);
    view.unmount();
  });
});

describe("useSessionNavigation 焦点转移", () => {
  it("紧凑模式打开时聚焦关闭按钮，关闭后回到打开按钮", () => {
    const view = mount(vi.fn());
    expect(document.activeElement).not.toBe(view.closeButton);

    act(() => view.latest().openSessions());
    expect(document.activeElement).toBe(view.closeButton);

    act(() => view.latest().setShowSessions(false));
    expect(document.activeElement).toBe(view.openButton);
    view.unmount();
  });

  it("非紧凑模式显隐列表不抢焦点", () => {
    const view = mount(vi.fn());
    view.rerender({ compact: false, swipe: true });
    act(() => view.latest().openSessions());
    expect(document.activeElement).not.toBe(view.closeButton);
    act(() => view.latest().setShowSessions(false));
    expect(document.activeElement).not.toBe(view.openButton);
    view.unmount();
  });

  it("打开期间切到宽屏不回焦，重新紧凑后恢复关闭按钮焦点", () => {
    const view = mount(vi.fn());
    act(() => view.latest().openSessions());
    expect(document.activeElement).toBe(view.closeButton);

    view.rerender({ compact: false, swipe: true });
    expect(document.activeElement).toBe(view.closeButton);

    view.rerender({ compact: true, swipe: true });
    expect(document.activeElement).toBe(view.closeButton);
    view.unmount();
  });
});
