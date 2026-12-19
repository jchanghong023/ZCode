import type {
  AssistantTextRow,
  ConversationRow,
  ReasoningRow,
  SubagentRow,
  TimelineMarkerRow,
  ToolCallRow,
  TurnHeaderRow,
  UserInputRow,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { HookInvocationRow } from "../../../packages/shared/src/zcode-protocol-v4/index.js";

let seq = 0;
function base<T extends { rowId: number; turnId: string }>(over: Partial<T>, rowId: number): T {
  seq += 1;
  return {
    rowId,
    turnId: "turn-1",
    createdAt: rowId * 100,
    createdAtSeq: rowId,
    ...over,
  } as unknown as T;
}

export function header(over: Partial<TurnHeaderRow> = {}): TurnHeaderRow {
  const rowId = over.rowId ?? 1;
  return base<TurnHeaderRow>(
    {
      kind: "turnHeader",
      origin: "userInput",
      executionKind: "agent",
      state: "completedSuccess",
      startedAt: 1000,
      ...over,
    },
    rowId,
  );
}

export function user(over: Partial<UserInputRow> = {}): UserInputRow {
  const rowId = over.rowId ?? 2;
  return base<UserInputRow>(
    {
      kind: "userInput",
      text: "question",
      origin: "realUser",
      ...over,
    },
    rowId,
  );
}

export function text(over: Partial<AssistantTextRow> = {}): AssistantTextRow {
  const rowId = over.rowId ?? 3;
  return base<AssistantTextRow>(
    {
      kind: "assistantText",
      text: "answer",
      state: "complete",
      ...over,
    },
    rowId,
  );
}

export function reasoning(over: Partial<ReasoningRow> = {}): ReasoningRow {
  const rowId = over.rowId ?? 4;
  return base<ReasoningRow>(
    {
      kind: "reasoning",
      text: "thinking",
      state: "complete",
      ...over,
    },
    rowId,
  );
}

export function tool(over: Partial<ToolCallRow> = {}): ToolCallRow {
  const rowId = over.rowId ?? 5;
  return base<ToolCallRow>(
    {
      kind: "toolCall",
      toolCallId: `call-${rowId}`,
      toolName: "Read",
      status: "success",
      inputText: "",
      ...over,
    },
    rowId,
  );
}

export function subagent(over: Partial<SubagentRow> = {}): SubagentRow {
  const rowId = over.rowId ?? 6;
  return base<SubagentRow>(
    {
      kind: "subagent",
      subagentType: "general",
      status: "success",
      summaryText: "done",
      ...over,
    },
    rowId,
  );
}

export function marker(over: Partial<TimelineMarkerRow> = {}): TimelineMarkerRow {
  const rowId = over.rowId ?? 7;
  return base<TimelineMarkerRow>(
    {
      kind: "timelineMarker",
      marker: { type: "goalSet", objective: "goal" } as TimelineMarkerRow["marker"],
      ...over,
    },
    rowId,
  );
}

export function artifact(over: Record<string, unknown> = {}): ConversationRow {
  const rowId = typeof over.rowId === "number" ? over.rowId : 8;
  return {
    rowId,
    turnId: "turn-1",
    createdAt: rowId * 100,
    createdAtSeq: rowId,
    kind: "artifact",
    artifactVersionId: "v1",
    logicalArtifactKey: "k1",
    displayName: "report.pdf",
    artifactType: "pdf",
    mimeType: "application/pdf",
    sizeBytes: 10,
    sha256: "a".repeat(64),
    ref: "zcode-artifact://share/x",
    state: "current",
    ...over,
  } as unknown as ConversationRow;
}

export function hook(over: Partial<HookInvocationRow> = {}): HookInvocationRow {
  const rowId = over.rowId ?? 9;
  return base<HookInvocationRow>(
    {
      kind: "hookInvocation",
      hookInvocationId: `hook-${rowId}`,
      hookEventName: "PostToolUse",
      hookCount: 1,
      state: "completed",
      startedAt: 1000,
      lane: "assistantWork",
      executions: [],
      ...over,
    },
    rowId,
  );
}

/** Minimal IntlInstance stand-in: template lookup + {placeholder} substitution. */
export function makeIntl(messages: Record<string, string>) {
  return {
    formatMessage: (descriptor: { id: string }, values?: Record<string, unknown>) => {
      const template = messages[descriptor.id] ?? descriptor.id;
      return values
        ? template.replace(/\{(\w+)\}/gu, (_m, key: string) => String(values[key] ?? ""))
        : template;
    },
  } as never;
}

export function nextSeq(): number {
  seq += 1;
  return seq;
}
