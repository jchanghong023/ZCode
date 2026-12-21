import { isAbsolute, relative, sep } from "node:path";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { diagnosticOperationId } from "../diagnostic-operation.js";
import { createUuid } from "@zcode/shared";
import {
  ompKnowledgeOperation,
  PROTOCOL_V4_LIMITS,
  vibeToolDisplaySchema,
} from "@zcode/shared/zcode-protocol-v4";
import type {
  AssistantTextRow,
  PlanState,
  ReasoningRow,
  SubagentRow,
  ToolCallRow,
  WireConversationRow,
} from "@zcode/shared/zcode-protocol-v4";
import { ompKnowledgeOutput } from "./omp-knowledge-output.js";
import { nativeChildTerminalStatus } from "./omp-native-events.js";
import {
  ompPublishedFileFailure,
  ompPublishedFileOutput,
  PUBLISH_FILE_TOOL,
} from "./omp-published-file.js";
import { deliveredTaskErrorLine, taskFailureReason } from "./omp-task-failure.js";
import {
  ompBackgroundWork,
  ompFailureExcerpt,
  ompGeneralInput,
  ompGeneralOutput,
  ompToolText,
  ompToolTextExcerpt,
} from "./omp-tool-excerpts.js";

const logger = createServiceLogger("omp-task-results");

type TextRow = AssistantTextRow | ReasoningRow;

type End = "complete" | "failed" | "interrupted";
interface Sink {
  turnId: string;
  model?: string;
  showChatToolDetails?: boolean;
  filePreviewRoot?: string;
  base(): Pick<TextRow, "rowId" | "createdAt" | "createdAtSeq">;
  append(row: WireConversationRow): void;
  upsert(row: WireConversationRow): void;
  appendText?(row: TextRow, delta: string): void;
  setPlan?(plan: PlanState | null): void;
}

// SDK 事件可能含认证元数据、隐藏签名、工具原始结果或嵌套 Agent 的消息。
// 只在实际消费的位置投影需要的字段，不能把整个 SDK 对象直接写入协议行。
interface SourceEvent {
  type: string;
  message?: unknown;
  assistantMessageEvent?: {
    type: string;
    contentIndex?: number;
    content?: unknown;
    delta?: string;
    partial?: unknown;
  };
  toolCallId?: string;
  toolName?: string;
  args?: unknown;
  isError?: boolean;
  cancelled?: boolean;
  partialResult?: unknown;
  result?: unknown;
}
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function ompToolName(name: string): string {
  return name === "task" ? "Task" : name === "todo" ? "TodoWrite" : ompToolText(name, 256)!;
}

function isOmpFileTool(name: string): boolean {
  return name === "read" || name === "write" || name === "edit";
}

function safeFilePreview(path: unknown): boolean {
  return (
    typeof path === "string" &&
    !/\{(?:address|path|redacted)\}|(?:^|\/)(?:\.env(?:[.:]|$)|\.git\/|id_(?:rsa|ed25519)(?:[.:]|$)|[^/]*(?:credentials|secrets)[^/]*(?:\/|$))/iu.test(
      path,
    )
  );
}

