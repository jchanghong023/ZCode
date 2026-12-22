// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "bun:test";
import type { ConversationTurnNavigatorHydrationResult } from "../../../packages/ui/src/v4/conversationTurnNavigatorHelpers.js";
import {
  bottomButton,
  browser,
  get,
  mount,
  navigationItem,
  scroll,
  turn,
  turns,
  wheel,
} from "./fixtures.js";

const HISTORY = "[data-v4-timeline-virtual-history]";
const LIVE = "[data-v4-live-tail]";
const DIRECTORY = '[data-testid="v4-turn-navigator"]';

it("追更时实时末轮延迟长高立即贴底；离底阅读时，后续高度变化不拉走视口", async () => {
  const dom = browser();
  const view = mount([...turns(1, 5), ...turn(6, { running: true })]);
  await dom.frame(2);
  const live = get(view.viewport, LIVE);
  expect(view.viewport.scrollTop).toBe(1200);
  dom.heights.set("turn-6", 410);
  await dom.resize(live, "border");
  expect(view.viewport.scrollTop).toBe(1370);
  await act(async () => {
    wheel(view.viewport, -100);
    scroll(view.viewport, 825);
  });
  expect(bottomButton(view.container)).not.toBeNull();
  await dom.resize(live, "rect"); // 重复浏览器通知。
  dom.heights.set("turn-6", 480);
  await dom.resize(live, "rect");
  expect(view.viewport.scrollTop).toBe(825);
  expect(bottomButton(view.container)).not.toBeNull();
});

it("阅读区变窄导致历史换行时先提交虚拟高度，同一帧贴底；只变视口高度也能贴底", async () => {
  const dom = browser();
  const view = mount(turns(1, 7));
  await dom.frame(3);
  const history = get(view.viewport, HISTORY);
  expect(view.viewport.scrollTop).toBe(1440);
  dom.layout.contentWidth = 550;
  dom.heights.set("turn-6", 360);
  await dom.resize(history, "rect");
  expect(view.viewport.scrollHeight).toBe(1800);
  expect(view.viewport.scrollTop).toBe(1560);
  expect(bottomButton(view.container)).toBeNull();
  // 两次随后到达的视口变化，不依赖内容列下帧重新注册。
  dom.layout.height = 180;
  await dom.resize(view.viewport);
  expect(view.viewport.scrollTop).toBe(1620);
  dom.layout.height = 220;
  await dom.resize(view.viewport);
  expect(view.viewport.scrollTop).toBe(1580);
  await dom.frame();
});

it("离底调整列宽时不补偿上方历史的逐批测高，稳定后后续测高重新保护阅读锚点", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const dom = browser();
    const view = mount(turns(1, 9));
    await dom.frame(2);
    await act(async () => {
      wheel(view.viewport, -120);
      scroll(view.viewport, 1040);
    });
    dom.layout.contentWidth = 650;
    const history = get(view.viewport, HISTORY);
    await dom.resize(history);
    const above = get(view.viewport, '[data-turn-id="turn-4"][data-v4-turn-unit]');
    dom.heights.set("turn-4", 310);
    await dom.resize(above);
    expect(view.viewport.scrollTop).toBe(1040);
    dom.layout.contentWidth = 570;
    await dom.resize(history);
    await act(async () => vi.advanceTimersByTimeAsync(240));
    expect(view.viewport.scrollTop).toBe(1040);
    dom.heights.set("turn-4", 295);
    await dom.resize(above);
    expect(view.viewport.scrollTop).toBe(1025);
    expect(bottomButton(view.container)).not.toBeNull();
    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it("列宽稳定期间手动返回最新消息，稳定后重新接住尾轮延迟增高", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const dom = browser();
    const view = mount(turns(1, 7));
    await dom.frame(2);
    const history = get(view.viewport, HISTORY);
    const live = get(view.viewport, LIVE);
    await act(async () => {
      wheel(view.viewport, -100);
      scroll(view.viewport, 900);
    });
    dom.layout.height = 210;
    await dom.resize(view.viewport); // Resize only the viewport while detached.
    expect(view.viewport.scrollTop).toBe(900);
    await dom.resize(history); // Same measurements produce no anchor change.
    expect(view.viewport.scrollTop).toBe(900);
    dom.layout.contentWidth = 600;
    await dom.resize(history);
    await act(async () => bottomButton(view.container)?.click());
    expect(view.viewport.scrollTop).toBe(1470);
    dom.heights.set("turn-7", 340);
    await dom.resize(live);
    expect(view.viewport.scrollTop).toBe(1470);
    await act(async () => vi.advanceTimersByTimeAsync(120));
    expect(view.viewport.scrollTop).toBe(1570);
    expect(bottomButton(view.container)).toBeNull();

    await act(async () => {
      wheel(view.viewport, -100);
      scroll(view.viewport, 950);
    });
    dom.layout.contentWidth = 500;
    await dom.resize(history);
    await act(async () => bottomButton(view.container)?.click());
    dom.layout.height = 180;
    await dom.resize(view.viewport); // Following again cancels the pending width timer.
    expect(view.viewport.scrollTop).toBe(1600);
    view.unmount(); // Resize re-observation was scheduled but has not run.
    await dom.frame(2);
    await act(async () => vi.advanceTimersByTimeAsync(120));
  } finally {
    vi.useRealTimers();
  }
});

