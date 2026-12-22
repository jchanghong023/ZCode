// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import { WorkflowCompletionCard } from "../../../packages/ui/src/components/workflow-timeline/WorkflowCompletionCard.js";
import type { WorkflowCompletionArtifact } from "../../../packages/ui/src/components/workflow-timeline/WorkflowArtifactTile.js";
import { render } from "../support/render.js";
import { click, intl } from "./fixtures.js";

const artifact = (
  id: string,
  over: Partial<WorkflowCompletionArtifact> = {},
): WorkflowCompletionArtifact => ({ id, kind: "file", title: id, ...over });

function drawCard(over: Partial<Parameters<typeof WorkflowCompletionCard>[0]> = {}) {
  return render(
    intl(
      <WorkflowCompletionCard
        artifacts={[]}
        figures={{ durationMs: 708_000, tokens: 386_400, subagents: 3, phases: 2 }}
        name="调研与开发"
        testIdKey="done1"
        {...over}
      />,
    ),
  );
}

describe("WorkflowCompletionCard 四格数字", () => {
  it("时长拆成分钟秒、tokens 紧凑写法带全值 tooltip、代理与阶段数原样", () => {
    const { container } = drawCard();
    const time = container.querySelector("[data-testid='workflow-completion-figure-time']")!;
    expect(time.getAttribute("data-value")).toContain("11");
    expect(time.getAttribute("data-value")).toContain("48");
    expect(time.textContent).toContain("时间");
    const tokens = container.querySelector("[data-testid='workflow-completion-figure-tokens']")!;
    expect(tokens.getAttribute("data-value")).toBe("386.4k");
    expect(tokens.querySelector("[title]")?.getAttribute("title")).toContain("386,400");
    expect(
      container
        .querySelector("[data-testid='workflow-completion-figure-subagents']")
        ?.getAttribute("data-value"),
    ).toBe("3");
    expect(
      container
        .querySelector("[data-testid='workflow-completion-figure-phases']")
        ?.getAttribute("data-value"),
    ).toBe("2");
  });

  it("tokens 三档紧凑：<1k 原样、k 一位小数、M 两位小数", () => {
    const small = drawCard({ figures: { tokens: 812 } });
    expect(
      small.container
        .querySelector("[data-testid='workflow-completion-figure-tokens']")
        ?.getAttribute("data-value"),
    ).toBe("812");
    const millions = drawCard({ figures: { tokens: 1_300_000 } });
    expect(
      millions.container
        .querySelector("[data-testid='workflow-completion-figure-tokens']")
        ?.getAttribute("data-value"),
    ).toBe("1.30M");
  });

  it("缺席的数字画「—」并声明暂无数据，不画假 0", () => {
    const { container } = drawCard({ figures: {} });
    for (const key of ["time", "tokens", "subagents", "phases"]) {
      const figure = container.querySelector(`[data-testid='workflow-completion-figure-${key}']`)!;
      expect(figure.textContent).toContain("—");
      expect(figure.getAttribute("data-value")).toBeNull();
      expect(figure.querySelector("[aria-label='暂无数据']")).not.toBeNull();
    }
  });

  it("时长 <1 分钟只画秒；0 是真实值不是缺席", () => {
    const short = drawCard({ figures: { durationMs: 45_000, subagents: 0 } });
    const time = short.container.querySelector("[data-testid='workflow-completion-figure-time']")!;
    expect(time.getAttribute("data-value")).toContain("45");
    expect(time.getAttribute("data-value")).not.toContain("0m");
    expect(
      short.container
        .querySelector("[data-testid='workflow-completion-figure-subagents']")
        ?.getAttribute("data-value"),
    ).toBe("0");
  });

  it("卡头说是已完成、状态词已完成；给了 onOpenRun 时 ⤢ 可点", () => {
    const onOpenRun = vi.fn();
    const { container } = drawCard({ onOpenRun });
    expect(
      container.querySelector("[data-testid='workflow-completion-card-done1']"),
    ).not.toBeNull();
    expect(container.textContent).toContain("已完成");
    click(container.querySelector("[data-testid='workflow-card-open-details']")!);
    expect(onOpenRun).toHaveBeenCalledTimes(1);
  });
});

