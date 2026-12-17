import { isAbsolute, relative, sep } from "node:path";
import { createUuid, redactTelemetryText } from "@zcode/shared";
import { PROTOCOL_V4_LIMITS, vibeToolDisplaySchema } from "@zcode/shared/zcode-protocol-v4";
import type {
  AssistantTextRow,
  PlanState,
  ReasoningRow,
  SubagentRow,
  ToolCallRow,
  WireConversationRow,
} from "@zcode/shared/zcode-protocol-v4";
import { ompKnowledgeOutput } from "./omp-knowledge-output.js";
import {
  ompPublishedFileFailure,
  ompPublishedFileOutput,
  PUBLISH_FILE_TOOL,
} from "./omp-published-file.js";
import { deliveredTaskFailure, taskFailureReason } from "./omp-task-failure.js";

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

export function isOmpFileTool(name: string): boolean {
  return name === "read" || name === "write" || name === "edit";
}

export function ompFileToolInput(
  name: string,
  args: unknown,
  details?: unknown,
  includePreview = false,
  workspaceRoot?: string,
) {
  if (!isOmpFileTool(name)) return;
  const input = record(args);
  // 讨论的展示工作区不是实际执行目录，不能用浏览器里的工作区拼接宿主路径。
  const displayPath = (path: string) => {
    if (!workspaceRoot || !isAbsolute(path)) return path;
    const inside = relative(workspaceRoot, path);
    // 根目录自身相对化后为空串，仍应显示为 "." 而不是宿主绝对路径。
    if (inside === "") return ".";
    return inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)
      ? inside.split(sep).join("/")
      : path;
  };
  // 只转发展示用的小段文本，不把原始工具参数或 SDK 结果放入协议行。
  const result = name === "edit" ? record(details) : undefined;
  const files = Array.isArray(result?.perFileResults)
    ? result.perFileResults
    : result
      ? [result]
      : [];
  if (files.length) {
    let remaining = includePreview ? PROTOCOL_V4_LIMITS.toolOutputFinalHeadBytes : 0;
    const changes = files.flatMap((value) => {
      const file = record(value);
      if (typeof file?.path !== "string" || !file.path || file.isError === true) return [];
      const { oldText, newText } = file;
      if (remaining && typeof oldText === "string" && typeof newText === "string") {
        const size = Buffer.byteLength(oldText) + Buffer.byteLength(newText);
        if (size <= remaining) {
          remaining -= size;
          return [[displayPath(file.path), { oldText, newText }] as const];
        }
      }
      return [[displayPath(file.path), {}] as const];
    });
    if (changes.length) return { changes: Object.fromEntries(changes) };
  }
  const readResult = name === "read" ? record(details) : undefined;
  const path = result?.path ?? input?.path ?? readResult?.resolvedPath;
  if (typeof path !== "string" || !path) return;
  const content = input?.content;
  return {
    path: displayPath(path),
    // OMP 的目录正文是树形列表，不含类型标签；只投影 SDK 明确给出的目录事实。
    ...(readResult?.isDirectory === true && { entryType: "directory" as const }),
    ...(name === "write" &&
      includePreview &&
      typeof content === "string" &&
      Buffer.byteLength(content) <= PROTOCOL_V4_LIMITS.toolOutputFinalHeadBytes && { content }),
  };
}

export function ompBashInput(args: unknown) {
  const { command, description } = record(args) ?? {};
  if (typeof command !== "string" || !command) return;
  return { command, ...(typeof description === "string" && description && { description }) };
}

