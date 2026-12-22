import { describe, expect, it } from "bun:test";
import {
  buildConversationTurnNavigatorItems,
  createConversationTurnNavigatorItemsSelector,
  createConversationTurnNavigatorQueryRowIdsSelector,
  resolveConversationTurnNavigatorActiveQueryRowId,
  resolveConversationTurnNavigatorActiveUnitIndex,
  resolveConversationTurnNavigatorBarVisualState,
  resolveConversationTurnNavigatorHydrationRetryDelayMs,
  shouldHydrateConversationTurnNavigatorDirectory,
} from "../../../packages/ui/src/v4/conversationTurnNavigatorHelpers.js";
import { text, user } from "./fixtures.js";

const OPTIONS = {
  assistantEmptyPreview: "(empty)",
  assistantRunningPreview: "(running)",
  userFallbackPreview: "(user)",
};

function unit(over: Record<string, unknown> = {}) {
  return {
    key: "t1",
    turnId: "turn-1",
    visibleUserInputs: [user({ rowId: 2 })],
    assistantTextRows: [text({ rowId: 3, turnId: "turn-1" })],
    isRunning: false,
    timelineOnly: false,
    ...over,
  } as never;
}

describe("buildConversationTurnNavigatorItems", () => {
  it("非 realUser 与 timelineOnly 轮不入目录", () => {
    const sys = unit({ visibleUserInputs: [user({ rowId: 2, origin: "mailbox" })] });
    const tl = unit({ key: "t2", timelineOnly: true });
    expect(buildConversationTurnNavigatorItems([sys, tl], OPTIONS)).toEqual([]);
    expect(buildConversationTurnNavigatorItems([], OPTIONS)).toEqual([]);
  });

  it("一轮多条 realUser query 逐条建项：key 用 entityId、unitIndex 为轮下标、running 只标最后一条", () => {
    const u = unit({
      key: "turn-9",
      turnId: "turn-9",
      isRunning: true,
      visibleUserInputs: [
        user({ rowId: 2, entityId: "e1", text: "first" }),
        user({ rowId: 3, origin: "synthetic", text: "sys" }),
        user({ rowId: 4, text: "second" }),
      ],
    });
    const items = buildConversationTurnNavigatorItems([unit(), u], OPTIONS);
    expect(items.map((i) => i.key)).toEqual(["t1:query:2", "turn-9:query:e1", "turn-9:query:4"]);
    expect(items.map((i) => i.unitIndex)).toEqual([0, 1, 1]);
    expect(items.map((i) => i.isRunning)).toEqual([false, false, true]);
    expect(items.map((i) => i.rowId)).toEqual([2, 2, 4]);
  });

  it("assistant 预览三态：有正文拼接、运行中、空", () => {
    const withText = buildConversationTurnNavigatorItems(
      [
        unit({
          assistantTextRows: [text({ rowId: 3, text: "hello" }), text({ rowId: 4, text: "world" })],
        }),
      ],
      OPTIONS,
    )[0]!;
    expect(withText.assistantPreviewKind).toBe("text");
    // 多段正文以段落分隔拼接（段间换行）。
    expect(withText.assistantPreview).toBe("hello\nworld");

    const blankText = buildConversationTurnNavigatorItems(
      [unit({ assistantTextRows: [text({ rowId: 3, text: "  " })] })],
      OPTIONS,
    )[0]!;
    expect(blankText.assistantPreviewKind).toBe("text");
    expect(blankText.assistantPreview).toBe("(empty)"); // 空白正文回落 empty 预览文案

    const running = buildConversationTurnNavigatorItems(
      [unit({ assistantTextRows: [], isRunning: true })],
      OPTIONS,
    )[0]!;
    expect(running).toMatchObject({
      assistantPreviewKind: "running",
      assistantPreview: "(running)",
    });

    const empty = buildConversationTurnNavigatorItems(
      [unit({ assistantTextRows: [], isRunning: false })],
      OPTIONS,
    )[0]!;
    expect(empty).toMatchObject({ assistantPreviewKind: "empty", assistantPreview: "(empty)" });
  });

  it("user 预览：折叠空白、段落上限截断、字符上限截断带省略号、空白回落", () => {
    const previewOf = (value: string, over: Record<string, unknown> = {}) =>
      buildConversationTurnNavigatorItems(
        [unit({ visibleUserInputs: [user({ rowId: 2, text: value })] })],
        { ...OPTIONS, ...over },
      )[0]!.userPreview;

    expect(previewOf("a\t  b\n c")).toBe("a b c");
    expect(previewOf("first\n\nsecond\n\nthird")).toBe("first\nsecond");
    expect(previewOf("first\n\nsecond\n\nthird", { maxPreviewParagraphs: 3 })).toBe(
      "first\nsecond\nthird",
    );
    expect(previewOf("0123456789ABCDEF", { maxPreviewChars: 10 })).toBe("0123456...");
    expect(previewOf("0123456789ABCDEF", { maxPreviewChars: 2 })).toBe("01234..."); // 下限 8
    expect(previewOf("   ")).toBe("(user)");
    expect(previewOf("short")).toBe("short");
  });
});

