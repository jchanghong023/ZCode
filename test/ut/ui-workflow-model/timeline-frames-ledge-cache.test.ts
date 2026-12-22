// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import {
  fillMarksOf,
  framePath,
  legendGaps,
  timelineFrames,
} from "../../../packages/ui/src/components/workflow-timeline/timeline-frames.js";
import {
  flightAfterScroll,
  foldStations,
  ledgeLamps,
  ledgeStubWidth,
  ledgeWidth,
  NO_FOLD,
  railKey,
  scrollbarThumb,
  stationCameraLeft,
  timelineMaskStyle,
  type TimelineFold,
} from "../../../packages/ui/src/components/workflow-timeline/timeline-ledge.js";
import { sharedTimelineModel } from "../../../packages/ui/src/components/workflow-timeline/timeline-cache.js";
import { STATION_PITCH } from "../../../packages/ui/src/components/workflow-timeline/timeline-geometry.js";
import { HOLE_1, HOLE_2, makeGraph, makeModel, makeRun, makeStation } from "./fixtures.js";

describe("framePath", () => {
  const box = { x0: 10, y0: 20, x1: 110, y1: 70 };

  it("一笔画完整矩形：半像素内收、默认圆角 8、从上缘 start 出发顺时针绕回", () => {
    expect(framePath(box)).toBe(
      "M18.5,20.5 H101.5 Q109.5,20.5 109.5,28.5 V61.5 Q109.5,69.5 101.5,69.5 H18.5 Q10.5,69.5 10.5,61.5 V28.5 Q10.5,20.5 18.5,20.5 H18.5",
    );
  });

  it("start 在上缘范围内任意取；越界时夹到圆角之后", () => {
    expect(framePath(box, 8).startsWith("M50,20.5")).toBe(false); // 无 start 时从左上角圆角后起笔
    expect(framePath({ ...box, start: 50 })).toContain("M50,20.5");
    expect(framePath({ ...box, start: 50 })).toContain("H50");
    expect(framePath({ ...box, start: 0 }).startsWith("M18.5,20.5")).toBe(true);
    expect(framePath({ ...box, start: 9999 })).toContain("M101.5,20.5");
  });

  it("半径夹到盒子短边的一半；0 与负半径是直角", () => {
    const tiny = framePath({ x0: 0, y0: 0, x1: 4, y1: 40 });
    // 半宽 (3.5-0.5)/2 = 1.5。
    expect(tiny).toContain("Q3.5,0.5 3.5,2");
    expect(framePath(box, 0)).toContain("Q109.5,20.5 109.5,20.5");
    expect(framePath(box, -3)).toContain("Q109.5,20.5 109.5,20.5");
    expect(framePath(box, 1000)).toContain("Q109.5,20.5 109.5,45");
  });
});

describe("fillMarksOf", () => {
  it("只给无阶段补全的站（filled 且不在有头补全名单里）打标，带不带 filledAt 照原样", () => {
    const stations = [
      makeStation({ hole: { siteId: HOLE_1, state: "filled", filledAt: 5 } }),
      makeStation({ hole: { siteId: HOLE_2, state: "filled" } }),
      makeStation({ hole: { siteId: HOLE_1, state: "open" } }),
      makeStation({ hole: { siteId: HOLE_1, state: "waiting" } }),
      makeStation(),
    ];
    // HOLE_1 已有头 → 两站都不打标；HOLE_2 无头 → 第 1 站打标且无 filledAt 键。
    expect(fillMarksOf(stations, [{ holeId: HOLE_1 }])).toEqual([{ holeId: HOLE_2, index: 1 }]);
    expect(fillMarksOf(stations, [])).toEqual([
      { holeId: HOLE_1, index: 0, filledAt: 5 },
      { holeId: HOLE_2, index: 1 },
    ]);
  });
});

