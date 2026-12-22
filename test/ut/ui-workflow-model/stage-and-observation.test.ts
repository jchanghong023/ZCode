// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import {
  isCurrentPhase,
  phaseStreamIndexes,
  stageStatuses,
  stationStatus,
  streamInk,
} from "../../../packages/ui/src/components/workflow-timeline/stage-lamps.js";
import {
  observePhase,
  phaseEntryFor,
  siteIdsOf,
  stationUnlisted,
} from "../../../packages/ui/src/components/workflow-timeline/station-observation.js";
import type { PhaseBinder } from "../../../packages/ui/src/components/workflow-graph/instance-phases.js";
import type { StepRunStatus } from "../../../packages/ui/src/components/workflow-graph/types.js";
import type { WorkflowRunState } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { makeActor, makeNode, makeRun, makeStep } from "./fixtures.js";

const runOf = (status: "pending" | "running" | "completed" | "errored" | "stopped", over = {}) =>
  makeRun({ status, ...over });

describe("isCurrentPhase", () => {
  it("精确匹配才成立；任一侧缺席不成立", () => {
    const run = runOf("running", { currentPhase: "build" });
    expect(isCurrentPhase(run, "build")).toBe(true);
    expect(isCurrentPhase(run, "plan")).toBe(false);
    expect(isCurrentPhase(run, undefined)).toBe(false);
    expect(isCurrentPhase(undefined, "build")).toBe(false);
    expect(isCurrentPhase(runOf("running"), "build")).toBe(false);
  });

  it("display 名恰好顶到 128 上界时才按前缀关联", () => {
    const long = "a".repeat(128);
    const run = runOf("running", { currentPhase: `${long}-修复` });
    expect(isCurrentPhase(run, long)).toBe(true);
    const short = "a".repeat(127);
    expect(isCurrentPhase(runOf("running", { currentPhase: `${short}b` }), short)).toBe(false);
  });
});

describe("stationStatus", () => {
  it("没有 run 时恒 undefined（静态图没有灯的话）", () => {
    expect(stationStatus(undefined, "running", true, true)).toBeUndefined();
    expect(stationStatus(undefined, undefined, false, false)).toBeUndefined();
  });

  it("节点 running/failed 是硬事实，优先于当前/进入结论", () => {
    const live = runOf("running");
    expect(stationStatus(live, "running", false, false)).toBe("running");
    expect(stationStatus(live, "failed", true, true)).toBe("failed");
    const done = runOf("completed");
    expect(stationStatus(done, "failed", true, false)).toBe("failed");
    expect(stationStatus(done, "running", false, true)).toBe("running");
  });

  it("当前站：run 活着算 running；completed 算 done；其余终态算 failed", () => {
    expect(stationStatus(runOf("running"), "done", true, false)).toBe("running");
    expect(stationStatus(runOf("pending"), undefined, true, false)).toBe("running");
    expect(stationStatus(runOf("completed"), undefined, true, false)).toBe("done");
    expect(stationStatus(runOf("completed"), "pending", true, false)).toBe("done");
    expect(stationStatus(runOf("errored"), undefined, true, false)).toBe("failed");
    expect(stationStatus(runOf("stopped"), "pending", true, true)).toBe("failed");
  });

  it("非当前站：节点状态原样；无节点时进入过 done、未进入 pending", () => {
    const live = runOf("running");
    expect(stationStatus(live, "done", false, false)).toBe("done");
    expect(stationStatus(live, "pending", false, true)).toBe("pending");
    expect(stationStatus(live, undefined, false, true)).toBe("done");
    expect(stationStatus(live, undefined, false, false)).toBe("pending");
    expect(stationStatus(runOf("completed"), undefined, false, false)).toBe("pending");
  });
});

interface StageInput {
  run: WorkflowRunState | undefined;
  nodeStatuses: (StepRunStatus | undefined)[];
  entered: boolean[];
  hasMembers: boolean[];
  alongside: number[][];
  streams: { from: number; to: number }[];
  sequential: (StepRunStatus | undefined)[];
}

function stageInput(over: Partial<StageInput> & Pick<StageInput, "run">): StageInput {
  return {
    nodeStatuses: [],
    entered: [],
    hasMembers: [],
    alongside: [],
    streams: [],
    sequential: [],
    ...over,
  };
}

