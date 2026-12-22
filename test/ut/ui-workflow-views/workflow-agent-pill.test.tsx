// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import {
  LaneGlyph,
  PillStatusMark,
  WorkflowAgentPill,
} from "../../../packages/ui/src/components/workflow-timeline/WorkflowAgentPill.js";
import type { StepRunStatus } from "../../../packages/ui/src/components/workflow-graph/types.js";
import { render } from "../support/render.js";
import { click, intl } from "./fixtures.js";

function drawPill(props: Parameters<typeof WorkflowAgentPill>[0]) {
  return render(intl(<WorkflowAgentPill {...props} />));
}

describe("PillStatusMark 状态标记", () => {
  it("pending 与 undefined 不画标记（没有可说的状态）", () => {
    for (const status of [undefined, "pending"] as const) {
      const { container } = render(intl(<PillStatusMark status={status} />));
      expect(container.querySelector("[data-testid='workflow-pill-status']")).toBeNull();
      expect(container.textContent).toBe("");
    }
  });

  it("running/done/failed 各画自己的标记，accessible 名是本地化状态词", () => {
    const expected: Record<string, string> = {
      running: "运行中",
      done: "已完成",
      failed: "已失败",
    };
    for (const [status, label] of Object.entries(expected)) {
      const { container } = render(intl(<PillStatusMark status={status as StepRunStatus} />));
      const mark = container.querySelector("[data-testid='workflow-pill-status']")!;
      expect(mark.getAttribute("aria-label")).toBe(label);
      expect(mark.getAttribute("title")).toBe(label);
      expect(mark.getAttribute("role")).toBe("img");
    }
  });

  it("状态切换重挂标记：running 的转圈换成 failed 的叉", () => {
    const view = render(intl(<PillStatusMark status="running" />));
    expect(view.container.querySelector("[aria-label='运行中']")).not.toBeNull();
    view.rerender(intl(<PillStatusMark status="failed" />));
    expect(view.container.querySelector("[aria-label='运行中']")).toBeNull();
    expect(view.container.querySelector("[aria-label='已失败']")).not.toBeNull();
  });
});

