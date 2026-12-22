import { describe, expect, it } from "bun:test";
import {
  applyWorkflowRunRemoved,
  applyWorkflowRunUpdated,
  canonicalWorkflowRun,
  diffWorkflowRunsState,
  isCompleteWorkflowRunHeader,
  jsonValueEqual,
  mergeWorkflowRunUpdates,
  workflowRunEntryKey,
  workflowRunUnchanged,
  workflowRunUpdateWithinWireBounds,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-delta.js";
import {
  addToUnlistedBucket,
  withUnlistedBuckets,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-unlisted.js";
import {
  absorbRefusedActor,
  absorbRefusedSettledNode,
  admitsNewEntry,
  seatWorkflowNode,
  workflowRunTablesForNewLife,
  withRoomForActor,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-eviction.js";
import { withDerivedWorkflowActorStatuses } from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-actor-status.js";
import { actorsWithTranscriptSession } from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-actor-session.js";
import { WORKFLOW_RUNS_LIMITS } from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs.js";
import { makeActor, makeNode, makeRun, makeRunsState } from "./helpers.js";
import type { WorkflowRunsState } from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs.js";
import type { WorkflowRunUpdatedDelta } from "../../../packages/shared/src/zcode-protocol-v4/delta.js";

describe("jsonValueEqual / canonicalWorkflowRun", () => {
  it("ignores key order and undefined-valued keys, respects structure", () => {
    expect(jsonValueEqual({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 })).toBe(true);
    expect(jsonValueEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(jsonValueEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(jsonValueEqual([1, [2]], [1, [2]])).toBe(true);
    expect(jsonValueEqual([1, 2], [1])).toBe(false);
    expect(jsonValueEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(jsonValueEqual(null, {})).toBe(false);
    expect(jsonValueEqual("x", "x")).toBe(true);
    expect(jsonValueEqual({ a: null }, {})).toBe(false);
  });

  it("canonicalWorkflowRun reorders to schema order, drops undefined, keeps unknown keys at tail", () => {
    const run = makeRun({ status: "completed" }) as unknown as Record<string, unknown>;
    const scrambled: Record<string, unknown> = {
      nodes: run.nodes,
      lastEventSequence: run.lastEventSequence,
      extraKey: "kept",
      actors: run.actors,
      runId: run.runId,
      status: run.status,
      usage: run.usage,
      reports: undefined,
    };
    const canonical = canonicalWorkflowRun(scrambled as never) as unknown as Record<
      string,
      unknown
    >;
    expect(Object.keys(canonical).slice(0, 3)).toEqual(["runId", "status", "usage"]);
    expect(canonical.reports).toBeUndefined();
    expect("reports" in canonical).toBe(false);
    expect(canonical.extraKey).toBe("kept");
    expect(Object.keys(canonical).at(-1)).toBe("extraKey");
    expect(workflowRunUnchanged(makeRun(), makeRun())).toBe(true);
    expect(workflowRunUnchanged(makeRun(), makeRun({ status: "completed" }))).toBe(false);
  });

  it("entry key separates site/ordinal collisions", () => {
    expect(workflowRunEntryKey({ siteId: "a-1", ordinal: 2 })).not.toBe(
      workflowRunEntryKey({ siteId: "a", ordinal: 12 }),
    );
    expect(workflowRunEntryKey({ siteId: "a", ordinal: 1 })).toBe(
      workflowRunEntryKey({ siteId: "a", ordinal: 1 }),
    );
  });

  it("isCompleteWorkflowRunHeader requires the required header keys only", () => {
    expect(
      isCompleteWorkflowRunHeader({
        runId: "r",
        status: "running",
        usage: { spentTokens: 0, nodesUsed: 0 },
        lastEventSequence: 0,
      }),
    ).toBe(true);
    expect(isCompleteWorkflowRunHeader({ runId: "r" })).toBe(false);
    expect(isCompleteWorkflowRunHeader({})).toBe(false);
    expect(isCompleteWorkflowRunHeader(null)).toBe(false);
    expect(isCompleteWorkflowRunHeader("r")).toBe(false);
    expect(
      isCompleteWorkflowRunHeader({
        runId: undefined,
        status: "running",
        usage: {},
        lastEventSequence: 0,
      }),
    ).toBe(false);
  });
});

function roundtrip(prior: WorkflowRunsState | undefined, next: WorkflowRunsState) {
  const deltas = diffWorkflowRunsState(prior, next);
  let workflowRuns = prior;
  for (const delta of deltas) {
    if (delta.op === "workflowRun.updated")
      workflowRuns = applyWorkflowRunUpdated(workflowRuns, delta);
    else if (delta.op === "workflowRun.removed")
      workflowRuns = applyWorkflowRunRemoved(workflowRuns, delta);
    else if (delta.op === "state.updated") workflowRuns = delta.patch.workflowRuns as never;
  }
  return { deltas, workflowRuns };
}

describe("diff/apply roundtrip (byte-identical)", () => {
  it("birth: full header + entries, apply reproduces next exactly", () => {
    const next = makeRunsState([makeRun({ actors: [makeActor()], nodes: [makeNode()] })], {
      revision: 5,
    });
    const { deltas, workflowRuns } = roundtrip(undefined, next);
    expect(deltas).toHaveLength(1);
    expect(deltas[0]).toMatchObject({ op: "workflowRun.updated", runId: "run-1", revision: 5 });
    expect(JSON.stringify(workflowRuns)).toBe(JSON.stringify(next));
  });

  it("header change + entry update", () => {
    const prior = makeRunsState([
      makeRun({ actors: [makeActor({ status: "waiting" })], nodes: [makeNode()] }),
    ]);
    const next = makeRunsState(
      [
        makeRun({
          status: "completed",
          actors: [makeActor({ status: "completed" })],
          nodes: [makeNode({ phase: "settled", outcome: "ok" })],
        }),
      ],
      { revision: 2 },
    );
    const { deltas, workflowRuns } = roundtrip(prior, next);
    expect(deltas[0]).toMatchObject({ op: "workflowRun.updated", run: { status: "completed" } });
    expect(JSON.stringify(workflowRuns)).toBe(JSON.stringify(next));
  });

  it("entry removal and cleared optional keys", () => {
    const prior = makeRunsState([
      makeRun({
        reports: [{ siteId: "s1", ordinal: 0, preview: "p" }],
        actors: [makeActor({ ordinal: 0 }), makeActor({ ordinal: 1 })],
        nodes: [makeNode({ ordinal: 0 }), makeNode({ ordinal: 1 })],
      }),
    ]);
    const next = makeRunsState([
      makeRun({ actors: [makeActor({ ordinal: 1 })], nodes: [makeNode({ ordinal: 1 })] }),
    ]);
    const { deltas, workflowRuns } = roundtrip(prior, next);
    expect(deltas[0]).toMatchObject({
      op: "workflowRun.updated",
      cleared: ["reports"],
      removedActors: [{ siteId: "s1", ordinal: 0 }],
      removedNodes: [{ siteId: "s1", ordinal: 0 }],
    });
    expect(JSON.stringify(workflowRuns)).toBe(JSON.stringify(next));
  });

  it("run removal emits removed op first; revision-only change falls back to state.updated", () => {
    const prior = makeRunsState([makeRun({ runId: "a" }), makeRun({ runId: "b" })]);
    const next = makeRunsState([makeRun({ runId: "b" })], { revision: 9 });
    const { deltas } = roundtrip(prior, next);
    expect(deltas).toEqual([{ op: "workflowRun.removed", runId: "a", revision: 9 }]);

    const same = makeRunsState(prior.runs, { revision: 99 });
    expect(diffWorkflowRunsState(prior, same)).toEqual([
      { op: "state.updated", patch: { workflowRuns: same } },
    ]);
    expect(diffWorkflowRunsState(prior, prior)).toEqual([]);
  });

  it("reordered entries are unrepresentable -> whole-key state.updated fallback", () => {
    const prior = makeRunsState([
      makeRun({ nodes: [makeNode({ ordinal: 0 }), makeNode({ ordinal: 1 })] }),
    ]);
    const next = makeRunsState(
      [makeRun({ nodes: [makeNode({ ordinal: 1 }), makeNode({ ordinal: 0 })] })],
      { revision: 2 },
    );
    const deltas = diffWorkflowRunsState(prior, next);
    expect(deltas).toEqual([{ op: "state.updated", patch: { workflowRuns: next } }]);
  });

  it("undefined prior with empty next still emits state.updated (revision -1 sentinel)", () => {
    expect(diffWorkflowRunsState(undefined, makeRunsState([], { revision: 0 }))[0]).toMatchObject({
      op: "state.updated",
    });
    expect(
      diffWorkflowRunsState(makeRunsState([], { revision: 0 }), makeRunsState([], { revision: 0 })),
    ).toEqual([]);
  });
});

describe("applyWorkflowRunUpdated / Removed", () => {
  const header = {
    runId: "run-1",
    status: "running",
    usage: { spentTokens: 0, nodesUsed: 0 },
    lastEventSequence: 0,
  } as const;

  it("unknown run + incomplete header: no birth, revision still advances; complete header births", () => {
    const incomplete: WorkflowRunUpdatedDelta = {
      op: "workflowRun.updated",
      runId: "run-1",
      revision: 4,
      run: { status: "running" },
    };
    const out = applyWorkflowRunUpdated(undefined, incomplete);
    expect(out).toEqual({ revision: 4, runs: [] });
    const born = applyWorkflowRunUpdated(out, {
      op: "workflowRun.updated",
      runId: "run-1",
      revision: 6,
      run: header,
    });
    expect(born.runs).toHaveLength(1);
    expect(born.runs[0]).toMatchObject({ runId: "run-1", actors: [], nodes: [] });
    expect(born.revision).toBe(6);
  });

  it("applies cleared keys, removals then upserts (remove+add lands at tail), keeps refs for untouched", () => {
    const other = makeRun({ runId: "other" });
    const state = makeRunsState([
      makeRun({
        reports: [{ siteId: "s", ordinal: 0, preview: "p" }],
        nodes: [makeNode({ ordinal: 0 }), makeNode({ ordinal: 1 })],
      }),
      other,
    ]);
    const out = applyWorkflowRunUpdated(state, {
      op: "workflowRun.updated",
      runId: "run-1",
      revision: 2,
      cleared: ["reports"],
      removedNodes: [{ siteId: "s1", ordinal: 0 }],
      nodes: [makeNode({ ordinal: 0, phase: "settled" })],
    });
    expect(out.runs[1]).toBe(other);
    expect(out.runs[0]!.reports).toBeUndefined();
    expect(out.runs[0]!.nodes.map((n) => n.ordinal)).toEqual([1, 0]);
    expect(out.revision).toBe(2);
  });

  it("removed on unknown run only advances revision (identical ref when already there)", () => {
    const state = makeRunsState([makeRun()]);
    expect(
      applyWorkflowRunRemoved(state, { op: "workflowRun.removed", runId: "ghost", revision: 1 }),
    ).toBe(state);
    const bumped = applyWorkflowRunRemoved(state, {
      op: "workflowRun.removed",
      runId: "ghost",
      revision: 7,
    });
    expect(bumped).toEqual({ revision: 7, runs: state.runs });
    expect(
      applyWorkflowRunRemoved(state, { op: "workflowRun.removed", runId: "run-1", revision: 1 })
        .runs,
    ).toEqual([]);
    expect(
      applyWorkflowRunRemoved(undefined, { op: "workflowRun.removed", runId: "x", revision: 3 }),
    ).toEqual({
      revision: 3,
      runs: [],
    });
  });

  it("wire bounds check each of the four entry tables", () => {
    const base: WorkflowRunUpdatedDelta = { op: "workflowRun.updated", runId: "r", revision: 1 };
    expect(workflowRunUpdateWithinWireBounds(base)).toBe(true);
    const refs = Array.from({ length: WORKFLOW_RUNS_LIMITS.maxNodes + 1 }, () => ({
      siteId: "s",
      ordinal: 0,
    }));
    expect(workflowRunUpdateWithinWireBounds({ ...base, removedNodes: refs })).toBe(false);
    expect(workflowRunUpdateWithinWireBounds({ ...base, removedNodes: refs.slice(0, -1) })).toBe(
      true,
    );
    const actors = Array.from({ length: WORKFLOW_RUNS_LIMITS.maxActors + 1 }, () => makeActor());
    expect(workflowRunUpdateWithinWireBounds({ ...base, actors })).toBe(false);
  });
});

describe("mergeWorkflowRunUpdates (coalesce payload)", () => {
  it("later wins per key; cleared and run keys cancel each other; revision is max", () => {
    const earlier: WorkflowRunUpdatedDelta = {
      op: "workflowRun.updated",
      runId: "r",
      revision: 2,
      run: { status: "running", error: "boom" } as never,
      cleared: ["reports"],
    };
    const later: WorkflowRunUpdatedDelta = {
      op: "workflowRun.updated",
      runId: "r",
      revision: 5,
      run: { reports: [] } as never,
      cleared: ["error"] as never,
    };
    const merged = mergeWorkflowRunUpdates(earlier, later);
    expect(merged.revision).toBe(5);
    expect(merged.run).toEqual({ status: "running", reports: [] });
    expect(merged.cleared).toEqual(["error"]);
  });

  it("removed refs union+dedupe; earlier upserts dropped when later removes them", () => {
    const earlier: WorkflowRunUpdatedDelta = {
      op: "workflowRun.updated",
      runId: "r",
      revision: 1,
      actors: [makeActor({ ordinal: 0 }), makeActor({ ordinal: 1 })],
      removedActors: [{ siteId: "s1", ordinal: 9 }],
    };
    const later: WorkflowRunUpdatedDelta = {
      op: "workflowRun.updated",
      runId: "r",
      revision: 3,
      removedActors: [
        { siteId: "s1", ordinal: 0 },
        { siteId: "s1", ordinal: 9 },
      ],
      actors: [makeActor({ ordinal: 1, name: "new" }), makeActor({ ordinal: 2 })],
    };
    const merged = mergeWorkflowRunUpdates(earlier, later);
    expect(merged.removedActors).toEqual([
      { siteId: "s1", ordinal: 9 },
      { siteId: "s1", ordinal: 0 },
    ]);
    expect(merged.actors?.map((a) => a.ordinal)).toEqual([1, 2]);
    expect(merged.actors?.[0]?.name).toBe("new");
  });

  it("merged then applied equals sequential application", () => {
    const prior = makeRunsState([makeRun({ nodes: [makeNode({ ordinal: 5 })] })]);
    const d1: WorkflowRunUpdatedDelta = {
      op: "workflowRun.updated",
      runId: "run-1",
      revision: 2,
      run: { usage: { spentTokens: 1, nodesUsed: 0 } },
      nodes: [makeNode({ ordinal: 0 })],
    };
    const d2: WorkflowRunUpdatedDelta = {
      op: "workflowRun.updated",
      runId: "run-1",
      revision: 3,
      removedNodes: [{ siteId: "s1", ordinal: 0 }],
      nodes: [makeNode({ ordinal: 1 })],
    };
    const sequential = applyWorkflowRunUpdated(applyWorkflowRunUpdated(prior, d1), d2);
    const mergedApplied = applyWorkflowRunUpdated(prior, mergeWorkflowRunUpdates(d1, d2));
    expect(JSON.stringify(mergedApplied)).toBe(JSON.stringify(sequential));
  });

  it("merging two empty updates yields a bare updated op at max revision", () => {
    const merged = mergeWorkflowRunUpdates(
      { op: "workflowRun.updated", runId: "r", revision: 1 },
      { op: "workflowRun.updated", runId: "r", revision: 2 },
    );
    expect(merged).toEqual({ op: "workflowRun.updated", runId: "r", revision: 2 });
  });
});

describe("unlisted buckets", () => {
  it("adds, clamps to actorsFailed <= actorsSettled <= actors, and removes zero buckets", () => {
    const one = addToUnlistedBucket(
      undefined,
      "A",
      { actors: 2, actorsSettled: 5, actorsFailed: 9, settled: 3 },
      32,
    );
    expect(one).toEqual([
      { phaseName: "A", actors: 2, actorsSettled: 2, actorsFailed: 2, settled: 3 },
    ]);
    const back = addToUnlistedBucket(one, "A", { actors: -2 }, 32);
    expect(back).toEqual([{ phaseName: "A", actors: 0, settled: 3 }]);
    const unnamed = addToUnlistedBucket(undefined, undefined, { settled: 1 }, 32);
    expect(unnamed).toEqual([{ actors: 0, settled: 1 }]);
    // Negative deltas clamp at zero rather than emitting negative wire values.
    expect(addToUnlistedBucket(one, "A", { actors: -99, settled: -99 }, 32)).toBeUndefined();
  });

  it("full table drops new buckets but still updates existing ones", () => {
    const table = [{ phaseName: "A", actors: 1, settled: 0 }];
    // maxPhases=0 -> capacity 1 bucket.
    expect(addToUnlistedBucket(table, "B", { actors: 1 }, 0)).toEqual(table);
    expect(addToUnlistedBucket(table, "A", { actors: 2 }, 0)).toEqual([
      { phaseName: "A", actors: 3, settled: 0 },
    ]);
    expect(addToUnlistedBucket(undefined, "B", { actors: 1 }, -1)).toBeUndefined();
  });

  it("withUnlistedBuckets: identity, key removal, defensive copy", () => {
    const run = makeRun({ unlistedByPhase: [{ actors: 1, settled: 0 }] });
    expect(withUnlistedBuckets(run, run.unlistedByPhase)).toBe(run);
    expect(withUnlistedBuckets(run, undefined).unlistedByPhase).toBeUndefined();
    expect(withUnlistedBuckets(makeRun(), undefined)).toEqual(makeRun());
    const buckets = [{ actors: 1, settled: 0 }];
    const out = withUnlistedBuckets(makeRun(), buckets);
    expect(out.unlistedByPhase).toEqual(buckets);
    expect(out.unlistedByPhase).not.toBe(buckets);
  });
});

describe("actor status derivation + transcript session", () => {
  it("running > waiting > completed; terminal run forces completed; unchanged actors keep refs", () => {
    const a0 = makeActor({ ordinal: 0, status: "waiting" });
    const a1 = makeActor({ ordinal: 1, status: "waiting" });
    const a2 = makeActor({ ordinal: 2, status: "completed" });
    const run = makeRun({
      actors: [a0, a1, a2],
      nodes: [
        makeNode({ ordinal: 0, phase: "executing", actorSiteId: "s1", actorOrdinal: 0 }),
        makeNode({ ordinal: 1, phase: "queued", actorSiteId: "s1", actorOrdinal: 1 }),
        makeNode({ ordinal: 2, phase: "settled", actorSiteId: "s1", actorOrdinal: 2 }),
      ],
    });
    const out = withDerivedWorkflowActorStatuses(run);
    expect(out.actors.map((a) => a.status)).toEqual(["running", "waiting", "completed"]);
    expect(out.actors[2]).toBe(a2); // unchanged ref preserved
    expect(out.actors[0]).not.toBe(a0);

    const terminal = withDerivedWorkflowActorStatuses({ ...run, status: "completed" });
    expect(terminal.actors.map((a) => a.status)).toEqual(["completed", "completed", "completed"]);
    // Orphan actor (no nodes) on a live run is waiting; dispatched counts as waiting not running.
    const orphan = withDerivedWorkflowActorStatuses(
      makeRun({
        actors: [makeActor({ status: "completed" })],
        nodes: [makeNode({ phase: "dispatched" })],
      }),
    );
    expect(orphan.actors[0]!.status).toBe("waiting");
  });

  it("transcript session: only cached-settled and dispatched move it; identity preserved when unchanged", () => {
    const actors = [makeActor({ sessionId: "old" })];
    const ref = { siteId: "s1", ordinal: 0 };
    expect(actorsWithTranscriptSession(actors, "node-executing", {}, ref, "new")).toBe(actors);
    expect(actorsWithTranscriptSession(actors, "node-dispatched", {}, null, "new")).toBe(actors);
    expect(actorsWithTranscriptSession(actors, "node-dispatched", {}, ref, "old")).toBe(actors);
    expect(
      actorsWithTranscriptSession(actors, "node-dispatched", {}, ref, "new")[0]?.sessionId,
    ).toBe("new");
    expect(
      actorsWithTranscriptSession(
        actors,
        "node-settled",
        { cached: true, sourceSessionId: "prev" },
        ref,
        "env",
      )[0]?.sessionId,
    ).toBe("prev");
    expect(
      actorsWithTranscriptSession(actors, "node-settled", { cached: true }, ref, "env")[0]
        ?.sessionId,
    ).toBe("env");
    // Non-cached settle does not move it; unknown actor untouched.
    expect(actorsWithTranscriptSession(actors, "node-settled", { cached: false }, ref, "env")).toBe(
      actors,
    );
    expect(
      actorsWithTranscriptSession(
        actors,
        "node-dispatched",
        {},
        { siteId: "zz", ordinal: 9 },
        "env",
      ),
    ).toBe(actors);
  });
});

describe("eviction seating", () => {
  it("admitsNewEntry only tightens on truncated runs", () => {
    expect(admitsNewEntry(makeRun(), false)).toBe(true);
    expect(admitsNewEntry(makeRun({ truncated: true }), false)).toBe(false);
    expect(admitsNewEntry(makeRun({ truncated: true }), true)).toBe(true);
  });

  it("tables for new life: truncated runs restart empty; others keep array refs", () => {
    const run = makeRun({ actors: [makeActor()], nodes: [makeNode()] });
    const kept = workflowRunTablesForNewLife(run);
    expect(kept.actors).toBe(run.actors);
    expect(kept.nodes).toBe(run.nodes);
    expect(workflowRunTablesForNewLife({ ...run, truncated: true })).toEqual({
      actors: [],
      nodes: [],
    });
  });

  it("absorbRefusedActor increments the actor's birth-phase bucket", () => {
    const out = absorbRefusedActor(makeRun(), "PhaseA");
    expect(out.unlistedByPhase).toEqual([{ phaseName: "PhaseA", actors: 1, settled: 0 }]);
    const out2 = absorbRefusedActor(out, undefined);
    expect(out2.unlistedByPhase).toEqual([
      { phaseName: "PhaseA", actors: 1, settled: 0 },
      { actors: 1, settled: 0 },
    ]);
  });

  it("absorbRefusedSettledNode: orphan listed actor is evicted and bucketed; listed-with-nodes actor stays", () => {
    const orphanRun = makeRun({
      actors: [makeActor({ phaseName: "P1" })],
      nodes: [],
    });
    const node = makeNode({
      phase: "settled",
      phaseName: "P2",
      actorSiteId: "s1",
      actorOrdinal: 0,
      outcome: "failed",
    });
    const out = absorbRefusedSettledNode(orphanRun, node);
    expect(out.actors).toEqual([]);
    expect(out.unlistedByPhase).toContainEqual({ phaseName: "P2", actors: 0, settled: 1 });
    expect(out.unlistedByPhase).toContainEqual({
      phaseName: "P1",
      actors: 1,
      actorsSettled: 1,
      actorsFailed: 1,
      settled: 0,
    });

    const busy = makeRun({
      actors: [makeActor()],
      nodes: [makeNode({ ordinal: 7, actorSiteId: "s1", actorOrdinal: 0 })],
    });
    const out2 = absorbRefusedSettledNode(busy, node);
    expect(out2.actors).toHaveLength(1);
  });

  it("seatWorkflowNode: non-advancing events never seat; truncated born-with-unknown-actor refused", () => {
    const run = makeRun({ truncated: true });
    const seat = {
      eventType: "node-queued",
      ref: { siteId: "s1", ordinal: 0 },
      actorRef: { siteId: "s1", ordinal: 0 },
      actor: null,
      born: true,
      advancesWaterMark: false,
    };
    const replay = seatWorkflowNode(run, seat);
    expect(replay.run).toBe(run);
    expect(replay.admitNew).toBe(false);
    const refused = seatWorkflowNode(run, { ...seat, advancesWaterMark: true });
    expect(refused.admitNew).toBe(false);
    expect(refused.activated).toBe(false);
    // World-read has no actorRef: allowed through.
    const world = seatWorkflowNode(run, {
      ...seat,
      actorRef: null,
      advancesWaterMark: true,
      eventType: "node-queued",
    });
    expect(world.admitNew).toBe(true);
  });

  it("withRoomForActor evicts a finished group only when the actor table is full", () => {
    const finishedActor = makeActor({ siteId: "done", ordinal: 0 });
    const settledNode = makeNode({
      siteId: "done",
      ordinal: 0,
      phase: "settled",
      actorSiteId: "done",
      actorOrdinal: 0,
    });
    const fillers = Array.from({ length: WORKFLOW_RUNS_LIMITS.maxActors - 1 }, (_, i) =>
      makeActor({ siteId: `f${i}`, ordinal: 0, status: "running" }),
    );
    const full = makeRun({ actors: [finishedActor, ...fillers], nodes: [settledNode] });
    expect(full.actors).toHaveLength(WORKFLOW_RUNS_LIMITS.maxActors);
    const out = withRoomForActor(full, { siteId: "new", ordinal: 0 });
    expect(out.actors).toHaveLength(WORKFLOW_RUNS_LIMITS.maxActors - 1);
    expect(out.actors.some((a) => a.siteId === "done")).toBe(false);
    expect(out.nodes).toEqual([]);
    // Not full -> identical run; newcomer already listed -> identical run.
    const small = makeRun({ actors: [finishedActor], nodes: [settledNode] });
    expect(withRoomForActor(small, { siteId: "new", ordinal: 0 })).toBe(small);
    expect(withRoomForActor(full, { siteId: "done", ordinal: 0 })).toBe(full);
  });
});