function ompFileToolInput(
  name: string,
  args: unknown,
  details: unknown,
  includePreview: boolean,
  { personal, filePreviewRoot }: ToolDisplayScope,
) {
  if (!personal && !filePreviewRoot) return;
  const input = record(args);
  // AIReq does not expose a tool's access to locations outside its own document workspace.
  const displayPath = (path: string) => {
    if (filePreviewRoot && isAbsolute(path)) path = relative(filePreviewRoot, path) || ".";
    if (/(?:^|[\\/;])\.\.(?:[\\/;]|$)/u.test(path) || isAbsolute(path)) {
      return personal ? "{path}" : undefined;
    }
    if (!personal && /^(?:[\\/~]|[A-Za-z][A-Za-z0-9+.-]*:)/u.test(path)) return;
    return ompToolText(path.split(sep).join("/"), 1024);
  };
  const result = name === "edit" ? record(details) : undefined;
  const files = Array.isArray(result?.perFileResults)
    ? result.perFileResults
    : result
      ? [result]
      : [];
  if (files.length) {
    let remaining = includePreview ? PROTOCOL_V4_LIMITS.toolOutputFinalHeadBytes : 0;
    const changes = files.slice(0, 24).flatMap((value) => {
      const file = record(value);
      if (typeof file?.path !== "string" || !file.path || file.isError === true) return [];
      const path = displayPath(file.path);
      if (!path) return [];
      const { oldText, newText } = file;
      if (
        remaining &&
        safeFilePreview(path) &&
        typeof oldText === "string" &&
        typeof newText === "string"
      ) {
        const size = Buffer.byteLength(oldText) + Buffer.byteLength(newText);
        if (size <= remaining) {
          remaining -= size;
          return [
            [path, { oldText: ompToolText(oldText), newText: ompToolText(newText) }] as const,
          ];
        }
      }
      return [[path, {}] as const];
    });
    if (changes.length)
      return {
        changes: Object.fromEntries(changes),
        ...(files.length > 24 && { truncated: true }),
      };
  }
  const readResult = name === "read" ? record(details) : undefined;
  if (
    !personal &&
    typeof readResult?.resolvedPath === "string" &&
    !displayPath(readResult.resolvedPath)
  )
    return;
  const originalPath = result?.path ?? input?.path ?? readResult?.resolvedPath;
  const path = typeof originalPath === "string" && displayPath(originalPath);
  if (!path) return;
  const content = input?.content;
  return {
    path,
    ...(readResult?.isDirectory === true && { entryType: "directory" as const }),
    ...(name === "write" &&
      includePreview &&
      safeFilePreview(path) &&
      typeof content === "string" && {
        content: ompToolText(content),
      }),
  };
}

function childState(
  child: Record<string, unknown>,
  result: boolean,
): SubagentRow["status"] | undefined {
  if (result) {
    if (child.aborted === true) return "cancelled";
    if (typeof child.exitCode === "number") return child.exitCode === 0 ? "success" : "failed";
    return undefined;
  }
  switch (child.status) {
    case "pending":
      return "unknown";
    case "started":
    case "running":
      return "running";
    case "completed":
      return "success";
    case "failed":
      return "failed";
    case "aborted":
      return "cancelled";
    default:
      return undefined;
  }
}

export function isSettledTaskChild(status: SubagentRow["status"]): boolean {
  return status === "success" || status === "failed" || status === "cancelled";
}

function ompToolFailure(
  toolName: string,
  content: unknown,
  personal: boolean,
): NonNullable<ToolCallRow["error"]> {
  if (toolName === "vibe_spawn") {
    return {
      code: "fault.omp.subagentStartFailed",
      message: "未能启动子代理。请确认所选子代理可用，再重试调研。",
    };
  }
  const reason =
    toolName === PUBLISH_FILE_TOOL
      ? personal && ompPublishedFileFailure(content)
      : personal && ompFailureExcerpt(content);
  return {
    code: "fault.omp.toolFailed",
    message: reason || "未提供具体失败原因",
  };
}

export function ompToolStatus(isError?: boolean, cancelled?: boolean) {
  return cancelled ? "cancelled" : isError ? "error" : "success";
}

/** SDK 的 TodoWrite 结果是分阶段任务表；实时事件与历史回放共用同一转换。 */
export function ompTodoPlan(phases: unknown, updatedAt = Date.now()): PlanState | undefined {
  if (!Array.isArray(phases)) return;
  const items: PlanState["items"] = [];
  for (const [phaseIndex, value] of phases.entries()) {
    if (phaseIndex === 64 || items.length === 128) break;
    const phase = record(value);
    if (!Array.isArray(phase?.tasks)) return;
    for (const [taskIndex, taskValue] of phase.tasks.entries()) {
      if (taskIndex === 128 || items.length === 128) break;
      const task = record(taskValue);
      if (task?.status === "abandoned") continue;
      if (typeof task?.content !== "string") return;
      const status = task.status === "in_progress" ? "inProgress" : task.status;
      if (status !== "pending" && status !== "inProgress" && status !== "completed") return;
      items.push({
        id: `${phaseIndex}:${taskIndex}`,
        content: ompToolText(task.content, 512)!,
        status,
      });
    }
  }
  return { items, updatedAt };
}

