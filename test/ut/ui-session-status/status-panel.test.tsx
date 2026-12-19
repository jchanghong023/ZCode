// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BackgroundWorkSummary,
  GoalState,
  PlanState,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { GitRepositorySummary } from "../../../packages/shared/src/git.js";
import {
  ConversationStatusPanel,
  type ConversationStatusPanelProps,
} from "../../../packages/ui/src/v4/ConversationStatusPanel.js";
import type { ConversationStatusPanelRunningSubagent } from "../../../packages/ui/src/v4/conversationStatusPanelModel.js";
import { render } from "../support/render.js";
import { click, makeRun, wrap } from "./helpers.js";

const NOW = 1_800_000_000_000;

function gitSummary(over: Partial<GitRepositorySummary> = {}): GitRepositorySummary {
  return {
    workspacePath: "F:/ws",
    repoRoot: "F:/ws",
    workspaceInRepoPath: "",
    autoRefreshWatchPaths: [],
    branchName: "main",
    trackingBranchName: null,
    headRefType: "branch",
    ahead: 0,
    behind: 0,
    isDirty: true,
    isGitAvailable: true,
    isRepository: true,
    ...over,
  };
}

function goalOf(over: Partial<GoalState> = {}): GoalState {
  return {
    targetId: "goal-1",
    objective: "完成季度报告",
    summaryTitle: "季度报告",
    timeUsedSeconds: 125,
    activeRunStartedAtMs: null,
    status: "active",
    iteration: 1,
    verifications: [],
    iterations: [
      {
        iteration: 1,
        updatedAt: NOW - 1000,
        items: [
          { id: "g1", content: "收集数据", status: "completed" },
          { id: "g2", content: "撰写正文", status: "completed" },
        ],
      },
    ],
    ...over,
  };
}

function planOf(items: PlanState["items"]): PlanState {
  return { items, updatedAt: NOW - 500 };
}

function bashWork(over: Partial<BackgroundWorkSummary> = {}): BackgroundWorkSummary {
  return {
    workId: "bash-1",
    kind: "bash",
    title: "运行测试套件",
    status: "running",
    startedAt: NOW - 61_500,
    anchorRowId: 3,
    ...over,
  };
}

function workflowWork(over: Partial<BackgroundWorkSummary> = {}): BackgroundWorkSummary {
  return {
    workId: "run-1",
    kind: "workflow",
    title: "调研与开发",
    status: "running",
    startedAt: NOW - 3661_000,
    anchorRowId: 5,
    ...over,
  };
}

function subagentOf(
  over: Partial<ConversationStatusPanelRunningSubagent> = {},
): ConversationStatusPanelRunningSubagent {
  return {
    childSessionId: "child-1",
    subagentType: "explorer",
    title: "探索代码库",
    status: "running",
    startedAt: NOW - 30_000,
    ...over,
  };
}

type PanelProps = Omit<ConversationStatusPanelProps, "workspacePath">;

function draw(props: PanelProps) {
  return render(wrap(<ConversationStatusPanel workspacePath="F:/ws" {...props} />));
}

