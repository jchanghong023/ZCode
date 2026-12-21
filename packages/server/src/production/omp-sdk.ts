import type { RoleModels } from "@zcode/shared/zcode-protocol-v4";
import type { OmpComposerPredictionController } from "./omp-composer-predictions.js";
import type {
  DocumentModeSdk,
  DocumentModeSession,
  DocumentVibeRegistry,
  VibeScope,
} from "./omp-document-mode.js";
import type {
  OmpAgentRegistry,
  OmpAsyncJob,
  OmpEvent,
  OmpRateMessage,
  OmpSubagentEventBus,
} from "./omp-native-events.js";
import type { OmpProviderUsageRegistry } from "./omp-provider-usage.js";
import type { ReviewSdk } from "./omp-review.js";
import type { OmpInputSession, OmpSkillSdk } from "./omp-skill-command.js";
import type { OmpTokenStatistics } from "./omp-usage.js";
import type { OmpTuiMessage, OmpTuiSessionInfo } from "./tui-chat-history.js";

export interface Model {
  provider: string;
  id: string;
  name: string;
  input?: string[];
  reasoning?: boolean;
  thinking?: { unverified?: boolean };
}

export type OmpAuthStorage = { close(): void };

export interface OmpRoleSettings {
  getModelRole(role: string): string | undefined;
  getGlobalModelRole(role: string): string | undefined;
  getProjectModelRole(role: string): string | undefined;
  getModelRoleProvenance(role: string): string;
  setModelRole(role: string, selector: string | undefined): void;
  setSessionModelPreset(preset: { preset: string } | undefined): void;
  getGlobalSettings(): { disabledProviders?: unknown[] };
  flush(): Promise<void>;
  cancelPendingSaves(): void;
  reloadFromDisk(options?: { includeParents: true }): Promise<void>;
}

type DocumentSessionManager = DocumentModeSession["sessionManager"];
type BranchEntry = ReturnType<DocumentSessionManager["getBranchView"]>[number] & {
  id: string;
  message?: OmpTuiMessage;
  customType?: string;
  attribution?: string;
  timestamp?: string;
  details?: unknown;
};

export interface OmpSessionManager extends DocumentSessionManager {
  getHeader(): { id: string; cwd?: string; origin?: string; parentSession?: string } | null;
  getSessionId(): string;
  getCwd(): string;
  setCwdWithoutRelocation(cwd: string): void;
  getEntries(): readonly { type: string; parentToolCallId?: string }[];
  getBranchView(): readonly BranchEntry[];
  getLeafId(): string | null;
  getLeafEntry():
    | { type: string; customType?: string; purpose?: string; parentId: string | null }
    | undefined;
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
  addDisposer?(dispose: () => void): void;
  getAgentId?(): string | undefined;
  readonly isDisposed?: boolean;
  model?: Model;
  readonly thinkingLevel?: string;
  readonly messages: readonly OmpRateMessage[];
  sessionFile?: string;
  sessionManager: OmpSessionManager;
  modelRegistry: Omit<OmpProviderUsageRegistry, "getAvailable"> & {
    getAvailable(kind?: "all"): Model[];
    find(provider: string, id: string): Model | undefined;
  };
  getAvailableModels(): Model[];
  configuredThinkingLevel(): string | undefined;
  getAvailableEffortSelectors(): readonly string[];
  resolveRoleModelWithThinking(role: string): {
    model?: Model;
    thinkingLevel?: string;
    explicitThinkingLevel: boolean;
  };
  promptSubagent?(agentId: string, text: string): Promise<boolean>;
  setClientBridge?(bridge: {
    capabilities: Record<string, never>;
    readonly deferAgentInitiatedTurns: boolean;
  }): void;
  subscribe(fn: (event: OmpEvent) => void): () => void;
  waitForIdle?(): Promise<void>;
  clearQueue?(options: { forInterrupt: boolean }): unknown;
  abort(options?: { reason: string }): Promise<void>;
  dispose(): Promise<void>;
  setSessionName(title: string, source: "user"): Promise<boolean>;
  setModelTemporary(model: Model): Promise<void>;
  setModel(model: Model, role: string, options: { persist: boolean }): Promise<unknown>;
  setThinkingLevel(level: string | undefined, persist?: boolean): void;
  getPrewalkState(): unknown;
  getContextUsage(): { tokens: number | null; contextWindow: number } | undefined;
}