function ompTodoOutput(plan: PlanState): NonNullable<ToolCallRow["output"]> {
  return {
    text: JSON.stringify({
      todos: plan.items.map(({ id, content, status }) => ({
        id,
        content,
        status: status === "inProgress" ? "in_progress" : status,
      })),
    }),
  };
}

function taskSummary(value: unknown): string | undefined {
  return ompToolText(value, 2048)?.trim() || undefined;
}

const vibeTools = new Set(["vibe_spawn", "vibe_wait", "vibe_send", "vibe_list", "vibe_kill"]);

export function vibeSendMessage(args: unknown) {
  // OMP 的发送结果只有接收方和投递方式，正文取自同一次调用的参数。
  return taskSummary(record(args)?.message);
}

function ompVibeOutput(
  name: string,
  content: unknown,
  nativeDetails?: unknown,
  sentMessage?: string,
): ToolCallRow["output"] {
  if (!vibeTools.has(name)) return;
  const excerpt = ompToolTextExcerpt(content);
  const details = record(nativeDetails);
  if (!details) return excerpt;
  const op = name.slice("vibe_".length);
  const spawned = record(details.spawned);
  const send = record(details.send);
  const wait = record(details.wait);
  const killed = record(details.killed);
  const result = (() => {
    switch (op) {
      case "spawn":
        return { op, id: spawned?.id };
      case "send":
        return { op, id: send?.id, mode: send?.mode, message: sentMessage };
      case "wait":
        return {
          op,
          settled: Array.isArray(wait?.settled)
            ? wait.settled.slice(0, 32).map((entry: unknown) => ({
                id: record(entry)?.id,
                status: record(entry)?.status,
              }))
            : undefined,
          stillRunning: Array.isArray(wait?.stillRunning)
            ? wait.stillRunning.slice(0, 32)
            : undefined,
          timedOut: wait?.timedOut,
        };
      case "list":
        return {
          op,
          workers: Array.isArray(details.screens)
            ? details.screens.slice(0, 32).map((entry: unknown) => {
                const screen = record(entry);
                return { id: screen?.id, state: screen?.state, queued: screen?.queued };
              })
            : undefined,
        };
      case "kill":
        return { op, id: killed?.id, cancelledTurn: killed?.cancelledTurn };
    }
  })();
  // 只转发白名单字段，避免原生屏幕快照把内部提示词和工具参数带入 Web。
  const display = vibeToolDisplaySchema.safeParse({ kind: "vibe", result });
  return display.success ? { text: excerpt?.text ?? "", display: display.data } : excerpt;
}

export type ToolDisplayScope = { personal?: boolean; filePreviewRoot?: string };
type NativeToolResult = { content?: unknown; details?: unknown };

export function ompToolInput(
  name: string,
  args: unknown,
  scope: ToolDisplayScope,
  details?: unknown,
  includePreview = false,
) {
  return isOmpFileTool(name)
    ? ompFileToolInput(name, args, details, includePreview, scope)
    : ompGeneralInput(name, args, scope.personal === true);
}

