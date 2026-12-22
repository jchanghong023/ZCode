// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import {
  fillContains,
  holeParentsOf,
  holeTable,
  isHoleSiteId,
  narrowTimelineToFill,
  railTouchesHole,
  stationFillOf,
  tailStubOf,
  timelineHoleGraph,
  withoutHeadedHolePhases,
  type HoleParents,
} from "../../../packages/ui/src/components/workflow-timeline/timeline-holes.js";
import {
  HOLE_1,
  HOLE_2,
  HOLE_3,
  makeGraph,
  makeModel,
  makePhase,
  makeRun,
  makeStation,
  makeStep,
} from "./fixtures.js";

describe("isHoleSiteId", () => {
  it("只认 hole# + 8 位小写十六进制", () => {
    expect(isHoleSiteId(HOLE_1)).toBe(true);
    expect(isHoleSiteId("hole#0123abcd")).toBe(true);
    expect(isHoleSiteId("hole#0123ABCd")).toBe(false);
    expect(isHoleSiteId("hole#0123abc")).toBe(false);
    expect(isHoleSiteId("hole#0123abcde")).toBe(false);
    expect(isHoleSiteId("hole#0123abcg")).toBe(false);
    expect(isHoleSiteId("xhole#0123abcd")).toBe(false);
    expect(isHoleSiteId("")).toBe(false);
  });
});

describe("fillContains / 父表", () => {
  const parents: HoleParents = { [HOLE_2]: HOLE_1, [HOLE_3]: HOLE_2 };

  it("任意深度的包含都成立；自身也算包含", () => {
    expect(fillContains(HOLE_1, HOLE_3, parents)).toBe(true);
    expect(fillContains(HOLE_2, HOLE_3, parents)).toBe(true);
    expect(fillContains(HOLE_3, HOLE_3, parents)).toBe(true);
    expect(fillContains(HOLE_3, HOLE_1, parents)).toBe(false);
    expect(fillContains(HOLE_1, "other", parents)).toBe(false);
  });

  it("父表成环时不死循环", () => {
    const cyclic: HoleParents = { [HOLE_1]: HOLE_2, [HOLE_2]: HOLE_1 };
    expect(fillContains(HOLE_1, HOLE_2, cyclic)).toBe(true);
    expect(fillContains(HOLE_3, HOLE_2, cyclic)).toBe(false);
  });

  it("链上非留白 id 被跳过但链不断；非留白目标永不命中", () => {
    const through: HoleParents = { [HOLE_2]: "mid", mid: HOLE_1 };
    expect(fillContains(HOLE_1, HOLE_2, through)).toBe(true);
    expect(fillContains("mid", HOLE_2, through)).toBe(false);
  });

  it("holeParentsOf：hole 站的 fill 是父，阶段的 fill 优先覆盖站的", () => {
    const graph = makeGraph({
      steps: [
        makeStep("h-step", { kind: "hole", fill: HOLE_1 }),
        makeStep("plain", { fill: HOLE_1 }),
        makeStep("self", { kind: "hole", fill: "self" }),
      ],
    });
    const phases = [
      makePhase(HOLE_2, { fill: HOLE_3 }),
      makePhase("not-hole", { fill: HOLE_1 }),
      makePhase(HOLE_1, { fill: HOLE_1 }),
    ];
    expect(holeParentsOf(graph, phases)).toEqual({ "h-step": HOLE_1, [HOLE_2]: HOLE_3 });
  });
});

