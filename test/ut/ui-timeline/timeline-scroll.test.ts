import { describe, expect, it } from "bun:test";
import {
  anchorActionAfterContentChange,
  distanceToBottom,
  historyPrefetchTriggerPx,
  isAtBottom,
  LOAD_OLDER_TRIGGER_PX,
  nextFollowingAfterScroll,
  prependScrollAdjustment,
  prependVirtualAnchorAdjustment,
  reconcileFollowingForContentAnchor,
  resolveFollowingAfterScroll,
  shouldAdjustVirtualizerForItemSizeChange,
  shouldShowBackToBottom,
  shouldTriggerLoadOlder,
  timelineKeyboardScrollIntent,
  timelineTouchScrollIntent,
  timelineWheelScrollIntent,
} from "../../../packages/ui/src/v4/timelineScrollAnchor.js";
import {
  DEFAULT_ROW_HEIGHT_ESTIMATE_PX,
  TimelineRowHeightCache,
} from "../../../packages/ui/src/v4/timelineRowHeightCache.js";

const m = (scrollTop: number, viewportHeight = 500, contentHeight = 2000) => ({
  scrollTop,
  viewportHeight,
  contentHeight,
});

describe("底部距离与跟随态", () => {
  it("distanceToBottom 钳到 0；epsilon 内算贴底、边界含等", () => {
    expect(distanceToBottom(m(1500))).toBe(0);
    expect(distanceToBottom(m(9999))).toBe(0);
    expect(distanceToBottom(m(1000))).toBe(500);
    expect(isAtBottom(m(1452))).toBe(true); // 距底 48 = epsilon
    expect(isAtBottom(m(1451))).toBe(false);
    expect(isAtBottom(m(1498), 5)).toBe(true);
    expect(isAtBottom(m(1490), 5)).toBe(false);
    expect(isAtBottom(m(100, 500, 400))).toBe(true); // 不足一屏
  });

  it("nextFollowingAfterScroll 落点在底才跟随；resolveFollowingAfterScroll 只有 user 来源可改", () => {
    expect(nextFollowingAfterScroll(m(1500))).toBe(true);
    expect(nextFollowingAfterScroll(m(0))).toBe(false);
    expect(resolveFollowingAfterScroll({ following: true, metrics: m(0), source: "user" })).toBe(
      false,
    );
    expect(
      resolveFollowingAfterScroll({ following: true, metrics: m(0), source: "programmatic" }),
    ).toBe(true);
    expect(
      resolveFollowingAfterScroll({ following: false, metrics: m(1500), source: "layout" }),
    ).toBe(false);
    expect(
      resolveFollowingAfterScroll({ following: false, metrics: m(1500), source: "user" }),
    ).toBe(true);
    expect(
      resolveFollowingAfterScroll({
        following: true,
        metrics: m(1499),
        source: "user",
        epsilonPx: 0,
      }),
    ).toBe(false);
  });

  it("内容变化：跟随且非宽度变化才贴底", () => {
    expect(anchorActionAfterContentChange(true)).toBe("stickToBottom");
    expect(anchorActionAfterContentChange(true, true)).toBe("hold");
    expect(anchorActionAfterContentChange(false)).toBe("hold");
  });

  it("回到底部按钮仅在解除跟随且有内容时出现", () => {
    expect(shouldShowBackToBottom(false, 3)).toBe(true);
    expect(shouldShowBackToBottom(false, 0)).toBe(false);
    expect(shouldShowBackToBottom(true, 3)).toBe(false);
  });
});

describe("virtualizer 测高补偿门控", () => {
  it("跟随中/抑制中/宽度变化中不补偿；否则仅补偿已滚过视口顶的项", () => {
    const base = {
      following: false,
      suppressAdjustment: false,
      contentWidthChanging: false,
      itemEnd: 100,
      scrollTop: 200,
    };
    expect(shouldAdjustVirtualizerForItemSizeChange(base)).toBe(true);
    expect(shouldAdjustVirtualizerForItemSizeChange({ ...base, following: true })).toBe(false);
    expect(shouldAdjustVirtualizerForItemSizeChange({ ...base, suppressAdjustment: true })).toBe(
      false,
    );
    expect(shouldAdjustVirtualizerForItemSizeChange({ ...base, contentWidthChanging: true })).toBe(
      false,
    );
    expect(shouldAdjustVirtualizerForItemSizeChange({ ...base, itemEnd: 201 })).toBe(false);
    expect(shouldAdjustVirtualizerForItemSizeChange({ ...base, itemEnd: 200 })).toBe(true);
  });
});

