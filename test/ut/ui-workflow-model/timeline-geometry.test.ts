// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import {
  ARC_BASE,
  ARC_LANE,
  CAPTION_X,
  HEAD_ROW,
  MARK_X,
  PLATFORM_ROW,
  RAIL_ROW,
  STATION_PITCH,
  STATION_WIDTH,
  TAIL,
  arcEnds,
  arcTerminalOffsets,
  bandAt,
  bandForkX,
  bandMergeX,
  lampX,
  stationX,
  timelineLayout,
  timelineWidth,
} from "../../../packages/ui/src/components/workflow-timeline/timeline-geometry.js";
import type {
  TimelineArc,
  TimelineBand,
} from "../../../packages/ui/src/components/workflow-timeline/timeline-model.js";
import { makeStation } from "./fixtures.js";

const band = (over: Partial<TimelineBand> = {}): TimelineBand => ({
  from: 1,
  to: 3,
  tracks: [
    { stations: [1, 3], entry: "faint", exit: "faint" },
    { stations: [2], entry: "faint", exit: "faint" },
  ],
  ...over,
});

describe("横向坐标", () => {
  it("timelineWidth：零站为 0，站距与尾巴余量照公式", () => {
    expect(timelineWidth(0)).toBe(0);
    expect(timelineWidth(1)).toBe(STATION_WIDTH);
    expect(timelineWidth(3)).toBe(2 * STATION_PITCH + STATION_WIDTH);
    expect(timelineWidth(3, 10)).toBe(2 * STATION_PITCH + STATION_WIDTH + 10);
    expect(timelineWidth(3, 0, true)).toBe(2 * STATION_PITCH + STATION_WIDTH + 40);
    expect(timelineWidth(0, 10, true)).toBe(0);
  });

  it("stationX / lampX 按下标与 inset 平移", () => {
    expect(stationX(0)).toBe(0);
    expect(stationX(2, 5)).toBe(2 * STATION_PITCH + 5);
    expect(lampX(2, 5)).toBe(2 * STATION_PITCH + 5 + MARK_X);
    expect(lampX(0)).toBe(MARK_X);
  });

  it("bandForkX：带从站 0 起时落在 TAIL（忽略 inset），否则在首站左缘回退 16", () => {
    expect(bandForkX({ from: 0 }, 99)).toBe(TAIL);
    expect(bandForkX({ from: 3 })).toBe(stationX(3) - 16);
    expect(bandForkX({ from: 3 }, 12)).toBe(stationX(3, 12) - 16);
  });

  it("bandMergeX：无汇合站落在末站槽尾 +6，有汇合站在其左缘回退 10", () => {
    expect(bandMergeX({ to: 2 })).toBe(stationX(2) + STATION_WIDTH + 6);
    expect(bandMergeX({ join: 5, to: 2 }, 12)).toBe(stationX(5, 12) - 10);
  });

  it("bandAt 按闭区间找带，带外 undefined", () => {
    const bands = [band({ from: 2, to: 4 })];
    expect(bandAt(bands, 2)?.from).toBe(2);
    expect(bandAt(bands, 4)?.from).toBe(2);
    expect(bandAt(bands, 5)).toBeUndefined();
    expect(bandAt([], 0)).toBeUndefined();
  });
});