describe("WorkflowCompletionCard 产物区", () => {
  it("没有产物时产物区整块缺席，四格数字直接落地", () => {
    const { container } = drawCard({ artifacts: [] });
    expect(container.querySelector("[data-testid='workflow-completion-index']")).toBeNull();
    expect(container.querySelector("[data-testid='workflow-completion-row']")).toBeNull();
  });

  it("只有一件产物时它就是交付物行（单件规则），标题与说明在行上", () => {
    const { container } = drawCard({
      artifacts: [artifact("主报告", { description: "最终交付的报告", bytes: 4096 })],
    });
    expect(container.querySelector("[data-testid='workflow-completion-row']")).not.toBeNull();
    expect(container.textContent).toContain("最终交付的报告");
    expect(container.querySelector("[data-testid='workflow-completion-index']")).toBeNull();
  });

  it("多件无旗子时没有交付物行，全部进索引", () => {
    const { container } = drawCard({ artifacts: [artifact("甲"), artifact("乙")] });
    expect(container.querySelector("[data-testid='workflow-completion-row']")).toBeNull();
    expect(container.querySelectorAll("[data-testid='workflow-completion-line']")).toHaveLength(2);
  });

  it("primary 旗子那件出交付物行、其余进索引；点交付物开产物、点索引行开对应产物", () => {
    const onOpenArtifact = vi.fn();
    const { container } = drawCard({
      artifacts: [artifact("附录"), artifact("主报告", { primary: true }), artifact("数据表")],
      onOpenArtifact,
    });
    const row = container.querySelector("[data-testid='workflow-completion-row']")!;
    expect(row.getAttribute("data-artifact-id")).toBe("主报告");
    click(row);
    expect(onOpenArtifact).toHaveBeenCalledWith("主报告");
    const lines = [...container.querySelectorAll("[data-testid='workflow-completion-line']")];
    expect(lines.map((l) => l.getAttribute("data-artifact-id"))).toEqual(["附录", "数据表"]);
    click(lines[1]!);
    expect(onOpenArtifact).toHaveBeenCalledWith("数据表");
  });

  it("超过索引上限时五行 + 一行「还有 N 个」，点那行开 run 详情", () => {
    const onOpenRun = vi.fn();
    const artifacts = Array.from({ length: 9 }, (_, i) => artifact(`产物${i + 1}`));
    artifacts[0] = artifact("产物1", { primary: true });
    const { container } = drawCard({ artifacts, onOpenRun });
    expect(container.querySelectorAll("[data-testid='workflow-completion-line']")).toHaveLength(5);
    const more = container.querySelector("[data-testid='workflow-completion-more']")!;
    expect(more.textContent).toContain("还有");
    click(more);
    expect(onOpenRun).toHaveBeenCalledTimes(1);
  });

  it("清单被砍过（artifactsTruncated）时「还有 … 个」不报假数字", () => {
    const { container } = drawCard({
      artifacts: [artifact("甲"), artifact("乙")],
      artifactsTruncated: true,
    });
    const more = container.querySelector("[data-testid='workflow-completion-more']");
    expect(more).not.toBeNull();
    expect(more?.textContent).toContain("…");
  });

  it("没给 onOpenArtifact 时产物行与索引行都是禁用按钮（事实在、打开能力不在）", () => {
    const { container } = drawCard({
      artifacts: [artifact("主报告", { primary: true }), artifact("附录")],
    });
    const row = container.querySelector(
      "[data-testid='workflow-completion-row']",
    ) as HTMLButtonElement;
    expect(row.disabled).toBe(true);
    const line = container.querySelector(
      "[data-testid='workflow-completion-line']",
    ) as HTMLButtonElement;
    expect(line.disabled).toBe(true);
  });
});
