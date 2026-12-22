// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it } from "bun:test";
import { readChatSessionScrollMemoryState } from "../../../packages/ui/src/lib/chatSessionScrollMemory.js";
import { bottomButton, browser, click, mount, scroll, turns, wheel } from "./fixtures.js";

function readAt(viewport: HTMLElement, top: number) {
  return act(async () => {
    wheel(viewport, -120);
    scroll(viewport, top);
  });
}

describe("时间线滚动记忆", () => {
  it("同一个面板切换会话时保存旧窗口的位置，切回后尊重各自的锚点和贴底状态", async () => {
    const dom = browser();
    const rowsA = turns(1, 8);
    const rowsB = turns(1, 6); // 两会话行号重叠，但滚动记忆不能串。
    const a = "timeline-navigation/scope-a";
    const b = "timeline-navigation/scope-b";
    const view = mount(rowsA, { sessionKey: "a", scrollMemoryKey: a });
    await dom.frame(2);
    expect(view.viewport.scrollTop).toBe(1680);
    await readAt(view.viewport, 410);
    expect(bottomButton(view.container)).not.toBeNull();
    // 在旧 DOM 上发生的最后一次滚动尚未派发 scroll，切任务前也必须保存。
    view.viewport.scrollTop = 447;
    view.update({ rows: rowsB, sessionKey: "b", scrollMemoryKey: b });
    await dom.frame(2);
    expect(view.viewport.scrollTop).toBe(1200);
    expect(bottomButton(view.container)).toBeNull();
    expect(readChatSessionScrollMemoryState(a)).toMatchObject({
      scrollTop: 447,
      wasPinnedToBottom: false,
      scrollHeight: 1920,
    });

    view.update({ rows: rowsA, sessionKey: "a", scrollMemoryKey: a });
    expect(view.viewport.scrollTop).toBe(447);
    await dom.frame(2);
    expect(view.viewport.scrollTop).toBe(447);
    expect(bottomButton(view.container)).not.toBeNull();

    view.update({ rows: turns(1, 9), sessionKey: "b", scrollMemoryKey: b });
    await dom.frame(2);
    expect(view.viewport.scrollTop).toBe(1920);
    expect(bottomButton(view.container)).toBeNull();
  });

  it("空 lease 和截断尾窗不会抹掉历史锚点，补齐后恢复且不再用旧位置覆盖新滚动", async () => {
    const dom = browser();
    const rows = turns(1, 12);
    const key = "timeline-navigation/cold-lease";
    const view = mount(rows, {
      sessionKey: "origin",
      scrollMemoryKey: key,
      hideTurnNavigator: true,
    });
    await dom.frame(2);
    await readAt(view.viewport, 1510);
    view.update({ rows: [], sessionKey: "draft", scrollMemoryKey: null });
    view.update({ rows: [], sessionKey: "origin", scrollMemoryKey: key });
    expect(view.viewport.scrollTop).toBe(0);
    expect(bottomButton(view.container)).toBeNull();
    await dom.frame(2);
    view.update({ rows: [], sessionKey: "draft", scrollMemoryKey: null });
    expect(readChatSessionScrollMemoryState(key)).toMatchObject({
      scrollTop: 1510,
      wasPinnedToBottom: false,
    });

    view.update({
      rows: turns(10, 12),
      totalCount: rows.length,
      canLoadOlder: true,
      sessionKey: "origin",
      scrollMemoryKey: key,
    });
    await dom.frame(2);
    expect(view.viewport.scrollTop).toBe(480);
    expect(bottomButton(view.container)).not.toBeNull();
    view.update({ rows, canLoadOlder: false });
    await dom.frame(3);
    expect(view.viewport.scrollTop).toBe(1510);
    expect(bottomButton(view.container)).not.toBeNull();
    await readAt(view.viewport, 1290);
    view.update({ rows: turns(1, 13) });
    await dom.frame(3);
    expect(view.viewport.scrollTop).toBe(1290);
  });

  it("无更早历史的权威新窗口可释放无法达到的锚点，不会在后续长高时偷偷重放", async () => {
    const dom = browser();
    const key = "timeline-navigation/deleted-history";
    const view = mount(turns(1, 12), { scrollMemoryKey: key });
    await dom.frame(2);
    await readAt(view.viewport, 1600);
    view.update({ rows: [], sessionKey: "draft", scrollMemoryKey: null });
    view.update({
      rows: turns(9, 12),
      totalCount: 36,
      canLoadOlder: true,
      sessionKey: "navigation-session",
      scrollMemoryKey: key,
    });
    await dom.frame(3);
    expect(view.viewport.scrollTop).toBe(720);
    view.update({ rows: turns(10, 12), canLoadOlder: false });
    await dom.frame(3);
    expect(view.viewport.scrollTop).toBe(480);
    view.update({ rows: turns(10, 19) });
    await dom.frame(3);
    expect(view.viewport.scrollTop).toBe(480);
    expect(bottomButton(view.container)).not.toBeNull();
    view.unmount();
    expect(readChatSessionScrollMemoryState(key)).toMatchObject({
      scrollTop: 480,
      wasPinnedToBottom: false,
    });
  });

  it("用户在恢复校正帧之前移动滚动条时，后到的测量和历史不得夺回位置", async () => {
    const dom = browser();
    const key = "timeline-navigation/interrupt-restore";
    const view = mount(turns(1, 10), { scrollMemoryKey: key });
    await dom.frame(2);
    await readAt(view.viewport, 1450);
    view.update({ rows: [], sessionKey: "draft", scrollMemoryKey: null });
    view.update({
      rows: turns(6, 10),
      totalCount: 30,
      canLoadOlder: true,
      sessionKey: "navigation-session",
      scrollMemoryKey: key,
    });
    expect(view.viewport.scrollTop).toBe(960);
    await readAt(view.viewport, 525);
    await dom.frame(3);
    expect(view.viewport.scrollTop).toBe(525);
    expect(readChatSessionScrollMemoryState(key)).toMatchObject({
      scrollTop: 525,
      wasPinnedToBottom: false,
    });
    // 追更时必须保住用户新落点（不能继续等待已取消的恢复）。
    view.update({ rows: turns(6, 11), totalCount: 33 });
    await dom.frame(3);
    expect(view.viewport.scrollTop).toBe(525);
    await click(bottomButton(view.container)!);
    expect(view.viewport.scrollTop).toBe(1200);
    expect(readChatSessionScrollMemoryState(key)).toMatchObject({
      scrollTop: 1200,
      wasPinnedToBottom: true,
    });
  });

  it("历史正文下一帧才恢复高度时，校正恢复原始像素，不把临时钳位值保存为最终锚点", async () => {
    const dom = browser();
    const key = "timeline-navigation/frame-correction";
    const rows = turns(1, 7);
    dom.heights.set("turn-7", 660);
    const view = mount(rows, { scrollMemoryKey: key });
    await dom.frame(2);
    await readAt(view.viewport, 1620);
    view.update({ rows: [], sessionKey: "draft", scrollMemoryKey: null });
    dom.heights.delete("turn-7");
    view.update({ rows, sessionKey: "navigation-session", scrollMemoryKey: key });
    expect(view.viewport.scrollTop).toBe(1440);
    dom.heights.set("turn-7", 660);
    await dom.frame(3);
    expect(view.viewport.scrollTop).toBe(1620);
    expect(bottomButton(view.container)).not.toBeNull();
    view.unmount();
    expect(readChatSessionScrollMemoryState(key)).toMatchObject({
      scrollTop: 1620,
      wasPinnedToBottom: false,
    });
  });

  it("按立即回到底部后立刻离开，未来回到会话时定位到新的最新消息", async () => {
    const dom = browser();
    const key = "timeline-navigation/return-to-latest";
    const view = mount(turns(1, 5), {
      scrollMemoryKey: key,
      bottomDock: <button>发送</button>,
      separateBottomDock: true,
    });
    await dom.frame(2);
    await readAt(view.viewport, 250);
    const button = bottomButton(view.container)!;
    expect(view.viewport.contains(button)).toBe(false);
    act(() => {
      button.click();
    });
    view.update({ rows: [], scrollMemoryKey: null, sessionKey: "draft" });
    expect(readChatSessionScrollMemoryState(key)).toMatchObject({ wasPinnedToBottom: true });
    view.update({ rows: turns(1, 7), scrollMemoryKey: key, sessionKey: "navigation-session" });
    await dom.frame(2);
    expect(view.viewport.scrollTop).toBe(1440);
    expect(bottomButton(view.container)).toBeNull();
  });
});
