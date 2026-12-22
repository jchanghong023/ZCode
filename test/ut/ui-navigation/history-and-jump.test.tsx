// @vitest-environment jsdom
import { act } from "react";
import { flushSync } from "react-dom";
import { expect, it, vi } from "bun:test";
import { logger } from "../../../packages/ui/src/logger.js";
import {
  bottomButton,
  browser,
  click,
  get,
  mount,
  navigationItem,
  scroll,
  turn,
  turns,
  until,
  wheel,
} from "./fixtures.js";

async function settleTurnBody(beforeLoad?: () => void) {
  await act(async () => {
    beforeLoad?.();
    // Keep the same lazy boundary as the timeline and deliver its completion inside act.
    await import("../../../packages/ui/src/v4/ConversationTurnGroup.js");
  });
}

it("定位发生在实时尾轮的正文延迟挂载前：初始定位尾轮，挂载后定位到确切用户行", async () => {
  const dom = browser();
  dom.heights.set("turn-7", 520);
  const query: { current: ((target: { unitIndex: number; rowId: number }) => void) | null } = {
    current: null,
  };
  const view = mount([...turns(1, 6), ...turn(7, { guided: true, running: true })], {
    scrollToQueryActionRef: query,
  });
  expect(view.viewport.querySelector('[data-row-id="74"]')).toBeNull();
  await settleTurnBody(() => {
    query.current?.({ unitIndex: 6, rowId: 74 });
    expect(view.viewport.scrollTop).toBe(1440);
  });
  await dom.frame(3);
  expect(view.viewport.scrollTop).toBe(1552);
  expect(get(view.viewport, '[data-row-id="74"]').getBoundingClientRect().top).toBe(0);
});

it("两屏前预取；大批前插按原轮次的相对位置补偿，且不重复请求在途页", async () => {
  const dom = browser();
  const onLoadOlder = vi.fn();
  const recent = turns(9, 18);
  const view = mount(recent, {
    totalCount: 54,
    canLoadOlder: true,
    onLoadOlder,
    hideTurnNavigator: true,
  });
  await settleTurnBody();
  await dom.frame(2);
  await act(async () => {
    wheel(view.viewport, -100);
    scroll(view.viewport, 481);
  });
  expect(onLoadOlder).not.toHaveBeenCalled();
  await act(async () => scroll(view.viewport, 433));
  expect(onLoadOlder).toHaveBeenCalledTimes(1);
  view.update({ loadingOlder: true });
  await act(async () => scroll(view.viewport, 390));
  expect(view.viewport.getAttribute("data-loading-older")).toBe("true");
  expect(onLoadOlder).toHaveBeenCalledTimes(1);
  const anchor = '[data-row-id="102"]';
  await until(() => expect(view.viewport.textContent).toContain("问题 10"));
  expect(view.viewport.querySelector(anchor)).not.toBeNull();
  const anchorAtRequest = 240 + 56 - 433;
  expect(get(view.viewport, anchor).getBoundingClientRect().top).toBe(240 + 56 - 390);

  await act(async () =>
    view.update({ rows: [...turns(1, 8), ...recent], canLoadOlder: false, loadingOlder: false }),
  );
  await until(() =>
    expect(get(view.viewport, anchor).getBoundingClientRect().top).toBe(anchorAtRequest),
  );
  expect(view.viewport.scrollTop).toBe(2353);
  expect(bottomButton(view.container)).not.toBeNull();
  expect(onLoadOlder).toHaveBeenCalledTimes(1);
  await act(async () => scroll(view.viewport, 390));
  expect(onLoadOlder).toHaveBeenCalledTimes(1);
});

