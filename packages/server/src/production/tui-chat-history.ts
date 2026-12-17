import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { ModelSelection } from "@zcode/shared/model-selection";
import { ompKnowledgeOperation } from "@zcode/shared/zcode-protocol-v4";
import type {
  AssistantTextRow,
  PlanState,
  SubagentRow,
  ToolCallRow,
  TurnHeaderRow,
  WireConversationRow,
} from "@zcode/shared/zcode-protocol-v4";
import { nativeLocalCommandOutput, publicChildCommandOutput } from "./omp-child-command.js";
import { ompKnowledgeOutput } from "./omp-knowledge-output.js";
import { ompPublishedFileOutput, PUBLISH_FILE_TOOL } from "./omp-published-file.js";
import type { OmpSessionManager, SdkModules } from "./omp-sdk.js";
import { nativeChildTerminalStatus, nativeRecord } from "./omp-native-events.js";
import {
  isOmpFileTool,
  isSettledTaskChild,
  ompBashInput,
  ompBashOutput,
  ompFileToolInput,
  ompTodoOutput,
  ompTodoPlan,
  ompToolFailure,
  ompToolStatus,
  ompToolTextExcerpt,
  ompVibeOutput,
  projectTaskChild,
  vibeSendMessage,
} from "./native-rows.js";
import { deliveredTaskFailure } from "./omp-task-failure.js";
import {
  isOmpUserSkillMessage,
  journalInputIdentity,
  ompSkillDraft,
  webSkillInputId,
} from "./omp-skill-command.js";
import { projectOmpUsage, savedOmpMode } from "./omp-usage.js";

export interface OmpTuiSessionInfo {
  id: string;
  path: string;
  cwd: string;
  title?: string;
  firstMessage: string;
  created: Date;
  modified: Date;
}

interface OmpTuiContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  duration?: number;
  narration?: boolean;
  id?: string;
  name?: string;
  arguments?: unknown;
}

export interface OmpTuiMessage {
  role: string;
  customType?: string;
  attribution?: string;
  timestamp?: number;
  display?: boolean;
  excludeFromContext?: boolean;
  content?: string | readonly OmpTuiContentBlock[];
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

export interface TuiChatSummary {
  sessionId: string;
  nativeId: string;
  file: string;
  directory: string;
  title: string;
  customTitle: boolean;
  createdAt: number;
  lastActivityAt: number;
}

export type TuiChatSource = {
  root: string;
  file?: string;
  nativeId?: string;
  version?: string;
  statusVersion?: string;
};
type TuiChatTarget = { file: string; nativeId?: string; version?: string };
export class TuiChatConflict extends Error {
  static readonly busyMessage = "OMP TUI 正占用此会话，请切换或退出该会话后重试。";
  readonly publicMessage = true;
}

export async function tuiChatFileVersion(
  file: string,
): Promise<{ key: string; modifiedAt: number }> {
  const { mtimeNs, ctimeNs, size, mtimeMs } = await stat(file, { bigint: true });
  // Changing the projection version replays journals with the current transcript reader.
  return { key: `v12:${mtimeNs}:${ctimeNs}:${size}`, modifiedAt: Number(mtimeMs) };
}

export async function sessionFileWithin(root: string, file: string): Promise<string> {
  const actual = await realpath(file);
  const fromRoot = relative(root, actual);
  if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(".." + sep) || isAbsolute(fromRoot))
    throw new Error("OMP 会话不在当前会话目录内。");
  return actual;
}

async function projectDirectory(cwd: string): Promise<string | undefined> {
  if (!isAbsolute(cwd)) return undefined;
  try {
    const actual = await realpath(cwd);
    if ((await stat(actual)).isDirectory()) return actual;
  } catch {
    // 已删除或无法访问的项目不能在 Web 续聊。
  }
}

type Recent = { sessionId: string; createdAt: number; lastActivityAt: number };
export function compareRecentChats(a: Recent, b: Recent): number {
  return (
    b.lastActivityAt - a.lastActivityAt ||
    b.createdAt - a.createdAt ||
    a.sessionId.localeCompare(b.sessionId)
  );
}

export class TuiChatHistory {
  readonly root: string;
  constructor(private readonly sdk: SdkModules) {
    this.root = resolve(sdk.getSessionsDir());
  }

  owns(source: TuiChatSource): boolean {
    return source.root === this.root;
  }