describe("WorkflowAgentPill 非打开态", () => {
  it("没有 open 时是 span：名字 + inertTitle 提示，点它不触发任何回调", () => {
    const onOpen = vi.fn();
    const { container } = drawPill({
      name: "研究员",
      laneClass: "agent",
      status: "pending",
      inertTitle: "子代理启动后才有会话记录",
    });
    const pill = container.querySelector("[data-testid='workflow-agent-pill']")!;
    expect(pill.tagName).toBe("SPAN");
    expect(pill.getAttribute("title")).toBe("子代理启动后才有会话记录");
    expect(pill.getAttribute("data-agent-status")).toBe("pending");
    click(pill);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("pending 药丸没有尾槽标记；running 有转圈标记", () => {
    const pending = drawPill({ name: "甲", laneClass: "agent", status: "pending" });
    expect(pending.container.querySelector("[data-testid='workflow-pill-tail']")).toBeNull();
    const running = drawPill({ name: "乙", laneClass: "agent", status: "running" });
    expect(running.container.querySelector("[data-testid='workflow-pill-status']")).not.toBeNull();
  });

  it("子代理完成时状态勾移到头像角标，尾槽只剩已完成读屏文本、不再画勾", () => {
    const { container } = drawPill({ name: "研究员", laneClass: "agent", status: "done" });
    expect(container.querySelector("[data-subagent-completion-badge]")).not.toBeNull();
    expect(container.querySelector("[data-testid='workflow-pill-status']")).toBeNull();
    expect(container.querySelector(".sr-only")?.textContent).toBe("已完成");
  });

  it("workspace 车道用图标字形而非瓦片脸，done 时也没有完成角标", () => {
    const { container } = drawPill({ name: "脚本", laneClass: "workspace", status: "done" });
    expect(container.querySelector("[data-subagent-avatar]")).toBeNull();
    expect(container.querySelector("[data-subagent-completion-badge]")).toBeNull();
    expect(container.querySelector("[data-testid='workflow-pill-status']")).not.toBeNull();
  });

  it("enterDelayMs>0 时入场延迟生效，<=0 时不写样式", () => {
    const delayed = drawPill({
      name: "甲",
      laneClass: "agent",
      status: "pending",
      enterDelayMs: 90,
    });
    const styled = delayed.container.querySelector("[data-testid='workflow-agent-pill']")!;
    expect((styled as HTMLElement).style.animationDelay).toBe("90ms");
    expect((styled as HTMLElement).style.animationFillMode).toBe("backwards");
    const immediate = drawPill({
      name: "乙",
      laneClass: "agent",
      status: "pending",
      enterDelayMs: 0,
    });
    const plain = immediate.container.querySelector(
      "[data-testid='workflow-agent-pill']",
    ) as HTMLElement;
    expect(plain.style.animationDelay).toBe("");
  });

  it("row 尺寸画 24px 行高变体，children 与 trailing 出现在名字之后", () => {
    const { container } = drawPill({
      name: "研究员",
      laneClass: "agent",
      status: "failed",
      size: "row",
      children: <span data-testid="extra">3 步</span>,
      trailing: <span data-testid="tail-x">尾</span>,
    });
    const pill = container.querySelector("[data-testid='workflow-agent-pill']")!;
    expect(pill.getAttribute("data-pill-size")).toBe("row");
    expect(container.querySelector("[data-testid='extra']")?.textContent).toBe("3 步");
    expect(container.querySelector("[data-testid='tail-x']")?.textContent).toBe("尾");
  });
});

describe("WorkflowAgentPill 打开态", () => {
  it("有 open 时是按钮：点击触发 onOpen、无障碍标签就是 label、尾槽有打开箭头", () => {
    const onOpen = vi.fn();
    const { container } = drawPill({
      name: "研究员",
      laneClass: "agent",
      status: "running",
      open: { onOpen, label: "打开 研究员 的记录", testId: "pill-open-x" },
    });
    const pill = container.querySelector("[data-testid='workflow-agent-pill']")!;
    expect(pill.tagName).toBe("BUTTON");
    expect(pill.getAttribute("aria-label")).toBe("打开 研究员 的记录");
    expect(pill.getAttribute("data-agent-open")).toBe("true");
    expect(container.querySelector("[data-testid='pill-open-x']")).not.toBeNull();
    click(pill);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("打开态失败药丸：尾槽同时有失败标记与打开箭头（悬停时互换）", () => {
    const { container } = drawPill({
      name: "工程师",
      laneClass: "agent",
      status: "failed",
      open: { onOpen: () => {}, label: "打开" },
    });
    expect(container.querySelector("[data-testid='workflow-pill-status']")).not.toBeNull();
    expect(container.querySelector("[data-testid='workflow-pill-open']")).not.toBeNull();
  });

  it("状态从 pending 跑到 done：药丸变完成角标、读屏词出现（同一节点更新）", () => {
    const view = render(
      intl(<WorkflowAgentPill name="研究员" laneClass="agent" status="pending" />),
    );
    const before = view.container.querySelector("[data-testid='workflow-agent-pill']")!;
    expect(before.getAttribute("data-agent-status")).toBe("pending");
    view.rerender(intl(<WorkflowAgentPill name="研究员" laneClass="agent" status="done" />));
    const after = view.container.querySelector("[data-testid='workflow-agent-pill']")!;
    expect(after.getAttribute("data-agent-status")).toBe("done");
    expect(view.container.querySelector("[data-subagent-completion-badge]")).not.toBeNull();
  });
});

describe("LaneGlyph 车道字形", () => {
  it("agent 车道画瓦片脸，workspace/unresolved 画图标且不带脸", () => {
    const agent = render(intl(<LaneGlyph laneClass="agent" name="研究员" status="running" />));
    expect(agent.container.querySelector("[data-subagent-avatar]")).not.toBeNull();
    for (const laneClass of ["workspace", "unresolved"] as const) {
      const view = render(intl(<LaneGlyph laneClass={laneClass} name="x" status="done" />));
      expect(view.container.querySelector("[data-subagent-avatar]")).toBeNull();
      expect(view.container.querySelector("svg")).not.toBeNull();
    }
  });
});
