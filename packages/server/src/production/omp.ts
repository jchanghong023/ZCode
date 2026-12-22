import { modelUnavailable, SkillCatalogueUnavailable } from "./omp-errors.js";
import { mkdir } from "node:fs/promises";
import { join, relative } from "node:path";

import type { ActiveSession, OmpTurn } from "./omp-turn.js";
import type { SkillSummary } from "@zcode/shared";
import type { ModelSelection } from "@zcode/shared/model-selection";
import type { RoleModels } from "@zcode/shared/zcode-protocol-v4";
import type { InstanceStore } from "./instance-store.js";
import { OmpActivity } from "./omp-activity.js";
import { applyOmpEffort, applyTemporaryModel } from "./omp-chat-model-levels.js";
import { OmpDocumentModeLease, resetDiscussionJournal } from "./omp-discussion-turn.js";
import {
  hasOmpBackgroundWork,
  OmpParentStream,
  type OmpSubagentEventBus,
} from "./omp-native-events.js";
import {
  OmpSubagents,
  OmpSubagentUnavailable,
  type OmpJournal,
  type OmpSubagentInput,
  type OmpSubagentTarget,
} from "./omp-subagents.js";
import { sameJournal } from "./omp-child-journal.js";
import { ompPublishFileTool, PUBLISH_FILE_PROMPT } from "./omp-published-file.js";
import { OmpReviews } from "./omp-review-engine.js";
import type { OmpReviewRequest } from "./omp-review.js";
import { prepareDocumentMode } from "./omp-document-mode.js";
import { OmpChatRates } from "./omp-rates.js";
import { createOmpSessionWithCredentials } from "./omp-session-credentials.js";
import {
  bindOmpStoredInputs,
  cleanupOmpTurn,
  disposeOmpSession,
  logOmpOperation,
  observeOmpTurnUsage,
  shouldRetainAireqOwner,
  turnFailure,
  type TurnDiagnostic,
} from "./omp-runtime-observations.js";
import type {
  OmpRoleSettings,
  OmpSessionManager,
  SdkModules,
  Session,
} from "./omp-sdk.js";
import {
  OmpInputDispatch,
  ompSkillSummaries,
  webSkillInputId,
  type OmpInput,
} from "./omp-skill-command.js";
import { OmpModels, type OmpModelConfig } from "./omp-models.js";
import { discussionJournalDirectory, legacyDiscussionJournalPath, renameStoredJournal, sessionFileWithin, OmpJournalBusy } from "./omp-journal.js";

export {
  OmpSubagentUnavailable,
  type OmpJournal,
  type OmpSubagentTarget,
} from "./omp-subagents.js";

function transcriptParentKey(scope: OmpTurn["scope"], sessionId: string, turnId: string): string {
  return "omp-turn-journal:" + JSON.stringify([scope, sessionId, turnId]);
}

export type { OmpModelCatalogue } from "./omp-chat-model-levels.js";

export class OmpEngine {
  readonly models: OmpModels;
  private live = new Map<string, ActiveSession>();
  private readonly activity = new OmpActivity();
  private readonly subagents: OmpSubagents;
  private readonly reviews: OmpReviews;

  constructor(
    private sdk: SdkModules,
    private store: InstanceStore,
  ) {
    this.subagents = new OmpSubagents(sdk, store);
    this.reviews = new OmpReviews(sdk, store, (key) => this.subagents.getOwner(key));
    this.models = new OmpModels(sdk);
  }
  transcriptJournal(
    scope: OmpTurn["scope"],
    sessionId: string,
    turnId: string,
    managedDiscussion = false,
  ) {
    const journal = this.store.get<OmpJournal>(transcriptParentKey(scope, sessionId, turnId));
    return journal && managedDiscussion
      ? {
          ...journal,
          file: join(discussionJournalDirectory(this.store), journal.file),
          recordedPath: journal.recordedPath ?? legacyDiscussionJournalPath(this.store, journal.file),
        }
      : journal;
  }
  async reviewSelection(cwd: string, slowOverride?: string): Promise<ModelSelection> {
    // 排队期间 SDK 项目或 profile 的模型及默认值可能已变化，不能复用此前的探测结果。
    return this.models.probe(cwd, "review-model-selection", (session) =>
      this.reviews.selection(session.settings, this.models.inspectCatalogue(cwd, session), slowOverride),
    );
  }
  runReview(request: OmpReviewRequest) {
    return this.activity.track(
      "review",
      JSON.stringify(["aireq", request.sessionId, null]),
      this.reviews.run({ ...request, signal: this.activity.signalFor(request.signal) }),
    );
  }

