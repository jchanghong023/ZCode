// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ConversationRow } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { ConversationTurnNavigator } from "../../../packages/ui/src/v4/ConversationTurnNavigator.js";
import { createConversationTurnRenderUnitsSelector } from "../../../packages/ui/src/v4/conversationTurnRenderUnits.js";
import type { ConversationTurnRenderUnitsPartition } from "../../../packages/ui/src/v4/conversationTurnRenderUnits.js";
import {
  blurElement,
  click,
  flush,
  focusElement,
  header,
  renderWith,
  stubLayout,
  stubMatchMedia,
  stubResizeObserver,
  text,
  user,
  wrap,
} from "./helpers.js";
import { render } from "../support/render.js";

let motion: { set: (matches: boolean) => void };

beforeAll(() => {
  motion = stubMatchMedia(false);
  stubResizeObserver();
  stubLayout({ width: 1280, height: 600 });
});

function partitionFor(rows: ConversationRow[]): ConversationTurnRenderUnitsPartition {
  const select = createConversationTurnRenderUnitsSelector();
  return select({ history: [], tail: rows }, { nowMs: 5000 } as never);
}

function turn(
  turnId: string,
  base: number,
  question: string,
  answer?: string,
  state: "completedSuccess" | "running" = "completedSuccess",
) {
  return [
    header({ rowId: base, turnId, state, startedAt: 1000 }),
    user({ rowId: base + 1, turnId, text: question }),
    ...(answer ? [text({ rowId: base + 2, turnId, text: answer })] : []),
  ];
}

function navItems(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-testid^="v4-turn-navigator-item"]')];
}

function byIndex(container: HTMLElement, index: number): HTMLElement {
  const el = navItems(container).find((b) => b.getAttribute("data-item-index") === String(index));
  if (!el)
    throw new Error(
      `navigator item ${index} missing: ${navItems(container)
        .map((b) => b.getAttribute("data-testid"))
        .join(",")}`,
    );
  return el;
}

const twoTurns = [
  ...turn("t1", 1, "第一个问题", "第一个回答"),
  ...turn("t2", 11, "第二个问题", "第二个回答"),
];