describe("目录选择器缓存", () => {
  it("queryRowIds：同分区同尾轮成员复用同一 Set；成员不变即便换数组也复用", () => {
    const select = createConversationTurnNavigatorQueryRowIdsSelector();
    const hist = [unit()];
    const tail = [unit({ key: "t2", visibleUserInputs: [user({ rowId: 9 })] })];
    const first = select({ history: hist, tail });
    expect([...first]).toEqual([2, 9]);
    expect(select({ history: hist, tail })).toBe(first);
    // 历史数组换引用但成员相同 → 仍复用原 Set。
    const rebuilt = select({ history: [unit()], tail });
    expect(rebuilt).toBe(first);
    // 尾轮新增 query → 新 Set。
    const grown = select({
      history: hist,
      tail: [unit({ key: "t2", visibleUserInputs: [user({ rowId: 9 }), user({ rowId: 10 })] })],
    });
    expect(grown).not.toBe(first);
    expect([...grown]).toEqual([2, 9, 10]);
  });

  it("items selector：同分区复用数组；尾轮正文越过预览上限变化不换目录；选项变化重建", () => {
    const select = createConversationTurnNavigatorItemsSelector();
    const longA = "x".repeat(300);
    const hist = [unit()];
    const tailUnit = (body: string) =>
      unit({
        key: "tail",
        visibleUserInputs: [user({ rowId: 8, text: "q" })],
        assistantTextRows: [text({ rowId: 9, text: body })],
      });
    const p1 = select({ history: hist, tail: [tailUnit(longA)] }, OPTIONS);
    expect(p1).toHaveLength(2);
    expect(p1[1]!.unitIndex).toBe(1);
    expect(select({ history: hist, tail: [tailUnit(longA)] }, OPTIONS)).toBe(p1);
    // 仅 220 字之后的尾部变化 → 预览不变 → 目录引用不变。
    const longB = `${"x".repeat(250)}different-tail`;
    expect(select({ history: hist, tail: [tailUnit(longB)] }, OPTIONS)).toBe(p1);
    // 预览内变化 → 新数组，但历史项引用保留。
    const changed = select({ history: hist, tail: [tailUnit("changed")] }, OPTIONS);
    expect(changed).not.toBe(p1);
    expect(changed[0]).toBe(p1[0]);
    expect(changed[1]!.assistantPreview).toBe("changed");
    // 选项变化（新对象、同值不失效；值变化失效）。
    expect(select({ history: hist, tail: [tailUnit("changed")] }, { ...OPTIONS })).toBe(changed);
    const narrower = select(
      { history: hist, tail: [tailUnit("changed")] },
      { ...OPTIONS, maxPreviewChars: 8 },
    );
    expect(narrower).not.toBe(changed);
  });
});

