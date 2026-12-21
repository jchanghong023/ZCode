/* eslint-disable max-lines -- 原生 v4 会话、附件与订阅共享同一服务。 */
// OMP 拥有执行；Web 服务管理会话投影、回执、上传及订阅。
// 方法签名从服务契约派生，避免与公开接口漂移。
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { relative } from "node:path";
import { z } from "zod";
import { Emitter } from "@zcode/rpc";
import { createServiceLogger, diagnosticError, type DiagnosticError } from "@zcode/services/logger";
import { diagnosticOperationId } from "../diagnostic-operation.js";
import {
  buildPromptWithConversationSelections,
  createUuid,
  type SkillSummary,
} from "@zcode/shared";
import {
  COMMAND_QUERY_UNAVAILABLE_REASON,
  COMMANDS_REQUIRING_BASE_REVISION,
  PROTOCOL_V4_LIMITS,
  commandEnvelopeSchema,
  commandPayloadSchemas,
  conversationRowSchema,
  conversationTopicFrameSchema,
  commandsQueryParamsSchema,
  composerPredictionsSchema,
  conversationTopicWireFrameSchema,
  encodeTopicWireFrames,
  isMarkdownAttachment,
  measureTopicNotificationEnvelopeBytes,
  projectWebCommandAck,
  queueItemSchema,
  subscribeParamsSchema,
  v4ConversationRowsRangeParamsSchema,
  webCreateSessionPayloadSchema,
  type ClientHello,
  type CommandAck,
  type CommandEnvelope,
  type CommandPayloadMap,
  type CommandType,
  type ConversationDelta,
  type ConversationCommandCatalogEntry,
  type ConversationTopicFrame,
  type ConversationTopicWireFrame,
  type HelloMessage,
  type QueueItem,
  type ReturnedConversationInput,
  type StatePatch,
  type SubagentRow,
  type WebCommandAck,
  type WebCommandsQueryResult,
  type WebCreateSessionPayload,
  type WireConversationRow,
} from "@zcode/shared/zcode-protocol-v4";
import type { ModelLevelsView } from "@zcode/services";
import type {
  IZCodeAgentService,
  ChatTurnState,
  RecentChatChange,
  RecentChatDirectory,
  RecentChatSession,
  WebAIReqAgent,
  ZCodeAgentSessionTarget,
  ZCodeAgentSubagentRowsRangeParams,
  ZCodeAgentSubagentRowsRangeResult,
  ZCodeAgentSendSubagentTextParams,
  ZCodeAgentSubagentSummary,
} from "@zcode/services/zcode-agent";
import { zcodeAgentSendSubagentTextParamsSchema } from "@zcode/services/zcode-agent";
import type { AIReqNativeBridge, AIReqNativeReviewWork } from "../aireq/contract.js";
import type { InstanceStore } from "../production/instance-store.js";
import {
  OmpSubagentUnavailable,
  type OmpEngine,
  type OmpJournal,
  type OmpSubagentTarget,
} from "../production/omp.js";
import type { OmpTeamResult, OmpTurn } from "../production/omp-turn.js";
import type { OmpModelConfig } from "../production/omp-models.js";
import type { OmpSessionManager } from "../production/omp-sdk.js";
import { SkillCatalogueUnavailable } from "../production/omp-errors.js";
import { DEFAULT_RESEARCH_AGENT } from "../production/research-agent.js";
import {
  isSettledTaskChild,
  NativeRows,
  projectTaskChild,
} from "../production/native-rows.js";
import { nativeRecord } from "../production/omp-native-events.js";
import { NativeStorage, type NativeAttachment } from "../production/native-storage.js";
import { sameOmpUsage } from "../production/omp-usage.js";
import {
  compareRecentChats,
  TuiChatConflict,
  type TuiChatHistory,
  type TuiChatSource,
  type TuiChatSummary,
} from "../production/tui-chat-history.js";
import {
  buildConversationSnapshot,
  projectSessionConfig,
  projectSessionExecution,
  projectSessionQueue,
  workspaceKeyOf,
  workspaceRefOf,
  type ActiveTurn,
  type InputContext,
  type QueuedInput,
  type SessionRuntime,
  type SessionRecord,
  type WorkspaceRef,
} from "./runtime.js";

type P<M> = M extends (first: infer A, ...rest: never) => unknown ? A : never;
type AR<M> = M extends (...args: never) => infer RT ? Awaited<RT> : never;
type TextSubmission = CommandPayloadMap["sendText"];
export interface ProductionNativeOptions {
  engine: OmpEngine;
  store: InstanceStore;
  team?: {
    runAsActor(actor: string, operation: () => void): void;
    readSkills(workspacePath: string): SkillSummary[];
    refreshModelDefault?(): Promise<void>;
  };
}

function businessRule(message: string) {
  return Object.assign(new Error(message), { code: "BUSINESS_RULE_VIOLATION", publicMessage: true });
}
type TuiWrite = { manager: OmpSessionManager; taken?: true };
type TuiSnapshot = NonNullable<
  NonNullable<Awaited<ReturnType<TuiChatHistory["open"]>>>["snapshot"]
>;
type NativeInput = {
  commandId: string;
  clientId: string;
  /** 接纳时的发送者身份（AIReq 为工号:clientId），退回草稿必须按此键归位。 */
  actor: string;
  text: string;
  attachments?: QueueItem["attachments"];
  conversationQuotes?: QueueItem["conversationQuotes"];
  context?: InputContext;
  documentReview?: AIReqNativeReviewWork;
  teamTask?: true;
  writer?: OmpSessionManager;
};
export type StandaloneChat = {
  actorKey(): string;
  connection?(): object | undefined;
} & (
  | {
      resolveDirectory(path: string): Promise<string>;
      tuiHistory?: TuiChatHistory;
      discussionDirectory?: never;
    }
  | {
      discussionDirectory(): string;
      resolveDirectory?: never;
      tuiHistory?: never;
    }
);
const TEAM_COMMAND = {
  name: "team",
  description: "开启或退出团队模式（/team [任务]）。",
  source: "builtin",
} as const satisfies ConversationCommandCatalogEntry;
const TEAM_INPUT = /^\/team(?:\s+([\s\S]*))?$/u;
const BUILTIN_COMMANDS = [
  {
    name: "session",
    description: "查看当前会话（/session 或 /session info）。",
    source: "builtin",
  },
  { name: "rename", description: "修改当前会话标题（/rename <title>）。", source: "builtin" },
] as const satisfies readonly ConversationCommandCatalogEntry[];

type ParsedInput =
  | { kind: "text"; context?: InputContext }
  | { kind: "builtin"; name: (typeof BUILTIN_COMMANDS)[number]["name"]; args: string }
  | { kind: "rejected"; message: string };

// 单次请求可超过物理帧上限，但队列全量投影仍须给逻辑帧的其他字段留空间。
const CHAT_COMMAND_MAX_BYTES = PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes / 4;
const RECENT_CHAT_PROJECTS = 10;
const RECENT_CHAT_SESSIONS_PER_PROJECT = 4;
const RECENT_DISCUSSION_SESSIONS = 20;
const OMP_IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const CHAT_QUEUE_MAX_BYTES = PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes / 2;
const ompLog = createServiceLogger("omp-session");

function turnDiagnostic(session: SessionRecord, owner: ActiveTurn) {
  return {
    sessionId: diagnosticOperationId(session.sessionId),
    commandId: diagnosticOperationId(owner.work.sourceCommandId),
    turnId: diagnosticOperationId(owner.work.foregroundExecutionId),
  };
}

function attachmentDiagnostic(
  operation: "begin" | "chunk" | "commit",
  stage: string,
  params: { sessionId: string; uploadId: string },
  error: DiagnosticError,
): void {
  ompLog.warn(undefined, "OMP attachment upload failed", {
    operation,
    stage,
    sessionId: diagnosticOperationId(params.sessionId),
    uploadId: diagnosticOperationId(
      typeof params.uploadId === "string" ? params.uploadId : undefined,
    ),
    error,
  });
}

function attachmentInconsistent(
  operation: "begin" | "chunk" | "commit",
  params: { sessionId: string; uploadId: string },
  reason: string,
  message: string,
): never {
  attachmentDiagnostic(operation, "validate-consistency", params, { kind: "Error", reason });
  throw new Error(message);
}

const AIREQ_COMMANDS: ReadonlySet<CommandType> = new Set([
  "createSession",
  "sendText",
  "stop",
  "renameSession",
  "switchModelConfig",
  "switchRoleModels",
  "acknowledgeReturnedInputs",
]);
const CHAT_COMMANDS: ReadonlySet<CommandType> = new Set([
  "deleteSession",
  "createSession",
  "sendText",
  "stop",
  "switchModelConfig",
  "switchRoleModels",
  "acknowledgeReturnedInputs",
]);

// Channel 的扁平工作区目标复用 wire 的实际输入规则；仅保留连接 facade 注入的可信载体。
const workspaceTargetShape = {
  workspacePath: z.string(),
  workspaceIdentity: z.string().optional(),
  __zcodeTrustedV4Connection: z.unknown().optional(),
};
const conversationSubscribeInputSchema = subscribeParamsSchema
  .omit({ topic: true, visibility: true, retryInitialization: true })
  .extend({
    ...workspaceTargetShape,
    sessionId: z.string(),
  });
const conversationRowsRangeInputSchema = v4ConversationRowsRangeParamsSchema
  .omit({ workspace: true, clientMode: true })
  .extend(workspaceTargetShape);
const subagentTargetInputSchema = z.strictObject({
  ...workspaceTargetShape,
  sessionId: z.string(),
});
const subagentRangeInputSchema = subagentTargetInputSchema.extend({
  agentId: z.string().min(1),
  beforeRowId: v4ConversationRowsRangeParamsSchema.shape.beforeRowId,
  limit: v4ConversationRowsRangeParamsSchema.shape.limit,
});
const subagentSendInputSchema = zcodeAgentSendSubagentTextParamsSchema
  .omit({ remoteSessionId: true })
  .extend(workspaceTargetShape);
type AssignedSubagent = {
  summary: Pick<
    ZCodeAgentSubagentSummary,
    "id" | "name" | "status" | "actualModel" | "taskName" | "failureReason"
  >;
  agentId: string;
  parentToolCallId?: string;
  turnId: string;
  journal?: OmpJournal;
  scout?: boolean;
};
const SUBAGENT_RECEIPT_PREFIX = "subagent:";
const SUBAGENT_UNAVAILABLE = "fault.conversation.subagentUnavailable";
const SUBAGENT_UNDELIVERED = "fault.conversation.subagentInputUndelivered";

function isBusinessRule(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "BUSINESS_RULE_VIOLATION";
}
const conversationCatalogInputSchema = z.strictObject({
  workspacePath: z.string(),
  workspaceIdentity: z.string().optional(),
  sessionId: z.string().optional(),
});
const chatDraftCommandCatalogInputSchema = conversationCatalogInputSchema.extend({
  historyProjectSessionId: z.string().min(1).optional(),
});
const strictConversationTopicFrameSchema = conversationTopicFrameSchema.strict();

interface ConversationSubscription {
  sessionId: string;
  ordinal: number;
  actor: string;
  discussionDirectory?: string;
  canRead?: () => boolean;
}

function assertFrame<T>(schema: { parse: (value: unknown) => T }, value: unknown): T {
  return schema.parse(value);
}

function hasRealUserInput(session: SessionRecord): boolean {
  return session.rows.some((row) => row.kind === "userInput" && row.origin === "realUser");
}

export class NativeZCodeAgentService implements IZCodeAgentService {
  private readonly storage: NativeStorage;
  private readonly turnReady = new WeakMap<
    ActiveTurn,
    ReturnType<typeof Promise.withResolvers<void>>
  >();
  private readonly modelWrites = new WeakMap<SessionRecord, Promise<void>>();
  private readonly guideDispatch = new WeakMap<SessionRecord, () => void>();
  private readonly renames = new Map<
    string,
    {
      digest: string;
      sessionId: string;
      source: TuiChatSource | undefined;
      result: Promise<TuiChatSource | undefined>;
    }
  >();
  private readonly deletingChats = new Set<string>();
  private readonly activeNativeTurns = new Map<
    Promise<void>,
    { key: string; controller: AbortController }
  >();
  private stopping = false;
  private tuiChatIndex = new Map<string, TuiChatSummary>();
  private readonly openingTuiChats = new Map<string, Promise<void>>();
  private readonly admittingChatInputs = new WeakMap<SessionRecord, Promise<void>>();
  private readonly teamDecisions = new Map<string, Promise<CommandAck>>();
  private readonly teamExits = new WeakMap<
    object,
    { session: SessionRecord; version: string; token: string; actor: string }
  >();
  private readonly conversationFrameEmitter = new Emitter<ConversationTopicWireFrame>();
  private readonly conversationSubs = new Map<string, ConversationSubscription>();
  private readonly chatTurns = new WeakMap<SessionRecord, ChatTurnState>();
  private readonly chatTurnChanged = new Emitter<SessionRecord>();
  private readonly recentChatSessionsChanged:
    | Emitter<{ directory: string; change?: RecentChatChange }>
    | undefined;

  private readonly commandResults = new Map<string, { digest: string; ack: CommandAck }>();
  private readonly subagentDecisions = new Map<
    string,
    { digest: string; result: Promise<CommandAck> }
  >();
  private readonly uploads = new Map<
    string,
    {
      sessionId: string;
      actor: string;
      workspaceKey: string;
      fileName: string;
      mime: string;
      totalBytes: number;
      totalChunks: number;
      checksum: string;
      chunks: Buffer[];
      ref?: string;
    }
  >();
  private readonly attachments = new Map<string, NativeAttachment>();
  constructor(
    private readonly runtime: SessionRuntime,
    private readonly business:
      | {
          assertNativeWritable(sessionId: string): void;
          prepareNativeInput: AIReqNativeBridge["prepareNativeInput"];
          prepareOmpTurn: AIReqNativeBridge["prepareOmpTurn"];
          getNativeBinding: AIReqNativeBridge["getNativeBinding"];
          getDiscussionSkillDirectory: AIReqNativeBridge["getDiscussionSkillDirectory"];
          getDiscussionWorkspace: AIReqNativeBridge["getDiscussionWorkspace"];
          captureNativeReadPermission: AIReqNativeBridge["captureNativeReadPermission"];
          recentDiscussionTarget: AIReqNativeBridge["recentDiscussionTarget"];
          isPublishedNativeSession(sessionId: string): boolean;
          actorKey(): string;
          registerNativeDraft(sessionId: string, exists: () => boolean): void;
        }
      | undefined,
    private readonly standalone: StandaloneChat | undefined,
    private readonly production: ProductionNativeOptions,
  ) {
    this.storage = new NativeStorage(
      production.store,
      standalone?.discussionDirectory ? "discussion" : standalone ? "chat" : "team",
    );
    this.recentChatSessionsChanged = standalone ? new Emitter() : undefined;
    this.storage.restore(runtime.sessions, this.commandResults, this.uploads, this.attachments);
    if (!business) return;
    for (const session of runtime.sessions.values()) {
      if (!session.draftCreatorActor) continue;
      const team = production.team;
      if (!team) throw new Error("团队草稿恢复需要身份适配。");
      team.runAsActor(session.draftCreatorActor, () =>
        business.registerNativeDraft(
          session.sessionId,
          () => runtime.sessions.get(session.sessionId) === session,
        ),
      );
    }
  }

  private actorKey(): string {
    return this.standalone ? this.standalone.actorKey() : this.business!.actorKey();
  }

  private sessionUnavailable(): Error {
    return businessRule(
      this.standalone
        ? "会话不存在或当前无法访问。"
        : "会话不存在或当前无法访问，请返回需求重新打开。",
    );
  }

  private discussionDirectory(): string | undefined {
    return this.standalone?.discussionDirectory?.();
  }

  private assertDiscussionWorkspace(
    directory: string,
    workspace: WorkspaceRef,
    draft = false,
  ): void {
    if (
      (workspace.workspacePath !== directory && !(draft && workspace.workspacePath === ".")) ||
      (workspace.workspaceIdentity !== undefined &&
        workspace.workspaceIdentity !== workspaceKeyOf({ workspacePath: directory }))
    )
      throw this.sessionUnavailable();
  }

  private ownsDiscussionSession(session: SessionRecord, directory: string): boolean {
    return session.chatDirectory === directory;
  }

  async listRecentChatSessions(): Promise<RecentChatDirectory[]> {
    const directories = await this.chatSessionDirectories(true);
    return directories.map(({ sessions: [first, ...rest] }) => ({
      sessions: [
        { ...first.entry, running: first.running, lastActivityAt: first.lastActivityAt },
        ...rest.map(({ entry, running, lastActivityAt }) => ({
          ...entry,
          running,
          lastActivityAt,
        })),
      ],
    }));
  }

  onDynamicChatTurnState(sessionId: string) {
    if (!this.standalone || this.discussionDirectory()) throw this.sessionUnavailable();
    return (listener: (value: ChatTurnState | null) => void) => {
      const current = this.runtime.sessions.get(sessionId);
      listener((current && this.chatTurns.get(current)) ?? null);
      return this.chatTurnChanged.event((session) => {
        if (session.sessionId === sessionId) listener(this.chatTurns.get(session) ?? null);
      });
    };
  }

  private publishChatTurn(session: SessionRecord): void {
    if (!this.standalone) return;
    this.storage.afterCommit(() => {
      if (this.runtime.sessions.get(session.sessionId) !== session) return;
      const previous = this.chatTurns.get(session);
      const active = session.activeTurn;
      if (!active && previous?.state !== "busy") return;
      let next: ChatTurnState;
      if (active) {
        if (previous?.turnId === active.work.foregroundExecutionId) return;
        next = { turnId: active.work.foregroundExecutionId, state: "busy" };
      } else {
        if (!previous) return;
        const success = session.phase === "completedSuccess";
        if (
          success &&
          (session.queuedInputs.length ||
            session.rows.some(
              (row) =>
                row.kind === "toolCall" &&
                row.turnId === previous.turnId &&
                ["inputStreaming", "pendingApproval", "running"].includes(row.status),
            ) ||
            this.production.engine.hasBackgroundWork("chat", session.sessionId))
        ) {
          // 主回合已结束时最近列表的「运行中」应立即消失，但完成事件须等后台工作结清。
          this.invalidateRecentChatSessions(session);
          return;
        }
        next = { turnId: previous.turnId, state: success ? "completed" : "interrupted" };
      }
      this.chatTurns.set(session, next);
      this.chatTurnChanged.fire(session);
      if (next.state === "completed")
        this.invalidateRecentChatSessions(session, { completedSessionId: session.sessionId });
    });
  }

  onDynamicRecentChatSessionsChanged() {
    const emitter = this.recentChatSessionsChanged;
    if (!emitter) throw new Error("当前连接不支持聊天最近列表。");
    const directory = this.discussionDirectory();
    return (listener: (change: RecentChatChange) => void) =>
      emitter.event((event) => {
        if (directory === undefined || event.directory === directory) listener(event.change);
      });
  }

  private invalidateRecentChatSessions(
    session: SessionRecord,
    change?: RecentChatChange | "removed",
  ): void {
    const emitter = this.recentChatSessionsChanged;
    const directory = session.chatDirectory;
    if (!emitter || !directory) return;
    // 首发曾对外发布但随后退回私有草稿：仍要使旧列表失效，不发送完成 ID 或草稿内容。
    if (change === "removed") this.storage.afterCommit(() => emitter.fire({ directory }));
    else if (!session.draftCreatorActor && hasRealUserInput(session))
      this.storage.afterCommit(() => emitter.fire({ directory, change }));
  }

  async listRecentAIReqDiscussions(...args: unknown[]) {
    z.tuple([]).parse(args);
    const business = this.business;
    if (!business) throw new Error("当前连接不支持 AIReq 最近讨论。");
    const employeeId = this.actorKey().split(":", 1)[0];
    await this.storage.waitForCommit();
    const entries = [];
    for (const session of this.runtime.sessions.values()) {
      if (!hasRealUserInput(session)) continue;
      const target = business.recentDiscussionTarget(session.sessionId);
      if (!target) continue;
      const participated = session.rows.some((row) => {
        if (row.kind !== "userInput" || !row.sourceCommandId || !row.clientId) return false;
        // 会话输入行证明已实际交付；持久化收据验证该浏览器输入的工号。
        const key = this.receiptKey(`${employeeId}:${row.clientId}`, session.workspaceRef, {
          sessionId: session.sessionId,
          commandId: row.sourceCommandId,
        });
        const ack = this.commandResults.get(key)?.ack;
        return ack?.status === "accepted" && ack.result?.type === "inputAccepted";
      });
      entries.push({
        ...target,
        lastActivityAt: session.lastActivityAt,
        running:
          Boolean(session.activeTurn && !session.activeTurn.documentReview) ||
          this.production.engine.hasBackgroundWork("aireq", session.sessionId),
        participated,
      });
    }
    return entries.sort(
      (a, b) =>
        Number(b.running) - Number(a.running) ||
        Number(b.participated) - Number(a.participated) ||
        b.lastActivityAt - a.lastActivityAt,
    );
  }

  async listChatMentionDirectories() {
    // 补全必须能搜索完整可见历史，不受侧栏最近会话数量限制，也不替换侧栏打开索引。
    return this.chatSessionDirectories(false);
  }

