// 真实 OMP 会话的 Web 投影：SQLite 快照、队列、行与原生写入水位。
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { resolve } from "node:path";
import { createUuid, type SkillSummary } from "@zcode/shared";
import type {
  ActiveWorkSummary,
  ConversationSnapshot,
  PlanState,
  QueueState,
  SessionControl,
  SessionErrorInfo,
  QueueItem,
  ReturnedConversationInput,
  RoleModels,
  SessionMetaState,
  SessionPhase,
  SessionUsageState,
  WireConversationRow,
} from "@zcode/shared/zcode-protocol-v4";

import type { AIReqNativeReviewWork } from "../aireq/contract.js";

export type WorkspaceRef = { workspacePath: string; workspaceIdentity?: string };

/** 稳定后端身份不含操作者或连接 ID；项目、会话和任务必须共用此规则。 */
function workspaceIdentityOf(workspacePath: string): string {
  return `workspace:${createHash("sha256").update(hostname()).update("\0").update(resolve(workspacePath)).digest("hex")}`;
}

export function workspaceKeyOf(ref: WorkspaceRef): string {
  // 路径型创建与带身份查询共用同一任务/topic，不依赖旧远程发现元信息。
  return ref.workspaceIdentity?.trim() || workspaceIdentityOf(ref.workspacePath);
}

export function workspaceRefOf(ref: WorkspaceRef): WorkspaceRef {
  return { workspacePath: ref.workspacePath, workspaceIdentity: workspaceKeyOf(ref) };
}

export type InputContext = { args: string } & (
  | { skill: SkillSummary; nativeSkillName?: never }
  | { nativeSkillName: string; skill?: never }
);

export type QueuedInput = {
  item: QueueItem;
  context?: InputContext;
  actor: string;
  documentReview?: AIReqNativeReviewWork;
};

export type ActiveTurn = {
  controller: AbortController;
  /** 接纳后到 SDK message_start 之前属于前台，不能当作已交付行或再次调度。 */
  pendingInput?: { actor: string; item: ReturnedConversationInput };
  work: ActiveWorkSummary & { foregroundExecutionId: string };
  documentReview?: boolean;
};

/** v4 conversation topic 的会话投影。 */
export interface SessionRecord {
  sessionId: string;
  workspaceKey: string;
  workspaceRef: WorkspaceRef;
  /** 原生草稿创建者不可由订阅或附件请求改写，防止猜测 ID 后认领他人草稿。 */
  draftCreatorActor?: string;
  /** 独立聊天的归组目录，服务端解析路径别名后保存。 */
  chatDirectory?: string;
  /** 首次初始化时冻结的可引用技能；目录更新不能泄漏进既有会话。 */
  skills: SkillSummary[];
  logEpoch: string;
  historyReset?: true;
  /** topic 帧水位；(fromSeq, toSeq] 记账。 */
  seq: number;
  revision: number;
  phase: SessionPhase;
  createdAt: number;
  lastActivityAt: number;
  meta: SessionMetaState;
  rows: WireConversationRow[];
  usage: SessionUsageState;
  plan: PlanState | null;
  /** 已接纳但尚未交付给运行中回合的输入。 */
  queuedInputs: QueuedInput[];
  /** 按原发送者隔离，等待各自的输入框确认恢复。 */
  returnedInputs?: Map<string, ReturnedConversationInput[]>;
  nextAdmissionSeq: number;
  activeTurn: ActiveTurn | null;
  /** 仅在进程内投影当前原生回合的建议，不进入 Web 会话历史。 */
  composerPrediction?: { turnId: string; choices: string[] };
  lastError?: SessionErrorInfo;
  nativeBindingApplied?: boolean;
  /** 显式选择覆盖会话的初始模型。 */
  explicitModelSelection?: boolean;
  /** 用户明确恢复目录默认，不再从同一原生日志继承过去执行所用的模型。 */
  useChatDefaultModel?: true;
  /** 会话配置由创建及后续带版本的模型命令更新。 */
  config: {
    provider: string;
    model: string;
    thought: string;
    thoughtLevels: string[];
    followupMode: "queue" | "guide";
    mode: string;
    roleModels?: RoleModels;
    modelSelection?: {
      providerId: string;
      modelId: string;
      options?: { reasoningLevel?: string };
    };
  };
}