describe("stageStatuses", () => {
  it("没有 run 时原样（拷贝）返回顺序规则的结果", () => {
    const sequential = ["done", undefined, "running"] as const;
    const result = stageStatuses(
      stageInput({
        run: undefined,
        nodeStatuses: ["done", undefined, "running"],
        entered: [true, false, true],
        hasMembers: [true, true, true],
        alongside: [[1], [0], []],
        sequential: [...sequential],
      }),
    );
    expect(result).toEqual([...sequential]);
    expect(result).not.toBe(sequential);
  });

  it("非 stage 站照抄顺序灯；只有标记没有成员的并行站也不是 stage", () => {
    const result = stageStatuses(
      stageInput({
        run: runOf("running"),
        nodeStatuses: [undefined, undefined],
        entered: [true, true],
        hasMembers: [false, true],
        alongside: [[1], [0]],
        sequential: ["done", "done"],
      }),
    );
    // 站 0 无成员 → sequential done；站 1 无节点且 run 活着 → pending。
    expect(result).toEqual(["done", "pending"]);
  });

  it("stage 无节点 + 有流：完成且进入过 done，未进入 pending，失败终态 pending", () => {
    const withStream = (run: WorkflowRunState, entered0: boolean) =>
      stageStatuses(
        stageInput({
          run,
          nodeStatuses: [undefined, "done"],
          entered: [entered0, true],
          hasMembers: [true, true],
          alongside: [[], []],
          streams: [{ from: 1, to: 0 }],
          sequential: ["done", "done"],
        }),
      );
    expect(withStream(runOf("running"), true)[0]).toBe("pending");
    expect(withStream(runOf("completed"), true)[0]).toBe("done");
    expect(withStream(runOf("completed"), false)[0]).toBe("pending");
    expect(withStream(runOf("errored"), true)[0]).toBe("pending");
  });

  it("喂给站还开着时，本站的 done 仍是 running（还会有活进来）", () => {
    const result = stageStatuses(
      stageInput({
        run: runOf("running"),
        nodeStatuses: [undefined, "done"],
        entered: [true, true],
        hasMembers: [true, true],
        alongside: [[], []],
        streams: [{ from: 0, to: 1 }],
        sequential: ["done", "done"],
      }),
    );
    // 站 0 无节点 → pending → 开着；站 1 的 done 被拉回 running。
    expect(result).toEqual(["pending", "running"]);
  });

  it("喂给站已结束时下游 done 不被拉回", () => {
    const result = stageStatuses(
      stageInput({
        run: runOf("running"),
        nodeStatuses: ["done", "done"],
        entered: [true, true],
        hasMembers: [true, true],
        alongside: [[], []],
        streams: [{ from: 0, to: 1 }],
        sequential: ["done", "done"],
      }),
    );
    expect(result).toEqual(["done", "done"]);
  });

  it("开放性沿流不动点传播：逆序链也要传到", () => {
    // 流 2→1→0，节点只有站 2 没有（pending，开着）；站 1、站 0 的 done 应依次被拉回 running。
    const result = stageStatuses(
      stageInput({
        run: runOf("running"),
        nodeStatuses: ["done", "done", undefined],
        entered: [true, true, true],
        hasMembers: [true, true, true],
        alongside: [[], [], []],
        streams: [
          { from: 2, to: 1 },
          { from: 1, to: 0 },
        ],
        sequential: ["done", "done", "done"],
      }),
    );
    expect(result).toEqual(["running", "running", "pending"]);
  });

  it("流成环时不动点停住：互为喂给的 done 保持 done", () => {
    const result = stageStatuses(
      stageInput({
        run: runOf("running"),
        nodeStatuses: ["done", "done"],
        entered: [true, true],
        hasMembers: [true, true],
        alongside: [[], []],
        streams: [
          { from: 0, to: 1 },
          { from: 1, to: 0 },
        ],
        sequential: ["done", "done"],
      }),
    );
    expect(result).toEqual(["done", "done"]);
  });

  it("stage 的 failed/running 节点事实不被改写；run 结束后全部按节点走", () => {
    const liveResult = stageStatuses(
      stageInput({
        run: runOf("running"),
        nodeStatuses: [undefined, "failed", "running"],
        entered: [true, true, true],
        hasMembers: [true, true, true],
        alongside: [[1], [0, 2], [1]],
        streams: [],
        sequential: ["pending", "pending", "pending"],
      }),
    );
    expect(liveResult).toEqual(["pending", "failed", "running"]);

    const ended = stageStatuses(
      stageInput({
        run: runOf("completed"),
        nodeStatuses: [undefined, "done"],
        entered: [true, true],
        hasMembers: [true, true],
        alongside: [[], []],
        streams: [{ from: 0, to: 1 }],
        sequential: ["done", "done"],
      }),
    );
    // run 已结束：站 0 无节点但进入过 → done；站 1 done 不再被拉回。
    expect(ended).toEqual(["done", "done"]);
  });
});