describe("withoutHeadedHolePhases", () => {
  const headedGraph = (over = {}) =>
    makeGraph({
      phases: [
        makePhase("a"),
        makePhase(HOLE_1, { name: "洞" }),
        makePhase("b", { fill: HOLE_1 }),
        makePhase("c"),
      ],
      steps: [makeStep("sa", { phase: "a" }), makeStep("sb", { phase: "b" })],
      phaseEdges: [
        { from: "a", to: HOLE_1 },
        { from: HOLE_1, to: "b" },
        { from: "b", to: "c" },
      ],
      ...over,
    });

  it("已补全、无成员、有体站的留白阶段被拿掉，进出边接成一条", () => {
    const graph = withoutHeadedHolePhases(headedGraph());
    expect(graph.phases?.map((p) => p.id)).toEqual(["a", "b", "c"]);
    // 幸存的原边在前，拼接出的边追加在后。
    expect(graph.phaseEdges).toEqual([
      { from: "b", to: "c" },
      { from: "a", to: "b" },
    ]);
  });

  it("没有可拿掉的留白时原样返回同一对象", () => {
    const graph = headedGraph({ holes: [{ siteId: HOLE_1, name: "洞", type: "T" }] });
    expect(withoutHeadedHolePhases(graph)).toBe(graph);
    const plain = makeGraph({ phases: [makePhase("a")] });
    expect(withoutHeadedHolePhases(plain)).toBe(plain);
  });

  it("开着的留白（holes[] 里）、有成员的留白、没有体站的留白都不拿", () => {
    const withMember = headedGraph({
      steps: [makeStep("sh", { phase: HOLE_1 }), makeStep("sb", { phase: "b" })],
    });
    expect(withoutHeadedHolePhases(withMember)).toBe(withMember);

    const noBody = headedGraph({
      phases: [makePhase("a"), makePhase(HOLE_1), makePhase("c")],
      phaseEdges: [
        { from: "a", to: HOLE_1 },
        { from: HOLE_1, to: "c" },
      ],
    });
    expect(withoutHeadedHolePhases(noBody)).toBe(noBody);
  });

  it("拼接后与既有边重复时去重；出边带 back 时回边标记保留", () => {
    const graph = withoutHeadedHolePhases(
      headedGraph({
        phaseEdges: [
          { from: "a", to: HOLE_1 },
          { from: HOLE_1, to: "b", back: true },
          { from: "a", to: "b" },
          { from: "a", to: "b" },
        ],
      }),
    );
    expect(graph.phaseEdges).toEqual([
      { from: "a", to: "b" },
      { from: "a", to: "b", back: true },
    ]);
  });

  it("多个进边与多个出边交叉拼接；自环边（hole→hole）不参与", () => {
    const graph = withoutHeadedHolePhases(
      headedGraph({
        phases: [
          makePhase("a"),
          makePhase("x"),
          makePhase(HOLE_1),
          makePhase("b", { fill: HOLE_1 }),
          makePhase("c"),
        ],
        phaseEdges: [
          { from: "a", to: HOLE_1 },
          { from: "x", to: HOLE_1 },
          { from: HOLE_1, to: HOLE_1 },
          { from: HOLE_1, to: "b" },
          { from: HOLE_1, to: "c" },
        ],
      }),
    );
    expect(graph.phaseEdges).toEqual([
      { from: "a", to: "b" },
      { from: "a", to: "c" },
      { from: "x", to: "b" },
      { from: "x", to: "c" },
    ]);
  });

  it("嵌套留白逐个收缩，连续两个被拿掉的阶段也接得通", () => {
    const graph = withoutHeadedHolePhases(
      makeGraph({
        phases: [
          makePhase("a"),
          makePhase(HOLE_1),
          makePhase(HOLE_2, { fill: HOLE_1 }),
          makePhase("b", { fill: HOLE_2 }),
        ],
        steps: [makeStep("sb", { phase: "b" })],
        phaseEdges: [
          { from: "a", to: HOLE_1 },
          { from: HOLE_1, to: HOLE_2 },
          { from: HOLE_2, to: "b" },
        ],
      }),
    );
    expect(graph.phases?.map((p) => p.id)).toEqual(["a", "b"]);
    expect(graph.phaseEdges).toEqual([{ from: "a", to: "b" }]);
  });

  it("被拿掉的阶段从 alongside 里滤掉；其余字段原样", () => {
    const graph = withoutHeadedHolePhases(
      headedGraph({
        phases: [
          makePhase("a", { alongside: [HOLE_1] }),
          makePhase(HOLE_1),
          makePhase("b", { fill: HOLE_1 }),
        ],
      }),
    );
    expect(graph.phases?.[0]?.alongside).toEqual([]);
    expect(graph.steps).toHaveLength(2);
  });

  it("timelineHoleGraph：父表从收缩前的图算，被拿掉的留白仍是体里留白的父", () => {
    const full = makeGraph({
      phases: [
        makePhase("a"),
        makePhase(HOLE_1),
        makePhase(HOLE_2, { fill: HOLE_1 }),
        makePhase("b", { fill: HOLE_2 }),
      ],
      steps: [makeStep("sb", { phase: "b" })],
      phaseEdges: [
        { from: "a", to: HOLE_1 },
        { from: HOLE_1, to: HOLE_2 },
        { from: HOLE_2, to: "b" },
      ],
    });
    const { graph, parents, phases } = timelineHoleGraph(full);
    expect(phases.map((p) => p.id)).toEqual(["a", "b"]);
    expect(parents).toEqual({ [HOLE_2]: HOLE_1 });
    expect(graph.phases).toBe(phases);
  });
});