export function ompToolResultFields(
  name: string,
  status: ToolCallRow["status"],
  result: NativeToolResult | undefined,
  scope: ToolDisplayScope,
  input?: unknown,
  sentMessage?: string,
  plan?: PlanState,
): Partial<Pick<ToolCallRow, "output" | "display" | "error" | "backgrounded" | "workId">> {
  const personal = scope.personal === true;
  const content = result?.content;
  const details = record(result?.details);
  const metadata = name.startsWith("mcp__") ? details : undefined;
  const serverName = ompToolText(metadata?.serverName, 128);
  const toolName = ompToolText(metadata?.mcpToolName, 128);
  const display =
    serverName && toolName ? { kind: "mcp_tool" as const, serverName, toolName } : undefined;
  const output =
    (plan && ompTodoOutput(plan)) ??
    // 分配失败的 SDK 校验正文含内部配置，不能绕过安全错误提示进入结果区。
    (name === "vibe_spawn" && status === "error"
      ? undefined
      : ompVibeOutput(name, content, details, sentMessage)) ??
    (personal && status === "success" ? ompPublishedFileOutput(name, details) : undefined) ??
    (status === "success"
      ? ompKnowledgeOutput(name, content, details?.structuredContent)
      : undefined) ??
    (name === "read"
      ? status === "success" &&
        (personal || scope.filePreviewRoot) &&
        safeFilePreview(record(input)?.path)
        ? ompToolTextExcerpt(content)
        : undefined
      : name !== PUBLISH_FILE_TOOL && !ompKnowledgeOperation(name) && status !== "error"
        ? ompGeneralOutput(name, content, details, personal)
        : undefined);
  return {
    ...(output ? { output: display && !output.display ? { ...output, display } : output } : {}),
    ...(display && { display }),
    ...(status === "error" && { error: ompToolFailure(name, content, personal) }),
    ...ompBackgroundWork(name, details),
  };
}

export function projectTaskChild(value: unknown, result: boolean) {
  const child = record(value);
  if (
    typeof child?.id !== "string" ||
    !child.id ||
    ompToolText(child.id, 128) !== child.id ||
    typeof child.agent !== "string"
  )
    return;
  const status = childState(child, result);
  if (!status) return;
  return {
    id: child.id,
    subagentType: ompToolText(child.agent, 128) ?? "",
    taskText: taskSummary(child.task ?? child.assignment),
    failureReason:
      status === "failed" ? taskFailureReason(child.id, child.error ?? child.output) : undefined,
    summaryText:
      (result && status !== "failed" ? taskSummary(child.output) : undefined) ??
      taskSummary(child.description),
    status,
  };
}

export class NativeRows {
  private blocks = new Map<number, TextRow>();
  private durations = new Map<number, number>();
  private tools = new Map<string, ToolCallRow>();
  private writePreviews = new Map<string, ReturnType<typeof ompFileToolInput>>();
  private sentMessages = new Map<string, string>();
  private children = new Map<string, SubagentRow>();
  private childResults?: Set<string>;
  private deliveredFailures?: Set<string>;
  private responseId: string;
  private model?: string;
  private finished = false;

  constructor(private readonly sink: Sink) {
    this.responseId = createUuid();
    this.model = sink.model;
  }

  private base() {
    return { ...this.sink.base(), turnId: this.sink.turnId, entityId: createUuid() };
  }

