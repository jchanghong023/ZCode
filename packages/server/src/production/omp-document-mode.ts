import type { AIReqDiscussionAgent } from "@zcode/services/aireq";

type VibeState = { enabled: boolean; workModeId?: string };

export interface DocumentModeSession {
  readonly instanceKey?: string;
  readonly isDisposed?: boolean;
  readonly isStreaming?: boolean;
  readonly asyncJobManager: unknown;
  setClientBridge?(bridge: {
    capabilities: Record<string, never>;
    readonly deferAgentInitiatedTurns: boolean;
  }): void;
  readonly sessionManager: {
    getBranchView(): readonly { type: string; mode?: string; data?: Record<string, unknown> }[];
    appendModeChange(
      mode: "vibe",
      data: { workModeId: AIReqDiscussionAgent; previousTools: string[] },
    ): string;
    ensureOnDisk(): Promise<void>;
    flush(): Promise<void>;
  };
  getEnabledToolNames(): string[];
  getVibeModeState(): VibeState | undefined;
  getPlanModeState(): { enabled: boolean } | undefined;
  getGoalModeState(): { enabled: boolean; goal?: { status?: string } } | undefined;
  activateVibeTools(baseToolNames: string[], mode: AIReqDiscussionAgent): Promise<void>;
  deactivateVibeTools(toolNames: string[]): Promise<void>;
  setVibeModeState(
    state: { enabled: true; workModeId: AIReqDiscussionAgent } | undefined,
  ): Promise<void> | void;
  getSdkTeamWorkerReviveContext(): unknown;
}

type VibeParent = { parentSessionKey?: string; getSessionFile(): string | null };
export type VibeScope = { ownerId: string; parentSessionId: string; parentSessionFile: string | null };

export interface DocumentVibeRegistry {
  ownerScope(parent: VibeParent): VibeScope;
  listIdsByOwner(ownerId: string): string[];
  activateScope(scope: VibeScope): void;
  rehydrate(parent: VibeParent, revive: unknown): Promise<number>;
  suspendScope(scope: VibeScope, manager: unknown): Promise<number>;
}

export interface DocumentModeSdk {
  vibeParentSession(session: DocumentModeSession): VibeParent;
  parseWorkModeId(value: unknown): string | undefined;
  VibeSessionRegistry: { global(): DocumentVibeRegistry };
  createPersistedSubagentReviverFactory(context: unknown): unknown;
}

function publicModeError(message: string): Error {
  return Object.assign(new Error(message), { publicMessage: true });
}

export async function prepareDocumentMode(
  sdk: DocumentModeSdk,
  session: DocumentModeSession,
  mode: AIReqDiscussionAgent,
  signal: AbortSignal,
  foreground: () => boolean,
  reuseLease: boolean,
): Promise<(() => Promise<void>) | undefined> {
  session.setClientBridge?.({
    capabilities: {},
    get deferAgentInitiatedTurns() {
      return !foreground() || !session.isStreaming || signal.aborted;
    },
  });
  if (reuseLease && session.getVibeModeState()?.enabled && session.getVibeModeState()?.workModeId === mode)
    return;
  return enterNativeDocumentMode(sdk, session, mode, signal);
}

/** Attach the actual SDK document mode; the SDK owns its tools and file writes. */
export async function enterNativeDocumentMode(
  sdk: DocumentModeSdk,
  session: DocumentModeSession,
  mode: AIReqDiscussionAgent,
  signal: AbortSignal,
): Promise<() => Promise<void>> {
  if (sdk.parseWorkModeId(mode) !== mode)
    throw publicModeError(`当前 OMP SDK 不支持原生 ${mode} 工作模式。`);
  const manager = session.sessionManager;
  const branch = manager.getBranchView();
  let modeIndex = branch.length - 1;
  while (modeIndex >= 0 && branch[modeIndex]?.type !== "mode_change") modeIndex--;
  const saved = branch[modeIndex];
  const savedMode = saved?.mode === "vibe" ? saved.data?.workModeId : undefined;
  const restoring = savedMode === mode;
  // 旧红区会话也记录为 requirements。仅在同一已绑定方案会话中升级，保留原日志。
  const upgrading = mode === "solution" && savedMode === "requirements";
  const vibe = session.getVibeModeState();
  const goal = session.getGoalModeState();
  if (
    (vibe?.enabled &&
      vibe.workModeId !== mode &&
      !(upgrading && vibe.workModeId === "requirements")) ||
    session.getPlanModeState()?.enabled ||
    goal?.enabled ||
    goal?.goal?.status === "paused" ||
    (!restoring &&
      !upgrading &&
      (saved?.mode === "vibe" ||
        saved?.mode === "plan" ||
        saved?.mode === "goal" ||
        saved?.mode === "goal_paused"))
  )
    throw publicModeError(`当前 OMP 会话已处于其他工作模式，无法进入 ${mode}。`);
  signal.throwIfAborted();

  const parent = { ...sdk.vibeParentSession(session), parentSessionKey: session.instanceKey };
  const registry = sdk.VibeSessionRegistry.global();
  const scope = registry.ownerScope(parent);
  const previousTools = session.getEnabledToolNames();
  let suspension: Promise<void> | undefined;
  const suspend = () =>
    (suspension ??= registry.suspendScope(scope, session.asyncJobManager).then(() => {}));
  let installed = false;
  try {
    if (restoring || upgrading) {
      await registry.rehydrate(
        parent,
        sdk.createPersistedSubagentReviverFactory(session.getSdkTeamWorkerReviveContext()),
      );
      signal.throwIfAborted();
    }
    if (session.isDisposed) throw new Error("OMP 会话已关闭。");
    registry.activateScope(scope);
    await session.activateVibeTools(previousTools, mode);
    installed = true;
    signal.throwIfAborted();
    if (session.isDisposed) throw new Error("OMP 会话已关闭。");
    await session.setVibeModeState({ enabled: true, workModeId: mode });
    if (!restoring) {
      manager.appendModeChange("vibe", { workModeId: mode, previousTools });
      await manager.ensureOnDisk();
      await manager.flush();
    }
    return suspend;
  } catch (error) {
    try {
      await suspend();
    } finally {
      if (installed && !session.isDisposed) {
        await session.deactivateVibeTools(previousTools);
        await session.setVibeModeState(undefined);
      }
    }
    throw error;
  }
}
