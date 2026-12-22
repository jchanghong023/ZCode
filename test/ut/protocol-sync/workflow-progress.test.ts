import { describe, expect, it } from "bun:test";
import { reduceWorkflowRunsState } from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-reducer.js";
import {
  WORKFLOW_RUNS_LIMITS,
  workflowRunSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs.js";
import { ref, replay } from "./workflow-fixtures.js";

const hole = (index: number, ordinal = 0) =>
  ref(`hole#${index.toString(16).padStart(8, "0")}`, ordinal);

describe("hole projection across progress events", () => {
  it("records a replacement plan even if the client did not see the historical hole stop", () => {
    const run = replay();
    run.send("run-launched", { phaseNames: ["Prepare", "Open", "Finish"], holes: [1] });
    run.send("run-started");
    run.send("hole-filled", {
      siteId: hole(1).siteId,
      phaseNames: ["Prepare", "Open", "Nested", "Finish"],
      holes: [2],
    });
    expect(run.run()).toMatchObject({
      phaseNames: ["Prepare", "Open", "Nested", "Finish"],
      phaseHoles: [2],
      status: "running",
    });
    expect(run.run()).not.toHaveProperty("holes");
    expect(run.run()).not.toHaveProperty("phaseAlongside");
  });

  it("marks an older fill as resolved even without a new plan, then retains only completed fills when the run stops", () => {
    const run = replay();
    run.send("run-launched", {
      phaseNames: ["Plan", "Check"],
      phaseAlongside: [[1], [0]],
      holes: [0, 1],
    });
    run.send("run-started");
    run.send("hole-reached", {
      instance: hole(0),
      name: "Plan",
      prompt: "Describe the plan",
      since: 40.9,
    });
    run.send("hole-reached", {
      instance: hole(1),
      name: "Check",
      type: "Validation",
      reachedAt: 44,
    });
    expect(run.run().holes?.[0]).toEqual({
      ...hole(0),
      state: "waiting",
      name: "Plan",
      prompt: "Describe the plan",
      since: 40,
    });
    run.send("hole-filled", { siteId: hole(0).siteId });
    expect(run.run().holes).toEqual([
      { ...hole(0), name: "Plan", state: "filled", since: 40 },
      { ...hole(1), name: "Check", state: "waiting", type: "Validation", since: 44 },
    ]);
    expect(run.run()).toMatchObject({
      phaseNames: ["Plan", "Check"],
      phaseAlongside: [[1], [0]],
      phaseHoles: [0, 1],
    });
    run.send("run-settled", { status: "stopped", resumable: true });
    expect(run.run().holes).toEqual([{ ...hole(0), name: "Plan", state: "filled", since: 40 }]);
    run.send("run-started");
    run.send("hole-reached", { instance: hole(1, 1), name: "Check", reachedAt: 60 });
    expect(run.run().holes).toEqual([
      { ...hole(0), name: "Plan", state: "filled", since: 40 },
      { ...hole(1, 1), name: "Check", state: "waiting", since: 60 },
    ]);
  });

  it("does not leave an old alongside edge pointing at a different stage after a fill in a capped phase plan", () => {
    const run = replay();
    const names = Array.from({ length: WORKFLOW_RUNS_LIMITS.maxPhases }, (_, i) => `Phase ${i}`);
    const last = names.length - 1;
    run.send("run-launched", {
      phaseNames: names,
      phaseAlongside: [[last]],
      holes: Array.from({ length: names.length }, (_, i) => i),
    });
    expect(run.run().phaseHoles?.at(-1)).toBe(last);
    run.send("run-started");
    const expanded = names.toSpliced(1, 0, "New nested phase");
    const nestingIndex = 1;
    run.send("hole-filled", {
      siteId: hole(0).siteId,
      phaseNames: expanded,
      holes: [nestingIndex, last + 1],
    });
    expect(run.run().phaseNames).toEqual(expanded.slice(0, -1));
    expect(run.run()).not.toHaveProperty("phaseAlongside");
    expect(run.run().phaseHoles).toEqual([nestingIndex]);
    expect(workflowRunSchema.safeParse(run.run()).success).toBe(true);
  });

  it("retains existing hole slots at capacity and can still update a repeated site", () => {
    const run = replay();
    run.send("run-started");
    const capped = WORKFLOW_RUNS_LIMITS.maxHoles;
    for (let i = 0; i < capped; i++) {
      run.send("hole-reached", { instance: hole(i), name: `Hole ${i}`, reachedAt: i + 20 });
    }
    const listed = run.run().holes;
    run.send("hole-reached", { instance: hole(capped), name: "Beyond the display limit" });
    expect(run.run().truncated).toBe(true);
    expect(run.run().holes).toEqual(listed);
    run.send("hole-reached", {
      instance: hole(0, 1),
      name: "Hole 0",
      prompt: "Try again",
      reachedAt: 100,
    });
    expect(run.run().holes).toHaveLength(capped);
    expect(run.run().holes?.[0]).toEqual({
      ...hole(0, 1),
      name: "Hole 0",
      state: "waiting",
      prompt: "Try again",
      since: 100,
    });
    expect(run.run().holes?.slice(1)).toEqual(listed?.slice(1));
  });
});

describe("workflow reducer replay and bounds", () => {
  it("accepts a late tool-call anchor on the matching run without regressing its watermark or updating another run", () => {
    const run = replay();
    run.send("run-started");
    run.send("run-started", {}, { runId: "other", toolCallId: "other-card" });
    run.send("phase-entered", { name: "Review", ordinal: 1 });
    const otherCard = run.run("other");
    const linked = reduceWorkflowRunsState(run.snapshot(), {
      runId: "workflow",
      toolCallId: "parent-tool",
      eventType: "log",
    });
    expect(linked?.runs[0]).toMatchObject({
      toolCallId: "parent-tool",
      currentPhase: "Review",
      lastEventSequence: 3,
    });
    expect(linked?.runs[1]).toBe(otherCard);
    expect(
      reduceWorkflowRunsState(linked ?? undefined, {
        runId: "workflow",
        toolCallId: "unrelated-tool",
        eventType: "log",
      }),
    ).toBeNull();
  });

  it("only resolves the addressed escalation, with overflow and text bounds reflected in the pending list", () => {
    const run = replay();
    run.send("run-started");
    const { maxPendingQuestions, maxQuestionLength } = WORKFLOW_RUNS_LIMITS;
    const question = `${"q".repeat(maxQuestionLength)}?`;
    run.send("escalation-raised", { qid: "q0", question, context: "Keep this context" });
    for (let i = 1; i <= maxPendingQuestions; i++) {
      run.send("escalation-raised", { qid: `q${i}`, question: `Problem ${i}` });
    }
    expect(run.run().truncated).toBe(true);
    expect(run.run().pendingQuestions).toHaveLength(maxPendingQuestions);
    expect(run.run().pendingQuestions?.[0]).toEqual({
      qid: "q0",
      question: `${question.slice(0, maxQuestionLength - 1)}…`,
      context: "Keep this context",
    });
    const current = run.snapshot();
    for (const payload of [{}, { qid: "not-pending" }]) {
      expect(
        reduceWorkflowRunsState(current, {
          runId: "workflow",
          eventType: "escalation-resolved",
          payload,
          sequence: run.run().lastEventSequence,
        }),
      ).toBeNull();
    }
    run.send("escalation-resolved", { qid: "q0", answer: "Private answer in transcript only" });
    expect(run.run().pendingQuestions).toEqual(
      Array.from({ length: maxPendingQuestions - 1 }, (_, i) => ({
        qid: `q${i + 1}`,
        question: `Problem ${i + 1}`,
      })),
    );
  });

  it("keeps existing report slots updatable after the report table is full", () => {
    const run = replay();
    run.send("run-started");
    const limit = WORKFLOW_RUNS_LIMITS.maxReports;
    for (let i = 0; i <= limit; i++) {
      run.send("report", { instance: ref("result", i), item: `result ${i}` });
    }
    expect(run.run().truncated).toBe(true);
    expect(run.run().reports?.map((report) => report.ordinal)).toEqual(
      Array.from({ length: limit }, (_, i) => i),
    );
    run.send("report", { instance: ref("result"), item: "revised result" });
    expect(run.run().reports?.[0]).toEqual({ ...ref("result"), preview: "revised result" });
    expect(run.run().reports?.at(-1)?.preview).toBe(`result ${limit - 1}`);
    expect(run.run().nodes).toEqual([]);
  });
});
