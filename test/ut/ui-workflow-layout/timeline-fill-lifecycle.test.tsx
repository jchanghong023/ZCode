// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "bun:test";
import { WorkflowRunDigest } from "../../../packages/ui/src/components/workflow-timeline/WorkflowRunDigest.js";
import { WorkflowTimeline } from "../../../packages/ui/src/components/workflow-timeline/WorkflowTimeline.js";
import type { TimelineFill } from "../../../packages/ui/src/components/workflow-timeline/timeline-holes.js";
import { SLIDE_MS } from "../../../packages/ui/src/components/workflow-timeline/use-fill-growth.js";
import {
  click,
  intl,
  makeModel,
  makePill,
  makeStation,
  makeSummary,
} from "../ui-workflow-views/fixtures.js";
import { render } from "../support/render.js";
import {
  HOLE_1,
  HOLE_2,
  makeGraph,
  makePhase,
  makeRun,
  makeStep,
} from "../ui-workflow-model/fixtures.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("同起点的嵌套补全共用一行图例，测到宽度才挖空，重排时更新同一个遮罩", () => {
  const fills: TimelineFill[] = [
    { holeId: HOLE_1, name: "总计划", from: 0, to: 1 },
    { holeId: HOLE_2, name: "补充项", from: 0, to: 0 },
  ];
  const onOpenFill = vi.fn();
  const observers = new Map<Element, ResizeObserverCallback>();
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(element: Element) {
        observers.set(element, this.callback);
      }
      disconnect = disconnect;
    },
  );
  let legendWidth = 0;
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.dataset.testid === "workflow-timeline-fill-heads" ? legendWidth : 0;
    },
  );
  const model = makeModel([makeStation({ fill: HOLE_2 }), makeStation({ fill: HOLE_1 })], {
    fills,
    holeParents: { [HOLE_2]: HOLE_1 },
  });
  const { container, unmount } = render(
    intl(<WorkflowTimeline model={model} onOpenFill={onOpenFill} />),
  );
  const rows = container.querySelectorAll('[data-testid="workflow-timeline-fill-heads"]');
  expect(rows).toHaveLength(1);
  const heads = [...rows[0]!.querySelectorAll("button")];
  expect(heads.map((button) => button.textContent)).toEqual(["总计划", "补充项"]);
  click(heads[1]!);
  expect(onOpenFill).toHaveBeenCalledExactlyOnceWith(fills[1]);
  const measure = observers.get(rows[0]!);
  expect(measure).toBeDefined();
  const frames = [...container.querySelectorAll("[data-fill-frame]")];
  expect(frames.map((frame) => frame.getAttribute("mask"))).toEqual([null, null]);

  legendWidth = 146;
  act(() => measure!([], {} as ResizeObserver));
  const mask = container.querySelector("mask")!;
  const cutout = mask.querySelector('rect[fill="black"]')!;
  expect(cutout.getAttribute("x")).toBe("7");
  expect(cutout.getAttribute("width")).toBe("154");
  expect(frames.map((frame) => frame.getAttribute("mask"))).toEqual([
    `url(#${mask.id})`,
    `url(#${mask.id})`,
  ]);
  legendWidth = 200;
  act(() => measure!([], {} as ResizeObserver));
  expect(container.querySelector("mask")).toBe(mask);
  expect(cutout.getAttribute("width")).toBe("208");
  unmount();
  expect(disconnect).toHaveBeenCalledTimes(2); // 图例与视口各自取消观察。
});

