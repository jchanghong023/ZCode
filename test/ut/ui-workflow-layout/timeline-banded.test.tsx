// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from "bun:test";
import { WorkflowTimeline } from "../../../packages/ui/src/components/workflow-timeline/WorkflowTimeline.js";
import { WorkflowLedge } from "../../../packages/ui/src/components/workflow-timeline/WorkflowTimelineLedge.js";
import type {
  TimelineBand,
  TimelineRail,
} from "../../../packages/ui/src/components/workflow-timeline/timeline-model.js";
import {
  bandForkX,
  bandMergeX,
  lampX,
  timelineLayout,
} from "../../../packages/ui/src/components/workflow-timeline/timeline-geometry.js";
import { railKey } from "../../../packages/ui/src/components/workflow-timeline/timeline-ledge.js";
import { click, intl, makeModel, makePill, makeStation } from "../ui-workflow-views/fixtures.js";
import { render } from "../support/render.js";

it("相接的两条并行带画出首尾、分叉和主线接驳，流轨有缺口但不叠行进光", () => {
  const stations = [0, 1, 0, 0, 0, 1].map((track, i) =>
    makeStation({
      track,
      ...(i === 5 ? { ghost: true as const, status: undefined, pills: [makePill()] } : {}),
    }),
  );
  const first: TimelineBand = {
    from: 0,
    to: 3,
    join: 4,
    tracks: [
      { stations: [0, 2, 3], entry: "faint", exit: "strong" },
      { stations: [1], entry: "faint", exit: "strong" },
    ],
  };
  const next: TimelineBand = {
    from: 4,
    to: 5,
    pred: 3,
    tracks: [
      { stations: [4], entry: "strong", exit: "faint" },
      { stations: [5], entry: "march", exit: "faint" },
    ],
  };
  const model = makeModel(stations, {
    bands: [first, next],
    rails: [
      { from: 0, to: 1, ink: "strong", kind: "twin" },
      { from: 0, to: 2, ink: "march", kind: "stream" },
      { from: 1, to: 4, ink: "strong", kind: "merge" },
      { from: 2, to: 3, ink: "strong" },
      { from: 3, to: 4, ink: "march" },
      { from: 3, to: 5, ink: "march", kind: "fork" },
      { from: 4, to: 5, ink: "faint", kind: "twin" },
    ],
    arcs: [
      { from: 0, to: 3, ink: "strong", lane: 0, air: 0, stream: true },
      { from: 5, to: 0, ink: "march", lane: 0, air: 1, stream: true },
    ],
  });
  const width = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(500);
  const scrollWidth = vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(1140);
  onTestFinished(() => {
    width.mockRestore();
    scrollWidth.mockRestore();
  });
  const onSelectStation = vi.fn();
  const { container } = render(
    intl(
      <WorkflowTimeline
        model={{ ...model, runningIndex: undefined }}
        onSelectStation={onSelectStation}
      />,
    ),
  );
  const rail = (filter: string) =>
    container.querySelector(`[data-testid="workflow-timeline-rail"]${filter}`)!;
  const { inset, rowY } = timelineLayout(model.arcs, model.bands);

  expect(rail('[data-rail-kind="tail"]').getAttribute("data-rail-to")).toBe("0");
  expect(rail('[data-rail-kind="stub"]').getAttribute("data-rail-from")).toBe("4");
  expect(
    rail('[data-rail-kind="merge"][data-rail-from="5"]').querySelector("path")?.getAttribute("d"),
  ).toContain("Q");
  expect(
    rail('[data-rail-kind="fork"][data-rail-from="3"]').querySelector("path")?.getAttribute("d"),
  ).toContain("Q");
  expect(container.querySelector('[data-rail-kind="twin"]')).toBeNull();

  const bridge = rail('[data-rail-from="3"][data-rail-to="4"]');
  expect(bridge.querySelector("path")?.getAttribute("d")).toBe(
    `M${bandMergeX(first, inset)},${rowY[0]} H${bandForkX(next, inset)}`,
  );
  expect(bridge.querySelector('[data-testid="workflow-march-light"]')).not.toBeNull();
  const stream = rail('[data-rail-kind="stream"]');
  const streamLine = stream.querySelector("path")!.getAttribute("d")!;
  expect(streamLine.match(/M/g)).toHaveLength(2);
  expect(streamLine).toMatch(
    new RegExp(`^M${lampX(0, inset) + 8},${rowY[0]} .*H${lampX(2, inset) - 8}$`),
  );
  expect(stream.querySelectorAll('[data-testid="workflow-stream-chevrons"] path')).toHaveLength(3);
  expect(stream.querySelector('[data-testid="workflow-march-light"]')).toBeNull();

  const arcs = [
    ...container.querySelectorAll('[data-testid="workflow-timeline-arc"][data-arc-stream="true"]'),
  ];
  const endpoints = [
    [lampX(0, inset), rowY[0]! - 7, lampX(3, inset), rowY[0]! - 9],
    [bandMergeX(next, inset), rowY[0]! - 3, bandForkX(first, inset), rowY[0]! - 4],
  ];
  for (const [i, [xa, ya, xb, yb]] of endpoints.entries()) {
    const arc = arcs[i]!;
    const path = arc.querySelector("path")!.getAttribute("d")!;
    expect(path).toMatch(new RegExp(`^M${xa},${ya} .*Q${xb},.* V${yb}$`));
    expect(path.match(/M/g)).toHaveLength(2);
    const chevron = arc
      .querySelector('[data-testid="workflow-stream-chevrons"] path')!
      .getAttribute("d")!;
    const [, tail, tip] = /^M([\d.]+),[\d.]+ L([\d.]+),/.exec(chevron)!;
    expect(Math.sign(Number(tip) - Number(tail))).toBe(i === 0 ? 1 : -1);
    expect(arc.querySelector('[data-testid="workflow-march-light"]')).toBeNull();
  }
  expect(
    [...container.querySelectorAll("[data-leader-station]")].map((el) =>
      el.getAttribute("data-leader-station"),
    ),
  ).toEqual(["1", "5"]);
  expect(
    container.querySelector('[data-leader-station="1"]')?.classList.contains("wf-folded"),
  ).toBe(false);
  expect(
    container.querySelector('[data-leader-station="5"]')?.classList.contains("wf-folded"),
  ).toBe(true);
  expect(
    container.querySelector('[data-lamp-track="1"][data-lamp="pending"].wf-folded'),
  ).not.toBeNull();
  expect(
    container.querySelector(
      '[data-testid="workflow-timeline-station"][data-station-folded="true"].wf-ghost',
    ),
  ).not.toBeNull();
  const activeBranch = container.querySelector(
    '[data-testid="workflow-timeline-station"][data-station-track="1"]:not([data-station-folded]) button',
  )!;
  click(activeBranch);
  expect(onSelectStation).toHaveBeenCalledExactlyOnceWith(stations[1]);
  expect(
    container.querySelector('[data-testid="workflow-timeline-pills"].wf-ghost'),
  ).not.toBeNull();
});

