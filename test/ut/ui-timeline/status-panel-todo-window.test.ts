import { describe, expect, it } from "bun:test";
import { getStatusPanelTodoFocusWindow } from "../../../packages/ui/src/v4/ConversationStatusPanel.js";

const items = (spec: string) =>
  spec.split("").map((ch, i) => ({
    id: `i${i}`,
    content: `task ${i}`,
    status: ch === "c" ? "completed" : ch === "r" ? "inProgress" : "pending",
  })) as never;

const ids = (list: readonly { id: string }[]) => list.map((i) => i.id);

describe("getStatusPanelTodoFocusWindow", () => {
  it("不超过 6 项不压缩：全部为焦点项、原引用不变", () => {
    const list = items("cprpcp");
    const window = getStatusPanelTodoFocusWindow(list);
    expect(window.compact).toBe(false);
    expect(window.focusItems).toBe(list);
    expect(window.precedingItems).toEqual([]);
    expect(window.followingItems).toEqual([]);
    expect(getStatusPanelTodoFocusWindow([])).toMatchObject({ compact: false, focusItems: [] });
  });

  it("超过 6 项：聚焦进行中项并向前回补至三条窗口（近末尾）", () => {
    // 进行中在 index 5/7：窗口回补到 [4,5,6]，后续为空。
    const nearEnd = getStatusPanelTodoFocusWindow(items("ccccrcc"));
    expect(nearEnd.compact).toBe(true);
    expect(ids(nearEnd.focusItems)).toEqual(["i4", "i5", "i6"]);
    expect(ids(nearEnd.precedingItems)).toEqual(["i0", "i1", "i2", "i3"]);
    expect(nearEnd.followingItems).toEqual([]);

    // 进行中在中段：窗口 [3,4,5]，前后均有项。
    const mid = getStatusPanelTodoFocusWindow(items("cccrcccc"));
    expect(ids(mid.focusItems)).toEqual(["i3", "i4", "i5"]);
    expect(ids(mid.precedingItems)).toEqual(["i0", "i1", "i2"]);
    expect(ids(mid.followingItems)).toEqual(["i6", "i7"]);

    const atStart = getStatusPanelTodoFocusWindow(items("rccccccc"));
    expect(ids(atStart.focusItems)).toEqual(["i0", "i1", "i2"]);
    expect(atStart.precedingItems).toEqual([]);
    expect(ids(atStart.followingItems)).toEqual(["i3", "i4", "i5", "i6", "i7"]);
  });

  it("无进行中取首个未完成；全完成取末尾三条", () => {
    const firstOpen = getStatusPanelTodoFocusWindow(items("ccpccccc"));
    expect(ids(firstOpen.focusItems)).toEqual(["i2", "i3", "i4"]);
    expect(ids(firstOpen.precedingItems)).toEqual(["i0", "i1"]);

    const allDone = getStatusPanelTodoFocusWindow(items("cccccccc"));
    expect(ids(allDone.focusItems)).toEqual(["i5", "i6", "i7"]);
    expect(allDone.followingItems).toEqual([]);
    expect(ids(allDone.precedingItems)).toEqual(["i0", "i1", "i2", "i3", "i4"]);
  });

  it("恰好 7 项压缩：进行中在末项时窗口为最后三条", () => {
    const window = getStatusPanelTodoFocusWindow(items("ccccccr"));
    expect(window.compact).toBe(true);
    expect(ids(window.focusItems)).toEqual(["i4", "i5", "i6"]);
    expect(window.followingItems).toEqual([]);
  });
});