describe("活动项解析", () => {
  const items = [{ unitIndex: 0 }, { unitIndex: 0 }, { unitIndex: 2 }, { unitIndex: 5 }] as never;

  it("activeUnitIndex：视口内首个导航轮（距视口顶最近）；空目录 undefined", () => {
    const virtual = [
      { index: 0, start: 0, size: 200 },
      { index: 2, start: 200, size: 200 },
      { index: 5, start: 400, size: 200 },
    ];
    // 视口 250..350：只有轮2与视口相交。
    expect(
      resolveConversationTurnNavigatorActiveUnitIndex({
        items,
        virtualItems: virtual,
        scrollOffsetPx: 250,
        viewportHeightPx: 100,
      }),
    ).toBe(2);
    // 视口 150..450：轮0（距顶 0 因起点在顶之上）优先于轮2。
    expect(
      resolveConversationTurnNavigatorActiveUnitIndex({
        items,
        virtualItems: virtual,
        scrollOffsetPx: 150,
        viewportHeightPx: 300,
      }),
    ).toBe(0);
    expect(
      resolveConversationTurnNavigatorActiveUnitIndex({
        items: [] as never,
        virtualItems: virtual,
        scrollOffsetPx: 0,
        viewportHeightPx: 100,
      }),
    ).toBeUndefined();
  });

  it("activeUnitIndex 回落：相交轮非导航轮取其后首个导航项；无相交虚拟项取首项", () => {
    // 视口只覆盖轮3（非导航轮，导航项 unitIndex 为 0/2/5）→ 取其后 5。
    expect(
      resolveConversationTurnNavigatorActiveUnitIndex({
        items,
        virtualItems: [{ index: 3, start: 600, size: 100 }],
        scrollOffsetPx: 620,
        viewportHeightPx: 50,
      }),
    ).toBe(5);
    // 视口在所有虚拟项之后：无相交 → 首项。
    expect(
      resolveConversationTurnNavigatorActiveUnitIndex({
        items,
        virtualItems: [{ index: 0, start: 0, size: 100 }],
        scrollOffsetPx: 5000,
        viewportHeightPx: 100,
      }),
    ).toBe(0);
  });

  it("activeQueryRowId：视口内取距顶最近（平局小 start/小 rowId）；视口外取之前最后/之后第一", () => {
    const positions = [
      { rowId: 30, start: 300, end: 350 },
      { rowId: 10, start: 100, end: 150 },
      { rowId: 20, start: 200, end: 250 },
    ];
    expect(
      resolveConversationTurnNavigatorActiveQueryRowId({
        positions,
        scrollOffsetPx: 180,
        viewportHeightPx: 100,
      }),
    ).toBe(20);
    expect(
      resolveConversationTurnNavigatorActiveQueryRowId({
        positions: [],
        scrollOffsetPx: 0,
        viewportHeightPx: 100,
      }),
    ).toBeUndefined();
    // 视口 160..170 无相交 → 之前最后一条（start 100, rowId 10）。
    expect(
      resolveConversationTurnNavigatorActiveQueryRowId({
        positions,
        scrollOffsetPx: 160,
        viewportHeightPx: 10,
      }),
    ).toBe(10);
    // 视口在全部之后很远、之前为 start300 → 30。
    expect(
      resolveConversationTurnNavigatorActiveQueryRowId({
        positions,
        scrollOffsetPx: 900,
        viewportHeightPx: 10,
      }),
    ).toBe(30);
    // 视口在全部之前且无 before → 之后第一条（start 最小）。
    expect(
      resolveConversationTurnNavigatorActiveQueryRowId({
        positions,
        scrollOffsetPx: 0,
        viewportHeightPx: 10,
      }),
    ).toBe(10);
  });

  it("query 位置平局：同 start 取较小 rowId（视口内），before 平局取较大 rowId", () => {
    const tied = [
      { rowId: 9, start: 100, end: 120 },
      { rowId: 4, start: 100, end: 120 },
    ];
    expect(
      resolveConversationTurnNavigatorActiveQueryRowId({
        positions: tied,
        scrollOffsetPx: 100,
        viewportHeightPx: 50,
      }),
    ).toBe(4);
    expect(
      resolveConversationTurnNavigatorActiveQueryRowId({
        positions: tied,
        scrollOffsetPx: 500,
        viewportHeightPx: 10,
      }),
    ).toBe(9);
  });
});

describe("条形视觉与补齐策略", () => {
  it("bar visual：焦点峰值/邻近/中段/远处与无焦点", () => {
    const at = (i: number, focus?: number) =>
      resolveConversationTurnNavigatorBarVisualState({ itemIndex: i, visualFocusItemIndex: focus });
    expect(at(3)).toEqual({ colorTone: "muted", opacity: 0.58, scaleX: 1, tone: "idle" });
    expect(at(3, 3)).toEqual({ colorTone: "focus", opacity: 1, scaleX: 2.6, tone: "peak" });
    expect(at(4, 3)).toMatchObject({ tone: "near", opacity: 0.86, scaleX: 1.7 });
    expect(at(1, 3)).toMatchObject({ tone: "mid", opacity: 0.72, scaleX: 1.25 });
    expect(at(9, 3)).toMatchObject({ tone: "idle" });
  });

  it("补齐门槛：宽屏 >=864 且可拉、非在途、有处理器；重试退避 250/1000 后停", () => {
    const base = {
      canLoadOlder: true,
      containerWidthPx: 864,
      hasLoadHandler: true,
      loadingOlder: false,
    };
    expect(shouldHydrateConversationTurnNavigatorDirectory(base)).toBe(true);
    expect(
      shouldHydrateConversationTurnNavigatorDirectory({ ...base, containerWidthPx: 863 }),
    ).toBe(false);
    expect(shouldHydrateConversationTurnNavigatorDirectory({ ...base, loadingOlder: true })).toBe(
      false,
    );
    expect(shouldHydrateConversationTurnNavigatorDirectory({ ...base, canLoadOlder: false })).toBe(
      false,
    );
    expect(
      shouldHydrateConversationTurnNavigatorDirectory({ ...base, hasLoadHandler: false }),
    ).toBe(false);
    expect(resolveConversationTurnNavigatorHydrationRetryDelayMs(1)).toBe(250);
    expect(resolveConversationTurnNavigatorHydrationRetryDelayMs(2)).toBe(1000);
    expect(resolveConversationTurnNavigatorHydrationRetryDelayMs(3)).toBeNull();
    expect(resolveConversationTurnNavigatorHydrationRetryDelayMs(0)).toBeNull();
  });
});