  event(event: SourceEvent): void {
    if (this.finished) return;
    if (event.type.startsWith("tool_execution_")) {
      this.tool(event);
      return;
    }
    if (event.type === "todo_auto_clear") this.sink.setPlan?.(null);
    const message = record(event.message);
    if (
      event.type === "message_end" &&
      message?.role === "custom" &&
      message.customType === "async-result"
    ) {
      const jobs = record(message.details)?.jobs;
      if (Array.isArray(jobs))
        for (const value of jobs) {
          const job = record(value);
          // 与历史回放一致：取消和未分类失败也收敛终态，不能继续停留在运行中。
          const status =
            job?.status === "cancelled"
              ? "cancelled"
              : typeof job?.status === "string"
                ? nativeChildTerminalStatus(job.status)
                : undefined;
          if (
            job?.type !== "task" ||
            typeof job.agentId !== "string" ||
            job.agentId !== job.jobId ||
            !status
          )
            continue;
          const matches = [...this.children.entries()].filter(
            ([, child]) => child.agentId === job.agentId,
          );
          const entry = matches.length === 1 ? matches[0] : undefined;
          if (!entry) continue;
          const [key, child] = entry;
          if (child.status === "success" || child.status === "cancelled") continue;
          if (child.status === "failed" && status !== "failed") continue;
          const errorLine =
            status === "failed" ? deliveredTaskErrorLine(job.agentId, message.content) : undefined;
          const failureReason =
            status === "failed"
              ? (child.failureReason ?? taskFailureReason(job.agentId, errorLine))
              : undefined;
          if (status === "failed" && !this.deliveredFailures?.has(key)) {
            (this.deliveredFailures ??= new Set()).add(key);
            this.logTaskFailure(
              "async-result",
              child.parentToolCallId,
              job.agentId,
              failureReason,
              errorLine,
            );
          }
          if (child.status === status && child.failureReason === failureReason) continue;
          const row: SubagentRow = {
            ...child,
            status,
            failureReason,
            endedAt: child.endedAt ?? Date.now(),
          };
          this.children.set(key, row);
          this.sink.upsert(row);
        }
    }
    if (message?.role !== "assistant") return;
    if (typeof message.model === "string") this.model = message.model;
    if (event.type === "message_start") {
      this.closeBlocks("interrupted");
      this.blocks.clear();
      this.durations.clear();
      this.responseId =
        typeof message.responseId === "string" && message.responseId
          ? message.responseId
          : createUuid();
    } else if (event.type === "message_update") {
      const update = event.assistantMessageEvent;
      if (!update || update.contentIndex === undefined) return;
      const { type, contentIndex: index } = update;
      if (
        type !== "text_delta" &&
        type !== "thinking_delta" &&
        type !== "text_end" &&
        type !== "thinking_end"
      )
        return;
      const block = Array.isArray(message.content) ? record(message.content[index]) : undefined;
      const partialBlock = (() => {
        const partial = record(update.partial);
        return Array.isArray(partial?.content) ? record(partial.content[index]) : undefined;
      })();
      if (block?.type === "redactedThinking") return;
      const kind =
        type.startsWith("thinking") && block?.narration !== true ? "reasoning" : "assistantText";
      const duration =
        type === "thinking_end" && kind === "reasoning"
          ? typeof block?.duration === "number"
            ? block.duration
            : typeof partialBlock?.duration === "number"
              ? partialBlock.duration
              : undefined
          : undefined;
      if (type.endsWith("_delta") && update.delta)
        this.text(index, kind, update.delta, true, duration);
      if (type.endsWith("_end") && typeof update.content === "string") {
        this.text(index, kind, update.content, false, duration);
        this.closeBlock(index, "complete");
      }
    } else if (event.type === "message_end") {
      // 部分提供方只在结束时给完整正文，另一些会修正已流出的片段。
      if (Array.isArray(message.content))
        for (const [index, value] of message.content.entries()) {
          const block = record(value);
          if (block?.type === "text" && typeof block.text === "string") {
            this.text(index, "assistantText", block.text, false);
          } else if (block?.type === "thinking" && typeof block.thinking === "string") {
            this.text(
              index,
              block.narration === true ? "assistantText" : "reasoning",
              block.thinking,
              false,
              typeof block.duration === "number" ? block.duration : undefined,
            );
          }
        }
      this.closeBlocks(
        message.stopReason === "aborted"
          ? "interrupted"
          : message.stopReason === "error"
            ? "failed"
            : "complete",
      );
    }
  }

  private text(
    index: number,
    kind: TextRow["kind"],
    value: string,
    delta: boolean,
    duration?: number,
  ) {
    if (kind === "reasoning" && typeof duration === "number" && Number.isFinite(duration))
      this.durations.set(index, Math.max(0, duration));
    const previous = this.blocks.get(index);
    if (!previous && !value) return;
    const text = delta && previous ? previous.text + value : value;
    if (previous?.text === text && previous.kind === kind) return;
    const row: TextRow = {
      ...(previous ?? this.base()),
      kind,
      assistantResponseId: this.responseId,
      text,
      state: previous?.state === "complete" ? "complete" : "streaming",
      ...(kind === "assistantText" && this.model ? { model: this.model } : {}),
    };
    this.blocks.set(index, row);
    if (!previous) this.sink.append(row);
    else if (
      delta &&
      previous.kind === kind &&
      previous.state === "streaming" &&
      this.sink.appendText
    )
      this.sink.appendText(row, value);
    else this.sink.upsert(row);
  }