it("截断窗口只剩常驻尾轮也能请求上一页，前插后保留在长尾轮中的阅读点", async () => {
  const dom = browser();
  dom.heights.set("turn-8", 840);
  const onLoadOlder = vi.fn();
  const recent = turn(8, { guided: true });
  const view = mount(recent, { canLoadOlder: true, totalCount: 24, onLoadOlder });
  await settleTurnBody();
  await dom.frame(2);
  expect(view.viewport.scrollTop).toBe(600);
  await act(async () => {
    wheel(view.viewport, -100);
    scroll(view.viewport, 195);
  });
  expect(onLoadOlder).toHaveBeenCalledTimes(1);
  const footerQuery = get(view.viewport, '[data-row-id="84"]');
  const previousTop = footerQuery.getBoundingClientRect().top;
  await act(async () => view.update({ rows: [...turns(1, 7), ...recent], canLoadOlder: false }));
  expect(footerQuery.getBoundingClientRect().top).toBe(previousTop);
  expect(view.viewport.scrollTop).toBe(1875);
  expect(bottomButton(view.container)).not.toBeNull();
});

it("完整目录前插未由滚动触发的历史时，仍按新旧实际内容高度保持阅读位置", async () => {
  const dom = browser();
  const recent = turns(4, 11);
  const view = mount(recent, { canLoadOlder: true, totalCount: 33, hideTurnNavigator: true });
  await settleTurnBody();
  await dom.frame(2);
  await act(async () => {
    wheel(view.viewport, -120);
    scroll(view.viewport, 750);
  });
  const selector = '[data-row-id="72"]';
  await until(() => expect(get(view.viewport, selector).getBoundingClientRect().top).toBe(26));
  // Older WebViews still need to notify the virtualizer after the same prepend.
  await act(async () => {
    vi.stubGlobal("queueMicrotask", undefined);
    try {
      flushSync(() => view.update({ rows: [...turns(1, 3), ...recent], canLoadOlder: false }));
    } finally {
      vi.unstubAllGlobals();
    }
  });
  expect(get(view.viewport, selector).getBoundingClientRect().top).toBe(26);
  expect(view.viewport.scrollTop).toBe(1470);
});

it("从目录平滑定位同一轮内的引导追问，而不是第一条提问；新内容不夺回位置", async () => {
  const dom = browser();
  const rows = [...turn(1, { guided: true }), ...turns(2, 4)];
  const view = mount(rows);
  await settleTurnBody();
  await dom.frame(2);
  await act(async () => {
    wheel(view.viewport, -100);
    scroll(view.viewport, 100);
  });
  await until(() => expect(view.viewport.querySelector('[data-row-id="14"]')).not.toBeNull());
  const guided = navigationItem(view.container, 14);
  await click(guided);
  expect(dom.calls.at(-1)).toMatchObject({ top: 112, behavior: "smooth" });
  expect(get(view.viewport, '[data-row-id="14"]').getBoundingClientRect().top).toBe(0);
  expect(get(view.viewport, '[data-row-id="12"]').getBoundingClientRect().top).toBe(-56);
  expect(guided.getAttribute("aria-current")).toBe("location");
  view.update({ rows: [...rows, ...turn(5)] });
  expect(view.viewport.scrollTop).toBe(112);
});

it("减少动态效果时先挂载远处虚拟轮，再无动画精确对齐追问", async () => {
  const dom = browser({ reducedMotion: true });
  const view = mount([...turn(1, { guided: true }), ...turns(2, 13)]);
  await settleTurnBody();
  await dom.frame(3);
  expect(view.viewport.scrollTop).toBe(2880);
  expect(view.viewport.querySelector('[data-row-id="14"]')).toBeNull();
  const guided = navigationItem(view.container, 14);
  await click(guided);
  await until(() => expect(view.viewport.querySelector('[data-row-id="14"]')).not.toBeNull());
  await dom.frame(3);
  expect(view.viewport.scrollTop).toBe(112);
  expect(get(view.viewport, '[data-row-id="14"]').getBoundingClientRect().top).toBe(0);
  expect(guided.getAttribute("aria-current")).toBe("location");
  expect(dom.calls.filter((entry) => entry.behavior === "smooth")).toEqual([]);
});

