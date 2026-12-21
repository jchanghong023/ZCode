import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { diagnosticOperationId } from "../diagnostic-operation.js";
import type { SessionUsageState } from "@zcode/shared/zcode-protocol-v4";
import {
  actualChildModel,
  hasOmpBackgroundWork,
  hasOmpOwnerWork,
  nativeRecord,
  ompAssistantFailure,
  operatorText,
  type OmpAgentRegistry,
  type OmpAssistantFailure,
  type OmpParentStream,
} from "./omp-native-events.js";
import { ompVibeWorkerRate, type OmpChatRates } from "./omp-rates.js";
import type { OmpSessionManager, SdkModules, Session } from "./omp-sdk.js";
import { journalInputIdentity } from "./omp-skill-command.js";
import type { OmpSubagentTarget } from "./omp-subagents.js";
import type { OmpParentOwner, OmpTurn, ScoutAssignment } from "./omp-turn.js";
import { liveOmpMode, projectOmpUsage } from "./omp-usage.js";
import { trackSharedProjection } from "./shared-chat-journal.js";
import { projectTranscript, type OmpTuiMessage } from "./tui-chat-history.js";

const turnLogger = createServiceLogger("omp");
const childLogger = createServiceLogger("omp-subagents");

type TurnStage =
  | "open-journal"
  | "load-role-settings"
  | "open-credentials"
  | "create-session"
  | "initialize-session"
  | "wait-idle"
  | "restore-team"
  | "select-model"
  | "persist-journal"
  | "switch-team"
  | "enter-document-mode"
  | "prompt"
  | "dispatch-skill";
export type TurnDiagnostic = { stage: TurnStage; logged: boolean };

type TurnLogContext = {
  scope: OmpTurn["scope"];
  transcriptParent?: { sessionId: string; turnId?: string };
};

export function logOmpOperation(
  turn: TurnLogContext,
  operation: string,
  stage: string,
  details: Partial<OmpAssistantFailure> & { reason?: string },
): void {
  turnLogger.warn(undefined, "OMP operation failed", {
    operation,
    stage,
    scope: turn.scope,
    sessionId: diagnosticOperationId(turn.transcriptParent?.sessionId),
    turnId: diagnosticOperationId(turn.transcriptParent?.turnId),
    ...details,
  });
}

export function turnFailure(turn: TurnLogContext, operation: string, stage: string, error: unknown) {
  logOmpOperation(turn, operation, stage, { error: diagnosticError(error) });
}

export function logTeamCommandIssue(
  turn: OmpTurn,
  operation: string,
  stage: TurnStage,
  failed: boolean | undefined,
  output: string,
): void {
  logOmpOperation(turn, operation, stage, {
    reason: failed ? "team-command-failed" : "team-state-unchanged",
    ...(failed && { error: diagnosticError(output) }),
  });
}

export function shouldRetainAireqOwner(
  owner: OmpParentOwner | undefined,
  turn: OmpTurn,
  registry: OmpAgentRegistry | undefined,
): boolean {
  return Boolean(
    owner?.scope === "aireq" &&
      turn.workMode !== undefined &&
      owner.session.getVibeModeState()?.workModeId === turn.workMode &&
      (hasOmpOwnerWork(owner, registry) || hasOmpBackgroundWork(owner, registry)),
  );
}

export async function disposeOmpSession(
  session: Session,
  fallbackCredentials?: { close(): void },
): Promise<void> {
  try {
    await session.dispose();
  } finally {
    const credentials = session.modelRegistry?.authStorage;
    if (credentials?.close) credentials.close();
    else fallbackCredentials?.close();
  }
}

export async function cleanupOmpTurn(
  turn: OmpTurn,
  operation: string,
  state: TurnDiagnostic,
  cleanup: (setStage: (stage: string) => void) => Promise<void>,
): Promise<void> {
  let stage = "cleanup";
  try {
    await cleanup((next) => {
      stage = next;
    });
  } catch (error) {
    turnFailure(turn, operation, stage, error);
    state.logged = true;
    throw error;
  }
}

type TurnProjectionWriter = {
  root: string;
  file: string;
  nativeId: string;
  publish: NonNullable<OmpTurn["onSharedFile"]>;
};

