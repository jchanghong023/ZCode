import { modelUnavailable } from "./omp-errors.js";
import { mkdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { z } from "zod";
import { createServiceLogger } from "@zcode/services/logger";
import type { WebModelSelectionService, WebModelSelectionView } from "@zcode/services";
import type { AIReqDiscussionAgent } from "@zcode/services/aireq";
import { redactTelemetryText, type SkillSummary } from "@zcode/shared";
import { modelSelectionSchema, type ModelSelection } from "@zcode/shared/model-selection";
import type { RoleModels, SessionUsageState } from "@zcode/shared/zcode-protocol-v4";
import { setOmpDefaultModel, type ProductionStore } from "../aireq/contract.js";
import { OmpDocumentModeLease, resetDiscussionJournal } from "./omp-discussion-turn.js";
import type { OmpComposerPredictionController } from "./omp-composer-predictions.js";
import type { OmpRoleSettings } from "./load-sdk.js";
import {
  hasOmpBackgroundWork,
  OmpParentStream,
  type OmpAgentRegistry,
  type OmpAsyncJob,
  type OmpEvent,
  type OmpRateMessage,
  type OmpSubagentEventBus,
} from "./omp-native-events.js";
import {
  OmpSubagents,
  sameJournal,
  type OmpJournal,
  type OmpSubagentInput,
  type OmpSubagentTarget,
  type ScoutUpdate,
} from "./omp-subagents.js";
import { OmpReviews } from "./omp-review-engine.js";
import type { OmpReviewRequest, ReviewSdk } from "./omp-review.js";
import {
  enterNativeDocumentMode,
  type DocumentModeSdk,
  type DocumentModeSession,
} from "./omp-document-mode.js";
import {
  OmpInputDispatch,
  ompSkillSummaries,
  type OmpInput,
  type OmpInputSession,
  type OmpSkillSdk,
} from "./omp-skill-command.js";
import { liveOmpMode, projectOmpUsage, type OmpTokenStatistics } from "./omp-usage.js";
import { deleteChatJournal, renameSharedJournal, trackSharedProjection } from "./shared-chat-journal.js";
import {
  TuiChatHistory,
  TuiChatConflict,
  tuiChatFileVersion,
  type OmpTuiMessage,
  type OmpTuiSessionInfo,
  type TuiChatSource,
} from "./tui-chat-history.js";

export { OmpSubagentUnavailable, type OmpJournal, type OmpSubagentTarget } from "./omp-subagents.js";

interface Model {
  provider: string;
  id: string;
  name: string;
  input?: string[];
  reasoning?: boolean;
}
type DocumentSessionManager = DocumentModeSession["sessionManager"];

export interface OmpSessionManager extends DocumentSessionManager {
  getHeader(): { id: string; cwd?: string; origin?: string; parentSession?: string } | null;
  getSessionId(): string;
  getCwd(): string;
  setCwdWithoutRelocation(cwd: string): void;
  getEntries(): readonly { type: string; parentToolCallId?: string }[];
  getLeafId(): string | null;
  getLeafEntry(): { type: string; customType?: string; purpose?: string; parentId: string | null } | undefined;
  getSessionFile(): string | undefined;
  getSessionName(): string | undefined;
  buildSessionContext(options: { transcript: true }): {
    messages: readonly OmpTuiMessage[];
    models: Readonly<Record<string, string>>;
    configuredThinkingLevel?: string;
    thinkingLevel?: string;
  };
  getUsageStatistics(): OmpTokenStatistics;
  setSessionName(title: string, source: "user"): Promise<unknown>;
  isOwnedElsewhere(): boolean;
  dropSession(sessionPath: string): Promise<void>;
  ensureOnDisk(): Promise<void>;
  flush(): Promise<void>;
  close(): Promise<void>;
}
export interface Session extends DocumentModeSession, OmpInputSession {
  readonly settings: OmpRoleSettings;
  readonly asyncJobManager: { getJob?(id: string): OmpAsyncJob | undefined } | undefined;
  getAgentId?(): string | undefined;
  readonly isDisposed?: boolean;
  model?: Model;
  readonly thinkingLevel?: string;
  readonly messages: readonly OmpRateMessage[];
  sessionFile?: string;
  sessionManager: OmpSessionManager;
  modelRegistry: { getAvailable(): Model[]; find(provider: string, id: string): Model | undefined };
  configuredThinkingLevel(): string | undefined;
  getAvailableEffortSelectors(): readonly string[];
  promptSubagent?(agentId: string, text: string): Promise<boolean>;
  setClientBridge?(bridge: {
    capabilities: Record<string, never>;
    readonly deferAgentInitiatedTurns: boolean;
  }): void;
  subscribe(fn: (event: OmpEvent) => void): () => void;
  waitForIdle?(): Promise<void>;
  abort(): Promise<void>;
  dispose(): Promise<void>;
  setSessionName(title: string, source: "user"): Promise<boolean>;
  setModel(model: Model, role: string, options: { persist: boolean }): Promise<unknown>;
  setThinkingLevel(level: string, persist?: boolean): void;
  getPrewalkState(): unknown;
  getContextUsage(): { tokens: number | null; contextWindow: number } | undefined;
}
export interface SdkModules extends ReviewSdk, DocumentModeSdk, OmpSkillSdk {
  ComposerPredictionController?: OmpComposerPredictionController;
  loadSessionSettings(cwd: string, roles?: RoleModels): Promise<OmpRoleSettings>;
  resolveModelOverride(
    patterns: string[],
    registry: { getAvailable(): Model[] },
    settings: OmpRoleSettings,
  ): { model?: Model; thinkingLevel?: string };
  createAgentSession(options: Record<string, unknown>): Promise<{
    session: Session;
    subagentEventBus?: OmpSubagentEventBus;
  }>;
  AgentRegistry?: { global(): OmpAgentRegistry };
  EventBus: new () => OmpSubagentEventBus;
  getSessionsDir(): string;
  SessionManager: {
    create(cwd: string, sessionDir?: string): OmpSessionManager;
    listAll(): Promise<OmpTuiSessionInfo[]>;
    open(
      path: string,
      sessionDir?: undefined,
      storage?: undefined,
      options?: {
        throwIfMissing: true;
        readOnly?: boolean;
        runtimeOwnership?: boolean;
        suppressBreadcrumb?: boolean;
      },
    ): Promise<OmpSessionManager>;
    inMemory(cwd: string): OmpSessionManager;
  };
  getSupportedEfforts(model: Model): readonly string[];
  calculateTokensPerSecond(
    messages: readonly OmpRateMessage[],
    isStreaming: boolean,
  ): number | null;
}
interface OmpModelConfig {
  provider: string;
  model: string;
  thought: string;
  thoughtLevels: string[];
  modelSelection: ModelSelection;
}
function transcriptParentKey(scope: OmpTurn["scope"], sessionId: string, turnId: string): string {
  return "omp-turn-journal:" + JSON.stringify([scope, sessionId, turnId]);
}

export interface OmpTurn extends OmpInput {
  key: string;
  scope: "chat" | "aireq";
  cwd: string;
  signal: AbortSignal;
  options?: Record<string, unknown>;
  workMode?: AIReqDiscussionAgent;
  selection?: ModelSelection;
  roleModels?: RoleModels;
  tuiSource?: TuiChatSource;
  transcriptParent?: { sessionId: string; turnId: string };
  onChatWorkChanged?: () => void;
  isParentInUse?: () => boolean;
  writer?: OmpSessionManager;
  onSharedFile?: (source: TuiChatSource) => void;
  onSharedStatus?: (
    source: TuiChatSource & { file: string; nativeId: string; version: string },
    usage: SessionUsageState,
  ) => void;
  onReady?: (config: OmpModelConfig) => void;
  onSkillDelivered?: () => void;
  onText: (text: string) => void;
  onEvent?: (event: OmpEvent) => void;
  onSubagent?: (event: unknown) => void;
  onSubagentDirectoryChanged?: () => void;
  onScout?: (scout: ScoutUpdate, transcriptChanged?: boolean) => void;
  onUsage?: (usage: SessionUsageState) => void;
  onComposerPredictions?: (choices: readonly string[]) => void;
}

export interface OmpModelCatalogue {
  models: Model[];
  preferred?: ModelSelection;
}
interface ActiveSession {
  session: Session;
  input: OmpInputDispatch;
}
const viewInput = z.strictObject({ selection: modelSelectionSchema.nullable() }).optional();
const logger = createServiceLogger("omp");

function logStartupError(
  scope: OmpTurn["scope"],
  stage: "startup" | "cleanup",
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

export class OmpEngine implements WebModelSelectionService {
  private readonly catalogues = new Map<string, OmpModelCatalogue>();
  private defaultDirectory?: string;
  private live = new Map<string, ActiveSession>();
  private turns = new Map<string, Promise<string>>();
  private readonly subagents: OmpSubagents;
  private readonly reviews: OmpReviews;
  constructor(
    private sdk: SdkModules,
    private store: ProductionStore,
  ) {
    this.subagents = new OmpSubagents(sdk, store);
    this.reviews = new OmpReviews(sdk, store, (key) => this.subagents.getOwner(key));
  }
  tuiChatHistory(): TuiChatHistory {
    return new TuiChatHistory(this.sdk);
  }
  transcriptJournal(scope: OmpTurn["scope"], sessionId: string, turnId: string) {
    return this.store.get<OmpJournal>(transcriptParentKey(scope, sessionId, turnId));
  }
  async reviewSelection(cwd: string, slowOverride?: string): Promise<ModelSelection> {
    if (!this.catalogues.has(resolve(cwd))) await this.inspect(cwd, false);
    return this.reviews.selection(cwd, this.catalogue(cwd), slowOverride);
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
    return resetDiscussionJournal(this.store, this.subagents, key, (error) =>
      logStartupError("aireq", "cleanup", error),
    );
  }

  private async inspect(cwd: string, includeSkills: boolean) {
    // 探测使用 SDK 的内存会话。仅发送时才建立可恢复的 OMP 会话文件。
    const manager = this.sdk.SessionManager.inMemory(cwd);
    const { session } = await this.sdk.createAgentSession({
      cwd,
      sessionManager: manager,
      agentId: `zcode-probe-${manager.getSessionId()}`,
      enableMCP: false,
      enableLsp: false,
    });
    try {
      const model = session.model;
      const preferred = model ? { providerId: model.provider, modelId: model.id } : undefined;
      const models = [...session.modelRegistry.getAvailable()];
      if (model && !models.some((m) => m.provider === model.provider && m.id === model.id))
        models.push(model);
      this.catalogues.set(resolve(cwd), { models, preferred });
      if (!includeSkills) return [];
      return ompSkillSummaries(session);
    } finally {
      await session.dispose();
    }
  }
  async discover(cwd: string): Promise<void> {
    this.defaultDirectory = resolve(cwd);
    try {
      await this.inspect(cwd, false);
    } catch {
      // 区内目录、文档与评论可独立使用。SDK 缺少供应商配置时，仅禁用模型操作。
      logger.warn(
        undefined,
        "OMP model discovery unavailable; check the deployed provider configuration.",
      );
      this.catalogues.set(this.defaultDirectory, { models: [] });
    }
    const { preferred } = this.catalogue();
    setOmpDefaultModel(preferred && { ...preferred, reasoning: "default" });
  }
  async skills(cwd: string): Promise<SkillSummary[]> {
    try {
      return await this.inspect(cwd, true);
    } catch {
      throw modelUnavailable();
    }
  }
  private catalogue(cwd?: string): OmpModelCatalogue {
    return (
      this.catalogues.get(cwd ? resolve(cwd) : (this.defaultDirectory ?? "")) ?? { models: [] }
    );
  }
  supportsRoleModels(roles: RoleModels, cwd = this.defaultDirectory ?? ""): boolean {
    const { models } = this.catalogues.get(resolve(cwd)) ?? this.catalogue();
    const choices = models.map(({ provider, id }) => `${provider}/${id}`);
    return Object.values(roles).every((id) => id !== undefined && choices.includes(id));
  }
  private levels(model: Model) {
    return model.reasoning
      ? ["default", "off", "auto", ...this.sdk.getSupportedEfforts(model)]
      : ["default"];
  }
  config(selection?: ModelSelection, cwd?: string): OmpModelConfig | null {
    const { models, preferred } = this.catalogue(cwd);
    const wanted = selection ?? preferred;
    if (!wanted) return null;
    const model = models.find((m) => m.provider === wanted.providerId && m.id === wanted.modelId);
    if (!model) return null;
    const thought = wanted.options?.reasoningLevel ?? "default";
    const thoughtLevels = this.levels(model);
    if (!thoughtLevels.includes(thought)) return null;
    return {
      provider: model.provider,
      model: model.id,
      thought,
      thoughtLevels,
      modelSelection: wanted,
    };
  }
  async getView(
    input?: Parameters<WebModelSelectionService["getView"]>[0],
  ): Promise<WebModelSelectionView> {
    if (arguments.length > 1)
      throw Object.assign(new Error("模型目录查询最多接收一个参数。"), {
        code: "INVALID_ARGUMENT",
      });
    const { models, preferred } = this.catalogue();
    const wanted = viewInput.parse(input)?.selection ?? preferred;
    const effective = this.config(wanted)?.modelSelection;
    return {
      revision: 1,
      providers: [...new Set(models.map((m) => m.provider))].map((providerId) => ({
        providerId,
        providerName: providerId,
        config: {},
        models: models
          .filter((m) => m.provider === providerId)
          .map((m) => ({
            modelId: m.id,
            config: {
              properties: { inputFormat: { supportsImage: m.input?.includes("image") ?? false } },
              optionSpecs: { reasoningLevel: { values: this.levels(m) } },
            },
          })),
      })),
      ...(preferred && { preferredSelection: preferred }),
      effectiveSelection: effective ?? null,
      ...(!effective && {
        selectionIssue: !wanted
          ? "selection-missing"
          : models.some((m) => m.id === wanted.modelId && m.provider === wanted.providerId)
            ? "reasoning-level-not-supported"
            : "model-not-found",
      }),
    };
  }

  async steer(key: string, input: OmpInput, onDelivered: () => void): Promise<void> {
    const active = this.live.get(key);
    if (!active) throw new Error("OMP 会话尚未进入可引导状态。");
    await active.input.steer(input, () => this.live.get(key) === active, onDelivered);
  }
  deleteChat(sessionId: string, directory: string, source?: TuiChatSource) {
    return deleteChatJournal(this.sdk, this.store, this.subagents, sessionId, directory, source);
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
    // 同一 Web 父会话串行执行；它要么继续本身的 writer，要么在释放后重开。
    const previous = this.turns.get(turn.key);
    const result = previous
      ? previous.catch(() => {}).then(() => this.runSession(turn))
      : this.runSession(turn);
    this.turns.set(turn.key, result);
    const release = () => {
      if (this.turns.get(turn.key) === result) this.turns.delete(turn.key);
    };
    void result.then(release, release);
    return result;
  }
  private async runSession(turn: OmpTurn): Promise<string> {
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
    if (owner) this.subagents.resumeTurn(owner);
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
    let bus: OmpSubagentEventBus | undefined;
    let prePromptLeaf: string | null | undefined;
    if (owner) {
      ({ session, bus } = owner);
      if (turn.roleModels)
        session.settings.overrideModelRolesWhole(turn.roleModels, { untrusted: true });
    } else {
      try {
        // 两个原生文档模式沿用已有会话历史，工具使用当前项目根目录。
        if (turn.workMode && relative(manager.getCwd(), turn.cwd))
          manager.setCwdWithoutRelocation(turn.cwd);
        if (source?.file && source.version === (await tuiChatFileVersion(source.file)).key)
          prePromptLeaf = manager.getLeafId();
        ({ session, subagentEventBus: bus } = await this.sdk.createAgentSession({
          ...turn.options,
          cwd: turn.cwd,
          sessionManager: manager,
          settings:
            turn.options?.settings ??
            (await this.sdk.loadSessionSettings(turn.cwd, turn.roleModels)),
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
    const active = { session, input: new OmpInputDispatch(this.sdk, session, turn.signal) };
    const allocatedFile = session.sessionFile;
    const nativeId = manager.getHeader()?.id;
    owner ??= this.subagents.trackOwner(turn, session, bus, allocatedFile, nativeId);
    let prompted = false;
    const sharedWriter =
      source && allocatedFile && nativeId && turn.onSharedFile
        ? { root: source.root, file: allocatedFile, nativeId, publish: turn.onSharedFile }
        : undefined;
    const abort = () => {
      void session.abort().catch(() => {});
    };
    const stream = new OmpParentStream(this.sdk, active.input.delivered, (text) =>
      turn.onText(text),
    );
    let initialConfig: OmpModelConfig | undefined;
    const currentRate = (mainRate: number | undefined) => {
      if (!session.getVibeModeState()?.enabled) return mainRate;
      const registry = this.sdk.VibeSessionRegistry.global();
      const scope = registry.ownerScope(this.sdk.vibeParentSession(session));
      const workerIds = registry.listIdsByOwner(scope.ownerId);
      if (workerIds.length === 0) return mainRate;
      const agents = this.sdk.AgentRegistry?.global();
      if (!agents || !session.instanceKey) return undefined;
      // A Web process can host multiple "main" sessions. The SDK's interactive
      // aggregate uses only ownerId, so check the actual parent before reading rates.
      let total = 0;
      for (const id of workerIds) {
        const ref = agents.get(id);
        const worker = ref?.session;
        if (
          ref?.kind !== "sub" ||
          ref.parentSessionKey !== session.instanceKey ||
          !worker?.isStreaming
        )
          continue;
        total += this.sdk.calculateTokensPerSecond(worker.messages, true) ?? 0;
      }
      return total || mainRate;
    };
    const readUsage = (mainRate: number | undefined) => {
      const model = session.model;
      return projectOmpUsage(manager, {
        activeModel: model && { providerId: model.provider, modelId: model.id, name: model.name },
        activeMode: liveOmpMode(session),
        effectiveThinkingLevel: session.thinkingLevel,
        context: session.getContextUsage(),
        tokensPerSecond: currentRate(mainRate),
      });
    };
    const publishUsage = () => {
      if (
        turn.onUsage &&
        manager.getSessionFile() === allocatedFile &&
        manager.getHeader()?.id === nativeId
      )
        turn.onUsage(readUsage(stream.rate));
    };
    const unsubscribeSubagents = turn.onSubagent
      ? bus?.on("task:subagent:lifecycle", turn.onSubagent)
      : undefined;
    const requestedEffort = turn.selection
      ? (turn.selection.options?.reasoningLevel ?? "default")
      : undefined;
    let foregroundPrompt = false;
    const unsubscribe = session.subscribe((event) => {
      const skillMessage = active.input.observeSkillDelivery(event);
      if (turn.signal.aborted) {
        if (skillMessage) stream.observe(event);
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
      if (session.isStreaming) await session.waitForIdle?.();
      turn.signal.throwIfAborted();
      if (turn.selection) {
        const model = session.modelRegistry.find(turn.selection.providerId, turn.selection.modelId);
        if (!model) throw modelUnavailable();
        if (session.model?.id !== model.id || session.model.provider !== model.provider)
          await session.setModel(model, "default", { persist: false });
        if (requestedEffort && requestedEffort !== "default") {
          if (!session.getAvailableEffortSelectors().includes(requestedEffort))
            throw new Error("OMP 模型不支持所选思考档位。");
          session.setThinkingLevel(requestedEffort, false);
        }
      }
      turn.signal.throwIfAborted();
      // 文件路径由 SDK 分配，用于在同一部署恢复这条 Web 会话的原生历史。
      const configuredModel = session.model;
      if (!configuredModel) throw modelUnavailable();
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
      prompted = true;
      foregroundPrompt = true;
      try {
        await active.input.prompt(turn, turn.onSkillDelivered);
      } finally {
        foregroundPrompt = false;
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
                        const rate =
                          this.sdk.calculateTokensPerSecond(session.messages, false) ?? undefined;
                        void capture(readUsage(rate)).catch((error: unknown) =>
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
        if (owner) {
          if (completed && stream.reply.trim())
            this.subagents.predictAfterTurn(owner, turn.onComposerPredictions, sharedProjection);
          await this.subagents.finishTurn(turn.key, owner, completed);
          if (this.subagents.getOwner(turn.key) === owner) await sharedProjection?.publish();
        } else {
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
