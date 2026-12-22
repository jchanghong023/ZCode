import { describe, expect, it } from "bun:test";
import { workflowRunStepCounts } from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-caps.js";
import { diffWorkflowRunsState } from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-delta.js";
import { reduceWorkflowRunsState } from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-reducer.js";
import { WORKFLOW_RUNS_LIMITS } from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs.js";
import { ref, replay, type InstanceRef, type WorkflowReplay } from "./workflow-fixtures.js";

const { maxActors, maxNodes } = WORKFLOW_RUNS_LIMITS;

function actorFiller(run: WorkflowReplay, count: number) {
  for (let i = 0; i < count; i++) run.send("actor-created", { actor: ref("unassigned", i) });
}

let fullActorTable: WorkflowReplay | undefined;

function replayWithFullActorTable(): WorkflowReplay {
  if (!fullActorTable) {
    const run = replay();
    run.send("run-started");
    actorFiller(run, maxActors);
    fullActorTable = run;
  }
  return fullActorTable.fork();
}

function ask(actor: InstanceRef, ordinal = 0, phaseName = "Work") {
  return { actor, instance: ref("ask", ordinal), kind: "ask", phaseName };
}

function world(ordinal: number, phaseName = "Read") {
  return { instance: ref("world", ordinal), kind: "world-read", phaseName };
}

