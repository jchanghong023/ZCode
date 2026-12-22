// @vitest-environment jsdom
import { expect, it, vi } from "bun:test";
import { WorkflowTimeline } from "../../../packages/ui/src/components/workflow-timeline/WorkflowTimeline.js";
import { buildWorkflowTimeline } from "../../../packages/ui/src/components/workflow-timeline/timeline-model.js";
import { render } from "../support/render.js";
import {
  makeActor,
  makeGraph,
  makeParticipant,
  makeRun,
  makeStep,
  type Run,
} from "../ui-workflow-model/fixtures.js";
import { click, intl } from "../ui-workflow-views/fixtures.js";

it("模板名不占匿名序号，两个匿名候选用不同名称和会话打开", () => {
  const graph = makeGraph({
    lanes: [
      { id: "main" },
      { id: "first" },
      { id: "templated", namePattern: { tail: "-质检" } },
      { id: "second", namePattern: {} },
    ],
    steps: [
      makeStep("first-ask", { lane: "first" }),
      makeStep("template-ask", { lane: "templated" }),
      makeStep("second-ask", { lane: "second" }),
    ],
    participants: [
      makeParticipant("first-card", "unphased", "first", ["first-ask"]),
      makeParticipant("template-card", "unphased", "templated", ["template-ask"]),
      makeParticipant("second-card", "unphased", "second", ["second-ask"]),
    ],
  });
  const onOpenPill = vi.fn();
  const draw = (run?: Run) =>
    intl(<WorkflowTimeline model={buildWorkflowTimeline(graph, run)} onOpenPill={onOpenPill} />);
  const view = render(draw());
  const pillSelector = '[data-testid="workflow-agent-pill"]';
  expect(
    [...view.container.querySelectorAll(pillSelector)].map((pill) => pill.textContent),
  ).toEqual(["未命名子代理 1", "…-质检", "未命名子代理 2"]);
  view.rerender(
    draw(
      makeRun({
        actors: [
          makeActor("first", 1, { sessionId: "first-session" }),
          makeActor("second", 1, { sessionId: "second-session" }),
        ],
      }),
    ),
  );
  const [first, , second] = view.container.querySelectorAll(pillSelector);
  click(second!);
  click(first!);
  expect(onOpenPill.mock.calls).toEqual([
    [
      expect.objectContaining({
        instance: { siteId: "second", ordinal: 1, sessionId: "second-session" },
      }),
    ],
    [
      expect.objectContaining({
        instance: { siteId: "first", ordinal: 1, sessionId: "first-session" },
      }),
    ],
  ]);
});