describe("timelineFrames", () => {
  const layout = { pillsTop: 100, rowY: [50, 74] };
  const stations = [
    makeStation({ track: 0 }),
    makeStation({ track: 1 }),
    makeStation({ track: 0, hole: { siteId: HOLE_2, state: "filled", filledAt: 3 } }),
    makeStation({ track: 0 }),
  ];
  const heights = [0, 30, 20, 0];
  const framesOf = (over: object = {}) =>
    timelineFrames({
      fills: [{ holeId: HOLE_1, name: "review", from: 1, to: 1, filledAt: 7 }],
      stations,
      layout,
      columnHeight: (i) => heights[i] ?? 0,
      height: 10000,
      width: 10000,
      inset: 0,
      parents: {},
      ...over,
    });

  it("有头补全：框从首列左缘−8 到末列右缘+8，y0 在头行中线，y1 在最高药丸列之下 8", () => {
    const frames = framesOf();
    expect(frames[0]).toEqual({
      holeId: HOLE_1,
      filledAt: 7,
      box: {
        x0: STATION_PITCH - 8,
        x1: STATION_PITCH + 168 + 8,
        y0: 12,
        y1: 100 + 30 + 8,
        start: STATION_PITCH + 17,
      },
    });
  });

  it("区间内没有药丸时框底退回 pillsTop−4；多列时取最高的列", () => {
    const noPills = framesOf({ columnHeight: () => 0 });
    expect(noPills[0]?.box.y1).toBe(96);
    const multi = framesOf({ fills: [{ holeId: HOLE_1, from: 1, to: 2 }] });
    expect(multi[0]?.box.y1).toBe(100 + 30 + 8);
    expect(multi[0]?.box.x1).toBe(2 * STATION_PITCH + 168 + 8);
  });

  it("canvas 夹紧：出界的框被裁进画布", () => {
    const frames = framesOf({
      fills: [{ holeId: HOLE_1, from: 0, to: 3 }],
      width: 400,
      height: 120,
    });
    expect(frames[0]?.box.x0).toBe(0);
    expect(frames[0]?.box.x1).toBe(400);
    expect(frames[0]?.box.y1).toBe(120);
  });

  it("无头标记框追加在有头框之后：y0 按该站轨道行上移，filledAt 透传；没有 filledAt 时不设键", () => {
    const frames = framesOf();
    expect(frames).toHaveLength(2);
    expect(frames[1]).toEqual({
      holeId: HOLE_2,
      filledAt: 3,
      box: {
        x0: 2 * STATION_PITCH - 8,
        x1: 2 * STATION_PITCH + 168 + 8,
        y0: 50 - 12 - 4,
        y1: 100 + 20 + 8,
      },
    });
  });

  it("标记站轨道缺失时退回主线行", () => {
    const frames = framesOf({
      fills: [],
      stations: [makeStation({ track: 9, hole: { siteId: HOLE_2, state: "filled" } })],
      columnHeight: () => 0,
    });
    expect(frames[0]?.box.y0).toBe(50 - 12 - 4);
  });

  it("同起于一列的嵌套框每层向里收 4（左、右、下），不嵌套则不收", () => {
    const nested = framesOf({
      fills: [
        { holeId: HOLE_1, from: 1, to: 3 },
        { holeId: HOLE_2, from: 1, to: 2 },
      ],
      parents: { [HOLE_2]: HOLE_1 },
      stations: stations.map((s) => ({ ...s, hole: undefined })),
    });
    const inner = nested.find((f) => f.holeId === HOLE_2)!;
    const outer = nested.find((f) => f.holeId === HOLE_1)!;
    expect(inner.box.x0).toBe(outer.box.x0 + 4);
    expect(inner.box.y1).toBeLessThan(outer.box.y1);
    // 右缘各自按自己的末列算，内层每层再收 4。
    expect(inner.box.x1).toBe(2 * STATION_PITCH + 168 + 8 - 4);

    const flat = framesOf({
      fills: [
        { holeId: HOLE_1, from: 1, to: 3 },
        { holeId: HOLE_2, from: 1, to: 2 },
      ],
      parents: {},
      stations: stations.map((s) => ({ ...s, hole: undefined })),
    });
    expect(flat.find((f) => f.holeId === HOLE_2)?.box.x0).toBe(STATION_PITCH - 8);
  });

  it("legendGaps：宽度量不到（0）的行不挖，其余两侧各让 4px", () => {
    expect(legendGaps([])).toEqual([]);
    expect(
      legendGaps([
        { left: 100, width: 0 },
        { left: 50, width: 20 },
        { left: 200, width: 1 },
      ]),
    ).toEqual([
      { x: 46, width: 28 },
      { x: 196, width: 9 },
    ]);
  });
});