describe("phaseStreamIndexes", () => {
  const index = new Map([
    ["a", 0],
    ["b", 1],
    ["c", 2],
  ]);

  it("undefined 与空都是空；两端都得列出、非自环、去重保序", () => {
    expect(phaseStreamIndexes(undefined, index)).toEqual([]);
    expect(phaseStreamIndexes([], index)).toEqual([]);
    expect(
      phaseStreamIndexes(
        [
          { from: "a", to: "b" },
          { from: "a", to: "b" },
          { from: "b", to: "a" },
          { from: "a", to: "a" },
          { from: "a", to: "missing" },
          { from: "missing", to: "c" },
          { from: "b", to: "c" },
        ],
        index,
      ),
    ).toEqual([
      { from: 0, to: 1 },
      { from: 1, to: 0 },
      { from: 1, to: 2 },
    ]);
  });
});

describe("streamInk", () => {
  it("两端都在跑 march；目标观察到过节点（fraction 在场，含 0）strong；否则 faint", () => {
    expect(streamInk({ status: "running" }, { status: "running" })).toBe("march");
    expect(streamInk({ status: "running" }, { status: "done" })).toBe("faint");
    expect(
      streamInk({ status: "done" }, { status: "running", fraction: { settled: 0, observed: 1 } }),
    ).toBe("strong");
    expect(streamInk({ status: undefined }, { status: "pending", fraction: 0 })).toBe("strong");
    expect(streamInk({ status: "done" }, { status: "done", fraction: undefined })).toBe("faint");
  });
});

const binderWhere = (
  accepted: (phaseId: string, phaseName: string | undefined) => boolean,
): PhaseBinder => ({
  has: accepted,
  phasesOf: () => new Set(),
});

describe("stationUnlisted", () => {
  it("没有 run 或没有 unlistedByPhase 时 undefined", () => {
    const binder = binderWhere(() => true);
    expect(stationUnlisted(undefined, binder, "p1")).toBeUndefined();
    expect(stationUnlisted(makeRun(), binder, "p1")).toBeUndefined();
  });

  it("按出生阶段戳把桶加到本站；可选子键缺席按 0（还没跑完的留在 pending）", () => {
    const run = makeRun({
      unlistedByPhase: [
        { phaseName: "plan", actors: 3, actorsSettled: 2, actorsFailed: 1, settled: 4 },
        { phaseName: "plan", actors: 1, settled: 0 },
        { phaseName: "build", actors: 9, actorsSettled: 9, settled: 9 },
        { actors: 5, settled: 1 },
      ],
    });
    const binder = binderWhere(
      (phaseId, phaseName) => phaseId === "p-plan" && phaseName === "plan",
    );
    expect(stationUnlisted(run, binder, "p-plan")).toEqual({
      actors: 4,
      settled: 2,
      failed: 1,
      nodesSettled: 4,
    });
    // 无戳桶只属于无名站：换 binder 后归位到无名站。
    const unnamed = binderWhere((_id, phaseName) => phaseName === undefined);
    expect(stationUnlisted(run, unnamed, "p-plan")).toEqual({
      actors: 5,
      settled: 0,
      failed: 0,
      nodesSettled: 1,
    });
  });

  it("全零时 undefined；只有节点已结算时也算数返回", () => {
    const binder = binderWhere(() => true);
    const zero = makeRun({ unlistedByPhase: [{ phaseName: "plan", actors: 0, settled: 0 }] });
    expect(stationUnlisted(zero, binder, "p1")).toBeUndefined();
    const nodesOnly = makeRun({ unlistedByPhase: [{ phaseName: "plan", actors: 0, settled: 2 }] });
    expect(stationUnlisted(nodesOnly, binder, "p1")).toEqual({
      actors: 0,
      settled: 0,
      failed: 0,
      nodesSettled: 2,
    });
  });
});