  private async chatSessionDirectories(recentOnly: boolean) {
    if (!this.standalone) throw new Error("当前连接不支持聊天最近列表。");
    const discussion = this.discussionDirectory();
    const projectLimit = recentOnly ? RECENT_CHAT_PROJECTS : Infinity;
    const sessionLimit = !recentOnly
      ? Infinity
      : discussion
        ? RECENT_DISCUSSION_SESSIONS
        : RECENT_CHAT_SESSIONS_PER_PROJECT;
    const history = this.standalone.tuiHistory;
    // 原生日志与活跃 Web 投影合并后才限量，避免同一原生日志占用两个名额。
    const tui = await history?.list(projectLimit, sessionLimit);
    const byNativeId = new Map<string, SessionRecord>();
    const candidates: Array<{
      sessionId: string;
      directory: string;
      createdAt: number;
      lastActivityAt: number;
      entry: Omit<RecentChatSession, "running" | "lastActivityAt">;
      running: boolean;
      source?: TuiChatSummary;
    }> = [];
    for (const session of this.runtime.sessions.values()) {
      if (
        !session.chatDirectory ||
        (session.tuiSource && !history?.owns(session.tuiSource)) ||
        (discussion && !this.ownsDiscussionSession(session, discussion))
      )
        continue;
      if (session.tuiSource?.file) {
        if (session.tuiSource.nativeId) byNativeId.set(session.tuiSource.nativeId, session);
        if (!session.activeTurn) continue;
      }
      if (!hasRealUserInput(session)) continue;
      const { workspacePath, workspaceIdentity } = session.workspaceRef;
      candidates.push({
        sessionId: session.sessionId,
        directory: session.chatDirectory,
        createdAt: session.createdAt,
        lastActivityAt: session.lastActivityAt,
        running: session.activeTurn !== null,
        entry: {
          workspacePath,
          ...(workspaceIdentity === undefined ? {} : { workspaceIdentity }),
          sessionId: session.sessionId,
          title: session.meta.title,
        },
      });
    }
    for (const source of tui ?? []) {
      const paired = byNativeId.get(source.nativeId) ?? this.runtime.sessions.get(source.sessionId);
      const local = paired?.chatDirectory === source.directory ? paired : undefined;
      if (paired?.activeTurn) continue;
      const sessionId = local?.sessionId ?? source.sessionId;
      candidates.push({
        ...source,
        sessionId,
        running: false,
        entry: {
          ...(local?.workspaceRef ?? workspaceRefOf({ workspacePath: source.directory })),
          sessionId,
          title: local ? chatHistoryTitle(source, local.rows) : source.title,
        },
        source,
      });
    }
    candidates.sort(compareRecentChats);
    type Candidate = (typeof candidates)[number];
    const directories = new Map<string, { sessions: [Candidate, ...Candidate[]] }>();
    const index = new Map<string, TuiChatSummary>();
    for (const candidate of candidates) {
      const { directory, entry, source } = candidate;
      const group = directories.get(directory);
      if (group ? group.sessions.length === sessionLimit : directories.size === projectLimit)
        continue;
      if (group) group.sessions.push(candidate);
      else directories.set(directory, { sessions: [candidate] });
      if (source) index.set(entry.sessionId, source);
    }
    // 根因：完整提及列表（不限量）构造的索引此前只在局部保留，侧栏最近列表
    // 又以局部结果覆盖同一索引，未在 /chat 打开过的较旧 TUI 会话既无运行时记录也无
    // 索引目标，订阅时只能报「会话不存在」。全量列表刷新索引，最近列表只补充命中项。
    if (recentOnly) {
      for (const [sessionId, source] of index) this.tuiChatIndex.set(sessionId, source);
    } else {
      this.tuiChatIndex = index;
    }
    return [...directories.values()];
  }

  private async openTuiChat(
    params: { sessionId: string; workspacePath: string; workspaceIdentity?: string },
    resumeCommandId?: string,
  ): Promise<void> {
    const history = this.standalone?.tuiHistory;
    if (!history) return;
    const existing = this.runtime.sessions.get(params.sessionId);
    const source = existing?.tuiSource?.file ? undefined : this.tuiChatIndex.get(params.sessionId);
    if (this.deletingChats.has(params.sessionId)) throw this.sessionUnavailable();
    if (existing?.activeTurn || (existing && !existing.tuiSource)) return;
    // 只有模式切换、尚无用户消息的日志不能按普通 TUI 历史重读。
    if (existing && !existing.rows.length && existing.config.team) return;
    if (existing?.tuiSource && !history.owns(existing.tuiSource)) return;
    const target =
      source ??
      (existing?.tuiSource?.file
        ? { ...existing.tuiSource, file: existing.tuiSource.file }
        : undefined);
    const directory = source?.directory ?? existing?.chatDirectory;
    if (!target || !directory) return;
    const workspaceRef = existing?.workspaceRef ?? workspaceRefOf({ workspacePath: directory });
    const workspaceKey = workspaceKeyOf(workspaceRef);
    if (
      existing
        ? !this.matchesWorkspace(existing, params)
        : params.workspacePath !== directory || workspaceKeyOf(params) !== workspaceKey
    )
      throw this.sessionUnavailable();
    const opening = this.openingTuiChats.get(params.sessionId);
    if (opening) return opening;
    const revision = existing?.revision;
    let projecting = false;
    const load = (async () => {
      // 目录索引只给出 SDK 原生路径；实际正文始终从当前 journal 读取。
      const opened = await history.open(
        { ...target, version: existing?.tuiSource?.version },
        directory,
        params.sessionId,
        false,
        existing?.rows,
        resumeCommandId,
      );
      const snapshot = opened?.snapshot;
      if (!snapshot) return;
      projecting = true;
      if (existing) {
        if (
          this.runtime.sessions.get(params.sessionId) === existing &&
          !existing.activeTurn &&
          existing.revision === revision
        )
          this.replaceTuiProjection(existing, snapshot);
        return;
      }
      const skills = await this.discoverCommandSkills(directory);
      if (this.runtime.sessions.has(params.sessionId)) return;
      const session: SessionRecord = {
        sessionId: params.sessionId,
        workspaceRef,
        workspaceKey,
        chatDirectory: directory,
        skills: skills ?? [],
        ...(skills === undefined && { chatSkillsUnavailable: true }),
        logEpoch: this.runtime.newLogEpoch(),
        seq: 0,
        revision: 0,
        phase: snapshot.phase,
        createdAt: source?.createdAt ?? snapshot.lastActivityAt,
        lastActivityAt: snapshot.lastActivityAt,
        meta: { title: snapshot.title, titleSource: snapshot.customTitle ? "custom" : "generated" },
        tuiSource: snapshot.source,
        rows: snapshot.rows,
        usage: snapshot.usage,
        plan: snapshot.plan ?? null,
        queuedInputs: [],
        nextAdmissionSeq: 1,
        activeTurn: null,
        config: this.initialConfig(),
      };
      this.applyTuiModel(session, snapshot);
      this.storeNewSession(session);
    })().catch((error: unknown) => {
      // 并发订阅共享的是脱敏后的结果，不能让跟随请求绕过错误转换、收到原始路径。
      if (projecting)
        ompLog.warn(undefined, "OMP chat history unavailable", {
          operation: resumeCommandId === undefined ? "open" : "resume",
          stage: "load-web-projection",
          sessionId: diagnosticOperationId(params.sessionId),
          commandId: diagnosticOperationId(resumeCommandId),
          error: diagnosticError(error),
        });
      throw this.sessionUnavailable();
    });
    this.openingTuiChats.set(params.sessionId, load);
    try {
      await load;
    } finally {
      this.openingTuiChats.delete(params.sessionId);
    }
  }

  private applyTuiModel(session: SessionRecord, snapshot: TuiSnapshot): void {
    this.updateTeamState(session, snapshot.teamEnabled, snapshot.teamEntryId);
    if (session.explicitModelSelection || session.useChatDefaultModel) return;
    const engine = this.production.engine;
    const selection = snapshot.selection;
    const config =
      (selection &&
        (engine.models.config(selection, session.chatDirectory) ??
          engine.models.config(selection))) ||
      engine.models.config(undefined, session.chatDirectory) ||
      engine.models.config();
    if (config) Object.assign(session.config, config);
  }

  private async refreshInheritedModel(session: SessionRecord): Promise<void> {
    if (!session.useChatDefaultModel || session.activeTurn || this.modelWrites.has(session)) return;
    const directory = this.sessionModelDirectory(session, session.workspaceRef);
    const revision = session.revision;
    if (
      !directory ||
      !(await this.production.engine.models.refreshSessionModelCatalogue(directory))
    )
      return;
    if (
      session.revision !== revision ||
      this.modelWrites.has(session) ||
      this.runtime.sessions.get(session.sessionId) !== session ||
      directory !== this.sessionModelDirectory(session, session.workspaceRef)
    )
      return;
    const config = this.production.engine.models.chatDefaultConfig(directory);
    if (!config) return;
    const previous = session.config;
    if (
      previous.provider === config.provider &&
      previous.model === config.model &&
      previous.thought === config.thought &&
      previous.thoughtLevels.length === config.thoughtLevels.length &&
      previous.thoughtLevels.every((level, index) => level === config.thoughtLevels[index])
    )
      return;
    this.storage.transaction(() => {
      this.storage.checkpoint(session);
      session.config = { ...previous, ...config };
      this.patchState(session, { config: session.config });
    });
  }

  private replaceTuiProjection(session: SessionRecord, snapshot: TuiSnapshot): void {
    const prior = session.tuiSource;
    const next = snapshot.source;
    // 只升级历史投影且原生日志未变时，保留实时读取到的 OMP 状态。
    const previousStatusJournal = /^v(?:[789]|10|11|12|13):(.+)$/.exec(
      prior?.statusVersion ?? "",
    )?.[1];
    const sameJournal =
      next.version?.startsWith("v14:") && previousStatusJournal === next.version.slice(4);
    const retainStatus =
      prior !== undefined &&
      next.version !== undefined &&
      (prior.statusVersion === next.version || sameJournal) &&
      prior.root === next.root &&
      prior.file === next.file &&
      prior.nativeId === next.nativeId;
    const retainedContext =
      next.version?.startsWith("v6:") &&
      prior?.version !== undefined &&
      /^v[45]:/.test(prior.version) &&
      prior.version.slice(3) === next.version.slice(3)
        ? session.usage.contextWindow
        : null;
    session.tuiSource = retainStatus ? { ...next, statusVersion: next.version } : next;
    this.restoreChatUserRows(session, snapshot);
    session.rows = snapshot.rows;
    if (!retainStatus) session.usage = snapshot.usage;
    if (!retainStatus && retainedContext) {
      // 只在日志内容未变化且仅升级投影版本时沿用已经从原生 SDK 采集的上下文。
      const { usedTokens, maxTokens, autoCompactThresholdTokens, breakdown } = retainedContext;
      session.usage.contextWindow = {
        usedTokens,
        maxTokens,
        autoCompactThresholdTokens,
        ...(breakdown && { breakdown }),
        ...(snapshot.usage.contextWindow?.cache && { cache: snapshot.usage.contextWindow.cache }),
      };
    }
    session.meta = {
      title: chatHistoryTitle(snapshot, session.rows),
      titleSource: snapshot.customTitle ? "custom" : "generated",
    };
    session.phase = snapshot.phase;
    // 计划随原生日志更新：重开或 TUI 续写后仍展示日志中最后一次成功的 Todo。
    session.plan = snapshot.plan ?? null;
    delete session.composerPrediction;
    session.lastActivityAt = snapshot.lastActivityAt;
    delete session.lastError;
    session.logEpoch = this.runtime.newLogEpoch();
    session.seq = 0;
    session.revision += 1;
    this.applyTuiModel(session, snapshot);
    this.storage.saveSession(session);
    const payload = { kind: "snapshot", snapshot: buildConversationSnapshot(session) } as const;
    for (const [id, sub] of this.conversationSubs) {
      if (sub.sessionId === session.sessionId)
        this.emitConversationFrame(session, payload, "recovery", id);
    }
  }

  private bindChatInput(
    sessionId: string,
    entityId: string,
    input: NativeInput,
    nativeId: string,
    entryId: string,
  ): void {
    const proof = { nativeId, entryId, commandId: input.commandId };
    this.storage.transaction(() => {
      this.storage.bindChatInput(sessionId, nativeId, entityId, entryId);
      for (const { ref } of input.attachments ?? []) {
        const attachment = this.attachments.get(ref);
        if (!attachment) continue;
        attachment.nativeChatMessage = proof;
        this.storage.bindChatAttachment(ref, proof);
      }
    });
  }

  private restoreChatUserRows(session: SessionRecord, snapshot: TuiSnapshot): void {
    const { source, userEntryRows, rows } = snapshot;
    if (!source.nativeId || !userEntryRows?.size) return;
    const entries = this.storage.chatInputEntries(session.sessionId, source.nativeId);
    for (const adopted of session.rows) {
      if (adopted.kind !== "userInput" || !adopted.entityId) continue;
      let entryId = entries.get(adopted.entityId);
      // 已有附件的条目绑定早于独立的用户行绑定，仍按同一原生身份恢复。
      if (!entryId && adopted.attachments?.length) {
        const proof = this.attachments.get(adopted.attachments[0]!.ref)?.nativeChatMessage;
        if (proof?.nativeId === source.nativeId && proof.commandId === adopted.sourceCommandId)
          entryId = proof.entryId;
      }
      if (!entryId) continue;
      const index = userEntryRows.get(entryId);
      if (index === undefined) continue;
      const row = rows[index];
      if (row?.kind !== "userInput") continue;
      rows[index] = {
        ...row,
        text: adopted.text,
        entityId: adopted.entityId,
        sourceCommandId: adopted.sourceCommandId,
        clientId: adopted.clientId,
        attachments: adopted.attachments,
        conversationQuotes: adopted.conversationQuotes,
      };
    }
  }

  private async prepareTuiWrite(
    sessionId: string,
    workspace: { workspacePath: string; workspaceIdentity?: string },
    envelope: CommandEnvelope,
  ): Promise<TuiWrite | undefined> {
    const history = this.standalone?.tuiHistory;
    if (!history || envelope.type !== "sendText") return;
    if (!this.runtime.sessions.has(sessionId))
      await this.openTuiChat({ ...workspace, sessionId }, envelope.commandId);
    const session = this.ensureSession({ sessionId, workspace });
    const source = session.tuiSource;
    const directory = session.chatDirectory;
    const payload = envelope.payload as TextSubmission;
    if (
      !source?.file ||
      !directory ||
      session.activeTurn ||
      (!payload.text.trim() && !payload.attachments?.length) ||
      payload.expectedForegroundExecutionId ||
      (!TEAM_INPUT.test(payload.text.trim()) &&
        this.parseConversationInput(payload.text, session.skills).kind !== "text")
    )
      return;
    if (this.production.engine.ownsParentWriter("chat", sessionId, source)) return;
    let writer: OmpSessionManager | undefined;
    let stage = "open-session";
    const report = (error: unknown) =>
      ompLog.warn(undefined, "OMP chat history unavailable", {
        operation: "resume",
        stage,
        sessionId: diagnosticOperationId(sessionId),
        commandId: diagnosticOperationId(envelope.commandId),
        error: diagnosticError(error),
      });
    try {
      const opened = await history.open(
        { ...source, file: source.file },
        directory,
        sessionId,
        true,
        session.rows,
        envelope.commandId,
      );
      stage = "adopt-writer";
      writer = opened?.manager;
      if (!writer) throw this.sessionUnavailable();
      if (session.activeTurn) {
        stage = "close-unused-writer";
        await writer.close();
        return;
      }
      stage = "replace-web-projection";
      if (opened?.snapshot) this.replaceTuiProjection(session, opened.snapshot);
      return { manager: writer };
    } catch (error) {
      if (stage !== "open-session") report(error);
      try {
        await writer?.close();
      } catch (closeError) {
        if (stage !== "close-unused-writer") {
          stage = "close-unused-writer";
          report(closeError);
        }
        throw closeError;
      }
      if (error instanceof TuiChatConflict) throw error;
      throw new TuiChatConflict("无法打开原 OMP 会话，请重新打开历史后重试。");
    }
  }

  // ── 帧发射 ──

  private emitConversationFrame(
    session: SessionRecord,
    payload: ConversationTopicFrame["payload"],
    ...delivery: ["online"] | ["initial" | "recovery", subscriptionId: string]
  ): void {
    const topic = `conversation/${session.sessionId}`;
    const isDelta = payload.kind === "deltas";
    const fromSeq = isDelta ? session.seq : 0;
    const toSeq = isDelta ? session.seq + 1 : session.seq;
    const [deliveryKind, targetSubscriptionId] = delivery;
    const wireFrames: ConversationTopicWireFrame[] = [];
    const delivered: ConversationSubscription[] = [];
    const subscriptions =
      targetSubscriptionId === undefined
        ? this.conversationSubs
        : ([[targetSubscriptionId, this.conversationSubs.get(targetSubscriptionId)]] as const);
    for (const [subscriptionId, sub] of subscriptions) {
      if (sub?.sessionId !== session.sessionId || sub.canRead?.() === false) continue;
      const returnedInputs = session.returnedInputs?.get(sub.actor);
      let projected = payload;
      if (returnedInputs?.length) {
        projected =
          payload.kind === "snapshot"
            ? {
                ...payload,
                snapshot: {
                  ...payload.snapshot,
                  queue: { ...payload.snapshot.queue, returnedInputs },
                },
              }
            : {
                ...payload,
                deltas: payload.deltas.map((delta) =>
                  delta.op === "state.updated" && delta.patch.queue
                    ? {
                        ...delta,
                        patch: { ...delta.patch, queue: { ...delta.patch.queue, returnedInputs } },
                      }
                    : delta,
                ),
              };
      }
      const frame: ConversationTopicFrame = {
        topic,
        subscriptionId,
        fromSeq,
        toSeq,
        sentAt: Date.now(),
        payload: projected,
      };
      const logical = strictConversationTopicFrameSchema.parse(fitSnapshotTail(frame));
      for (const wire of encodeTopicWireFrames(logical, {
        deliveryKind,
        logicalFrameId: createUuid(),
        logicalFrameOrdinal: sub.ordinal + 1,
        topic,
        subscriptionId,
        measurePhysicalFrameBytes: (candidate) =>
          measureTopicNotificationEnvelopeBytes(candidate).maxBytes,
      })) {
        wireFrames.push(conversationTopicWireFrameSchema.parse(wire));
      }
      delivered.push(sub);
    }
    // 校验整批之后一起提交水位，分片不产生额外 seq 或订阅 ordinal。
    if (isDelta) {
      session.seq = toSeq;
      this.storage.saveSession(session, payload.deltas);
    }
    for (const sub of delivered) sub.ordinal += 1;
    const publish = () => {
      for (const wire of wireFrames) this.conversationFrameEmitter.fire(wire);
    };
    this.storage.afterCommit(publish);
  }

  /** 应用一个 state patch 并以 deltas 帧下发（control/usage/plan 等 A 区键）。 */
  private patchState(
    session: SessionRecord,
    patch: StatePatch,
    deltas: ConversationDelta[] = [],
  ): void {
    session.revision += 1;
    const fullPatch: StatePatch = {
      ...patch,
      ...(patch.config && { config: projectSessionConfig(session) }),
      revision: session.revision,
    };
    this.emitConversationFrame(
      session,
      { kind: "deltas", deltas: [{ op: "state.updated", patch: fullPatch }, ...deltas] },
      "online",
    );
  }

  private appendRow(session: SessionRecord, row: WireConversationRow, patch?: StatePatch): void {
    session.rows.push(row);
    const deltas: ConversationDelta[] = [{ op: "row.appended", row }];
    if (patch) {
      this.patchState(session, patch, deltas);
      return;
    }
    this.emitConversationFrame(session, { kind: "deltas", deltas }, "online");
  }

  private upsertRow(session: SessionRecord, row: WireConversationRow): void {
    const index = session.rows.findIndex((existing) => existing.rowId === row.rowId);
    const prior = session.rows[index];
    // Task 生命周期独立于执行消息，后续状态更新不能抹去已确认的模型。
    if (
      prior?.kind === "subagent" &&
      row.kind === "subagent" &&
      !row.actualModel &&
      prior.actualModel &&
      prior.agentId === row.agentId &&
      prior.parentToolCallId === row.parentToolCallId
    )
      row = { ...row, actualModel: prior.actualModel };
    if (index >= 0) session.rows[index] = row;
    this.emitConversationFrame(
      session,
      { kind: "deltas", deltas: [{ op: "row.upserted", row }] },
      "online",
    );
  }

  private nextRowId(session: SessionRecord): number {
    const last = session.rows.at(-1);
    return (last?.rowId ?? -1) + 1;
  }

  // 父回合结束后 owner 仍接收生命周期；直接更新既有子行，当前回合内则交给 NativeRows。
  private projectBackgroundSubagentLifecycle(session: SessionRecord, event: unknown) {
    if (this.runtime.sessions.get(session.sessionId) !== session) return;
    const value = nativeRecord(event);
    if (
      typeof value?.parentToolCallId !== "string" ||
      typeof value.id !== "string" ||
      typeof value.status !== "string"
    )
      return;
    const projected = projectTaskChild(value, false);
    if (!projected) return;
    const row = session.rows.find(
      (entry): entry is SubagentRow =>
        entry.kind === "subagent" &&
        entry.parentToolCallId === value.parentToolCallId &&
        entry.agentId === projected.id,
    );
    if (!row || row.status === projected.status || isSettledTaskChild(row.status)) return;
    const settled = isSettledTaskChild(projected.status);
    this.upsertRow(session, {
      ...row,
      status: projected.status,
      ...(row.taskText === undefined && projected.taskText
        ? { taskText: projected.taskText }
        : {}),
      ...(row.summaryText === undefined && projected.summaryText
        ? { summaryText: projected.summaryText }
        : {}),
      ...(settled ? { endedAt: row.endedAt ?? Date.now() } : {}),
      ...(projected.failureReason && projected.status === "failed" && !row.failureReason
        ? { failureReason: projected.failureReason }
        : {}),
    });
  }

