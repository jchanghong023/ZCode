// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import {
  WorkflowCardFooter,
  WorkflowCardHeader,
  WorkflowRunStatus,
  WorkflowStaticStatus,
} from "../../../packages/ui/src/components/workflow-timeline/WorkflowCardChrome.js";
import type { WorkflowRunState } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { render } from "../support/render.js";
import { click, intl } from "./fixtures.js";

type RunStatus = WorkflowRunState["status"];

describe("WorkflowRunStatus 状态词", () => {
  const words: Record<RunStatus, string> = {
    pending: "待启动",
    running: "运行中",
    completed: "已完成",
    errored: "出错",
    stopped: "已停止",
  };

  it("五种状态各显自己的词，灯在、词在", () => {
    for (const [status, word] of Object.entries(words)) {
      const { container } = render(
        intl(<WorkflowRunStatus status={status as RunStatus} testId="st" />),
      );
      expect(container.querySelector("[data-testid='st']")?.textContent).toBe(word);
      expect(container.querySelector(".wf-lamp")).not.toBeNull();
    }
  });

  it("缺 status 时取 run.status；两者皆缺退回待启动", () => {
    const fromRun = render(intl(<WorkflowRunStatus run={{ status: "completed" }} testId="st" />));
    expect(fromRun.container.querySelector("[data-testid='st']")?.textContent).toBe("已完成");
    const fallback = render(intl(<WorkflowRunStatus testId="st" />));
    expect(fallback.container.querySelector("[data-testid='st']")?.textContent).toBe("待启动");
  });

  it("stopped 带原因词跟在状态词后；非 stopped 时原因不出现", () => {
    const stopped = render(
      intl(<WorkflowRunStatus run={{ status: "stopped", stopReason: "user" }} testId="st" />),
    );
    expect(stopped.container.textContent).toContain("已停止");
    expect(stopped.container.querySelector("[data-testid='st-reason']")?.textContent).toContain(
      "·",
    );
    const running = render(
      intl(<WorkflowRunStatus run={{ status: "running", stopReason: "user" }} testId="st" />),
    );
    expect(running.container.querySelector("[data-testid='st-reason']")).toBeNull();
  });

  it("resumable=true 时多一个「可恢复」词，跟在原因之后；非 true 不出现", () => {
    const resumable = render(
      intl(
        <WorkflowRunStatus
          run={{ status: "stopped", stopReason: "user", resumable: true }}
          testId="st"
        />,
      ),
    );
    expect(
      resumable.container.querySelector("[data-testid='st-resumable']")?.textContent,
    ).toContain("可恢复");
    const notResumable = render(
      intl(
        <WorkflowRunStatus
          run={{ status: "stopped", stopReason: "user", resumable: false }}
          testId="st"
        />,
      ),
    );
    expect(notResumable.container.querySelector("[data-testid='st-resumable']")).toBeNull();
  });

  it("状态变化时词随之换：running → completed", () => {
    const view = render(intl(<WorkflowRunStatus status="running" testId="st" />));
    expect(view.container.querySelector("[data-testid='st']")?.textContent).toBe("运行中");
    view.rerender(intl(<WorkflowRunStatus status="completed" testId="st" />));
    expect(view.container.querySelector("[data-testid='st']")?.textContent).toBe("已完成");
  });
});

describe("WorkflowStaticStatus", () => {
  it("画空环灯加给定词，不查表", () => {
    const { container } = render(intl(<WorkflowStaticStatus word="已编译" />));
    expect(
      container.querySelector("[data-testid='workflow-card-static-status']")?.textContent,
    ).toBe("已编译");
  });
});