  async list(
    projectLimit: number,
    sessionLimit: number,
    onlyDirectory?: string,
  ): Promise<TuiChatSummary[]> {
    const root = await realpath(this.root).catch(() => undefined);
    if (!root) return [];
    // SDK 的 TUI 列表会将置顶提到最前；Web 按实际活动排序，不沿用置顶。
    const sessions = (await this.sdk.SessionManager.listAll())
      .filter(({ firstMessage }) => firstMessage.trim() && firstMessage !== "(no messages)")
      .map((info) => ({
        info,
        sessionId: this.webId(info.id),
        createdAt: info.created.getTime(),
        lastActivityAt: info.modified.getTime(),
      }))
      .sort(compareRecentChats);
    const projects = new Map<string, number>();
    const paths = new Map<string, string | undefined>();
    const seen = new Set<string>();
    const list: TuiChatSummary[] = [];
    for (const { info, sessionId, createdAt, lastActivityAt } of sessions) {
      if (seen.has(sessionId)) continue;
      if (!paths.has(info.cwd)) paths.set(info.cwd, await projectDirectory(info.cwd));
      const directory = paths.get(info.cwd);
      if (!directory || (onlyDirectory !== undefined && directory !== onlyDirectory)) continue;
      const count = projects.get(directory);
      if (count === sessionLimit || (count === undefined && projects.size === projectLimit))
        continue;
      const file = await sessionFileWithin(root, info.path).catch(() => undefined);
      if (!file) continue;
      const customTitle = info.title?.trim();
      list.push({
        sessionId,
        nativeId: info.id,
        file,
        directory,
        title: (customTitle || info.firstMessage.trim()).replace(/\s+/gu, " ").slice(0, 120),
        customTitle: Boolean(customTitle),
        createdAt,
        lastActivityAt,
      });
      seen.add(sessionId);
      projects.set(directory, (count ?? 0) + 1);
      if (list.length === projectLimit * sessionLimit) break;
    }
    return list;
  }

  private webId(id: string): string {
    return "tui-" + createHash("sha256").update(this.root).update("\0").update(id).digest("hex");
  }

  private async validate(
    manager: OmpSessionManager,
    source: TuiChatTarget,
    directory: string,
    webId: string,
  ) {
    const header = manager.getHeader();
    if (
      !header ||
      (source.nativeId ? header.id !== source.nativeId : this.webId(header.id) !== webId) ||
      header.origin ||
      (await projectDirectory(header.cwd ?? "")) !== directory
    )
      throw new Error("OMP 会话已变更或工作目录不可用。");
    return header.id;
  }

  async open(
    source: TuiChatTarget,
    directory: string,
    webId: string,
    write: boolean,
    priorRows?: readonly WireConversationRow[],
  ) {
    const file = await sessionFileWithin(await realpath(this.root), source.file);
    const version = await tuiChatFileVersion(file);
    if (!write && version.key === source.version) return;
    const manager = await this.sdk.SessionManager.open(file, undefined, undefined, {
      readOnly: !write,
      throwIfMissing: true,
      runtimeOwnership: write,
      suppressBreadcrumb: true,
    }).catch((error: unknown) => {
      // 旧 Windows SDK 的 runtimeOwnership 会在 open 时拒绝，并把源路径写入错误。
      if (
        write &&
        error instanceof Error &&
        /another live omp (?:owner|process)/.test(error.message)
      )
        throw new TuiChatConflict(TuiChatConflict.busyMessage);
      throw error;
    });
    try {
      const nativeId = await this.validate(manager, source, directory, webId);
      // 新版 SDK 的 open 不再申请租约，直接写入遇占用会分叉。只让写模式用本
      // manager 显式申请原生租约；空闲时此调用会持有租约直到同一 manager 关闭。
      if (write && manager.isOwnedElsewhere()) throw new TuiChatConflict(TuiChatConflict.busyMessage);
      if ((await tuiChatFileVersion(file)).key !== version.key)
        throw new TuiChatConflict("OMP 会话刚刚更新，请重试。");
      const binding = { root: this.root, file, nativeId, version: version.key };
      const projection =
        version.key === source.version
          ? undefined
          : this.snapshot(manager, version.modifiedAt, priorRows);
      const snapshot = projection?.rows.length
        ? { ...projection, source: binding, lastActivityAt: version.modifiedAt }
        : undefined;
      if (!write && !snapshot) throw new Error("OMP 会话没有可读取的对话历史。");
      if (!write) await manager.close();
      return { snapshot, manager: write ? manager : undefined };
    } catch (error) {
      await manager.close();
      throw error;
    }
  }

