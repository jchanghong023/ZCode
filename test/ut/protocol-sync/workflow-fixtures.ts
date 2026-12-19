import {
  reduceWorkflowRunsState,
  type WorkflowRunProgressEnvelope,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs-reducer.js";
import type {
  WorkflowRunState,
  WorkflowRunsState,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs.js";

export interface InstanceRef {
  siteId: string;
  ordinal: number;
}

export function ref(siteId: string, ordinal = 0): InstanceRef {
  return { siteId, ordinal };
}

type EventAttribution = Pick<
  WorkflowRunProgressEnvelope,
  "runId" | "toolCallId" | "actorSessionId"
>;

export interface WorkflowReplay {
  send(
    eventType: string,
    payload?: Record<string, unknown>,
    extra?: EventAttribution,
  ): WorkflowRunsState;
  snapshot(): WorkflowRunsState;
  run(id?: string): WorkflowRunState;
  fork(): WorkflowReplay;
}

export function replay(runId = "workflow"): WorkflowReplay {
  return createReplay(runId, 0);
}

function createReplay(runId: string, sequence: number, state?: WorkflowRunsState): WorkflowReplay {
  function snapshot() {
    if (state === undefined) throw new Error("No workflow events have been replayed");
    return state;
  }
  return {
    send(eventType, payload, extra) {
      const next = reduceWorkflowRunsState(state, {
        runId,
        sequence: ++sequence,
        eventType,
        ...(payload === undefined ? {} : { payload }),
        ...extra,
      });
      if (next === null) throw new Error(`Workflow event did not advance state: ${eventType}`);
      state = next;
      return next;
    },
    snapshot,
    fork: () => createReplay(runId, sequence, structuredClone(state)),
    run(id = runId) {
      const run = snapshot().runs.find((candidate) => candidate.runId === id);
      if (run === undefined) throw new Error(`Missing workflow run ${id}`);
      return run;
    },
  };
}