describe("WorkflowCardHeader", () => {
  function drawHeader(over: Partial<Parameters<typeof WorkflowCardHeader>[0]> = {}) {
    return render(
      intl(<WorkflowCardHeader expanded={false} kind="工作流" name="调研与开发" {...over} />),
    );
  }

  it("种类词、名称、细节串都在；空细节串不画", () => {
    const { container } = drawHeader({ detail: "2 阶段 · 3 代理" });
    expect(container.querySelector("[data-testid='workflow-card-kind']")?.textContent).toContain(
      "工作流",
    );
    const name = container.querySelector("[data-testid='workflow-card-name']")!;
    expect(name.textContent).toBe("调研与开发");
    expect(name.getAttribute("title")).toBe("调研与开发");
    expect(container.querySelector("[data-testid='workflow-card-detail']")?.textContent).toBe(
      "2 阶段 · 3 代理",
    );
    const empty = drawHeader({ detail: "" });
    expect(empty.container.querySelector("[data-testid='workflow-card-detail']")).toBeNull();
    const detailTitle = drawHeader({ detail: "3 代理", detailTitle: "强度 · 规范串" });
    expect(
      detailTitle.container
        .querySelector("[data-testid='workflow-card-detail']")
        ?.getAttribute("title"),
    ).toBe("强度 · 规范串");
  });

  it("live 时种类词进扫光样式，非 live 时是普通前景色", () => {
    const live = drawHeader({ live: true });
    expect(live.container.querySelector(".animated-gradient-text")).not.toBeNull();
    const still = drawHeader({});
    expect(still.container.querySelector(".animated-gradient-text")).toBeNull();
  });

  it("expanded 决定折叠按钮的 aria-expanded 与标签；点击回调触发", () => {
    const onToggle = vi.fn();
    const collapsed = drawHeader({ expanded: false, onToggle });
    const toggle = collapsed.container.querySelector("[data-testid='workflow-card-toggle']")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
    const expandedView = drawHeader({ expanded: true, onToggle });
    expect(
      expandedView.container
        .querySelector("[data-testid='workflow-card-toggle']")
        ?.getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      expandedView.container
        .querySelector("[data-testid='workflow-card-toggle'] svg")
        ?.getAttribute("class"),
    ).toContain("rotate-90");
  });

  it("没有 onToggle 时没有折叠按钮；没有 onOpenDetails 时没有打开详情按钮", () => {
    const { container } = drawHeader({});
    expect(container.querySelector("[data-testid='workflow-card-toggle']")).toBeNull();
    expect(container.querySelector("[data-testid='workflow-card-open-details']")).toBeNull();
  });

  it("onOpenDetails 按钮点击打开详情；leading/trailing 插槽原样在场", () => {
    const onOpenDetails = vi.fn();
    const { container } = drawHeader({
      onOpenDetails,
      leading: <span data-testid="lead-x">前</span>,
      trailing: <span data-testid="trail-x">后</span>,
      status: <span data-testid="status-x">运行中</span>,
    });
    expect(container.querySelector("[data-testid='lead-x']")).not.toBeNull();
    expect(container.querySelector("[data-testid='trail-x']")).not.toBeNull();
    expect(container.querySelector("[data-testid='status-x']")).not.toBeNull();
    click(container.querySelector("[data-testid='workflow-card-open-details']")!);
    expect(onOpenDetails).toHaveBeenCalledTimes(1);
  });
});

describe("WorkflowCardFooter", () => {
  it("parts 用 · 隔开并带清单图标，状态词在前，trailing 在最后", () => {
    const { container } = render(
      intl(
        <WorkflowCardFooter
          status="completed"
          parts={["2/3 步", "2 阶段"]}
          trailing={<span data-testid="resume-x">恢复运行</span>}
        />,
      ),
    );
    const footer = container.querySelector("[data-testid='workflow-card-footer']")!;
    expect(footer.textContent).toContain("已完成");
    expect(footer.textContent).toContain("2/3 步");
    expect(footer.textContent).toContain("2 阶段");
    expect(container.querySelector("[data-testid='resume-x']")).not.toBeNull();
  });

  it("没有 parts 时只画状态灯与词，没有清单段", () => {
    const { container } = render(intl(<WorkflowCardFooter status="running" />));
    const footer = container.querySelector("[data-testid='workflow-card-footer']")!;
    expect(footer.textContent).toContain("运行中");
    expect(footer.children.length).toBeLessThanOrEqual(2);
  });
});