describe("用户滚动意图", () => {
  it("wheel/touch 方向语义相反、零位移为 none", () => {
    expect(timelineWheelScrollIntent(-1)).toBe("awayFromBottom");
    expect(timelineWheelScrollIntent(1)).toBe("towardBottom");
    expect(timelineWheelScrollIntent(0)).toBe("none");
    expect(timelineTouchScrollIntent(100, 150)).toBe("awayFromBottom");
    expect(timelineTouchScrollIntent(150, 100)).toBe("towardBottom");
    expect(timelineTouchScrollIntent(100, 100)).toBe("none");
  });

  it("键盘：方向键/翻页/Home/End/空格（含 shift 反向），可编辑目标内不算滚动", () => {
    const k = (key: string, shiftKey = false, editableTarget = false) =>
      timelineKeyboardScrollIntent({ key, shiftKey, editableTarget });
    expect(k("ArrowUp")).toBe("awayFromBottom");
    expect(k("PageUp")).toBe("awayFromBottom");
    expect(k("Home")).toBe("awayFromBottom");
    expect(k("ArrowDown")).toBe("towardBottom");
    expect(k("End")).toBe("towardBottom");
    expect(k(" ")).toBe("towardBottom");
    expect(k(" ", true)).toBe("awayFromBottom");
    expect(k("a")).toBe("none");
    expect(k("ArrowUp", false, true)).toBe("none");
  });
});

describe("reconcileFollowingForContentAnchor", () => {
  it("明确向上意图立即解除跟随（同帧也不贴底）", () => {
    expect(
      reconcileFollowingForContentAnchor({
        following: true,
        metrics: m(1500),
        lastObservedScrollTop: 1500,
        userScrollIntent: "awayFromBottom",
      }),
    ).toBe(false);
  });

  it("无用户输入（none）保持原跟随态", () => {
    expect(
      reconcileFollowingForContentAnchor({
        following: true,
        metrics: m(0),
        lastObservedScrollTop: 1500,
        userScrollIntent: "none",
      }),
    ).toBe(true);
    expect(
      reconcileFollowingForContentAnchor({
        following: false,
        metrics: m(1500),
        lastObservedScrollTop: 0,
        userScrollIntent: "none",
      }),
    ).toBe(false);
  });

  it("未知/向下意图：落点贴底恢复跟随；未观察到的回退超 epsilon 解除；亚像素回退保持", () => {
    expect(
      reconcileFollowingForContentAnchor({
        following: false,
        metrics: m(1490),
        lastObservedScrollTop: 0,
        userScrollIntent: "towardBottom",
      }),
    ).toBe(true);
    // 默认 unknown（省略 intent）
    expect(
      reconcileFollowingForContentAnchor({
        following: true,
        metrics: m(1000),
        lastObservedScrollTop: 1200,
      }),
    ).toBe(false);
    expect(
      reconcileFollowingForContentAnchor({
        following: true,
        metrics: m(1199),
        lastObservedScrollTop: 1200,
      }),
    ).toBe(true); // 1px < UNOBSERVED epsilon 2
    // 自定义 epsilon 放宽到 300 后同一回退保持跟随。
    expect(
      reconcileFollowingForContentAnchor({
        following: true,
        metrics: m(1000),
        lastObservedScrollTop: 1200,
        scrollEpsilonPx: 300,
      }),
    ).toBe(true);
  });
});

