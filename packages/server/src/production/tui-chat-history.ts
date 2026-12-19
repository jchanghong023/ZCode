import { createHash } from "node:crypto";
import { opendir, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { createServiceLogger, diagnosticError, type DiagnosticError } from "@zcode/services/logger";
import type { ModelSelection } from "@zcode/shared/model-selection";
import type {
  AssistantTextRow,
  PlanState,
  TurnHeaderRow,
  WireConversationRow,
} from "@zcode/shared/zcode-protocol-v4";
import { diagnosticOperationId } from "../diagnostic-operation.js";
import { nativeLocalCommandOutput, publicChildCommandOutput } from "./omp-child-command.js";
import type { OmpSessionManager, SdkModules } from "./omp-sdk.js";
import { ompTodoPlan, ompToolName } from "./native-rows.js";
import {
  isOmpUserSkillMessage,
  journalInputIdentity,
  ompSkillDraft,
  webSkillInputId,
} from "./omp-skill-command.js";
import {
  appendTool,
  knownAssignments,
  toolResultsByCall,
  transcriptTimestamp,
  type OmpTuiMessage,
} from "./omp-transcript-tools.js";
import { projectOmpUsage, savedOmpMode, savedOmpTeam } from "./omp-usage.js";
import {
  applyBackgroundTaskResults,
  readOmpWorkers,
  teamJournalWorkers,
  type EvalWorker,
} from "./omp-worker-history.js";

export type { OmpTuiMessage } from "./omp-transcript-tools.js";

export interface OmpTuiSessionInfo {
  id: string;
  path: string;
  cwd: string;
  title?: string;
  firstMessage: string;
  created: Date;
  modified: Date;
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
const historyLog = createServiceLogger("omp-chat-history");
class SessionFileOutsideRoot extends Error {}
class SessionHeaderChanged extends Error {}

function historyError(error: unknown): DiagnosticError {
  if (error instanceof SessionFileOutsideRoot)
    return { kind: "Error", reason: "session-file-outside-history-root" };
  if (error instanceof SessionHeaderChanged)
    return { ...diagnosticError(error), reason: "session-header-or-directory-mismatch" };
  if (error instanceof TuiChatConflict)
    return {
      kind: "TuiChatConflict",
      reason:
        error.message === TuiChatConflict.busyMessage
          ? "tui-writer-in-use"
          : "session-version-changed",
    };
  return diagnosticError(error);
}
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
    throw new SessionFileOutsideRoot("OMP 会话不在当前会话目录内。");
  return actual;
}

async function projectDirectory(
  cwd: string,
  onInaccessible?: (error: unknown) => void,
): Promise<string | undefined> {
  if (!isAbsolute(cwd)) return undefined;
  try {
    const actual = await realpath(cwd);
    if ((await stat(actual)).isDirectory()) return actual;
  } catch (error) {
    // 已删除或无法访问的项目不能在 Web 续聊。
    onInaccessible?.(error);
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
    const report = (stage: string, error: DiagnosticError) =>
      historyLog.warn(undefined, "OMP chat history list failed", { operation: "list", stage, error });
    const root = await realpath(this.root).catch((error: unknown) => {
      const detail = diagnosticError(error);
      // 首次使用尚未创建会话目录属于正常空历史。
      if (detail.code !== "ENOENT") report("resolve-root", detail);
    });
    if (!root) return [];
    let rootUnreadable = false;
    try {
      // SDK 可能将枚举失败折叠成空列表，单独确认根目录可读。
      await (await opendir(root)).close();
    } catch (error) {
      rootUnreadable = true;
      report("read-root", diagnosticError(error));
    }
    // SDK 的 TUI 列表会将置顶提到最前；Web 按实际活动排序，不沿用置顶。
    const sessions = (await this.sdk.SessionManager.listAll().catch((error: unknown) => {
      if (!rootUnreadable) report("enumerate-sessions", diagnosticError(error));
      throw error;
    }))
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
    let skipped: Map<string, { stage: string; error: DiagnosticError; count: number }> | undefined;
    const skip = (stage: string, error: DiagnosticError) => {
      const key = `${stage}:${error.code ?? error.reason}`;
      const aggregate = (skipped ??= new Map()).get(key);
      if (aggregate) aggregate.count++;
      else skipped.set(key, { stage, error, count: 1 });
    };
    for (const { info, sessionId, createdAt, lastActivityAt } of sessions) {
      if (seen.has(sessionId)) continue;
      if (!paths.has(info.cwd)) {
        paths.set(
          info.cwd,
          await projectDirectory(info.cwd, (error) => {
            const detail = diagnosticError(error);
            // 已移动或删除的旧工作目录是正常的历史筛选结果。
            if (detail.code !== "ENOENT" && detail.code !== "ENOTDIR")
              skip("resolve-project", detail);
          }),
        );
      }
      const directory = paths.get(info.cwd);
      if (!directory || (onlyDirectory !== undefined && directory !== onlyDirectory)) continue;
      const count = projects.get(directory);
      if (count === sessionLimit || (count === undefined && projects.size === projectLimit))
        continue;
      const file = await sessionFileWithin(root, info.path).catch((error: unknown) => {
        skip("resolve-session-file", historyError(error));
      });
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
    if (skipped)
      for (const bucket of skipped.values())
        historyLog.warn(undefined, "OMP chat history entries skipped", {
          operation: "list",
          ...bucket,
        });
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
    let cause: unknown;
    if (
      !header ||
      (source.nativeId ? header.id !== source.nativeId : this.webId(header.id) !== webId) ||
      header.origin ||
      (await projectDirectory(header.cwd ?? "", (error) => {
        cause = error;
      })) !== directory
    )
      throw new SessionHeaderChanged("OMP 会话已变更或工作目录不可用。", { cause });
    return header.id;
  }

  async open(
    source: TuiChatTarget,
    directory: string,
    webId: string,
    write: boolean,
    priorRows?: readonly WireConversationRow[],
    resumeCommandId?: string,
  ) {
    let stage = "resolve-root";
    let manager: OmpSessionManager | undefined;
    const report = (error: unknown) =>
      historyLog.warn(undefined, "OMP chat history unavailable", {
        operation: write || resumeCommandId !== undefined ? "resume" : "open",
        stage,
        sessionId: diagnosticOperationId(webId),
        commandId: diagnosticOperationId(resumeCommandId),
        error: historyError(error),
      });
    try {
      const root = await realpath(this.root);
      stage = "resolve-session-file";
      const file = await sessionFileWithin(root, source.file);
      stage = "stat-session-file";
      const version = await tuiChatFileVersion(file);
      if (!write && version.key === source.version) return;
      stage = "open-session";
      manager = await this.sdk.SessionManager.open(file, undefined, undefined, {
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
      stage = "validate-session";
      const nativeId = await this.validate(manager, source, directory, webId);
      // 新版 SDK 的 open 不再申请租约，直接写入遇占用会分叉。只让写模式用本
      // manager 显式申请原生租约；空闲时此调用会持有租约直到同一 manager 关闭。
      stage = "check-writer-ownership";
      if (write && manager.isOwnedElsewhere())
        throw new TuiChatConflict(TuiChatConflict.busyMessage);
      stage = "verify-session-version";
      if ((await tuiChatFileVersion(file)).key !== version.key)
        throw new TuiChatConflict("OMP 会话刚刚更新，请重试。");
      const binding = { root: this.root, file, nativeId, version: version.key };
      stage = "project-transcript";
      const projection =
        version.key === source.version
          ? undefined
          : await this.snapshot(manager, file, nativeId, version.modifiedAt, priorRows);
      const snapshot =
        projection && (projection.rows.length || projection.teamEntryId)
          ? { ...projection, source: binding, lastActivityAt: version.modifiedAt }
          : undefined;
      if (!write && !snapshot) {
        stage = "empty-transcript";
        throw new Error("OMP 会话没有可读取的对话历史。");
      }
      stage = "close-session";
      if (!write) await manager.close();
      return { snapshot, manager: write ? manager : undefined };
    } catch (error) {
      if (stage !== "empty-transcript") report(error);
      if (manager) {
        try {
          await manager.close();
        } catch (closeError) {
          if (stage !== "close-session") {
            stage = "close-session";
            report(closeError);
          }
          throw closeError;
        }
      }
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