  private closeBlock(index: number, state: End) {
    const row = this.blocks.get(index);
    if (row?.state !== "streaming") return;
    const nativeDuration = this.durations.get(index);
    this.durations.delete(index);
    // 原生块已记录思考耗时时优先采用，仅缺失时回退本地流式计时。
    const next: TextRow =
      row.kind === "reasoning"
        ? {
            ...row,
            state: state === "complete" ? "complete" : "interrupted",
            durationMs: nativeDuration ?? Math.max(0, Date.now() - row.createdAt),
          }
        : { ...row, state };
    this.blocks.set(index, next);
    this.sink.upsert(next);
  }
  private closeBlocks(state: End) {
    for (const index of this.blocks.keys()) this.closeBlock(index, state);
  }

  subagent(event: unknown): void {
    if (this.finished) return;
    const child = record(event);
    const toolId = child?.parentToolCallId;
    // SDK 的异步 task 在父工具返回后才结算；总线终态仍用实际父调用关联。
    if (typeof toolId === "string" && this.tools.get(toolId)?.toolName === "Task")
      this.child(toolId, child, false);
  }

  private tool(event: SourceEvent) {
    const { toolCallId, toolName } = event;
    if (!toolCallId || !toolName) return;
    const scope = {
      personal: this.sink.showChatToolDetails,
      filePreviewRoot: this.sink.filePreviewRoot,
    };
    let existing = this.tools.get(toolCallId);
    if (existing && existing.toolName !== ompToolName(toolName)) return;
    if (
      !existing &&
      (event.type === "tool_execution_start" ||
        (event.type === "tool_execution_end" && vibeTools.has(toolName)))
    ) {
      const base = this.base();
      const input = ompToolInput(toolName, event.args, scope);
      if (toolName === "write") {
        const preview = ompFileToolInput(toolName, event.args, undefined, true, scope);
        if (preview) this.writePreviews.set(toolCallId, preview);
      }
      if (toolName === "vibe_send") {
        const message = vibeSendMessage(event.args);
        if (message) this.sentMessages.set(toolCallId, message);
      }
      const row: ToolCallRow = {
        ...base,
        kind: "toolCall",
        assistantResponseId: this.responseId,
        toolCallId,
        toolName: ompToolName(toolName),
        inputText: "",
        ...(input && { input }),
        status: "running",
        startedAt: base.createdAt,
      };
      this.tools.set(toolCallId, row);
      existing = row;
      this.sink.append(row);
    }
    const result = record(event.partialResult ?? event.result);
    const details = record(result?.details);
    if (event.type === "tool_execution_end" && existing?.status === "running") {
      const status = ompToolStatus(event.isError, event.cancelled);
      if (toolName === "task" && status === "error")
        this.logTaskFailure("execute-task-tool", toolCallId, undefined, undefined, ompToolTextExcerpt(result?.content));
      const plan =
        toolName === "todo" && status === "success" ? ompTodoPlan(details?.phases) : undefined;
      const fileInput = isOmpFileTool(toolName)
        ? ((status === "success" ? this.writePreviews.get(toolCallId) : undefined) ??
          ompFileToolInput(
            toolName,
            event.args ?? existing.input,
            details,
            status === "success",
            scope,
          ))
        : undefined;
      this.writePreviews.delete(toolCallId);
      const fields = ompToolResultFields(
        toolName,
        status,
        result,
        scope,
        fileInput,
        this.sentMessages.get(toolCallId),
        plan,
      );
      this.sentMessages.delete(toolCallId);
      const row: ToolCallRow = {
        ...existing,
        ...(fileInput && { input: fileInput }),
        status,
        endedAt: Date.now(),
        ...fields,
        output: fields.output,
      };
      this.tools.set(toolCallId, row);
      this.sink.upsert(row);
      if (plan) this.sink.setPlan?.(plan);
    } else if (
      event.type === "tool_execution_update" &&
      (toolName === "wait" || (toolName === "eval" && scope.personal)) &&
      existing?.status === "running"
    ) {
      const { output } = ompToolResultFields(toolName, "running", result, scope);
      if (output && output.text !== existing.output?.text) {
        const row = { ...existing, output };
        this.tools.set(toolCallId, row);
        this.sink.upsert(row);
      }
    }
    if (toolName === "task" && this.tools.get(toolCallId)?.toolName === "Task" && details) {
      if (Array.isArray(details.progress))
        for (const child of details.progress) this.child(toolCallId, child, false);
      if (Array.isArray(details.results))
        for (const child of details.results) this.child(toolCallId, child, true);
    }
  }
  private child(toolId: string, value: unknown, result: boolean) {
    const child = projectTaskChild(value, result);
    if (!child) return;
    const { status } = child;
    const key = JSON.stringify([toolId, child.id]);
    const previous = this.children.get(key);
    if (
      this.childResults?.has(key) ||
      (previous && isSettledTaskChild(previous.status) && !result) ||
      (previous?.status === "running" && status === "unknown")
    )
      return;
    if (result) {
      (this.childResults ??= new Set()).add(key);
      if (status === "failed") {
        const source = record(value);
        this.logTaskFailure(
          "task-result",
          toolId,
          child.id,
          child.failureReason ?? previous?.failureReason,
          source?.error ?? source?.output,
        );
      }
    }
    const summaryText = child.summaryText ?? previous?.summaryText ?? "";
    const taskText = child.taskText ?? previous?.taskText;
    const failureReason =
      status === "failed" ? (child.failureReason ?? previous?.failureReason) : undefined;
    if (
      previous?.status === status &&
      previous.summaryText === summaryText &&
      previous.taskText === taskText &&
      previous.failureReason === failureReason
    )
      return;
    const row: SubagentRow = {
      ...(previous ?? this.base()),
      kind: "subagent",
      parentToolCallId: toolId,
      agentId: child.id,
      subagentType: child.subagentType,
      taskText,
      failureReason,
      summaryText,
      status,
      ...(status === "running"
        ? { startedAt: previous?.startedAt ?? Date.now() }
        : isSettledTaskChild(status)
          ? { endedAt: Date.now() }
          : {}),
    };
    this.children.set(key, row);
    if (previous) this.sink.upsert(row);
    else this.sink.append(row);
  }