describe("ConversationTurnNavigator 出现条件", () => {
  it("只有一个真实用户问题时不渲染导航，两个时渲染", async () => {
    const single = renderWith(
      <ConversationTurnNavigator
        renderUnits={partitionFor(turn("t1", 1, "唯一问题", "唯一回答"))}
        scrollOffsetPx={0}
        viewportHeightPx={600}
        virtualItems={[]}
        onJumpToQuery={vi.fn()}
      />,
    );
    await flush(30);
    expect(single.container.querySelector('[data-testid="v4-turn-navigator"]')).toBeNull();

    const double = renderWith(
      <ConversationTurnNavigator
        renderUnits={partitionFor(twoTurns)}
        scrollOffsetPx={0}
        viewportHeightPx={600}
        virtualItems={[]}
        onJumpToQuery={vi.fn()}
      />,
    );
    await flush(60);
    const nav = double.container.querySelector('[data-testid="v4-turn-navigator"]')!;
    expect(nav).not.toBeNull();
    expect(nav.getAttribute("aria-label")).toBe("对话问题导航");
    expect(nav.getAttribute("aria-busy")).toBe("false");
    expect(nav.getAttribute("data-item-count")).toBe("2");
    expect(navItems(double.container)).toHaveLength(2);
  });

  it("非真实用户输入不计入导航目录", async () => {
    const rows = [
      ...turn("t1", 1, "真实问题", "真实回答"),
      header({ rowId: 20, turnId: "t2", state: "completedSuccess" }),
      user({ rowId: 21, turnId: "t2", text: "系统注入的问题", origin: "synthetic" }),
      text({ rowId: 22, turnId: "t2", text: "系统回答" }),
    ];
    const { container } = renderWith(
      <ConversationTurnNavigator
        renderUnits={partitionFor(rows)}
        scrollOffsetPx={0}
        viewportHeightPx={600}
        virtualItems={[]}
        onJumpToQuery={vi.fn()}
      />,
    );
    await flush(40);
    expect(container.querySelector('[data-testid="v4-turn-navigator"]')).toBeNull();
  });

  it("同一轮内的两次真实输入是两个可分别跳转的目录项", async () => {
    const rows = [
      header({ rowId: 1, turnId: "t1", state: "completedSuccess" }),
      user({ rowId: 2, turnId: "t1", text: "第一问" }),
      text({ rowId: 3, turnId: "t1", text: "第一答" }),
      user({ rowId: 4, turnId: "t1", text: "追问一句" }),
      text({ rowId: 5, turnId: "t1", text: "第二答" }),
    ];
    const onJumpToQuery = vi.fn();
    const { container } = renderWith(
      <ConversationTurnNavigator
        renderUnits={partitionFor(rows)}
        scrollOffsetPx={0}
        viewportHeightPx={600}
        virtualItems={[]}
        onJumpToQuery={onJumpToQuery}
      />,
    );
    await flush(60);
    const nav = container.querySelector('[data-testid="v4-turn-navigator"]')!;
    expect(nav.getAttribute("data-item-count")).toBe("2");
    expect(byIndex(container, 0).getAttribute("data-query-row-id")).toBe("2");
    expect(byIndex(container, 1).getAttribute("data-query-row-id")).toBe("4");
    expect(byIndex(container, 1).getAttribute("data-unit-index")).toBe("0");
    await click(byIndex(container, 1));
    expect(onJumpToQuery).toHaveBeenCalledWith({ unitIndex: 0, rowId: 4 }, "smooth");
  });

  it("目录补齐中时导航标记 busy", async () => {
    const { container } = renderWith(
      <ConversationTurnNavigator
        renderUnits={partitionFor(twoTurns)}
        scrollOffsetPx={0}
        viewportHeightPx={600}
        virtualItems={[]}
        isHydratingDirectory
        onJumpToQuery={vi.fn()}
      />,
    );
    await flush(40);
    expect(
      container.querySelector('[data-testid="v4-turn-navigator"]')?.getAttribute("aria-busy"),
    ).toBe("true");
  });
});

