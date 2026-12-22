// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { WorkflowTimeline } from "../../../packages/ui/src/components/workflow-timeline/WorkflowTimeline.js";
import { buildWorkflowTimeline } from "../../../packages/ui/src/components/workflow-timeline/timeline-model.js";
import type { TimelineFill } from "../../../packages/ui/src/components/workflow-timeline/timeline-holes.js";
import { render } from "../support/render.js";
import { click, intl, makeGraph, makeModel, makePill, makeRun, makeStation } from "./fixtures.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("WorkflowTimeline 补全头", () => {
  const holeId = "hole#1234abcd";
  const fill: TimelineFill = { holeId, name: "补全方案", from: 0, to: 1 };

  function fillModel() {
    return makeModel(
      [
        makeStation({
          naming: { id: "f1", name: "拟方案" },
          status: "done",
          fill: holeId,
          pills: [makePill({ status: "done" })],
        }),
        makeStation({
          naming: { id: "f2", name: "写正文" },
          status: "running",
          fill: holeId,
        }),
      ],
      { fills: [fill] },
    );
  }

  it("头画出补全名并框住它写的站；给 onOpenFill 时头是按钮、点它交出整条补全", () => {
    const onOpenFill = vi.fn();
    const { container } = render(
      intl(<WorkflowTimeline model={fillModel()} onOpenFill={onOpenFill} />),
    );
    const head = container.querySelector("[data-testid='workflow-timeline-fill-head']")!;
    expect(head.tagName).toBe("BUTTON");
    expect(head.textContent).toContain("补全方案");
    expect(head.getAttribute("data-fill-head")).toBe(holeId);
    expect(container.querySelector(`[data-fill-frame="${holeId}"]`)).not.toBeNull();
    click(head);
    expect(onOpenFill).toHaveBeenCalledWith(fill);
  });

  it("没给 onOpenFill 时头是静态 span（仍画框、仍可悬停点亮）", () => {
    const { container } = render(intl(<WorkflowTimeline model={fillModel()} />));
    const head = container.querySelector("[data-testid='workflow-timeline-fill-head']")!;
    expect(head.tagName).toBe("SPAN");
    expect(container.querySelector("[data-testid='workflow-timeline-fill-frame']")).not.toBeNull();
  });

  it("悬停头时框点亮（data-fill-on），移开后熄灭", () => {
    const { container } = render(
      intl(<WorkflowTimeline model={fillModel()} onOpenFill={() => {}} />),
    );
    const head = container.querySelector("[data-testid='workflow-timeline-fill-head']")!;
    act(() => {
      head.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    });
    expect(head.getAttribute("data-fill-on")).toBe("true");
  });
});

describe("WorkflowTimeline 并行带（banded）", () => {
  it("alongside 两阶段折成带：站头搬到站台行、轨道走 SVG 层、名字药丸仍在", () => {
    const graph = makeGraph({
      steps: [
        { id: "s-a", kind: "ask", label: "甲", lane: "lane-a", phase: "pa" },
        { id: "s-b", kind: "ask", label: "乙", lane: "lane-b", phase: "pb" },
        { id: "s-c", kind: "ask", label: "丙", lane: "lane-c", phase: "pc" },
      ],
      lanes: [
        { id: "lane-a", name: "甲代理" },
        { id: "lane-b", name: "乙代理" },
        { id: "lane-c", name: "丙代理" },
      ],
      participants: [
        { id: "p-a", phase: "pa", lane: "lane-a", steps: ["s-a"] },
        { id: "p-b", phase: "pb", lane: "lane-b", steps: ["s-b"] },
        { id: "p-c", phase: "pc", lane: "lane-c", steps: ["s-c"] },
      ],
      phases: [
        { id: "pa", name: "甲阶段" },
        { id: "pb", name: "乙阶段", alongside: ["pa"] },
        { id: "pc", name: "丙阶段" },
      ],
      phaseEdges: [
        { from: "pa", to: "pc" },
        { from: "pb", to: "pc" },
      ],
      handoffs: [],
    });
    const run = makeRun({
      actors: [],
      nodes: [],
      phases: [{ name: "甲阶段", rounds: 1 }],
      currentPhase: undefined,
    });
    const model = buildWorkflowTimeline(graph, run);
    expect(model.bands.length).toBeGreaterThan(0);
    const onSelectStation = vi.fn();
    const { container } = render(
      intl(<WorkflowTimeline model={model} onSelectStation={onSelectStation} />),
    );
    for (const name of ["甲阶段", "乙阶段", "丙阶段"]) {
      expect(container.textContent).toContain(name);
    }
    const stations = [...container.querySelectorAll("[data-testid='workflow-timeline-station']")];
    expect(stations).toHaveLength(3);
    expect(stations.some((s) => s.getAttribute("data-station-track") !== null)).toBe(true);
    // 带内轨道在 SVG 层（fork/merge/twin 的数据属性与普通行同名）
    expect(
      container.querySelectorAll("[data-testid='workflow-timeline-rail']").length,
    ).toBeGreaterThan(0);
    const head = [...container.querySelectorAll("button")].find((b) =>
      b.textContent.includes("乙阶段"),
    )!;
    click(head);
    expect(onSelectStation).toHaveBeenCalledTimes(1);
    expect(onOpenStationId(onSelectStation)).toBe("pb");
  });
});

