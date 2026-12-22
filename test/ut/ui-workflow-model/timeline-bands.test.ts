// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import {
  arcLaneCount,
  assignAirLanes,
  assignArcLanes,
  bandOf,
  foldPhaseBands,
  foldPhaseEdges,
  trackOf,
  type PhaseBand,
} from "../../../packages/ui/src/components/workflow-timeline/timeline-bands.js";

describe("foldPhaseBands", () => {
  it("没有 alongside 时没有带（计数为零、负数同样）", () => {
    expect(foldPhaseBands(0, [])).toEqual([]);
    expect(foldPhaseBands(-3, [])).toEqual([]);
    expect(foldPhaseBands(4, [[], [], [], []])).toEqual([]);
    expect(foldPhaseBands(3, [])).toEqual([]);
  });

  it("自指、越界、非整数下标当没说", () => {
    expect(foldPhaseBands(3, [[0, 7, -1, 1.5], [], []])).toEqual([]);
    // 越界项被忽略，但合法项仍成带。
    expect(foldPhaseBands(3, [[9, 1], [], []])).toEqual([{ from: 0, to: 1, tracks: [[0], [1]] }]);
  });

  it("alongside 对称化：只有后来者报得出，前者也能成带", () => {
    // 只有第 1 站报了与第 0 站并行，第 0 站载荷里没提。
    expect(foldPhaseBands(3, [[], [0], []])).toEqual([{ from: 0, to: 1, tracks: [[0], [1]] }]);
  });

  it("区间内的空档站也是成员（声明序上连续）", () => {
    const bands = foldPhaseBands(4, [[2], [], [], []]);
    expect(bands).toEqual([{ from: 0, to: 2, tracks: [[0, 1], [2]] }]);
    // 第 1 站从没报过并行，但落在带区间里，主线轨道 0。
    expect(bandOf(bands, 1)).toEqual(bands[0]);
    expect(trackOf(bands, 1)).toBe(0);
    expect(trackOf(bands, 2)).toBe(1);
  });

  it("相交的区间并成一条带：两个交叉分量合成一带并按声明序着色", () => {
    // {0,3} 与 {1,2} 两个分量区间相交。
    const bands = foldPhaseBands(4, [[3], [2], [], []]);
    expect(bands).toEqual([
      {
        from: 0,
        to: 3,
        tracks: [
          [0, 1],
          [2, 3],
        ],
      },
    ]);
  });

  it("互不相交的区间是两条带，按 from 升序", () => {
    const bands = foldPhaseBands(6, [[1], [], [], [4], [], []]);
    expect(bands).toEqual([
      { from: 0, to: 1, tracks: [[0], [1]] },
      { from: 3, to: 4, tracks: [[3], [4]] },
    ]);
  });

  it("两两并行的三站各占一道轨道", () => {
    const bands = foldPhaseBands(3, [
      [1, 2],
      [0, 2],
      [0, 1],
    ]);
    expect(bands).toEqual([{ from: 0, to: 2, tracks: [[0], [1], [2]] }]);
  });

  it("部分缺失的并行关系按声明序贪心落入最低空道", () => {
    // 0∥1、0∥2，但 1 与 2 不同时跑：0 在轨道 0，1 与 2 另一道也互不并行 → 同轨道。
    const bands = foldPhaseBands(3, [[1, 2], [0], [0]]);
    expect(bands).toEqual([{ from: 0, to: 2, tracks: [[0], [1, 2]] }]);
  });

  it("整条链有流时带解散：同一条线上的活不算并行", () => {
    const bands = foldPhaseBands(
      3,
      [
        [1, 2],
        [0, 2],
        [0, 1],
      ],
      [
        { from: 0, to: 1 },
        { from: 1, to: 2 },
      ],
    );
    expect(bands).toEqual([]);
  });

  it("只有一条流时：流的两端同轨道，其余并行站仍在另一道，带保留", () => {
    const bands = foldPhaseBands(
      3,
      [
        [1, 2],
        [0, 2],
        [0, 1],
      ],
      [{ from: 0, to: 1 }],
    );
    expect(bands).toEqual([{ from: 0, to: 2, tracks: [[0, 1], [2]] }]);
  });

  it("越界与自指的流不影响着色", () => {
    const bands = foldPhaseBands(
      2,
      [[1], []],
      [
        { from: 0, to: 99 },
        { from: 1, to: 1 },
        { from: -1, to: 0 },
      ],
    );
    expect(bands).toEqual([{ from: 0, to: 1, tracks: [[0], [1]] }]);
  });

  it("流的传递性：经中间站可达也算同一条线", () => {
    // 0→1→2 传递到 0→2，三站两两并行但全在一链上 → 解散。
    const bands = foldPhaseBands(
      3,
      [
        [1, 2],
        [0, 2],
        [0, 1],
      ],
      [
        { from: 0, to: 1 },
        { from: 1, to: 2 },
      ],
    );
    expect(bands).toEqual([]);
  });
});

