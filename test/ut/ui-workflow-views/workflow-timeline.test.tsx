// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import { WorkflowTimeline } from "../../../packages/ui/src/components/workflow-timeline/WorkflowTimeline.js";
import { buildWorkflowTimeline } from "../../../packages/ui/src/components/workflow-timeline/timeline-model.js";
import { render } from "../support/render.js";
import { click, intl, makeGraph, makeModel, makePill, makeRun, makeStation } from "./fixtures.js";
import type { TimelinePill } from "../../../packages/ui/src/components/workflow-timeline/timeline-model.js";

function drawTimeline(
  model: Parameters<typeof WorkflowTimeline>[0]["model"],
  props: Partial<Parameters<typeof WorkflowTimeline>[0]> = {},
) {
  return render(intl(<WorkflowTimeline model={model} {...props} />));
}

const pillNamed = (name: string, over: Partial<TimelinePill> = {}) =>
  makePill({
    lane: { id: `lane-${name}`, laneClass: "agent", name },
    laneClass: "agent",
    ...over,
  });

describe("WorkflowTimeline 基本渲染", () => {
  it("零站时渲染为空（返回 null），不留空轨道", () => {
    const { container } = drawTimeline(makeModel([]));
    expect(container.querySelector("[data-testid='workflow-timeline']")).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("逐站画站头：名字、灯状态、轨道段墨色；末站后没有轨道段", () => {
    const model = makeModel([
      makeStation({ naming: { id: "a", name: "调研" }, status: "done" }),
      makeStation({ naming: { id: "b", name: "开发" }, status: "running" }),
      makeStation({ naming: { id: "c", name: "验收" }, status: "pending" }),
    ]);
    model.rails = [
      { from: 0, to: 1, ink: "strong" },
      { from: 1, to: 2, ink: "march" },
    ];
    const { container } = drawTimeline(model);
    const stations = [...container.querySelectorAll("[data-testid='workflow-timeline-station']")];
    expect(stations.map((s) => s.getAttribute("data-station-status"))).toEqual([
      "done",
      "running",
      "pending",
    ]);
    expect(container.textContent).toContain("调研");
    expect(container.textContent).toContain("验收");
    const lamps = [...container.querySelectorAll("[data-lamp]")].map((l) =>
      l.getAttribute("data-lamp"),
    );
    expect(lamps.slice(0, 3)).toEqual(["done", "running", "pending"]);
    const rails = [...container.querySelectorAll("[data-testid='workflow-timeline-rail']")];
    expect(rails.map((r) => r.getAttribute("data-rail-ink"))).toEqual(["strong", "march"]);
  });

  it("触到留白的轨道段是虚线（data-rail-dashed）", () => {
    const model = makeModel([
      makeStation({ status: "done" }),
      makeStation({ status: "running", hole: { siteId: "hole#1234abcd", state: "waiting" } }),
    ]);
    model.rails = [{ from: 0, to: 1, ink: "march", dashed: true }];
    const { container } = drawTimeline(model);
    const rail = container.querySelector("[data-testid='workflow-timeline-rail']")!;
    expect(rail.getAttribute("data-rail-dashed")).toBe("true");
  });

  it("非相邻的边画弧：data-arc-from/to/ink", () => {
    const model = makeModel(
      [makeStation({ status: "done" }), makeStation({}), makeStation({ status: "done" })],
      { arcs: [{ from: 2, to: 0, lane: 0, ink: "strong", air: 0 }] },
    );
    const { container } = drawTimeline(model);
    const arc = container.querySelector("[data-testid='workflow-timeline-arc']")!;
    expect(arc).not.toBeNull();
    expect(arc.getAttribute("data-arc-from")).toBe("2");
    expect(arc.getAttribute("data-arc-to")).toBe("0");
    expect(arc.getAttribute("data-arc-ink")).toBe("strong");
  });

  it("未命名阶段（unphased）显示本地化名而不是 id", () => {
    const model = makeModel([
      makeStation({ naming: { id: "unphased" }, pills: [pillNamed("甲")] }),
    ]);
    const { container } = drawTimeline(model);
    expect(container.textContent).toContain("未分组");
  });

  it("轮次与分数元数据：loop 站站名带轮次标题，fraction 显示 settled/observed", () => {
    const model = makeModel([
      makeStation({
        naming: { id: "loop", name: "循环站" },
        onLoop: true,
        rounds: 3,
        fraction: { settled: 4, observed: 7 },
        status: "done",
      }),
      makeStation({ naming: { id: "plain", name: "普通站" } }),
    ]);
    const { container } = drawTimeline(model);
    expect(container.querySelector("[data-testid='workflow-timeline-rounds']")).not.toBeNull();
    expect(container.querySelector("[data-testid='workflow-timeline-fraction']")?.textContent).toBe(
      "4/7",
    );
    const heads = [...container.querySelectorAll("[data-testid='workflow-timeline-station-head']")];
    expect(heads[0]?.getAttribute("title")).toContain("已到访 3 次");
    expect(heads[1]?.getAttribute("title")).not.toContain("已到访");
  });
});

describe("WorkflowTimeline 药丸交互", () => {
  it("有 slot 的子代理药丸是按钮，点击把药丸本身交给 onOpenPill", () => {
    const pill = pillNamed("研究员", {
      status: "running",
      slot: { siteId: "lane-研究员", ordinal: 2 },
    });
    const onOpenPill = vi.fn();
    const { container } = drawTimeline(makeModel([makeStation({ pills: [pill] })]), {
      onOpenPill,
    });
    const el = container.querySelector("[data-testid='workflow-timeline-pill-open']")!;
    expect(el).not.toBeNull();
    click(container.querySelector("[data-testid='workflow-agent-pill']")!);
    expect(onOpenPill).toHaveBeenCalledTimes(1);
    expect(onOpenPill.mock.calls[0]?.[0]).toBe(pill);
  });

  it("没有 slot 的药丸不可点：只有 onOpenPill、没有抓手时仍是静态 span", () => {
    const onOpenPill = vi.fn();
    const { container } = drawTimeline(makeModel([makeStation({ pills: [pillNamed("路人")] })]), {
      onOpenPill,
    });
    const el = container.querySelector("[data-testid='workflow-agent-pill']")!;
    expect(el.tagName).toBe("SPAN");
    click(el);
    expect(onOpenPill).not.toHaveBeenCalled();
  });

  it("没给 onOpenPill 时即使有 slot 也是静态的", () => {
    const pill = pillNamed("研究员", { slot: { siteId: "lane-x", ordinal: 1 } });
    const { container } = drawTimeline(makeModel([makeStation({ pills: [pill] })]));
    expect(container.querySelector("[data-testid='workflow-agent-pill']")?.tagName).toBe("SPAN");
  });

  it("脚本（workspace）药丸走 onOpenWorkspace、子代理药丸不串到这条道上", () => {
    const agent = pillNamed("工程师", { slot: { siteId: "lane-工程师", ordinal: 1 } });
    const script = makePill({
      lane: { id: "workspace", laneClass: "workspace" },
      laneClass: "workspace",
      workspace: { phaseId: "phase-1" },
      status: "running",
    });
    const onOpenPill = vi.fn();
    const onOpenWorkspace = vi.fn();
    const station = makeStation({ pills: [agent, script] });
    script.workspace = { phaseId: station.id };
    const { container } = drawTimeline(makeModel([station]), {
      onOpenPill,
      onOpenWorkspace,
    });
    const openers = [...container.querySelectorAll("[data-agent-open='true']")];
    expect(openers).toHaveLength(2);
    click(openers[1]!);
    expect(onOpenWorkspace).toHaveBeenCalledTimes(1);
    expect(onOpenWorkspace.mock.calls[0]?.[0]).toBe(script);
    expect(onOpenPill).not.toHaveBeenCalled();
    click(openers[0]!);
    expect(onOpenPill).toHaveBeenCalledTimes(1);
  });

  it("runtimeName 优先于车道名显示（引擎改的名）", () => {
    const pill = pillNamed("脚本里的名字", { runtimeName: "运行时的人设名" });
    const { container } = drawTimeline(makeModel([makeStation({ pills: [pill] })]));
    expect(container.textContent).toContain("运行时的人设名");
    expect(container.textContent).not.toContain("脚本里的名字");
  });
});

describe("WorkflowTimeline 站头选择", () => {
  it("给了 onSelectStation 时站头是按钮，点击交出整站", () => {
    const onSelectStation = vi.fn();
    const station = makeStation({ naming: { id: "s1", name: "第一站" }, status: "done" });
    const { container } = drawTimeline(makeModel([station]), { onSelectStation });
    const button = [...container.querySelectorAll("button")].find((b) =>
      b.textContent.includes("第一站"),
    )!;
    expect(button).toBeTruthy();
    click(button);
    expect(onSelectStation).toHaveBeenCalledWith(station);
  });

  it("没给 onSelectStation 时站头是静态 span（点击冒泡给宿主）", () => {
    const { container } = drawTimeline(
      makeModel([makeStation({ naming: { id: "s1", name: "第一站" } })]),
    );
    const head = container.querySelector("[data-testid='workflow-timeline-station-head']")!;
    expect(head.tagName).toBe("SPAN");
  });
});

describe("WorkflowTimeline 留白站", () => {
  it("waiting 站：灯是 hole-waiting，站名旁写「等待补全」、不写分数", () => {
    const model = makeModel([
      makeStation({
        naming: { id: "hole#1234abcd", name: "方案" },
        status: "running",
        hole: { siteId: "hole#1234abcd", state: "waiting", prompt: "请补全" },
        fraction: { settled: 0, observed: 1 },
      }),
    ]);
    const { container } = drawTimeline(model);
    expect(container.querySelector("[data-testid='workflow-hole-waiting']")?.textContent).toBe(
      "等待补全",
    );
    expect(container.querySelector("[data-lamp='hole-waiting']")).not.toBeNull();
    expect(container.querySelector("[data-testid='workflow-timeline-fraction']")).toBeNull();
  });

  it("filled 站：站名旁有一枚笔标，data-fill-head 指向留白 id", () => {
    const model = makeModel([
      makeStation({
        naming: { id: "filled-phase", name: "方案" },
        status: "done",
        hole: { siteId: "hole#99ff00aa", state: "filled" },
      }),
    ]);
    const { container } = drawTimeline(model);
    const mark = container.querySelector("[data-testid='workflow-hole-fill-mark']")!;
    expect(mark.getAttribute("data-fill-head")).toBe("hole#99ff00aa");
    expect(container.querySelector("[data-lamp='done']")).not.toBeNull();
  });

  it("末站是 open 尾巴留白时轨道多画一截虚线尾巴；filled 只留空位", () => {
    const open = drawTimeline(makeModel([makeStation({})]), {});
    expect(open.container.querySelector("[data-testid='workflow-timeline-tail-stub']")).toBeNull();
    const openModel = makeModel([makeStation({})], { tailStub: "open" });
    const withStub = drawTimeline(openModel);
    expect(
      withStub.container.querySelector("[data-testid='workflow-timeline-tail-stub']"),
    ).not.toBeNull();
    const filledModel = makeModel([makeStation({})], { tailStub: "filled" });
    const filled = drawTimeline(filledModel);
    expect(
      filled.container.querySelector("[data-testid='workflow-timeline-tail-stub']"),
    ).toBeNull();
  });
});

describe("WorkflowTimeline 名册折叠", () => {
  it("超过阈值时只钉五枚药丸，第 6 行是「还有 n 个」；点它交出整站给 onOpenMore", () => {
    const pills = Array.from({ length: 8 }, (_, i) => pillNamed(`代理${i + 1}`));
    const station = makeStation({ pills, status: "running" });
    const onOpenMore = vi.fn();
    const { container } = drawTimeline(makeModel([station]), { onOpenMore });
    const rendered = container.querySelectorAll("[data-testid='workflow-agent-pill']");
    expect(rendered).toHaveLength(5);
    const more = container.querySelector("[data-testid='workflow-roster-more-row']")!;
    expect(more.textContent).toContain("还有 3 个");
    click(more);
    expect(onOpenMore).toHaveBeenCalledWith(station);
  });

  it("表外失败的人数藏进「还有 n 个」行：红色 ✕n 且并进可访问名", () => {
    const pills = Array.from({ length: 7 }, (_, i) => pillNamed(`代理${i + 1}`));
    const station = makeStation({
      pills,
      unlisted: { actors: 3, settled: 2, failed: 2, nodesSettled: 2 },
    });
    const { container } = drawTimeline(makeModel([station]), { onOpenMore: () => {} });
    const more = container.querySelector("[data-testid='workflow-roster-more-row']")!;
    expect(more.textContent).toContain("还有 5 个");
    expect(container.querySelector("[data-testid='workflow-more-failed']")?.textContent).toContain(
      "2",
    );
    expect(more.getAttribute("aria-label")).toContain("·");
  });

  it("没给 onOpenMore 时「还有 n 个」是静态行、点击不触发站头回调", () => {
    const pills = Array.from({ length: 8 }, (_, i) => pillNamed(`代理${i}`));
    const onSelectStation = vi.fn();
    const { container } = drawTimeline(makeModel([makeStation({ pills })]), {
      onSelectStation,
    });
    const more = container.querySelector("[data-testid='workflow-roster-more-row']")!;
    expect(more.tagName).toBe("SPAN");
    click(more);
    expect(onSelectStation).not.toHaveBeenCalled();
  });
});

describe("WorkflowTimeline 状态变化（rerender）", () => {
  it("同一模型对象换状态：pending 站点与药丸先灰、running 后灯亮、done 后药丸出完成勾", () => {
    const pill = pillNamed("研究员", { status: "pending" });
    const station = makeStation({ pills: [pill], status: "pending" });
    const view = drawTimeline(makeModel([station]));
    expect(view.container.querySelector("[data-lamp='pending']")).not.toBeNull();
    const runningPill = { ...pill, status: "running" as const };
    view.rerender(
      intl(
        <WorkflowTimeline
          model={makeModel([{ ...station, pills: [runningPill], status: "running" }])}
        />,
      ),
    );
    expect(view.container.querySelector("[data-lamp='pending']")).toBeNull();
    expect(view.container.querySelector("[data-agent-status='running']")).not.toBeNull();
    view.rerender(
      intl(
        <WorkflowTimeline
          model={makeModel([
            { ...station, pills: [{ ...pill, status: "done" as const }], status: "done" },
          ])}
        />,
      ),
    );
    expect(view.container.querySelector("[data-lamp='done']")).not.toBeNull();
    expect(view.container.querySelector("[data-subagent-completion-badge]")).not.toBeNull();
  });
});

describe("WorkflowTimeline × buildWorkflowTimeline 集成", () => {
  it("真实图+运行投影：两站、两枚药丸，第一站完成第二站运行，运行药丸可开", () => {
    const model = buildWorkflowTimeline(makeGraph(), makeRun());
    const onOpenPill = vi.fn();
    const { container } = drawTimeline(model, { onOpenPill });
    expect(container.textContent).toContain("Plan");
    expect(container.textContent).toContain("Build");
    const pills = [...container.querySelectorAll("[data-testid='workflow-agent-pill']")];
    expect(pills.map((p) => p.textContent)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("研究员"),
        expect.stringContaining("工程师"),
      ]),
    );
    expect(pills).toHaveLength(2);
    const running = pills.find((p) => p.getAttribute("data-agent-status") === "running")!;
    expect(running.tagName).toBe("BUTTON");
    click(running);
    expect(onOpenPill).toHaveBeenCalledTimes(1);
    // 已结算的那枚状态是 done（节点 settled ok）
    expect(pills.some((p) => p.getAttribute("data-agent-status") === "done")).toBe(true);
  });

  it("静态图（无 run）：药丸无状态、无槽位，即使给了 onOpenPill 也不可点", () => {
    const onOpenPill = vi.fn();
    const model = buildWorkflowTimeline(makeGraph(), undefined);
    const { container } = drawTimeline(model, { onOpenPill });
    const pills = [...container.querySelectorAll("[data-testid='workflow-agent-pill']")];
    expect(pills.length).toBeGreaterThan(0);
    for (const pill of pills) {
      expect(pill.tagName).toBe("SPAN");
      expect(pill.getAttribute("data-agent-status")).toBe("pending");
      click(pill);
    }
    expect(onOpenPill).not.toHaveBeenCalled();
  });

  it("run 状态从运行变完成（新投影）：灯与药丸状态随之落定", () => {
    const running = buildWorkflowTimeline(makeGraph(), makeRun());
    const view = drawTimeline(running);
    expect(view.container.querySelector("[data-lamp='running']")).not.toBeNull();
    const done = buildWorkflowTimeline(
      makeGraph(),
      makeRun({
        status: "completed",
        nodes: [
          {
            siteId: "s-plan",
            ordinal: 1,
            kind: "ask",
            phase: "settled",
            outcome: "ok",
            actorSiteId: "lane-plan",
            actorOrdinal: 1,
            phaseName: "Plan",
          },
          {
            siteId: "s-build",
            ordinal: 1,
            kind: "ask",
            phase: "settled",
            outcome: "ok",
            actorSiteId: "lane-build",
            actorOrdinal: 1,
            phaseName: "Build",
          },
        ],
      }),
    );
    view.rerender(intl(<WorkflowTimeline model={done} />));
    expect(view.container.querySelector("[data-lamp='running']")).toBeNull();
    expect(view.container.querySelectorAll("[data-agent-status='done']")).toHaveLength(2);
  });
});