function sectionTrigger(container: HTMLElement, section: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(
    `[data-status-section-trigger="${section}"]`,
  );
  if (!found) throw new Error(`分区标题不存在: ${section}`);
  return found;
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ConversationStatusPanel 空态与外壳", () => {
  it("没有任何状态时整块不渲染，不留空壳", () => {
    const { container } = draw({});
    expect(container.textContent).toBe("");
    expect(container.querySelector("aside")).toBeNull();
  });

  it("panel 变体展开全部真实分区并在 aside 上透出计数事实", () => {
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      gitSummary: gitSummary(),
      gitWorktreeChangeSummary: { added: 12, removed: 3 },
      onRefreshGit: vi.fn(),
      goal: goalOf(),
      plan: planOf([{ id: "p1", content: "Step one", status: "inProgress" }]),
      backgroundWorks: [bashWork(), workflowWork()],
      workflowRuns: [makeRun()],
      runningSubagents: [subagentOf()],
      endedWorkflowRunCount: 2,
      parentSessionId: "session-1",
      onOpenWorkflowRunDirectory: vi.fn(),
    });
    const aside = container.querySelector("aside")!;
    expect(aside.getAttribute("data-display-mode")).toBe("panel");
    expect(aside.getAttribute("data-state")).toBe("expanded");
    expect(aside.getAttribute("data-goal-status")).toBe("active");
    expect(aside.getAttribute("data-running-background-count")).toBe("3");
    expect(aside.getAttribute("data-running-terminal-count")).toBe("1");
    expect(aside.getAttribute("data-running-agent-count")).toBe("1");
    expect(aside.getAttribute("data-running-workflow-count")).toBe("1");
    expect(aside.getAttribute("data-ended-workflow-count")).toBe("2");
    for (const title of ["Git 工具", "目标", "进程", "终端", "工作流", "智能体"]) {
      expect(container.textContent).toContain(title);
    }
  });

  it("mini 变体只画胶囊摘要，点收起入口不存在、点胶囊要求展开为 panel", () => {
    const onVariantChange = vi.fn();
    const { container } = draw({
      summaryPanelVariantOverride: "mini",
      onVariantChange,
      plan: planOf([{ id: "p1", content: "撰写报告正文", status: "inProgress" }]),
    });
    const aside = container.querySelector("aside")!;
    expect(aside.getAttribute("data-state")).toBe("collapsed");
    expect(container.querySelector("[data-status-panel-collapse]")).toBeNull();
    const expand = container.querySelector<HTMLButtonElement>("button[aria-label='展开状态']")!;
    expect(expand.textContent).toContain("撰写报告正文");
    click(expand);
    expect(onVariantChange).toHaveBeenCalledWith("panel");
  });

  it("panel 内按 Esc 收回胶囊；面板外 Esc 不动它", () => {
    const onVariantChange = vi.fn();
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      onVariantChange,
      plan: planOf([{ id: "p1", content: "Step one", status: "pending" }]),
    });
    const inside = container.querySelector("[data-plan-status='pending']")!;
    act(() => {
      inside.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(onVariantChange).toHaveBeenCalledWith("mini");
    onVariantChange.mockClear();
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(onVariantChange).not.toHaveBeenCalled();
  });

  it("panel 的收起按钮要求切回 mini", () => {
    const onVariantChange = vi.fn();
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      onVariantChange,
      plan: planOf([{ id: "p1", content: "Step one", status: "pending" }]),
    });
    click(container.querySelector("[data-status-panel-collapse]"));
    expect(onVariantChange).toHaveBeenCalledWith("mini");
  });
});

describe("ConversationStatusPanel Git 分区", () => {
  it("有行级变化时列出增删并点开变更审查（带 worktree 来源 id）", () => {
    const onOpenGitReview = vi.fn();
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      gitSummary: gitSummary(),
      gitWorktreeChangeSummary: { added: 7, removed: 2 },
      gitWorktreeReviewSourceId: "unstaged",
      onRefreshGit: vi.fn(),
      onOpenGitReview,
    });
    expect(container.textContent).toContain("更改");
    expect(container.textContent).toContain("+7");
    expect(container.textContent).toContain("-2");
    const row = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("更改"),
    )!;
    click(row);
    expect(onOpenGitReview).toHaveBeenCalledWith("unstaged");
    click(sectionTrigger(container, "environment"));
    const section = container.querySelector("[data-status-section='environment']")!;
    expect(sectionTrigger(container, "environment").getAttribute("aria-expanded")).toBe("false");
    expect(section.textContent).toContain("+7");
    expect(section.textContent).toContain("-2");
    expect(section.textContent).not.toContain("更改");
  });

  it("非仓库时 Git 分区整块缺席（面板可只剩其他状态）", () => {
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      gitSummary: gitSummary({ isRepository: false }),
      gitWorktreeChangeSummary: { added: 7, removed: 0 },
      onRefreshGit: vi.fn(),
      onOpenGitReview: vi.fn(),
      plan: planOf([{ id: "p1", content: "Step one", status: "pending" }]),
    });
    expect(container.querySelector("[data-status-section='environment']")).toBeNull();
    expect(container.textContent).toContain("Step one");
  });

  it("没有打开审查的回调时更改行禁用，事实仍在", () => {
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      gitSummary: gitSummary(),
      gitWorktreeChangeSummary: { added: 1, removed: 1 },
      onRefreshGit: vi.fn(),
      plan: planOf([{ id: "p1", content: "Step one", status: "pending" }]),
    });
    const row = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("更改"),
    )!;
    expect(row.disabled).toBe(true);
  });
});