describe("workflow run seating at the display limit", () => {
  it("seats dispatched work by evicting the last idle group, without hiding live work or claiming queued work settled", () => {
    const run = replay();
    run.send("run-started");
    const active = ref("working");
    const firstIdle = ref("earlier");
    const lastIdle = ref("later");
    const incoming = ref("overflow");
    run.send("actor-created", { actor: active });
    run.send("node-queued", ask(active, 0));
    run.send("node-dispatched", ask(active, 0));
    run.send("node-executing", { instance: ref("ask") });
    run.send("actor-created", { actor: firstIdle, phaseName: "Earlier" });
    run.send("node-queued", ask(firstIdle, 1));
    run.send("actor-created", { actor: lastIdle, phaseName: "Later" });
    run.send("node-settled", { ...ask(lastIdle, 2, "History"), cached: true, outcome: "ok" });
    run.send("node-queued", ask(lastIdle, 3, "Never started"));
    actorFiller(run, maxActors - 3);
    run.send("actor-created", { actor: incoming, phaseName: "Incoming" });
    const beforeDispatch = run.send("node-queued", ask(incoming, 4));
    expect(run.run().actors.some((actor) => actor.siteId === "overflow")).toBe(false);
    expect(workflowRunStepCounts(run.run())).toEqual({ total: 5, settled: 1 });
    const dispatched = run.send(
      "node-dispatched",
      {
        ...ask(incoming, 4),
        actorName: "Recovered",
        actorPhaseName: "Incoming",
      },
      { actorSessionId: "worker-transcript" },
    );
    expect(run.run().actors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ...active, status: "running" }),
        expect.objectContaining({ ...firstIdle, status: "waiting" }),
        expect.objectContaining({
          ...incoming,
          status: "waiting",
          name: "Recovered",
          sessionId: "worker-transcript",
        }),
      ]),
    );
    expect(run.run().actors).not.toContainEqual(expect.objectContaining(lastIdle));
    expect(run.run().nodes.map((node) => node.ordinal)).toEqual([0, 1, 4]);
    expect(run.run().unlistedByPhase).toEqual([
      { phaseName: "Later", actors: 1, settled: 0 },
      { phaseName: "History", actors: 0, settled: 1 },
    ]);
    expect(run.run().usage).toEqual({
      spentTokens: 0,
      nodesUsed: 2,
      nodesUnlisted: 2,
      nodesUnlistedSettled: 1,
    });
    expect(workflowRunStepCounts(run.run())).toEqual({ total: 5, settled: 1 });
    const ops = diffWorkflowRunsState(beforeDispatch, dispatched);
    expect(ops).toEqual([
      expect.objectContaining({
        op: "workflowRun.updated",
        removedActors: [lastIdle],
        removedNodes: [ref("ask", 2), ref("ask", 3)],
        actors: [expect.objectContaining(incoming)],
        nodes: [expect.objectContaining({ ordinal: 4, phase: "dispatched" })],
      }),
    ]);
    expect(
      reduceWorkflowRunsState(dispatched, {
        runId: "workflow",
        sequence: run.run().lastEventSequence,
        eventType: "node-dispatched",
        payload: ask(incoming, 4),
      }),
    ).toBeNull();
  });

  it("selects a healthy finished group in the most crowded birth phase, then falls back to failed groups", () => {
    const run = replay();
    run.send("run-started");
    const outcomes = ["failed", "ok", "ok", "ok"] as const;
    outcomes.forEach((outcome, i) => {
      const actor = ref("finished", i);
      run.send("actor-created", {
        actor,
        phaseName: ["Failed", "Sparse", "Crowded", "Crowded"][i],
      });
      run.send("node-settled", { ...ask(actor, i, "Results"), cached: true, outcome });
    });
    actorFiller(run, maxActors - outcomes.length);
    for (const [ordinal, expectedVictim] of [2, 1, 3, 0].entries()) {
      run.send("actor-created", { actor: ref("new", ordinal), phaseName: "New" });
      expect(run.run().actors).not.toContainEqual(
        expect.objectContaining(ref("finished", expectedVictim)),
      );
      expect(run.run().nodes).not.toContainEqual(
        expect.objectContaining(ref("ask", expectedVictim)),
      );
      expect(run.run().actors.at(-1)).toMatchObject(ref("new", ordinal));
    }
    expect(run.run().unlistedByPhase).toContainEqual({
      phaseName: "Failed",
      actors: 1,
      actorsSettled: 1,
      actorsFailed: 1,
      settled: 0,
    });
    expect(run.run().unlistedByPhase).toContainEqual({
      phaseName: "Results",
      actors: 0,
      settled: 4,
    });
    expect(workflowRunStepCounts(run.run())).toEqual({ total: 4, settled: 4 });
  });

  it("evicts a settled world-read for a newly queued node, leaving owned history and live work on the card", () => {
    const run = replay();
    run.send("run-started");
    const owner = ref("collector");
    run.send("actor-created", { actor: owner });
    run.send("node-settled", { ...ask(owner), cached: true, outcome: "ok" });
    run.send("node-settled", { ...world(0, "Failed read"), cached: true, outcome: "failed" });
    run.send("node-settled", { ...world(1), cached: true, outcome: "ok" });
    for (let i = 2; i < maxNodes - 1; i++) run.send("node-queued", world(i));
    expect(run.run().nodes).toHaveLength(maxNodes);
    expect(run.run().usage).not.toHaveProperty("nodesUnlisted");
    run.send("node-queued", world(maxNodes));
    expect(run.run().nodes).not.toContainEqual(expect.objectContaining(ref("world", 1)));
    expect(run.run().nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ...ref("world"), outcome: "failed" }),
        expect.objectContaining({ ...ref("ask"), phase: "settled" }),
        expect.objectContaining({ ...ref("world", maxNodes), phase: "queued" }),
      ]),
    );
    expect(run.run().actors).toEqual([expect.objectContaining(owner)]);
    expect(run.run().unlistedByPhase).toEqual([{ phaseName: "Read", actors: 0, settled: 1 }]);
    expect(workflowRunStepCounts(run.run())).toEqual({ total: maxNodes + 1, settled: 3 });
  });

  it("gives a queued ask room by evicting both rows of a different completed actor as one group", () => {
    const run = replay();
    run.send("run-started");
    const owner = ref("continuing");
    const finished = ref("finished");
    run.send("actor-created", { actor: owner, phaseName: "Continues" });
    run.send("actor-created", { actor: finished, phaseName: "Done" });
    run.send("node-settled", { ...ask(owner, 0), cached: true, outcome: "ok" });
    run.send("node-settled", { ...ask(finished, 1, "First ask"), cached: true, outcome: "ok" });
    run.send("node-settled", { ...ask(finished, 2, "Second ask"), cached: true, outcome: "ok" });
    for (let i = 0; i < maxNodes - 3; i++) run.send("node-queued", world(i));
    run.send("node-queued", ask(owner, 3));
    expect(run.run().actors).toEqual([expect.objectContaining({ ...owner, status: "waiting" })]);
    expect(run.run().nodes).not.toContainEqual(expect.objectContaining(ref("ask", 1)));
    expect(run.run().nodes).not.toContainEqual(expect.objectContaining(ref("ask", 2)));
    expect(run.run().nodes[0]).toMatchObject({ ...ref("ask"), phase: "settled" });
    expect(run.run().nodes.at(-1)).toMatchObject({ ...ref("ask", 3), phase: "queued" });
    expect(run.run().unlistedByPhase).toEqual([
      { phaseName: "Done", actors: 1, actorsSettled: 1, settled: 0 },
      { phaseName: "First ask", actors: 0, settled: 1 },
      { phaseName: "Second ask", actors: 0, settled: 1 },
    ]);
    expect(workflowRunStepCounts(run.run())).toEqual({ total: maxNodes + 1, settled: 3 });
  });

  it("on dispatch trades a node from an idle group when the incoming actor already has a slot", () => {
    const run = replay();
    run.send("run-started");
    const idle = ref("idle");
    const untouched = ref("unassigned");
    const incoming = ref("incoming");
    run.send("actor-created", { actor: idle, phaseName: "Idle" });
    run.send("actor-created", { actor: untouched, phaseName: "Other" });
    run.send("actor-created", { actor: incoming, phaseName: "Incoming" });
    run.send("node-queued", ask(idle));
    for (let i = 0; i < maxNodes - 1; i++) run.send("node-queued", world(i));
    const task = ask(incoming, 1);
    run.send("node-queued", task);
    expect(run.run().nodes[0]).toMatchObject(ref("ask"));
    expect(run.run().nodes).not.toContainEqual(expect.objectContaining(task.instance));
    run.send("node-dispatched", task);
    expect(run.run().actors.map((actor) => actor.siteId)).toEqual(["unassigned", "incoming"]);
    expect(run.run().nodes.at(-1)).toMatchObject({
      ...task.instance,
      actorSiteId: incoming.siteId,
      phase: "dispatched",
    });
    expect(run.run().unlistedByPhase).toEqual([{ phaseName: "Idle", actors: 1, settled: 0 }]);
    expect(run.run().usage).not.toHaveProperty("nodesUnlistedSettled");
    expect(workflowRunStepCounts(run.run())).toEqual({ total: maxNodes + 1, settled: 0 });
  });

  it("when a full table cannot give away the incoming actor's group, dispatch trades its oldest settled node and is idempotent", () => {
    const run = replay();
    run.send("run-started");
    const owner = ref("worker");
    run.send("actor-created", { actor: owner });
    for (const ordinal of [0, 1]) {
      run.send("node-settled", { ...ask(owner, ordinal), cached: true, outcome: "ok" });
    }
    for (let i = 0; i < maxNodes - 2; i++) run.send("node-queued", world(i));
    const incoming = ask(owner, 2);
    run.send("node-queued", incoming);
    expect(run.run().actors).toEqual([expect.objectContaining({ ...owner, status: "completed" })]);
    expect(run.run().nodes).not.toContainEqual(expect.objectContaining(incoming.instance));
    expect(run.run().usage).toMatchObject({ nodesUsed: 0, nodesUnlisted: 1 });
    run.send("node-dispatched", incoming);
    expect(run.run().nodes).not.toContainEqual(expect.objectContaining(ref("ask")));
    expect(run.run().nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ...ref("ask", 1), phase: "settled" }),
        expect.objectContaining({ ...incoming.instance, phase: "dispatched" }),
      ]),
    );
    expect(run.run().actors).toEqual([expect.objectContaining({ ...owner, status: "waiting" })]);
    expect(run.run().usage).toMatchObject({
      nodesUsed: 1,
      nodesUnlisted: 1,
      nodesUnlistedSettled: 1,
    });
    const status = run.send("node-dispatched", incoming);
    expect(run.run().usage.nodesUsed).toBe(1);
    expect(workflowRunStepCounts(run.run())).toEqual({ total: maxNodes + 1, settled: 2 });
    expect(
      reduceWorkflowRunsState(status, {
        runId: "workflow",
        eventType: "node-queued",
        payload: ask(owner),
        sequence: 3,
      }),
    ).toBeNull();
  });

  it("rolls back a tentative zero-node actor eviction if there is no node seat, then activates after a read settles", () => {
    const run = replayWithFullActorTable();
    for (let i = 0; i < maxNodes; i++) run.send("node-queued", world(i));
    const incoming = ref("overflow");
    run.send("actor-created", { actor: incoming, phaseName: "Incoming" });
    const task = ask(incoming);
    run.send("node-queued", task);
    const before = run.run();
    run.send("node-dispatched", { ...task, actorPhaseName: "Incoming" });
    expect(run.run().actors).toEqual(before.actors);
    expect(run.run().nodes).toEqual(before.nodes);
    expect(run.run().unlistedByPhase).toEqual(before.unlistedByPhase);
    expect(run.run().usage.nodesUsed).toBe(1);
    run.send("node-settled", { ...task, outcome: "ok" });
    run.send("node-settled", { ...world(0), outcome: "ok" });
    const nextTask = ask(incoming, 1);
    run.send("node-queued", nextTask);
    run.send("node-dispatched", { ...nextTask, actorPhaseName: "Incoming" });
    expect(run.run().actors.at(-1)).toMatchObject({ ...incoming, status: "waiting" });
    expect(run.run().actors).not.toContainEqual(
      expect.objectContaining(ref("unassigned", maxActors - 1)),
    );
    expect(run.run().nodes.at(-1)).toMatchObject({ ...nextTask.instance, phase: "dispatched" });
    expect(run.run().nodes[0]).toMatchObject(ref("world", 1));
    expect(run.run().unlistedByPhase).toEqual([
      { actors: 1, settled: 0 },
      { phaseName: "Read", actors: 0, settled: 1 },
    ]);
  });

  it("does not evict live or queued work to display cached results and removes the otherwise orphaned badge", () => {
    const run = replay();
    run.send("run-started");
    const orphan = ref("cached-actor");
    run.send("actor-created", { actor: orphan, phaseName: "Agent birth" });
    for (let i = 0; i < maxNodes; i++) run.send("node-queued", world(i));
    const filled = run.run().nodes;
    run.send("node-settled", { ...ask(orphan, 0, "Cached ask"), cached: true, outcome: "ok" });
    run.send("node-settled", { ...world(maxNodes, "Cached read"), cached: true, outcome: "ok" });
    expect(run.run().nodes).toEqual(filled);
    expect(run.run().actors).toEqual([]);
    expect(run.run().unlistedByPhase).toEqual([
      { phaseName: "Cached ask", actors: 0, settled: 1 },
      { phaseName: "Agent birth", actors: 1, actorsSettled: 1, settled: 0 },
      { phaseName: "Cached read", actors: 0, settled: 1 },
    ]);
    expect(workflowRunStepCounts(run.run())).toEqual({ total: maxNodes + 2, settled: 2 });
  });

  it("counts off-table cached results in each node's phase without double-counting their missing actor", () => {
    const run = replayWithFullActorTable();
    const missing = ref("overflow");
    run.send("actor-created", { actor: missing, phaseName: "Birth" });
    run.send("node-settled", { ...ask(missing, 1, "First"), cached: true, outcome: "ok" });
    const current = run.send("node-settled", {
      ...ask(missing, 2, "Second"),
      cached: true,
      outcome: "failed",
    });
    expect(run.run().nodes).toEqual([]);
    expect(run.run().unlistedByPhase).toEqual([
      { phaseName: "Birth", actors: 1, settled: 0 },
      { phaseName: "First", actors: 0, settled: 1 },
      { phaseName: "Second", actors: 0, settled: 1 },
    ]);
    expect(workflowRunStepCounts(run.run())).toEqual({ total: 2, settled: 2 });
    expect(
      reduceWorkflowRunsState(current, {
        runId: "workflow",
        eventType: "node-settled",
        sequence: run.run().lastEventSequence,
        payload: { ...ask(missing, 2, "Second"), cached: true, outcome: "failed" },
      }),
    ).toBeNull();
  });
});