  private async runTurn(
    session: SessionRecord,
    input: NativeInput,
    owner: ActiveTurn,
  ): Promise<void> {
    const { startedAt, foregroundExecutionId } = owner.work;
    const { signal } = owner.controller;
    const modelSelection = session.config.modelSelection;
    const documentReview = input.documentReview;
    const operation = documentReview ? "run-review" : input.teamTask ? "run-team-task" : "run-turn";
    const model = documentReview ? undefined : (modelSelection?.modelId ?? session.config.model);
    const turnId = foregroundExecutionId;
    const responseId = `resp_${createUuid()}`;
    session.lastActivityAt = startedAt;
    session.phase = "running";
    delete session.lastError;
    session.composerPrediction = { turnId, choices: [] };

    // 根因：回合初始化原先在主 try 之外，patchExecution/appendRow 抛错时 activeTurn
    // 仍指向本回合，后续输入永久排队且 stop 无引擎可中止。初始化已移入下方同一
    // try/catch，失败统一走回合结算，释放 activeTurn 并让队列可继续。
    const turnHeader: Extract<WireConversationRow, { kind: "turnHeader" }> = {
      kind: "turnHeader",
      rowId: this.nextRowId(session),
      turnId,
      entityId: `entity_${createUuid()}`,
      createdAt: startedAt,
      createdAtSeq: session.seq,
      origin: "userInput",
      executionKind: "agent",
      sourceCommandId: input.commandId,
      state: "running",
      startedAt,
    };
    let stage = "initialize-turn";
    const setStage = (next: string) => {
      stage = next;
    };
    let initCompleted = false;
    let recentStartPending = this.standalone !== undefined;
    const publishRecentStart = () => {
      if (!recentStartPending) return;
      recentStartPending = false;
      this.invalidateRecentChatSessions(session);
    };
    const enter = (submitted: NativeInput, fromPendingGuide = false) => {
      const entityId = `entity_${createUuid()}`;
      if (this.standalone) delete session.draftCreatorActor;
      this.appendRow(
        session,
        {
          kind: "userInput",
          rowId: this.nextRowId(session),
          turnId,
          entityId,
          createdAt: Date.now(),
          createdAtSeq: session.seq,
          text: submitted.text,
          origin: "realUser",
          sourceCommandId: submitted.commandId,
          clientId: submitted.clientId,
          attachments: submitted.attachments,
          conversationQuotes: submitted.conversationQuotes,
          modelSelection,
        },
        fromPendingGuide ? { queue: projectSessionQueue(session) } : undefined,
      );
      publishRecentStart();
      return entityId;
    };

    const waitForDelivery = Boolean(this.standalone && (input.context || input.teamTask));
    let undelivered = waitForDelivery;
    let entityId: string | undefined;
    const onDelivered = waitForDelivery
      ? () => {
          undelivered = false;
          entityId = enter(input);
        }
      : undefined;
    const onUserMessageStored = this.standalone
      ? (nativeId: string, entryId: string) => {
          if (entityId) this.bindChatInput(session.sessionId, entityId, input, nativeId, entryId);
        }
      : undefined;

    // 先落地回合头行再做状态补丁：结算时 upsert 的必须是已存在的同一行，
    // 失败提示行也才不会与它共用 rowId。
    try {
      this.appendRow(session, turnHeader);
      this.patchExecution(session);
      this.publishChatTurn(session);
      if (!undelivered) entityId = enter(input);
      // 首发技能或团队任务等待 OMP 确认交付后才进入最近会话。
      if (undelivered && hasRealUserInput(session)) publishRecentStart();
      initCompleted = true;
      await this.runOmpTurn(
        session,
        input,
        owner,
        enter,
        setStage,
        onUserMessageStored,
        onDelivered,
      );
      signal.throwIfAborted();
      stage = "return-pending-inputs";
      this.returnPendingInputs(session, false);
      stage = "finalize-turn";
      this.finalizeTurn(session, turnHeader, owner, startedAt);
    } catch (error) {
      // 根因：失败提示行与回合初始化共用写入路径，同一 I/O 故障会让它二次抛出；
      // 旧代码先写提示再 interruptTurn，activeTurn 永久占用且启动 Promise 无拒绝处理。
      // 现在先按 owner 收口，投影写入各自隔离；未交付输入按原发送者退回，不新增 owner 或状态。
      const aborted = signal.aborted;
      if (
        session.activeTurn === owner ||
        stage === "wait-for-input-commit" ||
        stage === "finalize-turn"
      ) {
        const detail = diagnosticError(error);
        if (!aborted || (error !== signal.reason && detail.reason !== "cancelled"))
          ompLog.warn(undefined, "OMP turn failed", {
            operation,
            stage,
            ...turnDiagnostic(session, owner),
            error: detail,
          });
      }
      if (session.activeTurn !== owner) return;
      const publicOmpError =
        error instanceof Error && "publicMessage" in error && error.publicMessage === true
          ? error.message
          : "本轮执行未完成。请查看工作过程中的失败详情后重试。";
      // SDK 恢复模型失败发生在提示词交付前。可见的预接纳行应退回草稿，不冒充原生日志中的已发送内容。
      const unstartedModel =
        this.standalone &&
        error instanceof Error &&
        "code" in error &&
        error.code === "fault.omp.modelUnavailable";
      let removedFromRecent = false;
      const last = session.rows.at(-1);
      if (unstartedModel && !undelivered && last?.kind === "userInput" && last.entityId === entityId) {
        undelivered = true;
        try {
          session.rows.pop();
          if (!hasRealUserInput(session)) {
            removedFromRecent = !recentStartPending;
            if (this.discussionDirectory()) session.draftCreatorActor = input.actor;
          }
          this.emitConversationFrame(
            session,
            { kind: "deltas", deltas: [{ op: "row.removed", fromRowId: last.rowId }] },
            "online",
          );
        } catch (projectionError) {
          ompLog.warn(undefined, "OMP undelivered row removal failed", {
            operation,
            stage: "remove-undelivered-input",
            ...turnDiagnostic(session, owner),
            error: diagnosticError(projectionError),
          });
        }
      }
      // documentReview 的系统正文沿既有失败结算，不写入聊天草稿。
      if (!documentReview && (undelivered || !initCompleted)) {
        // 初始化失败时用户输入尚未落为 userInput 行：沿用原发送者退回路径，
        // 避免后续队列摘牌后既无正文又无草稿而丢失。
        try {
          this.returnDraftInput(session, input.actor, {
            sourceCommandId: input.commandId,
            text: input.text,
            attachments: input.attachments ?? [],
            conversationQuotes: input.conversationQuotes,
          });
        } catch (draftError) {
          ompLog.warn(undefined, "OMP draft return failed", {
            operation,
            stage: "return-draft",
            ...turnDiagnostic(session, owner),
            error: diagnosticError(draftError),
          });
        }
      }
      if (aborted) {
        // 停止未交付 Skill 保持原有语义：全部待发输入退回草稿，不继续调度。
        if (documentReview) {
          try {
            documentReview.settle("failed", `${documentReview.title}已停止。`);
          } catch (reviewError) {
            ompLog.warn(undefined, "OMP review settlement failed", {
              operation: "run-review",
              stage: "settle-cancelled-review",
              ...turnDiagnostic(session, owner),
              error: diagnosticError(reviewError),
            });
          }
        }
        try {
          this.interruptTurn(session, turnHeader, owner);
          ompLog.info(undefined, "OMP stop settled", {
            operation: "stop-turn",
            stage: "publish-cancellation",
            ...turnDiagnostic(session, owner),
          });
        } catch (settlementError) {
          ompLog.warn(undefined, "OMP turn settlement projection failed", {
            operation,
            stage: "project-cancellation",
            ...turnDiagnostic(session, owner),
            error: diagnosticError(settlementError),
          });
        }
        return;
      }
      let message =
        input.teamTask && undelivered && session.config.team?.enabled
          ? `团队模式已开启，但任务未交付。${publicOmpError}`
          : publicOmpError;
      if (documentReview) {
        try {
          message = documentReview.settle("failed", publicOmpError) ?? publicOmpError;
        } catch (reviewError) {
          ompLog.warn(undefined, "OMP review settlement failed", {
            operation: "run-review",
            stage: "settle-failed-review",
            ...turnDiagnostic(session, owner),
            error: diagnosticError(reviewError),
          });
        }
      }
      try {
        // interruptTurn 先按 owner 清空 activeTurn，再做投影写入；二次故障不会留下悬挂回合。
        this.interruptTurn(session, turnHeader, owner, {
          error: message,
          includeFollowUps: !undelivered,
          removedFromRecent,
        });
      } catch (settlementError) {
        ompLog.warn(undefined, "OMP turn settlement projection failed", {
          operation,
          stage: "project-failure",
          ...turnDiagnostic(session, owner),
          error: diagnosticError(settlementError),
        });
      }
      try {
        this.appendRow(session, {
          kind: "assistantText",
          rowId: this.nextRowId(session),
          turnId,
          entityId: `entity_${createUuid()}`,
          createdAt: Date.now(),
          createdAtSeq: session.seq,
          assistantResponseId: responseId,
          text: message,
          state: "failed",
          model,
        });
      } catch (hintError) {
        ompLog.warn(undefined, "OMP failure hint write failed", {
          operation,
          stage: "write-failure-hint",
          ...turnDiagnostic(session, owner),
          error: diagnosticError(hintError),
        });
      }
      if (undelivered) this.maybeStartFollowUp(session);
    }
  }

  private ompInput(input: NativeInput, prompt: string) {
    const skillName = this.standalone ? input.context?.skill?.name : input.context?.nativeSkillName;
    // 原始命令用于选择 Skill；附件和引用作为 SDK 的独立上下文，不进入历史里的原始命令。
    const selectionPrompt = buildPromptWithConversationSelections(
      skillName ? "" : prompt,
      input.conversationQuotes ?? [],
    );
    const parts = selectionPrompt ? [selectionPrompt] : [];
    if (this.business && input.context?.skill) {
      parts.push(
        JSON.stringify({
          skill: input.context.skill.name,
          instructions: input.context.skill.body,
          arguments: input.context.args,
        }),
      );
    }
    const images: NonNullable<OmpTurn["images"]> = [];
    for (const ref of input.attachments ?? []) {
      const file = this.attachments.get(ref.ref);
      if (!file) throw businessRule("输入附件已失效，请重新上传。");
      if (OMP_IMAGE_TYPES.has(file.mime)) {
        images.push({ type: "image", mimeType: file.mime, data: file.bytes.toString("base64") });
      } else {
        // 接纳时已校验 UTF-8，发送时才分配解码后的字符串。
        const content = new TextDecoder("utf-8").decode(file.bytes);
        parts.push(JSON.stringify({ attachment: file.fileName, content }));
      }
    }
    const content = parts.join("\n\n");
    return skillName
      ? {
          prompt: input.text,
          images,
          skillName,
          skillContext: content || undefined,
          webSkillInputId: this.standalone ? createUuid() : undefined,
        }
      : { prompt: content, images };
  }

  private async runOmpReview(
    session: SessionRecord,
    owner: ActiveTurn,
    review: AIReqNativeReviewWork,
    setStage: (stage: string) => void,
    slowOverride?: string,
  ): Promise<void> {
    const { signal } = owner.controller;
    const turnId = owner.work.foregroundExecutionId;
    setStage("prepare-review");
    const context = await review.prepareOmp(signal);
    signal.throwIfAborted();
    const { engine } = this.production;
    let parentJournal: OmpJournal | undefined;
    for (let i = session.rows.length - 1; i >= 0; i--) {
      const row = session.rows[i]!;
      if (row.kind !== "userInput") continue;
      parentJournal =
        engine.transcriptJournal("aireq", session.sessionId, row.turnId) ??
        engine.reviewChild(session.sessionId, row.turnId)?.journal;
      if (parentJournal) break;
    }
    setStage("select-review-model");
    const selection = await engine.reviewSelection(context.cwd, slowOverride);
    signal.throwIfAborted();
    let projected: SubagentRow | undefined;
    setStage("execute-review");
    const report = await engine.runReview({
      sessionId: session.sessionId,
      turnId,
      ...context,
      parentJournal,
      selection,
      signal,
      onChild: ({ id, name, status, report, actualModel }) => {
        if (session.activeTurn !== owner) return;
        const prior = projected;
        const now = Date.now();
        projected = {
          ...prior,
          kind: "subagent",
          rowId: prior?.rowId ?? this.nextRowId(session),
          turnId,
          createdAt: prior?.createdAt ?? now,
          createdAtSeq: prior?.createdAtSeq ?? session.seq,
          agentId: id,
          subagentType: name,
          actualModel: actualModel ?? prior?.actualModel,
          status,
          summaryText: report ?? prior?.summaryText ?? "",
          startedAt: prior?.startedAt ?? now,
          ...(status !== "running" && { endedAt: now }),
        };
        if (prior) this.upsertRow(session, projected);
        else this.appendRow(session, projected);
      },
    });
    signal.throwIfAborted();
    setStage("settle-completed-review");
    const text = review.settle("completed", report);
    setStage("project-review-result");
    this.appendRow(session, {
      kind: "assistantText",
      rowId: this.nextRowId(session),
      turnId,
      entityId: `entity_${createUuid()}`,
      createdAt: Date.now(),
      createdAtSeq: session.seq,
      text,
      state: "complete",
      model: selection.modelId,
    });
  }

  private async runOmpTurn(
    session: SessionRecord,
    input: NativeInput,
    owner: ActiveTurn,
    enter: (submitted: NativeInput, fromPendingGuide: boolean) => string,
    setStage: (stage: string) => void,
    onUserMessageStored?: OmpTurn["onUserMessageStored"],
    onDelivered?: OmpTurn["onSkillDelivered"],
  ): Promise<void> {
    // 评审启动时冻结 slow；后续主会话切换只影响下一次评审。
    const slowOverride = input.documentReview ? session.config.roleModels?.slow : undefined;
    // 输入行与回执一并落库之后才能交给 SDK，防止事务回滚后仍产生外部工具副作用。
    setStage("wait-for-input-commit");
    await this.storage.waitForCommit();
    const { engine } = this.production;
    const { signal } = owner.controller;
    if (input.documentReview) {
      await this.runOmpReview(session, owner, input.documentReview, setStage, slowOverride);
      return;
    }
    const key = JSON.stringify([this.standalone ? "chat" : "aireq", session.sessionId, null]);
    const current = () => !signal.aborted && session.activeTurn === owner;
    const logEpoch = session.logEpoch;
    // 重新打开共享历史会更换 Web 水位，但不会更换仍在后台工作的原生会话。
    const ownsJournal = (nativeId: string) =>
      this.runtime.sessions.get(session.sessionId) === session &&
      (session.tuiSource ? session.tuiSource.nativeId === nativeId : session.logEpoch === logEpoch);
    setStage("prepare-turn-context");
    const business = this.business;
    let contextPromise: ReturnType<NonNullable<typeof business>["prepareOmpTurn"]> | undefined;
    if (business) {
      const prepare = () => {
        contextPromise = business.prepareOmpTurn(session.sessionId, input.context?.args ?? input.text);
      };
      // 队列在上一回合的异步链启动，权限和依据必须按本条实际发送者复核。
      if (this.production.team) this.production.team.runAsActor(input.actor, prepare);
      else prepare();
    }
    const context = await contextPromise;
    try {
      signal.throwIfAborted();
      const cwd = context?.cwd ?? session.chatDirectory;
      if (!cwd) throw businessRule("未找到 OMP 会话的工作目录。");
      const rows = new NativeRows({
        turnId: owner.work.foregroundExecutionId,
        model: session.config.model,
        showChatToolDetails: Boolean(this.standalone),
        filePreviewRoot:
          this.standalone ||
          context?.workMode === "requirements" ||
          context?.workMode === "solution"
            ? cwd
            : undefined,
        base: () => ({
          rowId: this.nextRowId(session),
          createdAt: Date.now(),
          createdAtSeq: session.seq,
        }),
        append: (row) => this.appendRow(session, row),
        upsert: (row) => this.upsertRow(session, row),
        appendText: (row, append) => {
          const index = session.rows.findIndex((existing) => existing.rowId === row.rowId);
          if (index < 0) throw new Error("OMP 增量缺少起始行。");
          session.rows[index] = row;
          this.emitConversationFrame(
            session,
            {
              kind: "deltas",
              deltas: [{ op: "row.delta", rowId: row.rowId, path: "text", append }],
            },
            "online",
          );
        },
        setPlan: (plan) => {
          session.plan = plan;
          this.patchState(session, { plan });
        },
      });
      const requested = new Set<string>();
      let dispatching = false;
      const dispatch = async () => {
        if (dispatching || !current()) return;
        dispatching = true;
        try {
          while (current()) {
            const pending = session.queuedInputs.find(
              ({ item }) =>
                item.delivery.admitted === "guide" && !requested.has(item.sourceCommandId),
            );
            if (!pending) break;
            const commandId = pending.item.sourceCommandId;
            requested.add(commandId);
            let stage = "prepare-input";
            try {
              const submitted = this.queuedInput(pending);
              const team = this.production.team;
              if (business && team)
                team.runAsActor(submitted.actor, () => business.prepareNativeInput(session.sessionId));
              const payload = this.ompInput(submitted, submitted.text);
              let guidedEntityId: string | undefined;
              stage = "admit-input";
              await engine.steer(
                key,
                payload,
                () => {
                  if (session.activeTurn !== owner) return;
                  const index = session.queuedInputs.indexOf(pending);
                  if (index < 0) return;
                  session.queuedInputs.splice(index, 1);
                  guidedEntityId = enter(submitted, true);
                },
                this.standalone
                  ? (nativeId, entryId) => {
                      if (guidedEntityId)
                        this.bindChatInput(
                          session.sessionId,
                          guidedEntityId,
                          submitted,
                          nativeId,
                          entryId,
                        );
                    }
                  : undefined,
              );
            } catch (error) {
              if (!current()) break;
              ompLog.warn(undefined, "OMP steering input failed", {
                operation: "steer",
                stage,
                ...turnDiagnostic(session, owner),
                commandId: diagnosticOperationId(commandId),
                error: diagnosticError(error),
              });
              const index = session.queuedInputs.indexOf(pending);
              if (index < 0) continue;
              // SDK 已拒绝的引导不必等主回合结束；退回本条，继续处理其他待发输入。
              session.queuedInputs.splice(index, 1);
              this.returnDraftInput(session, pending.actor, pending.item);
              this.patchQueue(session);
            }
          }
        } catch (error) {
          ompLog.warn(undefined, "OMP steering settlement failed", {
            operation: "steer",
            stage: "return-draft",
            ...turnDiagnostic(session, owner),
            error: diagnosticError(error),
          });
        } finally {
          dispatching = false;
        }
      };
      // 已提交的「默认」也是选择，须交给 OMP 清除旧档位；未选择的共用 Chat 才继承日志。
      const selection =
        !this.standalone || session.explicitModelSelection
          ? session.config.modelSelection
          : undefined;
      try {
        setStage("prepare-sdk-input");
        const payload = this.ompInput(input, context?.prompt ?? input.text);
        const writer = input.writer;
        delete input.writer;
        setStage("execute-sdk-turn");
        const reply = await engine.run({
          key,
          scope: this.standalone ? "chat" : "aireq",
          cwd,
          ...payload,
          signal,
          options: context?.options,
          workMode: context?.workMode,
          personalChat: Boolean(this.standalone && !this.standalone.discussionDirectory),
          managedDiscussion: this.standalone?.discussionDirectory ? true : undefined,
          onTeamState: (enabled, entryId) => {
            if (current() && this.updateTeamState(session, enabled, entryId))
              this.patchState(session, { config: session.config });
          },
          ...(input.teamTask
            ? {
                onTeamTaskDelivered: onDelivered,
                expectedTeamEnabled: true,
                expectedTeamEntryId: session.teamEntryId,
              }
            : { onSkillDelivered: onDelivered }),
          onUserMessageStored,
          tuiSource: session.tuiSource,
          transcriptParent: {
            sessionId: session.sessionId,
            turnId: owner.work.foregroundExecutionId,
          },
          isParentInUse: () => this.hasParentSubscription(session.sessionId),
          canPublishFile: () =>
            this.runtime.sessions.get(session.sessionId) === session &&
            !this.deletingChats.has(session.sessionId),
          onComposerPredictions: (choices) => {
            // 预测可能先于原生回合结束返回；只在当前回合完成后广播。
            if (
              signal.aborted ||
              this.runtime.sessions.get(session.sessionId) !== session ||
              session.composerPrediction?.turnId !== owner.work.foregroundExecutionId ||
              (session.phase !== "running" && session.phase !== "completedSuccess")
            )
              return;
            const parsed = composerPredictionsSchema.safeParse(choices);
            if (!parsed.success) return;
            session.composerPrediction.choices = parsed.data;
            if (session.phase === "completedSuccess")
              this.patchState(session, { composerPredictions: parsed.data });
          },
          ...(this.standalone && {
            onChatWorkChanged: () => this.publishChatTurn(session),
            onWorker: (agentId, subagentType, status, nativeId) => {
              if (!ownsJournal(nativeId)) return;
              // 工作池会复用同一工作者，也可在主回复结束后继续分派。按真实子会话
              // 更新同一行，不把批次号当作 Task 调用号，不为排队条目创建代理。
              const previous = session.rows.find(
                (row): row is SubagentRow =>
                  row.kind === "subagent" && !row.parentToolCallId && row.agentId === agentId,
              );
              if (previous?.status === status) return;
              const at = Date.now();
              const row: SubagentRow = {
                kind: "subagent",
                rowId: previous?.rowId ?? this.nextRowId(session),
                turnId: previous?.turnId ?? owner.work.foregroundExecutionId,
                createdAt: previous?.createdAt ?? at,
                createdAtSeq: previous?.createdAtSeq ?? session.seq,
                agentId,
                subagentType,
                status,
                actualModel: previous?.actualModel,
                summaryText: "",
                startedAt: status === "running" ? at : previous?.startedAt,
                endedAt: status === "running" ? undefined : at,
              };
              if (previous) this.upsertRow(session, row);
              else this.appendRow(session, row);
            },
            onSubagentDirectoryChanged: () => {
              this.publishChatTurn(session);
              if (this.runtime.sessions.get(session.sessionId) === session)
                this.patchState(session, {});
            },
          }),
          writer,
          onSharedFile: (source) => {
            session.tuiSource = source;
            this.storage.saveSession(session, []);
          },
          onSharedStatus: (source, usage) => {
            const currentSource = session.tuiSource;
            if (
              !currentSource ||
              currentSource.root !== source.root ||
              currentSource.file !== source.file ||
              currentSource.nativeId !== source.nativeId ||
              (session.activeTurn && session.activeTurn !== owner)
            )
              return;
            const usageChanged = !sameOmpUsage(session.usage, usage);
            if (currentSource.statusVersion === source.version && !usageChanged) return;
            session.tuiSource = { ...currentSource, statusVersion: source.version };
            if (usageChanged) {
              session.usage = usage;
              this.patchState(session, { usage });
            } else {
              this.storage.saveSession(session, []);
            }
          },
          selection,
          useChatDefaultModel: session.useChatDefaultModel,
          roleModels: session.config.roleModels,
          onReady: (config) => {
            if (!current()) return;
            Object.assign(session.config, config);
            this.turnReady.get(owner)?.resolve();
            this.patchState(session, { config: { ...session.config } });
            // 引导输入在 SDK 确认已交付前始终停留于原队列。
            const send = () => void dispatch();
            this.guideDispatch.set(session, send);
            send();
          },
          onEvent: (event) => {
            if (current()) rows.event(event);
          },
          onChildModel: (call, id, model, scout, nativeId) => {
            if (!ownsJournal(nativeId)) return;
            const previous = session.rows.find(
              (row): row is SubagentRow =>
                row.kind === "subagent" &&
                row.parentToolCallId === call &&
                (scout && call
                  ? this.production.engine.scoutAssignment(session.sessionId, row.turnId, call)
                      ?.agentId === id
                  : row.agentId === id),
            );
            if (previous && previous.actualModel !== model)
              this.upsertRow(session, { ...previous, actualModel: model });
          },
          onSubagent: (event) => {
            if (session.activeTurn === owner) rows.subagent(event);
            this.projectBackgroundSubagentLifecycle(session, event);
          },
          onScout: ({ turnId, parentToolCallId, status, agent }, transcriptChanged) => {
            if (
              this.runtime.sessions.get(session.sessionId) !== session ||
              session.logEpoch !== logEpoch
            )
              return;
            const previous = session.rows.find(
              (row): row is SubagentRow =>
                row.kind === "subagent" &&
                row.turnId === turnId &&
                row.parentToolCallId === parentToolCallId,
            );
            if (
              previous?.status === status &&
              previous.subagentType === (agent ?? DEFAULT_RESEARCH_AGENT)
            ) {
              if (transcriptChanged) this.upsertRow(session, previous);
              return;
            }
            const at = Date.now();
            const record = {
              kind: "subagent" as const,
              turnId,
              parentToolCallId,
              subagentType: agent ?? DEFAULT_RESEARCH_AGENT,
              summaryText: "",
              status,
              startedAt: previous?.startedAt ?? (status === "running" ? at : undefined),
              endedAt:
                status === "success" || status === "failed" || status === "cancelled"
                  ? at
                  : undefined,
            };
            if (previous) this.upsertRow(session, { ...previous, ...record });
            else
              this.appendRow(session, {
                ...record,
                rowId: this.nextRowId(session),
                createdAt: at,
                createdAtSeq: session.seq,
              });
          },
          onBackgroundUsage: (usage, nativeId) => {
            if (
              !ownsJournal(nativeId) ||
              (session.activeTurn && session.activeTurn !== owner) ||
              sameOmpUsage(session.usage, usage)
            )
              return;
            session.usage = usage;
            this.patchState(session, { usage });
          },
          onUsage: (usage) => {
            if (session.activeTurn !== owner || sameOmpUsage(session.usage, usage)) return;
            if (session.tuiSource) delete session.tuiSource.statusVersion;
            session.usage = usage;
            this.patchState(session, { usage });
          },
        });
        signal.throwIfAborted();
        setStage("commit-turn-context");
        context?.commit?.();
        setStage("project-turn-result");
        rows.finish("complete", reply);
      } catch (error) {
        rows.finish(signal.aborted ? "interrupted" : "failed");
        throw error;
      } finally {
        this.guideDispatch.delete(session);
      }
    } finally {
      let disposed = false;
      try {
        await context?.dispose();
        disposed = true;
      } finally {
        if (!disposed) setStage("dispose-turn-context");
      }
    }
  }

