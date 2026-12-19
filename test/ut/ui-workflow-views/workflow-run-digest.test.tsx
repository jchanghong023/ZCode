// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { WorkflowRunDigest } from "../../../packages/ui/src/components/workflow-timeline/WorkflowRunDigest.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import type { WorkflowRunState } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { render } from "../support/render.js";
import { click, intl, keyDown, makeGraph, makeRun, makeSummary } from "./fixtures.js";

function drawDigest(
  over: Partial<Parameters<typeof WorkflowRunDigest>[0]> = {},
  runOver: Partial<WorkflowRunState> = {},
) {
  const run = makeRun(runOver);
  return render(
    intl(
      <WorkflowRunDigest
        graph={makeGraph()}
        name="调研与开发"
        runId={run.runId}
        summary={makeSummary(run)}
        testIdKey="k1"
        {...over}
      />,
    ),
  );
}

const sectionOf = (container: HTMLElement) =>
  container.querySelector("[data-workflow-run-digest='true']")!;

describe("WorkflowRunDigest 无投影（已结束）", () => {
  it("没有 summary 时只画中性单行：种类词「工作流已结束」、无轨道无按钮（除详情）", () => {
    const { container } = drawDigest({ summary: undefined, graph: makeGraph() });
    expect(container.textContent).toContain("工作流已结束");
    expect(container.querySelector("[data-testid='workflow-timeline']")).toBeNull();
    expect(container.querySelector("[data-testid='workflow-digest-cancel']")).toBeNull();
    expect(container.querySelector("[data-testid='workflow-digest-resume']")).toBeNull();
    expect(sectionOf(container).getAttribute("data-workflow-run-status")).toBe("absent");
  });

  it("给了 onOpenRun 时 ⤢ 仍在且可点开详情", () => {
    const onOpenRun = vi.fn();
    const { container } = drawDigest({ summary: undefined, onOpenRun });
    click(container.querySelector("[data-testid='workflow-card-open-details']")!);
    expect(onOpenRun).toHaveBeenCalledWith();
  });
});

describe("WorkflowRunDigest 活投影", () => {
  it("画时间线（真实图+run）：站名与药丸都在，section 状态是 running", () => {
    const { container } = drawDigest({});
    expect(container.textContent).toContain("工作流运行中");
    expect(container.querySelector("[data-testid='workflow-timeline']")).not.toBeNull();
    expect(container.textContent).toContain("Plan");
    expect(container.textContent).toContain("工程师");
    expect(sectionOf(container).getAttribute("data-workflow-run-status")).toBe("running");
  });

  it("没有 graph 时不画轨道（行窗口没带发起行），但状态行仍在", () => {
    const { container } = drawDigest({ graph: undefined });
    expect(container.textContent).toContain("工作流运行中");
    expect(container.querySelector("[data-testid='workflow-timeline']")).toBeNull();
    expect(sectionOf(container).getAttribute("role")).toBeNull();
  });

  it("stopped+superseded 的种类词说「已被替代」而不是「已停止」", () => {
    const { container } = drawDigest(
      {},
      { status: "stopped", stopReason: "superseded", resumable: true },
    );
    expect(container.textContent).toContain("工作流已被替代");
  });
});

