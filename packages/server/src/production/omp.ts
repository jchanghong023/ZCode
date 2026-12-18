import { modelUnavailable, SkillCatalogueUnavailable } from "./omp-errors.js";
import { mkdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { createServiceLogger } from "@zcode/services/logger";

import type { OmpTurn, OmpTeamResult } from "./omp-turn.js";
import { redactTelemetryText, type SkillSummary } from "@zcode/shared";
import type { ModelSelection } from "@zcode/shared/model-selection";
import type { RoleModels, SessionUsageState } from "@zcode/shared/zcode-protocol-v4";
import type { ProductionStore } from "../aireq/contract.js";
import { applyOmpEffort, applyTemporaryModel } from "./omp-chat-model-levels.js";
import { OmpDocumentModeLease, resetDiscussionJournal } from "./omp-discussion-turn.js";
import {
  hasOmpBackgroundWork,
  OmpParentStream,
  type OmpSubagentEventBus,
} from "./omp-native-events.js";
import {
  OmpSubagents,
  sameJournal,
  type OmpJournal,
  type OmpSubagentInput,
  type OmpSubagentTarget,
} from "./omp-subagents.js";
import { ompPublishFileTool, PUBLISH_FILE_PROMPT } from "./omp-published-file.js";
import { OmpReviews } from "./omp-review-engine.js";
import type { OmpReviewRequest } from "./omp-review.js";
import { enterNativeDocumentMode } from "./omp-document-mode.js";
import { OmpChatRates, ompVibeWorkerRate } from "./omp-rates.js";
import type { OmpSessionCommands, OmpSessionManager, SdkModules, Session } from "./omp-sdk.js";
import {
  OmpInputDispatch,
  journalInputIdentity,
  ompSkillSummaries,
  webSkillInputId,
  type OmpInput,
} from "./omp-skill-command.js";
import { liveOmpMode, liveOmpTeamEnabled, projectOmpUsage, savedOmpTeam } from "./omp-usage.js";
import { OmpModels, type OmpModelConfig } from "./omp-models.js";
import {
  deleteChatJournal,
  renameSharedJournal,
  trackSharedProjection,
} from "./shared-chat-journal.js";
import {
  TuiChatHistory,
  TuiChatConflict,
  tuiChatFileVersion,
  type TuiChatSource,
} from "./tui-chat-history.js";

export {
  OmpSubagentUnavailable,
  type OmpJournal,
  type OmpSubagentTarget,
} from "./omp-subagents.js";

function transcriptParentKey(scope: OmpTurn["scope"], sessionId: string, turnId: string): string {
  return "omp-turn-journal:" + JSON.stringify([scope, sessionId, turnId]);
}

export type { OmpModelCatalogue } from "./omp-chat-model-levels.js";
interface ActiveSession {
  switching?: Promise<void>;
  session: Session;
  input: OmpInputDispatch;
  userMessages?: Map<object | string, NonNullable<OmpTurn["onUserMessageStored"]>>;
}
type TeamCommands = {
  commands: OmpSessionCommands;
  confirmExit?: () => boolean;
};

const logger = createServiceLogger("omp");

function logStartupError(
  scope: OmpTurn["scope"],
  stage: "startup" | "cleanup" | "team",
  cause: unknown,
): void {
  const error = cause instanceof Error ? (cause as NodeJS.ErrnoException) : undefined;
  logger.warn(undefined, "OMP session initialization failed", {
    scope,
    stage,
    kind: redactTelemetryText(error?.name),
    code: redactTelemetryText(error?.code),
    errno: typeof error?.errno === "number" ? error.errno : undefined,
    syscall: redactTelemetryText(error?.syscall),
    message: redactTelemetryText(error?.message ?? (typeof cause === "string" ? cause : undefined)),
  });
}

export class OmpEngine {
  readonly models: OmpModels;
  private live = new Map<string, ActiveSession>();
  private turns = new Map<string, Promise<unknown>>();
  private teamCommands = new WeakMap<Session, TeamCommands>();
  private readonly subagents: OmpSubagents;
  private readonly reviews: OmpReviews;

  constructor(
    private sdk: SdkModules,
    private store: ProductionStore,
  ) {
    this.subagents = new OmpSubagents(sdk, store);
    this.reviews = new OmpReviews(sdk, store, (key) => this.subagents.getOwner(key));
    this.models = new OmpModels(sdk);
  }
  tuiChatHistory(): TuiChatHistory {
    return new TuiChatHistory(this.sdk);
  }
  transcriptJournal(scope: OmpTurn["scope"], sessionId: string, turnId: string) {
    return this.store.get<OmpJournal>(transcriptParentKey(scope, sessionId, turnId));
  }
  async reviewSelection(cwd: string, slowOverride?: string): Promise<ModelSelection> {
    // 排队期间 SDK 项目或 profile 的模型及默认值可能已变化，不能复用此前的探测结果。
    return this.models.probe(cwd, (session) =>
      this.reviews.selection(session.settings, this.models.inspectCatalogue(cwd, session), slowOverride),
    );
  }
  runReview(request: OmpReviewRequest) {
    return this.reviews.run(request);
  }
  reviewChild(sessionId: string, turnId: string) {
    return this.reviews.child(sessionId, turnId);
  }
  readReviewChildTranscript(sessionId: string, turnId: string, agentId: string) {
    return this.reviews.transcript(sessionId, turnId, agentId);
  }

  readSubagentTranscript(target: OmpSubagentTarget) {
    return this.subagents.readSubagentTranscript(target);
  }

  scoutAssignment(sessionId: string, turnId: string, callId: string) {
    return this.subagents.scoutAssignment(sessionId, turnId, callId);
  }

  hasBackgroundWork(scope: OmpTurn["scope"], sessionId: string): boolean {
    return hasOmpBackgroundWork(
      this.subagents.getOwner(JSON.stringify([scope, sessionId, null])),
      this.sdk.AgentRegistry?.global(),
    );
  }

  subagentCapability(target: OmpSubagentTarget) {
    return this.subagents.subagentCapability(target);
  }

  sendSubagentText(target: OmpSubagentTarget, text: string, input: OmpSubagentInput) {
    return this.subagents.sendSubagentText(target, text, input);
  }

  ownsParentWriter(scope: OmpTurn["scope"], sessionId: string, source: TuiChatSource) {
    return this.subagents.ownsParentWriter(scope, sessionId, source);
  }

  releaseUnusedParent(scope: OmpTurn["scope"], sessionId: string) {
    return this.subagents.releaseUnusedParent(scope, sessionId);
  }

  resetDiscussionJournal(sessionId: string): (() => void) | undefined {
    const key = JSON.stringify(["aireq", sessionId, null]);
    if (this.turns.has(key)) return;
    const release = resetDiscussionJournal(this.store, this.subagents, key, (error) =>
      logStartupError("aireq", "cleanup", error),
    );
    // 评审可能在尚无普通消息时创建父日志，清空讨论时也须同事务解除其关联。
    if (release) this.reviews.unlinkParent(key);
    return release;
  }


  async skills(cwd: string): Promise<SkillSummary[]> {
    try {
      return await this.models.probe(cwd, (session) => {
        const skills = ompSkillSummaries(session);
        this.models.inspectCatalogue(cwd, session);
        return skills;
      });
    } catch (cause) {
      // 技能探测本身不要求模型已配置，不能将任意目录或 SDK 异常归为模型不可用。
      throw new SkillCatalogueUnavailable(cause);
    }
  }

  private async switchLiveSession(
    scope: OmpTurn["scope"],
    sessionId: string,
    apply: (session: Session) => Promise<void>,
  ): Promise<boolean> {
    const active = this.live.get(JSON.stringify([scope, sessionId, null]));
    if (!active) return false;
    active.switching = apply(active.session);
    try {
      await active.switching;
      return true;
    } finally {
      delete active.switching;
    }
  }

  switchLiveSessionModel(
    scope: OmpTurn["scope"],
    sessionId: string,
    config: OmpModelConfig,
    refreshDefaults: boolean,
  ): Promise<boolean> {
    return this.switchLiveSession(scope, sessionId, async (session) => {
      if (refreshDefaults || config.thought === "default")
        await session.settings.reloadFromDisk({ includeParents: true });
      await applyTemporaryModel(this.sdk, session, config);
    });
  }

  switchLiveSessionRoles(
    scope: OmpTurn["scope"],
    sessionId: string,
    roles: RoleModels,
  ): Promise<boolean> {
    return this.switchLiveSession(scope, sessionId, async (session) => {
      await session.settings.reloadFromDisk({ includeParents: true });
      this.sdk.replaceSessionRoles(session.settings, roles);
    });
  }

  async steer(
    key: string,
    input: OmpInput,
    onDelivered: () => void,
    onUserMessageStored?: OmpTurn["onUserMessageStored"],
  ): Promise<void> {
    const active = this.live.get(key);
    if (!active) throw new Error("OMP 会话尚未进入可引导状态。");
    await active.input.steer(
      input,
      () => this.live.get(key) === active,
      (message) => {
        onDelivered();
        const identity = message.role === "user" ? message : webSkillInputId(message.details);
        if (onUserMessageStored && identity)
          (active.userMessages ??= new Map()).set(identity, onUserMessageStored);
      },
    );
  }
  async deleteChat(sessionId: string, directory: string, source?: TuiChatSource) {
    // Web 回合可能已结束展示，但 SDK 仍在关闭写者、更新日志绑定。
    if (this.turns.has(JSON.stringify(["chat", sessionId, null])))
      throw new TuiChatConflict("会话仍有任务在运行。");
    await deleteChatJournal(this.sdk, this.store, this.subagents, sessionId, directory, source);
  }
  async rename(
    key: string,
    title: string,
    shared?: { source: TuiChatSource; directory: string; sessionId: string },
  ): Promise<TuiChatSource | undefined> {
    const active = this.live.get(key);
    if (active) {
      await active.session.setSessionName(title, "user");
      return;
    }
    const prior = this.turns.get(key);
    if (prior) await prior.catch(() => {});
    if (shared?.source.file) {
      const source = { ...shared.source, file: shared.source.file };
      const owner = this.subagents.getOwner(key);
      if (owner?.closing) await owner.closing;
      if (owner && this.subagents.getOwner(key) === owner && !owner.session.isDisposed) {
        if (
          owner.sessionId !== shared.sessionId ||
          owner.nativeId !== shared.source.nativeId ||
          !(await sameJournal(owner.file, shared.source.file)) ||
          owner.session.sessionManager.isOwnedElsewhere()
        )
          throw new TuiChatConflict("OMP 会话当前不可写，请稍后重试。");
        return renameSharedJournal(owner.session.sessionManager, source, title);
      }
      const writer = (
        await this.tuiChatHistory().open(source, shared.directory, shared.sessionId, true)
      )?.manager;
      if (!writer) throw new Error("OMP 会话未取得写入权限。");
      try {
        return await renameSharedJournal(writer, source, title);
      } finally {
        await writer.close();
      }
    }
    const owner = this.subagents.getOwner(key);
    if (owner?.closing) await owner.closing;
    if (owner && this.subagents.getOwner(key) === owner && !owner.session.isDisposed) {
      if (owner.session.sessionManager.isOwnedElsewhere())
        throw new TuiChatConflict("OMP 会话当前不可写，请稍后重试。");
      await owner.session.setSessionName(title, "user");
      await owner.session.sessionManager.flush();
      return;
    }
    const file = this.store.get<string>("omp-file:" + key);
    if (file) {
      const manager = await this.sdk.SessionManager.open(file, undefined, undefined, {
        throwIfMissing: true,
      });
      try {
        await manager.setSessionName(title, "user");
      } finally {
        await manager.close();
      }
    }
    return undefined;
  }
  run(turn: OmpTurn): Promise<string> {
    return this.schedule(turn.key, () => this.runSession(turn));
  }

  async toggleTeam(turn: OmpTurn, confirmExit: boolean): Promise<OmpTeamResult> {
    if (turn.scope !== "chat" || !turn.personalChat) {
      await turn.writer?.close();
      throw new TuiChatConflict("此会话不支持团队模式。");
    }
    if (this.turns.has(turn.key)) {
      await turn.writer?.close();
      throw new TuiChatConflict("当前回复尚未结束，请稍后再切换团队模式。");
    }
    return this.schedule(turn.key, () => this.runSession(turn, confirmExit));
  }

  private async bindTeamCommands(session: Session): Promise<TeamCommands> {
    const existing = this.teamCommands.get(session);
    if (existing) return existing;
    let binding: TeamCommands | undefined;
    const commands = await this.sdk.createSessionCommands(session, {
      confirmTeamExit: () => binding?.confirmExit?.() ?? false,
    });
    binding = { commands };
    this.teamCommands.set(session, binding);
    return binding;
  }

  private schedule<T>(key: string, run: () => Promise<T>): Promise<T> {
    // 同一 Web 父会话串行执行；它要么继续本身的 writer，要么在释放后重开。
    const previous = this.turns.get(key);
    const result = previous ? previous.catch(() => {}).then(run) : run();
    this.turns.set(key, result);
    const release = () => {
      if (this.turns.get(key) === result) this.turns.delete(key);
    };
    void result.then(release, release);
    return result;
  }

  private runSession(turn: OmpTurn): Promise<string>;
  private runSession(turn: OmpTurn, confirmExit: boolean): Promise<OmpTeamResult>;
  private async runSession(turn: OmpTurn, confirmExit?: boolean): Promise<string | OmpTeamResult> {
    const togglingTeam = confirmExit !== undefined;
    if (turn.signal.aborted) {
      await turn.writer?.close();
      turn.signal.throwIfAborted();
    }
    const recordKey = "omp-file:" + turn.key;
    const source = turn.tuiSource;
    const file = source ? source.file : this.store.get<string>(recordKey);
    let owner = this.subagents.getOwner(turn.key);
    if (owner?.closing) {
      await owner.closing;
      owner = this.subagents.getOwner(turn.key);
    }
    if (owner) this.subagents.resumeTurn(owner, turn);
    if (
      owner &&
      // AIReq 按本次指令和工作目录建立父回合，沿用原会话日志。
      (owner.scope === "aireq" ||
        owner.session.isDisposed ||
        owner.scope !== turn.scope ||
        owner.sessionId !== turn.transcriptParent?.sessionId ||
        relative(owner.cwd, turn.cwd) ||
        (file && !(await sameJournal(owner.file, file))) ||
        (source?.nativeId && source.nativeId !== owner.nativeId))
    ) {
      await this.subagents.disposeOwner(turn.key, owner);
      owner = undefined;
    }
    if (turn.signal.aborted) {
      if (owner) {
        owner.active = false;
        if (!owner.inUse()) await this.subagents.disposeOwner(turn.key, owner, true);
      }
      await turn.writer?.close();
      turn.signal.throwIfAborted();
    }
    let manager: OmpSessionManager;
    if (owner) {
      manager = owner.session.sessionManager;
      try {
        await turn.writer?.close();
        if (manager.isOwnedElsewhere() || manager.getSessionFile() !== owner.file)
          throw new TuiChatConflict("OMP 会话当前不可写，请稍后重试。");
      } catch (error) {
        await this.subagents.disposeOwner(turn.key, owner);
        throw error;
      }
    } else if (turn.writer) {
      manager = turn.writer;
    } else if (source?.file) {
      const opened = await this.tuiChatHistory().open(
        { ...source, file: source.file },
        turn.cwd,
        "",
        true,
      );
      if (!opened?.manager) throw new Error("OMP 会话未取得写入权限。");
      manager = opened.manager;
    } else if (source) {
      // SDK 默认目录即 TUI 会话目录；AgentSession 构造时会持有原生写者租约。
      manager = this.sdk.SessionManager.create(turn.cwd);
    } else if (file) {
      manager = await this.sdk.SessionManager.open(file, undefined, undefined, {
        throwIfMissing: true,
      });
    } else {
      const sessionDir = join(this.store.root, "omp-sessions", turn.scope);
      await mkdir(sessionDir, { recursive: true });
      manager = this.sdk.SessionManager.create(turn.cwd, sessionDir);
    }
    let session: Session;
    let eventBus: OmpSubagentEventBus | undefined;
    let bus: OmpSubagentEventBus | undefined;
    let prePromptLeaf: string | null | undefined;
    const reloadChatSettings =
      owner &&
      (turn.roleModels ||
        turn.useChatDefaultModel ||
        (turn.selection && (turn.selection.options?.reasoningLevel ?? "default") === "default"));
    if (owner) {
      ({ session, bus } = owner);
      if (turn.roleModels) this.sdk.replaceSessionRoles(session.settings, turn.roleModels);
    } else {
      try {
        // 两个原生文档模式沿用已有会话历史，工具使用当前项目根目录。
        if (turn.workMode && relative(manager.getCwd(), turn.cwd))
          manager.setCwdWithoutRelocation(turn.cwd);
        if (source?.file && source.version === (await tuiChatFileVersion(source.file)).key)
          prePromptLeaf = manager.getLeafId();
        const chatSessionId = turn.scope === "chat" ? turn.transcriptParent?.sessionId : undefined;
        const { customTools, appendSystemPrompt } = turn.options ?? {};
        ({ session, eventBus, subagentEventBus: bus } = await this.sdk.createAgentSession({
          ...turn.options,
          ...(chatSessionId && {
            customTools: [
              ...(Array.isArray(customTools) ? customTools : []),
              ompPublishFileTool(
                this.store,
                chatSessionId,
                turn.cwd,
                () => session.messages,
                turn.canPublishFile,
              ),
            ],
            appendSystemPrompt:
              typeof appendSystemPrompt === "string" && appendSystemPrompt
                ? `${appendSystemPrompt}\n\n${PUBLISH_FILE_PROMPT}`
                : PUBLISH_FILE_PROMPT,
          }),
          cwd: turn.cwd,
          sessionManager: manager,
          settings:
            turn.options?.settings ??
            (await this.sdk.loadSessionSettings(turn.cwd, turn.roleModels ?? {})),
          // Keep each root addressable in the shared registry, including after journal reopen.
          agentId: `zcode-${turn.scope}-${manager.getSessionId()}`,
        }));
      } catch (error) {
        logStartupError(turn.scope, "startup", error);
        await manager
          .close()
          .catch((cause: unknown) => logStartupError(turn.scope, "cleanup", cause));
        throw Object.assign(
          new Error("OMP 会话启动失败，请联系管理员查看服务端日志。", { cause: error }),
          { publicMessage: true },
        );
      }
    }
    const active: ActiveSession = {
      session,
      input: new OmpInputDispatch(this.sdk, session, turn.signal),
    };
    const allocatedFile = session.sessionFile;
    const nativeId = manager.getHeader()?.id;
    owner ??= this.subagents.trackOwner(turn, session, bus, allocatedFile, nativeId);
    // 观察器与原生会话同寿命；前台回合结束、重新输入时仍需保留后台代理的登记。
    let chatRates = owner?.chatRates;
    if (turn.scope === "chat" && eventBus) {
      chatRates = new OmpChatRates(this.sdk, session, eventBus, bus);
      if (owner) owner.chatRates = chatRates;
    }
    let prompted = false;
    const sharedWriter =
      source && allocatedFile && nativeId && turn.onSharedFile
        ? { root: source.root, file: allocatedFile, nativeId, publish: turn.onSharedFile }
        : undefined;
    let interrupt: Promise<void> | undefined;
    const abort = () => {
      // 与原生 TUI 的中断顺序一致：先撤回 SDK 内尚未交付的本会话输入，
      // 否则 SDK 可在停止后继续写入，而 Web 已将这些输入退回原提交者。
      session.clearQueue?.({ forInterrupt: true });
      // OMP 将用户中断后的后台结果写入上下文，不自动重启刚停止的回答。
      interrupt = session
        .abort(turn.scope === "chat" ? { reason: "Interrupted by user" } : undefined)
        .catch(() => {});
    };
    const stream = new OmpParentStream(this.sdk, active.input.delivered);
    let initialConfig: OmpModelConfig | undefined;
    const readRate = (mainRate: number | undefined) => {
      if (chatRates) return chatRates.read() ?? undefined;
      if (session.getVibeModeState()?.enabled) return ompVibeWorkerRate(this.sdk, session) ?? mainRate;
      return mainRate;
    };
    const readUsage = (rate: number | undefined) => {
      const model = session.model;
      return projectOmpUsage(manager, {
        activeModel: model && { providerId: model.provider, modelId: model.id, name: model.name },
        activeMode: liveOmpMode(session),
        effectiveThinkingLevel: session.thinkingLevel,
        context: session.getContextUsage(),
        tokensPerSecond: rate,
      });
    };
    const isUsageJournal = () =>
      !session.isDisposed &&
      manager.getSessionFile() === allocatedFile &&
      manager.getHeader()?.id === nativeId;
    let publishedRate: number | undefined;
    const publishUsage = (rateOnly = false) => {
      if (!isUsageJournal()) return;
      const background = owner?.active === false ? owner : undefined;
      if (background) {
        if (!turn.onBackgroundUsage || background.closing) return;
      } else if (!turn.onUsage || (rateOnly && turn.signal.aborted)) return;
      const rate = readRate(stream.rate);
      if (rateOnly && rate === publishedRate) return;
      publishedRate = rate;
      if (background) turn.onBackgroundUsage?.(readUsage(rate), background.nativeId);
      else turn.onUsage?.(readUsage(rate));
    };
    if (chatRates) chatRates.onChange = () => publishUsage(true);
    const unsubscribeSubagents = turn.onSubagent
      ? bus?.on("task:subagent:lifecycle", turn.onSubagent)
      : undefined;
    let foregroundPrompt = false;
    let pendingUserMessage = turn.onUserMessageStored;
    let onTeamTaskDelivered = turn.onTeamTaskDelivered;
    const unsubscribe = session.subscribe((event) => {
      const skillMessage = active.input.observeSkillDelivery(event);
      if (foregroundPrompt && event.type === "message_start" && event.message?.role === "user") {
        // SDK 将同一个用户消息对象写成原生条目；这里只记录本次交付，不用正文猜归属。
        if (pendingUserMessage) {
          (active.userMessages ??= new Map()).set(event.message, pendingUserMessage);
          pendingUserMessage = undefined;
        }
        onTeamTaskDelivered?.();
        onTeamTaskDelivered = undefined;
      }
      if (turn.signal.aborted) {
        if (skillMessage) stream.observe(event);
        return;
      }
      if (!togglingTeam && event.type === "agent_start" && initialConfig && !this.live.has(turn.key)) {
        this.live.set(turn.key, active);
        turn.onReady?.(initialConfig);
      }
      stream.observe(event);
      turn.onEvent?.(event);
      if (owner && turn.workMode) this.subagents.observeScoutTool(owner, turn, event);
      if (event.type === "model_changed") stream.resetRate();
      if (
        event.type === "agent_start" ||
        event.type === "turn_end" ||
        event.type === "auto_compaction_end" ||
        event.type === "model_changed" ||
        event.type === "thinking_level_changed" ||
        event.type === "message_start"
      )
        publishUsage();
    });
    let leaveDocumentMode: (() => Promise<void>) | undefined;
    let completed = false;
    const personalChat = turn.scope === "chat" && turn.personalChat;
    let teamEnabled = false;
    let teamEntryId: string | undefined;
    const publishTeam = (restored = false) => {
      const enabled = liveOmpTeamEnabled(session);
      const { entryId } = savedOmpTeam(manager);
      if (restored || teamEnabled !== enabled || teamEntryId !== entryId) {
        teamEnabled = enabled;
        teamEntryId = entryId;
        turn.onTeamState?.(enabled, entryId);
      }
    };
    try {
      if (!togglingTeam) turn.signal.addEventListener("abort", abort, { once: true });
      turn.signal.throwIfAborted();
      if (!togglingTeam && session.isStreaming) await session.waitForIdle?.();
      // 挂载控制器时恢复原生 Team 工具和工作者，普通输入也须先恢复。
      let team: TeamCommands | undefined;
      if (personalChat) {
        try {
          team = await this.bindTeamCommands(session);
          if (owner) this.subagents.rebindTeamWorkers(owner);
        } catch (error) {
          logStartupError(turn.scope, "team", error);
          throw new TuiChatConflict("无法恢复 OMP 团队模式，请稍后重试。");
        }
        // 拒绝或取消控制请求不应结束同一父会话的后台工作。
        completed = togglingTeam || turn.expectedTeamEnabled === true;
        publishTeam(true);
      }
      if (
        (turn.expectedTeamEnabled !== undefined && teamEnabled !== turn.expectedTeamEnabled) ||
        (turn.expectedTeamEntryId !== undefined && teamEntryId !== turn.expectedTeamEntryId)
      )
        throw new TuiChatConflict("团队模式已变更，请查看当前状态后重试。");
      // 常驻 Chat 的独立 settings 不会自动跟随磁盘；恢复某行时要先读最新项目/全局层。
      if (reloadChatSettings) await session.settings.reloadFromDisk({ includeParents: true });
      turn.signal.throwIfAborted();
      const selection =
        turn.useChatDefaultModel
          ? await this.models.chatModels.turnSelection(turn.cwd)
          : turn.selection;
      const requestedEffort = selection && (selection.options?.reasoningLevel ?? "default");
      turn.signal.throwIfAborted();
      if (selection) {
        const model = session.modelRegistry.find(selection.providerId, selection.modelId);
        if (!model) throw modelUnavailable();
        if (session.model?.id !== model.id || session.model.provider !== model.provider)
          await session.setModel(model, "default", { persist: false });
      }
      turn.signal.throwIfAborted();
      const configuredModel = session.model;
      if (!configuredModel) throw modelUnavailable();
      applyOmpEffort(this.sdk, session, configuredModel, requestedEffort);
      // Preserve the selected model; SDK preflight or retries may change the active one.
      const thought = requestedEffort ?? session.configuredThinkingLevel() ?? "default";
      initialConfig = {
        provider: configuredModel.provider,
        model: configuredModel.id,
        thought,
        thoughtLevels: ["default", ...session.getAvailableEffortSelectors()],
        modelSelection: {
          providerId: configuredModel.provider,
          modelId: configuredModel.id,
          options: { reasoningLevel: thought },
        },
      };
      if (source && !source.file) {
        const nativeId = manager.getHeader()?.id;
        if (!allocatedFile || !nativeId) throw new Error("OMP 未分配可恢复的共用会话。");
        turn.onSharedFile?.({ root: source.root, file: allocatedFile, nativeId });
      } else if (!source && allocatedFile && allocatedFile !== file) {
        await session.sessionManager.flush();
        this.store.set(recordKey, allocatedFile);
      }
      if (togglingTeam) {
        if (
          !team?.commands.getAvailableCommands().some(
            (command) => command.name === "team" && command.source === "builtin",
          )
        )
          throw new TuiChatConflict("此 OMP 会话不支持团队模式。");
        if (confirmExit && !teamEnabled)
          throw new TuiChatConflict("团队模式已变更，请查看当前状态后重试。");
        const before = teamEnabled;
        let needsConfirmation = false;
        team.confirmExit = () => {
          needsConfirmation = !confirmExit;
          return confirmExit && !turn.signal.aborted;
        };
        let output: string;
        try {
          const result = await team.commands.submit("/team", {
            isStillCurrent: () => !turn.signal.aborted,
          });
          output = result.output.join("\n");
        } catch (error) {
          logStartupError(turn.scope, "team", error);
          throw new TuiChatConflict("OMP 未能切换团队模式，请查看当前状态后重试。");
        } finally {
          delete team.confirmExit;
          publishTeam();
          publishUsage();
        }
        turn.signal.throwIfAborted();
        if (!needsConfirmation && before === teamEnabled)
          throw new TuiChatConflict(output || "OMP 未切换团队模式，请稍后重试。");
        return { enabled: teamEnabled, entryId: teamEntryId, needsConfirmation, output };
      }
      if (allocatedFile && turn.transcriptParent) {
        const { sessionId, turnId } = turn.transcriptParent;
        const nativeId = manager.getHeader()?.id;
        if (nativeId)
          this.store.set(transcriptParentKey(turn.scope, sessionId, turnId), {
            file: allocatedFile,
            nativeId,
          });
      }
      if (turn.workMode) {
        const { signal } = turn;
        session.setClientBridge?.({
          capabilities: {},
          get deferAgentInitiatedTurns() {
            return !foregroundPrompt || !session.isStreaming || signal.aborted;
          },
        });
        leaveDocumentMode = await enterNativeDocumentMode(this.sdk, session, turn.workMode, signal);
        if (owner) owner.documentMode = new OmpDocumentModeLease(leaveDocumentMode);
      }
      publishUsage();
      completed = false;
      prompted = true;
      foregroundPrompt = true;
      try {
        await active.input.prompt(turn, (message) => {
          turn.onSkillDelivered?.();
          const identity = webSkillInputId(message.details);
          if (identity && pendingUserMessage) {
            (active.userMessages ??= new Map()).set(identity, pendingUserMessage);
            pendingUserMessage = undefined;
          }
        });
      } finally {
        foregroundPrompt = false;
        if (personalChat && liveOmpTeamEnabled(session) !== teamEnabled) publishTeam();
        publishUsage();
      }
      if (source) {
        await manager.flush();
        if (manager.getSessionFile() !== allocatedFile)
          throw new Error("OMP 共用会话日志在写入期间发生变化。");
      }
      turn.signal.throwIfAborted();
      if (stream.failure) throw new Error(stream.failure);
      completed = true;
      return stream.reply;
    } finally {
      turn.signal.removeEventListener("abort", abort);
      if (this.live.get(turn.key) === active) this.live.delete(turn.key);
      if (interrupt) await interrupt;
      // 释放日志写入权前等已开始的临时切换结束；错误由命令回执报告。
      if (active.switching) await active.switching.catch(() => undefined);
      unsubscribe();
      const projectedLeaf = prompted ? manager.getLeafId() : prePromptLeaf;
      const sharedProjection =
        sharedWriter && projectedLeaf !== undefined
          ? trackSharedProjection(
              manager,
              {
                ...sharedWriter,
                publishStatus: turn.onSharedStatus,
                ...(owner &&
                  turn.onSharedStatus && {
                    watchStatus: (capture: (usage: SessionUsageState) => Promise<void>) =>
                      session.subscribe((event) => {
                        if (
                          event.type !== "agent_end" ||
                          !owner ||
                          owner.active ||
                          owner.closing ||
                          manager.getSessionFile() !== allocatedFile ||
                          manager.getHeader()?.id !== nativeId
                        )
                          return;
                        const mainRate = chatRates
                          ? undefined
                          : (this.sdk.calculateTokensPerSecond(session.messages, false) ?? undefined);
                        void capture(readUsage(readRate(mainRate))).catch((error: unknown) =>
                          logger.warn(undefined, "Could not checkpoint OMP background status", {
                            kind: error instanceof Error ? error.name : "UnknownError",
                          }),
                        );
                      }),
                  }),
              },
              projectedLeaf,
            )
          : undefined;
      try {
        const { userMessages: inputs } = active;
        if (
          inputs?.size &&
          allocatedFile &&
          nativeId &&
          manager.getSessionFile() === allocatedFile &&
          manager.getHeader()?.id === nativeId
        ) {
          try {
            await manager.flush();
            for (const entry of manager.getBranchView()) {
              const identity = journalInputIdentity(entry);
              const bind = identity && inputs.get(identity);
              if (!identity || !bind) continue;
              bind(nativeId, entry.id);
              inputs.delete(identity);
              if (!inputs.size) break;
            }
          } catch (error) {
            // 无法确认条目时不恢复原始 Web 输入，也不阻塞原会话结束。
            logger.warn(undefined, "Could not bind persisted Chat inputs", {
              kind: error instanceof Error ? error.name : "UnknownError",
            });
          }
        }
        if (owner) {
          if (completed && stream.reply.trim())
            this.subagents.predictAfterTurn(owner, turn.onComposerPredictions, sharedProjection);
          await this.subagents.finishTurn(turn.key, owner, completed, turn.signal.aborted);
          if (this.subagents.getOwner(turn.key) === owner) await sharedProjection?.publish();
        } else {
          chatRates?.dispose();
          try {
            await leaveDocumentMode?.();
          } finally {
            await session.dispose();
          }
        }
      } finally {
        unsubscribeSubagents?.();
      }
      // SDK 会清除未物化的空草稿；失败后重发不能打开不存在的日志。
      if (!file && allocatedFile && !(await Bun.file(allocatedFile).exists())) {
        if (source) turn.onSharedFile?.({ root: source.root });
        else this.store.set(recordKey, null);
      }
    }
  }
}
