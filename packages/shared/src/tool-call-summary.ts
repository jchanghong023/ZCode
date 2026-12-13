export type CompactToolCallState =
  | "input-available"
  | "input-streaming"
  | "output-available"
  | "output-denied"
  | "output-error";

const TOOL_CALL_RUNNING_STATES = new Set<CompactToolCallState>([
  "input-streaming",
  "input-available",
]);

const TOOL_CALL_STATUS_MESSAGE_IDS: Record<CompactToolCallState, string> = {
  "input-streaming": "chat.toolCall.status.pending",
  "input-available": "chat.toolCall.status.running",
  "output-available": "chat.toolCall.status.completed",
  "output-error": "chat.toolCall.status.failed",
  "output-denied": "chat.toolCall.status.denied",
};

export function isCompactToolCallRunningState(state: string): state is CompactToolCallState {
  return TOOL_CALL_RUNNING_STATES.has(state as CompactToolCallState);
}

export function getCompactToolCallStatusMessageId(state: string, rawStatus?: string): string {
  if (rawStatus === "stopped") {
    return "chat.toolCall.status.stopped";
  }

  return (
    TOOL_CALL_STATUS_MESSAGE_IDS[state as CompactToolCallState] ?? "chat.toolCall.status.pending"
  );
}

