// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import {
  pillStatusOf,
  rosterCounts,
  rosterMore,
  stationRoster,
  stationRosterOf,
} from "../../../packages/ui/src/components/workflow-timeline/roster-model.js";
import type { TimelinePill } from "../../../packages/ui/src/components/workflow-timeline/timeline-model.js";
import type { StepRunStatus } from "../../../packages/ui/src/components/workflow-graph/types.js";
import { makePill } from "./fixtures.js";

function pill(
  key: string,
  status: StepRunStatus | undefined,
  over: Partial<TimelinePill> = {},
): TimelinePill {
  return makePill({ key, status, ...over });
}

const seven = () => [
  pill("done1", "done"),
  pill("fail1", "failed"),
  pill("run1", "running"),
  pill("ask1", "pending", { asking: true }),
  pill("done2", "done"),
  pill("fail2", "failed"),
  pill("run2", "running"),
];

describe("pillStatusOf / rosterCounts", () => {
  it("静态药丸（status undefined）归一成 pending", () => {
    expect(pillStatusOf(pill("a", undefined))).toBe("pending");
    expect(pillStatusOf(pill("a", "done"))).toBe("done");
    expect(pillStatusOf(pill("a", "running"))).toBe("running");
  });

  it("按状态计数，空表全零", () => {
    expect(rosterCounts([])).toEqual({ done: 0, failed: 0, pending: 0, running: 0 });
    expect(
      rosterCounts([
        pill("a", "done"),
        pill("b", undefined),
        pill("c", "running"),
        pill("d", "failed"),
        pill("e", "done"),
      ]),
    ).toEqual({ done: 2, failed: 1, pending: 1, running: 1 });
  });
});

describe("stationRoster 阈值", () => {
  it("表内 + 表外 ≤ 6 不成名册，7 起成", () => {
    const six = Array.from({ length: 6 }, (_, i) => pill(`p${i}`, "done"));
    expect(stationRoster(six, { pins: 3 })).toBeUndefined();
    expect(stationRoster([...six, pill("p6", "done")], { pins: 3 })).toBeDefined();
    expect(stationRoster([], { pins: 3 })).toBeUndefined();
  });

  it("表外人数同样计入阈值：4 枚药丸 + 3 个表外就是名册", () => {
    const pills = Array.from({ length: 4 }, (_, i) => pill(`p${i}`, "done"));
    expect(
      stationRoster(pills, { pins: 2, unlisted: { actors: 2, settled: 0, failed: 0 } }),
    ).toBeUndefined();
    const roster = stationRoster(pills, {
      pins: 2,
      unlisted: { actors: 3, settled: 0, failed: 0 },
    });
    expect(roster?.total).toBe(7);
  });
});

describe("stationRoster 钉位序", () => {
  it("asking → running → failed → 参与者序，槽数封顶", () => {
    const roster = stationRoster(seven(), { pins: 3 })!;
    expect(roster.pinned.map((p) => p.key)).toEqual(["ask1", "run1", "run2"]);
    // 其余按参与者序（不是注意力序）。
    expect(roster.rest.map((p) => p.key)).toEqual(["done1", "fail1", "done2", "fail2"]);
  });

  it("没有 asking/running 时 failed 先钉，桶内保参与者序", () => {
    const pills = [
      pill("d1", "done"),
      pill("d2", "done"),
      pill("f1", "failed"),
      pill("d3", "done"),
      pill("f2", "failed"),
      pill("d4", "done"),
      pill("d5", "done"),
    ];
    const roster = stationRoster(pills, { pins: 3 })!;
    expect(roster.pinned.map((p) => p.key)).toEqual(["f1", "f2", "d1"]);
  });

  it("全 done 时按参与者序补满；pins 为 0 时一枚不钉", () => {
    const pills = Array.from({ length: 8 }, (_, i) => pill(`p${i}`, "done"));
    expect(stationRoster(pills, { pins: 3 })!.pinned.map((p) => p.key)).toEqual(["p0", "p1", "p2"]);
    const none = stationRoster(pills, { pins: 0 })!;
    expect(none.pinned).toEqual([]);
    expect(none.rest).toHaveLength(8);
  });

  it("pins 超过表内药丸数时钉住全部（不报错）", () => {
    const roster = stationRoster(seven(), { pins: 99 })!;
    expect(roster.pinned).toHaveLength(7);
    expect(roster.rest).toEqual([]);
  });

  it("同一枚药丸对象出现两次只钉一次，其两条都不进 rest", () => {
    const dup = pill("dup", "done");
    const pills = [
      dup,
      dup,
      pill("a", "done"),
      pill("b", "done"),
      pill("c", "done"),
      pill("d", "done"),
      pill("e", "done"),
    ];
    const roster = stationRoster(pills, { pins: 3 })!;
    expect(roster.pinned.map((p) => p.key)).toEqual(["dup", "a", "b"]);
    expect(roster.rest.map((p) => p.key)).toEqual(["c", "d", "e"]);
    expect(roster.total).toBe(7);
  });
});