describe("ConversationStatusPanel 目标分区", () => {
  it("活动目标显示逐轮摘要、用时与暂停钮；点暂停回宿主", () => {
    const onPauseGoal = vi.fn();
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      goal: goalOf(),
      onPauseGoal,
    });
    expect(container.textContent).toContain("季度报告");
    expect(container.querySelector("[data-goal-elapsed-seconds='125']")?.textContent).toContain(
      "2分 5秒",
    );
    const rows = container.querySelectorAll("[data-goal-iteration]");
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0]?.getAttribute("data-goal-iteration-completed")).toBe("true");
    expect(rows[0]?.textContent).toContain("2/2");
    const pause = container.querySelector<HTMLButtonElement>("[data-goal-action='pause']")!;
    click(pause);
    expect(onPauseGoal).toHaveBeenCalledTimes(1);
  });

  it("暂停中显示继续钮；已核验显示完成标记且没有控制钮", () => {
    const onResumeGoal = vi.fn();
    const paused = draw({
      summaryPanelVariantOverride: "panel",
      goal: goalOf({ status: "paused" }),
      onResumeGoal,
    });
    click(paused.container.querySelector("[data-goal-action='resume']"));
    expect(onResumeGoal).toHaveBeenCalledTimes(1);

    const done = draw({
      summaryPanelVariantOverride: "panel",
      goal: goalOf({ status: "verified", timeUsedSeconds: 3661 }),
      onPauseGoal: vi.fn(),
      onResumeGoal: vi.fn(),
    });
    expect(done.container.querySelector("[data-goal-action='pause']")).toBeNull();
    expect(done.container.querySelector("[data-goal-action='resume']")).toBeNull();
    expect(done.container.querySelector("[aria-label='目标已完成，任务结束']")).not.toBeNull();
    expect(
      done.container.querySelector("[data-goal-elapsed-seconds='3661']")?.textContent,
    ).toContain("1小时");
  });

  it("没有暂停回调时暂停钮禁用，而不是藏起来误导用户", () => {
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      goal: goalOf(),
    });
    const pause = container.querySelector<HTMLButtonElement>("[data-goal-action='pause']")!;
    expect(pause.disabled).toBe(true);
  });
});

