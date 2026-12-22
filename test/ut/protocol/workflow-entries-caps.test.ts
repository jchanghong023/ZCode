import { describe, expect, it } from "bun:test";
import {
  boundedActorName,
  boundedPhaseName,
  boundedSessionId,
  boundedSiteId,
  nonEmptyString,
  workflowActorEntry,
  workflowInstanceRef,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-entries.js";
import { WORKFLOW_RUNS_LIMITS } from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs.js";
import {
  countUnlistedInstance,
  discountUnlistedInstance,
  evictForEntryBudget,
  workflowRunStepCounts,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-caps.js";
import {
  upsertBoundedByInstance,
  upsertBoundedByQid,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-tables.js";
import {
  readRunIdField,
  readWorkflowRunStopReason,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-lineage.js";
import { makeActor, makeNode, makeRun } from "./helpers.js";

describe("bounded readers (schema-shaped producer bounds)", () => {
  it("nonEmptyString / boundedSiteId", () => {
    expect(nonEmptyString("a")).toBe("a");
    expect(nonEmptyString("")).toBeUndefined();
    expect(nonEmptyString(3)).toBeUndefined();
    expect(nonEmptyString(null)).toBeUndefined();
    expect(boundedSiteId("s".repeat(64))).toBe("s".repeat(64));
    expect(boundedSiteId("s".repeat(65))).toBeUndefined();
    expect(boundedSiteId("")).toBeUndefined();
  });

  it("actor/phase names truncate; session ids over the bound drop instead of truncating", () => {
    const longName = "n".repeat(200);
    expect(boundedActorName(longName)).toBe("n".repeat(WORKFLOW_RUNS_LIMITS.maxActorNameLength));
    expect(boundedActorName(undefined)).toBeUndefined();
    expect(boundedPhaseName("p".repeat(200))?.length).toBe(WORKFLOW_RUNS_LIMITS.maxPhaseNameLength);
    expect(boundedSessionId("s".repeat(256))).toBe("s".repeat(256));
    expect(boundedSessionId("s".repeat(257))).toBeUndefined();
    expect(boundedSessionId(42)).toBeUndefined();
  });

  it("workflowInstanceRef requires bounded siteId and non-negative integer ordinal", () => {
    expect(workflowInstanceRef({ siteId: "s", ordinal: 0 })).toEqual({ siteId: "s", ordinal: 0 });
    for (const bad of [
      null,
      undefined,
      [],
      "x",
      { siteId: "s" },
      { ordinal: 1 },
      { siteId: "", ordinal: 1 },
      { siteId: "s", ordinal: -1 },
      { siteId: "s", ordinal: 1.5 },
      { siteId: "s", ordinal: "1" },
      { siteId: "s".repeat(65), ordinal: 1 },
    ]) {
      expect(workflowInstanceRef(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("workflowActorEntry mints a waiting actor, omitting unreadable fields", () => {
    const entry = workflowActorEntry(
      { siteId: "s", ordinal: 2 },
      "reader",
      "phaseA",
      "sess-1",
      "p/m",
    );
    expect(entry).toEqual({
      siteId: "s",
      ordinal: 2,
      name: "reader",
      sessionId: "sess-1",
      phaseName: "phaseA",
      model: "p/m",
      status: "waiting",
    });
    const sparse = workflowActorEntry({ siteId: "s", ordinal: 0 }, "", undefined, undefined, 42);
    expect(sparse).toEqual({ siteId: "s", ordinal: 0, status: "waiting" });
    // Overlong model dropped whole, not truncated.
    const over = workflowActorEntry(
      { siteId: "s", ordinal: 0 },
      "n",
      undefined,
      undefined,
      "m".repeat(300),
    );
    expect(over.model).toBeUndefined();
    const longName = workflowActorEntry(
      { siteId: "s", ordinal: 0 },
      "n".repeat(300),
      undefined,
      undefined,
      undefined,
    );
    expect(longName.name?.length).toBe(128);
  });

  it("lineage readers: run id bound is drop-not-truncate; stop reason is a whitelist", () => {
    expect(readRunIdField("r".repeat(128))).toBe("r".repeat(128));
    expect(readRunIdField("r".repeat(129))).toBeUndefined();
    expect(readRunIdField("")).toBeUndefined();
    expect(readRunIdField(9)).toBeUndefined();
    for (const reason of ["user", "model", "provider", "interrupted", "superseded"]) {
      expect(readWorkflowRunStopReason(reason)).toBe<typeof reason>(reason);
    }
    for (const bad of ["cancelled", "USER", "", 1, undefined, null]) {
      expect(readWorkflowRunStopReason(bad)).toBeUndefined();
    }
  });
});

describe("bounded upserts", () => {
  it("updates existing entries in place even at the limit; rejects new ones at limit", () => {
    const list = [makeNode({ ordinal: 0, phase: "queued" })];
    const updated = upsertBoundedByInstance(list, makeNode({ ordinal: 0, phase: "settled" }), 1);
    expect(updated).toEqual({
      list: [makeNode({ ordinal: 0, phase: "settled" })],
      truncated: false,
    });
    const rejected = upsertBoundedByInstance(list, makeNode({ ordinal: 1 }), 1);
    expect(rejected.truncated).toBe(true);
    expect(rejected.list).toEqual(list);
    expect(rejected.list).not.toBe(list); // copy, input untouched
    expect(list).toHaveLength(1);
  });

  it("admitNew:false rejects new keys but still updates existing ones", () => {
    const list = [makeActor({ ordinal: 0 })];
    expect(
      upsertBoundedByInstance(list, makeActor({ ordinal: 1 }), 10, { admitNew: false }).truncated,
    ).toBe(true);
    const upd = upsertBoundedByInstance(list, makeActor({ ordinal: 0, name: "x" }), 10, {
      admitNew: false,
    });
    expect(upd.truncated).toBe(false);
    expect(upd.list[0]?.name).toBe("x");
    // Distinct ordinal with same site prefix must not collide.
    const two = upsertBoundedByInstance(list, makeActor({ ordinal: 10 }), 10);
    expect(two.list).toHaveLength(2);
  });

  it("qid upsert keys on qid only", () => {
    const q = { qid: "q1", question: "why?" };
    const first = upsertBoundedByQid([], q, 2);
    expect(first.truncated).toBe(false);
    const again = upsertBoundedByQid(first.list, { qid: "q1", question: "changed" }, 1);
    expect(again.list).toEqual([{ qid: "q1", question: "changed" }]);
    expect(upsertBoundedByQid(again.list, { qid: "q2", question: "?" }, 1).truncated).toBe(true);
  });
});

describe("countUnlistedInstance", () => {
  const usage = { spentTokens: 0, nodesUsed: 0 };

  it("is inert unless rejected and advancing the watermark", () => {
    expect(
      countUnlistedInstance(usage, {
        rejected: false,
        advancesWaterMark: true,
        eventType: "node-queued",
        cached: false,
      }),
    ).toBe(usage);
    expect(
      countUnlistedInstance(usage, {
        rejected: true,
        advancesWaterMark: false,
        eventType: "node-queued",
        cached: false,
      }),
    ).toBe(usage);
  });

  it("counts births (queued, cached-settled) and plain settlements; ignores mid-phase events", () => {
    expect(
      countUnlistedInstance(usage, {
        rejected: true,
        advancesWaterMark: true,
        eventType: "node-queued",
        cached: false,
      }),
    ).toEqual({ spentTokens: 0, nodesUsed: 0, nodesUnlisted: 1 });
    expect(
      countUnlistedInstance(usage, {
        rejected: true,
        advancesWaterMark: true,
        eventType: "node-settled",
        cached: true,
      }),
    ).toEqual({ spentTokens: 0, nodesUnlisted: 1, nodesUnlistedSettled: 1, nodesUsed: 0 });
    expect(
      countUnlistedInstance(usage, {
        rejected: true,
        advancesWaterMark: true,
        eventType: "node-settled",
        cached: false,
      }),
    ).toEqual({ spentTokens: 0, nodesUsed: 0, nodesUnlistedSettled: 1 });
    expect(
      countUnlistedInstance(usage, {
        rejected: true,
        advancesWaterMark: true,
        eventType: "node-executing",
        cached: false,
      }),
    ).toBe(usage);
    // Accumulates on top of existing counters.
    const withOne = countUnlistedInstance(usage, {
      rejected: true,
      advancesWaterMark: true,
      eventType: "node-queued",
      cached: false,
    });
    expect(
      countUnlistedInstance(withOne, {
        rejected: true,
        advancesWaterMark: true,
        eventType: "node-settled",
        cached: false,
      }).nodesUnlistedSettled,
    ).toBe(1);
  });

  it("discountUnlistedInstance decrements, clamps at zero and drops the key at zero", () => {
    expect(discountUnlistedInstance(usage)).toBe(usage);
    expect(
      discountUnlistedInstance({ ...usage, nodesUnlisted: 3, nodesUnlistedSettled: 2 }),
    ).toEqual({
      spentTokens: 0,
      nodesUsed: 0,
      nodesUnlisted: 2,
      nodesUnlistedSettled: 2,
    });
    expect(discountUnlistedInstance({ ...usage, nodesUnlisted: 1 })).toEqual(usage);
    expect("nodesUnlisted" in discountUnlistedInstance({ ...usage, nodesUnlisted: 1 })).toBe(false);
  });
});

describe("evictForEntryBudget + step counts", () => {
  const filler = (n: number) => Array.from({ length: n }, (_, i) => makeNode({ ordinal: i }));

  it("returns the identical array at/under budget", () => {
    const runs = [makeRun({ nodes: filler(3) })];
    expect(evictForEntryBudget(runs, "run-1")).toBe(runs);
  });

  it("evicts oldest terminal runs first, sparing live runs and the event run", () => {
    const budget = WORKFLOW_RUNS_LIMITS.maxTotalEntries;
    const old = makeRun({ runId: "old", status: "completed", nodes: filler(100) });
    const live = makeRun({ runId: "live", status: "running", nodes: filler(budget) });
    const event = makeRun({ runId: "event", status: "completed", nodes: filler(100) });
    const runs = [old, live, event];
    const out = evictForEntryBudget(runs, "event");
    expect(out.map((r) => r.runId)).toEqual(["live", "event"]);
    expect(out).not.toBe(runs);
  });

  it("stays over budget rather than evicting a live run or the event run", () => {
    const budget = WORKFLOW_RUNS_LIMITS.maxTotalEntries;
    const live = makeRun({
      runId: "live",
      status: "pending",
      actors: filler(10) as never,
      nodes: filler(budget + 5),
    });
    const out = evictForEntryBudget([live], "live");
    expect(out).toEqual([live]);
  });

  it("workflowRunStepCounts adds listed and unlisted", () => {
    const run = makeRun({
      nodes: [
        makeNode({ ordinal: 0, phase: "settled" }),
        makeNode({ ordinal: 1, phase: "executing" }),
        makeNode({ ordinal: 2, phase: "settled" }),
      ],
      usage: { spentTokens: 0, nodesUsed: 3, nodesUnlisted: 5, nodesUnlistedSettled: 2 },
    });
    expect(workflowRunStepCounts(run)).toEqual({ total: 8, settled: 4 });
    expect(workflowRunStepCounts(makeRun())).toEqual({ total: 0, settled: 0 });
  });
});
