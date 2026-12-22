import type { AssistantTextRow, TurnHeaderRow, WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import { nativeLocalCommandOutput, publicChildCommandOutput } from "./omp-child-command.js";
import { ompToolName } from "./native-rows.js";
import { isOmpUserSkillMessage, ompSkillDraft } from "./omp-skill-command.js";
import { appendTool, knownAssignments, toolResultsByCall, transcriptTimestamp, type OmpTranscriptMessage } from "./omp-transcript-tools.js";
import { applyBackgroundTaskResults, type EvalWorker } from "./omp-worker-history.js";

export function projectTranscript(
  messages: readonly OmpTranscriptMessage[],
  createdAt: number,
  options?: {
    childTranscript?: boolean;
    personal?: boolean;
    filePreviewRoot?: string;
    priorRows?: readonly WireConversationRow[];
    workers?: readonly EvalWorker[];
    onUserRow?: (message: OmpTranscriptMessage, index: number) => void;
    live?: { message?: OmpTranscriptMessage | null; pendingToolCalls?: ReadonlySet<string> };
  },
) {
  const { childTranscript = false, priorRows, live } = options ?? {};
  const streaming = live?.message?.role === "assistant" ? live.message : undefined;
  const scope = {
    personal: options?.personal ?? !childTranscript,
    filePreviewRoot: options?.filePreviewRoot,
  };
  const rows: WireConversationRow[] = [];
  const toolResults = toolResultsByCall(messages);
  const priorAssignments = knownAssignments(priorRows);
  const backgroundTasks = new Map<string, number | null>();
  let turn: TurnHeaderRow | undefined;
  let awaitingAssistant = false;
  let backgroundAt: number | undefined;
  const workers = options?.workers;
  const workerRows = workers?.length ? new Map<string, number>() : undefined;
  let workerIndex = 0;
  const appendWorkers = (until: number) => {
    if (!workers || !turn) return;
    while (workerIndex < workers.length && workers[workerIndex]!.createdAt <= until) {
      const worker = workers[workerIndex++]!;
      workerRows?.set(worker.agentId, rows.length);
      rows.push({
        ...worker,
        kind: "subagent",
        turnId: turn.turnId,
        rowId: rows.length,
        createdAtSeq: 0,
        startedAt: worker.createdAt,
        summaryText: "",
      });
    }
  };
  for (const message of streaming ? [...messages, streaming] : messages) {
    const local = childTranscript ? nativeLocalCommandOutput(message) : undefined;
    if (local !== undefined) {
      const text = publicChildCommandOutput(local);
      if (text) {
        const at = transcriptTimestamp(message.timestamp) ?? turn?.endedAt ?? createdAt;
        const base = { turnId: `journal-turn-${rows.length}`, createdAt: at, createdAtSeq: 0 };
        rows.push(
          {
            ...base,
            kind: "turnHeader",
            rowId: rows.length,
            origin: "userInput",
            executionKind: "controlOnly",
            state: "completedSuccess",
            startedAt: at,
            endedAt: at,
          },
          {
            ...base,
            kind: "assistantText",
            rowId: rows.length + 1,
            text,
            state: "complete",
          },
        );
      }
      continue;
    }
    const skillDraft =
      !childTranscript && isOmpUserSkillMessage(message)
        ? ompSkillDraft(message.details)
        : undefined;
    const user = message.role === "user" || skillDraft !== undefined;
    const assistant = message.role === "assistant";
    const background = message.role === "custom" && message.customType === "async-result";
    if (!user && !assistant && !background) continue;
    const at = transcriptTimestamp(message.timestamp) ?? turn?.endedAt ?? createdAt;
    if (workers?.length) appendWorkers(at);
    if (background) {
      applyBackgroundTaskResults(
        rows,
        backgroundTasks,
        workerRows,
        message.details?.jobs,
        message.content,
        at,
      );
      // OMP may fold queued results into a still-running request. Only treat
      // a delivery after a settled turn as an independent assistant turn.
      if (!awaitingAssistant) backgroundAt ??= at;
      continue;
    }
    if (user) {
      backgroundAt = undefined;
      awaitingAssistant = true;
      const text =
        skillDraft ??
        (typeof message.content === "string"
          ? message.content
          : message.content
              ?.filter((block) => block.type === "text")
              .map((block) => block.text ?? "")
              .join("\n"));
      const turnId = `journal-turn-${rows.length}`;
      turn = {
        kind: "turnHeader",
        rowId: rows.length,
        turnId,
        createdAt: at,
        createdAtSeq: 0,
        origin: "userInput",
        executionKind: "agent",
        state: "completedInterrupted",
        startedAt: at,
        endedAt: at,
      };
      options?.onUserRow?.(message, rows.length + 1);
      rows.push(turn, {
        kind: "userInput",
        rowId: rows.length + 1,
        turnId,
        createdAt: at,
        createdAtSeq: 0,
        origin: "realUser",
        text: text ?? "",
      });
    } else {
      if (backgroundAt !== undefined) {
        turn = {
          kind: "turnHeader",
          rowId: rows.length,
          turnId: `journal-turn-${rows.length}`,
          createdAt: backgroundAt,
          createdAtSeq: 0,
          origin: "backgroundResult",
          executionKind: "agent",
          state: "completedInterrupted",
          startedAt: backgroundAt,
        };
        rows.push(turn);
        backgroundAt = undefined;
      }
      if (!turn) continue;
      awaitingAssistant = message.stopReason === "toolUse";
      const isStreaming = message === streaming;
      const state: AssistantTextRow["state"] = isStreaming
        ? "streaming"
        : message.stopReason === "error"
          ? "failed"
          : message.stopReason === "aborted" || message.stopReason === "length"
            ? "interrupted"
            : "complete";
      turn.endedAt = Math.max(turn.startedAt, at);
      turn.state = isStreaming
        ? "running"
        : state === "failed"
          ? "failed"
          : state === "interrupted" || message.stopReason === "toolUse"
            ? "completedInterrupted"
            : "completedSuccess";
      const base = {
        turnId: turn.turnId,
        createdAt: at,
        createdAtSeq: 0,
        ...(message.responseId ? { assistantResponseId: message.responseId } : {}),
      };
      const appendText = (text: string | undefined) => {
        if (text)
          rows.push({
            ...base,
            kind: "assistantText",
            rowId: rows.length,
            text,
            state,
            model: message.model,
          });
      };
      if (typeof message.content === "string") {
        appendText(message.content);
      } else {
        let text: string | undefined;
        for (const block of message.content ?? []) {
          if (block.type === "text" || (block.type === "thinking" && block.narration === true)) {
            const value = block.type === "text" ? block.text : block.thinking;
            if (value) text = text === undefined ? value : `${text}\n${value}`;
          } else if (block.type === "thinking" && block.thinking) {
            appendText(text);
            text = undefined;
            rows.push({
              ...base,
              kind: "reasoning",
              rowId: rows.length,
              text: block.thinking,
              // 历史与子对话快照不经过实时计时事件；只转交 SDK 保存在块内的分段毫秒数。
              ...(block.duration !== undefined ? { durationMs: block.duration } : {}),
              state: state === "failed" ? "interrupted" : state,
            });
          } else if (block.type === "toolCall" && block.id && block.name) {
            const result = toolResults.get(block);
            const assignment = priorAssignments.get(block.id);
            const prior =
              assignment?.tool.toolName === ompToolName(block.name) ? assignment : undefined;
            const liveStatus = live?.pendingToolCalls?.has(block.id)
              ? "running"
              : isStreaming
                ? "inputStreaming"
                : undefined;
            if (result === null && !prior?.children.size && !liveStatus) continue;
            appendText(text);
            text = undefined;
            appendTool(
              rows,
              base,
              block.id,
              block.name,
              result ?? undefined,
              prior,
              backgroundTasks,
              block.arguments,
              scope,
              liveStatus,
            );
          }
        }
        appendText(text);
      }
    }
  }
  if (workers?.length) appendWorkers(Infinity);
  // 等待工具回执或下一段模型输出时，日志的最后一轮仍由原生会话运行。
  if (turn && live && (awaitingAssistant || turn.state === "running")) {
    turn.state = "running";
    delete turn.endedAt;
  }
  const phase = turn?.state === "completedSuccess" ? "completedSuccess" : "completedInterrupted";
  return { rows, phase } as const;
}
