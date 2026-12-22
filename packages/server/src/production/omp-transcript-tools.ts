import type { SubagentRow, ToolCallRow, WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import {
  isSettledTaskChild,
  ompTodoPlan,
  ompToolInput,
  ompToolName,
  ompToolResultFields,
  ompToolStatus,
  vibeSendMessage,
  type ToolDisplayScope,
} from "./native-rows.js";
import { nativeRecord } from "./omp-native-events.js";
import { assignedTaskChildren } from "./omp-task-history.js";

interface OmpTranscriptContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  duration?: number;
  narration?: boolean;
  id?: string;
  name?: string;
  arguments?: unknown;
}

export interface OmpTranscriptMessage {
  role: string;
  customType?: string;
  attribution?: string;
  timestamp?: number;
  display?: boolean;
  excludeFromContext?: boolean;
  content?: string | readonly OmpTranscriptContentBlock[];
  stopReason?: string;
  model?: string;
  responseId?: string;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  cancelled?: boolean;
  details?: {
    name?: string;
    isDirectory?: boolean;
    resolvedPath?: string;
    path?: string;
    oldText?: string;
    newText?: string;
    prompt?: string;
    args?: string;
    __synthetic?: boolean;
    __interrupted?: boolean;
    phases?: unknown;
    progress?: unknown;
    results?: unknown;
    async?: unknown;
    jobs?: unknown;
    structuredContent?: unknown;
  };
}

export function toolResultsByCall(messages: readonly OmpTranscriptMessage[]) {
  // 只配对先出现的真实调用；未执行的占位结果不能还原为实际工作记录。
  const pending = new Map<string, OmpTranscriptContentBlock>();
  const results = new Map<OmpTranscriptContentBlock, OmpTranscriptMessage | null>();
  for (const message of messages) {
    if (message.role === "assistant" && typeof message.content !== "string") {
      for (const block of message.content ?? []) {
        if (block.type === "toolCall" && block.id && block.name) pending.set(block.id, block);
      }
    } else if (message.role === "toolResult" && message.toolCallId) {
      const call = pending.get(message.toolCallId);
      if (!call) continue;
      if (call.name !== message.toolName) {
        results.set(call, null);
        continue;
      }
      pending.delete(message.toolCallId);
      results.set(
        call,
        typeof message.isError === "boolean" && message.details?.__synthetic !== true
          ? message
          : null,
      );
    }
  }
  return results;
}

export function transcriptTimestamp(value: number | undefined) {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
}

type KnownAssignment = { tool: ToolCallRow; children: Map<string, SubagentRow> };

export function knownAssignments(rows: readonly WireConversationRow[] | undefined) {
  const assignments = new Map<string, KnownAssignment>();
  const ambiguous = new Set<string>();
  for (const row of rows ?? []) {
    if (row.kind === "toolCall" && (row.toolName === "Task" || row.toolName === "vibe_spawn")) {
      if (assignments.has(row.toolCallId) || ambiguous.has(row.toolCallId)) {
        assignments.delete(row.toolCallId);
        ambiguous.add(row.toolCallId);
      } else assignments.set(row.toolCallId, { tool: row, children: new Map() });
    } else if (row.kind === "subagent" && row.agentId && row.parentToolCallId) {
      const assignment = assignments.get(row.parentToolCallId);
      if (assignment?.tool.turnId === row.turnId) assignment.children.set(row.agentId, row);
    }
  }
  return assignments;
}

export function appendTool(
  rows: WireConversationRow[],
  base: Pick<ToolCallRow, "turnId" | "createdAt" | "createdAtSeq" | "assistantResponseId">,
  toolCallId: string,
  toolName: string,
  result: OmpTranscriptMessage | undefined,
  known: KnownAssignment | undefined,
  backgroundTasks: Map<string, number | null>,
  args: unknown,
  scope: ToolDisplayScope,
  liveStatus?: "inputStreaming" | "running",
) {
  const endedAt = transcriptTimestamp(result?.timestamp) ?? known?.tool?.endedAt;
  const status = result
    ? ompToolStatus(
        result.isError,
        result.cancelled === true || result.details?.__interrupted === true,
      )
    : known?.tool?.status === "success" || known?.tool?.status === "error"
      ? known.tool.status
      : (liveStatus ?? "cancelled");
  const plan =
    toolName === "todo" && status === "success"
      ? ompTodoPlan(result?.details?.phases, endedAt ?? base.createdAt)
      : undefined;
  // An unresolved streaming argument can end in the middle of a credential;
  // wait for the execution start or a completed argument block before previewing it.
  const input =
    status !== "inputStreaming"
      ? ompToolInput(toolName, args, scope, result?.details, status === "success")
      : undefined;
  const fields = ompToolResultFields(
    toolName,
    status,
    result,
    scope,
    input,
    toolName === "vibe_send" ? vibeSendMessage(args) : undefined,
    plan,
  );
  rows.push({
    ...base,
    kind: "toolCall",
    rowId: rows.length,
    toolCallId,
    toolName: ompToolName(toolName),
    inputText: "",
    ...(input && { input }),
    ...fields,
    status,
    endedAt,
  });
  if (toolName === "vibe_spawn") {
    const display = fields.output?.display;
    if (status !== "success" || display?.kind !== "vibe" || display.result.op !== "spawn") return;
    const prior = known?.children.get(display.result.id);
    if (prior) {
      rows.push({
        ...prior,
        turnId: base.turnId,
        rowId: rows.length,
        createdAtSeq: base.createdAtSeq,
        status: prior.status === "running" ? "unknown" : prior.status,
      });
    }
    return;
  }
  if (toolName !== "task") return;
  const deferred = status !== "cancelled" && nativeRecord(result?.details?.async)?.type === "task";
  const children = new Map(assignedTaskChildren(result?.details).map((child) => [child.id, child]));
  const appendChild = (
    id: string,
    subagentType: string,
    summaryText: string,
    state: SubagentRow["status"],
    prior?: SubagentRow,
  ) => {
    const status = state === "running" ? "unknown" : state;
    if (deferred && children.has(id))
      backgroundTasks.set(
        id,
        backgroundTasks.has(id) || status === "success" || status === "cancelled"
          ? null
          : rows.length,
      );
    rows.push({
      kind: "subagent",
      rowId: rows.length,
      turnId: base.turnId,
      createdAt: prior?.createdAt ?? endedAt ?? base.createdAt,
      createdAtSeq: base.createdAtSeq,
      parentToolCallId: toolCallId,
      agentId: id,
      ...(status === "failed" && {
        failureReason: children.get(id)?.failureReason ?? prior?.failureReason,
      }),
      // 分配阶段解析到的候选模型不代表实际执行；只沿用子会话已确认的模型。
      actualModel: prior?.actualModel,
      taskText: children.get(id)?.taskText ?? prior?.taskText,
      subagentType,
      summaryText,
      status,
      startedAt: prior?.startedAt,
      ...(isSettledTaskChild(status) ? { endedAt: prior?.endedAt ?? endedAt } : {}),
    });
  };
  for (const [id, prior] of known?.children ?? []) {
    const child = children.get(id);
    const state = child && isSettledTaskChild(child.status) ? child.status : prior.status;
    appendChild(
      id,
      child?.subagentType ?? prior.subagentType,
      child?.summaryText ?? prior.summaryText,
      state,
      prior,
    );
    children.delete(id);
  }
  for (const child of children.values()) {
    appendChild(child.id, child.subagentType, child.summaryText ?? "", child.status);
  }
}
