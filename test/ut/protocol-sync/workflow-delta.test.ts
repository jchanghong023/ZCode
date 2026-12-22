import { describe, expect, it } from "bun:test";
import {
  conversationDeltaSchema,
  type WorkflowRunUpdatedDelta,
} from "../../../packages/shared/src/zcode-protocol-v4/delta.js";
import {
  applyWorkflowRunUpdated,
  diffWorkflowRunsState,
  mergeWorkflowRunUpdates,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-delta.js";
import {
  WORKFLOW_RUNS_LIMITS,
  type WorkflowRunsState,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs.js";
import { ref, replay } from "./workflow-fixtures.js";

function wireUpdate(
  prior: WorkflowRunsState | undefined,
  next: WorkflowRunsState,
): WorkflowRunUpdatedDelta {
  const updates = diffWorkflowRunsState(prior, next);
  expect(updates).toHaveLength(1);
  const update = conversationDeltaSchema.parse(JSON.parse(JSON.stringify(updates[0])));
  if (update.op !== "workflowRun.updated")
    throw new Error(`Expected a workflow update, got ${update.op}`);
  return update;
}

describe("workflow delta with producer and client on separate snapshots", () => {
  it("births an empty run and sends only newly appended rows even when journal reconstruction changes all references", () => {
    const producer = replay();
    const empty = producer.send("run-started");
    const birth = wireUpdate(undefined, empty);
    expect(birth).not.toHaveProperty("actors");
    expect(birth).not.toHaveProperty("nodes");
    let client = applyWorkflowRunUpdated(undefined, birth);
    expect(JSON.stringify(client)).toBe(JSON.stringify(empty));
    const actor = ref("helper");
    const added = producer.send("actor-created", { actor, name: "Reviewer" });
    client = applyWorkflowRunUpdated(client, wireUpdate(empty, added));
    const first = producer.send("node-queued", { actor, instance: ref("ask"), kind: "ask" });
    client = applyWorkflowRunUpdated(client, wireUpdate(added, first));
    const second = producer.send("node-queued", { actor, instance: ref("ask", 1), kind: "ask" });
    const rebuilt = structuredClone(second);
    const append = wireUpdate(first, rebuilt);
    expect(append.nodes).toEqual([expect.objectContaining({ ...ref("ask", 1), phase: "queued" })]);
    expect(append).not.toHaveProperty("actors");
    expect(append).not.toHaveProperty("removedNodes");
    expect(JSON.stringify(applyWorkflowRunUpdated(client, append))).toBe(JSON.stringify(second));
  });

  it("does not fabricate an unknown run or regress revision when a delayed partial update has no baseline", () => {
    const producer = replay("missing");
    const previous = producer.send("run-started");
    const change = producer.send("phase-entered", { name: "Planning", ordinal: 1 });
    const delayed = wireUpdate(previous, change);
    const other = replay("kept");
    other.send("run-started");
    other.send("actor-created", { actor: ref("helper") });
    const newer = other.send("report", { instance: ref("output"), item: "keep me" });
    const result = applyWorkflowRunUpdated(newer, delayed);
    expect(result).toBe(newer);
    expect(result.runs.map((run) => run.runId)).toEqual(["kept"]);
    expect(result.runs[0]?.reports?.[0]?.preview).toBe("keep me");
    expect(result.revision).toBe(3);
  });

  it("drops an ephemeral upsert across resume and still delivers the restart and header clears to the client", () => {
    const producer = replay();
    producer.send("run-started");
    const { maxReports } = WORKFLOW_RUNS_LIMITS;
    for (let i = 0; i <= maxReports; i++) {
      producer.send("report", { instance: ref("result", i), item: `Report ${i}` });
    }
    const baseline = producer.snapshot();
    const actor = ref("reviewer");
    const hasActor = producer.send("actor-created", { actor });
    const hasNode = producer.send("node-queued", { actor, instance: ref("ask") });
    const stopped = producer.send("run-settled", { status: "stopped", resumable: true });
    const restarted = producer.send("run-started");
    const beforeRestart = mergeWorkflowRunUpdates(
      mergeWorkflowRunUpdates(wireUpdate(baseline, hasActor), wireUpdate(hasActor, hasNode)),
      wireUpdate(hasNode, stopped),
    );
    const coalesced = mergeWorkflowRunUpdates(beforeRestart, wireUpdate(stopped, restarted));
    expect(coalesced).toMatchObject({
      removedActors: [actor],
      removedNodes: [ref("ask")],
      cleared: expect.arrayContaining(["resumable", "truncated"]),
    });
    expect(coalesced).not.toHaveProperty("actors");
    expect(coalesced).not.toHaveProperty("nodes");
    const decoded = conversationDeltaSchema.parse(JSON.parse(JSON.stringify(coalesced)));
    if (decoded.op !== "workflowRun.updated") throw new Error("Expected a workflow update");
    expect(JSON.stringify(applyWorkflowRunUpdated(baseline, decoded))).toBe(
      JSON.stringify(restarted),
    );
  });
});
