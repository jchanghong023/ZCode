// @vitest-environment jsdom
import { act } from "react";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "bun:test";
import type {
  ConversationRow,
  QueueItem,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { ConversationTimeline } from "../../../packages/ui/src/v4/ConversationTimeline.js";
// 本组验证行内容而非加载占位。预加载真实行模块，避免并发冷编译耗尽首条消息的断言时间。
import "../../../packages/ui/src/v4/ConversationTurnGroup.js";
import {
  click,
  dispatch,
  header,
  makeContext,
  renderWith,
  stubLayout,
  stubMatchMedia,
  stubResizeObserver,
  text,
  until,
  user,
  wrap,
} from "./helpers.js";

beforeAll(() => {
  stubMatchMedia(false);
  stubResizeObserver();
  stubLayout({ width: 1280, height: 600 });
});

function turnRows(
  turn: string,
  base: number,
  question: string,
  answer: string,
  answerState: "complete" | "streaming" = "complete",
) {
  return [
    header({ rowId: base, turnId: turn, state: "completedSuccess", startedAt: 1000 }),
    user({ rowId: base + 1, turnId: turn, text: question }),
    text({
      rowId: base + 2,
      turnId: turn,
      text: answer,
      state: answerState,
      entityId: `ent-${base}`,
    }),
  ];
}

function scrollEl(container: HTMLElement): HTMLElement {
  return container.querySelector('[data-testid="v4-timeline"]') as HTMLElement;
}

function setScrollMetrics(el: HTMLElement, metrics: { scrollHeight: number; scrollTop: number }) {
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    get: () => metrics.scrollHeight,
  });
  el.scrollTop = metrics.scrollTop;
}

function renderTimeline(
  rows: ConversationRow[],
  over: Partial<Parameters<typeof ConversationTimeline>[0]> = {},
) {
  return renderWith(
    <ConversationTimeline
      rows={rows}
      totalCount={rows.length}
      sessionKey="session-1"
      rowContext={makeContext()}
      {...over}
    />,
  );
}

describe("ConversationTimeline 空态与背景槽", () => {
  it("无行时显示空状态且不渲染消息层", () => {
    const { container } = renderTimeline([], { emptyState: <div>草稿问候语</div> });
    expect(container.textContent).toContain("草稿问候语");
    expect(container.querySelector('[data-v4-timeline-message-layer="true"]')).toBeNull();
    const scroller = scrollEl(container);
    expect(scroller.getAttribute("data-row-count")).toBe("0");
    expect(scroller.getAttribute("data-render-unit-count")).toBe("0");
    expect(scroller.getAttribute("data-loading-older")).toBe("false");
  });

  it("有 headerSlot 时无行也显示槽内容且不显示空状态", () => {
    const { container } = renderTimeline([], {
      emptyState: <div>不应出现的空状态</div>,
      headerSlot: <div>分享导入的只读块</div>,
    });
    expect(container.textContent).toContain("分享导入的只读块");
    expect(container.textContent).not.toContain("不应出现的空状态");
    expect(container.querySelector('[data-v4-timeline-message-layer="true"]')).not.toBeNull();
  });

  it("有行时空状态让位给真实消息", async () => {
    const { container } = renderTimeline(turnRows("t1", 1, "第一问", "第一答"), {
      emptyState: <div>草稿问候语</div>,
    });
    await until(() => expect(container.textContent).toContain("第一答"));
    expect(container.textContent).not.toContain("草稿问候语");
  });
});