  private interruptTurn(
    session: SessionRecord,
    turnHeader: Extract<WireConversationRow, { kind: "turnHeader" }>,
    owner: ActiveTurn,
    { error, includeFollowUps = true, removedFromRecent = false }: {
      error?: string;
      includeFollowUps?: boolean;
      removedFromRecent?: boolean;
    } = {},
  ): void {
    owner.controller.signal.onabort = null;
    if (session.activeTurn !== owner) return;
    const endedAt = Date.now();
    session.activeTurn = null;
    session.phase = error ? "error" : "completedInterrupted";
    session.lastActivityAt = endedAt;
    if (error)
      session.lastError = {
        code: "fault.omp.executionFailed",
        message: error,
        recoverable: true,
        at: endedAt,
        source: "runtime",
      };
    this.returnPendingInputs(session, includeFollowUps);
    this.upsertRow(session, {
      ...turnHeader,
      state: error ? "failed" : "completedInterrupted",
      endedAt,
      activeMs: endedAt - turnHeader.startedAt,
    });
    this.patchExecution(session);
    this.publishChatTurn(session);
    this.invalidateRecentChatSessions(session, removedFromRecent ? "removed" : undefined);
  }

  private returnPendingInputs(session: SessionRecord, includeFollowUps: boolean): void {
    session.queuedInputs = session.queuedInputs.filter(({ item, actor, documentReview }) => {
      if (!includeFollowUps && item.delivery.admitted !== "guide") return true;
      if (documentReview) {
        documentReview.settle("failed", `${documentReview.title}尚未开始，已随会话中断取消。`);
      } else {
        this.returnDraftInput(session, actor, item);
      }
      return false;
    });
  }

  private returnDraftInput(
    session: SessionRecord,
    actor: string,
    { sourceCommandId, text, attachments, conversationQuotes }: ReturnedConversationInput,
  ): void {
    // 先登记正文与引用：附件状态写入故障不得吞掉已接纳输入的退回内容。
    const returned = (session.returnedInputs ??= new Map());
    const inputs = returned.get(actor) ?? [];
    inputs.push({ sourceCommandId, text, attachments, conversationQuotes });
    returned.set(actor, inputs);
    for (const { ref } of attachments) {
      const attachment = this.attachments.get(ref);
      if (attachment) {
        attachment.returnedToDraft = true;
        try {
          this.storage.returnAttachment(ref);
        } catch (error) {
          ompLog.warn(undefined, "OMP attachment return failed", {
            operation: "return-attachment",
            stage: "persist-draft-state",
            sessionId: diagnosticOperationId(session.sessionId),
            commandId: diagnosticOperationId(sourceCommandId),
            attachmentRef: diagnosticOperationId(ref),
            error: diagnosticError(error),
          });
        }
      }
    }
  }

  private patchExecution(session: SessionRecord): void {
    this.patchState(session, {
      ...projectSessionExecution(session, this.supportsModelSwitch(session)),
      usage: session.usage,
      meta: session.meta,
      composerPredictions:
        session.phase === "completedSuccess" ? (session.composerPrediction?.choices ?? []) : [],
    });
  }

  private finalizeTurn(
    session: SessionRecord,
    turnHeader: Extract<WireConversationRow, { kind: "turnHeader" }>,
    owner: ActiveTurn,
    startedAt: number,
  ): void {
    if (owner.controller.signal.aborted || session.activeTurn !== owner) return;
    owner.controller.signal.onabort = null;
    session.activeTurn = null;
    session.phase = "completedSuccess";
    session.lastActivityAt = Date.now();
    this.upsertRow(session, {
      ...turnHeader,
      state: "completedSuccess",
      endedAt: session.lastActivityAt,
      activeMs: session.lastActivityAt - startedAt,
    });
    this.patchExecution(session);
    this.maybeStartFollowUp(session);
    this.publishChatTurn(session);
  }

  // ── 会话与命令 ──

  private ensureSession(params: {
    sessionId: string;
    workspace?: { workspacePath: string; workspaceIdentity?: string };
    allowSeed?: boolean;
  }): SessionRecord {
    let session = this.runtime.sessions.get(params.sessionId);
    if (
      !session &&
      params.allowSeed !== false &&
      params.workspace &&
      this.business?.getNativeBinding(params.sessionId)
    )
      session = this.ensureOrSeedDraftSession(
        { ...params.workspace, sessionId: params.sessionId },
        workspaceKeyOf(params.workspace),
      );
    if (!session || this.deletingChats.has(params.sessionId)) throw this.sessionUnavailable();
    const discussion = this.discussionDirectory();
    if (discussion && !this.ownsDiscussionSession(session, discussion))
      throw this.sessionUnavailable();
    if (session.tuiSource && !this.standalone?.tuiHistory?.owns(session.tuiSource))
      throw this.sessionUnavailable();
    if (this.business?.captureNativeReadPermission(session.sessionId)() === false)
      throw this.sessionUnavailable();
    if (params.workspace && !this.matchesWorkspace(session, params.workspace))
      throw this.sessionUnavailable();
    if (
      session.draftCreatorActor &&
      session.draftCreatorActor !== this.actorKey() &&
      !this.business?.isPublishedNativeSession(session.sessionId)
    )
      throw this.sessionUnavailable();
    return session;
  }

  private matchesWorkspace(
    session: SessionRecord,
    workspace: { workspacePath: string; workspaceIdentity?: string },
  ): boolean {
    const discussion = this.discussionDirectory();
    if (discussion)
      return (
        session.chatDirectory === discussion &&
        workspace.workspacePath === discussion &&
        (workspace.workspaceIdentity === undefined ||
          workspace.workspaceIdentity === session.workspaceKey)
      );
    return (
      session.workspaceRef.workspacePath === workspace.workspacePath &&
      ((this.standalone && workspace.workspaceIdentity === undefined) ||
        session.workspaceKey === workspaceKeyOf(workspace))
    );
  }

  private ackAccepted(envelope: CommandEnvelope, result?: CommandAck["result"]): CommandAck {
    return {
      commandId: envelope.commandId,
      status: "accepted",
      revisionAtDecision: envelope.sessionId
        ? (this.runtime.sessions.get(envelope.sessionId)?.revision ?? 0)
        : 0,
      ...(result ? { result } : {}),
    };
  }

  private ackNoop(envelope: CommandEnvelope, session: SessionRecord): CommandAck {
    return {
      commandId: envelope.commandId,
      status: "noop",
      revisionAtDecision: session.revision,
    };
  }

  private reject(
    envelope: CommandEnvelope,
    session: SessionRecord | null,
    reasonCode: string,
    message: string,
  ): CommandAck {
    return {
      commandId: envelope.commandId,
      status: "rejected",
      reasonCode,
      message,
      revisionAtDecision: session?.revision ?? 0,
    };
  }

  private rejectUnsupported(envelope: CommandEnvelope, session: SessionRecord | null): CommandAck {
    return this.reject(
      envelope,
      session,
      "fault.command.capabilityUnsupported",
      "当前服务暂不支持此操作。",
    );
  }

  private createQueueItem(
    session: SessionRecord,
    input: NativeInput,
    delivery: "queue" | "guide",
  ): QueueItem {
    return assertFrame(queueItemSchema, {
      attachments: input.attachments ?? [],
      conversationQuotes: input.conversationQuotes,
      sourceCommandId: input.commandId,
      queueItemId: `input_${createUuid()}`,
      clientId: input.clientId,
      kind: "sendText",
      text: input.text,
      modelSelection: session.config.modelSelection,
      delivery: { requested: delivery, admitted: delivery },
      order: { admissionSeq: session.nextAdmissionSeq, queuePosition: session.queuedInputs.length },
      steer: { state: delivery === "guide" ? "steering" : "notRequested" },
      dispatch: { state: "queued" },
      admittedAt: Date.now(),
    });
  }

  private patchQueue(session: SessionRecord): void {
    this.patchState(session, { queue: projectSessionQueue(session) });
  }

  private queuedInput({ item, context, documentReview, actor }: QueuedInput): NativeInput {
    return {
      commandId: item.sourceCommandId,
      clientId: item.clientId,
      actor,
      text: item.text,
      attachments: item.attachments,
      conversationQuotes: item.conversationQuotes,
      context,
      documentReview,
    };
  }

  enqueueDocumentReview(documentReview: AIReqNativeReviewWork): void {
    if (this.stopping) throw businessRule("服务正在停止，不能发起评审。");
    const params = { ...documentReview.workspace, sessionId: documentReview.sessionId };
    const session = this.ensureSession({ sessionId: params.sessionId, workspace: params });
    this.applyNativeBinding(session);
    const input: NativeInput = {
      commandId: documentReview.id,
      clientId: documentReview.clientId,
      actor: this.actorKey(),
      text: `已发起${documentReview.title} · V${documentReview.version}`,
      documentReview,
    };
    if (!session.activeTurn && !this.modelWrites.has(session)) {
      this.startTurn(session, input);
      return;
    }
    const item = this.createQueueItem(session, input, "queue");
    if (this.exceedsPendingInputBudget(session, item))
      throw businessRule("待发送的消息过多，请等当前回合处理完成。");
    session.nextAdmissionSeq += 1;
    session.queuedInputs.push({ item, documentReview, actor: this.actorKey() });
    this.patchQueue(session);
  }

  private exceedsPendingInputBudget(session: SessionRecord, item: QueueItem): boolean {
    let returnedBytes = 0;
    for (const inputs of session.returnedInputs?.values() ?? [])
      returnedBytes = Math.max(returnedBytes, jsonByteLength(inputs));
    return (
      returnedBytes +
        jsonByteLength(projectSessionQueue(session).items) +
        jsonByteLength(item) +
        1 >
      CHAT_QUEUE_MAX_BYTES
    );
  }

  *activeTaskKeys(): Iterable<string> {
    for (const { key } of this.activeNativeTurns.values()) yield key;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    for (const { controller } of this.activeNativeTurns.values()) controller.abort();
    await Promise.all(this.activeNativeTurns.keys());
  }

  private startTurn(session: SessionRecord, input: NativeInput): void {
    const owner: ActiveTurn = {
      controller: new AbortController(),
      documentReview: Boolean(input.documentReview),
      work: {
        // 评审占用的角色与普通 OMP 主回合不同，复用执行 owner 向输入器投影。
        kind: input.documentReview ? "foregroundSubagent" : "primaryTurn",
        foregroundExecutionId: `turn_${createUuid()}`,
        sourceCommandId: input.commandId,
        startedAt: Date.now(),
      },
    };
    session.activeTurn = owner;
    if (!input.documentReview) this.turnReady.set(owner, Promise.withResolvers<void>());
    const completed = this.runTurn(session, input, owner)
      .catch((error: unknown) => {
        ompLog.warn(undefined, "OMP turn rejected outside settlement", {
          operation: input.documentReview
            ? "run-review"
            : input.teamTask
              ? "run-team-task"
              : "run-turn",
          stage: "settle-turn",
          ...turnDiagnostic(session, owner),
          error: diagnosticError(error),
        });
      })
      .finally(async () => {
        try {
          this.turnReady.get(owner)?.resolve();
          await input.writer?.close();
        } catch (error) {
          // 关闭失败不改变已结算的回合。
          ompLog.warn(undefined, "OMP turn writer close failed", {
            operation: "run-turn",
            stage: "close-unused-writer",
            ...turnDiagnostic(session, owner),
            error: diagnosticError(error),
          });
        } finally {
          this.activeNativeTurns.delete(completed);
        }
      });
    const key = JSON.stringify([this.standalone ? "chat" : "aireq", session.sessionId, null]);
    this.activeNativeTurns.set(completed, { key, controller: owner.controller });
  }

  private maybeStartFollowUp(session: SessionRecord): void {
    if (
      this.stopping ||
      this.runtime.sessions.get(session.sessionId) !== session ||
      session.activeTurn ||
      this.modelWrites.has(session)
    )
      return;
    const index = session.queuedInputs.findIndex(({ item }) => item.delivery.admitted === "queue");
    if (index < 0) return;
    const [next] = session.queuedInputs.splice(index, 1);
    this.startTurn(session, this.queuedInput(next!));
  }

  private parseConversationInput(
    text: string,
    skills: readonly SkillSummary[],
    discussionSkills: readonly SkillSummary[] = [],
  ): ParsedInput {
    const trimmed = text.trim();
    if (!trimmed.startsWith("/")) return { kind: "text" };
    const token = /^\S+/u.exec(trimmed)![0];
    const name = token.slice(1);
    const args = trimmed.slice(token.length).trim();
    const builtin = BUILTIN_COMMANDS.find((command) => command.name === name);
    if (builtin) return { kind: "builtin", name: builtin.name, args };
    if (name.startsWith("skill:")) {
      const skillName = name.slice("skill:".length);
      if (discussionSkills.some((entry) => entry.name === skillName))
        return { kind: "text", context: { nativeSkillName: skillName, args } };
      const skill = skills.find((entry) => entry.name === skillName);
      if (skill) return { kind: "text", context: { skill, args } };
      return { kind: "rejected", message: "此会话未启用该技能。" };
    }
    return { kind: "rejected", message: "当前服务不支持此命令。" };
  }

  private handleBuiltinCommand(
    session: SessionRecord,
    envelope: CommandEnvelope,
    command: Extract<ParsedInput, { kind: "builtin" }>,
  ): CommandAck {
    const { name, args } = command;
    if (name === "session" && (args === "" || args === "info")) {
      return this.ackAccepted(envelope, {
        type: "localCommand",
        name,
        output: `会话：${session.meta.title || "未命名会话"}\n会话 ID：${session.sessionId}\n模型：${session.config.model}\n状态：${session.phase}`,
      });
    }
    return this.reject(
      envelope,
      session,
      "fault.command.invalidArguments",
      name === "rename" ? "用法：/rename <title>。" : "用法：/session 或 /session info。",
    );
  }

  private renameSession(session: SessionRecord, title: string): void {
    session.meta = { title, titleSource: "custom" };
    this.patchState(session, { meta: session.meta });
    if (hasRealUserInput(session)) this.invalidateRecentChatSessions(session);
  }

  private initialConfig(): SessionRecord["config"] {
    return {
      provider: "",
      model: "",
      thought: "default",
      thoughtLevels: [],
      followupMode: "queue",
      mode: "build",
    };
  }

