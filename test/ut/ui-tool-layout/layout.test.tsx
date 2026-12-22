// @vitest-environment jsdom
import { act, type ComponentProps, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { ToolLayout } from "../../../packages/ui/src/ToolCallBlocks/ToolLayout.js";
import {
  ConsecutiveSummaryGroup,
  handleToolSummaryActionKeyDown,
  ToolSummaryRow,
  type ToolSummaryAction,
} from "../../../packages/ui/src/ToolCallBlocks/ToolSummaryRow.js";
import {
  SummaryGroupBoundaryContext,
  SummaryIconOnlyContext,
  SummaryPreviewContext,
} from "../../../packages/ui/src/v4/conversationRowContext.js";
import { Collapsible } from "../../../packages/ui/src/components/ui/collapsible.js";
import {
  buttonByLabel,
  byLabel,
  click,
  keyDown,
  makePlatform,
  mount,
  nextId,
  setReducedMotion,
  textOf,
  wrap,
} from "./harness.js";
import { render } from "../support/render.js";

afterEach(() => {
  setReducedMotion(false);
  vi.useRealTimers();
});

function layoutNode(overrides: Partial<ComponentProps<typeof ToolLayout>> = {}) {
  return (
    <ToolLayout
      toolId={nextId("tool")}
      icon={<span>ICON</span>}
      kindLabel="读取"
      primaryText="主摘要"
      secondaryText="次摘要"
      content={<p>详情正文 DETAIL</p>}
      {...overrides}
    />
  );
}

describe("ToolLayout 展开与摘要切换", () => {
  it("默认收起不渲染详情，点击收起/展开箭头行后显示详情并切换为展开态文案", async () => {
    const view = mount(
      layoutNode({
        kindDetail: "kdetail",
        expandedKindLabel: "展开类",
        expandedKindDetail: "展开细",
        expandedPrimaryText: "展开主",
        expandedSecondaryText: "展开次",
        diffCount: "+3",
        title: "收起标题",
        expandedTitle: "展开标题",
      }),
    );
    expect(textOf(view.container)).toContain("主摘要");
    expect(textOf(view.container)).not.toContain("DETAIL");
    const trigger = byLabel(view.container, "展开工具详情");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    await click(trigger);

    expect(textOf(view.container)).toContain("DETAIL");
    expect(textOf(view.container)).toContain("展开主");
    expect(textOf(view.container)).toContain("展开次");
    expect(textOf(view.container)).toContain("展开类");
    expect(textOf(view.container)).toContain("展开细");
    expect(byLabel(view.container, "收起工具详情").getAttribute("aria-expanded")).toBe("true");
    expect(byLabel(view.container, "收起工具详情").getAttribute("title")).toBe("展开标题");
    // 展开态无 hideDiffCountWhenOpen 时计数仍在
    expect(textOf(view.container)).toContain("+3");
  });

  it("展开时隐藏次摘要与 diff 计数（hideSecondaryTextWhenOpen / hideDiffCountWhenOpen）", async () => {
    const view = mount(
      layoutNode({
        hideSecondaryTextWhenOpen: true,
        hideDiffCountWhenOpen: true,
        diffCount: "+9 -1",
      }),
    );
    expect(textOf(view.container)).toContain("次摘要");
    expect(textOf(view.container)).toContain("+9 -1");
    await click(byLabel(view.container, "展开工具详情"));
    expect(textOf(view.container)).not.toContain("次摘要");
    expect(textOf(view.container)).not.toContain("+9 -1");
    await click(byLabel(view.container, "收起工具详情"));
    expect(textOf(view.container)).toContain("次摘要");
  });

  it("forceOpen 锁死展开：内容可见且点击摘要不收起", async () => {
    const view = mount(layoutNode({ forceOpen: true }));
    expect(textOf(view.container)).toContain("DETAIL");
    await click(byLabel(view.container, "收起工具详情"));
    expect(textOf(view.container)).toContain("DETAIL");
  });

  it("canToggle=false 时不渲染详情、摘要行无 button 角色", () => {
    const view = mount(layoutNode({ canToggle: false }));
    expect(textOf(view.container)).not.toContain("DETAIL");
    expect(view.container.querySelector('[role="button"]')).toBeNull();
    expect(view.container.querySelector("[data-summary-chevron]")).toBeNull();
  });

  it("renderContent 优先于 content，且仅展开后调用", async () => {
    const renderContent = vi.fn(() => <p>RENDERED-CONTENT</p>);
    const view = mount(layoutNode({ renderContent, content: <p>STATIC-CONTENT</p> }));
    expect(renderContent).not.toHaveBeenCalled();
    await click(byLabel(view.container, "展开工具详情"));
    expect(renderContent).toHaveBeenCalled();
    expect(textOf(view.container)).toContain("RENDERED-CONTENT");
    expect(textOf(view.container)).not.toContain("STATIC-CONTENT");
  });

  it("收起后详情走延迟卸载计时器收口（300ms 后状态落定且不再回弹）", async () => {
    vi.useFakeTimers();
    const view = mount(layoutNode({}));
    await act(async () => {
      byLabel(view.container, "展开工具详情").dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    expect(textOf(view.container)).toContain("DETAIL");
    await act(async () => {
      byLabel(view.container, "收起工具详情").dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    expect(byLabel(view.container, "展开工具详情").getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    expect(textOf(view.container)).not.toContain("DETAIL");
    expect(byLabel(view.container, "展开工具详情").getAttribute("aria-expanded")).toBe("false");
  });

  it("persistOpenKey 跨挂载记忆展开态；不同 key 互不干扰", async () => {
    const key = nextId("persist");
    const first = mount(layoutNode({ persistOpenKey: key }));
    await click(byLabel(first.container, "展开工具详情"));
    expect(textOf(first.container)).toContain("DETAIL");
    first.unmount();

    const second = mount(layoutNode({ persistOpenKey: key }));
    expect(textOf(second.container)).toContain("DETAIL");
    second.unmount();

    const third = mount(layoutNode({ persistOpenKey: nextId("other") }));
    expect(textOf(third.container)).not.toContain("DETAIL");
  });

  it("autoOpen 只自动展开一次，用户收起后不反复弹开", async () => {
    const toolId = nextId("tool");
    const node = () => layoutNode({ toolId, autoOpen: true });
    const view = mount(node());
    expect(textOf(view.container)).toContain("DETAIL");
    await click(byLabel(view.container, "收起工具详情"));
    expect(byLabel(view.container, "展开工具详情").getAttribute("aria-expanded")).toBe("false");
    view.rerender(wrap(node()));
    expect(byLabel(view.container, "展开工具详情").getAttribute("aria-expanded")).toBe("false");
  });

  it("autoCollapseOnComplete 在 running→完成边沿收起一次，之后可手动再展开", async () => {
    const toolId = nextId("tool");
    const node = (isRunning: boolean) => (
      <ToolLayout
        toolId={toolId}
        icon={<span>i</span>}
        kindLabel="代理"
        primaryText="子任务"
        content={<p>CHILD-DETAIL</p>}
        isRunning={isRunning}
        autoCollapseOnComplete
        autoOpen
      />
    );
    const view = mount(node(true));
    expect(textOf(view.container)).toContain("CHILD-DETAIL");
    view.rerender(wrap(node(false)));
    expect(byLabel(view.container, "展开工具详情").getAttribute("aria-expanded")).toBe("false");
    // 手动再展开后保持
    await click(byLabel(view.container, "展开工具详情"));
    expect(textOf(view.container)).toContain("CHILD-DETAIL");
  });

  it("summaryAction 接管摘要点击：不展开详情、键盘 Enter/Space 激活、其他键忽略", async () => {
    const onActivate = vi.fn();
    const action: ToolSummaryAction = { ariaLabel: "打开会话", onActivate };
    const view = mount(layoutNode({ summaryAction: action }));
    const trigger = byLabel(view.container, "打开会话");
    await click(trigger);
    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(textOf(view.container)).not.toContain("DETAIL");
    expect(view.container.querySelector('[aria-label="展开工具详情"]')).toBeNull();

    expect(await keyDown(trigger, "Enter")).toBe(false); // preventDefault
    expect(onActivate).toHaveBeenCalledTimes(2);
    await keyDown(trigger, " ");
    expect(onActivate).toHaveBeenCalledTimes(3);
    await keyDown(trigger, "Tab");
    await keyDown(trigger, "a");
    expect(onActivate).toHaveBeenCalledTimes(3);
    expect(textOf(view.container)).not.toContain("DETAIL");
  });

  it("showStatusLabel 显示状态词；statusTooltip 非空字符串时词带虚线下划线", () => {
    const view = mount(
      layoutNode({
        showStatusLabel: true,
        statusLabel: "已执行",
        statusTooltip: "完成于 10:00",
      }),
    );
    expect(textOf(view.container)).toContain("已执行");
    const word = [...view.container.querySelectorAll("span")].find(
      (s) => s.textContent === "已执行",
    );
    expect(word?.className).toContain("decoration-dotted");
  });

  it("未开启 showStatusLabel 时不显示状态词与失败披露", () => {
    const view = mount(layoutNode({ statusLabel: "已执行", statusTooltip: "原因X" }));
    expect(textOf(view.container)).not.toContain("已执行");
    expect(textOf(view.container)).not.toContain("原因X");
  });
});

describe("ToolLayout 失败披露与复制", () => {
  async function openFailure(reason: ReactNode, platform = makePlatform()) {
    const view = mount(
      layoutNode({ showFailureStatus: true, statusLabel: "执行失败", statusTooltip: reason }),
      platform.service,
    );
    return { view, platform };
  }

  it("具体失败原因：可展开查看原文并复制到剪贴板，按钮变为已复制反馈", async () => {
    const { view, platform } = await openFailure("  boom: disk full  ");
    expect(textOf(view.container)).toContain("执行失败");
    expect(textOf(view.container)).not.toContain("boom: disk full");
    await click(buttonByLabel(view.container, "查看失败原因"));
    expect(textOf(view.container)).toContain("boom: disk full");
    const copy = buttonByLabel(view.container, "复制");
    await click(copy);
    expect(platform.clipboard).toEqual(["boom: disk full"]);
    expect(buttonByLabel(view.container, "已复制")).toBeTruthy();
  });

  it("剪贴板失败时提示重试且按钮仍为复制", async () => {
    const platform = makePlatform();
    platform.failClipboard();
    const { view } = await openFailure("err-42", platform);
    await click(buttonByLabel(view.container, "查看失败原因"));
    await click(buttonByLabel(view.container, "复制"));
    expect(platform.clipboard).toEqual([]);
    expect(textOf(document.body)).toContain("复制失败，请重试。");
    expect(buttonByLabel(view.container, "复制")).toBeTruthy();
  });

  it("通用失败文案与空原因只显示未提供原因，不给出展开入口", async () => {
    for (const reason of ["未提供具体失败原因", "   ", undefined] as const) {
      const { view } = await openFailure(reason);
      expect(textOf(view.container)).toContain("未提供具体失败原因");
      expect(view.container.querySelector("button")).toBeNull();
      view.unmount();
    }
  });

  it("showFailureStatus 且无 statusLabel 时状态词回退为失败文案", () => {
    const view = mount(layoutNode({ showFailureStatus: true }));
    expect(textOf(view.container)).toContain("执行失败");
  });

  it("statusIndicator 自定义指示物替代默认警报图标且与状态词同组", () => {
    const view = mount(
      layoutNode({
        showFailureStatus: true,
        statusLabel: "执行失败",
        statusTooltip: "独特原因Z",
        statusIndicator: <span data-testid="lamp">LAMP</span>,
      }),
    );
    expect(view.container.querySelector('[data-testid="lamp"]')?.textContent).toBe("LAMP");
    expect(textOf(view.container)).toContain("执行失败");
  });

  it("已复制状态 1.5s 后自动复位", async () => {
    vi.useFakeTimers();
    const platform = makePlatform();
    const { view } = await openFailure("copy-me", platform);
    await act(async () => {
      buttonByLabel(view.container, "查看失败原因").dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    await act(async () => {
      buttonByLabel(view.container, "复制").dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });
    expect(buttonByLabel(view.container, "已复制")).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    expect(buttonByLabel(view.container, "复制")).toBeTruthy();
  });
});

describe("ToolLayout 预览与 icon-only 模式", () => {
  it("SummaryPreviewContext 下只显示摘要：不挂详情、不理会 forceOpen/content 与失败披露", () => {
    const view = render(
      wrap(
        <SummaryPreviewContext.Provider value={true}>
          {layoutNode({
            forceOpen: true,
            showFailureStatus: true,
            statusTooltip: "细节原因W",
            content: <p>PREVIEW-DETAIL</p>,
          })}
        </SummaryPreviewContext.Provider>,
      ),
    );
    expect(textOf(view.container)).toContain("主摘要");
    expect(textOf(view.container)).not.toContain("PREVIEW-DETAIL");
    expect(textOf(view.container)).not.toContain("细节原因W");
    expect(view.container.querySelector('[role="button"]')).toBeNull();
  });

  it("SummaryIconOnlyContext 下只渲染图标节点", () => {
    const view = render(
      wrap(
        <SummaryIconOnlyContext.Provider value={true}>
          {layoutNode({ icon: <span data-testid="only-icon">ONLYICON</span> })}
        </SummaryIconOnlyContext.Provider>,
      ),
    );
    expect(view.container.querySelector('[data-testid="only-icon"]')?.textContent).toBe("ONLYICON");
    expect(textOf(view.container)).not.toContain("主摘要");
  });

  it("showIcon=false 不渲染图标槽；sourceLabel 渲染徽标，prioritizePrimaryText 时加窄屏隐藏类", () => {
    const view = mount(
      layoutNode({ showIcon: false, sourceLabel: "子代理", prioritizePrimaryText: true }),
    );
    expect(textOf(view.container)).not.toContain("ICON");
    expect(textOf(view.container)).toContain("子代理");
    const badge = [...view.container.querySelectorAll("span")].find(
      (s) => s.textContent === "子代理",
    );
    expect(badge?.className).toContain("@max-[360px]/conversation:hidden");
    const kind = [...view.container.querySelectorAll("span")].find((s) => s.textContent === "读取");
    expect(kind?.className).toContain("@max-[360px]/conversation:hidden");
  });
});

describe("handleToolSummaryActionKeyDown", () => {
  it("Enter/Space 触发 preventDefault 并激活一次；其他键放行", () => {
    const onActivate = vi.fn();
    const preventDefault = vi.fn();
    expect(handleToolSummaryActionKeyDown({ key: "Enter", preventDefault }, onActivate)).toBe(true);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(handleToolSummaryActionKeyDown({ key: " ", preventDefault }, onActivate)).toBe(true);
    expect(handleToolSummaryActionKeyDown({ key: "Escape", preventDefault }, onActivate)).toBe(
      false,
    );
    expect(handleToolSummaryActionKeyDown({ key: "a", preventDefault }, onActivate)).toBe(false);
    expect(onActivate).toHaveBeenCalledTimes(2);
    expect(preventDefault).toHaveBeenCalledTimes(2);
  });
});

describe("ToolSummaryRow 直接渲染", () => {
  const base = {
    animateContent: false,
    canToggle: false,
    contentKey: nextId("k"),
    disableContentAnimation: false,
    forceOpen: false,
    icon: <span>GICON</span>,
    isExpanded: false,
    kindLabel: "搜索",
    kindLabelClassName: "kind-cls",
    primaryText: "直达摘要",
    showIcon: true,
    toggleAriaLabel: "切换",
    toolId: nextId("row"),
  };

  it("canToggle=false 静态行：图标/种类/次文本/状态俱全且无箭头", () => {
    const view = mount(
      <ToolSummaryRow
        {...base}
        kindDetail={<span>细 KINDDETAIL</span>}
        secondaryText="第二行"
        statusNode={<span>已执行</span>}
      />,
    );
    for (const t of ["GICON", "搜索", "细 KINDDETAIL", "直达摘要", "第二行", "已执行"]) {
      expect(textOf(view.container)).toContain(t);
    }
    expect(view.container.querySelector("[data-summary-chevron]")).toBeNull();
  });

  it("摘要全空时不渲染内容容器（避免空 flex 产生双倍间隙），种类空值也不占位", () => {
    const view = mount(
      <ToolSummaryRow
        {...base}
        primaryText={null}
        secondaryText={false}
        statusNode={undefined}
        kindLabel=""
      />,
    );
    expect(view.container.querySelector(".tool-summary-content")).toBeNull();
    expect(textOf(view.container)).toContain("GICON");
  });

  it("展开态箭头旋转可见，收起态箭头透明", async () => {
    const row = (isExpanded: boolean) => (
      <Collapsible open={isExpanded}>
        <ToolSummaryRow {...base} canToggle isExpanded={isExpanded} />
      </Collapsible>
    );
    const view = mount(row(false));
    const chevron = view.container.querySelector("[data-summary-chevron]");
    expect(chevron?.getAttribute("class") ?? "").toContain("rotate-0");
    view.rerender(wrap(row(true)));
    expect(
      view.container.querySelector("[data-summary-chevron]")?.getAttribute("class") ?? "",
    ).toContain("rotate-90");
    expect(
      view.container.querySelector("[data-summary-chevron]")?.getAttribute("class") ?? "",
    ).toContain("opacity-100");
  });

  it("toggle 行键盘：焦点在行本身时 Enter 切换，嵌套芯片按钮上的 Enter 不接管", async () => {
    const view = mount(
      <ToolLayout
        toolId={nextId("tool")}
        icon={<span>i</span>}
        kindLabel="读取"
        primaryText={
          <button type="button" data-testid="chip">
            文件芯片
          </button>
        }
        content={<p>KEY-DETAIL</p>}
      />,
    );
    const row = byLabel(view.container, "展开工具详情");
    // 芯片上的 Enter 应冒泡但不切换展开（交给芯片自身）
    const chip = view.container.querySelector('[data-testid="chip"]') as HTMLElement;
    await keyDown(chip, "Enter");
    expect(textOf(view.container)).not.toContain("KEY-DETAIL");
    // 行本身获得焦点时 Enter 切换
    await keyDown(row, "Enter");
    expect(textOf(view.container)).toContain("KEY-DETAIL");
    await keyDown(byLabel(view.container, "收起工具详情"), "x");
    expect(textOf(view.container)).toContain("KEY-DETAIL");
  });
});

describe("ConsecutiveSummaryGroup", () => {
  function groupNode(overrides: Partial<Parameters<typeof ConsecutiveSummaryGroup>[0]> = {}) {
    return (
      <ConsecutiveSummaryGroup
        summary={<span>滚动摘要 SUM</span>}
        contentKey={nextId("g")}
        refreshVersion={1}
        statistics="共 3 个工具"
        collapsedStatistics="3 个工具 · 收起"
        lastRowId={10}
        hasActiveItem={false}
        {...overrides}
      >
        <p>组内子项 CHILD-A</p>
        <p>组内子项 CHILD-B</p>
      </ConsecutiveSummaryGroup>
    );
  }

  it("默认收起显示 collapsedStatistics，点击展开显示统计全称与子项，再次点击收起", async () => {
    const view = mount(groupNode());
    const trigger = view.container.querySelector("[data-summary-group-trigger]") as HTMLElement;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(textOf(view.container)).toContain("3 个工具 · 收起");
    expect(trigger.getAttribute("aria-label")).toBe("共 3 个工具");

    await click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(textOf(view.container)).toContain("共 3 个工具");
    expect(textOf(view.container)).toContain("CHILD-A");
    expect(
      view.container.querySelector("[data-summary-chevron]")?.getAttribute("class") ?? "",
    ).toContain("rotate-90");

    await click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(textOf(view.container)).toContain("3 个工具 · 收起");
  });

  it("无 collapsedStatistics 时收起回退 statistics；键盘 Enter/Space 切换", async () => {
    const view = mount(groupNode({ collapsedStatistics: undefined }));
    const trigger = view.container.querySelector("[data-summary-group-trigger]") as HTMLElement;
    expect(textOf(view.container)).toContain("共 3 个工具");
    await keyDown(trigger, "Enter");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await keyDown(trigger, " ");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await keyDown(trigger, "Tab");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("运行中尾组收起时显示滚动摘要而非统计；组关闭后（非尾组）切回统计", () => {
    const running = mount(
      <SummaryGroupBoundaryContext.Provider value={{ taskRunning: true, tailRowId: 10 }}>
        {groupNode({ statisticsIcon: <span data-testid="stat-icon">SICON</span> })}
      </SummaryGroupBoundaryContext.Provider>,
    );
    expect(textOf(running.container)).toContain("滚动摘要 SUM");
    expect(
      running.container
        .querySelector("[data-consecutive-summary-group]")
        ?.getAttribute("data-group-running"),
    ).toBe("true");

    const closed = mount(
      <SummaryGroupBoundaryContext.Provider value={{ taskRunning: true, tailRowId: 99 }}>
        {groupNode()}
      </SummaryGroupBoundaryContext.Provider>,
    );
    expect(textOf(closed.container)).toContain("3 个工具 · 收起");
    expect(
      closed.container
        .querySelector("[data-consecutive-summary-group]")
        ?.getAttribute("data-group-running"),
    ).toBe("false");
  });

  it("展开状态下组头用自定义 statisticsIcon（icon-only 上下文内），组内保留滚动容器属性", async () => {
    const view = mount(groupNode({ statisticsIcon: <span data-testid="stat-icon2">S2</span> }));
    const trigger = view.container.querySelector("[data-summary-group-trigger]") as HTMLElement;
    expect(view.container.querySelector('[data-testid="stat-icon2"]')?.textContent).toBe("S2");
    await click(trigger);
    expect(view.container.querySelector("[data-summary-group-scroll]")).toBeTruthy();
    expect(view.container.querySelector('[data-conversation-work-items="group"]')).toBeTruthy();
  });
});