describe("ConversationTimeline 行渲染", () => {
  it("多轮行全部渲染，最后一轮走直播尾层、更早轮次走虚拟历史", async () => {
    const rows = [
      ...turnRows("t1", 1, "第一问", "第一答"),
      ...turnRows("t2", 11, "第二问", "第二答"),
      ...turnRows("t3", 21, "第三问", "第三答"),
    ];
    const { container } = renderTimeline(rows);
    await until(() => expect(container.textContent).toContain("第三答"));
    const scroller = scrollEl(container);
    expect(scroller.getAttribute("data-row-count")).toBe("9");
    expect(scroller.getAttribute("data-render-unit-count")).toBe("3");
    expect(container.textContent).toContain("第一答");
    expect(container.textContent).toContain("第二答");
    expect(container.textContent).toContain("第三答");
    const live = container.querySelector('[data-v4-live-tail="true"]')!;
    expect(live.getAttribute("data-turn-id")).toBe("t3");
    expect(live.textContent).toContain("第三答");
    const virtual = container.querySelector('[data-v4-timeline-virtual-history="true"]')!;
    expect(virtual.textContent).toContain("第一答");
  });

  it("总行数大于窗口时暴露截断诊断且首轮不再承接顶部留白", async () => {
    const rows = turnRows("t1", 1, "窗口里的问题", "窗口里的回答");
    const { container } = renderTimeline(rows, { totalCount: 99, canLoadOlder: true });
    await until(() => expect(container.textContent).toContain("窗口里的回答"));
    const scroller = scrollEl(container);
    expect(scroller.getAttribute("data-total-row-count")).toBe("99");
    expect(scroller.getAttribute("data-window-row-count")).toBe("3");
    expect(container.textContent).toContain("窗口里的回答");
  });

  it("切换 sessionKey 并换行时旧会话内容消失新内容出现", async () => {
    const first = renderTimeline(turnRows("old", 1, "旧会话问题", "旧会话回答"), {
      sessionKey: "sess-old",
    });
    await until(() => expect(first.container.textContent).toContain("旧会话回答"));
    first.rerender(
      wrap(
        <ConversationTimeline
          rows={turnRows("new", 101, "新会话问题", "新会话回答")}
          totalCount={3}
          sessionKey="sess-new"
          rowContext={makeContext()}
        />,
      ),
    );
    await until(() => expect(first.container.textContent).toContain("新会话回答"));
    expect(first.container.textContent).not.toContain("旧会话回答");
  });

  it("流式文本在完成态后获得复制入口", async () => {
    const streaming = renderTimeline(turnRows("t1", 1, "问题", "流式回答中", "streaming"));
    await until(() => expect(streaming.container.textContent).toContain("流式回答中"));
    expect(streaming.container.querySelector('[data-v4-message-actions="assistant"]')).toBeNull();

    const doneRows = turnRows("t1", 1, "问题", "流式回答中", "complete");
    streaming.rerender(
      wrap(
        <ConversationTimeline
          rows={doneRows}
          totalCount={3}
          sessionKey="session-1"
          rowContext={makeContext()}
        />,
      ),
    );
    await until(() =>
      expect(
        streaming.container.querySelector('[data-v4-message-actions="assistant"]'),
      ).not.toBeNull(),
    );
  });

  it("运行中的直播尾轮带运行标记并显示加载指示", async () => {
    const rows = [
      header({ rowId: 1, turnId: "t1", state: "running", startedAt: 1000 }),
      user({ rowId: 2, turnId: "t1", text: "正在跑的问题" }),
    ];
    const { container } = renderTimeline(rows);
    await until(() =>
      expect(container.querySelector('[data-testid="chat-loading"]')).not.toBeNull(),
    );
    const live = container.querySelector('[data-v4-live-tail="true"]')!;
    expect(live.getAttribute("data-v4-running-live-tail")).toBe("true");
  });

  it("待引导项显示在消息流之后并带等待状态", async () => {
    const guide = {
      queueItemId: "q1",
      text: "补充的引导消息",
      sourceCommandId: "cmd-q1",
      clientId: "client-1",
      admittedAt: 5000,
      order: { admissionSeq: 0 },
      dispatch: { state: "queued" },
    } as unknown as QueueItem;
    const { container } = renderTimeline(turnRows("t1", 1, "原问题", "原回答"), {
      pendingGuides: [guide],
    });
    await until(() =>
      expect(container.querySelector('[data-v4-pending-guide-list="true"]')).not.toBeNull(),
    );
    const list = container.querySelector('[data-v4-pending-guide-list="true"]')!;
    expect(list).not.toBeNull();
    expect(list.textContent).toContain("补充的引导消息");
    expect(list.textContent).toContain("等待引导当前任务…");
  });

  it("自定义内容列宽应用到消息列", async () => {
    const { container } = renderTimeline(turnRows("t1", 1, "问题", "回答"), {
      contentWidthClassName: "w-[42rem]",
    });
    await until(() => expect(container.textContent).toContain("回答"));
    const live = container.querySelector('[data-v4-live-tail="true"]')!;
    expect(live.className).toContain("w-[42rem]");
  });
});

describe("ConversationTimeline 输入坞", () => {
  it("底部坞默认在滚动区内粘性定位，separateBottomDock 时移出滚动区", () => {
    const props = {
      rows: turnRows("t1", 1, "问题", "回答"),
      totalCount: 3,
      sessionKey: "session-1",
      rowContext: makeContext(),
      bottomDock: <div>输入框坞</div>,
    };
    const { container, rerender } = renderWith(<ConversationTimeline {...props} />);
    const selector = '[data-v4-composer-dock="true"]';
    const dockInside = container.querySelector(selector)!;
    expect(scrollEl(container).contains(dockInside)).toBe(true);
    expect(dockInside.className).toContain("sticky");

    rerender(wrap(<ConversationTimeline {...props} separateBottomDock />));
    const dockOutside = container.querySelector(selector)!;
    expect(scrollEl(container).contains(dockOutside)).toBe(false);
    expect(dockOutside.className).toContain("shrink-0");
  });

  it("草稿居中布局同时呈现空状态与坞，正式行到达后空状态消失", async () => {
    const view = renderTimeline([], {
      emptyState: <div>草稿问候语块</div>,
      bottomDock: <div>草稿输入坞</div>,
      centerEmptyStateWithDock: true,
    });
    expect(view.container.textContent).toContain("草稿问候语块");
    expect(view.container.textContent).toContain("草稿输入坞");

    view.rerender(
      wrap(
        <ConversationTimeline
          rows={turnRows("t1", 1, "问题", "回答")}
          totalCount={3}
          sessionKey="session-draft"
          rowContext={makeContext()}
          emptyState={<div>草稿问候语块</div>}
          bottomDock={<div>草稿输入坞</div>}
          centerEmptyStateWithDock
        />,
      ),
    );
    await until(() => expect(view.container.textContent).toContain("回答"));
    expect(view.container.textContent).not.toContain("草稿问候语块");
    expect(view.container.textContent).toContain("草稿输入坞");
    expect(view.container.textContent).toContain("回答");
  });
});

