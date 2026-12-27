import { expect, it } from "bun:test";
import { recentReleases } from "../../../packages/ui/src/aireq/projects/recentReleases.js";
import {
  openReleaseStays,
  releaseIRTitle,
} from "../../../packages/ui/src/aireq/projects/releaseOverviewData.js";
import { makeRequirement } from "./helpers.js";

const release = (id: string, projectId = "lander") => ({
  id,
  projectId,
  title: id,
  createdAt: "2020-01-01",
  requirementCount: 2,
  completedRequirementCount: 1,
  confirmedRequirementCount: 0,
});
const ir = (releaseId: string, createdAt: string, projectId = "lander") => ({
  releaseId,
  createdAt,
  projectId,
});

it("orders this project's recent releases by latest IR and retains their complete counts", () => {
  const result = recentReleases(
    [
      release("edge"),
      release("recent"),
      release("dated"),
      release("empty"),
      release("invalid"),
      release("future"),
      release("recent", "sailor"),
    ],
    [
      ir("recent", "2026/7/3 10:50:56"),
      ir("recent", "2024-01-01"),
      ir("edge", "2025-11-26 00:00:00"),
      ir("edge", "invalid"),
      ir("dated", "2025-11-25 23:59:59"),
      ir("invalid", "garbage"),
      ir("future", "2026-11-27"),
      ir("dated", "2026-11-20", "sailor"),
      ir("", "2026-11-25"),
    ],
    "lander",
    Date.parse("2026-11-26T09:00:00+08:00"),
  );
  expect(result).toEqual([
    { ...release("recent"), updatedAt: Date.parse("2026-07-03T10:50:56+08:00") },
    { ...release("edge"), updatedAt: Date.parse("2025-11-26T00:00:00+08:00") },
  ]);
});

it("includes February 28 on a leap-day anniversary in the Beijing calendar", () => {
  const releases = [release("included"), release("before")];
  const result = recentReleases(
    releases,
    [ir("included", "2023-02-27T16:00:00Z"), ir("before", "2023-02-27T15:59:59Z")],
    "lander",
    Date.parse("2024-02-28T16:01:00Z"),
  );
  expect(result.map(({ id }) => id)).toEqual(["included"]);
});

it("includes IRs created exactly now, breaks ties by release id and excludes the next millisecond", () => {
  const stamp = "2026-06-01T00:00:00.000Z";
  const result = recentReleases(
    [release("zeta"), release("alpha"), release("mid"), release("future")],
    [
      ir("zeta", stamp),
      ir("alpha", stamp),
      ir("mid", "2026-05-01"),
      ir("mid", stamp),
      ir("mid", "2026-01-01"),
      ir("future", "2026-06-01T00:00:00.001Z"),
    ],
    "lander",
    Date.parse(stamp),
  );
  expect(result.map((r) => r.id)).toEqual(["alpha", "mid", "zeta"]);
  expect(result[0]?.updatedAt).toBe(Date.parse(stamp));
});

it("returns empty when there are no releases or no requirements", () => {
  const now = Date.parse("2026-06-15T12:00:00+08:00");
  expect(recentReleases([], [ir("x", "2026-06-01")], "lander", now)).toEqual([]);
  expect(recentReleases([release("x")], [], "lander", now)).toEqual([]);
});

const now = Date.parse("2026-11-26T00:00:00Z");
const day = 86_400_000;
const open = (age: number, id = String(age)) =>
  makeRequirement({ id, process: "初始", createdAt: new Date(now - age).toISOString() });

it("bands open IRs by whole days, excluding completed IRs and ranking unknown starts last", () => {
  const ages = [30 * day, 91 * day, 90 * day, 91 * day - 1, 30 * day - 1, 400 * day, 29 * day, 0];
  const stays = openReleaseStays(
    [
      { ...open(120 * day, "0-missing"), process: "测试" },
      ...ages.map((age) => open(age)),
      { ...open(150 * day), process: "完成" },
    ],
    now,
  );
  expect(stays.map(({ elapsed, band }) => [elapsed, band])).toEqual([
    [400 * day, "over-90"],
    [91 * day, "over-90"],
    [91 * day - 1, "30-90"],
    [90 * day, "30-90"],
    [30 * day, "30-90"],
    [30 * day - 1, undefined],
    [29 * day, undefined],
    [0, undefined],
    [undefined, undefined],
  ]);
});

it("ranks by time in the current stage, not IR age, breaking ties by id", () => {
  const stays = openReleaseStays(
    [
      open(10 * day, "b"),
      open(10 * day, "a"),
      {
        ...open(120 * day, "analysis"),
        process: "分析",
        cloudFields: { turnAnalysisTime: "2026-11-24T00:00:00Z" },
      },
      { ...open(150 * day, "no-start"), process: "分析" },
    ],
    now,
  );
  expect(stays.map(({ ir, elapsed }) => [ir.id, elapsed])).toEqual([
    ["a", 10 * day],
    ["b", 10 * day],
    ["analysis", 2 * day],
    ["no-start", undefined],
  ]);
});

it("removes only the selected release prefix at the start of an overview title", () => {
  const name = "2026release4";
  expect(releaseIRTitle(name + " · 归档", name)).toBe("归档");
  for (const title of [
    "2026release40 · 归档",
    "2026release3 · 归档",
    "检查 " + name + " · 归档",
    name + "：归档",
  ]) {
    expect(releaseIRTitle(title, name)).toBe(title);
  }
});

it("does not strip a second prefix or treat an empty release name as a prefix", () => {
  expect(releaseIRTitle(" · 标题", "")).toBe(" · 标题");
  expect(releaseIRTitle("R · R · 子标题", "R")).toBe("R · 子标题");
  expect(releaseIRTitle("R ·", "R")).toBe("");
  expect(releaseIRTitle("", "R")).toBe("");
});