describe("ConversationStatusPanel 进程（计划）分区", () => {
  it("逐项画状态，已完成带删除线样式，头部报完成数", () => {
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      plan: planOf([
        { id: "p1", content: "已做完的一步", status: "completed" },
        { id: "p2", content: "正在做的一步", status: "inProgress" },
        { id: "p3", content: "还没做的一步", status: "pending" },
      ]),
    });
    const items = [...container.querySelectorAll("[data-plan-status]")];
    expect(items.map((i) => i.getAttribute("data-plan-status"))).toEqual([
      "completed",
      "inProgress",
      "pending",
    ]);
    expect(items[0]?.textContent).toContain("已做完的一步");
    expect(items[0]?.querySelector("span")?.className).toContain("line-through");
    expect(container.textContent).toContain("1/3");
  });

  it("超过六项时只画焦点窗口，前后折叠预览在触屏点击下展开全文", () => {
    const matchMedia = vi.fn((query: string) => ({
      matches: query.includes("hover: none"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      onchange: null,
      dispatchEvent: vi.fn(() => false),
    }));
    vi.stubGlobal("matchMedia", matchMedia);
    try {
      const items: PlanState["items"] = [
        { id: "i0", content: "归档任务零", status: "completed" },
        { id: "i1", content: "归档任务一", status: "completed" },
        { id: "i2", content: "归档任务二", status: "completed" },
        { id: "i3", content: "当前推进任务", status: "inProgress" },
        { id: "i4", content: "后续任务四", status: "pending" },
        { id: "i5", content: "后续任务五", status: "pending" },
        { id: "i6", content: "后续任务六", status: "pending" },
        { id: "i7", content: "后续任务七", status: "pending" },
      ];
      const { container } = draw({ summaryPanelVariantOverride: "panel", plan: planOf(items) });
      const visible = [...container.querySelectorAll("[data-plan-status]")].map(
        (i) => i.textContent,
      );
      expect(visible).toEqual(["当前推进任务", "后续任务四", "后续任务五"]);
      const preceding = container.querySelector<HTMLButtonElement>(
        "[data-status-todo-preview-trigger='preceding']",
      )!;
      expect(preceding.textContent).toContain("已完成 3 项");
      click(preceding);
      const preview = document.querySelector("[data-status-todo-preview-content='preceding']");
      expect(preview?.textContent).toContain("归档任务一");
      const following = container.querySelector<HTMLButtonElement>(
        "[data-status-todo-preview-trigger='following']",
      )!;
      expect(following.textContent).toContain("待处理 2 项");
      click(following);
      expect(
        document.querySelector("[data-status-todo-preview-content='following']")?.textContent,
      ).toContain("后续任务六");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("计划分区标题可折叠/再展开（非受控开合）", () => {
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      plan: planOf([{ id: "p1", content: "Step one", status: "pending" }]),
    });
    const trigger = sectionTrigger(container, "plan");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Step one");
  });
});

