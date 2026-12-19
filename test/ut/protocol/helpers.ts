import type { ConversationSnapshot } from "../../../packages/shared/src/zcode-protocol-v4/snapshot.js";
import type {
  WorkflowRunActor,
  WorkflowRunNode,
  WorkflowRunState,
  WorkflowRunsState,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-runs.js";
import type { ConversationRow } from "../../../packages/shared/src/zcode-protocol-v4/rows.js";

export function makeActor(overrides: Partial<WorkflowRunActor> = {}): WorkflowRunActor {
  return { siteId: "s1", ordinal: 0, status: "waiting", ...overrides };
}

export function makeNode(overrides: Partial<WorkflowRunNode> = {}): WorkflowRunNode {
  return { siteId: "s1", ordinal: 0, phase: "queued", ...overrides };
}

export function makeRun(overrides: Partial<WorkflowRunState> = {}): WorkflowRunState {
  return {
    runId: "run-1",
    status: "running",
    usage: { spentTokens: 0, nodesUsed: 0 },
    actors: [],
    nodes: [],
    lastEventSequence: 0,
    ...overrides,
  };
}

export function makeRunsState(
  runs: WorkflowRunState[],
  overrides: Partial<WorkflowRunsState> = {},
): WorkflowRunsState {
  return { revision: 1, runs, ...overrides };
}

const rowBase = { turnId: "turn-1", createdAt: 1000, createdAtSeq: 1 } as const;

export function makeAssistantRow(
  overrides: Partial<Extract<ConversationRow, { kind: "assistantText" }>> = {},
): Extract<ConversationRow, { kind: "assistantText" }> {
  return {
    ...rowBase,
    rowId: 1,
    kind: "assistantText",
    text: "hi",
    state: "streaming",
    ...overrides,
  };
}

export function makeReasoningRow(
  overrides: Partial<Extract<ConversationRow, { kind: "reasoning" }>> = {},
): Extract<ConversationRow, { kind: "reasoning" }> {
  return {
    ...rowBase,
    rowId: 2,
    kind: "reasoning",
    text: "thinking",
    state: "streaming",
    ...overrides,
  };
}

export function makeToolCallRow(
  overrides: Partial<Extract<ConversationRow, { kind: "toolCall" }>> = {},
): Extract<ConversationRow, { kind: "toolCall" }> {
  return {
    ...rowBase,
    rowId: 3,
    kind: "toolCall",
    toolCallId: "tc-1",
    toolName: "Bash",
    status: "running",
    inputText: "{}",
    ...overrides,
  };
}

export function makeSubagentRow(
  overrides: Partial<Extract<ConversationRow, { kind: "subagent" }>> = {},
): Extract<ConversationRow, { kind: "subagent" }> {
  return {
    ...rowBase,
    rowId: 4,
    kind: "subagent",
    subagentType: "general",
    status: "running",
    summaryText: "sum",
    ...overrides,
  };
}

export function makeSnapshot(overrides: Partial<ConversationSnapshot> = {}): ConversationSnapshot {
  const base = {
    protocolVersion: 1,
    sessionId: "session-1",
    logEpoch: "epoch-1",
    seq: 0,
    revision: 0,
    control: {
      phase: "running",
      sessionEnded: false,
      canStop: true,
      stopState: "stoppable",
      stopTargetKind: "assistant",
      activeWorks: [],
      lastError: null,
      apiRetry: null,
    },
    availability: {
      fork: { allowed: true },
      compact: { allowed: true },
      switchModelConfig: { allowed: true },
      setFollowupMode: { allowed: true },
      queueEdit: { allowed: true },
      sendQueuedNow: { allowed: true },
      pauseGoal: { allowed: false, reasonCode: "guard.noGoal" },
      resumeGoal: { allowed: false, reasonCode: "guard.noGoal" },
    },
    inputRouting: { mode: "startNow" },
    meta: { title: "", titleSource: "default" },
    config: {
      provider: "p1",
      model: "m1",
      thought: "default",
      thoughtLevels: [],
      followupMode: "queue",
      mode: "build",
    },
    modelTransition: null,
    usage: {
      contextWindow: null,
      cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    queue: { items: [], autoDrain: true },
    pendingInteractions: [],
    pendingCommands: [],
    backgroundWorks: [],
    goal: null,
    plan: null,
    workspaceHookAdmission: null,
    rows: { window: [], totalCount: 0, firstRowId: null },
  } satisfies Record<string, unknown>;
  return { ...(base as unknown as ConversationSnapshot), ...overrides };
}