describe("ledgeWidth / ledgeLamps", () => {
  it("0 与负数没有边檐；1–3 枚按灯宽递增；超过 3 枚多出 +n 的宽", () => {
    expect(ledgeWidth(0)).toBe(0);
    expect(ledgeWidth(-2)).toBe(0);
    expect(ledgeWidth(1)).toBe(26);
    expect(ledgeWidth(2)).toBe(42);
    expect(ledgeWidth(3)).toBe(58);
    expect(ledgeWidth(4)).toBe(84);
    expect(ledgeWidth(30)).toBe(84);
  });

  it("ledgeLamps：左檐留靠内容的一端（尾部）、右檐留头部，超过 3 枚报 more", () => {
    expect(ledgeLamps([], "left")).toEqual({ shown: [], more: 0 });
    expect(ledgeLamps([1, 2], "right")).toEqual({ shown: [1, 2], more: 0 });
    expect(ledgeLamps([0, 1, 2, 3, 4, 5], "left")).toEqual({ shown: [3, 4, 5], more: 3 });
    expect(ledgeLamps([0, 1, 2, 3, 4, 5], "right")).toEqual({ shown: [0, 1, 2], more: 3 });
    const input = [7, 8, 9];
    expect(ledgeLamps(input, "left").shown).not.toBe(input);
  });
});