it("折进右檐的并行站显示双线，缺少轨道的两灯不画假连接，点灯选原站", () => {
  const stations = [0, 0, 1, 0, 1].map((track) => makeStation({ track }));
  const rails: TimelineRail[] = [
    { from: 0, to: 1, ink: "march" },
    { from: 1, to: 2, ink: "strong", kind: "twin" },
  ];
  const onSelect = vi.fn();
  const { container } = render(
    intl(
      <WorkflowLedge
        indexes={[1, 2, 3, 4]}
        side="right"
        stations={stations}
        rails={new Map(rails.map((rail) => [railKey(rail.from, rail.to), rail]))}
        stubWidth={20}
        top={10}
        nameOf={(i) => `工序 ${i}`}
        onSelect={onSelect}
      />,
    ),
  );
  const group = container.querySelector('[role="group"]')!;
  expect(group.firstElementChild?.getAttribute("data-ledge-ink")).toBe("march");
  expect(group.lastElementChild?.textContent).toBe("+1");
  const twin = group.querySelector('[data-ledge-twin="true"]')!;
  expect(twin.getAttribute("data-ledge-ink")).toBe("strong");
  expect([...twin.children].map((el) => (el as HTMLElement).style.top)).toEqual(["-1px", "1px"]);
  expect(group.querySelector('[data-ledge-ink="none"]')?.classList.contains("invisible")).toBe(
    true,
  );
  const lamps = [...group.querySelectorAll("button")];
  expect(lamps.map((lamp) => lamp.getAttribute("data-station-index"))).toEqual(["1", "2", "3"]);
  click(lamps[1]!);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(2);
});
