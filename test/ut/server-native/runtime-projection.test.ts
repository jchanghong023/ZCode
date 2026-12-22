import { describe, expect, it } from "bun:test";
import type { PlanState, QueueItem, WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import {
  SessionRuntime,
  buildConversationSnapshot,
  isListedSession,
  projectSessionConfig,
  projectSessionExecution,
  projectSessionQueue,
  workspaceKeyOf,
  workspaceRefOf,
  type SessionRecord,
} from "../../../packages/server/src/native/runtime.js";
import { makeSession } from "./helpers.js";

const ws = { workspacePath: "/tmp/project-alpha" };

function queueItem(admissionSeq: number, text: string): QueueItem {
  return {
    attachments: [],
    sourceCommandId: `cmd-${admissionSeq}`,
    queueItemId: `input-${admissionSeq}`,
    clientId: "client-1",
    kind: "sendText",
    text,
    delivery: { requested: "queue", admitted: "queue" },
    order: { admissionSeq, queuePosition: 99 },
    steer: { state: "notRequested" },
    dispatch: { state: "queued" },
    admittedAt: 1_700_000_000_000 + admissionSeq,
  };
}

function textRow(rowId: number): WireConversationRow {
  return {
    kind: "assistantText",
    rowId,
    turnId: "turn-1",
    createdAt: 1_700_000_000_000 + rowId,
    createdAtSeq: rowId,
    text: `row-${rowId}`,
    state: "complete",
  };
}

describe("workspace identity", () => {
  it("derives a stable identity from the resolved path and keeps an explicit identity", () => {
    const derived = workspaceKeyOf(ws);
    expect(derived).toMatch(/^workspace:[a-f0-9]{64}$/);
    expect(workspaceKeyOf({ workspacePath: "/tmp/project-alpha" })).toBe(derived);
    expect(workspaceKeyOf({ workspacePath: "/tmp/project-beta" })).not.toBe(derived);
    expect(workspaceKeyOf({ ...ws, workspaceIdentity: "project:one" })).toBe("project:one");
    // Blank identity falls back to the derived one instead of becoming an empty key.
    expect(workspaceKeyOf({ ...ws, workspaceIdentity: "   " })).toBe(derived);
  });

  it("workspaceRefOf stamps the key without mutating the input ref", () => {
    const ref = { workspacePath: "/tmp/project-alpha" };
    const stamped = workspaceRefOf(ref);
    expect(stamped).toEqual({
      workspacePath: "/tmp/project-alpha",
      workspaceIdentity: workspaceKeyOf(ws),
    });
    expect(ref).toEqual({ workspacePath: "/tmp/project-alpha" });
    expect(workspaceRefOf({ ...ws, workspaceIdentity: "project:one" })).toEqual({
      workspacePath: "/tmp/project-alpha",
      workspaceIdentity: "project:one",
    });
  });
});

describe("SessionRuntime identifiers", () => {
  it("mints unique session ids and log epochs", () => {
    const runtime = new SessionRuntime();
    const ids = new Set(Array.from({ length: 64 }, () => runtime.newSessionId()));
    const epochs = new Set(Array.from({ length: 64 }, () => runtime.newLogEpoch()));
    expect(ids.size).toBe(64);
    expect(epochs.size).toBe(64);
    expect([...ids][0]).toMatch(/^sess_/);
    expect([...epochs][0]).toMatch(/^epoch-/);
  });
});

describe("projectSessionQueue", () => {
  it("renumbers queue positions in admission order and preserves admissionSeq", () => {
    const session: SessionRecord = makeSession(ws, {
      queuedInputs: [
        { item: queueItem(7, "first"), actor: "a" },
        { item: queueItem(3, "second"), actor: "b" },
        { item: queueItem(12, "third"), actor: "a" },
      ],
    });
    const queue = projectSessionQueue(session);
    expect(queue.autoDrain).toBe(true);
    expect(
      queue.items.map((item) => [item.text, item.order.admissionSeq, item.order.queuePosition]),
    ).toEqual([
      ["first", 7, 0],
      ["second", 3, 1],
      ["third", 12, 2],
    ]);
    // Stored items are not mutated by projection.
    expect(session.queuedInputs[0]?.item.order.queuePosition).toBe(99);
    expect(projectSessionQueue(makeSession(ws)).items).toEqual([]);
  });
});

describe("projectSessionConfig", () => {
  it("marks explicit selections overridden, default restores not overridden, inherited has no flag", () => {
    const base = makeSession(ws);
    expect(projectSessionConfig(base)).toEqual(base.config);
    expect(projectSessionConfig(base)).not.toHaveProperty("modelOverridden");

    const explicit = makeSession(ws, { explicitModelSelection: true });
    expect(projectSessionConfig(explicit)).toMatchObject({ modelOverridden: true });

    const restored = makeSession(ws, { useChatDefaultModel: true });
    expect(projectSessionConfig(restored)).toMatchObject({ modelOverridden: false });

    // Explicit wins when both flags somehow coexist.
    const both = makeSession(ws, { explicitModelSelection: true, useChatDefaultModel: true });
    expect(projectSessionConfig(both)).toMatchObject({ modelOverridden: true });
  });
});

describe("projectSessionExecution", () => {
  it("idle session: startNow routing, unsupported capabilities, switchModelConfig gate", () => {
    const session = makeSession(ws);
    const allowed = projectSessionExecution(session, true);
    expect(allowed.inputRouting).toEqual({ mode: "startNow" });
    expect(allowed.control).toMatchObject({
      phase: "draft",
      sessionEnded: false,
      canStop: false,
      stopState: "idle",
      stopTargetKind: "unknown",
      activeWorks: [],
      lastError: null,
      apiRetry: null,
    });
    expect(allowed.availability.fork).toEqual({
      allowed: false,
      reasonCode: "fault.command.capabilityUnsupported",
    });
    expect(allowed.availability.compact.allowed).toBe(false);
    expect(allowed.availability.queueEdit.allowed).toBe(false);
    expect(allowed.availability.sendQueuedNow.allowed).toBe(false);
    expect(allowed.availability.pauseGoal).toEqual({
      allowed: false,
      reasonCode: "guard.goal.inactive",
    });
    expect(allowed.availability.switchModelConfig).toEqual({ allowed: true });

    const denied = projectSessionExecution(session, false);
    expect(denied.availability.switchModelConfig).toEqual({
      allowed: false,
      reasonCode: "fault.command.capabilityUnsupported",
    });
  });

  it("running session: stoppable control and streamingChoice routing; stopping flips canStop", () => {
    const work = {
      kind: "primaryTurn" as const,
      foregroundExecutionId: "turn-9",
      sourceCommandId: "cmd-9",
      startedAt: 1,
    };
    const running = makeSession(ws, {
      phase: "running",
      activeTurn: { controller: new AbortController(), work },
    });
    const exec = projectSessionExecution(running, true);
    expect(exec.inputRouting).toEqual({ mode: "streamingChoice" });
    expect(exec.control).toMatchObject({
      canStop: true,
      stopState: "stoppable",
      stopTargetKind: "assistant",
      activeWorks: [work],
    });

    const controller = new AbortController();
    controller.abort();
    const stopping = makeSession(ws, { activeTurn: { controller, work } });
    const stoppingExec = projectSessionExecution(stopping, true);
    expect(stoppingExec.control).toMatchObject({ canStop: false, stopState: "stopping" });
    expect(stoppingExec.inputRouting).toEqual({ mode: "reject", reasonCode: "guard.session.busy" });
    // The work is still projected while stopping so the UI can show what is ending.
    expect(stoppingExec.control.activeWorks).toEqual([work]);
  });

  it("terminal phases report sessionEnded and surface lastError", () => {
    for (const phase of ["completedSuccess", "completedInterrupted"] as const) {
      const session = makeSession(ws, {
        phase,
        lastError: {
          code: "fault.test",
          message: "boom",
          recoverable: true,
          at: 1_700_000_000_000,
          source: "runtime",
        },
      });
      const exec = projectSessionExecution(session, true);
      expect(exec.control.sessionEnded).toBe(true);
      expect(exec.control.lastError).toMatchObject({ code: "fault.test" });
    }
    const errored = projectSessionExecution(makeSession(ws, { phase: "error" }), true);
    expect(errored.control.sessionEnded).toBe(false);
  });
});

describe("buildConversationSnapshot", () => {
  it("keeps only the last 60 rows in the window while reporting the full total", () => {
    const rows = Array.from({ length: 75 }, (_, i) => textRow(i + 1));
    const session = makeSession(ws, { rows, seq: 42, revision: 7 });
    const snapshot = buildConversationSnapshot(session, false);
    expect(snapshot.sessionId).toBe(session.sessionId);
    expect(snapshot.logEpoch).toBe(session.logEpoch);
    expect(snapshot.seq).toBe(42);
    expect(snapshot.revision).toBe(7);
    expect(snapshot.rows.totalCount).toBe(75);
    expect(snapshot.rows.firstRowId).toBe(1);
    expect(snapshot.rows.window).toHaveLength(60);
    expect(snapshot.rows.window[0]?.rowId).toBe(16);
    expect(snapshot.rows.window.at(-1)?.rowId).toBe(75);
    expect(snapshot.availability.switchModelConfig.allowed).toBe(false);
  });

  it("empty history has a null firstRowId and no composer predictions", () => {
    const snapshot = buildConversationSnapshot(makeSession(ws));
    expect(snapshot.rows).toEqual({ window: [], totalCount: 0, firstRowId: null });
    expect(snapshot.composerPredictions).toBeUndefined();
    expect(snapshot.modelTransition).toBeNull();
    expect(snapshot.pendingCommands).toEqual([]);
    expect(snapshot.goal).toBeNull();
    expect(snapshot.plan).toBeNull();
  });

  it("exposes composer predictions only for successfully completed sessions", () => {
    const done = buildConversationSnapshot(
      makeSession(ws, {
        phase: "completedSuccess",
        composerPrediction: { turnId: "turn-1", choices: ["继续", "总结"] },
      }),
    );
    expect(done.composerPredictions).toEqual(["继续", "总结"]);

    const running = buildConversationSnapshot(
      makeSession(ws, {
        phase: "running",
        composerPrediction: { turnId: "turn-1", choices: ["继续"] },
      }),
    );
    expect(running.composerPredictions).toBeUndefined();
  });

  it("passes meta, plan, usage and historyReset through unchanged", () => {
    const plan: PlanState = {
      items: [{ id: "plan-1", content: "检查当前方案", status: "inProgress" }],
      updatedAt: 1_700_000_000_000,
    };
    const session = makeSession(ws, {
      plan,
      historyReset: true,
      meta: { title: "已改名", titleSource: "custom" },
    });
    const snapshot = buildConversationSnapshot(session);
    expect(snapshot.plan).toBe(plan);
    expect(snapshot.historyReset).toBe(true);
    expect(snapshot.meta).toEqual({ title: "已改名", titleSource: "custom" });
    expect(snapshot.usage).toBe(session.usage);
  });
});

describe("isListedSession", () => {
  it("hides drafts and lists every other phase", () => {
    expect(isListedSession(makeSession(ws, { phase: "draft" }))).toBe(false);
    for (const phase of [
      "prewarming",
      "running",
      "completedSuccess",
      "completedInterrupted",
      "error",
    ] as const) {
      expect(isListedSession(makeSession(ws, { phase }))).toBe(true);
    }
  });
});