describe("stationFillOf", () => {
  it("已补全留白自己的站归自己区域；其余取阶段 fill；都没有则无键", () => {
    const phase = { id: HOLE_1, fill: HOLE_2 };
    expect(stationFillOf(phase, { siteId: HOLE_1, state: "filled" })).toEqual({ fill: HOLE_1 });
    expect(stationFillOf(phase, { siteId: HOLE_1, state: "open" })).toEqual({ fill: HOLE_2 });
    expect(stationFillOf(phase, undefined)).toEqual({ fill: HOLE_2 });
    expect(stationFillOf({ id: "a" }, undefined)).toEqual({});
    expect(stationFillOf({ id: "a" }, { siteId: "a", state: "waiting" })).toEqual({});
  });
});

describe("holeTable", () => {
  it("开着的留白进 byPhase（带 tail），没有 run 时 state=open", () => {
    const graph = makeGraph({
      holes: [{ siteId: HOLE_1, name: "等待处", type: "T", tail: true }],
    });
    const table = holeTable(graph, [makePhase(HOLE_1)], undefined, undefined);
    expect(table.byPhase.get(HOLE_1)).toEqual({ siteId: HOLE_1, state: "open", tail: true });
    expect(table.fills).toEqual([]);
  });

  it("run 里 waiting 的留白带 since 与 prompt；缺席的字段不进表", () => {
    const graph = makeGraph({ holes: [{ siteId: HOLE_1, name: "n", type: "T" }] });
    const run = makeRun({
      holes: [
        { siteId: HOLE_1, ordinal: 0, name: "n", state: "waiting", since: 42, prompt: "请补充" },
      ],
    });
    const table = holeTable(graph, [makePhase(HOLE_1)], run, undefined);
    expect(table.byPhase.get(HOLE_1)).toEqual({
      siteId: HOLE_1,
      state: "waiting",
      since: 42,
      prompt: "请补充",
    });

    const bare = holeTable(
      graph,
      [makePhase(HOLE_1)],
      makeRun({ holes: [{ siteId: HOLE_1, ordinal: 0, name: "n", state: "waiting" }] }),
      undefined,
    );
    expect(bare.byPhase.get(HOLE_1)).toEqual({ siteId: HOLE_1, state: "waiting" });
  });

  it("run 里记为 filled 但 display 仍列开着：以 open 为准，不进 fills", () => {
    const graph = makeGraph({
      holes: [{ siteId: HOLE_1, name: "n", type: "T" }],
      phases: [makePhase("body", { fill: HOLE_1 })],
      steps: [],
    });
    const run = makeRun({ holes: [{ siteId: HOLE_1, ordinal: 0, name: "n", state: "filled" }] });
    const table = holeTable(graph, graph.phases!, run, undefined);
    expect(table.byPhase.get(HOLE_1)?.state).toBe("open");
    expect(table.fills).toEqual([]);
  });

  it("有阶段的补全（run 记 filled）：头覆盖体站，名字与时刻取自 run", () => {
    const phases = [
      makePhase("a"),
      makePhase("b", { fill: HOLE_1 }),
      makePhase("c", { fill: HOLE_1 }),
    ];
    const run = makeRun({
      holes: [
        {
          siteId: HOLE_1,
          ordinal: 0,
          name: "补全名",
          state: "filled",
          filledAt: 7,
          filledBy: "main",
        },
      ],
    });
    const table = holeTable(makeGraph({ steps: [] }), phases, run, undefined);
    expect(table.fills).toEqual([{ holeId: HOLE_1, name: "补全名", from: 1, to: 2, filledAt: 7 }]);
    // 没有自己的站（阶段已被收缩走）时 byPhase 不设条目。
    expect(table.byPhase.has(HOLE_1)).toBe(false);
  });

  it("没有 run 的补全：名字取 labels，仍找不到退回留白 id", () => {
    const phases = [makePhase("b", { fill: HOLE_1 })];
    const withLabel = holeTable(
      makeGraph({ steps: [] }),
      phases,
      undefined,
      new Map([[HOLE_1, { name: "标签名" }]]),
    );
    expect(withLabel.fills).toEqual([{ holeId: HOLE_1, name: "标签名", from: 0, to: 0 }]);

    const bare = holeTable(makeGraph({ steps: [] }), phases, undefined, undefined);
    expect(bare.fills[0]?.name).toBe(HOLE_1);
  });

  it("留白自己的站紧挨体之前时归进头下（from 含自己）", () => {
    const phases = [makePhase("a"), makePhase(HOLE_1), makePhase("b", { fill: HOLE_1 })];
    const table = holeTable(makeGraph({ steps: [] }), phases, undefined, undefined);
    expect(table.fills).toEqual([{ holeId: HOLE_1, name: HOLE_1, from: 1, to: 2 }]);
    expect(table.byPhase.get(HOLE_1)).toEqual({ siteId: HOLE_1, state: "filled" });
  });

  it("留白自己的站与体之间隔着别的站时不进头下，from 仍是体起点", () => {
    const phases = [makePhase(HOLE_1), makePhase("x"), makePhase("b", { fill: HOLE_1 })];
    const table = holeTable(makeGraph({ steps: [] }), phases, undefined, undefined);
    expect(table.fills[0]).toMatchObject({ from: 2, to: 2 });
  });

  it("无阶段补全且留白站是末站：filled + tail；不在末站则不带 tail", () => {
    const atEnd = holeTable(
      makeGraph({ steps: [] }),
      [makePhase("a"), makePhase(HOLE_1)],
      undefined,
      undefined,
    );
    expect(atEnd.byPhase.get(HOLE_1)).toEqual({ siteId: HOLE_1, state: "filled", tail: true });
    expect(atEnd.fills).toEqual([]);

    const notEnd = holeTable(
      makeGraph({ steps: [] }),
      [makePhase(HOLE_1), makePhase("a")],
      undefined,
      undefined,
    );
    expect(notEnd.byPhase.get(HOLE_1)).toEqual({ siteId: HOLE_1, state: "filled" });
  });

  it("尾巴留白补全后有体时不带 tail（头已在体上方）", () => {
    const phases = [makePhase("b", { fill: HOLE_1 }), makePhase(HOLE_1)];
    const table = holeTable(makeGraph({ steps: [] }), phases, undefined, undefined);
    expect(table.byPhase.get(HOLE_1)?.tail).toBeUndefined();
    expect(table.fills[0]).toMatchObject({ holeId: HOLE_1, from: 0, to: 0 });
  });

  it("嵌套补全：外层头覆盖内层，排序外层在前（跨度与深度共同决定）", () => {
    const phases = [
      makePhase("inner-body", { fill: HOLE_2 }),
      makePhase("outer-tail", { fill: HOLE_1 }),
    ];
    const graph = makeGraph({ steps: [] });
    const table = holeTable(graph, phases, undefined, undefined, { [HOLE_2]: HOLE_1 });
    expect(table.fills).toEqual([
      { holeId: HOLE_1, name: HOLE_1, from: 0, to: 1 },
      { holeId: HOLE_2, name: HOLE_2, from: 0, to: 0 },
    ]);
    expect(table.parents).toEqual({ [HOLE_2]: HOLE_1 });
  });

  it("同跨度的嵌套头按深度排：外层（浅）在前，即使发现顺序相反", () => {
    const phases = [makePhase("body", { fill: HOLE_2 })];
    const table = holeTable(makeGraph({ steps: [] }), phases, undefined, undefined, {
      [HOLE_2]: HOLE_1,
    });
    expect(table.fills.map((f) => f.holeId)).toEqual([HOLE_1, HOLE_2]);
  });

  it("站上的 fill 也把留白记为已补全（祖先一并计入）", () => {
    const graph = makeGraph({
      steps: [makeStep("s1", { fill: HOLE_2 })],
    });
    const phases = [makePhase("body", { fill: HOLE_2 })];
    const table = holeTable(graph, phases, undefined, undefined, { [HOLE_2]: HOLE_1 });
    expect(table.fills.map((f) => f.holeId)).toEqual([HOLE_1, HOLE_2]);
  });

  it("只有站带 fill、阶段不带时：记为已补全但没有头也没有 byPhase 条目", () => {
    const graph = makeGraph({ steps: [makeStep("s1", { fill: HOLE_1 })] });
    const table = holeTable(graph, [makePhase("a")], undefined, undefined);
    expect(table.fills).toEqual([]);
    expect(table.byPhase.has(HOLE_1)).toBe(false);
  });
});