describe("ConversationTimeline 滚动行为", () => {
  it("离底后可以用可见按钮或宿主动作回到最新消息", async () => {
    const now = Date.now;
    let elapsed = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + elapsed);
    onTestFinished(() => {
      clock.mockRestore();
    });

    const actionRef: { current: (() => void) | null } = { current: null };
    const rows = [
      ...turnRows("t1", 1, "第一问", "第一答"),
      ...turnRows("t2", 11, "第二问", "第二答"),
    ];
    const { container } = renderTimeline(rows, { scrollToBottomActionRef: actionRef });
    await until(() => expect(container.textContent).toContain("第二答"));
    expect(typeof actionRef.current).toBe("function");
    const scroller = scrollEl(container);
    const bottomSelector = '[data-testid="v4-timeline-bottom"]';

    async function scrollAway() {
      // 模拟无先行键鼠事件的原生滚动：让布局滚动保护窗先过期。
      elapsed += 320;
      setScrollMetrics(scroller, { scrollHeight: 10000, scrollTop: 100 });
      await dispatch(scroller, new Event("scroll", { bubbles: true }));
      expect(scroller.getAttribute("data-following")).toBe("false");
    }
    function expectAtBottom() {
      expect(scroller.scrollTop).toBe(10000);
      expect(scroller.getAttribute("data-following")).toBe("true");
      expect(container.querySelector(bottomSelector)).toBeNull();
    }

    await scrollAway();
    const bottomButton = container.querySelector(bottomSelector)!;
    expect(bottomButton.getAttribute("aria-label")).toBe("滚动到底部");
    await click(bottomButton);
    expectAtBottom();

    await scrollAway();
    await act(async () => actionRef.current!());
    expectAtBottom();
  });

  it("宽容器下出现问题导航，hideTurnNavigator 时隐藏", async () => {
    const rows = [
      ...turnRows("t1", 1, "第一问", "第一答"),
      ...turnRows("t2", 11, "第二问", "第二答"),
    ];
    const view = renderTimeline(rows);
    const selector = '[data-testid="v4-turn-navigator"]';
    await until(() => expect(view.container.querySelector(selector)).not.toBeNull());

    view.rerender(
      wrap(
        <ConversationTimeline
          rows={rows}
          totalCount={rows.length}
          sessionKey="session-1"
          rowContext={makeContext()}
          hideTurnNavigator
        />,
      ),
    );
    expect(view.container.querySelector(selector)).toBeNull();
  });

  it("宽容器且可加载更早历史时仅补齐一次完整目录，行更新不重复请求", async () => {
    const onLoadAllOlder = vi.fn(async () => ({ status: "hydrated" as const, logEpoch: "ep1" }));
    const rows = turnRows("t1", 1, "第一问", "第一答");
    const view = renderTimeline(rows, { canLoadOlder: true, totalCount: 99, onLoadAllOlder });
    await until(() => expect(onLoadAllOlder).toHaveBeenCalled());
    expect(onLoadAllOlder).toHaveBeenCalledTimes(1);

    view.rerender(
      wrap(
        <ConversationTimeline
          rows={[...rows, ...turnRows("t2", 11, "第二问", "第二答")]}
          totalCount={99}
          sessionKey="session-1"
          rowContext={makeContext()}
          canLoadOlder
          onLoadAllOlder={onLoadAllOlder}
        />,
      ),
    );
    await until(() => expect(view.container.textContent).toContain("第二答"));
    expect(onLoadAllOlder).toHaveBeenCalledTimes(1);
  });

  it("不可加载更早历史时不请求完整目录", async () => {
    const onLoadAllOlder = vi.fn(async () => ({ status: "hydrated" as const, logEpoch: "ep1" }));
    const { container } = renderTimeline(turnRows("t1", 1, "第一问", "第一答"), {
      canLoadOlder: false,
      onLoadAllOlder,
    });
    await until(() => expect(container.textContent).toContain("第一答"));
    expect(onLoadAllOlder).not.toHaveBeenCalled();
  });
});