export function observeOmpTurnUsage(
  turn: OmpTurn,
  sdk: SdkModules,
  session: Session,
  manager: OmpSessionManager,
  stream: OmpParentStream,
  owner: OmpParentOwner | undefined,
  chatRates: OmpChatRates | undefined,
  file: string | undefined,
  nativeId: string | undefined,
) {
  const readRate = (mainRate: number | undefined) => {
    if (chatRates) return chatRates.read() ?? undefined;
    if (session.getVibeModeState()?.enabled) return ompVibeWorkerRate(sdk, session) ?? mainRate;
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
  let publishedRate: number | undefined;
  const publish = (rateOnly = false) => {
    if (session.isDisposed || manager.getSessionFile() !== file || manager.getHeader()?.id !== nativeId)
      return;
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
  if (chatRates) chatRates.onChange = () => publish(true);
  return {
    publish,
    trackProjection(writer: TurnProjectionWriter | undefined, leaf: string | null | undefined) {
      if (!writer || leaf === undefined) return;
      return trackSharedProjection(
        manager,
        {
          ...writer,
          publishStatus: turn.onSharedStatus,
          ...(owner && turn.onSharedStatus && {
            watchStatus: (capture: (usage: SessionUsageState) => Promise<void>) =>
              session.subscribe((event) => {
                if (
                  event.type !== "agent_end" ||
                  owner.active ||
                  owner.closing ||
                  manager.getSessionFile() !== file ||
                  manager.getHeader()?.id !== nativeId
                )
                  return;
                const mainRate = chatRates
                  ? undefined
                  : (sdk.calculateTokensPerSecond(session.messages, false) ?? undefined);
                void capture(readUsage(readRate(mainRate))).catch((error: unknown) =>
                  turnFailure(turn, "checkpoint-background", "persist-journal", error),
                );
              }),
          }),
        },
        leaf,
      );
    },
  };
}

export async function bindOmpStoredInputs(
  turn: OmpTurn,
  operation: string,
  manager: OmpSessionManager,
  nativeId: string,
  inputs: Map<object | string, NonNullable<OmpTurn["onUserMessageStored"]>>,
): Promise<void> {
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
    turnFailure(turn, operation, "bind-persisted-input", error);
  }
}

export function observeOmpChildFailures() {
  const failures = new Map<string, OmpAssistantFailure>();
  return {
    start(id: string) {
      failures.delete(id);
    },
    message(id: string, message: unknown) {
      const failure = ompAssistantFailure(message);
      if (failure?.stopReason === "error") failures.set(id, failure);
      else if (nativeRecord(message)?.role === "assistant") failures.delete(id);
    },
    report(
      owner: OmpParentOwner,
      id: string,
      operation: "scout" | "team-worker" | "task",
      callId?: string,
      turnId?: string,
    ) {
      childLogger.warn(undefined, "OMP child run failed", {
        operation,
        stage: "child-terminal",
        sessionId: diagnosticOperationId(owner.sessionId),
        nativeId: diagnosticOperationId(owner.nativeId),
        agentId: diagnosticOperationId(id),
        parentToolCallId: diagnosticOperationId(callId),
        turnId: diagnosticOperationId(turnId),
        reason: "child-failed",
        ...failures.get(id),
      });
      failures.delete(id);
    },
  };
}

export function logOmpScoutControlFailure(
  owner: OmpParentOwner,
  stage: string,
  turnId: string,
  callId: string,
  content: unknown,
): void {
  childLogger.warn(undefined, "OMP scout control failed", {
    operation: "scout",
    stage,
    sessionId: diagnosticOperationId(owner.sessionId),
    turnId: diagnosticOperationId(turnId),
    parentToolCallId: diagnosticOperationId(callId),
    error: diagnosticError(operatorText(content)),
  });
}

export function logOmpScoutFailure(owner: OmpParentOwner, scout: ScoutAssignment, stage: string, cause?: unknown) {
  childLogger.warn(undefined, "OMP child run failed", {
    operation: "scout",
    stage,
    sessionId: diagnosticOperationId(owner.sessionId),
    turnId: diagnosticOperationId(scout.turnId),
    agentId: diagnosticOperationId(scout.agentId),
    parentToolCallId: diagnosticOperationId(scout.parentToolCallId),
    reason: "child-failed",
    ...(cause !== undefined && { error: diagnosticError(cause) }),
  });
}

export function logOmpChildJournalFailure(target: OmpSubagentTarget, stage: string, error: unknown) {
  childLogger.warn(undefined, "OMP child journal failed", {
    operation: "subagent-journal",
    stage,
    sessionId: diagnosticOperationId(target.sessionId),
    agentId: diagnosticOperationId(target.agentId),
    parentToolCallId: diagnosticOperationId(target.parentToolCallId),
    error: diagnosticError(error),
  });
}

export function closeOmpChildJournal(
  manager: OmpSessionManager,
  target: OmpSubagentTarget,
  stage: "close-transcript" | "close-capability-journal",
) {
  return manager.close().catch((error: unknown) => logOmpChildJournalFailure(target, stage, error));
}

export function logOmpParentCleanupFailure(owner: OmpParentOwner, error: unknown): void {
  childLogger.warn(undefined, "OMP parent cleanup failed", {
    operation: "release-parent",
    stage: "dispose",
    sessionId: diagnosticOperationId(owner.sessionId),
    nativeId: diagnosticOperationId(owner.nativeId),
    error: diagnosticError(error),
  });
}

type ChildTranscript = {
  manager: OmpSessionManager;
  identity: { sessionId: string };
  childInfo: { birthtimeMs: number; mtimeMs: number };
};
type ChildTranscriptState = {
  messages?: readonly OmpTuiMessage[];
  message?: OmpTuiMessage | null;
  pendingToolCalls?: ReadonlySet<string>;
} | undefined;

export function projectOmpChildTranscript(
  { manager, identity, childInfo }: ChildTranscript,
  live: ChildTranscriptState,
  personal: boolean,
) {
  const { rows } = projectTranscript(
    live?.messages ?? manager.buildSessionContext({ transcript: true }).messages,
    Math.max(0, Math.trunc(childInfo.birthtimeMs)),
    {
      childTranscript: true,
      personal,
      filePreviewRoot: manager.getHeader()?.cwd,
      live,
    },
  );
  return {
    rows,
    nativeId: identity.sessionId,
    live: live !== undefined,
    revision: Math.max(0, Math.trunc(childInfo.mtimeMs)),
  };
}

export function projectOmpChildModel(live: ChildTranscriptState, manager: OmpSessionManager) {
  // 只取当前分支的助手消息；辅助调用另记为 model_usage，不参与选择。
  return (live?.message && actualChildModel([live.message])) || actualChildModel(
    live?.messages ?? manager.getBranchView().flatMap((entry) =>
      entry.type === "message" && entry.message ? [entry.message] : [],
    ),
  );
}