  private logTaskFailure(
    stage: string,
    parentToolCallId: string | undefined,
    agentId: string | undefined,
    failureReason: SubagentRow["failureReason"],
    cause: unknown,
  ) {
    logger.warn(undefined, "OMP task failed", {
      operation: "task",
      stage,
      turnId: diagnosticOperationId(this.sink.turnId),
      parentToolCallId: diagnosticOperationId(parentToolCallId),
      agentId: diagnosticOperationId(agentId),
      reason: failureReason ?? "task-failed",
      error: diagnosticError(cause),
    });
  }

  finish(state: End, reply?: string): void {
    if (this.finished) return;
    if (reply && ![...this.blocks.values()].some((row) => row.kind === "assistantText")) {
      this.text(-1, "assistantText", reply, false);
    }
    this.closeBlocks(state);
    // 缺少结束事件时不推测成功；只把被取消或失败的宿主执行收口。
    const endedAt = Date.now();
    if (state !== "complete") {
      for (const row of this.tools.values())
        if (row.status === "running") {
          this.sink.upsert({
            ...row,
            status: state === "interrupted" ? "cancelled" : "error",
            endedAt,
            ...(state === "failed"
              ? { error: { code: "fault.omp.executionFailed", message: "未提供具体失败原因" } }
              : {}),
          });
        }
    }
    // 父执行结束并不能证明后台子代理的实际结果。
    for (const row of this.children.values())
      if (row.status === "running") {
        this.sink.upsert({ ...row, status: "unknown" });
      }
    this.durations.clear();
    this.finished = true;
  }
}