it.each([false, true])("已挂载的运行摘要收到补全时高亮两秒（reduced motion: %s）", (reduced) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-10T10:15:30Z"));
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduced && query === "(prefers-reduced-motion: reduce)",
  }));
  const name = "补充核对";
  const plan = makePhase("plan", { name: "准备" });
  const hole = makePhase(HOLE_1, { name });
  const planStep = makeStep("prepare", { phase: plan.id, lane: "main" });
  const holeStep = makeStep("hole-node", { phase: HOLE_1, lane: "main", kind: "hole" });
  const waitingGraph = makeGraph({
    phases: [plan, hole],
    steps: [planStep, holeStep],
    holes: [{ siteId: HOLE_1, name, type: "T", tail: true }],
    phaseEdges: [{ from: plan.id, to: HOLE_1 }],
  });
  const waitingRun = makeRun({
    holes: [
      {
        siteId: HOLE_1,
        ordinal: 1,
        name,
        state: "waiting",
        since: Date.now(),
        prompt: "请补充核对流程",
      },
    ],
  });
  const onOpenRun = vi.fn();
  const digest = (graph: typeof waitingGraph, run: typeof waitingRun) =>
    intl(
      <WorkflowRunDigest
        graph={graph}
        name="运行摘要"
        runId={run.runId}
        summary={makeSummary(run)}
        testIdKey="fill-update"
        onOpenRun={onOpenRun}
      />,
    );
  const { container, rerender } = render(digest(waitingGraph, waitingRun));
  const timeline = container.querySelector('[data-testid="workflow-timeline"]')!;
  expect(timeline.querySelector('[data-station-hole="waiting"]')?.textContent).toContain(
    "等待补全",
  );
  expect(timeline.querySelector("[data-fill-frame]")).toBeNull();

  // 活投影同时更新 display 和 run：display 不再把它列为 open，并给补全写出的站标 fill。
  act(() => vi.advanceTimersByTime(500));
  const added = makePhase("review", { name: "核对结果", fill: HOLE_1 });
  const filledGraph = makeGraph({
    phases: [plan, hole, added],
    steps: [planStep, makeStep("review-node", { phase: added.id, lane: "main", fill: HOLE_1 })],
    phaseEdges: [
      { from: plan.id, to: HOLE_1 },
      { from: HOLE_1, to: added.id },
    ],
  });
  const filledRun = {
    ...waitingRun,
    lastEventSequence: waitingRun.lastEventSequence + 1,
    holes: [
      {
        siteId: HOLE_1,
        ordinal: 1,
        name,
        state: "filled" as const,
        filledAt: Date.now(),
        filledBy: "main",
      },
    ],
  };
  rerender(digest(filledGraph, filledRun));
  expect(container.querySelector('[data-testid="workflow-timeline"]')).toBe(timeline);
  expect(timeline.querySelector('[data-station-hole="waiting"]')).toBeNull();
  const frame = timeline.querySelector(`[data-fill-frame="${HOLE_1}"]`)!;
  const head = timeline.querySelector<HTMLButtonElement>(`button[data-fill-head="${HOLE_1}"]`)!;
  expect(head.textContent).toBe(name);
  expect(frame.getAttribute("data-fill-fresh")).toBe("true");
  expect(frame.getAttribute("data-fill-on")).toBe("true");
  expect(head.classList.contains("text-warning")).toBe(true);
  expect(
    timeline.querySelector(
      `[data-testid="workflow-timeline-station"][data-fill="${HOLE_1}"] .wf-land`,
    ),
  ).not.toBeNull();

  act(() => vi.advanceTimersByTime(1999));
  expect(frame.getAttribute("data-fill-on")).toBe("true");
  act(() => vi.advanceTimersByTime(1));
  expect(frame.hasAttribute("data-fill-fresh")).toBe(false);
  expect(frame.hasAttribute("data-fill-on")).toBe(false);
  expect(head.classList.contains("text-warning")).toBe(false);
  click(head);
  expect(onOpenRun).toHaveBeenCalledExactlyOnceWith({ phaseId: added.id });
  expect(container.querySelector("[data-workflow-run-digest]")?.getAttribute("data-expanded")).toBe(
    "true",
  );
});

it("插入补全时并行带右方的旧站、灯与药丸一起滑开，而插入站本身不滑动", () => {
  vi.useFakeTimers();
  const before = makeStation();
  const after = makeStation({ pills: [makePill()], track: 1 });
  const join = makeStation();
  const track = (index: number) => ({
    stations: [index],
    entry: "faint" as const,
    exit: "strong" as const,
  });
  const initial = makeModel([before, after, join], {
    bands: [{ from: 0, to: 1, join: 2, tracks: [track(0), track(1)] }],
  });
  const view = render(intl(<WorkflowTimeline model={initial} />));
  const fill: TimelineFill = { holeId: HOLE_1, name: "补全计划", from: 0, to: 0 };
  const inserted = makeStation({ fill: fill.holeId });
  const next = makeModel([inserted, before, after, join], {
    fills: [fill],
    bands: [{ from: 1, to: 2, pred: 0, join: 3, tracks: [track(1), track(2)] }],
  });
  view.rerender(intl(<WorkflowTimeline model={next} />));
  const { container } = view;
  const stations = container.querySelectorAll<HTMLElement>(
    '[data-testid="workflow-timeline-station"]',
  );
  const moving = [
    stations[2]!,
    container.querySelector<HTMLElement>('[data-lamp-track="1"]')!,
    container.querySelector<HTMLElement>('[data-testid="workflow-timeline-pills"]')!,
  ];
  expect(moving.map((el) => el.style.getPropertyValue("--wf-slide"))).toEqual([
    "-192px",
    "-192px",
    "-192px",
  ]);
  expect(stations[0]!.classList.contains("wf-slide")).toBe(false);
  act(() => vi.advanceTimersByTime(SLIDE_MS));
  expect(moving.some((el) => el.classList.contains("wf-slide"))).toBe(false);
});