describe("arcEnds", () => {
  const bands = [band()];
  // 站 1、3 在轨道 0，站 2 在轨道 1，其余主线。
  const stations = [0, 0, 1, 0, 0].map((track) => ({ track }));

  it("带内同轨道、air 对齐时两端都是灯（inTrack）", () => {
    expect(arcEnds({ air: 0, from: 1, to: 3 }, bands, stations)).toEqual({
      fromBand: false,
      inTrack: true,
      toBand: false,
    });
  });

  it("带内同轨道但 air 不对齐时按带节点处理", () => {
    expect(arcEnds({ air: 1, from: 1, to: 3 }, bands, stations)).toEqual({
      fromBand: true,
      inTrack: false,
      toBand: true,
    });
  });

  it("同一带内不同轨道不是 inTrack，两端都重挂到带", () => {
    expect(arcEnds({ air: 0, from: 1, to: 2 }, bands, stations)).toEqual({
      fromBand: true,
      inTrack: false,
      toBand: true,
    });
  });

  it("出带弧只有起飞端挂带，入带弧只有落点端挂带；带外弧两端都不挂", () => {
    expect(arcEnds({ air: 0, from: 2, to: 4 }, bands, stations)).toEqual({
      fromBand: true,
      inTrack: false,
      toBand: false,
    });
    expect(arcEnds({ air: 0, from: 0, to: 2 }, bands, stations)).toEqual({
      fromBand: false,
      inTrack: false,
      toBand: true,
    });
    expect(arcEnds({ air: 0, from: 0, to: 4 }, bands, stations)).toEqual({
      fromBand: false,
      inTrack: false,
      toBand: false,
    });
  });

  it("带自环且轨道与 air 对齐时按 inTrack（挂灯而非带）", () => {
    expect(arcEnds({ air: 1, from: 2, to: 2 }, bands, stations).inTrack).toBe(true);
  });

  it("stations 缺项时轨道按 0 兜底", () => {
    expect(arcEnds({ air: 0, from: 1, to: 3 }, bands, [{ track: 0 }, { track: 9 }]).inTrack).toBe(
      false,
    );
    expect(arcEnds({ air: 0, from: 1, to: 3 }, bands, []).inTrack).toBe(true);
  });
});

describe("arcTerminalOffsets", () => {
  const plain = (n: number) => Array.from({ length: n }, () => ({ track: 0 }));

  it("孤立弧端的偏移恒为 0（单端站不偏移）", () => {
    const result = arcTerminalOffsets([{ air: 0, from: 0, lane: 0, to: 2 }], [], plain(3));
    expect(result).toEqual({ landing: [0], takeoff: [0] });
    expect(arcTerminalOffsets([], [], [])).toEqual({ landing: [], takeoff: [] });
  });

  it("同一站一进一出：朝左的端点在左半、朝右的在右半，以灯心为中", () => {
    const result = arcTerminalOffsets(
      [
        { air: 0, from: 0, lane: 0, to: 2 },
        { air: 0, from: 2, lane: 1, to: 4 },
      ],
      [],
      plain(5),
    );
    expect(result.landing[0]).toBe(-5);
    expect(result.takeoff[1]).toBe(5);
  });

  it("同侧多个端点：左侧低道在最外、右侧低道在最外（大 L 包小 L）", () => {
    // 站 3 上：两条入弧（lane 0/1，远端在左）、两条出弧（lane 0/1，远端在右）。
    const result = arcTerminalOffsets(
      [
        { air: 0, from: 0, lane: 0, to: 3 },
        { air: 0, from: 1, lane: 1, to: 3 },
        { air: 0, from: 3, lane: 0, to: 5 },
        { air: 0, from: 3, lane: 1, to: 6 },
      ],
      [],
      plain(7),
    );
    expect(result.landing).toEqual([-15, -5, 0, 0]);
    expect(result.takeoff).toEqual([0, 0, 15, 5]);
  });

  it("带的分叉/汇合端不占槽：出带起飞与入带落地恒为 0", () => {
    const bands = [band()];
    const stations = [0, 0, 1, 0, 0].map((track) => ({ track }));
    const result = arcTerminalOffsets(
      [
        { air: 0, from: 2, lane: 0, to: 4 },
        { air: 0, from: 0, lane: 0, to: 1 },
      ],
      bands,
      stations,
    );
    expect(result.takeoff[0]).toBe(0);
    expect(result.landing[1]).toBe(0);
  });

  it("带内同轨道弧两端都占灯槽，方向按远端左右定", () => {
    const bands = [
      band({
        from: 1,
        to: 4,
        tracks: [
          { stations: [1], entry: "faint", exit: "faint" },
          { stations: [2, 4], entry: "faint", exit: "faint" },
        ],
      }),
    ];
    const stations = [0, 0, 1, 0, 1].map((track) => ({ track }));
    const result = arcTerminalOffsets(
      [
        { air: 1, from: 2, lane: 0, to: 4 },
        { air: 1, from: 4, lane: 1, to: 2 },
      ],
      bands,
      stations,
    );
    // 站 2：出弧向右（lane 0）在右半 +5，入弧远端在右（lane 1）在右半靠内 −5；
    // 站 4 对称：入弧远端在左 −5，出弧向左 +5... 断言落在灯槽上而非灯心。
    expect(result.takeoff[0]).toBe(5);
    expect(result.landing[1]).toBe(-5);
    expect(result.landing[0]).toBe(-5);
    expect(result.takeoff[1]).toBe(5);
  });
});