  private snapshot(
    manager: OmpSessionManager,
    at: number,
    priorRows?: readonly WireConversationRow[],
  ) {
    const transcript = manager.buildSessionContext({ transcript: true });
    // 普通消息沿用对象身份；Skill 投影重新构造对象，使用随原生条目保存的提交身份。
    let entryIds: Map<OmpTuiMessage | string, string> | undefined;
    if (priorRows?.some((row) => row.kind === "userInput" && row.entityId)) {
      entryIds = new Map();
      for (const entry of manager.getBranchView()) {
        const identity = journalInputIdentity(entry);
        if (identity) entryIds.set(identity, entry.id);
      }
    }
    const userEntryRows = entryIds && new Map<string, number>();
    const { rows, phase } = projectTranscript(transcript.messages, at, {
      priorRows,
      showPublishedFiles: true,
      onUserRow:
        entryIds && userEntryRows
          ? (message, index) => {
              const identity = message.role === "user" ? message : webSkillInputId(message.details);
              const id = identity && entryIds?.get(identity);
              if (id) userEntryRows.set(id, index);
            }
          : undefined,
    });
    const model = transcript.models.default;
    const slash = model?.indexOf("/") ?? -1;
    const effort = transcript.configuredThinkingLevel ?? transcript.thinkingLevel;
    const selection: ModelSelection | undefined =
      model && slash > 0
        ? {
            providerId: model.slice(0, slash),
            modelId: model.slice(slash + 1),
            ...(effort ? { options: { reasoningLevel: effort } } : {}),
          }
        : undefined;
    const customTitle = manager.getSessionName()?.trim();
    const first = rows.find((row) => row.kind === "userInput")?.text ?? "";
    // 当前计划来自最后一条成功的 Todo 更新；历史卡单独保留每次更新的内容。
    let plan: PlanState | undefined;
    for (const message of transcript.messages) {
      if (
        message.role !== "toolResult" ||
        message.toolName !== "todo" ||
        message.isError !== false ||
        message.details?.__synthetic === true
      )
        continue;
      const next = ompTodoPlan(
        message.details?.phases,
        transcriptTimestamp(message.timestamp) ?? at,
      );
      if (next) plan = next;
    }
    return {
      rows,
      plan,
      userEntryRows,
      phase,
      selection,
      usage: projectOmpUsage(manager, {
        activeModel: selection && {
          providerId: selection.providerId,
          modelId: selection.modelId,
          name: selection.modelId,
        },
        activeMode: savedOmpMode(manager),
        effectiveThinkingLevel: transcript.thinkingLevel,
      }),
      title: (customTitle || first.trim()).replace(/\s+/gu, " ").slice(0, 120),
      customTitle: Boolean(customTitle),
    };
  }
}

function toolResultsByCall(
  messages: readonly OmpTuiMessage[],
  allTools: boolean,
  showPublishedFiles: boolean,
) {
  // 只配对先出现的真实调用；未执行的占位结果不能还原为实际工作记录。
  const pending = new Map<string, OmpTuiContentBlock>();
  const results = new Map<OmpTuiContentBlock, OmpTuiMessage>();
  for (const message of messages) {
    if (message.role === "assistant" && typeof message.content !== "string") {
      for (const block of message.content ?? []) {
        if (
          block.type === "toolCall" &&
          block.id &&
          (allTools ||
            block.name === "task" ||
            block.name === "todo" ||
            block.name === "bash" ||
            block.name === "vibe_send" ||
            (showPublishedFiles && block.name === PUBLISH_FILE_TOOL) ||
            (block.name && (isOmpFileTool(block.name) || ompKnowledgeOperation(block.name))))
        )
          pending.set(block.id, block);
      }
    } else if (message.role === "toolResult" && message.toolCallId) {
      const call = pending.get(message.toolCallId);
      if (!call || call.name !== message.toolName) continue;
      pending.delete(message.toolCallId);
      if (typeof message.isError === "boolean" && message.details?.__synthetic !== true)
        results.set(call, message);
    }
  }
  return results;
}