  getActiveTaskCount(nativeTaskKeys: Iterable<string> = []): number {
    return this.activity.count(nativeTaskKeys, this.subagents.activeTaskKeys());
  }

  stop(): Promise<void> {
    return this.activity.stop(() => this.subagents.stop());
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
    if (this.activity.stopped) return Promise.reject(new OmpSubagentUnavailable());
    return this.activity.track(
      "child",
      JSON.stringify([target.scope, target.sessionId, null]),
      this.subagents.sendSubagentText(target, text, input),
    );
  }

  releaseUnusedParent(scope: OmpTurn["scope"], sessionId: string) {
    return this.subagents.releaseUnusedParent(scope, sessionId);
  }

  resetDiscussionJournal(sessionId: string): (() => void) | undefined {
    const key = JSON.stringify(["aireq", sessionId, null]);
    if (this.activity.hasTurn(key) || this.hasBackgroundWork("aireq", sessionId)) return;
    const release = resetDiscussionJournal(this.store, this.subagents, key, (error) =>
      turnFailure({ scope: "aireq" }, "reset-discussion", "cleanup", error),
    );
    // 评审可能在尚无普通消息时创建父日志，清空讨论时也须同事务解除其关联。
    if (release) this.reviews.unlinkParent(key);
    return release;
  }