describe("timelineLayout", () => {
  const arc = (over: Partial<TimelineArc> = {}): TimelineArc => ({
    air: 0,
    from: 0,
    ink: "faint",
    lane: 0,
    to: 2,
    ...over,
  });

  it("无带无弧：退化到旧样式——弧空气 6、主线行、药丸顶", () => {
    const layout = timelineLayout([], []);
    const air = 6;
    expect(layout).toEqual({
      banded: false,
      capY: air + RAIL_ROW / 2,
      inset: 0,
      pillsTop: air + RAIL_ROW + 8,
      rowY: [air + RAIL_ROW / 2],
    });
  });

  it("有头时整套行下移 HEAD_ROW", () => {
    const plain = timelineLayout([], []);
    const headed = timelineLayout([], [], true);
    expect(headed.rowY[0]).toBe(plain.rowY[0]! + HEAD_ROW);
    expect(headed.pillsTop).toBe(plain.pillsTop + HEAD_ROW);
    expect(headed.capY).toBe(plain.capY + HEAD_ROW);
  });

  it("弧道数按最高车道算：每多一道高 ARC_LANE", () => {
    const one = timelineLayout([arc()], []);
    const airOne = 8 + ARC_BASE - RAIL_ROW / 2;
    expect(one.rowY[0]).toBe(airOne + RAIL_ROW / 2);
    const two = timelineLayout([arc(), arc({ lane: 1, from: 1, to: 3 })], []);
    expect(two.rowY[0]).toBe(one.rowY[0]! + ARC_LANE);
  });

  it("有带两轨道：顶层轨道在最上，主线压底，站台行在主线之下", () => {
    const layout = timelineLayout([], [band()]);
    // t=1：空气 6（最高层呼吸）→ rowY 18；t=0：空气 0 → rowY 42；capY = 54+12。
    expect(layout.rowY).toEqual([42, 18]);
    expect(layout.capY).toBe(54 + PLATFORM_ROW / 2);
    expect(layout.pillsTop).toBe(54 + PLATFORM_ROW + 8);
    expect(layout.banded).toBe(true);
    expect(layout.inset).toBe(0);
  });

  it("带从站 0 起时轨道整体右移 CAPTION_X", () => {
    expect(timelineLayout([], [band({ from: 0 })]).inset).toBe(CAPTION_X);
    expect(timelineLayout([], [band({ from: 1 })]).inset).toBe(0);
  });

  it("只有高层轨道有弧时高度只加在那一层；多带取最大轨道数", () => {
    const layout = timelineLayout([arc({ air: 1 })], [band()]);
    // t=1 空气 22 → rowY 34；t=0 空气 0 → rowY 46+12=58。
    expect(layout.rowY).toEqual([58, 34]);
    const three = timelineLayout(
      [],
      [
        band({
          tracks: [
            { stations: [1], entry: "faint", exit: "faint" },
            { stations: [2], entry: "faint", exit: "faint" },
            { stations: [3], entry: "faint", exit: "faint" },
          ],
        }),
      ],
    );
    expect(three.rowY).toEqual([66, 42, 18]);
    expect(three.capY).toBe(78 + PLATFORM_ROW / 2);
  });

  it("stations 参数不参与排布（仅轨道数与弧决定行高）", () => {
    // makeStation 只为类型完整性占位：layout 不读站。
    expect(makeStation().track).toBe(0);
    expect(timelineLayout([arc({ air: 3 })], [])).toEqual(timelineLayout([], []));
  });
});
