import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "bun:test";
import { OmpSubagents } from "../../../packages/server/src/production/omp-subagents.js";
import {
  scoutFile,
  type OmpEvent,
  type OmpSubagentEventBus,
} from "../../../packages/server/src/production/omp-native-events.js";
import type { Session } from "../../../packages/server/src/production/omp-sdk.js";
import type { ScoutAssignment } from "../../../packages/server/src/production/omp-turn.js";
import { engineHarness } from "../server-engine/harness.js";

it("settles restored Scouts against the current native journal while ignoring incomplete and foreign receipts", async () => {
  const { store, sdk, cwd, sessions, journal, open, makeTurn } = await engineHarness();
  const file = await journal(join(sessions, "scouts.jsonl"), { id: "native-review", cwd });
  const spawn = (id: string, ownerId: string) => ({
    type: "custom",
    customType: "vibe-session-lifecycle",
    data: {
      version: 1,
      id,
      ownerId,
      parentSessionId: "native-review",
      action: "spawn",
      cli: "scout",
      agent: "scout",
      childSessionFile: `${id}.jsonl`,
    },
  });
  const entries = [
    spawn("worker-reviewed", "review-owner"),
    spawn("worker-stopped", "review-owner"),
    {
      ...spawn("worker-stopped", "review-owner"),
      data: {
        ...spawn("worker-stopped", "review-owner").data,
        action: "tombstone",
        reason: "explicit-kill",
      },
    },
    spawn("worker-foreign", "other-owner"),
    spawn("worker-no-checkpoint", "review-owner"),
    {
      ...spawn("worker-no-checkpoint", "review-owner"),
      data: {
        ...spawn("worker-no-checkpoint", "review-owner").data,
        action: "tombstone",
        reason: "explicit-kill",
      },
    },
  ];
  await appendFile(file, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  const sessionManager = await open(file);
  const session = {
    sessionManager,
    instanceKey: "current-review",
    dispose: () => sessionManager.close(),
  } as unknown as Session;
  const subscribers = new Map<string, (data: unknown) => void>();
  const bus: OmpSubagentEventBus = {
    on(channel, listener) {
      subscribers.set(channel, listener);
      return () => {
        subscribers.delete(channel);
      };
    },
  };
  const recorder = new OmpSubagents(
    {
      ...sdk,
      vibeParentSession: () => ({ getSessionFile: () => file }),
      VibeSessionRegistry: {
        global: () => {
          type Registry = ReturnType<typeof sdk.VibeSessionRegistry.global>;
          const registry: Partial<Registry> = {
            ownerScope: () => ({
              ownerId: "review-owner",
              parentSessionId: "native-review",
              parentSessionFile: file,
            }),
          };
          return registry as Registry;
        },
      },
    },
    store,
  );
  const observed: Array<[string, ScoutAssignment["status"]]> = [];
  const turn = makeTurn("aireq", "web-review", {
    workMode: "requirements",
    onScout: (scout, transcriptChanged) => {
      if (!transcriptChanged) observed.push([scout.parentToolCallId, scout.status]);
    },
  });
  for (const agentId of ["worker-reviewed", "worker-stopped", "worker-foreign"]) {
    store.set("omp-scout:" + JSON.stringify(["web-review", "previous-turn", agentId]), {
      turnId: "previous-turn",
      parentToolCallId: agentId,
      status: "unknown",
      agentId,
      nativeId: "native-review",
      agent: "scout",
    } satisfies ScoutAssignment);
  }
  const owner = recorder.trackOwner(turn, session, bus, file, "native-review");
  if (!owner) throw new Error("Expected an observer for the restored journal");
  expect([...owner.scouts!.keys()].sort()).toEqual(["worker-reviewed", "worker-stopped"]);
  try {
    const receive = (toolName: string, details: unknown) => {
      const event: OmpEvent = {
        type: "tool_execution_end",
        toolName,
        toolCallId: `control:${toolName}`,
        result: { details },
      };
      recorder.observeScoutTool(owner, turn, event);
    };
    receive("vibe_wait", { wait: { stillRunning: ["worker-reviewed"] } });
    receive("vibe_kill", { killed: { id: "worker-no-checkpoint" } });
    expect(observed).toEqual([]);
    receive("vibe_wait", {
      wait: {
        settled: [
          { id: "../invalid", status: "completed" },
          { id: "worker-reviewed" },
          { id: "worker-foreign", status: "completed" },
          { id: "worker-reviewed", status: "completed" },
        ],
      },
    });
    receive("vibe_kill", { killed: { id: "worker-stopped" } });
    subscribers.get("task:subagent:lifecycle")?.({
      id: "worker-stopped",
      status: "completed",
      agent: "scout",
      sessionFile: scoutFile(file, "worker-stopped"),
    });
    expect(observed).toEqual([
      ["worker-reviewed", "success"],
      ["worker-stopped", "cancelled"],
    ]);
    expect(recorder.scoutAssignment("web-review", "previous-turn", "worker-reviewed")?.status).toBe(
      "success",
    );
    expect(recorder.scoutAssignment("web-review", "previous-turn", "worker-stopped")?.status).toBe(
      "cancelled",
    );
    expect(recorder.scoutAssignment("web-review", "previous-turn", "worker-foreign")?.status).toBe(
      "unknown",
    );
    (owner as unknown as { scoutJobs?: Map<string, { status: string }> }).scoutJobs = new Map([
      ["worker-reviewed", { status: "running" }],
    ]);
    await recorder.finishTurn(turn.key, owner, false, true);
    expect(recorder.getOwner(turn.key)).toBe(owner);
    (owner as unknown as { scoutJobs?: Map<string, { status: string }> }).scoutJobs?.clear();
    await recorder.finishTurn(turn.key, owner, true, false);
    expect(recorder.getOwner(turn.key)).toBeUndefined();
  } finally {
    await recorder.disposeOwner(turn.key, owner);
  }
});