  async skills(cwd: string): Promise<SkillSummary[]> {
    try {
      return await this.models.probe(cwd, "skill-catalogue", (session) => {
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
    operation: "switch-model" | "switch-roles",
    apply: (session: Session, state: { stage: string }) => Promise<void>,
  ): Promise<boolean> {
    const active = this.live.get(JSON.stringify([scope, sessionId, null]));
    if (!active) return false;
    const state = { stage: "reload-settings" };
    active.switching = apply(active.session, state);
    try {
      await active.switching;
      return true;
    } catch (error) {
      turnFailure(
        { scope, transcriptParent: { sessionId, turnId: active.turn.transcriptParent?.turnId } },
        operation,
        state.stage,
        error,
      );
      throw error;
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
    return this.switchLiveSession(scope, sessionId, "switch-model", async (session, state) => {
      if (refreshDefaults || config.thought === "default")
        await session.settings.reloadFromDisk({ includeParents: true });
      state.stage = "apply-model";
      await applyTemporaryModel(this.sdk, session, config);
    });
  }

  switchLiveSessionRoles(
    scope: OmpTurn["scope"],
    sessionId: string,
    roles: RoleModels,
  ): Promise<boolean> {
    return this.switchLiveSession(scope, sessionId, "switch-roles", async (session, state) => {
      await session.settings.reloadFromDisk({ includeParents: true });
      state.stage = "apply-roles";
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
    try {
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
    } catch (error) {
      if (!active.turn.signal.aborted && this.live.get(key) === active)
        turnFailure(active.turn, "steer-turn", input.skillName === undefined ? "steer" : "dispatch-skill", error);
      throw error;
    }
  }
  async rename(
    key: string,
    title: string,
    managedDiscussion = false,
  ): Promise<void> {
    const active = this.live.get(key);
    if (active) {
      await active.session.setSessionName(title, "user");
      return;
    }
    const prior = this.activity.settleTurn(key);
    if (prior) await prior;
    return renameStoredJournal(
      this.sdk, this.store, this.subagents, key, title, managedDiscussion,
    );
  }
  run(turn: OmpTurn): Promise<string> {
    return this.activity.schedule(turn.key, () =>
      this.runSession({ ...turn, signal: this.activity.signalFor(turn.signal) }),
    );
  }

  private async runSession(turn: OmpTurn): Promise<string> {
    const state: TurnDiagnostic = { stage: "open-journal", logged: false };
    const operation = "execute-turn";
    try {
      return await this.executeSession(turn, operation, state);
    } catch (error) {
      if (!state.logged && !turn.signal.aborted && !(error instanceof OmpJournalBusy))
        turnFailure(turn, operation, state.stage, error);
      throw error;
    }
  }

  private async executeSession(
    turn: OmpTurn,
    operation: string,
    state: TurnDiagnostic,
  ): Promise<string> {
    if (turn.signal.aborted) {
      turn.signal.throwIfAborted();
    }
    const recordKey = "omp-file:" + turn.key;
    const discussionRoot = turn.managedDiscussion ? discussionJournalDirectory(this.store) : undefined;
    const binding = this.store.get<string>(recordKey);
    const file =
      binding && discussionRoot
        ? await sessionFileWithin(discussionRoot, join(discussionRoot, binding))
        : binding;
    let owner = this.subagents.getOwner(turn.key);
    if (owner?.closing) {
      await owner.closing;
      owner = this.subagents.getOwner(turn.key);
    }
    const keepAireqOwner = shouldRetainAireqOwner(
      owner,
      turn,
      this.sdk.AgentRegistry?.global(),
    );
    if (owner) this.subagents.resumeTurn(owner, turn);
    if (
      owner &&
      // AIReq 通常按本次指令重建父会话以应用新配置；有后台工作时保留原会话，避免取消 scout/scan。
      ((owner.scope === "aireq" && !keepAireqOwner) ||
        owner.session.isDisposed ||
        owner.scope !== turn.scope ||
        owner.sessionId !== turn.transcriptParent?.sessionId ||
        relative(owner.cwd, turn.cwd) ||
        (file && !(await sameJournal(owner.file, file))))
    ) {
      await this.subagents.disposeOwner(turn.key, owner);
      owner = undefined;
    }
    if (turn.signal.aborted) {
      if (owner) {
        owner.active = false;
        if (!owner.inUse()) await this.subagents.disposeOwner(turn.key, owner, true);
      }
      turn.signal.throwIfAborted();
    }
    let manager: OmpSessionManager;
    if (owner) {
      manager = owner.session.sessionManager;
      try {
        if (manager.isOwnedElsewhere() || manager.getSessionFile() !== owner.file)
          throw new OmpJournalBusy("OMP 会话当前不可写，请稍后重试。");
      } catch (error) {
        await this.subagents.disposeOwner(turn.key, owner);
        throw error;
      }
    } else if (file) {
      manager = await this.sdk.SessionManager.open(file, undefined, undefined, {
        throwIfMissing: true,
      });
    } else {
      const sessionDir = discussionRoot ?? join(this.store.root, "omp-sessions", turn.scope);
      await mkdir(sessionDir, { recursive: true });
      manager = this.sdk.SessionManager.create(turn.cwd, sessionDir);
    }
    let session: Session;
    let eventBus: OmpSubagentEventBus | undefined;
    let bus: OmpSubagentEventBus | undefined;
    const reloadChatSettings =
      owner &&
      (turn.roleModels ||
        turn.useChatDefaultModel ||
        (turn.selection && (turn.selection.options?.reasoningLevel ?? "default") === "default"));
    state.stage = "load-role-settings";
    if (owner) {
      ({ session, bus } = owner);
      if (turn.roleModels) this.sdk.replaceSessionRoles(session.settings, turn.roleModels);
    } else {
      try {
        // 已验证归属的受管讨论可随数据根迁移；文档模式也沿用日志，但工具始终使用当前目录。
        if ((discussionRoot || turn.workMode) && relative(manager.getCwd(), turn.cwd))
          manager.setCwdWithoutRelocation(turn.cwd);
        const chatSessionId = turn.scope === "chat" ? turn.transcriptParent?.sessionId : undefined;
        const { customTools, appendSystemPrompt } = turn.options ?? {};
        const settings: OmpRoleSettings =
          (turn.options?.settings as OmpRoleSettings | undefined) ??
          (await this.sdk.loadSessionSettings(turn.cwd, turn.roleModels ?? {}));
        ({ session, eventBus, subagentEventBus: bus } = await createOmpSessionWithCredentials(
          this.sdk,
          {
            cwd: turn.cwd,
            settings,
            setStage: (stage) => {
              state.stage = stage;
            },
            create: (authStorage) =>
              this.sdk.createAgentSession({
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
                settings,
                ...(authStorage && { authStorage }),
                // Keep each root addressable in the shared registry, including after journal reopen.
                agentId: `zcode-${turn.scope}-${manager.getSessionId()}`,
              }),
            onCleanupError: (cause) => turnFailure(turn, operation, "close-session", cause),
          },
        ));
      } catch (error) {
        if (!turn.signal.aborted) turnFailure(turn, operation, state.stage, error);
        state.logged = true;
        await manager
          .close()
          .catch((cause: unknown) => turnFailure(turn, operation, "close-journal", cause));
        // SDK 无法恢复日志指定模型时直接抛错；只有该错误归入模型不可用，其他初始化错误保留原诊断。
        if (error instanceof Error && error.name === "SessionModelRestoreError")
          throw modelUnavailable(error);
        throw Object.assign(
          new Error("OMP 会话启动失败，请联系管理员查看服务端日志。", { cause: error }),
          { publicMessage: true },
        );
      }
    }
    state.stage = "initialize-session";
    const active: ActiveSession = {
      session,
      turn,
      input: new OmpInputDispatch(this.sdk, session, turn.signal),
    };
    const allocatedFile = session.sessionFile;
    const nativeId = manager.getHeader()?.id;
    owner ??= this.subagents.trackOwner(turn, session, bus, allocatedFile, nativeId);
    // 观察器与原生会话同寿命；前台回合结束、重新输入时仍需保留后台代理的登记。
    const chatRates =
      owner?.chatRates ??
      (turn.scope === "chat" && eventBus
        ? new OmpChatRates(this.sdk, session, eventBus, bus)
        : undefined);
    if (owner && chatRates) owner.chatRates = chatRates;
    let interrupt: Promise<void> | undefined;
    const abort = () => {
      // 按 OMP 的中断顺序：先撤回 SDK 内尚未交付的本会话输入，
      // 否则 SDK 可在停止后继续写入，而 Web 已将这些输入退回原提交者。
      try {
        session.clearQueue?.({ forInterrupt: true });
      } catch (error) {
        turnFailure(turn, "stop-turn", "clear-queue", error);
      }
      // 清队失败不能跳过 SDK 中断，否则宿主已经标记为停止、SDK 却仍在跑。
      // OMP 将用户中断后的后台结果写入上下文，不自动重启刚停止的回答。
      interrupt = session
        .abort(turn.scope === "chat" ? { reason: "Interrupted by user" } : undefined)
        .catch((error: unknown) => turnFailure(turn, "stop-turn", "abort", error));
    };
    const stream = new OmpParentStream(this.sdk, active.input.delivered);
    let initialConfig: OmpModelConfig | undefined;
    const publishUsage = observeOmpTurnUsage(
      turn, this.sdk, session, manager, stream, owner, chatRates, allocatedFile, nativeId,
    );
    // Owner 保留期间由 OmpSubagents 的生命周期监听持续转发；没有 owner 时随回合清理。
    const unsubscribeSubagents =
      turn.onSubagent && !owner ? bus?.on("task:subagent:lifecycle", turn.onSubagent) : undefined;
    let foregroundPrompt = false;
    let pendingUserMessage = turn.onUserMessageStored;
    const unsubscribe = session.subscribe((event) => {
      // 自由讨论的自动唤醒由父会话 owner 投影，不得并入尚未开始或已经结束的前台回复。
      if (turn.onBackgroundEvent && owner && !foregroundPrompt) return;
      const skillMessage = active.input.observeSkillDelivery(event);
      if (foregroundPrompt && event.type === "message_start" && event.message?.role === "user") {
        // SDK 将同一个用户消息对象写成原生条目；这里只记录本次交付，不用正文猜归属。
        if (pendingUserMessage) {
          (active.userMessages ??= new Map()).set(event.message, pendingUserMessage);
          pendingUserMessage = undefined;
        }
      }
      if (turn.signal.aborted) {
        // 停止后仍要接收 SDK 的真实交付事件，否则同一输入会同时进入历史和退回草稿。
        if (skillMessage || (event.type === "message_start" && event.message?.role === "user"))
          stream.observe(event);
        return;
      }
      if (event.type === "agent_start" && initialConfig && !this.live.has(turn.key)) {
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
    try {
      turn.signal.addEventListener("abort", abort, { once: true });
      turn.signal.throwIfAborted();
      state.stage = "wait-idle";
      if (session.isStreaming) await session.waitForIdle?.();
      // 自由讨论的常驻会话 的独立 settings 不会自动跟随磁盘；恢复某行时要先读最新项目/全局层。
      state.stage = "load-role-settings";
      if (reloadChatSettings) await session.settings.reloadFromDisk({ includeParents: true });
      turn.signal.throwIfAborted();
      state.stage = "select-model";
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
      state.stage = "persist-journal";
      if (allocatedFile && allocatedFile !== file) {
        await session.sessionManager.flush();
        this.store.set(
          recordKey,
          discussionRoot ? relative(discussionRoot, allocatedFile) : allocatedFile,
        );
      }
      if (allocatedFile && turn.transcriptParent) {
        const { sessionId, turnId } = turn.transcriptParent;
        const nativeId = manager.getHeader()?.id;
        if (nativeId)
          this.store.set(transcriptParentKey(turn.scope, sessionId, turnId), {
            file: discussionRoot ? relative(discussionRoot, allocatedFile) : allocatedFile,
            nativeId,
            ...(discussionRoot && { recordedPath: allocatedFile }),
          });
      }
      if (turn.workMode) {
        state.stage = "enter-document-mode";
        leaveDocumentMode = await prepareDocumentMode(
          this.sdk,
          session,
          turn.workMode,
          turn.signal,
          () => foregroundPrompt,
          Boolean(owner?.documentMode),
        );
        if (owner && leaveDocumentMode) owner.documentMode = new OmpDocumentModeLease(leaveDocumentMode);
      }
      publishUsage();
      // 进入文档模式和持久化都会等待 I/O；停止可能已在等待期间完成，不能再启动旧输入。
      turn.signal.throwIfAborted();
      completed = false;
      foregroundPrompt = true;
      if (owner) owner.foregroundPrompt = true;
      state.stage = turn.skillName === undefined ? "prompt" : "dispatch-skill";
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
        if (owner) owner.foregroundPrompt = false;
        if (!turn.signal.aborted && stream.failure)
          logOmpOperation(turn, operation, "model-response", stream.failure);
        publishUsage();
      }
      turn.signal.throwIfAborted();
      if (stream.failure) {
        state.logged = true;
        throw new Error("OMP 模型执行未完成。");
      }
      completed = true;
      return stream.reply;
    } catch (error) {
      if (!state.logged && !turn.signal.aborted && !(error instanceof OmpJournalBusy)) {
        turnFailure(turn, operation, state.stage, error);
        state.logged = true;
      }
      throw error;
    } finally {
      await cleanupOmpTurn(turn, operation, state, async (setCleanupStage) => {
        turn.signal.removeEventListener("abort", abort);
        if (this.live.get(turn.key) === active) this.live.delete(turn.key);
        if (interrupt) {
          setCleanupStage("await-sdk-abort");
          await interrupt;
        }
        // 释放日志写入权前等已开始的临时切换结束；错误由命令回执报告。
        if (active.switching) await active.switching.catch(() => undefined);
        unsubscribe();
        try {
          const { userMessages: inputs } = active;
          if (
            inputs?.size &&
            allocatedFile &&
            nativeId &&
            manager.getSessionFile() === allocatedFile &&
            manager.getHeader()?.id === nativeId
          )
            await bindOmpStoredInputs(turn, operation, manager, nativeId, inputs);
          if (owner) {
            if (completed && stream.reply.trim())
              this.subagents.predictAfterTurn(owner, turn.onComposerPredictions);
            setCleanupStage("finish-sdk-owner");
            await this.subagents.finishTurn(turn.key, owner, completed, turn.signal.aborted);
          } else {
            chatRates?.dispose();
            try {
              await leaveDocumentMode?.();
            } finally {
              await disposeOmpSession(session);
            }
          }
        } finally {
          unsubscribeSubagents?.();
        }
        // SDK 会清除未物化的空草稿；失败后重发不能打开不存在的日志。
        setCleanupStage("clear-empty-journal");
        if (!file && allocatedFile && !(await Bun.file(allocatedFile).exists())) {
          this.store.set(recordKey, null);
        }
      });
    }
  }
}