describe("WorkflowRunDigest Stop / Resume", () => {
  it("running 时有 Stop：点后进入「正在停止…」禁用态，onCancel 只被调一次", async () => {
    const onCancel = vi.fn(() => new Promise<boolean>(() => {}));
    const { container } = drawDigest({ onCancel });
    const stop = container.querySelector("[data-testid='workflow-digest-cancel']")!;
    expect(stop).not.toBeNull();
    click(stop);
    await act(async () => {});
    const disabled = container.querySelector(
      "[data-testid='workflow-digest-cancel']",
    ) as HTMLButtonElement;
    expect(disabled.disabled).toBe(true);
    expect(disabled.getAttribute("aria-label")).toContain("正在停止");
    click(disabled);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("onCancel 返回 false（宿主拒绝）时按钮复位可重试", async () => {
    const onCancel = vi.fn(() => false);
    const { container } = drawDigest({ onCancel });
    click(container.querySelector("[data-testid='workflow-digest-cancel']")!);
    await act(async () => {});
    const btn = container.querySelector(
      "[data-testid='workflow-digest-cancel']",
    ) as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    click(btn);
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("onCancel 抛错（reject）时同样复位，不永久禁用", async () => {
    const onCancel = vi.fn(() => Promise.reject(new Error("连接失败")));
    const { container } = drawDigest({ onCancel });
    click(container.querySelector("[data-testid='workflow-digest-cancel']")!);
    await act(async () => {});
    const btn = container.querySelector(
      "[data-testid='workflow-digest-cancel']",
    ) as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
  });

  it("没给 onCancel 时 running 也不画 Stop", () => {
    const { container } = drawDigest({});
    expect(container.querySelector("[data-testid='workflow-digest-cancel']")).toBeNull();
  });

  it("stopped+resumable+onResume 时画 Resume 且点击触发；缺一即不画", () => {
    const onResume = vi.fn();
    const shown = drawDigest(
      { onResume },
      { status: "stopped", stopReason: "user", resumable: true },
    );
    const resume = shown.container.querySelector("[data-testid='workflow-digest-resume']")!;
    expect(resume.textContent).toContain("恢复运行");
    click(resume);
    expect(onResume).toHaveBeenCalledTimes(1);

    const noCallback = drawDigest({}, { status: "stopped", stopReason: "user", resumable: true });
    expect(noCallback.container.querySelector("[data-testid='workflow-digest-resume']")).toBeNull();

    const notResumable = drawDigest({ onResume }, { status: "stopped", stopReason: "user" });
    expect(
      notResumable.container.querySelector("[data-testid='workflow-digest-resume']"),
    ).toBeNull();
  });

  it("Stop 与 Resume 互斥：running 只有 Stop、stopped 只有 Resume", () => {
    const running = drawDigest({ onResume: vi.fn(), onCancel: vi.fn() });
    expect(
      running.container.querySelector("[data-testid='workflow-digest-cancel']"),
    ).not.toBeNull();
    expect(running.container.querySelector("[data-testid='workflow-digest-resume']")).toBeNull();
    const stopped = drawDigest(
      { onResume: vi.fn(), onCancel: vi.fn() },
      { status: "stopped", stopReason: "user", resumable: true },
    );
    expect(stopped.container.querySelector("[data-testid='workflow-digest-cancel']")).toBeNull();
    expect(
      stopped.container.querySelector("[data-testid='workflow-digest-resume']"),
    ).not.toBeNull();
  });
});

describe("WorkflowRunDigest 待答问题与留白芯片", () => {
  it("pendingQuestions>0 时问题芯片可见且点击开整个 run（没给回调时是静态文本）", () => {
    const onOpenRun = vi.fn();
    const clickable = drawDigest({ pendingQuestions: 2, onOpenRun });
    const chip = clickable.container.querySelector("[data-testid='workflow-digest-questions']")!;
    expect(chip.textContent).toContain("2 个待答问题");
    expect(chip.tagName).toBe("BUTTON");
    click(chip);
    expect(onOpenRun).toHaveBeenCalledTimes(1);

    const staticChip = drawDigest({ pendingQuestions: 1 });
    const staticEl = staticChip.container.querySelector(
      "[data-testid='workflow-digest-questions']",
    )!;
    expect(staticEl.tagName).toBe("SPAN");
    expect(staticEl.textContent).toContain("1 个待答问题");

    const none = drawDigest({ pendingQuestions: 0 });
    expect(none.container.querySelector("[data-testid='workflow-digest-questions']")).toBeNull();
  });

  it("waiting 留白芯片与问题芯片可同时在；计数只数 waiting、不数 filled", () => {
    const { container } = drawDigest(
      { pendingQuestions: 1 },
      {
        holes: [
          { siteId: "hole#aaaaaaaa", ordinal: 0, name: "甲", state: "waiting" },
          { siteId: "hole#bbbbbbbb", ordinal: 0, name: "乙", state: "waiting" },
          { siteId: "hole#cccccccc", ordinal: 0, name: "丙", state: "filled" },
        ],
      },
    );
    expect(container.querySelector("[data-testid='workflow-digest-questions']")).not.toBeNull();
    expect(container.querySelector("[data-testid='workflow-digest-holes']")?.textContent).toContain(
      "2 处留白待补全",
    );
  });
});

describe("WorkflowRunDigest 折叠", () => {
  it("默认展开有药丸；点空白区收起后只剩阶段线（药丸列清空），再点展开恢复", () => {
    const { container } = drawDigest({});
    const section = sectionOf(container);
    expect(section.getAttribute("data-expanded")).toBe("true");
    expect(container.querySelectorAll("[data-testid='workflow-agent-pill']")).toHaveLength(2);
    click(container.querySelector("[data-testid='workflow-card-kind']")!);
    expect(section.getAttribute("data-expanded")).toBe("false");
    expect(container.querySelectorAll("[data-testid='workflow-agent-pill']")).toHaveLength(0);
    expect(container.textContent).toContain("Plan");
  });

  it("点药丸不折叠卡片、只打开药丸；点 ⤢ 也不折叠", () => {
    const onOpenPill = vi.fn();
    const onOpenRun = vi.fn();
    const { container } = drawDigest({ onOpenPill, onOpenRun });
    const section = sectionOf(container);
    const pill = container.querySelector("[data-testid='workflow-agent-pill']")!;
    click(pill);
    expect(section.getAttribute("data-expanded")).toBe("true");
    click(container.querySelector("[data-testid='workflow-card-open-details']")!);
    expect(section.getAttribute("data-expanded")).toBe("true");
    expect(onOpenRun).toHaveBeenCalled();
  });

  it("键盘 Enter/空格在卡身上切换折叠，在按钮上不切换（按钮自己的键盘行为优先）", () => {
    const { container } = drawDigest({});
    const section = sectionOf(container);
    keyDown(section, "Enter");
    expect(section.getAttribute("data-expanded")).toBe("false");
    keyDown(section, " ");
    expect(section.getAttribute("data-expanded")).toBe("true");
    const toggleless = container.querySelector("[data-testid='workflow-card-kind']")!;
    keyDown(toggleless, "x");
    expect(section.getAttribute("data-expanded")).toBe("true");
  });
});

describe("WorkflowRunDigest 产物与截断", () => {
  it("run 有 artifacts 时画产物条，点产物开它且不折叠卡；没有 artifacts 时整条缺席", () => {
    const onOpenArtifact = vi.fn();
    const withArtifacts = drawDigest(
      { onOpenArtifact },
      {
        artifacts: [
          { id: "a1", kind: "file", title: "报告.pdf", version: 1 },
          { id: "a2", kind: "markdown", title: "纪要", version: 1 },
        ],
      },
    );
    expect(
      withArtifacts.container.querySelector("[data-testid='workflow-digest-artifacts']"),
    ).not.toBeNull();
    const pill = withArtifacts.container.querySelector("[data-testid='workflow-digest-artifact']")!;
    click(pill);
    expect(onOpenArtifact).toHaveBeenCalledWith("a1");
    expect(sectionOf(withArtifacts.container).getAttribute("data-expanded")).toBe("true");

    const none = drawDigest({});
    expect(none.container.querySelector("[data-testid='workflow-digest-artifacts']")).toBeNull();
  });

  it("truncated 且有表外步数时画「仅展示 n/m 步」；步数不缺时不画", () => {
    const truncated = drawDigest(
      {},
      {
        truncated: true,
        usage: { spentTokens: 1, nodesUsed: 3, nodesUnlisted: 2 },
      },
    );
    expect(
      truncated.container.querySelector("[data-testid='workflow-digest-truncated']")?.textContent,
    ).toContain("仅展示 2/4 步的详情");

    const notTruncated = drawDigest(
      {},
      { truncated: false, usage: { spentTokens: 1, nodesUsed: 3, nodesUnlisted: 2 } },
    );
    expect(
      notTruncated.container.querySelector("[data-testid='workflow-digest-truncated']"),
    ).toBeNull();
  });

  it("状态从 running 变 stopped（rerender 新 summary）：Stop 换成 Resume 位", async () => {
    const run = makeRun({});
    const view = render(
      intl(
        <WorkflowRunDigest
          graph={makeGraph()}
          name="调研与开发"
          onResume={vi.fn()}
          runId={run.runId}
          summary={makeSummary(run)}
          testIdKey="k1"
        />,
      ),
    );
    expect(view.container.querySelector("[data-testid='workflow-digest-resume']")).toBeNull();
    const stopped = makeRun({ status: "stopped", stopReason: "user", resumable: true });
    view.rerender(
      intl(
        <WorkflowRunDigest
          graph={makeGraph()}
          name="调研与开发"
          onResume={vi.fn()}
          runId={stopped.runId}
          summary={makeSummary(stopped)}
          testIdKey="k1"
        />,
      ),
    );
    expect(view.container.querySelector("[data-testid='workflow-digest-resume']")).not.toBeNull();
    expect(view.container.textContent).toContain("工作流已停止");
  });

  it("有 settingsHost 时表头有 Configure 钮且排在 Stop 之前；没有 host 时没有（点它开弹层）", async () => {
    const apply = vi.fn(async () => ({
      commandId: "c1",
      status: "accepted" as const,
      revisionAtDecision: 1,
    }));
    const run = makeRun({ concurrencyCeiling: 13, concurrency: { cap: 13, ceiling: 13 } });
    const view = render(
      intl(
        <ServiceProvider
          services={
            {
              modelSelectionService: {
                getView: () => Promise.reject(new Error("无目录")),
              },
            } as never
          }
        >
          <WorkflowRunDigest
            graph={makeGraph()}
            name="调研与开发"
            onCancel={vi.fn()}
            runId={run.runId}
            settingsHost={{ workspacePath: "F:/ws", apply }}
            summary={makeSummary(run)}
            testIdKey="k1"
          />
        </ServiceProvider>,
      ),
    );
    const configure = view.container.querySelector("[data-testid='workflow-digest-configure']")!;
    expect(configure).not.toBeNull();
    // Configure 与 Stop 同在表头：点 Configure 开弹层后改并发、Apply 走宿主 apply
    click(configure);
    await act(async () => {});
    expect(document.querySelector("[data-testid='workflow-run-settings-popover']")).not.toBeNull();
    click(document.querySelector("[data-testid='workflow-run-settings-bound-increase']")!);
    click(document.querySelector("[data-testid='workflow-run-settings-apply']")!);
    await act(async () => {});
    expect(apply).toHaveBeenCalledWith({ maxConcurrency: 14 });
    // 点 Configure 不折叠卡片（弹层交互被拦在卡身开关之外）
    expect(sectionOf(view.container).getAttribute("data-expanded")).toBe("true");

    const noHost = drawDigest({});
    expect(noHost.container.querySelector("[data-testid='workflow-digest-configure']")).toBeNull();
  });
});