describe("tailStubOf / railTouchesHole", () => {
  it("tailStubOf 只看末站的尾巴留白：filled→filled，其余→open", () => {
    const tail = (state: "open" | "waiting" | "filled") =>
      makeStation({
        hole: {
          siteId: HOLE_1,
          state,
          ...(state === "filled" ? {} : { tail: true as const }),
          ...(state === "filled" ? { tail: true as const } : {}),
        },
      });
    expect(tailStubOf([makeStation(), tail("filled")])).toBe("filled");
    expect(tailStubOf([tail("open")])).toBe("open");
    expect(tailStubOf([tail("waiting")])).toBe("open");
    // 不是尾巴标志、不是末站、空表都无。
    expect(tailStubOf([makeStation({ hole: { siteId: HOLE_1, state: "open" } })])).toBeUndefined();
    expect(tailStubOf([tail("open"), makeStation()])).toBeUndefined();
    expect(tailStubOf([])).toBeUndefined();
  });

  it("railTouchesHole：任一端是 open/waiting 留白即虚线，filled 与越界不算", () => {
    const stations = [
      makeStation(),
      makeStation({ hole: { siteId: HOLE_1, state: "open" } }),
      makeStation({ hole: { siteId: HOLE_2, state: "filled" } }),
      makeStation({ hole: { siteId: HOLE_3, state: "waiting" } }),
    ];
    expect(railTouchesHole(stations, { from: 0, to: 1 })).toBe(true);
    expect(railTouchesHole(stations, { from: 2, to: 3 })).toBe(true);
    expect(railTouchesHole(stations, { from: 1, to: 2 })).toBe(true);
    expect(railTouchesHole(stations, { from: 0, to: 2 })).toBe(false);
    expect(railTouchesHole(stations, { from: 0, to: 99 })).toBe(false);
  });
});