  private createSessionInternal(
    envelope: CommandEnvelope,
    directory?: string,
    directorySkills?: SkillSummary[],
    teamStart = false,
  ): CommandAck {
    const payload = envelope.payload as WebCreateSessionPayload;
    const selection = payload.config?.modelSelection;
    const requestedOverride = payload.config?.modelOverridden;
    if (requestedOverride !== undefined && (!this.standalone || (requestedOverride && !selection)))
      return this.rejectUnsupported(envelope, null);
    const globalDefault = this.production.engine.models.config()?.modelSelection;
    const legacyOverride =
      selection !== undefined &&
      (selection.providerId !== globalDefault?.providerId ||
        selection.modelId !== globalDefault?.modelId ||
        (selection.options?.reasoningLevel ?? "default") !==
          (globalDefault?.options?.reasoningLevel ?? "default"));
    const selectedExplicitly = requestedOverride ?? legacyOverride;
    const engine = this.production.engine;
    const chatConfig = !this.standalone
      ? null
      : requestedOverride === false
        ? engine.models.chatDefaultConfig(directory)
        : engine.models.config(selectedExplicitly ? selection : undefined, directory);
    if (this.standalone && !chatConfig && payload.config?.modelSelection)
      return this.rejectUnsupported(envelope, null);
    if (payload.config?.roleModels && !this.standalone)
      return this.rejectUnsupported(envelope, null);
    if (!envelope.workspace) throw new Error("创建会话缺少请求工作区。");
    // 个人 Chat 保留输入路径；自由讨论的请求已转换成固定规范路径。
    const discussion = this.discussionDirectory();
    const sessionRef =
      directory === undefined
        ? workspaceRefOf(envelope.workspace)
        : {
            workspacePath: envelope.workspace.workspacePath,
            workspaceIdentity: workspaceKeyOf({ workspacePath: directory }),
          };
    const sessionId = payload.sessionId ?? this.runtime.newSessionId();
    if (sessionId.startsWith("tui-")) return this.rejectUnsupported(envelope, null);
    const actor = this.business || discussion ? this.actorKey() : undefined;
    const existing = this.runtime.sessions.get(sessionId);
    // 刷新/重复准备不能用新 createSession 覆盖已接纳 rows；首发重放由 commandId 收据对账。
    if (existing) {
      if (
        (discussion && !this.ownsDiscussionSession(existing, discussion)) ||
        !this.matchesWorkspace(existing, sessionRef) ||
        (existing.tuiSource && !this.standalone?.tuiHistory?.owns(existing.tuiSource)) ||
        (existing.draftCreatorActor && existing.draftCreatorActor !== actor)
      )
        throw this.sessionUnavailable();
      if (payload.firstInput)
        // 确定性拒绝必须落回执；直接抛错会让客户端把结果当成未知并停在核对回执。
        return this.reject(
          envelope,
          existing,
          "guard.session.busy",
          "此会话已存在，请通过原消息编号查询接纳结果或使用 sendText。",
        );
      return this.ackAccepted(envelope, {
        type: "createSession",
        sessionId,
        workspace: discussion ? sessionRef : existing.workspaceRef,
      });
    }
    const skills = directorySkills ?? this.readEnabledSkills(sessionRef.workspacePath);
    // 团队首发先取得目录、模型与会话身份；只有 SDK 开启成功才能接纳任务正文。
    const firstInput = teamStart ? undefined : payload.firstInput;
    const parsed = firstInput ? this.parseConversationInput(firstInput.text, skills) : undefined;
    if (parsed?.kind === "rejected")
      return this.reject(envelope, null, "fault.command.unsupportedSlashCommand", parsed.message);
    if (parsed?.kind === "builtin")
      return this.reject(envelope, null, "guard.command.sessionRequired", "此命令需要已有会话。");
    if (firstInput && !firstInput.attachments?.length && !firstInput.text.trim())
      return this.reject(envelope, null, "fault.command.emptyInput", "请输入要发送的消息。");
    const now = Date.now();
    const session: SessionRecord = {
      sessionId,
      workspaceKey: workspaceKeyOf(sessionRef),
      workspaceRef: {
        workspacePath: sessionRef.workspacePath,
        ...(sessionRef.workspaceIdentity
          ? { workspaceIdentity: sessionRef.workspaceIdentity }
          : {}),
      },
      ...(actor ? { draftCreatorActor: actor } : {}),
      ...(directory ? { chatDirectory: directory } : {}),
      ...(this.standalone?.tuiHistory && { tuiSource: { root: this.standalone.tuiHistory.root } }),
      skills,
      logEpoch: this.runtime.newLogEpoch(),
      seq: 0,
      revision: 0,
      phase: firstInput ? "prewarming" : "draft",
      createdAt: now,
      lastActivityAt: now,
      meta: { title: "", titleSource: "default" },
      rows: [],
      usage: {
        contextWindow: null,
        cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
      plan: null,
      queuedInputs: [],
      nextAdmissionSeq: 1,
      activeTurn: null,
      config: this.initialConfig(),
    };
    const config = payload.config;
    if (config) {
      const { provider, model, thought, followupMode, modelSelection } = config;
      if (provider !== undefined) session.config.provider = provider;
      if (model !== undefined) session.config.model = model;
      if (thought !== undefined) session.config.thought = thought;
      if (followupMode !== undefined) session.config.followupMode = followupMode;
      if (modelSelection !== undefined) session.config.modelSelection = modelSelection;
      if (config.roleModels !== undefined) session.config.roleModels = config.roleModels;
    }
    if (chatConfig) Object.assign(session.config, chatConfig);
    if (this.standalone) session.explicitModelSelection = selectedExplicitly;
    if (requestedOverride === false) session.useChatDefaultModel = true;
    const attachmentError = this.inputAttachmentsError(session, firstInput?.attachments ?? []);
    if (attachmentError)
      return this.reject(envelope, null, "fault.command.invalidAttachment", attachmentError);
    const input = firstInput
      ? this.makeInput(envelope, firstInput, parsed?.kind === "text" ? parsed.context : undefined)
      : undefined;
    if (input) {
      this.business?.prepareNativeInput(sessionId);
      this.applyNativeBinding(session);
    }
    const business = this.business;
    if (business && !input) {
      // 带首发输入的会话已由工作流绑定授权；空草稿则要等提交成功后再登记。
      this.storage.afterCommit(() =>
        business.registerNativeDraft(
          sessionId,
          () => this.runtime.sessions.get(sessionId) === session,
        ),
      );
    }
    this.storeNewSession(session);
    if (input) {
      this.startSubmittedTurn(session, input);
      return this.ackAccepted(envelope, {
        type: "createSession",
        sessionId,
        workspace: session.workspaceRef,
        input: { delivery: "startNow", inputId: `input_${createUuid()}` },
      });
    }
    return this.ackAccepted(envelope, {
      type: "createSession",
      sessionId,
      workspace: session.workspaceRef,
    });
  }

  private inputAttachmentsError(
    session: SessionRecord,
    attachments: QueueItem["attachments"],
  ): string | undefined {
    if (!attachments.length) return;
    const actor = this.actorKey();
    // 确定性校验失败要返回拒绝串，由调用方落为 invalidAttachment 回执并保留草稿；
    // 直接抛错会逃逸成未知回执，用户看不到原因。
    if (attachments.length > 8) return "最多接纳八个附件。";
    for (const attachment of attachments) {
      const value = this.attachments.get(attachment.ref);
      if (
        !value ||
        value.actor !== actor ||
        value.sessionId !== session.sessionId ||
        value.workspaceKey !== session.workspaceKey ||
        attachment.bytes !== value.bytes.length ||
        attachment.mime !== value.mime ||
        attachment.fileName !== value.fileName
      )
        return "附件不属于当前原生输入范围或元数据不符。";
      // 必须在接纳（清除草稿）前确认能交付真实内容，不把二进制字节伪装成文本。
      if (!OMP_IMAGE_TYPES.has(value.mime)) {
        if (!isUtf8(value.bytes))
          return `当前模型输入不支持附件「${value.fileName}」的二进制格式。`;
        if (value.bytes.includes(0)) return `附件「${value.fileName}」不是可读文本。`;
      }
    }
  }

  private allowsWebInput(payload: TextSubmission): boolean {
    return (
      !payload.conversationQuotes?.some(({ comment }) => comment !== undefined) &&
      Object.entries(payload).every(
        ([key, value]) =>
          value === undefined ||
          key === "text" ||
          key === "attachments" ||
          key === "streamingBehavior" ||
          key === "expectedForegroundExecutionId" ||
          ((key === "teamVersion" || key === "teamExitToken") &&
            Boolean(this.standalone && !this.discussionDirectory()) &&
            TEAM_INPUT.test(payload.text.trim())) ||
          (key === "conversationQuotes" && this.business !== undefined),
      )
    );
  }

  private allowsWebPayload(envelope: CommandEnvelope): boolean {
    if (envelope.type === "sendText")
      return this.allowsWebInput(envelope.payload as TextSubmission);
    if (envelope.type !== "createSession") return true;

    const payload = envelope.payload as WebCreateSessionPayload;
    const config = payload.config;
    return (
      payload.additionalDirectories === undefined &&
      payload.cwd === undefined &&
      payload.worktreeCreation === undefined &&
      payload.permissionScope === undefined &&
      payload.mcpServers === undefined &&
      payload.offPeakToolEnabled === undefined &&
      config?.mode === undefined &&
      config?.planEnabled === undefined &&
      (!payload.firstInput || this.allowsWebInput(payload.firstInput))
    );
  }

  private textExecutionRejection(session: SessionRecord, envelope: CommandEnvelope) {
    if (session.activeTurn?.controller.signal.aborted)
      return this.reject(envelope, session, "guard.session.busy", "当前执行正在停止，草稿已保留。");
    const payload = envelope.payload as TextSubmission;
    if (
      payload.expectedForegroundExecutionId &&
      payload.expectedForegroundExecutionId !== session.activeTurn?.work.foregroundExecutionId
    )
      return this.reject(
        envelope,
        session,
        "guard.chat.executionChanged",
        "当前执行已结束或变化，草稿已保留。",
      );
  }

  private sendTextInternal(
    session: SessionRecord,
    envelope: CommandEnvelope,
    writer?: TuiWrite,
    discussionSkills?: readonly SkillSummary[],
  ): CommandAck {
    const rejection = this.textExecutionRejection(session, envelope);
    if (rejection) return rejection;
    const payload = envelope.payload as TextSubmission;
    const parsed = this.parseConversationInput(payload.text, session.skills, discussionSkills);
    if (parsed.kind === "rejected")
      return this.reject(
        envelope,
        session,
        "fault.command.unsupportedSlashCommand",
        parsed.message,
      );
    if (parsed.kind === "builtin") {
      if (payload.attachments?.length) return this.rejectUnsupported(envelope, session);
      return this.handleBuiltinCommand(session, envelope, parsed);
    }
    if (!payload.text.trim() && !payload.attachments?.length)
      return this.reject(envelope, session, "fault.command.emptyInput", "请输入要发送的消息。");
    // 自由讨论与 Chat 的运行中回合不是外部写者占用；按空闲快照提交的后到输入走跟进队列。
    if (session.activeTurn && !payload.streamingBehavior && !this.standalone)
      return this.reject(
        envelope,
        session,
        "guard.command.streamingBehaviorRequired",
        "请选择引导当前执行或随后运行。",
      );
    const attachmentError = this.inputAttachmentsError(session, payload.attachments ?? []);
    if (attachmentError)
      return this.reject(envelope, session, "fault.command.invalidAttachment", attachmentError);
    return this.admitText(session, envelope, payload, parsed.context, writer);
  }

  private admitText(
    session: SessionRecord,
    envelope: CommandEnvelope,
    payload: TextSubmission,
    context?: InputContext,
    writer?: TuiWrite,
  ): CommandAck {
    const input = this.makeInput(envelope, payload, context);
    // 评审使用冻结快照，期间未交付的引导输入在评审结束后退回草稿。
    const delivery = payload.streamingBehavior === "steer" ? "guide" : "queue";
    const queued = session.activeTurn ? this.createQueueItem(session, input, delivery) : undefined;
    if (queued && this.exceedsPendingInputBudget(session, queued))
      return this.reject(
        envelope,
        session,
        "guard.chat.queueFull",
        "待发送的消息过多，请等当前回合处理完成。",
      );
    this.business?.prepareNativeInput(session.sessionId);
    this.applyNativeBinding(session);
    if (queued) {
      session.nextAdmissionSeq += 1;
      session.queuedInputs.push({
        item: queued,
        context,
        actor: this.actorKey(),
      });
      this.patchQueue(session);
      if (delivery === "guide") this.storage.afterCommit(() => this.guideDispatch.get(session)?.());
      return this.ackAccepted(envelope, {
        type: "inputAccepted",
        delivery,
        inputId: queued.queueItemId,
      });
    }
    if (writer) {
      input.writer = writer.manager;
      writer.taken = true;
    }
    this.startSubmittedTurn(session, input);
    return this.ackAccepted(envelope, {
      type: "inputAccepted",
      delivery: "startNow",
      inputId: `input_${createUuid()}`,
    });
  }

  private makeInput(
    envelope: CommandEnvelope,
    payload: TextSubmission,
    context?: InputContext,
  ): NativeInput {
    return {
      commandId: envelope.commandId,
      clientId: envelope.clientId,
      actor: this.actorKey(),
      text: payload.text,
      attachments: payload.attachments,
      conversationQuotes: payload.conversationQuotes,
      context,
    };
  }

  private startSubmittedTurn(session: SessionRecord, input: NativeInput): void {
    if (this.standalone && session.meta.titleSource === "default")
      session.meta = { title: textToTitle(input.text), titleSource: "generated" };
    this.startTurn(session, input);
  }

  private resolveModelConfig(directory: string, payload: CommandPayloadMap["switchModelConfig"]) {
    const selected = {
      providerId: payload.provider,
      modelId: payload.model,
      options: { reasoningLevel: payload.thought },
    };
    return payload.restoreDefault
      ? this.production.engine.models.chatDefaultConfig(directory)
      : this.production.engine.models.config(selected, directory);
  }

  private handleEnvelope(
    envelope: CommandEnvelope,
    directory?: string,
    directorySkills?: SkillSummary[],
    writer?: TuiWrite,
    discussionSkills?: readonly SkillSummary[],
  ): CommandAck {
    if (envelope.type === "createSession") {
      return this.createSessionInternal(envelope, directory, directorySkills);
    }
    // 会话范围、产品能力和载荷已在收据入口检查；退役命令不能借归属检查补建会话。
    const session = this.ensureSession({
      sessionId: envelope.sessionId!,
      workspace: envelope.workspace,
      allowSeed: envelope.type !== "acknowledgeReturnedInputs",
    });
    // 校验目标会话仍由当前身份持有。
    if (envelope.type === "stop" || envelope.type === "renameSession")
      this.business?.assertNativeWritable(session.sessionId);
    switch (envelope.type) {
      case "sendText":
        return this.sendTextInternal(session, envelope, writer, discussionSkills);
      case "acknowledgeReturnedInputs": {
        const actor = this.actorKey();
        const returned = session.returnedInputs?.get(actor);
        if (!returned?.length) return this.ackNoop(envelope, session);
        const ids = new Set(
          (envelope.payload as CommandPayloadMap["acknowledgeReturnedInputs"]).commandIds,
        );
        const remaining = returned.filter(({ sourceCommandId }) => !ids.has(sourceCommandId));
        if (remaining.length === returned.length) return this.ackNoop(envelope, session);
        if (remaining.length) session.returnedInputs?.set(actor, remaining);
        else session.returnedInputs?.delete(actor);
        this.patchQueue(session);
        return this.ackAccepted(envelope);
      }
      case "stop": {
        const active = session.activeTurn;
        if (!active) return this.ackNoop(envelope, session);
        const { expectedForegroundExecutionId } = envelope.payload as CommandPayloadMap["stop"];
        if (expectedForegroundExecutionId !== active.work.foregroundExecutionId)
          return this.reject(
            envelope,
            session,
            "guard.stop.foregroundChanged",
            "当前执行已变化，未中断其他执行。",
          );
        this.storage.afterCommit(() => {
          if (session.activeTurn !== active || active.controller.signal.aborted) return;
          ompLog.info(undefined, "OMP stop requested", {
            operation: "stop-turn",
            stage: "request-sdk-abort",
            ...turnDiagnostic(session, active),
            stopCommandId: diagnosticOperationId(envelope.commandId),
          });
          active.controller.abort();
          if (session.activeTurn === active) this.patchExecution(session);
        });
        return this.ackAccepted(envelope);
      }
      case "renameSession": {
        const payload = envelope.payload as { title: string };
        this.renameSession(session, payload.title);
        return this.ackAccepted(envelope);
      }
      default:
        throw new Error("未装配已公开的 Web 会话命令。");
    }
  }

  private commitModelConfig(
    session: SessionRecord,
    envelope: CommandEnvelope,
    chatConfig: OmpModelConfig,
    restoreDefault: boolean,
    appliedLive: boolean,
  ): CommandAck {
    const previous = session.config;
    session.config = { ...previous, ...chatConfig };
    if (restoreDefault) {
      delete session.explicitModelSelection;
      session.useChatDefaultModel = true;
    } else {
      session.explicitModelSelection = true;
      delete session.useChatDefaultModel;
    }
    const modelChanged =
      previous.provider !== chatConfig.provider || previous.model !== chatConfig.model;
    const thoughtChanged = previous.thought !== chatConfig.thought;
    if (!appliedLive && !session.activeTurn && (modelChanged || thoughtChanged)) {
      const { contextWindow } = session.usage;
      session.usage = {
        ...session.usage,
        activeModel: modelChanged ? undefined : session.usage.activeModel,
        effectiveThinkingLevel: undefined,
        contextWindow: modelChanged
          ? contextWindow?.cache
            ? {
                usedTokens: null,
                maxTokens: null,
                autoCompactThresholdTokens: null,
                cache: contextWindow.cache,
              }
            : null
          : contextWindow,
      };
    }
    this.patchState(session, { config: session.config, usage: session.usage });
    if (modelChanged || thoughtChanged)
      this.appendRow(session, {
        kind: "timelineMarker",
        rowId: this.nextRowId(session),
        turnId: `turn_${createUuid()}`,
        createdAt: Date.now(),
        createdAtSeq: session.seq,
        lane: "lightBoundary",
        marker: {
          type: "modelChange",
          fromProvider: previous.provider,
          fromModel: previous.model,
          ...(thoughtChanged ? { fromThought: previous.thought } : {}),
          toProvider: chatConfig.provider,
          toModel: chatConfig.model,
          toThought: chatConfig.thought,
        },
      });
    return this.ackAccepted(envelope);
  }

  // ── v4 握手与订阅 ──

  async helloConversationV4(): Promise<HelloMessage> {
    return {
      kind: "hello",
      protocolVersion: 3,
      connectionId: `omp-conn-${createUuid()}`,
      clientMode: "web-remote-replayable",
      deliveryProfile: "replayable",
      serverTime: Date.now(),
      capabilities: {
        nativeDialogs: false,
        localTerminal: false,
        binaryFrames: true,
        compression: "none",
      },
      auth: {},
    };
  }

  async initializeConversationV4(_clientHello: ClientHello): Promise<void> {}

  private supportsModelSwitch(session: SessionRecord): boolean {
    return !this.business || this.business.isPublishedNativeSession(session.sessionId);
  }

  private applyNativeBinding(session: SessionRecord): void {
    // 工作流绑定提供初始模型，不能在续聊、重订时覆盖原生会话已提交的选择。
    if (
      !this.business ||
      session.nativeBindingApplied ||
      session.explicitModelSelection ||
      session.useChatDefaultModel
    )
      return;
    const binding = this.business.getNativeBinding(session.sessionId);
    if (binding) {
      session.nativeBindingApplied = true;
      session.config = {
        ...session.config,
        provider: binding.providerId,
        model: binding.modelId,
        thought: binding.reasoning,
        thoughtLevels: ["default", "low", "medium", "high"],
        modelSelection: {
          providerId: binding.providerId,
          modelId: binding.modelId,
          options: { reasoningLevel: binding.reasoning },
        },
      };
    }
  }

  async subscribeConversationV4(params: P<WebAIReqAgent["subscribeConversationV4"]>) {
    // 必须先验证原始入参，不能在预热／订阅之前只挑已知字段导致额外键被吞掉。
    conversationSubscribeInputSchema.parse(params);
    await this.openTuiChat(params);
    const workspaceKey = workspaceKeyOf(params);
    const session = this.ensureOrSeedDraftSession(params, workspaceKey);
    this.applyNativeBinding(session);
    if (session.useChatDefaultModel) {
      await this.refreshInheritedModel(session);
      if (
        this.ensureSession({
          workspace: params,
          sessionId: session.sessionId,
          allowSeed: false,
        }) !== session
      )
        throw this.sessionUnavailable();
    }
    if (
      !session.activeTurn &&
      session.rows.some((row) => row.kind === "subagent" && !row.actualModel)
    ) {
      const epoch = session.logEpoch;
      const recovered = await this.restoreChildModels(session);
      this.assertSubagentParentCurrent(session, params, epoch);
      for (const row of recovered) this.upsertRow(session, row);
    }
    const subscriptionId = `sub-${createUuid()}`;
    const actor = this.actorKey();
    const discussion = this.discussionDirectory();
    const canRead = discussion
      ? () =>
          this.ownsDiscussionSession(session, discussion) &&
          (!session.draftCreatorActor || session.draftCreatorActor === actor)
      : this.business?.captureNativeReadPermission(session.sessionId);
    if (canRead?.() === false) throw this.sessionUnavailable();
    this.conversationSubs.set(subscriptionId, {
      sessionId: session.sessionId,
      ordinal: 0,
      actor,
      discussionDirectory: discussion,
      canRead,
    });
    try {
      const snapshot = buildConversationSnapshot(session, this.supportsModelSwitch(session));
      this.emitConversationFrame(
        session,
        { kind: "snapshot", snapshot },
        "initial",
        subscriptionId,
      );
    } catch (error) {
      await this.unsubscribeConversationV4({ ...params, subscriptionId });
      throw error;
    }
    return { ack: { subscriptionId, mode: "snapshot" as const, logEpoch: session.logEpoch } };
  }

  /** 订阅时目标会话可能尚未创建（draft 预热窗口）；按 workspace 种子一个空会话。 */
  private ensureOrSeedDraftSession(
    params: { sessionId: string; workspacePath: string; workspaceIdentity?: string },
    workspaceKey: string,
  ): SessionRecord {
    if (this.standalone)
      return this.ensureSession({ sessionId: params.sessionId, workspace: params });
    const existing = this.runtime.sessions.get(params.sessionId);
    if (existing) {
      if (
        existing.workspaceKey !== workspaceKey ||
        existing.workspaceRef.workspacePath !== params.workspacePath ||
        (existing.draftCreatorActor &&
          existing.draftCreatorActor !== this.business?.actorKey() &&
          !this.business?.isPublishedNativeSession(existing.sessionId))
      ) {
        // 会话 id 属于另一个工作区时等价于不存在，避免跨工作区读取会话状态。
        throw businessRule("会话不存在或当前无法访问，请返回需求重新打开。");
      }
      return existing;
    }
    if (this.business) {
      const workspace = this.business.getDiscussionWorkspace(params.sessionId);
      if (
        workspace?.path !== params.workspacePath ||
        workspace?.identity !== params.workspaceIdentity ||
        !this.business.getNativeBinding(params.sessionId)
      )
        throw this.sessionUnavailable();
    }
    const now = Date.now();
    const session: SessionRecord = {
      sessionId: params.sessionId,
      workspaceKey,
      workspaceRef: workspaceRefOf(params),
      skills: this.readEnabledSkills(params.workspacePath),
      logEpoch: this.runtime.newLogEpoch(),
      seq: 0,
      revision: 0,
      phase: "draft",
      createdAt: now,
      lastActivityAt: now,
      meta: { title: "", titleSource: "default" },
      rows: [],
      usage: {
        contextWindow: null,
        cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
      plan: null,
      queuedInputs: [],
      nextAdmissionSeq: 1,
      activeTurn: null,
      config: this.initialConfig(),
    };
    this.storeNewSession(session);
    return session;
  }

  private storeNewSession(session: SessionRecord): void {
    const install = () => {
      this.runtime.sessions.set(session.sessionId, session);
      this.storage.onRollback(() => {
        this.runtime.sessions.delete(session.sessionId);
        const turn = session.activeTurn;
        session.activeTurn = null;
        turn?.controller.abort();
      });
      this.storage.saveSession(session);
    };
    this.storage.transaction(install);
  }

  clearDiscussionHistory(sessionId: string, logEpoch: string, seq: number): void {
    if (!this.business?.isPublishedNativeSession(sessionId)) throw this.sessionUnavailable();
    this.business.assertNativeWritable(sessionId);
    const session = this.ensureSession({ sessionId, allowSeed: false });
    if (session.logEpoch !== logEpoch || session.seq !== seq)
      throw businessRule("讨论记录已更新，请重新确认是否清空。");
    const busy = () => businessRule("请等待当前讨论和子代理结束后再清空聊天记录。");
    if (
      session.activeTurn ||
      session.queuedInputs.length ||
      this.modelWrites.has(session) ||
      this.admittingChatInputs.has(session) ||
      this.openingTuiChats.has(sessionId) ||
      [...this.renames.values()].some((rename) => rename.sessionId === sessionId) ||
      this.production.engine.hasBackgroundWork("aireq", sessionId)
    )
      throw busy();
    if (!session.rows.length) return;

    this.storage.transaction(() => {
      const releaseJournal = this.production.engine.resetDiscussionJournal(sessionId);
      if (!releaseJournal) throw busy();
      const reset: SessionRecord = {
        ...session,
        logEpoch: this.runtime.newLogEpoch(),
        historyReset: true,
        seq: session.seq + 1,
        revision: session.revision + 1,
        phase: "draft",
        meta: { title: "", titleSource: "default" },
        rows: [],
        usage: {
          contextWindow: null,
          cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        },
        plan: null,
        lastError: undefined,
        composerPrediction: undefined,
      };
      this.storage.saveSession(reset);
      this.storage.afterCommit(() => {
        this.runtime.sessions.set(sessionId, reset);
        releaseJournal();
        this.emitConversationFrame(
          reset,
          { kind: "snapshot", snapshot: buildConversationSnapshot(reset) },
          "online",
        );
      });
    });
  }

  async resyncConversationV4(params: P<WebAIReqAgent["resyncConversationV4"]>) {
    const sub = this.conversationSubs.get(params.subscriptionId);
    const session = sub ? this.runtime.sessions.get(sub.sessionId) : undefined;
    const discussion = this.discussionDirectory();
    if (
      !sub ||
      !session ||
      sub.discussionDirectory !== discussion ||
      (discussion && sub.actor !== this.actorKey()) ||
      sub.canRead?.() === false
    )
      throw new Error("fault.subscription.unknownSubscription");
    this.ensureSession({ sessionId: session.sessionId, workspace: params, allowSeed: false });
    await this.openTuiChat({ ...params, sessionId: session.sessionId });
    if (session.useChatDefaultModel) {
      await this.refreshInheritedModel(session);
    }
    if (
      this.conversationSubs.get(params.subscriptionId) !== sub ||
      this.ensureSession({ sessionId: session.sessionId, workspace: params }) !== session
    )
      throw new Error("fault.subscription.unknownSubscription");
    const snapshot = buildConversationSnapshot(session, this.supportsModelSwitch(session));
    this.emitConversationFrame(
      session,
      { kind: "snapshot", snapshot },
      "recovery",
      params.subscriptionId,
    );
    return {
      ack: {
        subscriptionId: params.subscriptionId,
        mode: "snapshot" as const,
        logEpoch: session.logEpoch,
      },
    };
  }

  private hasParentSubscription(sessionId: string): boolean {
    for (const sub of this.conversationSubs.values()) {
      if (sub.sessionId === sessionId) return true;
    }
    return false;
  }

  async unsubscribeConversationV4(
    params: P<IZCodeAgentService["unsubscribeConversationV4"]>,
  ): Promise<void> {
    const sub = this.conversationSubs.get(params.subscriptionId);
    if (!sub) return;
    const discussion = this.discussionDirectory();
    if (sub.discussionDirectory !== discussion || (discussion && sub.actor !== this.actorKey()))
      throw this.sessionUnavailable();
    if (discussion) this.assertDiscussionWorkspace(discussion, params);
    this.conversationSubs.delete(params.subscriptionId);
    const connection = this.standalone?.connection?.();
    if (connection && this.teamExits.get(connection)?.session.sessionId === sub.sessionId)
      this.teamExits.delete(connection);
    const engine = this.production.engine;
    if (!this.hasParentSubscription(sub.sessionId)) {
      await engine.releaseUnusedParent(this.standalone ? "chat" : "aireq", sub.sessionId);
    }
  }

  async conversationRowsRangeV4(params: P<WebAIReqAgent["conversationRowsRangeV4"]>) {
    conversationRowsRangeInputSchema.parse(params);
    // 原因：ensureSession 会补建有业务引用的缺失会话；只读驻留查询必须先拒绝，不能产生历史。
    if (params.residency === "resident-only") {
      if (this.discussionDirectory())
        this.ensureSession({ sessionId: params.sessionId, workspace: params, allowSeed: false });
      else if (!this.runtime.sessions.has(params.sessionId))
        throw new Error("proto.sessionNotResident");
    }
    await this.openTuiChat(params);
    const session = this.ensureSession({ sessionId: params.sessionId, workspace: params });
    const rows = session?.rows ?? [];
    const page = conversationRowsPage(
      rows,
      params.beforeRowId,
      params.limit,
      this.standalone ? CHAT_QUEUE_MAX_BYTES : undefined,
    );
    return {
      ...page,
      atRevision: session?.revision ?? 0,
      atLogEpoch: session?.logEpoch ?? "unknown",
    };
  }

  private async readSubagentParent(params: ZCodeAgentSessionTarget): Promise<SessionRecord> {
    await this.openTuiChat(params);
    const session = this.ensureSession({
      sessionId: params.sessionId,
      workspace: params,
      allowSeed: false,
    });
    this.business?.getNativeBinding(session.sessionId);
    return session;
  }

  private async assignedSubagents(session: SessionRecord): Promise<Map<string, AssignedSubagent>> {
    const scope = this.standalone ? "chat" : "aireq";
    const assignments = new Map<string, AssignedSubagent>();
    const add = (
      turnId: string,
      name: string,
      status: SubagentRow["status"],
      agentId: string,
      toolCallId?: string,
      actualModel?: string,
      journal?: OmpJournal,
      failureReason?: SubagentRow["failureReason"],
    ) => {
      const scout = journal !== undefined;
      const assignmentKey = toolCallId ?? (scope === "chat" ? ["worker"] : ["review", turnId]);
      const id = createHash("sha256")
        .update(
          JSON.stringify([scope, session.workspaceKey, session.sessionId, assignmentKey, agentId]),
        )
        .digest("hex");
      if (assignments.has(id)) return;
      assignments.set(id, {
        summary: {
          id,
          name,
          status,
          actualModel,
          failureReason,
          ...((scout || scope === "chat") &&
            /^[\p{L}\p{N}_-]{1,100}$/u.test(agentId) && { taskName: agentId }),
        },
        agentId,
        parentToolCallId: toolCallId,
        turnId,
        journal,
        scout,
      });
    };
    const engine = this.production.engine;
    const scoutModels = new Map<string, string>();
    if (scope === "aireq")
      for (const row of session.rows)
        if (row.kind === "subagent" && row.parentToolCallId && row.actualModel && !row.agentId)
          scoutModels.set(JSON.stringify([row.turnId, row.parentToolCallId]), row.actualModel);
    for (const row of session.rows) {
      if (row.kind === "toolCall") {
        if (scope === "aireq" && row.toolName === "vibe_spawn" && row.status === "success") {
          const scout = engine.scoutAssignment(session.sessionId, row.turnId, row.toolCallId);
          const journal = engine.transcriptJournal(scope, session.sessionId, row.turnId);
          if (scout && journal?.nativeId === scout.nativeId)
            add(
              row.turnId,
              scout.agent ?? DEFAULT_RESEARCH_AGENT,
              scout.status,
              scout.agentId,
              row.toolCallId,
              scoutModels.get(JSON.stringify([row.turnId, row.toolCallId])),
              journal,
            );
        }
      } else if (scope === "chat" && row.kind === "subagent" && row.agentId) {
        add(
          row.turnId,
          row.subagentType,
          row.status,
          row.agentId,
          row.parentToolCallId,
          row.actualModel,
          undefined,
          row.failureReason,
        );
      } else if (
        scope === "aireq" &&
        row.kind === "subagent" &&
        row.agentId &&
        !row.parentToolCallId
      ) {
        const review = engine.reviewChild(session.sessionId, row.turnId);
        if (review?.agentId === row.agentId)
          add(row.turnId, row.subagentType, row.status, row.agentId, undefined, row.actualModel);
      }
    }
    return assignments;
  }

  private nativeSubagentTarget(
    engine: OmpEngine,
    session: SessionRecord,
    assignment: AssignedSubagent,
    assignments: ReadonlyMap<string, AssignedSubagent>,
  ): OmpSubagentTarget | undefined {
    const scope = this.standalone ? "chat" : "aireq";
    const source = session.tuiSource;
    const managedDiscussion = this.standalone?.discussionDirectory !== undefined;
    const journalFor = (child: AssignedSubagent) =>
      child.journal ??
      (source?.file
        ? { file: source.file, nativeId: source.nativeId }
        : engine.transcriptJournal(scope, session.sessionId, child.turnId, managedDiscussion));
    const journal = journalFor(assignment);
    const { agentId, parentToolCallId } = assignment;
    if (!journal || (!parentToolCallId && scope !== "chat")) return;
    const agentKey = agentId.toLowerCase();
    let ambiguous = false;
    for (const candidate of assignments.values()) {
      if (
        candidate === assignment ||
        (!candidate.parentToolCallId && scope !== "chat") ||
        candidate.agentId.toLowerCase() !== agentKey
      )
        continue;
      const other = journalFor(candidate);
      if (
        other &&
        (!relative(other.file, journal.file) ||
          (other.nativeId && other.nativeId === journal.nativeId))
      ) {
        ambiguous = true;
        break;
      }
    }
    return {
      scope,
      sessionId: session.sessionId,
      journal,
      tui: Boolean(source),
      ...(managedDiscussion && { managedDiscussion: true }),
      agentId,
      parentToolCallId,
      ambiguous,
      scout: assignment.scout,
    };
  }

  // 旧会话和从 TUI 导入的分配行没有模型字段。首次快照前只补齐有绑定证据的行，
  // 不写原生日志；读盘期间若已有新帧或切换代际，不能让旧结果覆盖新状态。
  private async restoreChildModels(session: SessionRecord) {
    const { revision, logEpoch, rows } = session;
    const assignments = await this.assignedSubagents(session);
    const engine = this.production.engine;
    const models = new Map<number, string>();
    await Promise.all(
      [...assignments.values()].map(async (assignment) => {
        if (assignment.summary.actualModel) return;
        const row = rows.find(
          (child) =>
            child.kind === "subagent" &&
            child.turnId === assignment.turnId &&
            child.parentToolCallId === assignment.parentToolCallId &&
            (assignment.scout || child.agentId === assignment.agentId),
        );
        if (!row) return;
        const target = this.nativeSubagentTarget(engine, session, assignment, assignments);
        const model = target
          ? (await engine.subagentCapability(target)).actualModel
          : !this.standalone && !assignment.parentToolCallId
            ? (
                await engine.readReviewChildTranscript(
                  session.sessionId,
                  assignment.turnId,
                  assignment.agentId,
                )
              )?.actualModel
            : undefined;
        if (model) models.set(row.rowId, model);
      }),
    );
    if (
      !models.size ||
      session.rows !== rows ||
      session.revision !== revision ||
      session.logEpoch !== logEpoch ||
      session.activeTurn
    )
      return [];
    return rows.flatMap((row) =>
      row.kind === "subagent" && models.has(row.rowId)
        ? [{ ...row, actualModel: models.get(row.rowId) }]
        : [],
    );
  }

  async listConversationSubagentsV4(
    params: ZCodeAgentSessionTarget,
  ): Promise<ZCodeAgentSubagentSummary[]> {
    subagentTargetInputSchema.parse(params);
    const session = await this.readSubagentParent(params);
    const logEpoch = session.logEpoch;
    const assignments = await this.assignedSubagents(session);
    this.assertSubagentParentCurrent(session, params, logEpoch);
    if (!assignments.size) return [];
    const engine = this.production.engine;
    const roster = await Promise.all(
      [...assignments.values()].map(async (assignment): Promise<ZCodeAgentSubagentSummary> => {
        const target = this.nativeSubagentTarget(engine, session, assignment, assignments);
        const capability = target ? await engine.subagentCapability(target) : undefined;
        return {
          ...assignment.summary,
          actualModel: capability?.actualModel ?? assignment.summary.actualModel,
          status: capability?.status ?? assignment.summary.status,
          canSend: capability?.canSend ?? false,
          ...((assignment.scout || !assignment.parentToolCallId) &&
            !capability?.canSend && { sendDisabledReason: "nativeUnavailable" as const }),
        };
      }),
    );
    this.assertSubagentParentCurrent(session, params, logEpoch);
    return roster;
  }

  async conversationSubagentRowsRangeV4(
    params: ZCodeAgentSubagentRowsRangeParams,
  ): Promise<ZCodeAgentSubagentRowsRangeResult | null> {
    subagentRangeInputSchema.parse(params);
    const session = await this.readSubagentParent(params);
    const logEpoch = session.logEpoch;
    const assignments = await this.assignedSubagents(session);
    this.assertSubagentParentCurrent(session, params, logEpoch);
    const assignment = assignments.get(params.agentId);
    if (!assignment) throw this.sessionUnavailable();
    const engine = this.production.engine;
    const target = this.nativeSubagentTarget(engine, session, assignment, assignments);
    const transcript = target
      ? await engine.readSubagentTranscript(target)
      : !this.standalone && !assignment.parentToolCallId
        ? await engine.readReviewChildTranscript(
            session.sessionId,
            assignment.turnId,
            assignment.agentId,
          )
        : null;
    this.assertSubagentParentCurrent(session, params, logEpoch);
    if (!transcript?.rows.length) return null;
    const capability = target ? await engine.subagentCapability(target) : undefined;
    this.assertSubagentParentCurrent(session, params, logEpoch);
    const childEpoch = createHash("sha256")
      .update(assignment.summary.id)
      .update("\0")
      .update(transcript.nativeId)
      .digest("hex");
    const page = conversationRowsPage(
      transcript.rows,
      params.beforeRowId,
      params.limit,
      CHAT_QUEUE_MAX_BYTES,
    );
    return {
      ...page,
      rows: page.rows.map((row) => conversationRowSchema.parse(row)),
      atRevision: transcript.revision,
      atLogEpoch: childEpoch,
      // 读取快照之后子代理才结算时，保留这次读取的运行态，让浏览器继续读取终态正文。
      status:
        target && "live" in transcript && transcript.live
          ? "running"
          : (capability?.status ?? assignment.summary.status),
    };
  }

  private assertSubagentParentCurrent(
    session: SessionRecord,
    params: ZCodeAgentSessionTarget,
    logEpoch: string,
  ): void {
    const current = this.ensureSession({
      sessionId: params.sessionId,
      workspace: params,
      allowSeed: false,
    });
    if (current !== session || current.logEpoch !== logEpoch) throw this.sessionUnavailable();
    this.business?.getNativeBinding(session.sessionId);
  }

  async sendConversationSubagentTextV4(
    params: ZCodeAgentSendSubagentTextParams,
  ): Promise<WebCommandAck> {
    subagentSendInputSchema.parse(params);
    const decision = (reasonCode: string, message: string, revisionAtDecision = 0): CommandAck => ({
      commandId: params.commandId,
      status: "rejected",
      reasonCode,
      message,
      revisionAtDecision,
    });
    const unavailable = () => decision(SUBAGENT_UNAVAILABLE, "子对话不存在或当前无法访问。");
    const actor = this.actorKey();
    let session: SessionRecord;
    try {
      session = await this.readSubagentParent(params);
    } catch (error) {
      if (isBusinessRule(error)) return unavailable();
      throw error;
    }
    const serialized = JSON.stringify([
      params.workspacePath,
      params.workspaceIdentity,
      params.sessionId,
      params.agentId,
      params.commandId,
      params.text,
    ]);
    const digest = SUBAGENT_RECEIPT_PREFIX + createHash("sha256").update(serialized).digest("hex");
    const key = this.receiptKey(actor, params, params);
    const prior = this.commandResults.get(key);
    const pending = this.subagentDecisions.get(key);
    if (
      this.renames.has(key) ||
      (prior && prior.digest !== digest) ||
      (pending && pending.digest !== digest)
    )
      throw businessRule("原生消息编号不能用于不同输入。");
    if (pending) return pending.result;
    if (prior) return projectWebCommandAck(prior.ack);
    if (TEAM_INPUT.test(params.text.trim()))
      return this.rememberReceipt(
        key,
        digest,
        decision("fault.command.unsupportedSlashCommand", "请在个人主会话使用 /team。"),
      );
    if (Buffer.byteLength(serialized) > CHAT_COMMAND_MAX_BYTES)
      return this.rememberReceipt(
        key,
        digest,
        decision("fault.chat.inputTooLarge", "消息过长，请分段发送。"),
      );

    const logEpoch = session.logEpoch;
    const result = this.assignedSubagents(session).then((assignments) => {
      // 子代理也会继续正式材料，SDK 实际交付前须复核 canonical 父会话的当前依据。
      const assertCurrent = () => {
        try {
          this.assertSubagentParentCurrent(session, params, logEpoch);
          this.business?.prepareNativeInput(session.sessionId);
        } catch (error) {
          if (isBusinessRule(error)) throw new OmpSubagentUnavailable();
          throw error;
        }
      };
      const nativeUnavailable = () =>
        decision(SUBAGENT_UNAVAILABLE, "当前无法向此子对话发送消息。", session.revision);
      this.assertSubagentParentCurrent(session, params, logEpoch);
      const assignment = assignments.get(params.agentId);
      if (!assignment) return unavailable();
      const engine = this.production.engine;
      const target = this.nativeSubagentTarget(engine, session, assignment, assignments);
      if (!target) return this.rememberReceipt(key, digest, nativeUnavailable());
      this.business?.prepareNativeInput(session.sessionId);

      // 先保存待定回执，避免进程在派发和 SDK 确认之间退出后，同一编号再次进入 SDK。
      const unknown: CommandAck = {
        commandId: params.commandId,
        status: "failed",
        reasonCode: COMMAND_QUERY_UNAVAILABLE_REASON,
        message: "暂时无法确认子对话消息是否送达。",
        revisionAtDecision: session.revision,
      };
      this.rememberReceipt(key, digest, unknown);
      return new Promise<CommandAck>((resolve, reject) => {
        let settled = false;
        const finish = (ack: CommandAck) => {
          if (settled) return;
          settled = true;
          try {
            resolve(ack === unknown ? unknown : this.rememberReceipt(key, digest, ack));
          } catch (error) {
            reject(error);
          }
        };
        const admitted = (result?: Extract<CommandAck["result"], { type: "localCommand" }>) =>
          finish({
            commandId: params.commandId,
            status: "accepted",
            revisionAtDecision: session.revision,
            ...(result && { result }),
          });
        const undelivered = () =>
          finish(decision(SUBAGENT_UNDELIVERED, "消息未进入子对话。", session.revision));
        const changed = () => {
          this.publishChatTurn(session);
          if (
            this.runtime.sessions.get(session.sessionId) === session &&
            session.logEpoch === logEpoch
          )
            this.patchState(session, {});
        };
        void engine
          .sendSubagentText(target, params.text, {
            commandId: params.commandId,
            assertWritable: assertCurrent,
            onAdmitted: admitted,
            onUndelivered: undelivered,
            onChanged: changed,
          })
          .then(
            () => finish(unknown),
            (error: unknown) => {
              if (settled) return;
              if (error instanceof OmpSubagentUnavailable) finish(nativeUnavailable());
              else {
                const detail = diagnosticError(error);
                if (detail.reason !== "cancelled")
                  ompLog.warn(undefined, "Could not confirm OMP subagent input delivery", {
                    operation: "send-subagent-text",
                    stage: "confirm-delivery",
                    sessionId: diagnosticOperationId(session.sessionId),
                    commandId: diagnosticOperationId(params.commandId),
                    turnId: diagnosticOperationId(assignment.turnId),
                    agentId: diagnosticOperationId(assignment.summary.id),
                    error: detail,
                  });
                finish(unknown);
              }
            },
          );
      });
    });
    this.subagentDecisions.set(key, { digest, result });
    try {
      return projectWebCommandAck(await result);
    } finally {
      this.subagentDecisions.delete(key);
    }
  }

  private async resolveNewChatDirectory(
    standalone: StandaloneChat,
    workspace: WorkspaceRef,
    historyProjectSessionId?: string,
  ) {
    if (standalone.discussionDirectory) {
      const discussion = standalone.discussionDirectory();
      if (historyProjectSessionId !== undefined) throw this.sessionUnavailable();
      this.assertDiscussionWorkspace(discussion, workspace, true);
      return discussion;
    }
    const path = workspace.workspacePath;
    try {
      return await standalone.resolveDirectory(path);
    } catch (error) {
      const history = standalone.tuiHistory;
      if (!history || !historyProjectSessionId) throw error;

      // 根外只允许从已列出的本机原生项目新建；不能用会话标识替换为另一个目录。
      // 网页在该项目建过会话后，最近列表首项可能是网页会话（没有原生日志文件），
      // 但它建时记录的 chatDirectory 已通过同一授权；只认原生日志会误拒第二次从该项目新建，
      // 模型读取和首发都会失败。此记录由服务端写入，客户端不能伪造。
      const existing = this.runtime.sessions.get(historyProjectSessionId);
      if (
        existing &&
        (existing.chatDirectory === path || existing.workspaceRef.workspacePath === path)
      )
        return path;
      const indexed = this.tuiChatIndex.get(historyProjectSessionId);
      if (indexed?.directory !== path) throw error;
      const opened = await history
        .open(indexed, path, historyProjectSessionId, false)
        .catch(() => undefined);
      if (!opened?.snapshot) throw error;
      return path;
    }
  }

  async resolveChatMentionDirectory(
    workspace: { workspacePath: string; workspaceIdentity?: string },
    sessionId?: string,
    historyProjectSessionId?: string,
  ): Promise<string> {
    if (!this.standalone) throw this.sessionUnavailable();
    if (!sessionId)
      return this.resolveNewChatDirectory(this.standalone, workspace, historyProjectSessionId);
    if (this.discussionDirectory() && historyProjectSessionId !== undefined)
      throw this.sessionUnavailable();
    const session = this.ensureSession({ workspace, sessionId, allowSeed: false });
    if (!session.chatDirectory) throw this.sessionUnavailable();
    return session.chatDirectory;
  }

  private sessionModelDirectory(
    session: SessionRecord,
    workspace: WorkspaceRef,
  ): string | undefined {
    if (!this.business) return session.chatDirectory;
    const target = this.business.getDiscussionWorkspace(session.sessionId);
    if (
      !target ||
      target.path !== workspace.workspacePath ||
      target.identity !== workspace.workspaceIdentity
    )
      throw this.sessionUnavailable();
    return target.directory;
  }

  async getSessionModelLevels(input: ZCodeAgentSessionTarget): Promise<ModelLevelsView> {
    const target = { sessionId: input.sessionId, workspace: input, allowSeed: false };
    const session = this.ensureSession(target);
    const directory = this.sessionModelDirectory(session, input);
    if (!directory) throw businessRule("未找到 OMP 会话的工作目录。");
    const logEpoch = session.logEpoch;
    const { engine } = this.production;
    for (;;) {
      const { modelSelection, roleModels } = session.config;
      const useDefault = session.useChatDefaultModel;
      const binding =
        !useDefault && !modelSelection && this.business?.getNativeBinding(session.sessionId);
      const selection = useDefault
        ? undefined
        : (modelSelection ??
          (binding
            ? {
                providerId: binding.providerId,
                modelId: binding.modelId,
                options: { reasoningLevel: binding.reasoning },
              }
            : undefined));
      const view = await engine.models.getSessionModelLevels(directory, selection, roleModels);
      if (
        this.ensureSession(target) !== session ||
        session.logEpoch !== logEpoch ||
        directory !== this.sessionModelDirectory(session, input)
      )
        throw this.sessionUnavailable();
      if (
        modelSelection === session.config.modelSelection &&
        roleModels === session.config.roleModels &&
        useDefault === session.useChatDefaultModel
      )
        return view;
    }
  }

  private async applyModelCommand(
    envelope: CommandEnvelope,
    workspace: WorkspaceRef,
    replay: () => CommandAck | undefined,
    remember: (decision: CommandAck) => CommandAck,
  ): Promise<CommandAck> {
    const input = { ...workspace, sessionId: envelope.sessionId! };
    const target = { sessionId: input.sessionId, workspace, allowSeed: false };
    const session = this.ensureSession(target);
    for (;;) {
      const pending = this.admittingChatInputs.get(session) ?? this.modelWrites.get(session);
      if (!pending) break;
      await pending;
    }
    const duplicate = replay();
    if (duplicate) return duplicate;
    if (this.ensureSession(target) !== session) throw this.sessionUnavailable();
    if (envelope.baseRevision !== session.revision)
      return remember(
        this.reject(envelope, session, "proto.staleRevision", "会话状态已变化，请重新选择。"),
      );
    if (!this.supportsModelSwitch(session))
      return remember(this.rejectUnsupported(envelope, session));
    this.business?.assertNativeWritable(session.sessionId);
    const directory = this.sessionModelDirectory(session, input);
    if (!directory) return remember(this.rejectUnsupported(envelope, session));
    const done = Promise.withResolvers<void>();
    this.modelWrites.set(session, done.promise);
    const { engine } = this.production;
    const scope = this.standalone ? "chat" : "aireq";
    const unavailable = () =>
      remember(
        this.reject(
          envelope,
          session,
          "fault.omp.modelUnavailable",
          "无法应用当前项目的模型配置，请重新读取。",
        ),
      );
    const assertTarget = () => {
      if (
        this.ensureSession(target) !== session ||
        this.sessionModelDirectory(session, input) !== directory
      )
        throw this.sessionUnavailable();
      this.business?.assertNativeWritable(session.sessionId);
    };
    const waitForLiveTurn = async () => {
      const owner = session.activeTurn;
      if (!owner || owner.documentReview || owner.controller.signal.aborted) return false;
      await this.turnReady.get(owner)?.promise;
      return session.activeTurn === owner && !owner.controller.signal.aborted;
    };
    try {
      if (envelope.type === "switchRoleModels") {
        const { roleModels } = envelope.payload as CommandPayloadMap["switchRoleModels"];
        const previous = session.config.roleModels ?? {};
        const entries = Object.entries(roleModels);
        const changed = entries.filter(
          ([role, selector]) => !Object.hasOwn(previous, role) || previous[role] !== selector,
        );
        if (changed.length === 0 && entries.length === Object.keys(previous).length)
          return remember(this.ackAccepted(envelope));
        if (changed.length) {
          const supported = await engine.models
            .supportsRoleModels(Object.fromEntries(changed), directory)
            .catch(() => null);
          if (supported === null) return unavailable();
          if (!supported) return remember(this.rejectUnsupported(envelope, session));
        }
        const switchLive = await waitForLiveTurn();
        assertTarget();
        if (switchLive) {
          try {
            await engine.switchLiveSessionRoles(scope, session.sessionId, roleModels);
          } catch {
            return unavailable();
          }
        }
        return this.storage.transaction(() => {
          this.storage.checkpoint(session);
          session.config = { ...session.config, roleModels };
          this.patchState(session, { config: session.config });
          return remember(this.ackAccepted(envelope));
        });
      }

      const payload = envelope.payload as CommandPayloadMap["switchModelConfig"];
      const restoreDefault = payload.restoreDefault === true;
      if (!(await engine.models.refreshSessionModelCatalogue(directory))) return unavailable();
      const config = this.resolveModelConfig(directory, payload);
      if (!config)
        return restoreDefault ? unavailable() : remember(this.rejectUnsupported(envelope, session));
      const switchLive = await waitForLiveTurn();
      assertTarget();
      let appliedLive = false;
      if (switchLive) {
        try {
          appliedLive = await engine.switchLiveSessionModel(
            scope,
            session.sessionId,
            config,
            restoreDefault,
          );
        } catch {
          return unavailable();
        }
      }
      return this.storage.transaction(() => {
        this.storage.checkpoint(session);
        return remember(
          this.commitModelConfig(session, envelope, config, restoreDefault, appliedLive),
        );
      });
    } finally {
      this.modelWrites.delete(session);
      done.resolve();
      this.maybeStartFollowUp(session);
    }
  }

  private updateTeamState(session: SessionRecord, enabled: boolean, entryId?: string): boolean {
    if (
      (session.config.team?.enabled ?? false) === enabled &&
      (!enabled || session.teamEntryId === entryId)
    )
      return false;
    session.teamEntryId = enabled ? entryId : undefined;
    session.config.team = { enabled, version: createUuid() };
    return true;
  }

  private async submitTeamCommand(
    envelope: CommandEnvelope,
    session: SessionRecord,
    payload: TextSubmission,
    task: string,
    writer: TuiWrite | undefined,
    remember: (decision: CommandAck) => CommandAck,
  ): Promise<CommandAck> {
    const reject = (code: string, message: string) =>
      remember(this.reject(envelope, session, code, message));
    const staleMessage = "团队模式已变化，请核对后重新发送。";
    const team = session.config.team;
    const connection = this.standalone?.connection?.();
    const cwd = session.chatDirectory;
    if (!connection || !cwd) return remember(this.rejectUnsupported(envelope, session));
    if (team?.version !== payload.teamVersion) return reject("proto.staleRevision", staleMessage);
    const pending = this.teamExits.get(connection);
    this.teamExits.delete(connection);
    const actor = this.actorKey();
    if (
      payload.teamExitToken &&
      (!team?.enabled ||
        task ||
        pending?.session !== session ||
        pending.actor !== actor ||
        pending.version !== team.version ||
        pending.token !== payload.teamExitToken)
    )
      return reject("proto.staleRevision", staleMessage);
    if (team?.enabled && task)
      return reject("fault.command.invalidArguments", "团队模式已开启，请直接发送任务正文。");
    if (session.activeTurn && (task || session.activeTurn.controller.signal.aborted))
      return reject("guard.session.busy", "请等待当前回合结束后再启动团队任务。");
    if (
      payload.expectedForegroundExecutionId &&
      payload.expectedForegroundExecutionId !== session.activeTurn?.work.foregroundExecutionId
    )
      return reject("guard.chat.executionChanged", "当前执行已结束或变化，草稿已保留。");

    // SDK 会独立提交日志。进程在切换和回执之间退出时，旧请求只能核对，不能再次反转模式。
    remember({
      commandId: envelope.commandId,
      status: "failed",
      reasonCode: COMMAND_QUERY_UNAVAILABLE_REASON,
      message: "暂时无法确认团队模式，请重新读取会话。",
      revisionAtDecision: session.revision,
    });
    const { sessionId } = session;
    let enabled = team?.enabled ?? false;
    let entryId = session.teamEntryId;
    let result: OmpTeamResult;
    try {
      if (writer) writer.taken = true;
      result = await this.production.engine.toggleTeam(
        {
          key: JSON.stringify(["chat", sessionId, null]),
          scope: "chat",
          personalChat: true,
          expectedTeamEnabled: enabled,
          expectedTeamEntryId: entryId,
          prompt: "/team",
          cwd,
          signal: new AbortController().signal,
          writer: writer?.manager,
          selection: session.explicitModelSelection ? session.config.modelSelection : undefined,
          useChatDefaultModel: session.useChatDefaultModel,
          roleModels: session.config.roleModels,
          tuiSource: session.tuiSource,
          transcriptParent: { sessionId, turnId: envelope.commandId },
          isParentInUse: () => this.hasParentSubscription(sessionId),
          onSharedFile: (source) => {
            session.tuiSource = source;
          },
          onSharedStatus: (source, usage) => {
            if (session.tuiSource?.nativeId !== source.nativeId) return;
            session.tuiSource = { ...session.tuiSource, statusVersion: source.version };
            session.usage = usage;
          },
          onUsage: (usage) => {
            session.usage = usage;
          },
          onTeamState: (value, id) => {
            enabled = value;
            entryId = id;
          },
          onChatWorkChanged: () => this.publishChatTurn(session),
        },
        Boolean(payload.teamExitToken),
      );
      enabled = result.enabled;
    } catch (error) {
      ompLog.warn(undefined, "OMP team toggle failed", {
        operation: "toggle-team",
        stage: "apply-native-mode",
        sessionId: diagnosticOperationId(sessionId),
        commandId: diagnosticOperationId(envelope.commandId),
        turnId: diagnosticOperationId(session.activeTurn?.work.foregroundExecutionId),
        error:
          error instanceof TuiChatConflict
            ? { kind: "TuiChatConflict", reason: "native-team-conflict" }
            : diagnosticError(error),
      });
      if (this.updateTeamState(session, enabled, entryId))
        this.patchState(session, { config: session.config, usage: session.usage });
      return reject(
        "fault.command.teamUnavailable",
        error instanceof TuiChatConflict ||
          (error instanceof Error && "publicMessage" in error && error.publicMessage === true)
          ? error.message
          : "当前会话无法切换团队模式，请重新读取后重试。",
      );
    }
    return this.storage.transaction(() => {
      this.storage.checkpoint(session);
      if (this.updateTeamState(session, enabled, result.entryId))
        this.patchState(session, { config: session.config, usage: session.usage });
      if (result.needsConfirmation && team?.enabled && enabled) {
        // SDK 首次询问已经安全取消，不跨网络持有写锁。确认时重新核对连接、版本和 SDK 实例。
        const token = createUuid();
        this.teamExits.set(connection, { session, version: team.version, actor, token });
        return remember(
          this.ackAccepted(envelope, {
            type: "localCommand",
            name: "team",
            teamExitToken: token,
            output: "退出会停止运行中的子代理并取消排队工作。",
          }),
        );
      }
      if (enabled === (team?.enabled ?? false)) {
        ompLog.warn(undefined, "OMP team toggle failed", {
          operation: "toggle-team",
          stage: "verify-native-mode",
          sessionId: diagnosticOperationId(sessionId),
          commandId: diagnosticOperationId(envelope.commandId),
          turnId: diagnosticOperationId(session.activeTurn?.work.foregroundExecutionId),
          error: { kind: "Error", reason: "team-state-unchanged" },
        });
        return reject(
          "fault.command.teamUnavailable",
          result.output || "当前会话无法切换团队模式。",
        );
      }
      if (task)
        this.startSubmittedTurn(session, {
          ...this.makeInput(envelope, { text: task }),
          teamTask: true,
        });
      const input = task
        ? { delivery: "startNow" as const, inputId: `input_${createUuid()}` }
        : undefined;
      if (envelope.type === "createSession")
        return remember(
          this.ackAccepted(envelope, {
            type: "createSession",
            sessionId,
            workspace: session.workspaceRef,
            ...(input && { input }),
          }),
        );
      return remember(
        this.ackAccepted(
          envelope,
          input
            ? { type: "inputAccepted", ...input }
            : {
                type: "localCommand",
                name: "team",
                output: enabled ? "团队模式已开启。" : "团队模式已退出。",
              },
        ),
      );
    });
  }

  async sendConversationCommandV4(
    params: P<IZCodeAgentService["sendConversationCommandV4"]>,
  ): Promise<CommandAck> {
    if (this.stopping) throw businessRule("服务正在停止，不能提交会话操作。");
    const parsed = commandEnvelopeSchema.safeParse(params.envelope);
    if (!parsed.success) {
      return {
        commandId: params.envelope.commandId,
        status: "rejected",
        reasonCode: "fault.command.invalidEnvelope",
        revisionAtDecision: 0,
      };
    }
    const discussion = this.discussionDirectory();
    const supported =
      (this.standalone ? CHAT_COMMANDS : AIREQ_COMMANDS).has(parsed.data.type) &&
      !(discussion && parsed.data.type === "deleteSession");
    const payloadSchema =
      parsed.data.type === "createSession"
        ? webCreateSessionPayloadSchema
        : commandPayloadSchemas[parsed.data.type];
    const payload = supported ? payloadSchema.safeParse(parsed.data.payload) : undefined;
    const envelope = payload?.success ? { ...parsed.data, payload: payload.data } : parsed.data;
    // 执行与查询使用同一可信 actor 和请求工作区。
    if (discussion)
      this.assertDiscussionWorkspace(discussion, params, envelope.type === "createSession");
    const requestWorkspace = discussion
      ? workspaceRefOf({ workspacePath: discussion })
      : { workspacePath: params.workspacePath, workspaceIdentity: params.workspaceIdentity };
    const actor = this.actorKey();
    const key = this.receiptKey(actor, requestWorkspace, envelope);
    const serialized = JSON.stringify(envelope);
    const digest = createHash("sha256").update(serialized).digest("hex");
    const replay = () => {
      const prior = this.commandResults.get(key);
      if (this.subagentDecisions.has(key)) throw businessRule("原生消息编号不能用于不同输入。");
      if (prior && prior.digest !== digest) throw new Error("原生消息编号不能用于不同输入。");
      return prior?.ack;
    };
    const prior = replay();
    if (prior) return this.teamDecisions.get(key) ?? prior;
    const remember = (decision: CommandAck) => this.rememberReceipt(key, digest, decision);
    let ack: CommandAck;
    if (!supported) {
      ack = this.rejectUnsupported(envelope, null);
    } else if (this.standalone && Buffer.byteLength(serialized) > CHAT_COMMAND_MAX_BYTES) {
      ack = this.reject(envelope, null, "fault.chat.inputTooLarge", "消息过长，请分段发送。");
    } else if (
      !payload?.success ||
      (envelope.type === "createSession") !== (envelope.sessionId === null) ||
      (COMMANDS_REQUIRING_BASE_REVISION.has(envelope.type) && envelope.baseRevision === undefined)
    ) {
      ack = this.reject(envelope, null, "fault.command.invalidEnvelope", "命令信封无效。");
    } else if (
      !this.allowsWebPayload(envelope) ||
      ((!this.standalone || discussion) &&
        envelope.type === "createSession" &&
        (envelope.payload as WebCreateSessionPayload).historyProjectSessionId !== undefined)
    ) {
      ack = this.rejectUnsupported(envelope, null);
    } else if (envelope.type === "deleteSession" && envelope.sessionId) {
      const sessionId = envelope.sessionId;
      const session = this.ensureSession({
        sessionId,
        workspace: requestWorkspace,
        allowSeed: false,
      });
      if (
        !session.chatDirectory ||
        session.activeTurn ||
        this.modelWrites.has(session) ||
        this.admittingChatInputs.has(session) ||
        this.openingTuiChats.has(sessionId)
      )
        return remember(this.reject(envelope, session, "guard.session.busy", "会话正在使用中。"));
      if (session.revision !== envelope.baseRevision)
        return remember(
          this.reject(envelope, session, "proto.staleRevision", "会话已变化，请重新确认删除。"),
        );
      this.deletingChats.add(sessionId);
      try {
        await this.production.engine.deleteChat(
          sessionId,
          session.chatDirectory,
          session.tuiSource,
        );
        // 删除期间拒绝该会话的新上传；按会话清理所有上传者的副本，而非仅投影引用。
        const attachments: string[] = [];
        const uploads: string[] = [];
        for (const [ref, attachment] of this.attachments)
          if (attachment.sessionId === sessionId) attachments.push(ref);
        for (const [key, upload] of this.uploads)
          if (upload.sessionId === sessionId) uploads.push(key);
        return this.storage.transaction(() => {
          this.storage.deleteSession(sessionId, attachments, uploads);
          const accepted = remember(this.ackAccepted(envelope));
          this.storage.afterCommit(() => {
            for (const ref of attachments) this.attachments.delete(ref);
            for (const key of uploads) this.uploads.delete(key);
            this.runtime.sessions.delete(sessionId);
            this.tuiChatIndex.delete(sessionId);
            this.invalidateRecentChatSessions(session);
          });
          return accepted;
        });
      } catch (error) {
        return remember(
          this.reject(
            envelope,
            session,
            "guard.session.busy",
            error instanceof TuiChatConflict ? error.message : "无法删除会话，请刷新后核对。",
          ),
        );
      } finally {
        this.deletingChats.delete(sessionId);
      }
    } else {
      const directory =
        this.standalone && envelope.type === "createSession"
          ? await this.resolveNewChatDirectory(
              this.standalone,
              requestWorkspace,
              (envelope.payload as WebCreateSessionPayload).historyProjectSessionId,
            )
          : undefined;
      let directorySkills: SkillSummary[] | undefined;
      if (directory) {
        try {
          directorySkills = await this.production.engine.skills(directory);
          const { config } = envelope.payload as WebCreateSessionPayload;
          if (
            config?.roleModels &&
            !(await this.production.engine.models.supportsRoleModels(config.roleModels, directory))
          )
            return replay() ?? remember(this.rejectUnsupported(envelope, null));
        } catch (error) {
          if (!(error instanceof SkillCatalogueUnavailable)) throw error;
          // 技能目录失败发生在首发接纳之前；明确拒绝并保留草稿，不进入未知回执恢复。
          return replay() ?? remember(this.reject(envelope, null, error.code, error.message));
        }
      }
      if (envelope.type === "switchModelConfig" || envelope.type === "switchRoleModels")
        return this.applyModelCommand(envelope, requestWorkspace, replay, remember);
      let discussionSkills: readonly SkillSummary[] | undefined;
      if (
        this.business &&
        envelope.sessionId &&
        envelope.type === "sendText" &&
        this.runtime.sessions.has(envelope.sessionId) &&
        (envelope.payload as TextSubmission).text.trimStart().startsWith("/skill:")
      ) {
        const session = this.ensureSession({
          sessionId: envelope.sessionId,
          workspace: requestWorkspace,
          allowSeed: false,
        });
        discussionSkills = await this.readDiscussionCommandSkills(session.sessionId);
      }
      if (envelope.sessionId && !directory) {
        const title =
          envelope.type === "renameSession"
            ? (envelope.payload as CommandPayloadMap["renameSession"]).title
            : envelope.type === "sendText" &&
                !(envelope.payload as TextSubmission).attachments?.length
              ? /^\/rename\s+([^\r\n]+)$/
                  .exec((envelope.payload as TextSubmission).text.trim())?.[1]
                  ?.trim()
              : undefined;
        if (title) {
          const session = this.ensureSession({
            sessionId: envelope.sessionId,
            workspace: requestWorkspace,
          });
          const pending = this.renames.get(key);
          if (pending && pending.digest !== digest)
            throw businessRule("原生消息编号不能用于不同输入。");
          // /rename 也属于本轮输入。必须先核对停止状态和执行标识，再写原生日志；
          // 同一命令的并发重试复用第一次的裁决，不能写完标题后再按下一轮状态拒绝。
          if (!pending) {
            if (discussion && session.activeTurn)
              return remember(
                this.reject(envelope, session, "guard.session.busy", "会话正在运行，草稿已保留。"),
              );
            if (envelope.type === "sendText") {
              const rejection = this.textExecutionRejection(session, envelope);
              if (rejection) return remember(rejection);
            }
            this.business?.assertNativeWritable(session.sessionId);
          }
          const rename = pending ?? {
            digest,
            sessionId: session.sessionId,
            source: session.tuiSource,
            result: this.production.engine.rename(
              JSON.stringify([this.standalone ? "chat" : "aireq", session.sessionId, null]),
              title,
              session.tuiSource && session.chatDirectory
                ? {
                    source: session.tuiSource,
                    directory: session.chatDirectory,
                    sessionId: session.sessionId,
                  }
                : undefined,
              discussion !== undefined,
            ),
          };
          this.renames.set(key, rename);
          try {
            const after = await rename.result;
            const completed = replay();
            if (completed) return completed;
            if (this.runtime.sessions.get(session.sessionId) !== session)
              throw this.sessionUnavailable();
            return this.storage.transaction(() => {
              this.storage.checkpoint(session);
              if (after && session.tuiSource === rename.source) session.tuiSource = after;
              this.renameSession(session, title);
              return remember(
                envelope.type === "sendText"
                  ? this.ackAccepted(envelope, {
                      type: "localCommand",
                      name: "rename",
                      output: `会话已重命名为「${title}」。`,
                    })
                  : this.ackAccepted(envelope),
              );
            });
          } catch (error) {
            if (error instanceof TuiChatConflict)
              return (
                replay() ??
                remember(this.reject(envelope, session, "guard.session.busy", error.message))
              );
            throw error;
          } finally {
            if (this.renames.get(key) === rename) this.renames.delete(key);
          }
        }
      }
      let writer: TuiWrite | undefined;
      let releaseAdmission: (() => void) | undefined;
      try {
        if (envelope.sessionId && envelope.type === "sendText") {
          if (this.standalone && !this.runtime.sessions.has(envelope.sessionId))
            await this.openTuiChat(
              { ...requestWorkspace, sessionId: envelope.sessionId },
              envelope.commandId,
            );
          const session = this.runtime.sessions.get(envelope.sessionId);
          if (session) {
            for (;;) {
              const pending =
                this.admittingChatInputs.get(session) ?? this.modelWrites.get(session);
              if (!pending) break;
              await pending;
            }
            const prior = replay();
            if (prior) return prior;
            if (
              this.ensureSession({ sessionId: envelope.sessionId, workspace: requestWorkspace }) !==
              session
            )
              throw this.sessionUnavailable();
            const done = Promise.withResolvers<void>();
            this.admittingChatInputs.set(session, done.promise);
            releaseAdmission = () => {
              this.admittingChatInputs.delete(session);
              done.resolve();
            };
          }
          writer = await this.prepareTuiWrite(envelope.sessionId, requestWorkspace, envelope);
        }
        const concurrent = replay();
        if (concurrent) return this.teamDecisions.get(key) ?? concurrent;
        const submission =
          envelope.type === "sendText"
            ? (envelope.payload as TextSubmission)
            : envelope.type === "createSession"
              ? (envelope.payload as WebCreateSessionPayload).firstInput
              : undefined;
        const team =
          this.standalone && !discussion && submission
            ? TEAM_INPUT.exec(submission.text.trim())
            : null;
        if (team && submission) {
          if (submission.attachments?.length)
            return remember(
              this.reject(
                envelope,
                null,
                "fault.command.invalidAttachment",
                "团队命令不支持附件，请先开启团队模式再发送附件。",
              ),
            );
          let session: SessionRecord;
          if (envelope.sessionId) {
            session = this.ensureSession({
              sessionId: envelope.sessionId,
              workspace: requestWorkspace,
            });
          } else {
            const created = this.createSessionInternal(
              {
                ...envelope,
                workspace: { ...requestWorkspace, workspaceKey: workspaceKeyOf(requestWorkspace) },
              },
              directory,
              directorySkills,
              true,
            );
            if (created.result?.type !== "createSession") return remember(created);
            session = this.runtime.sessions.get(created.result.sessionId)!;
            const done = Promise.withResolvers<void>();
            this.admittingChatInputs.set(session, done.promise);
            releaseAdmission = () => {
              this.admittingChatInputs.delete(session);
              done.resolve();
            };
          }
          const decision = this.submitTeamCommand(
            envelope,
            session,
            submission,
            team[1] ?? "",
            writer,
            remember,
          );
          this.teamDecisions.set(key, decision);
          try {
            return await decision;
          } finally {
            this.teamDecisions.delete(key);
          }
        }
        const refreshDefault = this.production.team?.refreshModelDefault;
        const outboundText = submission?.text.trimStart();
        if (
          this.business && refreshDefault && submission &&
          (outboundText ? (!outboundText.startsWith("/") || outboundText.startsWith("/skill:"))
            : submission.attachments?.length)
        ) {
          const bindingId =
            envelope.sessionId ?? (envelope.payload as WebCreateSessionPayload).sessionId;
          if (bindingId && !this.business.getNativeBinding(bindingId)) {
            await refreshDefault();
            const duplicate = replay();
            if (duplicate) return duplicate;
          }
        }
        if (this.stopping) throw businessRule("服务正在停止，不能提交会话操作。");
        const decide = () => {
          const existing = envelope.sessionId && this.runtime.sessions.get(envelope.sessionId);
          if (existing) this.storage.checkpoint(existing);
          return remember(
            this.handleEnvelope(
              {
                ...envelope,
                workspace: { ...requestWorkspace, workspaceKey: workspaceKeyOf(requestWorkspace) },
              },
              directory,
              directorySkills,
              writer,
              discussionSkills,
            ),
          );
        };
        return this.storage.transaction(decide);
      } catch (error) {
        if (!(error instanceof TuiChatConflict)) throw error;
        const session = envelope.sessionId
          ? this.runtime.sessions.get(envelope.sessionId)
          : undefined;
        return (
          replay() ??
          remember(this.reject(envelope, session ?? null, "guard.session.busy", error.message))
        );
      } finally {
        try {
          if (writer && !writer.taken) await writer.manager.close();
        } finally {
          releaseAdmission?.();
        }
      }
    }
    return remember(ack);
  }

  private rememberReceipt(key: string, digest: string, ack: CommandAck): CommandAck {
    const value = { digest, ack };
    this.storage.saveReceipt(key, value);
    this.storage.afterCommit(() => this.commandResults.set(key, value));
    return ack;
  }

  private receiptKey(
    actor: string,
    workspace: { workspacePath: string; workspaceIdentity?: string },
    key: { sessionId: string | null; commandId: string },
  ): string {
    return JSON.stringify([
      actor,
      workspace.workspacePath,
      workspaceKeyOf(workspace),
      key.sessionId,
      key.commandId,
    ]);
  }

  async queryConversationCommandsV4(
    params: P<WebAIReqAgent["queryConversationCommandsV4"]>,
  ): Promise<WebCommandsQueryResult> {
    const { commands } = commandsQueryParamsSchema.parse({ commands: params.commands });
    const discussion = this.discussionDirectory();
    if (discussion) this.assertDiscussionWorkspace(discussion, params, true);
    const workspace = discussion ? workspaceRefOf({ workspacePath: discussion }) : params;
    const actor = this.actorKey();
    return {
      results: commands.map((key) => {
        if (discussion && key.sessionId) {
          if (params.workspacePath !== discussion) return { key, result: "unknown" };
          try {
            this.ensureSession({ sessionId: key.sessionId, workspace, allowSeed: false });
          } catch (error) {
            if (isBusinessRule(error)) return { key, result: "unknown" };
            throw error;
          }
        }
        const source = key.sessionId && this.runtime.sessions.get(key.sessionId)?.tuiSource;
        if (source && !this.standalone?.tuiHistory?.owns(source)) return { key, result: "unknown" };
        const prior = this.commandResults.get(this.receiptKey(actor, workspace, key));
        if (!prior || prior.ack.reasonCode === COMMAND_QUERY_UNAVAILABLE_REASON)
          return { key, result: "unknown" };
        if (prior.digest.startsWith(SUBAGENT_RECEIPT_PREFIX)) {
          if (!key.sessionId) return { key, result: "unknown" };
          try {
            this.ensureSession({ sessionId: key.sessionId, workspace, allowSeed: false });
            this.business?.getNativeBinding(key.sessionId);
          } catch (error) {
            if (isBusinessRule(error)) return { key, result: "unknown" };
            throw error;
          }
        }
        return { key, result: projectWebCommandAck(prior.ack) };
      }),
    };
  }

  onDynamicConversationFrame(
    params: P<IZCodeAgentService["onDynamicConversationFrame"]>,
  ): ReturnType<IZCodeAgentService["onDynamicConversationFrame"]> {
    const discussion = this.discussionDirectory();
    if (discussion) this.assertDiscussionWorkspace(discussion, params, true);
    if (this.standalone?.discussionDirectory) {
      const actor = this.actorKey();
      return (listener) =>
        this.conversationFrameEmitter.event((frame) => {
          const sub = this.conversationSubs.get(frame.subscriptionId);
          if (sub && sub.discussionDirectory === discussion && sub.actor === actor) listener(frame);
        });
    }
    return this.conversationFrameEmitter.event as unknown as ReturnType<
      IZCodeAgentService["onDynamicConversationFrame"]
    >;
  }

  // ── 附件 ──

  async attachmentBeginV4(params: P<WebAIReqAgent["attachmentBeginV4"]>) {
    const actor = this.actorKey();
    // 未知会话不能取得上传归属；合法业务 provisional 仍走现有会话 owner。
    const session = this.ensureSession({ sessionId: params.sessionId, workspace: params });
    if (
      typeof params.uploadId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(params.uploadId) ||
      !params.fileName ||
      params.fileName.length > 255 ||
      params.fileName.includes("\0") ||
      params.fileName.includes("\r") ||
      params.fileName.includes("\n") ||
      !/^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/.test(params.mime) ||
      !Number.isSafeInteger(params.totalBytes) ||
      params.totalBytes < 0 ||
      params.totalBytes > PROTOCOL_V4_LIMITS.attachmentMaxBytes ||
      !Number.isSafeInteger(params.totalChunks) ||
      params.totalChunks < 0 ||
      params.totalChunks > PROTOCOL_V4_LIMITS.attachmentUploadMaxChunks ||
      (params.totalBytes === 0) !== (params.totalChunks === 0) ||
      !/^sha256:[a-f0-9]{64}$/.test(params.checksum)
    )
      throw new Error("附件元数据无效。");
    const key = `${actor}:${params.uploadId}`;
    const existing = this.uploads.get(key);
    if (
      existing &&
      (existing.sessionId !== params.sessionId ||
        existing.workspaceKey !== session.workspaceKey ||
        existing.checksum !== params.checksum ||
        existing.fileName !== params.fileName ||
        existing.totalBytes !== params.totalBytes ||
        existing.totalChunks !== params.totalChunks ||
        existing.mime !== params.mime)
    )
      attachmentInconsistent(
        "begin",
        params,
        "upload-metadata-conflict",
        "上传编号已用于其他文件。",
      );
    const upload = existing ?? {
      actor,
      workspaceKey: session.workspaceKey,
      sessionId: params.sessionId,
      fileName: params.fileName,
      mime: params.mime,
      totalBytes: params.totalBytes,
      totalChunks: params.totalChunks,
      checksum: params.checksum,
      chunks: [],
    };
    if (!existing) {
      try {
        this.storage.saveUpload(key, upload);
      } catch (error) {
        attachmentDiagnostic("begin", "persist-upload", params, diagnosticError(error));
        throw error;
      }
    }
    this.uploads.set(key, upload);
    return upload.ref
      ? {
          state: "committed" as const,
          ref: upload.ref,
        }
      : {
          state: "staging" as const,
          nextChunkIndex: upload.chunks.length,
        };
  }
  private attachmentUpload(params: P<WebAIReqAgent["attachmentCommitV4"]>) {
    const actor = this.actorKey();
    this.ensureSession({ sessionId: params.sessionId, workspace: params });
    const upload = this.uploads.get(`${actor}:${params.uploadId}`);
    if (!upload || upload.sessionId !== params.sessionId)
      throw new Error("附件上传不存在或归属不符。");
    return upload;
  }
  async attachmentChunkV4(params: P<WebAIReqAgent["attachmentChunkV4"]>) {
    const upload = this.attachmentUpload(params);
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(params.dataBase64))
      throw new Error("附件块不是有效 base64。");
    const chunk = Buffer.from(params.dataBase64, "base64");
    if (
      chunk.length > PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes ||
      !Number.isSafeInteger(params.chunkIndex) ||
      params.chunkIndex < 0 ||
      params.chunkIndex >= upload.totalChunks
    )
      throw new Error("附件块无效或过大。");
    if (params.chunkIndex < upload.chunks.length) {
      if (!upload.chunks[params.chunkIndex]!.equals(chunk))
        attachmentInconsistent("chunk", params, "chunk-replay-mismatch", "已接纳块不能改写。");
    } else {
      if (
        params.chunkIndex !== upload.chunks.length ||
        upload.ref ||
        upload.chunks.reduce((total, item) => total + item.length, 0) + chunk.length >
          upload.totalBytes
      )
        attachmentInconsistent(
          "chunk",
          params,
          "chunk-order-or-size-mismatch",
          "附件块顺序或大小不符。",
        );
      try {
        this.storage.saveChunk(`${upload.actor}:${params.uploadId}`, params.chunkIndex, chunk);
      } catch (error) {
        attachmentDiagnostic("chunk", "persist-chunk", params, diagnosticError(error));
        throw error;
      }
      upload.chunks.push(chunk);
    }
    return { nextChunkIndex: upload.chunks.length };
  }
  async attachmentCommitV4(params: P<WebAIReqAgent["attachmentCommitV4"]>) {
    const upload = this.attachmentUpload(params);
    if (upload.ref) return { ref: upload.ref };
    if (upload.chunks.length !== upload.totalChunks)
      attachmentInconsistent("commit", params, "incomplete-upload", "附件块尚未上传完整。");
    const bytes = Buffer.concat(upload.chunks);
    if (bytes.length !== upload.totalBytes)
      attachmentInconsistent(
        "commit",
        params,
        "attachment-size-mismatch",
        "附件大小或 SHA-256 校验失败。",
      );
    if (`sha256:${createHash("sha256").update(bytes).digest("hex")}` !== upload.checksum)
      attachmentInconsistent(
        "commit",
        params,
        "attachment-checksum-mismatch",
        "附件大小或 SHA-256 校验失败。",
      );
    const ref = `att_${createUuid()}`;
    const value = {
      actor: upload.actor,
      sessionId: upload.sessionId,
      workspaceKey: upload.workspaceKey,
      bytes,
      mime: upload.mime,
      fileName: upload.fileName,
    };
    let stage = "begin-commit-transaction";
    try {
      this.storage.transaction(() => {
        stage = "persist-attachment";
        this.storage.saveAttachment(ref, value);
        stage = "persist-upload-receipt";
        this.storage.saveUpload(`${upload.actor}:${params.uploadId}`, { ...upload, ref });
        stage = "commit-upload";
      });
    } catch (error) {
      attachmentDiagnostic("commit", stage, params, diagnosticError(error));
      throw error;
    }
    this.attachments.set(ref, value);
    upload.ref = ref;
    return { ref };
  }
  async attachmentAbortV4(params: P<WebAIReqAgent["attachmentAbortV4"]>): Promise<void> {
    const discussion = this.discussionDirectory();
    if (discussion) this.assertDiscussionWorkspace(discussion, params);
    const key = `${this.actorKey()}:${params.uploadId}`;
    const value = this.uploads.get(key);
    // 原连接回执丢失时允许重试；已删除的上传不需要重建会话。
    if (!value) return;
    if (value.sessionId !== params.sessionId) throw new Error("上传归属不符。");
    const session = this.ensureSession({
      sessionId: params.sessionId,
      workspace: params,
      allowSeed: false,
    });
    const ref = value.ref;
    // 同一会话中已接纳或退回草稿的引用继续持有真实字节，只释放上传句柄。
    const unusedRef =
      ref &&
      !this.attachments.get(ref)?.returnedToDraft &&
      !session.queuedInputs.some(({ item }) =>
        item.attachments.some((attachment) => attachment.ref === ref),
      ) &&
      !session.rows.some(
        (row) =>
          row.kind === "userInput" && row.attachments?.some((attachment) => attachment.ref === ref),
      )
        ? ref
        : undefined;
    this.storage.transaction(() => {
      this.storage.remove("upload", key);
      if (unusedRef) this.storage.remove("attachment", unusedRef);
      this.storage.afterCommit(() => {
        if (unusedRef) this.attachments.delete(unusedRef);
        this.uploads.delete(key);
      });
    });
  }
  private attachmentFor(params: {
    sessionId: string;
    ref: string;
    target?: { rowId: number; entityId: string };
    attachmentIndex?: number;
    workspacePath: string;
    workspaceIdentity?: string;
  }) {
    // 历史附件不能补建会话，也不能让其他目录借错误差异探测附件。
    const session = this.ensureSession({
      sessionId: params.sessionId,
      workspace: params,
      allowSeed: false,
    });
    const value = this.attachments.get(params.ref);
    if (!value) throw new Error("附件不存在。");
    const own = value.actor === this.actorKey();
    if (value.sessionId !== session.sessionId || value.workspaceKey !== session.workspaceKey)
      throw new Error("附件不属于当前会话投影。");
    const adopted = session.rows.some(
      (row) =>
        row.kind === "userInput" &&
        (!this.standalone ||
          (value.nativeChatMessage &&
            (!session.tuiSource ||
              session.tuiSource.nativeId === value.nativeChatMessage.nativeId) &&
            row.sourceCommandId === value.nativeChatMessage.commandId)) &&
        (!params.target ||
          (row.rowId === params.target.rowId && row.entityId === params.target.entityId)) &&
        (params.attachmentIndex === undefined
          ? row.attachments?.some((item) => item.ref === params.ref)
          : row.attachments?.[params.attachmentIndex]?.ref === params.ref),
    );
    if (this.standalone) {
      // /chat 会话可共享历史，但不把上传者的私有草稿或其它文件种类变成可读资料。
      if (!adopted || !value.nativeChatMessage || !isMarkdownAttachment(value))
        throw new Error("附件不属于当前会话的 Markdown 历史。");
      return value;
    }
    // 旧校验把上传 actor 当成永久读者；跨 actor 只共享已发布会话中真实采用的行附件。
    if (!own) {
      if (!adopted || !this.business?.isPublishedNativeSession(session.sessionId))
        throw new Error("附件不属于当前会话投影。");
      return value;
    }
    // 已接纳但尚未生成行的输入同样拥有附件；不能依赖已释放的上传暂存。
    const queued =
      !params.target &&
      session.queuedInputs.some(({ item }) =>
        item.attachments.some((attachment) => attachment.ref === params.ref),
      );
    const draft =
      !params.target &&
      [...this.uploads.values()].some(
        (upload) =>
          upload.sessionId === params.sessionId &&
          upload.ref === params.ref &&
          upload.actor === this.actorKey(),
      );
    if (!adopted && !queued && !draft && !(value.returnedToDraft && !params.target))
      throw new Error("附件不属于当前会话投影。");
    return value;
  }
  async attachmentReadV4(params: P<WebAIReqAgent["attachmentReadV4"]>) {
    const value = this.attachmentFor(params);
    if (
      !Number.isSafeInteger(params.offset) ||
      params.offset < 0 ||
      !Number.isSafeInteger(params.limit) ||
      params.limit < 1 ||
      params.limit > 512 * 1024
    )
      throw new Error("附件读取范围无效。");
    const bytes = value.bytes.subarray(params.offset, params.offset + params.limit);
    return {
      dataBase64: bytes.toString("base64"),
      mediaType: value.mime,
      totalBytes: value.bytes.length,
    };
  }

  // ── 当前产品保留的 Skill 与命令目录 ──

  private readEnabledSkills(workspacePath: string): SkillSummary[] {
    if (this.standalone) return [];
    return (this.production.team?.readSkills(workspacePath) ?? [])
      .filter((skill) => skill.enabled && skill.body.trim().length > 0);
  }

  private skillReferences(
    skills: readonly SkillSummary[],
  ): AR<IZCodeAgentService["getSkillReferenceCatalog"]>["skills"] {
    return skills.map(({ id, name, description, path, scope, pluginName }) => ({
      id,
      name,
      description,
      path,
      scope,
      ...(pluginName ? { pluginName } : {}),
    }));
  }

  async getSkillReferenceCatalog(
    params: P<WebAIReqAgent["getSkillReferenceCatalog"]>,
  ): Promise<AR<IZCodeAgentService["getSkillReferenceCatalog"]>> {
    conversationCatalogInputSchema.parse(params);
    if (params.sessionId === undefined)
      return {
        authority: "workspace",
        skills: this.skillReferences(await this.workspaceSkills(params)),
      };
    // 目录必须属于已驻留且可访问的会话；补建或回退 workspace 会让新技能进入旧对话。
    const session = this.ensureSession({
      sessionId: params.sessionId,
      workspace: params,
      allowSeed: false,
    });
    // 会话归属仍由业务 owner 校验，不能只核对 workspace。
    this.business?.getNativeBinding(session.sessionId);
    return { authority: "session", skills: this.skillReferences(session.skills) };
  }

  async getConversationCommandCatalog(
    params: P<WebAIReqAgent["getConversationCommandCatalog"]>,
  ): Promise<{ commands: ConversationCommandCatalogEntry[] }> {
    const inputSchema =
      this.standalone && params.sessionId === undefined
        ? chatDraftCommandCatalogInputSchema
        : conversationCatalogInputSchema;
    inputSchema.parse(params);
    if (params.sessionId !== undefined) {
      await this.openTuiChat({ ...params, sessionId: params.sessionId });
      const session = this.ensureSession({
        sessionId: params.sessionId,
        workspace: params,
        allowSeed: false,
      });
      this.business?.getNativeBinding(session.sessionId);
      let { skills } = session;
      if (
        this.standalone &&
        session.chatDirectory &&
        (skills.length || session.chatSkillsUnavailable)
      ) {
        const available = await this.discoverCommandSkills(session.chatDirectory);
        if (this.ensureSession({ sessionId: session.sessionId, workspace: params }) !== session)
          throw this.sessionUnavailable();
        if (available && session.chatSkillsUnavailable) {
          // 初次探测失败不等于首次目录为空；成功后才冻结这一份目录。
          delete session.chatSkillsUnavailable;
          session.skills = available;
          this.storage.saveSession(session, []);
          skills = available;
        } else if (available) {
          const names = new Set(available.map(({ name }) => name));
          skills = session.skills.filter(({ name }) => names.has(name));
        } else {
          skills = [];
        }
      }
      if (this.business) {
        const nativeSkills = await this.readDiscussionCommandSkills(session.sessionId);
        if (!this.business.captureNativeReadPermission(session.sessionId)())
          throw this.sessionUnavailable();
        // 保留已发布技能的冻结快照；同名候选优先匹配实际 OMP 会话。
        skills = [...nativeSkills, ...skills];
      }
      const commands: ConversationCommandCatalogEntry[] = [...BUILTIN_COMMANDS];
      if (this.standalone && !this.discussionDirectory()) commands.push(TEAM_COMMAND);
      return { commands: commands.concat(this.skillCommands(skills)) };
    }
    // 历史项目的根外草稿与首发共用目录验证；普通路径不能借读取目录绕过限制。
    try {
      const skills = await this.workspaceSkills(params, params.historyProjectSessionId);
      const commands = this.skillCommands(skills);
      if (this.standalone && !this.discussionDirectory()) commands.unshift(TEAM_COMMAND);
      return { commands };
    } catch (error) {
      if (!(error instanceof SkillCatalogueUnavailable)) throw error;
      return { commands: this.standalone && !this.discussionDirectory() ? [TEAM_COMMAND] : [] };
    }
  }

  private async readDiscussionCommandSkills(sessionId: string): Promise<SkillSummary[]> {
    const directory = this.business?.getDiscussionSkillDirectory(sessionId);
    if (!directory) return [];
    return (await this.discoverCommandSkills(directory)) ?? [];
  }

  private async discoverCommandSkills(directory: string): Promise<SkillSummary[] | undefined> {
    try {
      return await this.production.engine.skills(directory);
    } catch (error) {
      if (!(error instanceof SkillCatalogueUnavailable)) throw error;
      // 技能探测失败不应阻止打开原生日志或使用无需 OMP 回合的内置命令。
      ompLog.warn(undefined, "OMP skill discovery unavailable", {
        operation: "discover-command-skills",
        stage: "read-skill-catalogue",
        error: diagnosticError(error),
      });
      return undefined;
    }
  }

  private async workspaceSkills(
    workspace: WorkspaceRef,
    historyProjectSessionId?: string,
  ): Promise<SkillSummary[]> {
    if (this.standalone) {
      const directory = await this.resolveNewChatDirectory(
        this.standalone,
        workspace,
        historyProjectSessionId,
      );
      return this.production.engine.skills(directory);
    }
    return this.readEnabledSkills(workspace.workspacePath);
  }

  private skillCommands(skills: readonly SkillSummary[]): ConversationCommandCatalogEntry[] {
    const byName = new Map<string, ConversationCommandCatalogEntry>();
    for (const { name, description } of skills) {
      const command = `skill:${name}`;
      if (!byName.has(command))
        byName.set(command, { name: command, description, source: "skill" });
    }
    return [...byName.values()];
  }
}

function conversationRowsPage(
  rows: readonly WireConversationRow[],
  beforeRowId: number | undefined,
  limit: number,
  byteLimit?: number,
) {
  let end = rows.length;
  if (beforeRowId !== undefined) {
    let low = 0;
    while (low < end) {
      const middle = low + Math.floor((end - low) / 2);
      if (rows[middle]!.rowId < beforeRowId) low = middle + 1;
      else end = middle;
    }
  }
  let start = Math.max(0, end - Math.ceil(limit));
  if (byteLimit !== undefined) {
    let bytes = 0;
    let cursor = end;
    while (cursor > start) {
      bytes += jsonByteLength(rows[cursor - 1]!) + 1;
      if (bytes > byteLimit) break;
      cursor -= 1;
    }
    start = cursor;
  }
  return { rows: rows.slice(start, end), hasMore: start > 0 };
}

function jsonByteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

function fitSnapshotTail(frame: ConversationTopicFrame): ConversationTopicFrame {
  if (frame.payload.kind !== "snapshot") return frame;
  const { snapshot } = frame.payload;
  const { rows } = snapshot;
  if (rows.window.length === 0) return frame;
  const emptyTail: typeof rows = { ...rows, window: [] };
  const emptyFrame: ConversationTopicFrame = {
    ...frame,
    payload: { kind: "snapshot", snapshot: { ...snapshot, rows: emptyTail } },
  };
  // 保留可分页的权威总量与首行；仅缩小从末行连续向前的快照窗口。
  let bytes = jsonByteLength(emptyFrame);
  let start = rows.window.length;
  while (start > 0) {
    const separator = start === rows.window.length ? 0 : 1;
    const nextBytes = jsonByteLength(rows.window[start - 1]!) + separator;
    if (bytes + nextBytes > PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes) break;
    bytes += nextBytes;
    start -= 1;
  }
  if (start === 0) return frame;
  emptyTail.window = rows.window.slice(start);
  return emptyFrame;
}

function chatHistoryTitle(
  source: { title: string; customTitle: boolean },
  rows: readonly WireConversationRow[],
): string {
  // SDK 首条提示含序列化的附件正文；有原始提交时只用用户输入，原生改名仍优先。
  if (source.customTitle) return source.title;
  const first = rows.find((row) => row.kind === "userInput");
  return first?.attachments?.length
    ? textToTitle(first.text || first.attachments[0]!.fileName)
    : source.title;
}

function textToTitle(text: string): string {
  const firstLine = text.trim().slice(0, 24).split("\n", 1)[0];
  return firstLine || "新任务";
}
