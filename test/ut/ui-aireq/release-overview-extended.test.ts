import { describe, expect, it } from "bun:test";
import { recentReleases } from "../../../packages/ui/src/aireq/projects/recentReleases.js";
import {
  openReleaseStays,
  releaseIRTitle,
} from "../../../packages/ui/src/aireq/projects/releaseOverviewData.js";
import { makeRequirement } from "./helpers.js";

const release = (id: string, projectId = "p1") => ({
  id,
  projectId,
  title: id,
  createdAt: "2020-01-01",
  requirementCount: 3,
  completedRequirementCount: 1,
  confirmedRequirementCount: 2,
});
const ir = (
  releaseId: string,
  createdAt: string,
  projectId = "p1",
  id = `${releaseId}-${createdAt}`,
) => makeRequirement({ id, projectId, releaseId, createdAt });

describe("recentReleases cutoff and ordering", () => {
  const now = Date.parse("2026-06-15T12:00:00+08:00");

  it("includes exactly-twelve-months-ago and excludes one second before", () => {
    const result = recentReleases(
      [release("edge-in"), release("edge-out")],
      [ir("edge-in", "2025-06-15T00:00:00+08:00"), ir("edge-out", "2025-06-14T23:59:59+08:00")],
      "p1",
      now,
    );
    expect(result.map((r) => r.id)).toEqual(["edge-in"]);
  });

  it("breaks updatedAt ties by release id and uses latest IR per release", () => {
    const stamp = "2026-06-01T00:00:00+08:00";
    const result = recentReleases(
      [release("zeta"), release("alpha"), release("mid")],
      [
        ir("zeta", stamp),
        ir("alpha", stamp),
        ir("mid", "2026-05-01T00:00:00+08:00"),
        ir("mid", stamp),
        ir("mid", "2026-01-01T00:00:00+08:00"),
      ],
      "p1",
      now,
    );
    expect(result.map((r) => r.id)).toEqual(["alpha", "mid", "zeta"]);
    expect(result[0]?.updatedAt).toBe(Date.parse(stamp));
  });

  it("excludes future-only, invalid-date-only, other-project and unassigned releases", () => {
    const result = recentReleases(
      [release("future"), release("invalid"), release("other"), release("ok")],
      [
        ir("future", "2026-06-16T00:00:00+08:00"),
        ir("invalid", "garbage"),
        ir("other", "2026-06-01T00:00:00+08:00", "p2"),
        ir("", "2026-06-01T00:00:00+08:00"),
        ir("ok", "2026-06-01T00:00:00+08:00"),
      ],
      "p1",
      now,
    );
    expect(result.map((r) => r.id)).toEqual(["ok"]);
  });

  it("returns empty when there are no releases or no requirements", () => {
    expect(recentReleases([], [ir("x", "2026-06-01")], "p1", now)).toEqual([]);
    expect(recentReleases([release("x")], [], "p1", now)).toEqual([]);
  });
});

describe("openReleaseStays boundaries", () => {
  const now = Date.parse("2026-11-26T00:00:00Z");
  const day = 86_400_000;
  const open = (id: string, ageDays: number, process = "初始") =>
    makeRequirement({
      id,
      process,
      createdAt: new Date(now - ageDays * day).toISOString(),
    });

  it("orders ties by id and puts missing elapsed last regardless of age", () => {
    const stays = openReleaseStays(
      [
        open("b-id", 10),
        open("a-id", 10),
        makeRequirement({ id: "no-start", process: "分析", createdAt: "2020-01-01T00:00:00Z" }),
        makeRequirement({ id: "done", process: "完成", createdAt: "2020-01-01T00:00:00Z" }),
      ],
      now,
    );
    expect(stays.map((s) => s.ir.id)).toEqual(["a-id", "b-id", "no-start"]);
    expect(stays[2]).toMatchObject({ elapsed: undefined, band: undefined });
  });

  it("29/30/90/91 day band edges by whole days", () => {
    const at = (days: number) => openReleaseStays([open("x", days)], now)[0]?.band;
    expect(at(0)).toBeUndefined();
    expect(at(29)).toBeUndefined();
    expect(at(30)).toBe("30-90");
    expect(at(90)).toBe("30-90");
    expect(at(91)).toBe("over-90");
    expect(at(400)).toBe("over-90");
  });

  it("releaseIRTitle handles empty release title and repeated prefix", () => {
    expect(releaseIRTitle("标题", "")).toBe("标题");
    expect(releaseIRTitle("R · R · 子标题", "R")).toBe("R · 子标题");
    expect(releaseIRTitle("R ·", "R")).toBe("");
    expect(releaseIRTitle("", "R")).toBe("");
  });
});