describe("bandOf / trackOf", () => {
  const bands: PhaseBand[] = [
    { from: 2, to: 4, tracks: [[2, 4], [3]] },
    { from: 6, to: 6, tracks: [[6]] },
  ];

  it("bandOf 闭区间命中两端，区间外 undefined", () => {
    expect(bandOf(bands, 2)?.from).toBe(2);
    expect(bandOf(bands, 4)?.from).toBe(2);
    expect(bandOf(bands, 5)).toBeUndefined();
    expect(bandOf(bands, 1)).toBeUndefined();
    expect(bandOf([], 0)).toBeUndefined();
  });

  it("trackOf 找到成员所在轨道；带外与找不到成员一律 0", () => {
    expect(trackOf(bands, 3)).toBe(1);
    expect(trackOf(bands, 4)).toBe(0);
    expect(trackOf(bands, 9)).toBe(0);
    const sparse: PhaseBand[] = [{ from: 0, to: 2, tracks: [[0], [2]] }];
    // 站 1 在带区间内但没有任何轨道列它。
    expect(trackOf(sparse, 1)).toBe(0);
  });
});

describe("foldPhaseEdges：无带", () => {
  it("相邻边成轨道段，非相邻成弧；自环与重复边被去掉", () => {
    const fold = foldPhaseEdges(
      4,
      [],
      [
        { from: 0, to: 1 },
        { from: 1, to: 3 },
        { from: 3, to: 1 },
        { from: 0, to: 1 },
        { from: 2, to: 2 },
        { from: 1, to: 3 },
      ],
    );
    expect(fold.bands).toEqual([]);
    expect(fold.rails).toEqual([{ from: 0, to: 1 }]);
    expect(fold.arcs).toEqual([
      { air: 0, from: 1, to: 3 },
      { air: 0, from: 3, to: 1 },
    ]);
  });

  it("轨道段按左端再右端排序，弧保持出现序", () => {
    const fold = foldPhaseEdges(
      5,
      [],
      [
        { from: 3, to: 4 },
        { from: 0, to: 1 },
        { from: 1, to: 2 },
      ],
    );
    expect(fold.rails.map((rail) => rail.from)).toEqual([0, 1, 3]);
  });

  it("回边（向左）同样是弧，不被当轨道段", () => {
    const fold = foldPhaseEdges(3, [], [{ from: 2, to: 0 }]);
    expect(fold.rails).toEqual([]);
    expect(fold.arcs).toEqual([{ air: 0, from: 2, to: 0 }]);
  });
});