describe("stationRoster 表外计数", () => {
  it("表外 settled 拆进 done/failed，未结算的留在 pending", () => {
    const pills = [pill("a", "done"), pill("b", "failed")];
    const roster = stationRoster(pills, {
      pins: 2,
      unlisted: { actors: 6, settled: 4, failed: 1 },
    })!;
    expect(roster.counts).toEqual({ done: 4, failed: 2, pending: 2, running: 0 });
    expect(roster.total).toBe(8);
    expect(roster.unlisted).toEqual({ actors: 6, settled: 4, failed: 1 });
  });

  it("表外全部未结算时只进 pending", () => {
    const roster = stationRoster([pill("a", "running")], {
      pins: 1,
      unlisted: { actors: 6, settled: 0, failed: 0 },
    })!;
    expect(roster.counts).toEqual({ done: 0, failed: 0, pending: 6, running: 1 });
  });

  it("没给 unlisted 时按零表外算", () => {
    const roster = stationRoster(seven(), { pins: 2 })!;
    expect(roster.unlisted).toEqual({ actors: 0, failed: 0, settled: 0 });
    expect(roster.counts).toEqual({ done: 2, failed: 2, pending: 1, running: 2 });
  });
});

describe("stationRosterOf", () => {
  it("从站的 unlisted 读表外（nodesSettled 不进名册数）", () => {
    const station = {
      pills: seven(),
      unlisted: { actors: 3, settled: 2, failed: 1, nodesSettled: 9 },
    };
    const roster = stationRosterOf(station, 3)!;
    expect(roster.unlisted).toEqual({ actors: 3, settled: 2, failed: 1 });
    expect(roster.total).toBe(10);
    expect(roster.counts.done).toBe(3);
    expect(roster.counts.failed).toBe(3);
    expect(roster.counts.pending).toBe(2);
  });

  it("站上没有 unlisted 时按零算", () => {
    const roster = stationRosterOf({ pills: seven(), unlisted: undefined }, 2)!;
    expect(roster.unlisted).toEqual({ actors: 0, failed: 0, settled: 0 });
    expect(roster.total).toBe(7);
  });
});

describe("rosterMore", () => {
  it("count 含表外；deck 按注意力序 failed→running→pending→done 稳定取前几", () => {
    const pills = [
      pill("d1", "done"),
      pill("p1", "pending"),
      pill("d2", "done"),
      pill("f1", "failed"),
      pill("r1", "running"),
      pill("p2", "pending"),
      pill("d3", "done"),
      pill("d4", "done"),
    ];
    const roster = stationRoster(pills, {
      pins: 0,
      unlisted: { actors: 4, settled: 1, failed: 0 },
    })!;
    const more = rosterMore(roster);
    expect(more.count).toBe(12);
    expect(more.deck.map((p) => p.key)).toEqual(["f1", "r1", "p1"]);
    expect(rosterMore(roster, 2).deck.map((p) => p.key)).toEqual(["f1", "r1"]);
    expect(rosterMore(roster, 0).deck).toEqual([]);
    expect(rosterMore(roster, 99).deck).toHaveLength(8);
  });

  it("failed 只数藏在这一行后面的：钉住的失败不算，表外失败算", () => {
    // pins=1 先钉住 asking；failed 全在 rest；表外另有 2 个失败。
    const pills = [
      pill("ask", "pending", { asking: true }),
      pill("f1", "failed"),
      pill("f2", "failed"),
      pill("d1", "done"),
      pill("d2", "done"),
      pill("d3", "done"),
      pill("d4", "done"),
    ];
    const roster = stationRoster(pills, {
      pins: 1,
      unlisted: { actors: 3, settled: 2, failed: 2 },
    })!;
    expect(rosterMore(roster).failed).toBe(4);
    expect(rosterMore(roster).count).toBe(9);
  });

  it("钉住的 failed 从行后计数里扣除", () => {
    const pills = [
      pill("f1", "failed"),
      pill("d1", "done"),
      pill("d2", "done"),
      pill("d3", "done"),
      pill("d4", "done"),
      pill("d5", "done"),
      pill("d6", "done"),
    ];
    const roster = stationRoster(pills, {
      pins: 2,
      unlisted: { actors: 2, settled: 1, failed: 1 },
    })!;
    // counts.failed = 表内 1 + 表外 1 = 2；钉住 f1 一枚 → 行后只剩表外那 1 个。
    expect(roster.pinned.map((p) => p.key)).toEqual(["f1", "d1"]);
    expect(rosterMore(roster).failed).toBe(1);
  });
});
