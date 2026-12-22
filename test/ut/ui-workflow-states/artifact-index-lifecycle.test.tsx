// @vitest-environment jsdom
import { expect, it, vi } from "bun:test";
import { WorkflowCompletionCard } from "../../../packages/ui/src/components/workflow-timeline/WorkflowCompletionCard.js";
import type { WorkflowCompletionArtifact } from "../../../packages/ui/src/components/workflow-timeline/WorkflowArtifactTile.js";
import { render } from "../support/render.js";
import { click, intl } from "../ui-workflow-views/fixtures.js";

it("索引在同一产物重新发布后更新标题、文件细节和版本，仍按同一个 ID 打开", () => {
  const onOpenArtifact = vi.fn();
  const draw = (attachment: WorkflowCompletionArtifact) =>
    intl(
      <WorkflowCompletionCard
        artifacts={[{ id: "report", kind: "markdown", primary: true }, attachment]}
        figures={{}}
        name="审阅报告"
        onOpenArtifact={onOpenArtifact}
        testIdKey="report"
      />,
    );
  const view = render(draw({ id: "appendix", kind: "file" }));
  const line = () =>
    view.container.querySelector<HTMLButtonElement>('[data-testid="workflow-completion-line"]')!;
  expect(line().getAttribute("aria-label")).toMatch(/打开.*appendix/);
  expect(line().querySelector('[data-testid="workflow-artifact-line-detail"]')).toBeNull();
  expect(line().querySelector('[data-testid="workflow-artifact-tile-version"]')).toBeNull();
  click(line());

  view.rerender(
    draw({
      id: "appendix",
      kind: "file",
      version: 2,
      title: "修订后的明细",
      contentType: "application/pdf",
      bytes: 4096,
    }),
  );
  expect(line().getAttribute("aria-label")).toMatch(/打开.*修订后的明细/);
  expect(line().querySelector('[data-testid="workflow-artifact-line-detail"]')?.textContent).toBe(
    "PDF·4.0 KB",
  );
  expect(line().textContent).toContain("v2");
  click(line());
  expect(onOpenArtifact.mock.calls).toEqual([["appendix"], ["appendix"]]);
});

it("能否打开单个产物与能否展开全部相互独立，折叠行仍报告准确的剩余数", () => {
  const artifacts = Array.from(
    { length: 7 },
    (_, i): WorkflowCompletionArtifact => ({
      id: `file-${i}`,
      kind: "file",
      title: `附件 ${i + 1}`,
    }),
  );
  const onOpenArtifact = vi.fn();
  const onOpenRun = vi.fn();
  const draw = (openRun: boolean) =>
    intl(
      <WorkflowCompletionCard
        artifacts={artifacts}
        figures={{}}
        name="结果索引"
        testIdKey="files"
        {...(openRun ? { onOpenRun } : { onOpenArtifact })}
      />,
    );
  const view = render(draw(false));
  const more = () =>
    view.container.querySelector<HTMLButtonElement>('[data-testid="workflow-completion-more"]')!;
  const firstArtifact = () =>
    view.container.querySelector<HTMLButtonElement>('[data-testid="workflow-completion-line"]')!;
  expect(more().textContent).toMatch(/还有\s*2\s*个/);
  expect(more().disabled).toBe(true);
  click(more());
  expect(onOpenArtifact).not.toHaveBeenCalled();
  click(firstArtifact());
  expect(onOpenArtifact.mock.calls).toEqual([["file-0"]]);

  view.rerender(draw(true));
  expect(firstArtifact().disabled).toBe(true);
  click(firstArtifact());
  expect(onOpenRun).not.toHaveBeenCalled();
  expect(more().disabled).toBe(false);
  click(more());
  expect(onOpenRun).toHaveBeenCalledTimes(1);
  expect(onOpenArtifact.mock.calls).toEqual([["file-0"]]);
});