describe("foldPhaseEdges：带的分叉与汇合", () => {
  const band: PhaseBand = { from: 1, to: 2, tracks: [[1], [2]] };

  it("前驱/后继紧邻且有边时绑定；每条轨道长出分叉、汇合与双线段", () => {
    const fold = foldPhaseEdges(
      4,
      [band],
      [
        { from: 0, to: 1 },
        { from: 2, to: 3 },
        { from: 1, to: 2 },
      ],
    );
    expect(fold.bands).toEqual([{ from: 1, to: 2, pred: 0, join: 3, tracks: [[1], [2]] }]);
    expect(fold.arcs).toEqual([]);
    expect(fold.rails).toEqual([
      { from: 0, to: 1 },
      { from: 0, kind: "fork", to: 2 },
      { from: 1, kind: "twin", to: 2 },
      { from: 1, to: 3 },
      { from: 2, kind: "merge", to: 3 },
    ]);
  });

  it("紧邻站没有边时不绑定，也不长分叉/汇合段", () => {
    const fold = foldPhaseEdges(4, [band], [{ from: 1, to: 2 }]);
    expect(fold.bands).toEqual([{ from: 1, to: 2, tracks: [[1], [2]] }]);
    expect(fold.rails).toEqual([{ from: 1, kind: "twin", to: 2 }]);
  });

  it("带贴着时间线起点时没有前驱可绑，但汇合照常", () => {
    const fold = foldPhaseEdges(3, [{ from: 0, to: 1, tracks: [[0], [1]] }], [{ from: 1, to: 2 }]);
    expect(fold.bands[0]).toEqual({ from: 0, to: 1, join: 2, tracks: [[0], [1]] });
    expect(fold.rails).toContainEqual({ from: 0, to: 2 });
    expect(fold.rails).toContainEqual({ from: 1, kind: "merge", to: 2 });
  });

  it("相邻两带之间不绑定：那是一段平轨", () => {
    const fold = foldPhaseEdges(
      6,
      [
        { from: 1, to: 2, tracks: [[1], [2]] },
        { from: 3, to: 4, tracks: [[3], [4]] },
      ],
      [{ from: 2, to: 3 }],
    );
    expect(fold.bands[0]?.join).toBeUndefined();
    expect(fold.bands[1]?.pred).toBeUndefined();
    // 跨带相邻边被重挂到带两端，仍是一条普通轨道段。
    expect(fold.rails).toContainEqual({ from: 2, to: 3 });
    expect(fold.arcs).toEqual([]);
  });
});

describe("foldPhaseEdges：带内与跨带的边", () => {
  it("同轨道紧邻成员之间的边不重复画；非紧邻成员成同轨道弧", () => {
    const fold = foldPhaseEdges(
      3,
      [{ from: 0, to: 2, tracks: [[0, 2], [1]] }],
      [
        { from: 0, to: 2 },
        { from: 2, to: 0 },
      ],
    );
    // 同轨道相邻（成员序紧邻）0→2 已是 strand；2→0 不是紧邻后继，成弧。
    expect(fold.arcs).toEqual([{ air: 0, from: 2, to: 0 }]);
  });

  it("带内跨轨道：向前边被分叉吸收，向后边是整带自环弧", () => {
    const fold = foldPhaseEdges(
      3,
      [{ from: 0, to: 2, tracks: [[0, 2], [1]] }],
      [
        { from: 0, to: 1 },
        { from: 1, to: 0 },
      ],
    );
    expect(fold.arcs).toEqual([{ air: 1, from: 2, to: 0 }]);
  });

  it("出带/入带非紧邻边重挂到带的两端成弧", () => {
    const fold = foldPhaseEdges(
      6,
      [{ from: 2, to: 3, tracks: [[2], [3]] }],
      [
        { from: 0, to: 3 },
        { from: 2, to: 5 },
        { from: 5, to: 3 },
      ],
    );
    expect(fold.arcs).toEqual([
      { air: 1, from: 0, to: 2 },
      { air: 1, from: 3, to: 5 },
      { air: 1, from: 5, to: 2 },
    ]);
  });

  it("紧邻入带/出带边被分叉与汇合吸收，不再成弧", () => {
    const fold = foldPhaseEdges(
      6,
      [{ from: 2, to: 3, tracks: [[2], [3]] }],
      [
        { from: 1, to: 2 },
        { from: 3, to: 4 },
      ],
    );
    expect(fold.arcs).toEqual([]);
    expect(fold.bands[0]).toMatchObject({ pred: 1, join: 4 });
  });
});