describe("ConversationStatusPanel 终端分区", () => {
  it("展开后按启动序画行、已运行时长，点行打开 bash、点停止只停不打开", () => {
    const onOpenBackgroundBash = vi.fn();
    const onCancelBackgroundWork = vi.fn();
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      backgroundWorks: [
        bashWork({ workId: "bash-late", title: "晚启动的任务", startedAt: NOW - 10_000 }),
        bashWork(),
      ],
      onOpenBackgroundBash,
      onCancelBackgroundWork,
    });
    click(sectionTrigger(container, "terminal"));
    const items = [...container.querySelectorAll("[data-work-id]")];
    expect(items.map((i) => i.getAttribute("data-work-id"))).toEqual(["bash-1", "bash-late"]);
    expect(items[0]?.textContent).toContain("运行测试套件");
    expect(items[0]?.textContent).toContain("已运行 1 分 1 秒");
    click(items[0]!.querySelector("[data-testid='background-bash-open']"));
    expect(onOpenBackgroundBash).toHaveBeenCalledWith(
      expect.objectContaining({ workId: "bash-1" }),
    );
    const cancel = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.getAttribute("aria-label")?.includes("停止运行中的后台任务"),
    )!;
    click(cancel);
    expect(onCancelBackgroundWork).toHaveBeenCalledWith("bash-1");
    expect(onOpenBackgroundBash).toHaveBeenCalledTimes(1);
  });

  it("不可取消的终端不画停止钮；非 running 的 bash 不入面板", () => {
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      backgroundWorks: [
        bashWork({ cancellable: false }),
        bashWork({
          workId: "bash-done",
          title: "已结束任务",
          status: "failed",
          startedAt: NOW - 5000,
        }),
      ],
      onCancelBackgroundWork: vi.fn(),
    });
    expect(container.textContent).not.toContain("已结束任务");
    click(sectionTrigger(container, "terminal"));
    expect(container.textContent).toContain("运行测试套件");
    expect(
      [...container.querySelectorAll("button")].some((b) =>
        b.getAttribute("aria-label")?.includes("停止运行中的后台任务"),
      ),
    ).toBe(false);
  });

  it("受控开合：宿主说开着时行直接在，点标题只回意图不自行翻转", () => {
    const onTerminalSectionOpenChange = vi.fn();
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      backgroundWorks: [bashWork()],
      terminalSectionOpen: true,
      onTerminalSectionOpenChange,
    });
    expect(container.textContent).toContain("运行测试套件");
    const trigger = sectionTrigger(container, "terminal");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    click(trigger);
    expect(onTerminalSectionOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("ConversationStatusPanel 运行计时", () => {
  it("终端、工作流与子代理共用时钟时间，断线后不继续增加用时", () => {
    const props: PanelProps = {
      summaryPanelVariantOverride: "panel",
      terminalSectionOpen: true,
      agentSectionOpen: true,
      backgroundWorks: [bashWork(), workflowWork({ startedAt: NOW - 14_000 })],
      workflowRuns: [makeRun()],
      runningSubagents: [subagentOf()],
    };
    const node = (timersPaused: boolean) =>
      wrap(
        <ConversationStatusPanel workspacePath="F:/ws" {...props} timersPaused={timersPaused} />,
      );
    const { container, rerender } = render(node(false));
    function elapsed() {
      return {
        terminal: container.querySelector("[data-work-id='bash-1']")?.textContent,
        workflow: container.querySelector("[data-workflow-run-elapsed]")?.textContent,
        agent: container.querySelector("[data-child-session-id='child-1']")?.textContent,
      };
    }
    expect(elapsed()).toEqual({
      terminal: expect.stringContaining("已运行 1 分 1 秒"),
      workflow: "14秒",
      agent: expect.stringContaining("已运行 30 秒"),
    });
    act(() => vi.advanceTimersByTime(2_000));
    const beforeDisconnect = elapsed();
    expect(beforeDisconnect).toEqual({
      terminal: expect.stringContaining("已运行 1 分 3 秒"),
      workflow: "16秒",
      agent: expect.stringContaining("已运行 32 秒"),
    });
    rerender(node(true));
    act(() => vi.advanceTimersByTime(3_000));
    expect(elapsed()).toEqual(beforeDisconnect);
  });

  it("执行中的目标把本轮时长累加到历史用时，暂停时以新投影冻结", () => {
    const goal = goalOf({ activeRunStartedAtMs: NOW - 3000 });
    const node = (state: GoalState) =>
      wrap(
        <ConversationStatusPanel
          workspacePath="F:/ws"
          summaryPanelVariantOverride="panel"
          goal={state}
        />,
      );
    const { container, rerender } = render(node(goal));
    const elapsed = () => container.querySelector("[data-goal-elapsed-seconds]")?.textContent;
    expect(elapsed()).toBe("2分 8秒");
    act(() => vi.advanceTimersByTime(2_000));
    expect(elapsed()).toBe("2分 10秒");
    rerender(node({ ...goal, status: "paused", activeRunStartedAtMs: null, timeUsedSeconds: 130 }));
    act(() => vi.advanceTimersByTime(2_000));
    expect(elapsed()).toBe("2分 10秒");
  });
});

describe("ConversationStatusPanel 工作流分区", () => {
  it("联接 run 与同 id 工作：名字、阶段词、时长在行上，点行开详情、点停止只停", () => {
    const onOpenWorkflowRun = vi.fn();
    const onCancelBackgroundWork = vi.fn();
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      backgroundWorks: [workflowWork()],
      workflowRuns: [makeRun()],
      onOpenWorkflowRun,
      onCancelBackgroundWork,
    });
    const row = container.querySelector("[data-workflow-run-id='run-1']")!;
    expect(row.textContent).toContain("调研与开发");
    expect(row.textContent).toContain("Build");
    const elapsed = row.querySelector("[data-workflow-run-elapsed='true']");
    expect(elapsed?.textContent).toContain("1小时");
    expect(elapsed?.textContent).not.toContain("秒");
    click(row.querySelector("[data-workflow-run-details-trigger='true']"));
    expect(onOpenWorkflowRun).toHaveBeenCalledWith({
      runId: "run-1",
      toolCallId: "tool-1",
      workflowName: "调研与开发",
    });
    const stop = [...row.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.getAttribute("aria-label")?.includes("停止运行"),
    )!;
    click(stop);
    expect(onCancelBackgroundWork).toHaveBeenCalledWith("run-1");
    expect(onOpenWorkflowRun).toHaveBeenCalledTimes(1);
  });

  it("pending 的 run 只报状态词、没有时长；没联接 toolCallId 时行不可点开", () => {
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      workflowRuns: [
        makeRun({ status: "pending", toolCallId: undefined, currentPhase: undefined }),
      ],
    });
    const row = container.querySelector("[data-workflow-run-id='run-1']")!;
    expect(row.textContent).toContain("待启动");
    expect(row.querySelector("[data-workflow-run-elapsed]")).toBeNull();
    expect(row.querySelector("[data-workflow-run-details-trigger]")).toBeNull();
    // 未命名（无工作行题名）时用本地化兜底名，而不是 run id 上墙。
    expect(row.textContent).not.toContain("run-1");
  });

  it("无阶段的工作流显示真实步数；已交付的后台任务不再有停止入口，仍能打开实例", () => {
    const onOpenWorkflowRun = vi.fn();
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      workflowRuns: [
        makeRun({
          currentPhase: undefined,
          phases: [],
          nodes: [
            { siteId: "resolve", ordinal: 1, kind: "world-read", phase: "settled", outcome: "ok" },
            { siteId: "publish", ordinal: 1, kind: "world-read", phase: "executing" },
          ],
        }),
      ],
      backgroundWorks: [workflowWork({ title: "run-1", status: "resultPending" })],
      onOpenWorkflowRun,
      onCancelBackgroundWork: vi.fn(),
    });
    const row = container.querySelector("li[data-workflow-run-id='run-1']")!;
    expect(row.textContent).toContain("工作流脚本");
    expect(row.textContent).toContain("1/2 步");
    expect(row.querySelector("button[aria-label='停止运行']")).toBeNull();
    const detail = row.querySelector<HTMLButtonElement>("[data-workflow-run-details-trigger]")!;
    expect(detail.getAttribute("aria-label")).toContain("1/2 步");
    click(detail);
    expect(onOpenWorkflowRun).toHaveBeenCalledExactlyOnceWith({
      runId: "run-1",
      toolCallId: "tool-1",
    });
  });

  it("老 CLI 只发 workflow 工作没有 run 投影：只剩题名与停止入口的降级行追加在后", () => {
    const onCancelBackgroundWork = vi.fn();
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      backgroundWorks: [
        workflowWork({ workId: "orphan-run", title: "旧版工作流", startedAt: NOW - 5000 }),
      ],
      onCancelBackgroundWork,
    });
    const row = container.querySelector("[data-workflow-run-id='orphan-run']")!;
    expect(row.textContent).toContain("旧版工作流");
    expect(row.querySelector("[data-workflow-island-line='phase']")).toBeNull();
    const stop = [...row.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.getAttribute("aria-label")?.includes("停止运行"),
    )!;
    click(stop);
    expect(onCancelBackgroundWork).toHaveBeenCalledWith("orphan-run");
  });

  it("已结束目录页脚：有计数与会话时可点开目录；缺会话时只剩计数事实、不画入口", () => {
    const onOpenWorkflowRunDirectory = vi.fn();
    const withSession = draw({
      summaryPanelVariantOverride: "panel",
      workflowRuns: [makeRun()],
      endedWorkflowRunCount: 4,
      parentSessionId: "session-1",
      onOpenWorkflowRunDirectory,
    });
    const footer = withSession.container.querySelector(
      "[data-testid='workflow-run-directory-trigger']",
    )!;
    expect(footer.textContent).toContain("已结束的工作流");
    expect(footer.textContent).toContain("4");
    click(footer);
    expect(onOpenWorkflowRunDirectory).toHaveBeenCalledWith({ parentSessionId: "session-1" });

    const withoutSession = draw({
      summaryPanelVariantOverride: "panel",
      workflowRuns: [makeRun()],
      endedWorkflowRunCount: 4,
      onOpenWorkflowRunDirectory: vi.fn(),
    });
    expect(
      withoutSession.container.querySelector("[data-testid='workflow-run-directory-trigger']"),
    ).toBeNull();
  });

  it("只有已结束 run 时面板靠目录入口保活：胶囊报已结束计数，点胶囊同时展开工作流分区", () => {
    const onVariantChange = vi.fn();
    const onWorkflowSectionOpenChange = vi.fn();
    const { container } = draw({
      summaryPanelVariantOverride: "mini",
      onVariantChange,
      onWorkflowSectionOpenChange,
      endedWorkflowRunCount: 3,
      parentSessionId: "session-1",
      onOpenWorkflowRunDirectory: vi.fn(),
    });
    expect(container.textContent).toContain("已结束的工作流");
    expect(container.textContent).toContain("3");
    click(container.querySelector("button[aria-label='展开状态']"));
    expect(onWorkflowSectionOpenChange).toHaveBeenCalledWith(true);
    expect(onVariantChange).toHaveBeenCalledWith("panel");
  });
});

