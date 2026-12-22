import { describe, expect, it } from "bun:test";
import {
  deriveSessionWorkflowActivity,
  deriveSessionWorkflowPhases,
  isSessionWorkflowRunLive,
} from "../../../packages/shared/src/zcode-protocol-v4/sessions-index-workflow-activity.js";
import {
  workflowArtifactSummary,
  countTaggedReport,
  upsertBoundedByArtifactId,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-artifacts.js";
import { makeActor, makeNode, makeRun, makeRunsState } from "./helpers.js";
import type { BackgroundWorkSummary } from "../../../packages/shared/src/zcode-protocol-v4/snapshot.js";
import type { WorkflowRunState } from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs.js";
import type { WorkflowRunArtifactSummary } from "../../../packages/shared/src/zcode-protocol-v4/workflow-artifacts.js";

const work = (over: Partial<BackgroundWorkSummary>): BackgroundWorkSummary =>
  ({
    workId: "run-1",
    kind: "workflow",
    title: "My Workflow",
    status: "running",
    startedAt: 100,
    ...over,
  }) as BackgroundWorkSummary;

describe("deriveSessionWorkflowPhases", () => {
  it("live run: current burns, entered done, untouched pending", () => {
    const run = makeRun({
      status: "running",
      phaseNames: ["Plan", "Build", "Ship"],
      phases: [
        { name: "Plan", rounds: 1 },
        { name: "Build", rounds: 1 },
      ],
      currentPhase: "Build",
    });
    expect(deriveSessionWorkflowPhases(run)).toEqual([
      { name: "Plan", status: "done" },
      { name: "Build", status: "running" },
      { name: "Ship", status: "pending" },
    ]);
  });

  it("a still-burning node lights its birth phase even after control moved on", () => {
    const run = makeRun({
      status: "running",
      phaseNames: ["Plan", "Build"],
      phases: [{ name: "Plan", rounds: 1 }],
      currentPhase: "Build",
      nodes: [
        makeNode({ phase: "executing", phaseName: "Plan" }),
        makeNode({ ordinal: 1, phase: "queued", phaseName: "Build" }),
      ],
    });
    expect(deriveSessionWorkflowPhases(run).map((p) => p.status)).toEqual(["running", "running"]);
  });

  it("dispatched/waiting nodes do not light a phase; terminal runs ignore burning", () => {
    const base = makeRun({
      status: "running",
      phaseNames: ["Plan"],
      currentPhase: "Plan",
      nodes: [makeNode({ phase: "dispatched", phaseName: "Plan" })],
    });
    // currentPhase itself is running regardless; use a non-current phase to isolate node effect.
    const other = { ...base, currentPhase: undefined, phases: [{ name: "Plan", rounds: 1 }] };
    expect(deriveSessionWorkflowPhases(other as WorkflowRunState)[0]!.status).toBe("done");
    const done = {
      ...other,
      status: "completed",
      nodes: [makeNode({ phase: "executing", phaseName: "Plan" })],
    };
    expect(deriveSessionWorkflowPhases(done as WorkflowRunState)[0]!.status).toBe("done");
  });

  it("terminal statuses: completed entered=done; errored current=failed; stopped current=pending", () => {
    const mk = (status: WorkflowRunState["status"]) =>
      makeRun({
        status,
        phaseNames: ["A", "B", "C"],
        phases: [{ name: "A", rounds: 1 }],
        currentPhase: "B",
      });
    expect(deriveSessionWorkflowPhases(mk("completed")).map((p) => p.status)).toEqual([
      "done",
      "done",
      "pending",
    ]);
    expect(deriveSessionWorkflowPhases(mk("errored")).map((p) => p.status)).toEqual([
      "done",
      "failed",
      "pending",
    ]);
    expect(deriveSessionWorkflowPhases(mk("stopped")).map((p) => p.status)).toEqual([
      "done",
      "pending",
      "pending",
    ]);
    expect(isSessionWorkflowRunLive("pending")).toBe(true);
    expect(isSessionWorkflowRunLive("running")).toBe(true);
    expect(isSessionWorkflowRunLive("completed")).toBe(false);
    expect(isSessionWorkflowRunLive("stopped")).toBe(false);
  });

  it("degenerate path: entered phases + current appended once; empty run yields []", () => {
    const run = makeRun({
      phases: [
        { name: "A", rounds: 1 },
        { name: "B", rounds: 2 },
      ],
      currentPhase: "B",
    });
    expect(deriveSessionWorkflowPhases(run).map((p) => p.name)).toEqual(["A", "B"]);
    const withNewCurrent = { ...run, currentPhase: "C" };
    expect(deriveSessionWorkflowPhases(withNewCurrent).map((p) => p.name)).toEqual(["A", "B", "C"]);
    expect(deriveSessionWorkflowPhases(makeRun())).toEqual([]);
    expect(deriveSessionWorkflowPhases(makeRun({ phaseNames: [] }))).toEqual([]);
  });

  it("alongside indexes are filtered to the emitted table; holes map waiting/open", () => {
    const run = makeRun({
      phaseNames: ["A", "B", "C"],
      phaseAlongside: [[1, 2, 2, 0, 99, -1], [], [0]],
      phaseHoles: [2],
      holes: [{ siteId: "hole#00000001", ordinal: 0, name: "B", state: "waiting" }],
      phases: [{ name: "A", rounds: 1 }],
      currentPhase: "A",
      status: "running",
    });
    const phases = deriveSessionWorkflowPhases(run);
    expect(phases[0]).toMatchObject({ alongside: [1, 2, 2] });
    expect(phases[1]).toMatchObject({ hole: "waiting" });
    expect(phases[2]).toMatchObject({ hole: "open", alongside: [0] });
  });

  it("prefix phase matching only kicks in at the 128-char bound", () => {
    const longStation = "s".repeat(128);
    const run = makeRun({
      phaseNames: [longStation, "Plan"],
      phases: [{ name: "Plan", rounds: 1 }],
      currentPhase: "Plan",
      nodes: [makeNode({ phase: "repairing", phaseName: `${longStation}-extra` })],
    });
    expect(deriveSessionWorkflowPhases(run)[0]!.status).toBe("running");
    const short = {
      ...run,
      phaseNames: ["Plan"],
      currentPhase: undefined,
      nodes: [makeNode({ phase: "nudged", phaseName: "Plan-fix" })],
    };
    expect(deriveSessionWorkflowPhases(short as WorkflowRunState)[0]!.status).toBe("done");
  });
});

describe("deriveSessionWorkflowActivity", () => {
  it("no runs -> undefined (key absent)", () => {
    expect(
      deriveSessionWorkflowActivity({ workflowRuns: undefined, backgroundWorks: [] }),
    ).toBeUndefined();
    expect(
      deriveSessionWorkflowActivity({ workflowRuns: makeRunsState([]), backgroundWorks: [] }),
    ).toBeUndefined();
  });

  it("orders live first (run order), then settled by endedAt desc then index desc; caps at 4", () => {
    const runs = [
      makeRun({ runId: "done-old", status: "completed" }),
      makeRun({ runId: "live-1", status: "running", toolCallId: "tc1" }),
      makeRun({ runId: "done-new", status: "errored" }),
      makeRun({ runId: "live-2", status: "pending" }),
      makeRun({ runId: "done-mid", status: "stopped" }),
      makeRun({ runId: "done-none", status: "completed" }),
    ];
    const activity = deriveSessionWorkflowActivity({
      workflowRuns: makeRunsState(runs),
      backgroundWorks: [
        work({ workId: "done-old", endedAt: 100 } as never),
        work({ workId: "done-new", endedAt: 300 } as never),
        work({ workId: "done-mid", endedAt: 200 } as never),
        work({ workId: "unrelated", kind: "bash" } as never),
      ],
    });
    expect(activity!.runs.map((r) => r.runId)).toEqual([
      "live-1",
      "live-2",
      "done-new",
      "done-mid",
    ]);
    expect(activity!.runs).toHaveLength(4);
  });

  it("summarize: trimmed work title, startedAt, agentsWorking, waitingHole only when live", () => {
    const run = makeRun({
      runId: "r1",
      status: "running",
      toolCallId: "launch-1",
      currentPhase: "Build",
      actors: [
        makeActor({ status: "running" }),
        makeActor({ ordinal: 1, status: "waiting" }),
        makeActor({ ordinal: 2, status: "running" }),
      ],
      holes: [{ siteId: "hole#00000001", ordinal: 0, name: "NeedPlan", state: "waiting" }],
    });
    const a = deriveSessionWorkflowActivity({
      workflowRuns: makeRunsState([run]),
      backgroundWorks: [work({ workId: "r1", title: "  Named  ", startedAt: 42 })],
    })!;
    expect(a.runs[0]).toMatchObject({
      runId: "r1",
      toolCallId: "launch-1",
      name: "Named",
      startedAt: 42,
      currentPhase: "Build",
      agentsWorking: 2,
      waitingHole: "NeedPlan",
    });
    const blankTitle = deriveSessionWorkflowActivity({
      workflowRuns: makeRunsState([run]),
      backgroundWorks: [work({ workId: "r1", title: "   " })],
    })!;
    expect(blankTitle.runs[0]!.name).toBeUndefined();
    const settled = deriveSessionWorkflowActivity({
      workflowRuns: makeRunsState([{ ...run, status: "completed" }]),
      backgroundWorks: [],
    })!;
    expect(settled.runs[0]!.waitingHole).toBeUndefined();
    expect(settled.runs[0]!.startedAt).toBeUndefined();
  });
});

describe("workflow artifact summaries (user-facing)", () => {
  it("accepts only known kinds with positive integer versions; truncates/clamps display fields", () => {
    expect(workflowArtifactSummary(null)).toBeUndefined();
    expect(workflowArtifactSummary([1])).toBeUndefined();
    expect(workflowArtifactSummary({ id: "", kind: "file", version: 1 })).toBeUndefined();
    expect(workflowArtifactSummary({ id: "a", kind: "hologram", version: 1 })).toBeUndefined();
    expect(workflowArtifactSummary({ id: "a", kind: "file", version: 0 })).toBeUndefined();
    expect(workflowArtifactSummary({ id: "a", kind: "file", version: 1.5 })).toBeUndefined();
    const summary = workflowArtifactSummary({
      id: "i".repeat(100),
      kind: "chart",
      version: 99,
      title: "t".repeat(200),
      contentType: "c".repeat(200),
      bytes: 12,
      primary: true,
      uri: "zcode-artifact://secret",
      spec: { secret: true },
    });
    expect(summary).toEqual({
      id: "i".repeat(64),
      kind: "chart",
      title: "t".repeat(120),
      version: 16,
      contentType: "c".repeat(128),
      bytes: 12,
      primary: true,
    });
    expect(
      workflowArtifactSummary({ id: "a", kind: "file", version: 1, bytes: -1, primary: false }),
    ).toEqual({
      id: "a",
      kind: "file",
      version: 1,
    });
  });

  it("upsert by artifact id preserves itemCount; bound rejects new ids", () => {
    const first = upsertBoundedByArtifactId(
      [],
      { id: "a", kind: "board", version: 1, itemCount: 7 },
      2,
    );
    expect(first.truncated).toBe(false);
    const republished = upsertBoundedByArtifactId(
      first.list,
      { id: "a", kind: "board", version: 2 },
      2,
    );
    expect(republished.list[0]).toEqual({ id: "a", kind: "board", version: 2, itemCount: 7 });
    const full = upsertBoundedByArtifactId(
      republished.list,
      { id: "b", kind: "file", version: 1 },
      2,
    );
    const atBound = upsertBoundedByArtifactId(full.list, { id: "c", kind: "file", version: 1 }, 2);
    expect(atBound.truncated).toBe(true);
    expect(atBound.list).toHaveLength(2);
  });

  it("countTaggedReport increments only listed ids; undefined list stays undefined", () => {
    const list: WorkflowRunArtifactSummary[] = [{ id: "a", kind: "board", version: 1 }];
    expect(countTaggedReport(list, "a")![0]!.itemCount).toBe(1);
    expect(countTaggedReport(countTaggedReport(list, "a"), "a")![0]!.itemCount).toBe(2);
    expect(countTaggedReport(list, "ghost")).toBeUndefined();
    expect(countTaggedReport(undefined, "a")).toBeUndefined();
    expect(list[0]!.itemCount).toBeUndefined(); // input untouched
  });
});