describe("foldPhaseEdges：阶段流", () => {
  it("无带相邻流成流轨并顶替同对站的普通轨道段", () => {
    const fold = foldPhaseEdges(3, [], [{ from: 0, to: 1 }], [{ from: 0, to: 1 }]);
    expect(fold.rails).toEqual([{ from: 0, kind: "stream", to: 1 }]);
    expect(fold.arcs).toEqual([]);
  });

  it("无带非相邻流成流弧；自环与越界流被忽略", () => {
    const fold = foldPhaseEdges(
      5,
      [],
      [],
      [
        { from: 0, to: 3 },
        { from: 2, to: 2 },
        { from: 0, to: 99 },
        { from: -1, to: 2 },
      ],
    );
    expect(fold.arcs).toEqual([{ air: 0, from: 0, stream: true, to: 3 }]);
    expect(fold.rails).toEqual([]);
  });

  it("带内同轨道相邻成员的流是流轨；成员序不紧邻时是流弧", () => {
    const adjacent = foldPhaseEdges(
      3,
      [{ from: 0, to: 2, tracks: [[0, 1], [2]] }],
      [],
      [{ from: 0, to: 1 }],
    );
    expect(adjacent.rails).toContainEqual({ from: 0, kind: "stream", to: 1 });

    const skipped = foldPhaseEdges(
      5,
      [
        {
          from: 0,
          to: 4,
          tracks: [
            [0, 2, 4],
            [1, 3],
          ],
        },
      ],
      [],
      [{ from: 0, to: 4 }],
    );
    expect(skipped.arcs).toContainEqual({ air: 0, from: 0, stream: true, to: 4 });
  });

  it("带内跨轨道的流不画；跨带的流也不画", () => {
    const crossTrack = foldPhaseEdges(
      3,
      [{ from: 0, to: 2, tracks: [[0, 1], [2]] }],
      [],
      [{ from: 0, to: 2 }],
    );
    expect(crossTrack.arcs).toEqual([]);
    expect(crossTrack.rails.filter((rail) => rail.kind === "stream")).toEqual([]);

    const crossBand = foldPhaseEdges(
      4,
      [{ from: 0, to: 1, tracks: [[0], [1]] }],
      [],
      [{ from: 0, to: 3 }],
    );
    expect(crossBand.arcs).toEqual([]);
  });

  it("流弧与同端点普通弧并存（去重键区分流与普通边）", () => {
    const fold = foldPhaseEdges(4, [], [{ from: 0, to: 3 }], [{ from: 0, to: 3 }]);
    expect(fold.arcs).toEqual([
      { air: 0, from: 0, stream: true, to: 3 },
      { air: 0, from: 0, to: 3 },
    ]);
  });
});

describe("弧分道", () => {
  it("arcLaneCount：空为 0，否则最高道 +1", () => {
    expect(arcLaneCount([])).toBe(0);
    expect(arcLaneCount([{ lane: 0 }, { lane: 2 }, { lane: 1 }])).toBe(3);
  });

  it("互不相交的弧同道；嵌套的弧短的在下、长的在上", () => {
    expect(
      assignArcLanes([
        { from: 5, to: 0 },
        { from: 3, to: 1 },
      ]).map((a) => a.lane),
    ).toEqual([1, 0]);
    expect(
      assignArcLanes([
        { from: 0, to: 10 },
        { from: 2, to: 3 },
        { from: 4, to: 5 },
      ]).map((a) => a.lane),
    ).toEqual([1, 0, 0]);
    expect(
      assignArcLanes([
        { from: 0, to: 2 },
        { from: 3, to: 5 },
      ]).map((a) => a.lane),
    ).toEqual([0, 0]);
  });

  it("共用端点也算相交（闭区间），交叉链第三条弧落回最低的空道", () => {
    expect(
      assignArcLanes([
        { from: 0, to: 2 },
        { from: 2, to: 4 },
      ]).map((a) => a.lane),
    ).toEqual([0, 1]);
    expect(
      assignArcLanes([
        { from: 0, to: 3 },
        { from: 2, to: 5 },
        { from: 4, to: 7 },
      ]).map((a) => a.lane),
    ).toEqual([0, 1, 0]);
  });

  it("结果与入参一一对应且保留原序；空输入为空；原点弧按跨度最短先落道", () => {
    expect(assignArcLanes([])).toEqual([]);
    expect(assignArcLanes([{ from: 3, to: 0 }])).toEqual([{ from: 3, lane: 0, to: 0 }]);
    expect(
      assignArcLanes([
        { from: 2, to: 2 },
        { from: 2, to: 2 },
      ]).map((a) => a.lane),
    ).toEqual([0, 1]);
  });

  it("assignAirLanes 按 air 分组独立着色，返回值与入参对齐", () => {
    expect(assignAirLanes([])).toEqual([]);
    const lanes = assignAirLanes([
      { air: 0, from: 0, to: 5 },
      { air: 1, from: 0, to: 5 },
      { air: 1, from: 1, to: 2 },
    ]);
    // air 1 组内短弧先落 0 道，长弧被顶到 1 道；air 0 组只有一条，0 道。
    expect(lanes).toEqual([0, 1, 0]);
  });
});