export function ompBashOutput(content: unknown): ToolCallRow["output"] {
  const blocks = Array.isArray(content) ? content : [];
  const text =
    typeof content === "string"
      ? content
      : blocks
          .flatMap((value) => {
            const block = record(value);
            return block?.type === "text" && typeof block.text === "string" ? [block.text] : [];
          })
          .join("\n");
  if (!text.trim()) return;
  // 仅投影 OMP 返回的文本，不传结果元数据、图片或日志文件位置。
  const { toolOutputFinalHeadBytes: head, toolOutputFinalTailBytes: tail } = PROTOCOL_V4_LIMITS;
  const truncated = text.length > head + tail || Buffer.byteLength(text) > head + tail;
  let output = text;
  if (truncated) {
    const bytes = Buffer.from(text);
    let headEnd = head;
    let tailStart = bytes.length - tail;
    // 切点落在 UTF-8 续字节上时，向保留片段内侧移动，避免半个字符变成替换符。
    while ((bytes[headEnd]! & 0xc0) === 0x80) headEnd--;
    while ((bytes[tailStart]! & 0xc0) === 0x80) tailStart++;
    output = `${bytes.toString("utf8", 0, headEnd)}\n…（输出已截断）…\n${bytes.toString("utf8", tailStart)}`;
  }
  return { text: "", display: { kind: "bash_output", output, truncated } };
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

export function ompToolFailure(
  toolName: string,
  publishFailureContent?: unknown,
): NonNullable<ToolCallRow["error"]> {
  return toolName === "vibe_spawn"
    ? {
        code: "fault.omp.subagentStartFailed",
        message: "未能启动子代理。请确认所选子代理可用，再重试调研。",
      }
    : {
        code: "fault.omp.toolFailed",
        message:
          (toolName === PUBLISH_FILE_TOOL && ompPublishedFileFailure(publishFailureContent)) ||
          "OMP 工具执行失败。",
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
    const phase = record(value);
    if (!Array.isArray(phase?.tasks)) return;
    for (const [taskIndex, taskValue] of phase.tasks.entries()) {
      const task = record(taskValue);
      if (task?.status === "abandoned") continue;
      if (typeof task?.content !== "string") return;
      const status = task.status === "in_progress" ? "inProgress" : task.status;
      if (status !== "pending" && status !== "inProgress" && status !== "completed") return;
      items.push({ id: `${phaseIndex}:${taskIndex}`, content: task.content, status });
    }
  }
  return { items, updatedAt };
}

export function ompTodoOutput(plan: PlanState): NonNullable<ToolCallRow["output"]> {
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
  if (typeof value !== "string" || !value.trim()) return;
  const text = redactTelemetryText(
    value
      .slice(0, 4096)
      .replace(/\bfile:[\\/]+[^\s"'`<>\]]*/giu, (uri) => `{path}${uri.match(/\)+$/u)?.[0] ?? ""}`),
    { maxLength: 2048 },
  )
    .replace(/(^|[\s"'`(=])(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s"'`<>]+/gu, "$1{path}")
    .trim();
  return text || undefined;
}

const vibeTools = new Set(["vibe_spawn", "vibe_wait", "vibe_send", "vibe_list", "vibe_kill"]);

export function vibeSendMessage(args: unknown) {
  const message = record(args)?.message;
  if (typeof message !== "string") return;
  // OMP 的发送结果只有接收方和投递方式，正文取自同一次调用的参数。
  const preview = message
    .slice(0, 2048)
    .split("\n")
    .map((line) => taskSummary(line) ?? "")
    .join("\n")
    .trim();
  if (!preview) return;
  return Math.max(preview.length, message.length) > 2048 ? preview.slice(0, 2047) + "…" : preview;
}

export function ompVibeOutput(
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

export function ompToolTextExcerpt(content: unknown): ToolCallRow["output"] {
  const text = taskSummary(
    Array.isArray(content)
      ? content
          .flatMap((value) => {
            const block = record(value);
            return block?.type === "text" && typeof block.text === "string" ? [block.text] : [];
          })
          .join("\n")
      : content,
  );
  if (text) return { text };
}

export function projectTaskChild(value: unknown, result: boolean) {
  const child = record(value);
  if (typeof child?.id !== "string" || !child.id || typeof child.agent !== "string") return;
  const status = childState(child, result);
  if (!status) return;
  return {
    id: child.id,
    subagentType: child.agent,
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
  private tools = new Map<string, ToolCallRow>();
  private writePreviews = new Map<string, ReturnType<typeof ompFileToolInput>>();
  private sentMessages = new Map<string, string>();
  private children = new Map<string, SubagentRow>();
  private childResults?: Set<string>;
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
          if (
            job?.type !== "task" ||
            job.status !== "failed" ||
            typeof job.agentId !== "string" ||
            job.agentId !== job.jobId
          )
            continue;
          const matches = [...this.children.entries()].filter(
            ([, child]) => child.agentId === job.agentId,
          );
          const entry = matches.length === 1 ? matches[0] : undefined;
          if (!entry) continue;
          const [key, child] = entry;
          if (child.status === "success" || child.status === "cancelled" || child.failureReason)
            continue;
          const failureReason = deliveredTaskFailure(job.agentId, message.content);
          if (!failureReason) continue;
          const row: SubagentRow = {
            ...child,
            status: "failed",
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
      if (block?.type === "redactedThinking") return;
      const kind =
        type.startsWith("thinking") && block?.narration !== true ? "reasoning" : "assistantText";
      if (type.endsWith("_delta") && update.delta) this.text(index, kind, update.delta, true);
      if (type.endsWith("_end") && typeof update.content === "string") {
        this.text(index, kind, update.content, false);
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

  private text(index: number, kind: TextRow["kind"], value: string, delta: boolean) {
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
    const next: TextRow =
      row.kind === "reasoning"
        ? {
            ...row,
            state: state === "complete" ? "complete" : "interrupted",
            durationMs: Math.max(0, Date.now() - row.createdAt),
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
    const previewRoot = this.sink.filePreviewRoot;
    const showFileDetails =
      this.sink.showChatToolDetails || (previewRoot && isOmpFileTool(toolName));
    let existing = this.tools.get(toolCallId);
    if (
      !existing &&
      (event.type === "tool_execution_start" ||
        (event.type === "tool_execution_end" && vibeTools.has(toolName)))
    ) {
      const base = this.base();
      let input: ReturnType<typeof ompBashInput> | ReturnType<typeof ompFileToolInput>;
      if (this.sink.showChatToolDetails && toolName === "bash") input = ompBashInput(event.args);
      else if (showFileDetails)
        input = ompFileToolInput(toolName, event.args, undefined, false, previewRoot);
      if (showFileDetails && toolName === "write")
        this.writePreviews.set(
          toolCallId,
          ompFileToolInput(toolName, event.args, undefined, true, previewRoot),
        );
      if (toolName === "vibe_send") {
        const message = vibeSendMessage(event.args);
        if (message) this.sentMessages.set(toolCallId, message);
      }
      const row: ToolCallRow = {
        ...base,
        kind: "toolCall",
        assistantResponseId: this.responseId,
        toolCallId,
        toolName: toolName === "task" ? "Task" : toolName === "todo" ? "TodoWrite" : toolName,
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
      const plan =
        toolName === "todo" && status === "success" ? ompTodoPlan(details?.phases) : undefined;
      const fileInput = showFileDetails
        ? ((status === "success" ? this.writePreviews.get(toolCallId) : undefined) ??
          ompFileToolInput(toolName, event.args, details, status === "success", previewRoot))
        : undefined;
      this.writePreviews.delete(toolCallId);
      const output =
        this.sink.showChatToolDetails && toolName === "bash"
          ? ompBashOutput(result?.content)
          : previewRoot && toolName === "read"
            ? ompToolTextExcerpt(result?.content)
            : (ompVibeOutput(
                toolName,
                result?.content,
                details,
                this.sentMessages.get(toolCallId),
              ) ??
              (this.sink.showChatToolDetails && event.isError === false && status === "success"
                ? ompPublishedFileOutput(toolName, details)
                : undefined) ??
              (status === "success"
                ? ompKnowledgeOutput(toolName, result?.content, details?.structuredContent)
                : undefined));
      this.sentMessages.delete(toolCallId);
      const row: ToolCallRow = {
        ...existing,
        ...(fileInput && { input: fileInput }),
        status,
        endedAt: Date.now(),
        ...(output && { output }),
        ...(plan && { output: ompTodoOutput(plan) }),
        ...(status === "error"
          ? {
              error: ompToolFailure(
                toolName,
                this.sink.showChatToolDetails ? result?.content : undefined,
              ),
            }
          : {}),
      };
      this.tools.set(toolCallId, row);
      this.sink.upsert(row);
      if (plan) this.sink.setPlan?.(plan);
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
    if (result) (this.childResults ??= new Set()).add(key);
    const summaryText = child.summaryText ?? previous?.summaryText ?? "";
    const failureReason =
      status === "failed" ? (child.failureReason ?? previous?.failureReason) : undefined;
    if (
      previous?.status === status &&
      previous.summaryText === summaryText &&
      previous.failureReason === failureReason
    )
      return;
    const row: SubagentRow = {
      ...(previous ?? this.base()),
      kind: "subagent",
      parentToolCallId: toolId,
      agentId: child.id,
      subagentType: child.subagentType,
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
              ? { error: { code: "fault.omp.executionFailed", message: "OMP 执行失败。" } }
              : {}),
          });
        }
    }
    // 父执行结束并不能证明后台子代理的实际结果。
    for (const row of this.children.values())
      if (row.status === "running") {
        this.sink.upsert({ ...row, status: "unknown" });
      }
    this.finished = true;
  }
}