it("已补全的框初见时亮两秒，之后只在图例悬停或键盘焦点时点亮", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-10T10:15:30Z"));
  const fill: TimelineFill = {
    holeId: HOLE_1,
    name: "立即补全",
    from: 0,
    to: 0,
    filledAt: Date.now(),
  };
  const mark = makeStation({ hole: { siteId: HOLE_2, state: "filled" } });
  const inserted = makeStation({ fill: fill.holeId });
  const model = makeModel([inserted, mark], { fills: [fill] });
  const onSelectStation = vi.fn();
  const onOpenFill = vi.fn();
  const { container, rerender } = render(
    intl(
      <WorkflowTimeline model={model} onOpenFill={onOpenFill} onSelectStation={onSelectStation} />,
    ),
  );
  const frame = container.querySelector(`[data-fill-frame="${HOLE_1}"]`)!;
  const markFrame = container.querySelector(`[data-fill-frame="${HOLE_2}"]`)!;
  const head = container.querySelector<HTMLButtonElement>(`[data-fill-head="${HOLE_1}"]`)!;
  const stations = container.querySelectorAll<HTMLElement>(
    '[data-testid="workflow-timeline-station"]',
  );
  const markButton = stations[1]!.querySelector<HTMLButtonElement>("button")!;
  expect(frame.getAttribute("data-fill-fresh")).toBe("true");
  expect(frame.getAttribute("data-fill-on")).toBe("true");
  expect(head.classList.contains("text-warning")).toBe(true);
  expect(head.title).toContain(new Date(fill.filledAt!).toLocaleTimeString("zh-CN"));
  expect(stations[0]!.querySelector(".wf-land")).not.toBeNull();

  act(() => vi.advanceTimersByTime(1000));
  rerender(
    intl(
      <WorkflowTimeline
        model={{ ...model, fills: [{ ...fill }] }}
        onOpenFill={onOpenFill}
        onSelectStation={onSelectStation}
      />,
    ),
  );
  act(() => vi.advanceTimersByTime(999));
  expect(frame.getAttribute("data-fill-fresh")).toBe("true");
  act(() => vi.advanceTimersByTime(1));
  expect(frame.hasAttribute("data-fill-on")).toBe(false);
  expect(head.classList.contains("text-warning")).toBe(false);
  expect(stations[0]!.querySelector(".wf-land")).toBeNull();

  vi.spyOn(markButton, "matches").mockReturnValue(true);
  act(() => markButton.focus());
  expect(document.activeElement).toBe(markButton);
  expect(markFrame.getAttribute("data-fill-on")).toBe("true");
  act(() =>
    head.querySelector("svg")!.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })),
  );
  expect(markFrame.hasAttribute("data-fill-on")).toBe(false);
  expect(frame.getAttribute("data-fill-on")).toBe("true");
  act(() =>
    head.dispatchEvent(
      new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body }),
    ),
  );
  expect(markFrame.getAttribute("data-fill-on")).toBe("true");
  expect(frame.hasAttribute("data-fill-on")).toBe(false);
  act(() => markButton.blur());
  expect(markFrame.hasAttribute("data-fill-on")).toBe(false);
  vi.spyOn(head, "matches").mockReturnValue(false);
  act(() => head.focus());
  click(head);
  expect(onOpenFill).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ holeId: fill.holeId }),
  );
  expect(onSelectStation).not.toHaveBeenCalled();
  expect(frame.hasAttribute("data-fill-on")).toBe(false);
});