describe("ConversationStatusPanel 智能体分区", () => {
  it("展开后点行开子代理会话、点停止只停；无父会话时行不可点开", () => {
    const onOpenSubagentSession = vi.fn();
    const onStopSubagent = vi.fn();
    const { container } = draw({
      summaryPanelVariantOverride: "panel",
      runningSubagents: [
        subagentOf({
          childSessionId: "child-late",
          title: "晚启动的智能体",
          startedAt: NOW - 5000,
        }),
        subagentOf({ stopControl: { taskId: "task-1", executionId: "exec-1" } }),
      ],
      parentSessionId: "session-1",
      rootSessionId: "root-1",
      onOpenSubagentSession,
      onStopSubagent,
    });
    click(sectionTrigger(container, "agent"));
    const items = [...container.querySelectorAll("[data-testid='v4-running-subagent-item']")];
    expect(items.map((i) => i.getAttribute("data-child-session-id"))).toEqual([
      "child-1",
      "child-late",
    ]);
    const first = items[0]!;
    click(first.querySelector("[data-running-subagent-session-trigger='true']"));
    expect(onOpenSubagentSession).toHaveBeenCalledWith({
      rootSessionId: "root-1",
      parentSessionId: "session-1",
      childSessionId: "child-1",
      subagentType: "explorer",
      title: "探索代码库",
    });
    const stop = first.querySelector<HTMLButtonElement>(
      "[data-testid='v4-running-subagent-stop']",
    )!;
    click(stop);
    expect(onStopSubagent).toHaveBeenCalledWith({ taskId: "task-1", executionId: "exec-1" });
    expect(onOpenSubagentSession).toHaveBeenCalledTimes(1);

    const noParent = draw({
      summaryPanelVariantOverride: "panel",
      agentSectionOpen: true,
      runningSubagents: [subagentOf()],
      onOpenSubagentSession: vi.fn(),
    });
    expect(noParent.container.querySelector("[data-running-subagent-session-trigger]")).toBeNull();
    expect(noParent.container.textContent).toContain("探索代码库");
  });

  it("停止在途时停止钮禁用且 aria-busy；没有 stopControl 时没有停止钮", () => {
    const pending = draw({
      summaryPanelVariantOverride: "panel",
      agentSectionOpen: true,
      runningSubagents: [subagentOf({ stopControl: { taskId: "task-1", executionId: "exec-1" } })],
      pendingSubagentStops: new Set([JSON.stringify(["task-1", "exec-1"])]),
      onStopSubagent: vi.fn(),
    });
    const stop = pending.container.querySelector<HTMLButtonElement>(
      "[data-testid='v4-running-subagent-stop']",
    )!;
    expect(stop.disabled).toBe(true);
    expect(stop.getAttribute("aria-busy")).toBe("true");

    const noControl = draw({
      summaryPanelVariantOverride: "panel",
      agentSectionOpen: true,
      runningSubagents: [subagentOf()],
      onStopSubagent: vi.fn(),
    });
    expect(
      noControl.container.querySelector("[data-testid='v4-running-subagent-stop']"),
    ).toBeNull();
  });
});