/** 仅接收已判定应退回的用户输入；附件写入失败由调用方按在线或恢复事务语义处理。 */
export function returnInputToDraft(
  session: SessionRecord,
  actor: string,
  { sourceCommandId, text, attachments, conversationQuotes }: ReturnedConversationInput,
  available: ReadonlyMap<string, { returnedToDraft?: true }>,
  persistAttachment: (ref: string) => void,
): void {
  // 先登记正文与引用：附件状态写入故障不得吞掉已接纳输入的退回内容。
  const returned = (session.returnedInputs ??= new Map<string, ReturnedConversationInput[]>());
  let inputs = returned.get(actor);
  if (!inputs) {
    inputs = [];
    returned.set(actor, inputs);
  }
  inputs.push({ sourceCommandId, text, attachments, conversationQuotes });
  for (const { ref } of attachments) {
    const attachment = available.get(ref);
    if (!attachment) continue;
    attachment.returnedToDraft = true;
    persistAttachment(ref);
  }
}

export class SessionRuntime {
  readonly sessions = new Map<string, SessionRecord>();

  newSessionId(): string {
    return `sess_${createUuid()}`;
  }

  newLogEpoch(): string {
    return `epoch-${createUuid()}`;
  }
}

// ── 会话快照构造 ──

const SNAPSHOT_TAIL_WINDOW_ROWS = 60;

function projectSessionControl(session: SessionRecord): SessionControl {
  const work = session.activeTurn?.work;
  const stopping = session.activeTurn?.controller.signal.aborted === true;
  return {
    phase: session.phase,
    sessionEnded: session.phase === "completedSuccess" || session.phase === "completedInterrupted",
    canStop: work !== undefined && !stopping,
    stopState: stopping ? "stopping" : work ? "stoppable" : "idle",
    stopTargetKind: work ? "assistant" : "unknown",
    activeWorks: work ? [work] : [],
    lastError: session.lastError ?? null,
    apiRetry: null,
  };
}

export function projectSessionQueue(session: SessionRecord): QueueState {
  return {
    items: session.queuedInputs.map(({ item }, queuePosition) => ({
      ...item,
      order: { admissionSeq: item.order.admissionSeq, queuePosition },
    })),
    autoDrain: true,
  };
}

export function projectSessionConfig(session: SessionRecord): ConversationSnapshot["config"] {
  if (session.explicitModelSelection) return { ...session.config, modelOverridden: true };
  if (session.useChatDefaultModel) return { ...session.config, modelOverridden: false };
  return session.config;
}

export function projectSessionExecution(
  session: SessionRecord,
  switchModelConfigAllowed: boolean,
): Pick<ConversationSnapshot, "control" | "availability" | "inputRouting" | "queue"> {
  const control = projectSessionControl(session);
  const unsupported = {
    allowed: false,
    reasonCode: "fault.command.capabilityUnsupported",
  } as const;
  return {
    queue: projectSessionQueue(session),
    control,
    availability: {
      fork: { allowed: false, reasonCode: "fault.command.capabilityUnsupported" },
      compact: { allowed: false, reasonCode: "fault.command.capabilityUnsupported" },
      switchModelConfig: switchModelConfigAllowed ? { allowed: true } : unsupported,
      setFollowupMode: unsupported,
      queueEdit: unsupported,
      sendQueuedNow: unsupported,
      pauseGoal: { allowed: false, reasonCode: "guard.goal.inactive" },
      resumeGoal: { allowed: false, reasonCode: "guard.goal.inactive" },
    },
    inputRouting:
      control.stopState === "stopping"
        ? { mode: "reject", reasonCode: "guard.session.busy" }
        : { mode: session.activeTurn ? "streamingChoice" : "startNow" },
  };
}

/** 由权威会话状态构造 conversation snapshot（尾窗 60 行）。 */
export function buildConversationSnapshot(
  session: SessionRecord,
  switchModelConfigAllowed = true,
): ConversationSnapshot {
  return {
    protocolVersion: 1,
    sessionId: session.sessionId,
    logEpoch: session.logEpoch,
    historyReset: session.historyReset,
    seq: session.seq,
    revision: session.revision,
    ...projectSessionExecution(session, switchModelConfigAllowed),
    meta: session.meta,
    config: projectSessionConfig(session),
    modelTransition: null,
    usage: session.usage,
    composerPredictions:
      session.phase === "completedSuccess" ? session.composerPrediction?.choices : undefined,
    pendingInteractions: [],
    pendingCommands: [],
    backgroundWorks: [],
    goal: null,
    plan: session.plan,
    workspaceHookAdmission: null,
    workspaceMcpAdmission: null,
    rows: {
      window: session.rows.slice(-SNAPSHOT_TAIL_WINDOW_ROWS),
      totalCount: session.rows.length,
      firstRowId: session.rows.length > 0 ? session.rows[0]!.rowId : null,
    },
  };
}

/** draft 会话不进入任务列表（真实 CLI：draft 为纯内存态，不落 tasks-index）。 */
export function isListedSession(session: SessionRecord): boolean {
  return session.phase !== "draft";
}