describe("loadOlder 前插锚定", () => {
  it("prependScrollAdjustment 仅首行 rowId 变小且总高增加时返回正平移", () => {
    const input = {
      prevFirstRowId: 100,
      nextFirstRowId: 40,
      prevTotalSize: 1000,
      nextTotalSize: 1600,
    };
    expect(prependScrollAdjustment(input)).toBe(600);
    expect(prependScrollAdjustment({ ...input, nextFirstRowId: 100 })).toBeNull();
    expect(prependScrollAdjustment({ ...input, nextFirstRowId: 101 })).toBeNull();
    expect(prependScrollAdjustment({ ...input, prevFirstRowId: null })).toBeNull();
    expect(prependScrollAdjustment({ ...input, nextFirstRowId: null })).toBeNull();
    expect(prependScrollAdjustment({ ...input, nextTotalSize: 900 })).toBeNull();
    expect(prependScrollAdjustment({ ...input, nextTotalSize: 1000 })).toBeNull();
  });

  it("prependVirtualAnchorAdjustment 按保存偏移算绝对目标减实时 scrollTop；异 key/非有限值 → null", () => {
    const prev = { key: "t1", offsetTop: 120, start: 2000 };
    const next = { key: "t1", offsetTop: 0, start: 2600 };
    expect(prependVirtualAnchorAdjustment(prev, next, 1880)).toBe(600); // 2600-120-1880
    expect(prependVirtualAnchorAdjustment(prev, { ...next, key: "t2" }, 1880)).toBeNull();
    expect(prependVirtualAnchorAdjustment({ ...prev, offsetTop: Number.NaN }, next, 0)).toBeNull();
    expect(prependVirtualAnchorAdjustment(prev, { ...next, start: Infinity }, 0)).toBeNull();
    expect(prependVirtualAnchorAdjustment(prev, next, Number.NaN)).toBeNull();
  });

  it("前插触发阈值：至少 64px、提前两个视口；非法视口高回落 64", () => {
    expect(historyPrefetchTriggerPx(400)).toBe(800);
    expect(historyPrefetchTriggerPx(20)).toBe(LOAD_OLDER_TRIGGER_PX);
    expect(historyPrefetchTriggerPx(0)).toBe(LOAD_OLDER_TRIGGER_PX);
    expect(historyPrefetchTriggerPx(-5)).toBe(LOAD_OLDER_TRIGGER_PX);
    expect(historyPrefetchTriggerPx(Number.NaN)).toBe(LOAD_OLDER_TRIGGER_PX);
  });

  it("shouldTriggerLoadOlder 需可拉、非在途且在阈值内（含界）", () => {
    const base = { scrollTop: 10, canLoadOlder: true, loadingOlder: false };
    expect(shouldTriggerLoadOlder(base)).toBe(true);
    expect(shouldTriggerLoadOlder({ ...base, scrollTop: 64 })).toBe(true);
    expect(shouldTriggerLoadOlder({ ...base, scrollTop: 65 })).toBe(false);
    expect(shouldTriggerLoadOlder({ ...base, canLoadOlder: false })).toBe(false);
    expect(shouldTriggerLoadOlder({ ...base, loadingOlder: true })).toBe(false);
    expect(shouldTriggerLoadOlder({ ...base, scrollTop: 100, triggerPx: 100 })).toBe(true);
  });
});

describe("TimelineRowHeightCache", () => {
  it("测量优先、无测量回落估计（可自定义）、undefined key 回落估计", () => {
    const cache = new TimelineRowHeightCache();
    expect(cache.estimate("a")).toBe(DEFAULT_ROW_HEIGHT_ESTIMATE_PX);
    expect(cache.estimate(undefined)).toBe(DEFAULT_ROW_HEIGHT_ESTIMATE_PX);
    expect(cache.estimate(undefined, 33)).toBe(33);
    cache.set("a", 180);
    cache.set(7, 90);
    expect(cache.get("a")).toBe(180);
    expect(cache.estimate("a", 33)).toBe(180);
    expect(cache.estimate(7)).toBe(90);
    expect(cache.size).toBe(2);
  });

  it("非有限/非正高度不写入；复写更新值", () => {
    const cache = new TimelineRowHeightCache();
    cache.set("a", 0);
    cache.set("a", -10);
    cache.set("a", Number.NaN);
    cache.set("a", Infinity);
    expect(cache.size).toBe(0);
    cache.set("a", 100);
    cache.set("a", 250);
    expect(cache.get("a")).toBe(250);
    expect(cache.size).toBe(1);
  });

  it("LRU 淘汰最久未写入；复写刷新位置使其不被淘汰", () => {
    const cache = new TimelineRowHeightCache(3);
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3);
    cache.set("a", 10); // a 变最新
    cache.set("d", 4); // 淘汰 b
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(10);
    expect(cache.size).toBe(3);
    cache.set("e", 5); // 淘汰 c
    expect(cache.get("c")).toBeUndefined();
  });

  it("上限钳制生效；clear 全清（会话切换）", () => {
    const cache = new TimelineRowHeightCache(2);
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3);
    expect(cache.size).toBe(2);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get("c")).toBeUndefined();
  });
});