function transcriptTimestamp(value: number | undefined) {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function assignedTaskChildren(details: OmpTuiMessage["details"]) {
  type Child = NonNullable<ReturnType<typeof projectTaskChild>> & {
    index: number;
    hasResult?: true;
  };
  const children = new Map<string, Child>();
  const readIndex = (value: unknown, fallback: number) => {
    const index = value && typeof value === "object" && "index" in value ? value.index : undefined;
    return typeof index === "number" && Number.isSafeInteger(index) && index >= 0
      ? index
      : fallback;
  };

  // 混合 Task 的 progress 按原始批次排列；results 只覆盖同 ID 的结果，不把阻塞子代理移到最前。
  if (Array.isArray(details?.progress)) {
    for (const [position, value] of details.progress.entries()) {
      const child = projectTaskChild(value, false);
      if (!child) continue;
      const previous = children.get(child.id);
      if (!previous) {
        children.set(child.id, { ...child, index: readIndex(value, position) });
      } else if (!isSettledTaskChild(previous.status) && isSettledTaskChild(child.status)) {
        previous.status = child.status;
        previous.failureReason = child.failureReason;
        previous.summaryText = child.summaryText ?? previous.summaryText;
      } else {
        previous.summaryText ??= child.summaryText;
      }
    }
  }
  if (Array.isArray(details?.results)) {
    for (const value of details.results) {
      const child = projectTaskChild(value, true);
      if (!child) continue;
      const previous = children.get(child.id);
      if (previous?.hasResult) continue;
      if (previous) {
        previous.status = child.status;
        previous.failureReason = child.failureReason;
        previous.summaryText = child.summaryText ?? previous.summaryText;
        previous.hasResult = true;
      } else {
        children.set(child.id, {
          ...child,
          index: readIndex(value, Number.MAX_SAFE_INTEGER),
          hasResult: true,
        });
      }
    }
  }
  return [...children.values()].sort((a, b) => a.index - b.index);
}

type KnownTask = { tool: ToolCallRow; children: Map<string, SubagentRow> };

function knownTasks(rows: readonly WireConversationRow[] | undefined) {
  const tasks = new Map<string, KnownTask>();
  for (const row of rows ?? []) {
    if (row.kind === "toolCall" && row.toolName === "Task")
      tasks.set(row.toolCallId, { tool: row, children: new Map() });
    else if (row.kind === "subagent" && row.agentId && row.parentToolCallId)
      tasks.get(row.parentToolCallId)?.children.set(row.agentId, row);
  }
  return tasks;
}

function appendTool(
  rows: WireConversationRow[],
  base: Pick<ToolCallRow, "turnId" | "createdAt" | "createdAtSeq" | "assistantResponseId">,
  toolCallId: string,
  toolName: string,
  result: OmpTuiMessage | undefined,
  known: KnownTask | undefined,
  backgroundTasks: Map<string, number | null>,
  args: unknown,
  fields?: Pick<ToolCallRow, "input" | "output">,
  liveStatus?: "inputStreaming" | "running",
  showPublishedFiles?: boolean,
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
  rows.push({
    ...base,
    kind: "toolCall",
    rowId: rows.length,
    toolCallId,
    toolName: toolName === "task" ? "Task" : toolName === "todo" ? "TodoWrite" : toolName,
    inputText: "",
    output:
      (plan && ompTodoOutput(plan)) ??
      ompVibeOutput(
        toolName,
        result?.content,
        result?.details,
        toolName === "vibe_send" ? vibeSendMessage(args) : undefined,
      ) ??
      (showPublishedFiles && result?.isError === false && status === "success"
        ? ompPublishedFileOutput(toolName, result.details)
        : undefined) ??
      (status === "success"
        ? ompKnowledgeOutput(toolName, result?.content, result?.details?.structuredContent)
        : undefined),
    ...fields,
    status,
    endedAt,
    ...(status === "error"
      ? { error: ompToolFailure(toolName, showPublishedFiles ? result?.content : undefined) }
      : {}),
  });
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
      ...(prior?.actualModel && { actualModel: prior.actualModel }),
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

function applyBackgroundTaskResults(
  rows: WireConversationRow[],
  pending: Map<string, number | null>,
  jobs: unknown,
  content: unknown,
  endedAt: number,
) {
  if (!Array.isArray(jobs)) return;
  // 交付的结构化作业 ID 才能配对；模型消息中的同名结果不是终态证据。
  for (const value of jobs) {
    const job = nativeRecord(value);
    if (job?.type !== "task" || typeof job.agentId !== "string" || job.jobId !== job.agentId)
      continue;
    const status =
      job.status === "cancelled"
        ? "cancelled"
        : typeof job.status === "string"
          ? nativeChildTerminalStatus(job.status)
          : undefined;
    if (!status) continue;
    const rowId = pending.get(job.agentId);
    if (rowId == null) continue;
    const child = rows[rowId];
    if (child?.kind !== "subagent") continue;
    if (child.status === "failed" && status !== "failed") continue;
    const failureReason =
      status === "failed"
        ? (child.failureReason ?? deliveredTaskFailure(job.agentId, content))
        : undefined;
    rows[rowId] = { ...child, status, endedAt, failureReason };
    pending.set(job.agentId, null);
  }
}

export function projectTranscript(
  messages: readonly OmpTuiMessage[],
  createdAt: number,
  options?: {
    childTranscript?: boolean;
    showBashOutput?: boolean;
    showPublishedFiles?: boolean;
    priorRows?: readonly WireConversationRow[];
    onUserRow?: (message: OmpTuiMessage, index: number) => void;
    live?: { message?: OmpTuiMessage | null; pendingToolCalls?: ReadonlySet<string> };
  },
) {
  const { childTranscript = false, priorRows, live, showPublishedFiles = false } = options ?? {};
  const streaming = live?.message?.role === "assistant" ? live.message : undefined;
  const showBashOutput = options?.showBashOutput ?? !childTranscript;
  const rows: WireConversationRow[] = [];
  const toolResults = toolResultsByCall(messages, childTranscript, showPublishedFiles);
  const priorTasks = knownTasks(priorRows);
  const backgroundTasks = new Map<string, number | null>();
  let turn: TurnHeaderRow | undefined;
  let awaitingAssistant = false;
  let backgroundAt: number | undefined;
  for (const message of streaming ? [...messages, streaming] : messages) {
    const local = childTranscript ? nativeLocalCommandOutput(message) : undefined;
    if (local !== undefined) {
      const text = publicChildCommandOutput(local);
      if (text) {
        const at = transcriptTimestamp(message.timestamp) ?? turn?.endedAt ?? createdAt;
        const base = { turnId: `tui-turn-${rows.length}`, createdAt: at, createdAtSeq: 0 };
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
    if (background) {
      applyBackgroundTaskResults(rows, backgroundTasks, message.details?.jobs, message.content, at);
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
      const turnId = `tui-turn-${rows.length}`;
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
          turnId: `tui-turn-${rows.length}`,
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
          } else if (block.type === "toolCall" && block.id) {
            const result = toolResults.get(block);
            const prior = block.name === "task" ? priorTasks.get(block.id) : undefined;
            const liveStatus = live?.pendingToolCalls?.has(block.id)
              ? "running"
              : isStreaming
                ? "inputStreaming"
                : undefined;
            if ((!result && !prior?.children.size && !liveStatus) || !block.name) continue;
            appendText(text);
            text = undefined;
            appendTool(
              rows,
              base,
              block.id,
              block.name,
              result,
              prior,
              backgroundTasks,
              block.arguments,
              block.name === "bash" && showBashOutput
                ? { input: ompBashInput(block.arguments), output: ompBashOutput(result?.content) }
                : childTranscript
                  ? block.name === "read"
                    ? {
                        input: ompFileToolInput("read", block.arguments, result?.details),
                        output: ompToolTextExcerpt(result?.content),
                      }
                    : undefined
                  : {
                      input: ompFileToolInput(
                        block.name,
                        block.arguments,
                        result?.details,
                        result?.isError === false &&
                          !result.cancelled &&
                          !result.details?.__interrupted,
                      ),
                    },
              liveStatus,
              showPublishedFiles,
            );
          }
        }
        appendText(text);
      }
    }
  }
  // 等待工具回执或下一段模型输出时，日志的最后一轮仍由原生会话运行。
  if (turn && live && (awaitingAssistant || turn.state === "running")) {
    turn.state = "running";
    delete turn.endedAt;
  }
  const phase = turn?.state === "completedSuccess" ? "completedSuccess" : "completedInterrupted";
  return { rows, phase } as const;
}