it("宿主的新定位覆盖尚未完成的旧定位，卸载后不会误用失效动作", async () => {
  const dom = browser();
  const query: { current: ((target: { unitIndex: number; rowId: number }) => void) | null } = {
    current: null,
  };
  const bottom: { current: (() => void) | null } = { current: null };
  const view = mount([...turn(1, { guided: true }), ...turns(2, 10)], {
    scrollToQueryActionRef: query,
    scrollToBottomActionRef: bottom,
  });
  await settleTurnBody();
  await dom.frame(2);
  await until(() => expect(view.viewport.querySelector('[data-row-id="92"]')).not.toBeNull());
  await act(async () => {
    query.current?.({ unitIndex: 0, rowId: 14 });
    query.current?.({ unitIndex: 8, rowId: 92 });
  });
  await dom.frame(3);
  expect(view.viewport.scrollTop).toBe(1976);
  expect(get(view.viewport, '[data-row-id="92"]').getBoundingClientRect().top).toBe(0);
  expect(bottomButton(view.container)).not.toBeNull();
  view.unmount();
  expect(query.current).toBeNull();
  expect(bottom.current).toBeNull();
});

it("切到另一会话时作废尚未校正的定位，即使两个会话的 rowId 重叠", async () => {
  const dom = browser();
  const query: { current: ((target: { unitIndex: number; rowId: number }) => void) | null } = {
    current: null,
  };
  const view = mount([...turn(1, { guided: true }), ...turns(2, 10)], {
    scrollToQueryActionRef: query,
  });
  await settleTurnBody();
  await dom.frame(2);
  expect(view.viewport.querySelector('[data-row-id="14"]')).toBeNull();
  await act(async () => {
    query.current?.({ unitIndex: 0, rowId: 14 });
    view.update({ sessionKey: "new", rows: [...turn(1, { guided: true }), ...turns(2, 3)] });
  });
  await dom.frame(3);
  expect(view.viewport.querySelector('[data-row-id="14"]')).not.toBeNull();
  expect(view.viewport.scrollTop).toBe(480);
  expect(bottomButton(view.container)).toBeNull();
});

it("待定位轮在挂载前从投影删除，定位有界超时且用户仍可跳到有效问题", async () => {
  const dom = browser();
  const query: { current: ((target: { unitIndex: number; rowId: number }) => void) | null } = {
    current: null,
  };
  const warn = vi.spyOn(logger, "warn");
  try {
    const view = mount(turns(1, 12), { scrollToQueryActionRef: query });
    await settleTurnBody();
    await dom.frame(2);
    expect(view.viewport.querySelector('[data-row-id="12"]')).toBeNull();
    await act(async () => {
      query.current?.({ unitIndex: 0, rowId: 12 });
      view.update({ rows: turns(2, 12) });
    });
    await dom.frame(20);
    expect(warn).toHaveBeenCalledWith("[v4-turn-navigator] query 锚点挂载超时", {
      rowId: 12,
      unitIndex: 0,
    });
    expect(view.container.querySelector('button[data-query-row-id="12"]')).toBeNull();
    await click(navigationItem(view.container, 22));
    await dom.frame(2);
    expect(get(view.viewport, '[data-row-id="22"]').getBoundingClientRect().top).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
});

it("实时工作时长推进不会滚离读者当前轮；结束后显示稳定的完成状态", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  try {
    const dom = browser();
    const history = turns(1, 4);
    const view = mount([...history, ...turn(5, { running: true })]);
    await settleTurnBody();
    await dom.frame(2);
    const status = '[data-v4-live-tail] [data-zcode-chat-loading-slot] [role="status"]';
    const before = get(view.viewport, status).textContent;
    expect(before).toContain("工作中");
    await act(async () => {
      wheel(view.viewport, -100);
      scroll(view.viewport, 600);
      await vi.advanceTimersByTimeAsync(2000);
    });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    const running = get(view.viewport, status).textContent;
    expect(running).toContain("工作中");
    expect(running).not.toBe(before);
    expect(view.viewport.scrollTop).toBe(600);
    await act(async () => view.update({ rows: [...history, ...turn(5)] }));
    expect(view.viewport.querySelector(status)).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(view.viewport.scrollTop).toBe(600);
    expect(view.viewport.querySelector(status)).toBeNull();
    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});
