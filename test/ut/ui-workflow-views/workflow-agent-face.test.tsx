// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  SubagentCollectionIcon,
  WorkflowAgentFace,
} from "../../../packages/ui/src/components/workflow-timeline/WorkflowAgentFace.js";
import type { StepRunStatus } from "../../../packages/ui/src/components/workflow-graph/types.js";
import { render } from "../support/render.js";
import { intl } from "./fixtures.js";

function drawFace(props: Parameters<typeof WorkflowAgentFace>[0]) {
  return render(intl(<WorkflowAgentFace {...props} />));
}

describe("WorkflowAgentFace 表情与状态", () => {
  it("running 是 pill 脸，done+完成标记是 happy 脸加角标；切回 running 角标消失", () => {
    const view = drawFace({
      avatarIndex: 1,
      name: "Task",
      status: "running",
    });
    const svg = view.container.querySelector("svg")!;
    expect(svg.dataset.expression).toBe("pill");
    expect(svg.querySelector("[data-subagent-completion-badge]")).toBeNull();
    view.rerender(
      intl(<WorkflowAgentFace avatarIndex={1} name="Task" status="done" showCompletionMark />),
    );
    expect(svg.dataset.expression).toBe("happy");
    expect(svg.querySelector("[data-subagent-completion-badge]")).not.toBeNull();
    view.rerender(intl(<WorkflowAgentFace avatarIndex={1} name="Task" status="done" />));
    expect(svg.dataset.expression).toBe("happy");
    expect(svg.querySelector("[data-subagent-completion-badge]")).toBeNull();
  });

  it("每个状态的基础表情固定：pending 等待圆点、failed 难过、done 开心、running 扫描", () => {
    const expected: Record<string, { state: string; expression: string }> = {
      pending: { state: "waiting", expression: "dots" },
      failed: { state: "sad", expression: "sad" },
      done: { state: "content", expression: "happy" },
      running: { state: "scanning", expression: "pill" },
    };
    for (const [status, want] of Object.entries(expected)) {
      const { container } = drawFace({
        avatarIndex: 0,
        name: "x",
        status: status as StepRunStatus,
      });
      expect(container.querySelector("svg")?.dataset.expression).toBe(want.expression);
      expect(container.querySelector("svg")?.dataset.faceState).toBe(want.state);
    }
  });

  it("undefined 状态落到 waiting，idle 属性落到 idle 脸（pill）", () => {
    const undef = drawFace({ avatarIndex: undefined, name: "", status: undefined });
    expect(undef.container.querySelector("svg")?.dataset.faceState).toBe("waiting");
    expect(undef.container.querySelector("svg")?.dataset.expression).toBe("dots");
    const idle = drawFace({
      avatarIndex: 2,
      name: "x",
      status: "done",
      idle: true,
    });
    expect(idle.container.querySelector("svg")?.dataset.faceState).toBe("idle");
  });

  it("机身色随编号循环（渲染出的 --wf-face-body）：0 与 9 同色、0 与 1 不同；无编号时同名同色", () => {
    const bodyOf = (props: Parameters<typeof WorkflowAgentFace>[0]) => {
      const { container } = drawFace(props);
      return (container.querySelector("svg") as HTMLElement).style.getPropertyValue(
        "--wf-face-body",
      );
    };
    expect(bodyOf({ avatarIndex: 0, name: "甲", status: undefined })).toBe(
      bodyOf({ avatarIndex: 9, name: "乙", status: undefined }),
    );
    expect(bodyOf({ avatarIndex: 0, name: "甲", status: undefined })).not.toBe(
      bodyOf({ avatarIndex: 1, name: "甲", status: undefined }),
    );
    expect(bodyOf({ avatarIndex: undefined, name: "研究员", status: undefined })).toBe(
      bodyOf({ avatarIndex: undefined, name: "研究员", status: undefined }),
    );
  });

  it("显式 color 覆盖编号色：SubagentCollectionIcon 用中性色静态空名", () => {
    const custom = drawFace({
      avatarIndex: 0,
      name: "x",
      status: undefined,
      color: "rgb(1, 2, 3)",
    });
    expect(
      (custom.container.querySelector("svg") as HTMLElement).style.getPropertyValue(
        "--wf-face-body",
      ),
    ).toContain("rgb(1, 2, 3)");
    const collection = render(intl(<SubagentCollectionIcon className="size-4" />));
    const svg = collection.container.querySelector("svg")!;
    expect(svg.dataset.faceState).toBe("idle");
    expect(svg.getAttribute("class")).toContain("size-4");
    expect((svg as HTMLElement).style.getPropertyValue("--wf-face-body")).toContain(
      "var(--color-foreground-subtle)",
    );
  });
});