it("未提供 ResizeObserver 的 WebView 仍可借窗口 resize 展示和收起问题目录", async () => {
  const dom = browser({ withoutObserver: true });
  dom.layout.width = 720;
  const view = mount(turns(1, 3), { headerSlot: <p>共享记录</p> });
  expect(view.container.querySelector(DIRECTORY)).toBeNull();
  dom.layout.width = 980;
  await act(async () => window.dispatchEvent(new Event("resize")));
  expect(navigationItem(view.container, 12)).not.toBeNull();
  dom.layout.width = 750;
  await act(async () => window.dispatchEvent(new Event("resize")));
  expect(view.container.querySelector(DIRECTORY)).toBeNull();
});

it("目录以真实容器宽度开关，兼容只提供 rect 的旧浏览器和空通知", async () => {
  const dom = browser();
  const view = mount(turns(1, 3));
  const root = get(view.container, "div");
  expect(navigationItem(view.container, 22)).not.toBeNull();
  dom.layout.width = 740;
  await dom.resize(root, "border");
  expect(view.container.querySelector(DIRECTORY)).toBeNull();
  dom.layout.width = 980;
  await dom.resize(root, "rect");
  expect(navigationItem(view.container, 22)).not.toBeNull();
  dom.layout.width = 760;
  await dom.resize(root, "empty");
  expect(view.container.querySelector(DIRECTORY)).toBeNull();
});

it("目录补齐失败走有限退避，停止后只有目录代际变化才重新请求", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const dom = browser();
    const onLoadAllOlder = vi
      .fn<() => Promise<ConversationTurnNavigatorHydrationResult>>()
      .mockResolvedValue({ status: "retryable-failure", logEpoch: "ep" });
    const view = mount(turns(5, 7), { totalCount: 21, canLoadOlder: true, onLoadAllOlder });
    await dom.frame(2);
    expect(onLoadAllOlder).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(249));
    expect(onLoadAllOlder).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(onLoadAllOlder).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(onLoadAllOlder).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTimeAsync(2500));
    view.update({ rows: turns(5, 8), totalCount: 24 });
    expect(onLoadAllOlder).toHaveBeenCalledTimes(3);
    expect(navigationItem(view.container, 82)).not.toBeNull();
    onLoadAllOlder.mockResolvedValue({ status: "not-enough-queries", logEpoch: "ep" });
    view.update({ turnNavigatorDirectoryRevision: 1 });
    await dom.frame();
    expect(onLoadAllOlder).toHaveBeenCalledTimes(4);
    view.update({ rows: turns(5, 9), totalCount: 27 });
    await act(async () => vi.advanceTimersByTimeAsync(2500));
    expect(onLoadAllOlder).toHaveBeenCalledTimes(4);
    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it("目录失效和会话切换取消旧代际重试，忽略晚到结果，当前请求出现 stale 时可随新窗口再探测", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const dom = browser();
    const previous = Promise.withResolvers<ConversationTurnNavigatorHydrationResult>();
    const next = Promise.withResolvers<ConversationTurnNavigatorHydrationResult>();
    const onLoadAllOlder = vi
      .fn<() => Promise<ConversationTurnNavigatorHydrationResult>>()
      .mockResolvedValueOnce({ status: "retryable-failure", logEpoch: "old" })
      .mockReturnValueOnce(previous.promise)
      .mockReturnValueOnce(next.promise)
      .mockResolvedValue({ status: "retryable-failure", logEpoch: "new" });
    const view = mount(turns(5, 7), {
      sessionKey: "old",
      totalCount: 21,
      canLoadOlder: true,
      onLoadAllOlder,
    });
    await dom.frame();
    view.update({ turnNavigatorDirectoryRevision: 1 });
    view.update({ sessionKey: "new" });
    expect(onLoadAllOlder).toHaveBeenCalledTimes(3);
    await act(async () => {
      previous.resolve({ status: "retryable-failure", logEpoch: "old" });
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(onLoadAllOlder).toHaveBeenCalledTimes(3);
    await act(async () => next.resolve({ status: "stale", logEpoch: "new" }));
    view.update({ rows: turns(3, 7), totalCount: 21 });
    expect(onLoadAllOlder).toHaveBeenCalledTimes(4);
    expect(navigationItem(view.container, 32)).not.toBeNull();
    await dom.frame();
    view.unmount();
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(onLoadAllOlder).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});
