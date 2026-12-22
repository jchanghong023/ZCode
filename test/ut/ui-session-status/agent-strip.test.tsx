// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  ConversationAgentStrip,
  type ConversationAgentDisplayItem,
  type ConversationAgentStripProps,
} from "../../../packages/ui/src/v4/ConversationAgentStrip.js";
import { render } from "../support/render.js";
import { click, makeToolRow, wrap } from "./helpers.js";

function agentOf(
  over: Partial<ConversationAgentDisplayItem> & { id: string },
): ConversationAgentDisplayItem {
  return {
    label: `标签-${over.id}`,
    displayLabel: `显示名-${over.id}`,
    status: "success",
    canSend: true,
    ...over,
  };
}

const AGENTS: ConversationAgentDisplayItem[] = [
  agentOf({ id: "a1", taskName: "任务甲", actualModel: "model-a", status: "failed" }),
  agentOf({ id: "a2", taskName: "任务乙", status: "running" }),
  agentOf({ id: "a3", status: "success" }),
];

function draw(props: Partial<ConversationAgentStripProps> = {}) {
  const onSelect = vi.fn();
  const view = render(
    wrap(
      <ConversationAgentStrip
        agents={AGENTS}
        selectedAgentId={null}
        onSelect={onSelect}
        {...props}
      />,
    ),
  );
  return { ...view, onSelect };
}

function buttonByLabel(root: ParentNode, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.getAttribute("aria-label") === label,
  );
  if (!found) throw new Error(`按钮不存在: ${label}`);
  return found;
}

const stripObservers = new Set<StripResizeObserver>();

class StripResizeObserver implements ResizeObserver {
  constructor(private callback: ResizeObserverCallback) {}

  observe(element: Element): void {
    if (element.matches('[role="group"][aria-label="代理对话"]')) stripObservers.add(this);
  }

  unobserve(): void {}
  disconnect(): void {
    stripObservers.delete(this);
  }

