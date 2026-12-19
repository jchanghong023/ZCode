// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueuedSummaryContent } from "../../../packages/ui/src/ToolCallBlocks/QueuedSummaryContent.js";
import { mount, setReducedMotion, textOf, wrap } from "./harness.js";

afterEach(() => {
  setReducedMotion(false);
  vi.useRealTimers();
});

function summaryNode(overrides: Partial<ComponentProps<typeof QueuedSummaryContent>> = {}) {
  return (
    <QueuedSummaryContent
      contentKey="k1"
      primaryText="首摘要"
      secondaryText="次"
      trailingText="+2"
      enabled={false}
      {...overrides}
    />
  );
}

describe("QueuedSummaryContent 静态路径", () => {
  it("enabled=false 时三段文本直接渲染且 rerender 立即跟随新值", () => {
    const view = mount(summaryNode());
    expect(textOf(view.container)).toContain("首摘要");
    expect(textOf(view.container)).toContain("+2");
    view.rerender(wrap(summaryNode({ primaryText: "新摘要", trailingText: "+5" })));
    expect(textOf(view.container)).toContain("新摘要");
    expect(textOf(view.container)).toContain("+5");
    expect(textOf(view.container)).not.toContain("首摘要");
  });

  it("disableAnimation=true 时即使 enabled 也直接显示最新文本（逐 token 不排队）", () => {
    const view = mount(summaryNode({ enabled: true, disableAnimation: true }));
    expect(textOf(view.container)).toContain("首摘要");
    view.rerender(
      wrap(
        summaryNode({
          enabled: true,
          disableAnimation: true,
          contentKey: "k2",
          primaryText: "第二摘要",
        }),
      ),
    );
    expect(textOf(view.container)).toContain("第二摘要");
    expect(textOf(view.container)).not.toContain("首摘要");
  });

  it("prefers-reduced-motion 时首帧即静态显示最终文本，且系统设置变化后跟随", async () => {
    setReducedMotion(true);
    const view = mount(summaryNode({ enabled: true }));
    expect(textOf(view.container)).toContain("首摘要");
    view.rerender(
      wrap(summaryNode({ enabled: true, contentKey: "k2", primaryText: "减动效新摘要" })),
    );
    expect(textOf(view.container)).toContain("减动效新摘要");
    // 切换回允许动效：静态路径卸载播放 owner，新内容从当前值开始
    await act(async () => {
      setReducedMotion(false);
    });
    expect(textOf(view.container)).toContain("减动效新摘要");
  });

  it("无 secondary/trailing 时只渲染 primary", () => {
    const view = mount(
      <QueuedSummaryContent contentKey="only" primaryText="唯一摘要" enabled={false} />,
    );
    expect(textOf(view.container).trim()).toBe("唯一摘要");
  });
});

describe("QueuedSummaryContent 动画路径", () => {
  it("启用动画时首内容立即显示；同 key 更新正文/计数就地跟随（不整条重播）", () => {
    const view = mount(summaryNode({ enabled: true }));
    expect(textOf(view.container)).toContain("首摘要");
    view.rerender(
      wrap(
        summaryNode({
          enabled: true,
          primaryText: "首摘要",
          secondaryText: "刷新",
          trailingText: "+7",
        }),
      ),
    );
    expect(textOf(view.container)).toContain("刷新");
    expect(textOf(view.container)).toContain("+7");
  });

  it("新 key 在计时窗口后替换显示，旧摘要不残留（motion 退出动画走真实时间）", async () => {
    const view = mount(summaryNode({ enabled: true, contentKey: "a", primaryText: "甲摘要" }));
    expect(textOf(view.container)).toContain("甲摘要");
    view.rerender(wrap(summaryNode({ enabled: true, contentKey: "b", primaryText: "乙摘要" })));
    await vi.waitFor(
      () => {
        expect(textOf(view.container)).toContain("乙摘要");
        expect(textOf(view.container)).not.toContain("甲摘要");
      },
      { timeout: 4000, interval: 50 },
    );
  });

  it("动画中连续到达多个新 key 最终只显示最新一条（旧队列被淘汰）", async () => {
    const node = (key: string, primaryText: string) =>
      summaryNode({ enabled: true, contentKey: key, primaryText });
    const view = mount(node("a", "甲"));
    view.rerender(wrap(node("b", "乙")));
    view.rerender(wrap(node("c", "丙")));
    view.rerender(wrap(node("d", "丁")));
    await vi.waitFor(
      () => {
        expect(textOf(view.container)).toContain("丁");
        expect(textOf(view.container)).not.toContain("甲");
        expect(textOf(view.container)).not.toContain("乙");
      },
      { timeout: 6000, interval: 50 },
    );
  });

  it("卸载时清理动画计时器（卸载后推进时间不报错）", async () => {
    vi.useFakeTimers();
    const view = mount(summaryNode({ enabled: true, contentKey: "a", primaryText: "甲" }));
    view.rerender(wrap(summaryNode({ enabled: true, contentKey: "b", primaryText: "乙" })));
    view.unmount();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(textOf(view.container)).toBe("");
  });
});