describe("ConversationTurnNavigator 跳转与活动项", () => {
  it("普通模式点击平滑跳转，减动效模式点击直接跳转", async () => {
    motion.set(false);
    const onJump = vi.fn();
    const smooth = renderWith(
      <ConversationTurnNavigator
        renderUnits={partitionFor(twoTurns)}
        scrollOffsetPx={0}
        viewportHeightPx={600}
        virtualItems={[]}
        onJumpToQuery={onJump}
      />,
    );
    await flush(60);
    await click(byIndex(smooth.container, 1));
    expect(onJump).toHaveBeenCalledWith({ unitIndex: 1, rowId: 12 }, "smooth");

    motion.set(true);
    const onJumpStill = vi.fn();
    const reduced = renderWith(
      <ConversationTurnNavigator
        renderUnits={partitionFor(twoTurns)}
        scrollOffsetPx={0}
        viewportHeightPx={600}
        virtualItems={[]}
        onJumpToQuery={onJumpStill}
      />,
    );
    await flush(60);
    await click(byIndex(reduced.container, 0));
    expect(onJumpStill).toHaveBeenCalledWith({ unitIndex: 0, rowId: 2 }, "auto");
    motion.set(false);
  });

  it("条目携带位置语义与轮次身份，活动项带 aria-current", async () => {
    const { container } = renderWith(
      <ConversationTurnNavigator
        renderUnits={partitionFor(twoTurns)}
        scrollOffsetPx={0}
        viewportHeightPx={600}
        virtualItems={[]}
        onJumpToQuery={vi.fn()}
      />,
    );
    await flush(60);
    const first = byIndex(container, 0);
    expect(first.getAttribute("aria-label")).toBe("跳转到第 1 条问题");
    expect(first.getAttribute("aria-posinset")).toBe("1");
    expect(first.getAttribute("aria-setsize")).toBe("2");
    expect(first.getAttribute("data-turn-id")).toBe("t1");
    expect(first.getAttribute("data-active")).toBe("true");
    expect(first.getAttribute("aria-current")).toBe("location");
    const second = byIndex(container, 1);
    expect(second.getAttribute("aria-label")).toBe("跳转到第 2 条问题");
    expect(second.getAttribute("data-active")).toBe("false");
    expect(second.getAttribute("aria-current")).toBeNull();
  });

  it("精确 query 锚点优先于滚动位置决定活动项，未知锚点回退滚动轮次", async () => {
    const view = render(
      wrap(
        <ConversationTurnNavigator
          renderUnits={partitionFor(twoTurns)}
          scrollOffsetPx={0}
          viewportHeightPx={600}
          virtualItems={[]}
          activeQueryRowId={12}
          onJumpToQuery={vi.fn()}
        />,
      ),
    );
    await flush(60);
    expect(byIndex(view.container, 1).getAttribute("data-active")).toBe("true");
    expect(byIndex(view.container, 0).getAttribute("data-active")).toBe("false");

    view.rerender(
      wrap(
        <ConversationTurnNavigator
          renderUnits={partitionFor(twoTurns)}
          scrollOffsetPx={0}
          viewportHeightPx={600}
          virtualItems={[{ index: 1, start: 0, size: 200 }]}
          activeQueryRowId={999}
          onJumpToQuery={vi.fn()}
        />,
      ),
    );
    await flush(60);
    expect(byIndex(view.container, 1).getAttribute("data-active")).toBe("true");
  });

  it("无精确锚点时虚拟滚动位置决定活动轮次", async () => {
    const partition = partitionFor(twoTurns);
    const onJump = vi.fn();
    const view = render(
      wrap(
        <ConversationTurnNavigator
          renderUnits={partition}
          scrollOffsetPx={0}
          viewportHeightPx={600}
          virtualItems={[{ index: 0, start: 0, size: 200 }]}
          onJumpToQuery={onJump}
        />,
      ),
    );
    await flush(60);
    expect(byIndex(view.container, 0).getAttribute("data-active")).toBe("true");

    view.rerender(
      wrap(
        <ConversationTurnNavigator
          renderUnits={partition}
          scrollOffsetPx={400}
          viewportHeightPx={600}
          virtualItems={[{ index: 1, start: 300, size: 200 }]}
          onJumpToQuery={onJump}
        />,
      ),
    );
    await flush(60);
    expect(byIndex(view.container, 1).getAttribute("data-active")).toBe("true");
    expect(byIndex(view.container, 0).getAttribute("data-active")).toBe("false");
  });

  it("enabled=false 冻结目录更新，恢复后读取最新目录", async () => {
    const onJump = vi.fn();
    const view = render(
      wrap(
        <ConversationTurnNavigator
          renderUnits={partitionFor(twoTurns)}
          scrollOffsetPx={0}
          viewportHeightPx={600}
          virtualItems={[]}
          onJumpToQuery={onJump}
        />,
      ),
    );
    await flush(60);
    expect(
      view.container
        .querySelector('[data-testid="v4-turn-navigator"]')
        ?.getAttribute("data-item-count"),
    ).toBe("2");

    const threeTurns = [...twoTurns, ...turn("t3", 21, "第三个问题", "第三个回答")];
    const frozenPartition = partitionFor(twoTurns);
    view.rerender(
      wrap(
        <ConversationTurnNavigator
          enabled={false}
          renderUnits={frozenPartition}
          scrollOffsetPx={0}
          viewportHeightPx={600}
          virtualItems={[]}
          onJumpToQuery={onJump}
        />,
      ),
    );
    await flush(40);
    view.rerender(
      wrap(
        <ConversationTurnNavigator
          enabled={false}
          renderUnits={partitionFor(threeTurns)}
          scrollOffsetPx={0}
          viewportHeightPx={600}
          virtualItems={[]}
          onJumpToQuery={onJump}
        />,
      ),
    );
    await flush(40);
    expect(
      view.container
        .querySelector('[data-testid="v4-turn-navigator"]')
        ?.getAttribute("data-item-count"),
    ).toBe("2");

    view.rerender(
      wrap(
        <ConversationTurnNavigator
          renderUnits={partitionFor(threeTurns)}
          scrollOffsetPx={0}
          viewportHeightPx={600}
          virtualItems={[]}
          onJumpToQuery={onJump}
        />,
      ),
    );
    await flush(60);
    expect(
      view.container
        .querySelector('[data-testid="v4-turn-navigator"]')
        ?.getAttribute("data-item-count"),
    ).toBe("3");
  });

  it("聚焦条目时邻近条目依次放大，失焦后回到静止态", async () => {
    const rows = [
      ...turn("t1", 1, "问题一", "回答一"),
      ...turn("t2", 11, "问题二", "回答二"),
      ...turn("t3", 21, "问题三", "回答三"),
      ...turn("t4", 31, "问题四", "回答四"),
    ];
    const { container } = renderWith(
      <ConversationTurnNavigator
        renderUnits={partitionFor(rows)}
        scrollOffsetPx={0}
        viewportHeightPx={600}
        virtualItems={[]}
        onJumpToQuery={vi.fn()}
      />,
    );
    await flush(80);
    const target = byIndex(container, 1);
    await focusElement(target);
    await flush(20);
    expect(target.getAttribute("data-visual-tone")).toBe("peak");
    expect(target.getAttribute("data-visual-scale")).toBe("2.6");
    expect(target.getAttribute("data-visual-color-tone")).toBe("focus");
    expect(byIndex(container, 0).getAttribute("data-visual-tone")).toBe("near");
    expect(byIndex(container, 3).getAttribute("data-visual-tone")).toBe("mid");
    expect(byIndex(container, 3).getAttribute("data-visual-scale")).toBe("1.25");

    await blurElement(target);
    await flush(20);
    expect(target.getAttribute("data-visual-tone")).toBe("idle");
  });

  it("运行中的轮次条目标记 running 且条形更不透明", async () => {
    const rows = [
      ...turn("t1", 1, "问题一", "回答一"),
      ...turn("t2", 11, "运行中的问题", undefined, "running"),
    ];
    const { container } = renderWith(
      <ConversationTurnNavigator
        renderUnits={partitionFor(rows)}
        scrollOffsetPx={0}
        viewportHeightPx={600}
        virtualItems={[]}
        onJumpToQuery={vi.fn()}
      />,
    );
    await flush(60);
    const running = byIndex(container, 1);
    expect(running.getAttribute("data-running")).toBe("true");
    expect(byIndex(container, 0).getAttribute("data-running")).toBe("false");
    const bar = running.querySelector("span > span") as HTMLElement;
    expect(Number.parseFloat(bar.style.opacity)).toBeGreaterThanOrEqual(0.72 - 0.001);
  });

  it("悬停条目后预览卡同时展示问题与助手回答", async () => {
    const { container } = renderWith(
      <ConversationTurnNavigator
        renderUnits={partitionFor(twoTurns)}
        scrollOffsetPx={0}
        viewportHeightPx={600}
        virtualItems={[]}
        onJumpToQuery={vi.fn()}
      />,
    );
    await flush(60);
    const target = byIndex(container, 1);
    target.dispatchEvent(new MouseEvent("pointerover", { bubbles: true, cancelable: true }));
    await flush(260);
    const tooltips = document.body.querySelectorAll('[data-testid^="v4-turn-navigator-tooltip"]');
    const text = [...tooltips].map((t) => t.textContent ?? "").join("\n");
    expect(text).toContain("第二个问题");
    expect(text).toContain("第二个回答");
  });
});