  reportResize(): void {
    this.callback([], this);
  }
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  stripObservers.clear();
  vi.stubGlobal("ResizeObserver", StripResizeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ConversationAgentStrip 渲染与选择", () => {
  it("没有子代理时整条不渲染", () => {
    const { container } = draw({ agents: [] });
    expect(container.textContent).toBe("");
  });

  it("主代理钮在未选子代理时按下，子代理钮按完整标签可达，点选回宿主", () => {
    const { container, onSelect } = draw();
    const group = container.querySelector("[role='group']")!;
    expect(group.getAttribute("aria-label")).toBe("代理对话");
    const parent = buttonByLabel(container, "主代理");
    expect(parent.getAttribute("aria-pressed")).toBe("true");

    const a1 = buttonByLabel(container, "显示名-a1 · 执行失败 · 任务甲 · model-a");
    expect(a1.getAttribute("aria-pressed")).toBe("false");
    expect(a1.textContent).toContain("任务甲");
    // 没有实际模型时模型位写「未确认」，不编造一个模型名。
    const a3 = buttonByLabel(container, "显示名-a3 · 已执行 · 未确认");
    click(a1);
    expect(onSelect).toHaveBeenCalledWith("a1");
    click(parent);
    expect(onSelect).toHaveBeenCalledWith(null);
    expect(a3).not.toBeNull();
  });

  it("排序：选中项在最前，其次运行中；选中态如实反映", () => {
    const { container } = draw({ selectedAgentId: "a3" });
    const labels = [...container.querySelectorAll<HTMLButtonElement>("button[aria-label]")]
      .map((b) => b.getAttribute("aria-label"))
      .filter((l) => l?.includes("显示名-"));
    expect(labels[0]).toContain("显示名-a3");
    expect(labels[1]).toContain("显示名-a2");
    expect(buttonByLabel(container, "主代理").getAttribute("aria-pressed")).toBe("false");
    const selected = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.getAttribute("aria-label")?.includes("显示名-a3"),
    )!;
    expect(selected.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("ConversationAgentStrip 主代理活动文案", () => {
  it("前台在跑时主代理钮报运行中，标题与描述都带这句", () => {
    const { container } = draw({ foregroundRunning: true });
    const parent = buttonByLabel(container, "主代理");
    expect(parent.textContent).toContain("运行中");
    expect(parent.getAttribute("title")).toBe("运行中");
    const describedBy = parent.getAttribute("aria-describedby")!;
    expect(container.ownerDocument.getElementById(describedBy)?.textContent).toBe("运行中");
  });

  it("前台停在 vibe_wait 时报等待子代理，普通 wait 报工具等待", () => {
    const vibe = draw({
      foregroundRunning: true,
      parentRows: [makeToolRow("vibe_wait", "running")],
    });
    expect(buttonByLabel(vibe.container, "主代理").textContent).toContain("等待子代理");

    const plain = draw({
      foregroundRunning: true,
      parentRows: [makeToolRow("wait", "running"), makeToolRow("Bash", "running")],
    });
    const parent = buttonByLabel(plain.container, "主代理");
    expect(parent.getAttribute("title")).toBe("等待结果");
  });

  it("已结束的 wait 行不算等待；非前台时只报后台子代理计数", () => {
    const ended = draw({
      foregroundRunning: true,
      parentRows: [makeToolRow("vibe_wait", "success")],
    });
    expect(buttonByLabel(ended.container, "主代理").textContent).toContain("运行中");

    const background = draw({ runningSubagents: 3 });
    expect(buttonByLabel(background.container, "主代理").textContent).toContain(
      "3 个子代理在后台运行",
    );
  });

  it("没有任何活动时主代理钮只有名字，没有活动图标文案", () => {
    const { container } = draw();
    const parent = buttonByLabel(container, "主代理");
    expect(parent.textContent?.trim()).toBe("主代理");
    expect(parent.getAttribute("aria-describedby")).toBeNull();
  });
});

it("不把未知状态误画成停止或失败；停止的代理仍可打开其对话", () => {
  const { container, onSelect } = draw({
    agents: [
      agentOf({ id: "old-session", status: "unknown" }),
      agentOf({ id: "cancelled", status: "cancelled" }),
    ],
  });
  const old = buttonByLabel(container, "显示名-old-session · 状态未知 · 未确认");
  expect(old.textContent).toContain("状态未知");
  const stopped = buttonByLabel(container, "显示名-cancelled · 已停止 · 未确认");
  click(stopped);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("cancelled");
});

describe("ConversationAgentStrip 窄宽布局", () => {
  let rootWidth = 0;

  function installGeometry() {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const el = this as HTMLElement;
        let width: number;
        if (el.getAttribute?.("role") === "group") {
          width = rootWidth;
        } else {
          const parent = el.parentElement;
          const inTrack = parent?.parentElement?.getAttribute?.("aria-hidden") === "true";
          if (inTrack && el.tagName === "BUTTON") {
            const index = [...(parent?.children ?? [])].indexOf(el);
            // 第 2 号测量钮是最小模式：名字按 6ch 截断（真实浏览器里靠 CSS max-w）。
            width =
              index === 2
                ? Math.max(10, (el.textContent?.length ?? 0) * 10 - 40)
                : Math.max(10, (el.textContent?.length ?? 0) * 10);
          } else {
            width = Math.max(10, (el.textContent?.length ?? 0) * 10);
          }
        }
        return {
          x: 0,
          y: 0,
          width,
          height: 0,
          top: 0,
          left: 0,
          bottom: 0,
          right: width,
          toJSON: () => ({}),
        } as DOMRect;
      },
    );
  }

  const narrow = [
    agentOf({ id: "n1", displayLabel: "甲", taskName: "任务甲完整名称", actualModel: "m1" }),
    agentOf({
      id: "n2",
      displayLabel: "乙乙",
      taskName: "任务乙",
      label: "标签乙",
      actualModel: "m2",
    }),
    agentOf({
      id: "n3",
      displayLabel: "丙丙丙",
      taskName: "任务丙",
      label: "标签丙",
      actualModel: "m3",
    }),
  ];

  it("放不下时折成「其余 N 个」，点开菜单选到隐藏的子代理", () => {
    installGeometry();
    // 按文本长度计宽：主代理钮 30、首项内联 90、其余钮 50。根宽 180 时
    // 可用 150：90+50 放得下第一项，140+50 放不下第二项。
    rootWidth = 180;
    const onSelect = vi.fn();
    const { container } = render(
      wrap(<ConversationAgentStrip agents={narrow} selectedAgentId={null} onSelect={onSelect} />),
    );
    const more = buttonByLabel(container, "其余 2 个");
    click(more);
    const menuButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.getAttribute("aria-label") === "乙乙 · 已执行 · 任务乙 · m2",
    );
    expect(menuButton).toBeDefined();
    click(menuButton);
    expect(onSelect).toHaveBeenCalledWith("n2");
  });

  it("极窄时一个都放不下：菜单钮直接显示选中项，点开可选任意子代理", () => {
    installGeometry();
    rootWidth = 30;
    const onSelect = vi.fn();
    const { container } = render(
      wrap(<ConversationAgentStrip agents={narrow} selectedAgentId="n2" onSelect={onSelect} />),
    );
    // 选中项被排到首位，菜单钮的无障碍名就是它的完整标签。
    const trigger = buttonByLabel(container, "乙乙 · 已执行 · 任务乙 · m2");
    click(trigger);
    const target = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.getAttribute("aria-label") === "甲 · 已执行 · 任务甲完整名称 · m1",
    );
    expect(target).toBeDefined();
    click(target);
    expect(onSelect).toHaveBeenCalledWith("n1");
  });

  it("展开溢出菜单时对准选中项；容器变宽后关闭菜单且选中项回到内联", () => {
    installGeometry();
    rootWidth = 30;
    const { container } = draw({ agents: narrow, selectedAgentId: "n2" });
    const label = "乙乙 · 已执行 · 任务乙 · m2";
    click(buttonByLabel(container, label));
    const menu = document.querySelector('[role="dialog"][aria-label="代理对话"]')!;
    const selected = buttonByLabel(menu, label);
    expect(document.activeElement).toBe(selected);
    expect(selected.getAttribute("aria-pressed")).toBe("true");

    rootWidth = 600;
    act(() => {
      for (const observer of stripObservers) observer.reportResize();
    });
    expect(document.querySelector('[role="dialog"][aria-label="代理对话"]')).toBeNull();
    expect(buttonByLabel(container, label).getAttribute("aria-pressed")).toBe("true");
    expect(buttonByLabel(container, "甲 · 已执行 · 任务甲完整名称 · m1").textContent).toContain(
      "m1",
    );
  });

  it("极窄且没有选中项时菜单钮报子代理总数与失败数", () => {
    installGeometry();
    rootWidth = 30;
    const failed = narrow.map((a, i) => (i === 0 ? { ...a, status: "failed" as const } : a));
    const { container } = draw({ agents: failed });
    const summary = buttonByLabel(container, "子代理 3 · 1 失败");
    expect(summary.textContent).toBe("子代理 3 · 1 失败");
    click(summary);
    const menu = document.querySelector('[role="dialog"][aria-label="代理对话"]')!;
    expect(buttonByLabel(menu, "甲 · 执行失败 · 任务甲完整名称 · m1").title).toContain("执行失败");
  });

  it("长名字首项在放不下时走压缩模式：只留首项、名字让位", () => {
    installGeometry();
    const longNamed = [
      agentOf({ id: "c1", displayLabel: "甲甲甲甲甲甲甲甲甲甲", actualModel: "m1" }),
      agentOf({ id: "c2", displayLabel: "乙", actualModel: "m2" }),
    ];
    // small=30；inline 首项 120、最小模式 80；其余钮 50。
    // count 需为 0 而 compact 成立：80+50 <= root-30 且 120+50 > root-30。
    rootWidth = 170;
    const { container } = render(
      wrap(<ConversationAgentStrip agents={longNamed} selectedAgentId={null} onSelect={vi.fn()} />),
    );
    const first = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.getAttribute("aria-label")?.startsWith("甲甲甲甲甲甲甲甲甲甲 ·"),
    );
    expect(first).toBeDefined();
    expect(first?.className).toContain("flex-1");
    expect(buttonByLabel(container, "其余 1 个")).toBeDefined();
  });
});