describe("foldStations", () => {
  it("视口没量到或没有站时返回 NO_FOLD 本身", () => {
    expect(foldStations(0, 0, 300)).toBe(NO_FOLD);
    expect(foldStations(5, 0, 0)).toBe(NO_FOLD);
    expect(foldStations(5, 0, -10)).toBe(NO_FOLD);
  });

  it("全部站都看得见时也是 NO_FOLD", () => {
    expect(foldStations(3, 0, 10000)).toBe(NO_FOLD);
  });

  it("从头看：右侧站灯进不了视口就折，边檐宽反过来再吃掉一站（不动点）", () => {
    const fold = foldStations(10, 0, 300);
    expect(fold.left).toEqual([]);
    expect(fold.right).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("滚到中间：两侧的站分别进左右檐", () => {
    const fold = foldStations(10, 384, 300);
    expect(fold.left).toEqual([0, 1, 2]);
    expect(fold.right).toEqual([3, 4, 5, 6, 7, 8, 9]);
  });

  it("keep（飞行中的目标站）两侧都不折", () => {
    const fold = foldStations(10, 384, 300, 2);
    expect(fold.left).toEqual([0, 1]);
    expect(fold.right).toContain(3);
    expect([...fold.left, ...fold.right]).not.toContain(2);
  });

  it("inset 把灯整体右移：同样的视口会多折一站", () => {
    expect(foldStations(2, 0, 250)).toBe(NO_FOLD);
    expect(foldStations(2, 0, 250, undefined, 100).right).toEqual([1]);
  });
});

describe("ledgeStubWidth", () => {
  it("没有折叠时宽度 0", () => {
    expect(ledgeStubWidth(NO_FOLD, "left", 0, 300)).toBe(0);
    expect(ledgeStubWidth(NO_FOLD, "right", 0, 300)).toBe(0);
  });

  it("左檐：从檐内缘到第一个可见站的灯前 6px；短于 6 不画，恰好 6 画", () => {
    const fold: TimelineFold = { left: [0, 1, 2], right: [] };
    // 内缘 = ledgeWidth(3)−8 = 50；下一站灯心 lampX(3) = 593。
    expect(ledgeStubWidth(fold, "left", 0, 300)).toBe(593 - 6 - 50);
    expect(ledgeStubWidth(fold, "left", 531, 300)).toBe(6);
    expect(ledgeStubWidth(fold, "left", 532, 300)).toBe(0);
    expect(ledgeStubWidth(fold, "left", 900, 300)).toBe(0);
  });

  it("右檐：从最后一个可见站的槽尾量到檐内缘（不横穿站头文字）", () => {
    const fold: TimelineFold = { left: [], right: [5, 6, 7] };
    // 第一个可见站是 4：槽尾 = stationX(4)+168 = 936。
    expect(ledgeStubWidth(fold, "right", 0, 1000)).toBe(1000 - 50 - 936);
    expect(ledgeStubWidth(fold, "right", 100, 1000)).toBe(1000 - 50 - (936 - 100));
    expect(ledgeStubWidth(fold, "right", 0, 940)).toBe(0);
  });

  it("小数宽度先判短（<6 不画），够长时四舍五入", () => {
    const fold: TimelineFold = { left: [0, 1, 2], right: [] };
    expect(ledgeStubWidth(fold, "left", 530.6, 300)).toBe(6);
    expect(ledgeStubWidth(fold, "left", 531.4, 300)).toBe(0);
  });
});

describe("timelineMaskStyle", () => {
  it("两侧都不溢出时没有遮罩", () => {
    expect(timelineMaskStyle(NO_FOLD, 100, { left: false, right: false })).toBeUndefined();
    expect(
      timelineMaskStyle({ left: [0], right: [1] }, 100, { left: false, right: false }),
    ).toBeUndefined();
  });

  it("只有左溢出、无檐：边缘起 40px 渐隐，两带同式但位置切开", () => {
    const style = timelineMaskStyle(NO_FOLD, 100, { left: true, right: false })!;
    const edge = "linear-gradient(90deg, transparent 0px, #000 40px, #000 100%)";
    expect(style.maskImage).toBe(`${edge}, ${edge}`);
    expect(style.maskSize).toBe("100% 100px, 100% calc(100% - 100px)");
    expect(style.maskPosition).toBe("0 0, 0 100px");
    expect(style.maskRepeat).toBe("no-repeat, no-repeat");
    expect(style.WebkitMaskImage).toBe(style.maskImage);
    expect(style.WebkitMaskSize).toBe(style.maskSize);
  });

  it("只有右溢出时渐隐在右侧", () => {
    const style = timelineMaskStyle(NO_FOLD, 80, { left: false, right: true })!;
    expect(style.maskImage).toContain("#000 calc(100% - 40px), transparent 100%");
    expect(style.maskImage).not.toContain("transparent 0px");
  });

  it("有檐的一侧：轨道带在檐下全透再渐隐；药丸带仍只在边缘渐隐", () => {
    const fold: TimelineFold = { left: [0, 1], right: [5] };
    const style = timelineMaskStyle(fold, 120, { left: true, right: true })!;
    // 左檐宽 42：轨道带 transparent 起点 42+8=50，渐满 90。
    expect(style.maskImage).toContain("transparent 50px, #000 90px");
    // 右檐宽 26：透明区从 calc(100% − 34px) 起。
    expect(style.maskImage).toContain("transparent calc(100% - 34px)");
    expect(style.maskImage).toContain("#000 calc(100% - 74px)");
    // 第二层（药丸带）是边缘式。
    expect(style.maskImage).toContain("transparent 0px, #000 40px");
  });
});

describe("scrollbarThumb", () => {
  it("没有溢出或没量到时没有拇指", () => {
    expect(scrollbarThumb(0, 0, 100)).toBeUndefined();
    expect(scrollbarThumb(0, 200, 200)).toBeUndefined();
    expect(scrollbarThumb(0, 200, 100)).toBeUndefined();
  });

  it("长度 = 视口²/内容，位置按滚动比例；两端夹紧", () => {
    expect(scrollbarThumb(0, 200, 1000)).toEqual({ left: 0, width: 40 });
    expect(scrollbarThumb(400, 200, 1000)).toEqual({ left: 80, width: 40 });
    expect(scrollbarThumb(800, 200, 1000)).toEqual({ left: 160, width: 40 });
    expect(scrollbarThumb(99999, 200, 1000)).toEqual({ left: 160, width: 40 });
    expect(scrollbarThumb(-50, 200, 1000)).toEqual({ left: 0, width: 40 });
  });

  it("拇指不短于 24；结果四舍五入到像素", () => {
    expect(scrollbarThumb(0, 100, 10000)?.width).toBe(24);
    // 宽 200/300：width=133.33→133；scroll 25/100 → left=(200−133.33)×0.25=16.67→17。
    expect(scrollbarThumb(25, 200, 300)).toEqual({ left: 17, width: 133 });
  });
});

describe("flightAfterScroll / stationCameraLeft / railKey", () => {
  it("飞行中：落地（±1px）结束，位置不变时原样返回同一对象", () => {
    const flight = { index: 3, target: 500, from: 100 };
    expect(flightAfterScroll(undefined, 200)).toBeUndefined();
    expect(flightAfterScroll(flight, 500)).toBeUndefined();
    expect(flightAfterScroll(flight, 501)).toBeUndefined();
    expect(flightAfterScroll(flight, 100)).toBe(flight);
  });

  it("飞行中：单调靠近目标时更新 from；用户反向接手（比起点更远）即结束", () => {
    const flight = { index: 3, target: 500, from: 100 };
    expect(flightAfterScroll(flight, 300)).toEqual({ index: 3, target: 500, from: 300 });
    expect(flightAfterScroll(flight, 50)).toBeUndefined();
    const backward = { index: 1, target: 500, from: 900 };
    expect(flightAfterScroll(backward, 850)).toEqual({ index: 1, target: 500, from: 850 });
    expect(flightAfterScroll(backward, 950)).toBeUndefined();
    // 起点 ±1 容差内的回弹不算接手。
    expect(flightAfterScroll(flight, 99)).toEqual({ index: 3, target: 500, from: 99 });
  });

  it("stationCameraLeft 把站滚到视口中央，左端不越 0", () => {
    expect(stationCameraLeft(0, 500)).toBe(0);
    expect(stationCameraLeft(5, 500)).toBe(5 * STATION_PITCH - (500 - 168) / 2);
    expect(stationCameraLeft(5, 500, 12)).toBe(5 * STATION_PITCH + 12 - (500 - 168) / 2);
    expect(stationCameraLeft(2, 100)).toBe(2 * STATION_PITCH - (100 - 168) / 2);
  });

  it("railKey 按站对查表：同一起点不同落点是不同的段", () => {
    expect(railKey(2, 5)).toBe("2>5");
    expect(railKey(2, 5)).not.toBe(railKey(2, 6));
    expect(railKey(5, 2)).not.toBe(railKey(2, 5));
  });
});

describe("sharedTimelineModel（缓存）", () => {
  it("同一 (graph, run) 对象只建一次，返回同一引用", () => {
    const graph = makeGraph();
    const run = makeRun();
    const build = vi.fn(() => ({ marker: true }));
    const first = sharedTimelineModel(graph, run, build);
    const second = sharedTimelineModel(graph, run, build);
    expect(second).toBe(first);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("换 run 对象或换 graph 对象都重建（浅重建的投影天然换新对象）", () => {
    const graph = makeGraph();
    const run = makeRun();
    let n = 0;
    const build = () => ({ n: (n += 1) });
    expect(sharedTimelineModel(graph, run, build)).not.toBe(
      sharedTimelineModel(graph, makeRun(), build),
    );
    expect(sharedTimelineModel(graph, run, build)).not.toBe(
      sharedTimelineModel(makeGraph(), run, build),
    );
  });

  it("无 run 的静态图用哨兵占位，同样只建一次", () => {
    const graph = makeGraph();
    const build = vi.fn(() => makeModel());
    expect(sharedTimelineModel(graph, undefined, build)).toBe(
      sharedTimelineModel(graph, undefined, build),
    );
    expect(build).toHaveBeenCalledTimes(1);
    // 与有 run 时是不同的条目。
    sharedTimelineModel(graph, makeRun(), build);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("模型为 undefined 时也不重复建（用 has 判存在）", () => {
    const graph = makeGraph();
    const build = vi.fn((): undefined => undefined);
    expect(sharedTimelineModel<undefined>(graph, undefined, build)).toBeUndefined();
    expect(sharedTimelineModel<undefined>(graph, undefined, build)).toBeUndefined();
    expect(build).toHaveBeenCalledTimes(1);
  });
});