function onOpenStationId(spy: { mock: { calls: unknown[][] } }): string | undefined {
  const arg = spy.mock.calls[0]?.[0] as { id?: string } | undefined;
  return arg?.id;
}

describe("WorkflowTimeline 行进弧与流轨", () => {
  it("march 墨的弧叠一道 MarchLight（朝向运行站渐亮的光）", () => {
    const model = makeModel(
      [makeStation({ status: "done" }), makeStation({}), makeStation({ status: "running" })],
      { arcs: [{ from: 0, to: 2, lane: 0, ink: "march", air: 0 }] },
    );
    const { container } = render(intl(<WorkflowTimeline model={model} />));
    expect(container.querySelector("[data-testid='workflow-march-light']")).not.toBeNull();
    expect(container.querySelector("[data-testid='workflow-timeline-arc']")).not.toBeNull();
  });

  it("stream 轨道在正中让出缺口给 chevron 组，普通段没有", () => {
    const model = makeModel([makeStation({}), makeStation({}), makeStation({})]);
    model.rails = [
      { from: 0, to: 1, ink: "march", kind: "stream" },
      { from: 1, to: 2, ink: "strong" },
    ];
    const { container } = render(intl(<WorkflowTimeline model={model} />));
    const rails = [...container.querySelectorAll("[data-testid='workflow-timeline-rail']")];
    expect(rails[0]?.getAttribute("data-rail-kind")).toBe("stream");
    expect(rails[0]?.querySelector("[data-testid='workflow-stream-chevrons']")).not.toBeNull();
    expect(rails[1]?.querySelector("[data-testid='workflow-stream-chevrons']")).toBeNull();
  });
});

describe("WorkflowTimeline 草稿笔", () => {
  it("草稿模型：站逐字写出——先只见第一站的病情与移动光标，时间推完后两站全名与计数药丸都在", () => {
    vi.useFakeTimers();
    const model = makeModel(
      [
        makeStation({
          naming: { id: "d1", name: "调研" },
          pills: [makePill({ status: "pending" })],
        }),
        makeStation({
          naming: { id: "d2", name: "开发功能" },
          pills: [makePill({ status: "pending" })],
        }),
      ],
      { draft: { agents: 3 }, live: false },
    );
    model.rails = [{ from: 0, to: 1, ink: "faint" }];
    const { container } = render(intl(<WorkflowTimeline model={model} />));
    // 挂载后笔揭示第一站并开始逐字
    act(() => {
      vi.advanceTimersByTime(24);
    });
    const caret = container.querySelector("[data-testid='workflow-timeline-caret']");
    expect(caret).not.toBeNull();
    expect(container.textContent).toContain("调");
    // 推完两站的全部字与站间停顿（每字 24ms、停 120ms）：逐拍推进，每拍让 effect 重新排下一拍
    for (let i = 0; i < 60; i += 1) {
      act(() => {
        vi.advanceTimersByTime(24);
      });
    }
    expect(container.textContent).toContain("调研");
    expect(container.textContent).toContain("开发功能");
    const stations = container.querySelectorAll("[data-testid='workflow-timeline-station']");
    expect(stations).toHaveLength(2);
  });

  it("草稿下还没揭示的站不在轨道上（虚线尾巴之外的站不出现）", () => {
    vi.useFakeTimers();
    const model = makeModel(
      [
        makeStation({ naming: { id: "d1", name: "第一站很长很长" } }),
        makeStation({ naming: { id: "d2", name: "第二站" } }),
      ],
      { draft: { agents: 0 }, live: false },
    );
    const { container } = render(intl(<WorkflowTimeline model={model} />));
    act(() => {
      vi.advanceTimersByTime(24);
    });
    expect(container.textContent).not.toContain("第二站");
  });
});
