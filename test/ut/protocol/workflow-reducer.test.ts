import { describe, expect, it } from "bun:test";
import {
  reduceWorkflowRunsState,
  type WorkflowRunProgressEnvelope,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-reducer.js";
import { WORKFLOW_RUNS_LIMITS } from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs.js";
import {
  carryNodeProgress,
  reduceNodeProgress,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-node-progress.js";
import {
  reduceConcurrencyChanged,
  reduceRunCapsChanged,
  reduceRunStartedConcurrency,
  withoutCooldown,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-concurrency.js";
import {
  reduceHoleFilled,
  reduceHoleReached,
  withoutWaitingHoles,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-holes.js";
import {
  reducePhaseEntered,
  reduceRunLaunched,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-phases.js";
import { serializeWorkflowArtifact } from "../../../packages/shared/src/zcode-protocol-v4/workflow-artifact.js";
import { readWorkflowArtifactField } from "../../../packages/shared/src/zcode-protocol-v4/workflow-artifacts.js";
import { makeActor, makeNode, makeRun } from "./helpers.js";
import type { WorkflowRunsState } from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs.js";

const ev = (
  eventType: string,
  payload: Record<string, unknown> = {},
  extra: Partial<WorkflowRunProgressEnvelope> = {},
): WorkflowRunProgressEnvelope => ({ runId: "run-1", eventType, payload, sequence: 1, ...extra });

function applyAll(
  events: WorkflowRunProgressEnvelope[],
  initial?: WorkflowRunsState,
): WorkflowRunsState {
  let state = initial;
  for (const [i, e] of events.entries()) {
    const nextState = reduceWorkflowRunsState(state, { sequence: i + 1, ...e });
    if (nextState !== null) state = nextState;
  }
  if (state === undefined) throw new Error("expected state");
  return state;
}

const inst = { siteId: "s1", ordinal: 0 };
const actorRef = { siteId: "s1", ordinal: 0 };

describe("serializeWorkflowArtifact / readWorkflowArtifactField", () => {
  it("serializes like the notification path: strings raw, others pretty JSON", () => {
    expect(serializeWorkflowArtifact("plain")).toBe("plain");
    expect(serializeWorkflowArtifact({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(serializeWorkflowArtifact([1, 2])).toBe("[\n  1,\n  2\n]");
    expect(serializeWorkflowArtifact(42)).toBe("42");
    expect(serializeWorkflowArtifact(null)).toBe("null");
    expect(serializeWorkflowArtifact(true)).toBe("true");
    expect(serializeWorkflowArtifact(undefined)).toBeUndefined();
  });

  it("never drops values it cannot stringify: circular and functions fall back to String()", () => {
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    expect(serializeWorkflowArtifact(circular)).toBe(String(circular));
    const fn = () => 1;
    expect(serializeWorkflowArtifact(fn)).toBe(String(fn));
  });

  it("reads dot paths through objects and arrays, undefined when unreachable", () => {
    const item = { timing: { after: 12 }, rounds: [{ ms: 3 }, { ms: 5 }], label: "x" };
    expect(readWorkflowArtifactField(item, "timing.after")).toBe(12);
    expect(readWorkflowArtifactField(item, "rounds.1.ms")).toBe(5);
    expect(readWorkflowArtifactField(item, "rounds.2.ms")).toBeUndefined();
    expect(readWorkflowArtifactField(item, "rounds.-1")).toBeUndefined();
    expect(readWorkflowArtifactField(item, "rounds.1.5")).toBeUndefined();
    expect(readWorkflowArtifactField(item, "missing.deep")).toBeUndefined();
    expect(readWorkflowArtifactField(item, "label.length")).toBeUndefined();
    expect(readWorkflowArtifactField(null, "a")).toBeUndefined();
    expect(readWorkflowArtifactField([10, 20], "0")).toBe(10);
    expect(readWorkflowArtifactField({ a: null }, "a.b")).toBeUndefined();
  });
});

describe("reducer envelope handling", () => {
  it("invalid envelopes are null; first sighting creates a pending run", () => {
    expect(reduceWorkflowRunsState(undefined, { eventType: "run-started" })).toBeNull();
    expect(reduceWorkflowRunsState(undefined, { runId: "r" })).toBeNull();
    expect(reduceWorkflowRunsState(undefined, ev("log", {}, { runId: "" }))).toBeNull();
    const created = reduceWorkflowRunsState(
      undefined,
      ev("log", {}, { toolCallId: "tc-9", sequence: 4 }),
    );
    expect(created).not.toBeNull();
    expect(created!.runs[0]).toMatchObject({
      runId: "run-1",
      toolCallId: "tc-9",
      status: "pending",
      lastEventSequence: 4,
    });
    expect(created!.revision).toBe(1);
  });

  it("replaying the identical event is a no-op (null, no revision bump); watermark is monotonic", () => {
    const s1 = applyAll([ev("actor-created", { actor: actorRef, name: "a" })]);
    expect(
      reduceWorkflowRunsState(
        s1,
        ev("actor-created", { actor: actorRef, name: "a" }, { sequence: 1 }),
      ),
    ).toBeNull();
    const later = reduceWorkflowRunsState(s1, ev("log", {}, { sequence: 0 }));
    // log changes nothing but sequence stays at max -> unchanged -> null.
    expect(later).toBeNull();
    const advanced = reduceWorkflowRunsState(s1, ev("log", {}, { sequence: 9 }));
    expect(advanced!.runs[0]!.lastEventSequence).toBe(9);
    expect(advanced!.revision).toBe(s1.revision + 1);
  });

  it("caps at the 8 most recent runs", () => {
    let state: WorkflowRunsState | undefined;
    for (let i = 0; i < 10; i += 1) {
      const nextState = reduceWorkflowRunsState(
        state,
        ev("log", {}, { runId: `r${i}`, sequence: i + 1 }),
      );
      if (nextState !== null) state = nextState;
    }
    expect(state!.runs.map((r) => r.runId)).toEqual([
      "r2",
      "r3",
      "r4",
      "r5",
      "r6",
      "r7",
      "r8",
      "r9",
    ]);
  });
});

describe("reducer: run lifecycle", () => {
  it("run-started rebases: running, zeroed usage, stale settlement residue stripped", () => {
    const dirty = makeRun({
      status: "errored",
      error: "boom",
      resultPreview: "old",
      resumable: true,
      stopReason: "user",
      truncated: true,
      usage: { spentTokens: 99, nodesUsed: 7, nodesUnlisted: 3 },
      pendingQuestions: [{ qid: "q1", question: "?" }],
      holes: [
        { siteId: "hole#00000001", ordinal: 0, name: "h", state: "waiting" },
        { siteId: "hole#00000002", ordinal: 0, name: "h2", state: "filled" },
      ],
      unlistedByPhase: [{ actors: 2, settled: 0 }],
      lastEventSequence: 5,
    });
    const out = reduceWorkflowRunsState(
      { revision: 3, runs: [dirty] },
      ev("run-started", { resumedFrom: "prev-run", subagentModel: "p/m$high" }, { sequence: 6 }),
    )!;
    const run = out.runs[0]!;
    expect(run.status).toBe("running");
    expect(run.usage).toEqual({ spentTokens: 0, nodesUsed: 0 });
    expect(run.error).toBeUndefined();
    expect(run.resultPreview).toBeUndefined();
    expect(run.resumable).toBeUndefined();
    expect(run.stopReason).toBeUndefined();
    expect(run.pendingQuestions).toBeUndefined();
    expect(run.truncated).toBeUndefined(); // truncated run tables restart empty (see eviction tests)
    expect(run.actors).toEqual([]);
    expect(run.unlistedByPhase).toBeUndefined();
    expect(run.holes).toEqual([
      { siteId: "hole#00000002", ordinal: 0, name: "h2", state: "filled" },
    ]);
    expect(run.resumedFrom).toBe("prev-run");
    expect(run.subagentModel).toBe("p/m$high");
    expect(out.revision).toBe(4);
  });

  it("run-started on a non-truncated run keeps its tables; overlong subagent model dropped whole", () => {
    const run = makeRun({ actors: [makeActor()], nodes: [makeNode()], subagentModel: "keep/me" });
    const out = reduceWorkflowRunsState(
      { revision: 0, runs: [run] },
      ev("run-started", { subagentModel: "x".repeat(300) }, { sequence: 2 }),
    )!;
    expect(out.runs[0]!.actors).toHaveLength(1);
    expect(out.runs[0]!.nodes).toHaveLength(1);
    expect(out.runs[0]!.subagentModel).toBe("keep/me");
  });

  it("run-settled: terminal statuses clear questions/holes/cooldown and derive actor completion", () => {
    const run = makeRun({
      status: "running",
      actors: [makeActor({ status: "waiting" })],
      pendingQuestions: [{ qid: "q1", question: "?" }],
      holes: [{ siteId: "hole#00000001", ordinal: 0, name: "h", state: "waiting" }],
      concurrency: { cap: 2, ceiling: 4, cooldownMs: 500 },
    });
    const out = reduceWorkflowRunsState(
      { revision: 0, runs: [run] },
      ev("run-settled", { status: "completed", resumable: true }, { sequence: 3 }),
    )!;
    const r = out.runs[0]!;
    expect(r.status).toBe("completed");
    expect(r.pendingQuestions).toBeUndefined();
    expect(r.holes).toBeUndefined();
    expect(r.concurrency).toEqual({ cap: 2, ceiling: 4 });
    expect(r.resumable).toBe(true);
    expect(r.actors[0]).toMatchObject({ status: "completed" });
  });

  it("run-settled: unknown/legacy statuses land errored with a synthesized message; error text truncated", () => {
    const run = makeRun();
    const legacy = reduceWorkflowRunsState(
      { revision: 0, runs: [run] },
      ev("run-settled", { status: "cancelled" }, { sequence: 1 }),
    )!;
    expect(legacy.runs[0]!.status).toBe("errored");
    expect(legacy.runs[0]!.error).toContain("cancelled");
    const withMsg = reduceWorkflowRunsState(
      { revision: 0, runs: [makeRun()] },
      ev(
        "run-settled",
        { status: "failed", error: { message: "m".repeat(5000) } },
        { sequence: 1 },
      ),
    )!;
    expect(withMsg.runs[0]!.status).toBe("errored");
    expect(withMsg.runs[0]!.error!.length).toBe(WORKFLOW_RUNS_LIMITS.maxErrorLength);
    // resumable only when exactly true; stopReason only carried for stopped (+superseded pointer only then).
    const stopped = reduceWorkflowRunsState(
      { revision: 0, runs: [makeRun()] },
      ev(
        "run-settled",
        { status: "stopped", stopReason: "superseded", supersededBy: "next-run", resumable: false },
        { sequence: 1 },
      ),
    )!;
    expect(stopped.runs[0]).toMatchObject({
      status: "stopped",
      stopReason: "superseded",
      supersededBy: "next-run",
    });
    expect(stopped.runs[0]!.resumable).toBeUndefined();
    const stoppedBad = reduceWorkflowRunsState(
      { revision: 0, runs: [makeRun()] },
      ev(
        "run-settled",
        { status: "stopped", stopReason: "mystery", supersededBy: "x".repeat(200) },
        { sequence: 1 },
      ),
    )!;
    expect(stoppedBad.runs[0]!.stopReason).toBeUndefined();
    expect(stoppedBad.runs[0]!.supersededBy).toBeUndefined();
  });

  it("usage-updated only accepts numeric spentTokens", () => {
    const s = applyAll([ev("usage-updated", { spentTokens: 123 })]);
    expect(s.runs[0]!.usage.spentTokens).toBe(123);
    expect(
      reduceWorkflowRunsState(s, ev("usage-updated", { spentTokens: "x" }, { sequence: 1 })),
    ).toBeNull();
  });
});

describe("reducer: actors and nodes", () => {
  it("actor-created + node lifecycle drives derived actor status and step counting", () => {
    const s = applyAll([
      ev("run-started"),
      ev("actor-created", { actor: actorRef, name: "reader" }),
      ev("node-queued", { instance: inst, kind: "ask", actor: actorRef }),
      ev("node-dispatched", { instance: inst }),
    ]);
    let run = s.runs[0]!;
    expect(run.actors).toHaveLength(1);
    expect(run.actors[0]).toMatchObject({ status: "waiting", name: "reader" }); // dispatched != running
    expect(run.usage.nodesUsed).toBe(1);
    const s2 = reduceWorkflowRunsState(
      s,
      ev("node-executing", { instance: inst }, { sequence: 42 }),
    )!;
    run = s2.runs[0]!;
    expect(run.actors[0]).toMatchObject({ status: "running" });
    expect(run.nodes[0]).toMatchObject({ phase: "executing", kind: "ask", actorSiteId: "s1" });
    // Re-dispatched same instance does not double count.
    const s3 = reduceWorkflowRunsState(
      s2,
      ev("node-dispatched", { instance: inst }, { sequence: 43 }),
    )!;
    expect(s3.runs[0]!.usage.nodesUsed).toBe(1);
    const s4 = reduceWorkflowRunsState(
      s3,
      ev("node-settled", { instance: inst, outcome: "ok" }, { sequence: 44 }),
    )!;
    expect(s4.runs[0]!.actors[0]).toMatchObject({ status: "completed" });
    expect(s4.runs[0]!.nodes[0]).toMatchObject({ phase: "settled", outcome: "ok" });
  });

  it("cached settled without queued is a birth (kind/actor carried, counters cleared)", () => {
    const s = applyAll([
      ev("actor-created", { actor: actorRef, name: "a" }),
      ev("node-queued", { instance: inst, kind: "ask", actor: actorRef, instructionsHead: "do x" }),
      ev("node-progress", { instance: inst, turn: 3, toolCalls: 9 }),
      ev("node-queued", {
        instance: inst,
        kind: "ask",
        actor: actorRef,
        instructionsHead: "new task",
      }),
    ]);
    const run = s.runs[0]!;
    // Re-queue is a new ask: progress counters reset, head replaced.
    expect(run.nodes[0]).toMatchObject({ instructionsHead: "new task" });
    expect(run.nodes[0]!.turn).toBeUndefined();
    expect(run.nodes[0]!.toolCalls).toBeUndefined();
  });

  it("node-progress updates only counters, keeps known values for unreadable fields, ignores unknown nodes", () => {
    const run = makeRun({ nodes: [makeNode({ phase: "executing", turn: 1, toolCalls: 2 })] });
    const out = reduceNodeProgress(run, inst, {
      turn: 0,
      toolCalls: 5,
      lastTool: { name: "Read", target: "f.ts" },
    });
    expect(out.nodes[0]).toMatchObject({
      phase: "executing",
      turn: 1,
      toolCalls: 5,
      lastTool: { name: "Read", target: "f.ts" },
    });
    const out2 = reduceNodeProgress(run, inst, { lastTool: { target: "no-name" } });
    expect(out2.nodes[0]!.lastTool).toBeUndefined();
    expect(reduceNodeProgress(run, { siteId: "ghost", ordinal: 1 }, { turn: 2 })).toBe(run);
    expect(carryNodeProgress("node-executing", {}, run.nodes[0])).toEqual({
      turn: 1,
      toolCalls: 2,
    });
    expect(carryNodeProgress("node-queued", { instructionsHead: "h" }, run.nodes[0])).toEqual({
      instructionsHead: "h",
    });
    expect(carryNodeProgress("node-settled", { cached: true }, run.nodes[0])).toEqual({}); // born cached: counters cleared, head carried only if previous had one (it does not)
  });

  it("malformed instance refs are ignored by node/actor branches", () => {
    const s = applyAll([ev("run-started")]);
    expect(
      reduceWorkflowRunsState(
        s,
        ev("node-queued", { instance: { siteId: "", ordinal: 0 } }, { sequence: 1 }),
      ),
    ).toBeNull();
    expect(
      reduceWorkflowRunsState(s, ev("actor-created", { actor: null }, { sequence: 1 })),
    ).toBeNull();
  });

  it("transcript session follows cached-settled source and dispatch envelope", () => {
    const s = applyAll([
      ev("actor-created", { actor: actorRef }, { actorSessionId: "run-session" }),
      ev("node-queued", { instance: inst, actor: actorRef }),
    ]);
    expect(s.runs[0]!.actors[0]!.sessionId).toBe("run-session");
    const cached = reduceWorkflowRunsState(
      s,
      ev(
        "node-settled",
        {
          instance: { siteId: "s2", ordinal: 0 },
          actor: actorRef,
          cached: true,
          sourceSessionId: "prev-session",
        },
        { sequence: 30 },
      ),
    )!;
    expect(cached.runs[0]!.actors[0]!.sessionId).toBe("prev-session");
    const dispatched = reduceWorkflowRunsState(
      cached,
      ev(
        "node-dispatched",
        { instance: { siteId: "s2", ordinal: 0 }, actor: actorRef },
        { sequence: 31, actorSessionId: "run-session-2" },
      ),
    )!;
    expect(dispatched.runs[0]!.actors[0]!.sessionId).toBe("run-session-2");
  });
});

describe("reducer: reports, artifacts, escalations", () => {
  it("report upserts by instance, serializes preview with truncation, never counts as a node", () => {
    const s = applyAll([
      ev("report", { instance: inst, item: { a: 1 } }),
      ev("report", { instance: inst, item: "updated" }),
      ev("report", { instance: { siteId: "s1", ordinal: 1 }, item: "z".repeat(5000) }),
    ]);
    const run = s.runs[0]!;
    expect(run.nodes).toEqual([]);
    expect(run.reports).toHaveLength(2);
    expect(run.reports![0]).toMatchObject({ siteId: "s1", ordinal: 0, preview: "updated" });
    expect(run.reports![1]!.preview.length).toBe(WORKFLOW_RUNS_LIMITS.maxReportPreviewLength);
    expect(run.reports![1]!.preview.endsWith("…")).toBe(true);
    expect(run.usage.nodesUsed).toBe(0);
  });

  it("artifact-published replaces by id keeping itemCount; tagged reports count once per sighting", () => {
    const s = applyAll([
      ev("artifact-published", {
        artifact: { id: "board1", kind: "board", version: 1, title: "Board" },
      }),
      ev("report", { instance: inst, item: { v: 1 }, artifactId: "board1" }),
      ev("report", { instance: inst, item: { v: 1 }, artifactId: "board1" }), // replay: no recount
      ev("artifact-published", { artifact: { id: "board1", kind: "board", version: 2 } }),
    ]);
    const run = s.runs[0]!;
    expect(run.artifacts).toHaveLength(1);
    expect(run.artifacts![0]).toMatchObject({ id: "board1", version: 2, itemCount: 1 });
    expect(run.reports).toHaveLength(1);
  });

  it("invalid artifact publishes and artifact-failed change nothing", () => {
    const s = applyAll([ev("run-started")]);
    expect(
      reduceWorkflowRunsState(
        s,
        ev(
          "artifact-published",
          { artifact: { id: "x", kind: "hologram", version: 1 } },
          { sequence: 1 },
        ),
      ),
    ).toBeNull();
    expect(
      reduceWorkflowRunsState(s, ev("artifact-failed", { artifact: { id: "x" } }, { sequence: 1 })),
    ).toBeNull();
    expect(
      reduceWorkflowRunsState(
        s,
        ev("report", { instance: inst, item: 1, artifactId: "ghost" }, { sequence: 2 }),
      )!.runs[0]!.artifacts,
    ).toBeUndefined();
  });

  it("escalation raised/resolved manages pendingQuestions incl. key removal at empty; bad actor ref still visible", () => {
    const s = applyAll([
      ev("escalation-raised", {
        qid: "q1",
        question: "which?",
        actor: actorRef,
        actorName: "n".repeat(200),
        context: "ctx",
        askedAt: 123,
      }),
    ]);
    const run = s.runs[0]!;
    expect(run.pendingQuestions).toHaveLength(1);
    expect(run.pendingQuestions![0]).toMatchObject({
      qid: "q1",
      question: "which?",
      actorSiteId: "s1",
      actorOrdinal: 0,
      askedAt: 123,
    });
    expect(run.pendingQuestions![0]!.actorName!.length).toBe(128);
    expect(run.nodes).toEqual([]);
    const resolved = reduceWorkflowRunsState(
      s,
      ev("escalation-resolved", { qid: "q1" }, { sequence: 9 }),
    )!;
    expect(resolved.runs[0]!.pendingQuestions).toBeUndefined();
    // Resolving again is a watermark-only/no-op.
    expect(
      reduceWorkflowRunsState(resolved, ev("escalation-resolved", { qid: "q1" }, { sequence: 9 })),
    ).toBeNull();
    // Missing question/qid ignored; missing actor still shown.
    expect(
      reduceWorkflowRunsState(s, ev("escalation-raised", { qid: "q2" }, { sequence: 1 })),
    ).toBeNull();
    const noActor = reduceWorkflowRunsState(
      s,
      ev("escalation-raised", { qid: "q2", question: "who?" }, { sequence: 12 }),
    )!;
    expect(noActor.runs[0]!.pendingQuestions).toHaveLength(2);
    expect(noActor.runs[0]!.pendingQuestions![1]!.actorSiteId).toBeUndefined();
  });
});

describe("reducer: phases and holes", () => {
  it("phase-entered takes max rounds (resume-safe), truncates names, always moves currentPhase", () => {
    let run = makeRun();
    run = reducePhaseEntered(run, { name: "Plan", ordinal: 2 });
    run = reducePhaseEntered(run, { name: "Plan", ordinal: 1 });
    expect(run.phases).toEqual([{ name: "Plan", rounds: 2 }]);
    run = reducePhaseEntered(run, { name: "Build" });
    expect(run.phases).toEqual([
      { name: "Plan", rounds: 2 },
      { name: "Build", rounds: 1 },
    ]);
    expect(run.currentPhase).toBe("Build");
    expect(reducePhaseEntered(run, { name: "" })).toBe(run);
    expect(reducePhaseEntered(run, { name: 3 })).toBe(run);
    const long = reducePhaseEntered(makeRun(), { name: "p".repeat(300), ordinal: 1 });
    expect(long.phases![0]!.name.length).toBe(128);
    expect(long.currentPhase!.length).toBe(128);
  });

  it("phase table saturates at maxPhases and sets truncated, currentPhase still advances", () => {
    let run = makeRun();
    for (let i = 0; i < WORKFLOW_RUNS_LIMITS.maxPhases; i += 1)
      run = reducePhaseEntered(run, { name: `p${i}`, ordinal: 1 });
    const over = reducePhaseEntered(run, { name: "overflow", ordinal: 1 });
    expect(over.phases).toHaveLength(WORKFLOW_RUNS_LIMITS.maxPhases);
    expect(over.truncated).toBe(true);
    expect(over.currentPhase).toBe("overflow");
  });

  it("run-launched sanitizes phaseNames/alongside/holes against the accepted table", () => {
    const run = reduceRunLaunched(makeRun(), {
      phaseNames: ["A", "", 7, "B", "C"],
      phaseAlongside: [[1, 1, 99, 0], "junk", [0.5, 2]],
      holes: [2, 2, -1, 99, 1.5],
    });
    expect(run.phaseNames).toEqual(["A", "B", "C"]);
    expect(run.phaseAlongside).toEqual([[1], [], []]);
    expect(run.phaseHoles).toEqual([2]);
    expect(reduceRunLaunched(makeRun(), { phaseNames: [] })).toEqual(makeRun());
    expect(reduceRunLaunched(makeRun(), {})).toEqual(makeRun());
  });

  it("hole-reached upserts by site, truncates prompt with ellipsis, keeps previous type when absent", () => {
    let run = makeRun();
    run = reduceHoleReached(run, {
      instance: { siteId: "hole#abcdef01", ordinal: 0 },
      name: "NeedTS",
      type: "Plan",
      prompt: "p".repeat(600),
      reachedAt: 77.9,
    });
    expect(run.holes).toHaveLength(1);
    expect(run.holes![0]).toMatchObject({ state: "waiting", since: 77, type: "Plan" });
    expect(run.holes![0]!.prompt!.length).toBe(500);
    expect(run.holes![0]!.prompt!.endsWith("…")).toBe(true);
    run = reduceHoleReached(run, {
      instance: { siteId: "hole#abcdef01", ordinal: 3 },
      name: "NeedTS",
    });
    expect(run.holes).toHaveLength(1);
    expect(run.holes![0]).toMatchObject({ ordinal: 3, type: "Plan" });
    expect(run.holes![0]!.prompt!.length).toBe(500); // carried over
    expect(reduceHoleReached(run, { instance: null, name: "x" })).toBe(run);
    expect(reduceHoleReached(run, { instance: { siteId: "s", ordinal: 0 } })).toBe(run);
  });

  it("hole-filled flips state, drops prompt, swaps phase tables", () => {
    const run = makeRun({
      phaseNames: ["A", "H", "B"],
      phaseAlongside: [[2], [], [0]],
      phaseHoles: [1],
      holes: [
        { siteId: "hole#00000001", ordinal: 0, name: "H", state: "waiting", prompt: "fill me" },
      ],
    });
    const out = reduceHoleFilled(run, {
      siteId: "hole#00000001",
      filledAt: 99,
      filledBy: "main",
      phaseNames: ["A", "H", "H2", "B"],
      holes: [],
    });
    expect(out.holes![0]).toMatchObject({ state: "filled", filledAt: 99, filledBy: "main" });
    expect(out.holes![0]!.prompt).toBeUndefined();
    expect(out.phaseNames).toEqual(["A", "H", "H2", "B"]);
    expect(out.phaseHoles).toBeUndefined();
    expect(out.phaseAlongside).toEqual([[3], [], [], [0]]);
    expect(reduceHoleFilled(run, {})).toBe(run);
    // withoutWaitingHoles: keeps filled, drops key when empty, identity when nothing to drop.
    expect(withoutWaitingHoles(out)).toBe(out);
    const waitingOnly = makeRun({
      holes: [{ siteId: "h", ordinal: 0, name: "x", state: "waiting" }],
    });
    expect(withoutWaitingHoles(waitingOnly).holes).toBeUndefined();
    expect(withoutWaitingHoles(makeRun())).toEqual(makeRun());
  });
});

describe("concurrency reducers", () => {
  it("concurrency-changed: invalid next is inert; ceiling prefers recorded D; idle_reset clears cooldown", () => {
    const run = makeRun({ concurrencyCeiling: 4 });
    expect(reduceConcurrencyChanged(run, { next: 0 })).toBe(run);
    expect(reduceConcurrencyChanged(run, { next: "3" })).toBe(run);
    const out = reduceConcurrencyChanged(run, {
      key: "p/m",
      previous: 99,
      next: 2,
      cooldownMs: 250,
    });
    expect(out.concurrency).toEqual({ key: "p/m", cap: 2, ceiling: 4, cooldownMs: 250 });
    const reset = reduceConcurrencyChanged(out, {
      key: "p/m",
      previous: 2,
      next: 4,
      reason: "idle_reset",
      cooldownMs: 250,
    });
    expect(reset.concurrency).toEqual({ key: "p/m", cap: 4, ceiling: 4 });
    // Overlong key dropped; negative cooldown dropped.
    const dropped = reduceConcurrencyChanged(run, {
      key: "k".repeat(300),
      next: 1,
      cooldownMs: -1,
    });
    expect(dropped.concurrency).toEqual({ cap: 1, ceiling: 4 });
    // Old CLI without recorded D: ceiling = max seen previous/next.
    const legacy = reduceConcurrencyChanged(makeRun(), { previous: 6, next: 3 });
    expect(legacy.concurrency).toEqual({ cap: 3, ceiling: 6 });
  });

  it("run-started concurrency: limit recorded only when != D; D always recorded when readable", () => {
    const run = makeRun();
    const atDefault = reduceRunStartedConcurrency(run, {
      caps: { maxConcurrency: 4 },
      concurrencyCeiling: 4,
    });
    expect(atDefault.concurrencyCeiling).toBe(4);
    expect(atDefault.concurrency).toBeUndefined();
    const custom = reduceRunStartedConcurrency(run, {
      caps: { maxConcurrency: 9 },
      concurrencyCeiling: 4,
    });
    expect(custom.concurrency).toEqual({ cap: 4, ceiling: 4, limit: 9 });
    // No readable D: nothing changes (cannot tell whether limit is the default).
    expect(reduceRunStartedConcurrency(run, { caps: { maxConcurrency: 9 } })).toEqual(run);
    // D over the safety bound is unreadable.
    const over = reduceRunStartedConcurrency(run, {
      caps: { maxConcurrency: 9 },
      concurrencyCeiling: 5000,
    });
    expect(over.concurrencyCeiling).toBeUndefined();
    // Existing shared-bucket readings survive a resume re-arm.
    const withCap = makeRun({ concurrency: { cap: 1, ceiling: 4, cooldownMs: 10 } });
    const rearmed = reduceRunStartedConcurrency(withCap, {
      caps: { maxConcurrency: 2 },
      concurrencyCeiling: 4,
    });
    expect(rearmed.concurrency).toEqual({ cap: 1, ceiling: 4, cooldownMs: 10, limit: 2 });
  });

  it("run-caps-changed: back to D lifts limit and may drop the whole concurrency key", () => {
    const run = makeRun({ concurrencyCeiling: 4, concurrency: { cap: 4, ceiling: 4, limit: 9 } });
    const out = reduceRunCapsChanged(run, { caps: { maxConcurrency: 4 } });
    expect(out.concurrency).toBeUndefined();
    expect(out.concurrencyCeiling).toBe(4);

    const cooling = makeRun({
      concurrencyCeiling: 4,
      concurrency: { cap: 2, ceiling: 4, limit: 9, cooldownMs: 5 },
    });
    const out2 = reduceRunCapsChanged(cooling, {
      caps: { maxConcurrency: 4 },
      concurrencyCeiling: 4,
    });
    expect(out2.concurrency).toEqual({ cap: 2, ceiling: 4, cooldownMs: 5 });

    const raised = reduceRunCapsChanged(makeRun({ concurrencyCeiling: 4 }), {
      caps: { maxConcurrency: 7 },
    });
    expect(raised.concurrency).toEqual({ cap: 4, ceiling: 4, limit: 7 });
    // No D anywhere: inert.
    const noD = makeRun();
    expect(reduceRunCapsChanged(noD, { caps: { maxConcurrency: 7 } })).toBe(noD);
    // withoutCooldown identity / strip.
    expect(withoutCooldown(noD)).toBe(noD);
    expect(withoutCooldown(cooling).concurrency).toEqual({ cap: 2, ceiling: 4, limit: 9 });
  });

  it("full reducer routes concurrency-changed and run-caps-changed events", () => {
    const s = applyAll([
      ev("run-started", { caps: { maxConcurrency: 8 }, concurrencyCeiling: 4 }),
      ev("concurrency-changed", { key: "p/m", previous: 4, next: 3, cooldownMs: 100 }),
    ]);
    expect(s.runs[0]!.concurrency).toEqual({
      key: "p/m",
      cap: 3,
      ceiling: 4,
      limit: 8,
      cooldownMs: 100,
    });
    expect(s.runs[0]!.concurrencyCeiling).toBe(4);
  });
});
