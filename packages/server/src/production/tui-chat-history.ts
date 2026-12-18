import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { ModelSelection } from "@zcode/shared/model-selection";
import type {
  AssistantTextRow,
  PlanState,
  SubagentRow,
  ToolCallRow,
  TurnHeaderRow,
  WireConversationRow,
} from "@zcode/shared/zcode-protocol-v4";
import { nativeLocalCommandOutput, publicChildCommandOutput } from "./omp-child-command.js";
import type { OmpSessionManager, SdkModules } from "./omp-sdk.js";
import { nativeRecord } from "./omp-native-events.js";
import { assignedTaskChildren } from "./omp-task-history.js";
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
import {
  isOmpUserSkillMessage,
  journalInputIdentity,
  ompSkillDraft,
  webSkillInputId,
} from "./omp-skill-command.js";
import { projectOmpUsage, savedOmpMode, savedOmpTeam } from "./omp-usage.js";
import {
  applyBackgroundTaskResults,
  readOmpWorkers,
  teamJournalWorkers,
  type EvalWorker,
} from "./omp-worker-history.js";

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
  return { key: `v14:${mtimeNs}:${ctimeNs}:${size}`, modifiedAt: Number(mtimeMs) };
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
      if (write && manager.isOwnedElsewhere())
        throw new TuiChatConflict(TuiChatConflict.busyMessage);
      if ((await tuiChatFileVersion(file)).key !== version.key)
        throw new TuiChatConflict("OMP 会话刚刚更新，请重试。");
      const binding = { root: this.root, file, nativeId, version: version.key };
      const projection =
        version.key === source.version
          ? undefined
          : await this.snapshot(manager, file, nativeId, version.modifiedAt, priorRows);
      const snapshot =
        projection && (projection.rows.length || projection.teamEntryId)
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

  private async snapshot(
    manager: OmpSessionManager,
    file: string,
    nativeId: string,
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
      workers: await readOmpWorkers(
        this.sdk,
        file,
        nativeId,
        transcript.messages,
        teamJournalWorkers(manager, nativeId),
        priorRows,
      ),
      personal: true,
      filePreviewRoot: manager.getCwd(),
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
    const team = savedOmpTeam(manager);
    return {
      rows,
      plan,
      userEntryRows,
      phase,
      selection,
      teamEnabled: team.enabled,
      teamEntryId: team.entryId,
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

function toolResultsByCall(messages: readonly OmpTuiMessage[]) {
  // 只配对先出现的真实调用；未执行的占位结果不能还原为实际工作记录。
  const pending = new Map<string, OmpTuiContentBlock>();
  const results = new Map<OmpTuiContentBlock, OmpTuiMessage | null>();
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

function transcriptTimestamp(value: number | undefined) {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
}

type KnownAssignment = { tool: ToolCallRow; children: Map<string, SubagentRow> };

function knownAssignments(rows: readonly WireConversationRow[] | undefined) {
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

function appendTool(
  rows: WireConversationRow[],
  base: Pick<ToolCallRow, "turnId" | "createdAt" | "createdAtSeq" | "assistantResponseId">,
  toolCallId: string,
  toolName: string,
  result: OmpTuiMessage | undefined,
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

export function projectTranscript(
  messages: readonly OmpTuiMessage[],
  createdAt: number,
  options?: {
    childTranscript?: boolean;
    personal?: boolean;
    filePreviewRoot?: string;
    priorRows?: readonly WireConversationRow[];
    workers?: readonly EvalWorker[];
    onUserRow?: (message: OmpTuiMessage, index: number) => void;
    live?: { message?: OmpTuiMessage | null; pendingToolCalls?: ReadonlySet<string> };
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