describe("phaseEntryFor", () => {
  it("精确匹配优先于 128 前缀匹配，即使前缀条目排在前面", () => {
    const long = "a".repeat(128);
    const run = makeRun({
      phases: [
        { name: `${long}-extra`, rounds: 1 },
        { name: long, rounds: 3 },
      ],
    });
    expect(phaseEntryFor(run, long)?.rounds).toBe(3);
  });

  it("没有精确时按 128 前缀兜底；短名不做前缀", () => {
    const long = "a".repeat(128);
    const run = makeRun({ phases: [{ name: `${long}-extra`, rounds: 2 }] });
    expect(phaseEntryFor(run, long)?.rounds).toBe(2);
    expect(phaseEntryFor(run, "a".repeat(127))).toBeUndefined();
  });

  it("run / 名字 / 进入记录缺席都 undefined", () => {
    expect(phaseEntryFor(undefined, "x")).toBeUndefined();
    expect(phaseEntryFor(makeRun(), "x")).toBeUndefined();
    expect(
      phaseEntryFor(makeRun({ phases: [{ name: "x", rounds: 1 }] }), undefined),
    ).toBeUndefined();
  });
});

describe("siteIdsOf", () => {
  it("取 source ?? id 并去重", () => {
    const ids = siteIdsOf([
      makeStep("s1"),
      makeStep("s1~copy", { source: "s1" }),
      makeStep("s2", { source: "s2-src" }),
    ]);
    expect([...ids].sort()).toEqual(["s1", "s2-src"]);
    expect(siteIdsOf([]).size).toBe(0);
  });
});

describe("observePhase", () => {
  const belongsAll = () => true;

  it("没有 run 时全零（即使给了进入记录与表外）", () => {
    expect(
      observePhase(undefined, new Set(["s1"]), { name: "plan", rounds: 4 }, belongsAll, {
        actors: 1,
        settled: 1,
        failed: 0,
        nodesSettled: 3,
      }),
    ).toEqual({ entered: false, observed: 0, rounds: 0, settled: 0, visited: false });
  });

  it("节点按站点 + 出生戳双筛；rounds 取最大 ordinal，settled 只数已结算相", () => {
    const run = makeRun({
      nodes: [
        makeNode("s1", 1, { phase: "settled", outcome: "ok", phaseName: "plan" }),
        makeNode("s1", 3, { phase: "executing", phaseName: "plan" }),
        makeNode("s1", 9, { phase: "settled", outcome: "ok", phaseName: "build" }),
        makeNode("other", 5, { phase: "settled", outcome: "ok", phaseName: "plan" }),
      ],
    });
    const result = observePhase(
      run,
      new Set(["s1"]),
      undefined,
      (n) => n.phaseName === "plan",
      undefined,
    );
    expect(result).toEqual({ entered: false, observed: 2, rounds: 3, settled: 1, visited: true });
  });

  it("表外已结算节点同时抬分子分母，不抬 visited/rounds", () => {
    const run = makeRun({ nodes: [] });
    const result = observePhase(run, new Set(["s1"]), undefined, belongsAll, {
      actors: 2,
      settled: 2,
      failed: 0,
      nodesSettled: 3,
    });
    expect(result).toEqual({ entered: false, observed: 3, rounds: 0, settled: 3, visited: false });
  });

  it("进入记录让 entered/visited 成立，rounds 取进入次数与节点 ordinal 之大", () => {
    const run = makeRun({ nodes: [makeNode("s1", 1, { phase: "settled", outcome: "ok" })] });
    const byEntry = observePhase(
      run,
      new Set(["s1"]),
      { name: "plan", rounds: 4 },
      belongsAll,
      undefined,
    );
    expect(byEntry).toMatchObject({ entered: true, visited: true, rounds: 4, observed: 1 });

    const entryOnly = observePhase(
      makeRun(),
      new Set(),
      { name: "plan", rounds: 2 },
      belongsAll,
      undefined,
    );
    expect(entryOnly).toEqual({ entered: true, observed: 0, rounds: 2, settled: 0, visited: true });
  });

  it("ordinal 为 0 的节点也算到过（visited），rounds 保持 0", () => {
    const run = makeRun({
      nodes: [makeNode("s1", 0, { phase: "queued" })],
      actors: [makeActor("a", 0)],
    });
    const result = observePhase(run, new Set(["s1"]), undefined, belongsAll, undefined);
    expect(result).toMatchObject({ visited: true, rounds: 0, observed: 1, settled: 0 });
  });
});