describe("ConversationStatusPanel 胶囊优先级", () => {
  const mini = (props: PanelProps) => draw({ summaryPanelVariantOverride: "mini", ...props });

  it("在跑工作流排最前：名字与阶段词、其余计数，压过计划与目标", () => {
    const { container } = mini({
      workflowRuns: [
        makeRun(),
        makeRun({ runId: "run-2", toolCallId: "tool-2", currentPhase: "Plan" }),
      ],
      backgroundWorks: [workflowWork(), workflowWork({ workId: "run-2", title: "第二条" })],
      plan: planOf([{ id: "p1", content: "不应出现的计划项", status: "inProgress" }]),
      goal: goalOf(),
    });
    const pill = container.querySelector("[data-workflow-pill='run-1']")!;
    expect(pill.textContent).toContain("调研与开发");
    expect(container.textContent).toContain("+1");
    expect(container.textContent).not.toContain("不应出现的计划项");
  });

  it("无工作流时当前计划项优先于活动目标；全完成后落到最后一项已完成", () => {
    const current = mini({
      plan: planOf([
        { id: "p1", content: "已完成首项", status: "completed" },
        { id: "p2", content: "当前推进项", status: "inProgress" },
      ]),
      goal: goalOf(),
    });
    expect(current.container.textContent).toContain("当前推进项");

    const allDone = mini({
      plan: planOf([
        { id: "p1", content: "早期完成项", status: "completed" },
        { id: "p2", content: "最后完成项", status: "completed" },
      ]),
    });
    expect(allDone.container.textContent).toContain("最后完成项");
  });

  it("活动目标压过 Git 变更；已核验目标在无计划时兜底", () => {
    const active = mini({
      goal: goalOf({ summaryTitle: "活动目标题" }),
      gitSummary: gitSummary(),
      gitWorktreeChangeSummary: { added: 3, removed: 1 },
      onRefreshGit: vi.fn(),
    });
    expect(active.container.textContent).toContain("活动目标题");

    const done = mini({ goal: goalOf({ status: "verified", summaryTitle: "已核验目标题" }) });
    expect(done.container.textContent).toContain("已核验目标题");
  });

  it("只有 Git 变更时胶囊报更改与增删", () => {
    const { container } = mini({
      gitSummary: gitSummary(),
      gitWorktreeChangeSummary: { added: 5, removed: 2 },
      onRefreshGit: vi.fn(),
    });
    expect(container.textContent).toContain("更改");
    expect(container.textContent).toContain("+5");
  });

  it("实时任务的胶囊统计区分纯子代理、纯终端与混合活动", () => {
    const agents = mini({
      runningSubagents: [subagentOf(), subagentOf({ childSessionId: "child-2" })],
    });
    expect(agents.container.textContent).toContain("2 运行");

    const bash = mini({ backgroundWorks: [bashWork()] });
    expect(bash.container.textContent).toContain("1 后台");

    const mixed = mini({ backgroundWorks: [bashWork()], runningSubagents: [subagentOf()] });
    const summary = mixed.container.querySelector("button[aria-label='展开状态']")!;
    expect(summary.textContent).toContain("2 运行");
    expect(summary.textContent).not.toContain("后台");
  });
});
