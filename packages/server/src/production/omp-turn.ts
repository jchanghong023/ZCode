import type { AIReqDiscussionAgent } from "@zcode/services/aireq";
import type { ModelSelection } from "@zcode/shared/model-selection";
import type { RoleModels, SessionUsageState, SubagentRow } from "@zcode/shared/zcode-protocol-v4";
import type { OmpDocumentModeLease } from "./omp-discussion-turn.js";
import type { OmpModelConfig } from "./omp-models.js";
import type { OmpEvent, OmpSubagentEventBus, OmpAsyncJob, OmpWakeState } from "./omp-native-events.js";
import type { OmpChatRates } from "./omp-rates.js";
import type { OmpSessionCommands, OmpSessionManager, Session } from "./omp-sdk.js";
import type { OmpInput, OmpInputDispatch } from "./omp-skill-command.js";
import type { ResearchAgentName } from "./research-agent.js";
import type { TuiChatSource } from "./tui-chat-history.js";

export interface ActiveSession {
  switching?: Promise<void>;
  session: Session;
  input: OmpInputDispatch;
  turn: Pick<OmpTurn, "scope" | "transcriptParent" | "signal">;
  userMessages?: Map<object | string, NonNullable<OmpTurn["onUserMessageStored"]>>;
}

export type TeamCommands = {
  commands: OmpSessionCommands;
  confirmExit?: () => boolean;
};

export interface OmpTurn extends OmpInput {
  key: string;
  scope: "chat" | "aireq";
  cwd: string;
  signal: AbortSignal;
  options?: Record<string, unknown>;
  workMode?: AIReqDiscussionAgent;
  selection?: ModelSelection;
  useChatDefaultModel?: boolean;
  roleModels?: RoleModels;
  personalChat?: boolean;
  managedDiscussion?: true;
  expectedTeamEnabled?: boolean;
  expectedTeamEntryId?: string;
  onTeamState?: (enabled: boolean, entryId?: string) => void;
  onTeamTaskDelivered?: () => void;
  tuiSource?: TuiChatSource;
  transcriptParent?: { sessionId: string; turnId: string };
  canPublishFile?: () => boolean;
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
  onUserMessageStored?: (nativeId: string, entryId: string) => void;
  onEvent?: (event: OmpEvent) => void;
  onChildModel?: (
    call: string | undefined,
    id: string,
    model: string,
    scout: boolean,
    nativeId: string,
  ) => void;
  onWorker?: (id: string, agent: string, status: SubagentRow["status"], nativeId: string) => void;
  onSubagent?: (event: unknown) => void;
  onSubagentDirectoryChanged?: () => void;
  onScout?: (scout: ScoutUpdate, transcriptChanged?: boolean) => void;
  onUsage?: (usage: SessionUsageState) => void;
  onBackgroundUsage?: (usage: SessionUsageState, nativeId: string) => void;
  onComposerPredictions?: (choices: readonly string[]) => void;
}

export type OmpTeamResult = {
  enabled: boolean;
  entryId?: string;
  needsConfirmation: boolean;
  output: string;
};

export type ScoutAssignment = ScoutUpdate & { agentId: string; nativeId: string };
export type ScoutUpdate = {
  status: SubagentRow["status"];
  turnId: string;
  parentToolCallId: string;
  agent?: ResearchAgentName;
};

export interface OmpParentOwner {
  key: string;
  scope: OmpTurn["scope"];
  sessionId: string;
  turnId?: string;
  nativeId: string;
  file: string;
  cwd: string;
  session: Session & OmpWakeState;
  bus?: OmpSubagentEventBus;
  children: Map<string, {
    parentToolCallId?: string;
    status?: SubagentRow["status"];
    turnId?: string;
  }>;
  onWorker?: OmpTurn["onWorker"];
  onChildModel?: OmpTurn["onChildModel"];
  onSubagentLifecycle?: OmpTurn["onSubagent"];
  hasTeamWork?(): boolean;
  chatRates?: OmpChatRates;
  scouts?: Map<string, ScoutAssignment>;
  scoutFrames?: Map<string, SubagentRow["status"]>;
  scoutJobs?: Map<string, OmpAsyncJob>;
  onScout?: OmpTurn["onScout"];
  documentMode?: OmpDocumentModeLease;
  pendingChildren: Map<string, () => void>;
  detach(): void;
  inUse(): boolean;
  active: boolean;
  closing?: Promise<void>;
  prediction?: { cancel(): void };
}