export interface OmpSessionCommands {
  getAvailableCommands(): readonly { name: string; source: "builtin" | "skill" }[];
  submit(
    text: string,
    options: { isStillCurrent(): boolean },
  ): Promise<{ output: readonly string[]; failed?: boolean }>;
}

export interface SdkModules extends ReviewSdk, DocumentModeSdk, OmpSkillSdk {
  discoverAuthStorage?(
    agentDir: undefined,
    options: {
      cwd: string;
      settings: OmpRoleSettings;
      authStorageOptions?: {
        usageLogger: {
          debug(message: string, meta?: Record<string, unknown>): void;
          warn(message: string, meta?: Record<string, unknown>): void;
        };
      };
    },
  ): Promise<OmpAuthStorage>;
  createAuthStorageSettingsSync(
    session: Session,
    authStorage: OmpAuthStorage,
    modelRegistry: Session["modelRegistry"],
  ): void;
  bindSessionModelPreset(settings: OmpRoleSettings): void;
  VibeSessionRegistry: {
    global(): DocumentVibeRegistry & { hasActiveWork(scope: VibeScope): boolean };
  };
  createSessionCommands(
    session: Session,
    options: { confirmTeamExit(): boolean },
  ): Promise<OmpSessionCommands>;
  ComposerPredictionController?: OmpComposerPredictionController;
  ModelsConfigFile: { getMtimeMs(): number | null; invalidate(): void };
  getAgentDir(): string;
  withFileLock<T>(path: string, callback: () => Promise<T>): Promise<T>;
  disabledProvidersSetting: {
    get(settings: OmpRoleSettings): readonly string[];
    set(settings: OmpRoleSettings, values: readonly unknown[]): void;
  };
  loadSessionSettings(cwd: string, roles?: RoleModels): Promise<OmpRoleSettings>;
  replaceSessionRoles(settings: OmpRoleSettings, roles: RoleModels): void;
  getDefaultThinkingLevel(settings: OmpRoleSettings): string;
  builtinModelRoleIds: readonly string[];
  getKnownRoleIds(settings: OmpRoleSettings): string[];
  getRoleInfo(
    role: string,
    settings: OmpRoleSettings,
  ): {
    section: "chat" | "kind";
    accepts(model: Model): boolean;
  };
  resolveModelRoleValue(
    value: string,
    models: Model[],
    options: { settings: OmpRoleSettings },
  ): { model?: Model; thinkingLevel?: string; explicitThinkingLevel: boolean };
  resolveConfiguredThinkingLevel(model: Model, thought: string): string | undefined;
  newSessionThinkingLevel(
    model: Model,
    roleLevel: string | undefined,
    configuredDefault: string,
  ): string | undefined;
  resolveModelOverride(
    patterns: string[],
    registry: { getAvailable(): Model[] },
    settings: OmpRoleSettings,
  ): { model?: Model; thinkingLevel?: string; explicitThinkingLevel: boolean };
  createAgentSession(options: Record<string, unknown>): Promise<{
    session: Session;
    eventBus: OmpSubagentEventBus;
    subagentEventBus?: OmpSubagentEventBus;
  }>;
  AgentRegistry?: { global(): OmpAgentRegistry };
  EventBus: new () => OmpSubagentEventBus;
  SessionObserverRegistry: new () => {
    getSession(id: string): { kind: "main" | "subagent" } | undefined;
    onChange(listener: (kind: "main" | "reset" | "lifecycle" | "progress") => void): () => void;
    subscribeToEventBus(eventBus: OmpSubagentEventBus, subagentEventBus: OmpSubagentEventBus): void;
    dispose(): void;
  };
  isSessionTreeRef(ref: { sessionFile: string | null }, rootSessionFile: string): boolean;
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