describe("narrowTimelineToFill", () => {
  const model = () =>
    makeModel({
      stations: ["s0", "s1", "s2", "s3", "s4"].map((id) => makeStation({ id })),
      rails: [
        { from: 0, ink: "faint", to: 1 },
        { from: 1, ink: "strong", to: 2 },
        { from: 2, ink: "faint", to: 3 },
        { from: 3, ink: "faint", to: 4 },
        { from: 1, ink: "faint", kind: "twin", to: 2 },
        { from: 0, ink: "faint", to: 2 },
      ],
      arcs: [{ air: 0, from: 4, ink: "faint", lane: 0, to: 0 }],
      bands: [{ from: 1, to: 2, tracks: [{ stations: [1], entry: "faint", exit: "faint" }] }],
      fills: [{ holeId: HOLE_1, name: "补", from: 1, to: 2 }],
      live: true,
      runningIndex: 1,
      tailStub: "filled",
    });

  it("按补全头截取：两侧各留一个 ghost 邻站，只留普通相邻轨道段并重排下标", () => {
    const narrowed = narrowTimelineToFill(model(), HOLE_1);
    expect(narrowed?.stations.map((s) => [s.id, s.ghost === true])).toEqual([
      ["s0", true],
      ["s1", false],
      ["s2", false],
      ["s3", true],
    ]);
    expect(narrowed?.rails).toEqual([
      { from: 0, ink: "faint", to: 1 },
      { from: 1, ink: "strong", to: 2 },
      { from: 2, ink: "faint", to: 3 },
    ]);
    expect(narrowed?.arcs).toEqual([]);
    expect(narrowed?.bands).toEqual([]);
    expect(narrowed?.live).toBe(false);
    expect(narrowed?.runningIndex).toBeUndefined();
    expect(narrowed?.fills).toEqual([{ holeId: HOLE_1, name: "补", from: 1, to: 2 }]);
    // 截取没碰到末站时尾巴不保留。
    expect(narrowed?.tailStub).toBeUndefined();
  });

  it("没有阶段头的无阶段补全：截留白自己的那一站，fills 为空", () => {
    const m = model();
    m.stations[2] = makeStation({ id: "s2", hole: { siteId: HOLE_2, state: "filled" } });
    m.fills = [];
    const narrowed = narrowTimelineToFill(m, HOLE_2);
    expect(narrowed?.stations.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
    expect(narrowed?.stations.map((s) => s.ghost === true)).toEqual([true, false, true]);
    expect(narrowed?.fills).toEqual([]);
    expect(narrowed?.rails).toEqual([
      { from: 0, ink: "strong", to: 1 },
      { from: 1, ink: "faint", to: 2 },
    ]);
  });

  it("留白不认识、或只是开着/等着时 undefined", () => {
    expect(narrowTimelineToFill(model(), HOLE_3)).toBeUndefined();
    const m = model();
    m.stations[1] = makeStation({ id: "s1", hole: { siteId: HOLE_2, state: "waiting" } });
    m.fills = [];
    expect(narrowTimelineToFill(m, HOLE_2)).toBeUndefined();
    expect(narrowTimelineToFill(makeModel(), HOLE_1)).toBeUndefined();
  });

  it("补全在首站或末站时一侧没有 ghost；碰末站时保留 tailStub", () => {
    const m = model();
    m.fills = [{ holeId: HOLE_1, name: "尾", from: 3, to: 4 }];
    const narrowed = narrowTimelineToFill(m, HOLE_1);
    expect(narrowed?.stations.map((s) => s.id)).toEqual(["s2", "s3", "s4"]);
    expect(narrowed?.stations[0]?.ghost).toBe(true);
    expect(narrowed?.stations[2]?.ghost).toBeUndefined();
    expect(narrowed?.tailStub).toBe("filled");
    expect(narrowed?.fills).toEqual([{ holeId: HOLE_1, name: "尾", from: 1, to: 2 }]);

    const head = model();
    head.fills = [{ holeId: HOLE_1, name: "头", from: 0, to: 0 }];
    const narrowedHead = narrowTimelineToFill(head, HOLE_1);
    expect(narrowedHead?.stations.map((s) => s.id)).toEqual(["s0", "s1"]);
    expect(narrowedHead?.stations[0]?.ghost).toBeUndefined();
    expect(narrowedHead?.stations[1]?.ghost).toBe(true);
  });

  it("非 ghost 站保持原对象引用，ghost 站是浅拷贝", () => {
    const m = model();
    const narrowed = narrowTimelineToFill(m, HOLE_1)!;
    expect(narrowed.stations[1]).toBe(m.stations[1]);
    expect(narrowed.stations[0]).not.toBe(m.stations[0]);
    expect(narrowed.stations[0]).toMatchObject({ id: "s0" });
  });
});
