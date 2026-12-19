import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { diagnosticError, type DiagnosticError } from "@zcode/services/logger";
import type { SubagentRow } from "@zcode/shared/zcode-protocol-v4";
import type { OmpParentOwner } from "./omp-turn.js";
import type { OmpTuiMessage } from "./tui-chat-history.js";
import { isOmpUserSkillMessage } from "./omp-skill-command.js";
import { isResearchAgent } from "./research-agent.js";

export interface OmpEvent {
  type: string;
  message?: {
    role: string;
    attribution?: string;
    timestamp?: number;
    model?: string;
    customType?: string;
    display?: boolean;
    excludeFromContext?: boolean;
    responseId?: string;
    content?: unknown;
    details?: unknown;
    duration?: number;
    stopReason?: string;
    errorMessage?: string;
    errorStatus?: number;
    usage?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  };
  assistantMessageEvent?: { type: string; contentIndex?: number; delta?: string; content?: string };
  toolCallId?: string;
  toolName?: string;
  args?: unknown;
  result?: unknown;
  partialResult?: unknown;
  isError?: boolean;
  cancelled?: boolean;
}

export interface OmpAsyncJob {
  id: string;
  type: string;
  status: "running" | "completed" | "failed" | "cancelled";
  ownerId?: string;
  agentId?: string;
  errorText?: string;
}

export interface OmpWakeState {
  readonly runStartedAt?: number;
  subscribeRunState?(listener: (state: "running" | "idle") => void): () => void;
  readonly hasPendingWake?: boolean;
  hasUnsettledAsyncJobTree?(): boolean;
  subscribeWakeState?(listener: () => void): () => void;
}

export function ompHasPendingWork(session: OmpWakeState): boolean {
  return session.hasPendingWake === true || session.hasUnsettledAsyncJobTree?.() === true;
}

export async function matchesParentJournal(reference: string, parentId: string, parent: string) {
  if (reference === parentId) return true;
  // 联接可保留本地绝对别名，但不能让日志中的引用触发 UNC、设备或备用数据流解析。
  if (process.platform === "win32") {
    if (!/^[a-z]:[\\/][^:]*$/i.test(reference)) return false;
    if (
      /(?:^|[\\/])(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:[.\\/]|$)/i.test(
        reference,
      )
    )
      return false;
  } else if (!isAbsolute(reference) || reference.startsWith("//")) {
    return false;
  }
  // parent 已按入口根校验；只比较文件身份，不打开引用所指的任何其他日志。
  return relative(parent, await realpath(reference)) === "";
}

export interface OmpSubagentEventBus {
  on(channel: string, listener: (data: unknown) => void): () => void;
}

export type OmpRateMessage = {
  role: string;
  timestamp?: number;
  duration?: number;
  usage?: { output?: number };
};

export interface OmpAgentRef {
  id: string;
  kind: string;
  parentSessionKey?: string;
  sessionFile: string | null;
  session: {
    readonly isStreaming?: boolean;
    readonly runStartedAt?: number;
    readonly sessionFile?: string;
    readonly messages: readonly OmpRateMessage[];
    readonly agent?: {
      readonly state: {
        readonly streamMessage?: OmpTuiMessage | null;
        readonly pendingToolCalls?: ReadonlySet<string>;
      };
    };
    buildTranscriptSessionContext?(options: { keepInFlightToolCalls: boolean }): {
      messages: readonly OmpTuiMessage[];
    };
    subscribe?(listener: (event: OmpEvent) => void): () => void;
    subscribeRunState?(listener: (state: "running" | "idle") => void): () => void;
  } | null;
  status: "running" | "idle" | "parked" | "aborted";
  history?: { rootSessionId?: string; readOnly?: boolean };
}

export interface OmpAgentRegistry {
  get(id: string): OmpAgentRef | undefined;
  list(): readonly OmpAgentRef[];
  onChange(listener: (event: { type: string; ref: OmpAgentRef }) => void): () => void;
}

type OmpChildOwner = { nativeId: string; session: { readonly instanceKey?: string } };

export function getOwnedOmpChild(
  registry: OmpAgentRegistry | undefined,
  owner: OmpChildOwner,
  agentId: string,
): OmpAgentRef | undefined {
  const ref = registry?.get(agentId);
  const key = owner.session.instanceKey;
  if (
    key &&
    ref?.kind === "sub" &&
    ref.parentSessionKey === key &&
    ref.history?.rootSessionId === owner.nativeId
  )
    return ref;
}

export function scoutFile(parent: string, id: string): string {
  return join(parent.slice(0, -".jsonl".length), `${id}.jsonl`);
}

export function hasOmpChildRun(ref: OmpAgentRef | undefined): boolean {
  const session = ref?.session;
  return session?.runStartedAt !== undefined || session?.isStreaming === true;
}

export function watchChatWork(
  owner: OmpParentOwner,
  changed: (() => void) | undefined,
  release: () => Promise<void>,
) {
  if (owner.scope !== "chat") return;
  const check = () => {
    changed?.();
    if (
      !owner.active &&
      !owner.inUse() &&
      !ompHasPendingWork(owner.session) &&
      !owner.hasTeamWork?.()
    )
      void release().catch(() => {});
  };
  const offWake = owner.session.subscribeWakeState?.(check);
  const offRun = owner.session.subscribeRunState?.(check);
  return () => {
    offWake?.();
    offRun?.();
  };
}

export function hasOmpBackgroundWork(
  owner: OmpParentOwner | undefined,
  registry: OmpAgentRegistry | undefined,
): boolean {
  if (owner?.scope !== "chat") return hasRunningOmpScout(owner, registry);
  const { session } = owner;
  if (
    session.isDisposed ||
    session.sessionManager.getSessionFile() !== owner.file ||
    session.sessionManager.getHeader()?.id !== owner.nativeId
  )
    return false;
  if (
    session.runStartedAt !== undefined ||
    ompHasPendingWork(session) ||
    owner.hasTeamWork?.() ||
    owner.pendingChildren.size
  )
    return true;
  for (const [id, child] of owner.children) {
    const ref = getOwnedOmpChild(registry, owner, id);
    if (ref && projectOmpChildStatus(ref, child.status, false) === "running") return true;
  }
  return false;
}

export function hasOmpOwnerWork(owner: OmpParentOwner, registry: OmpAgentRegistry | undefined) {
  return owner.scope === "chat"
    ? hasOmpBackgroundWork(owner, registry)
    : ompHasPendingWork(owner.session);
}

function hasRunningOmpScout(
  owner: OmpParentOwner | undefined,
  registry: OmpAgentRegistry | undefined,
): boolean {
  if (!owner?.scouts || owner.closing || owner.session.isDisposed) return false;
  const manager = owner.session.sessionManager;
  if (manager.getSessionFile() !== owner.file || manager.getHeader()?.id !== owner.nativeId)
    return false;
  for (const id of owner.scouts.keys()) {
    if (
      owner.scoutJobs?.get(id)?.status === "running" ||
      hasOmpChildRun(getOwnedOmpChild(registry, owner, id))
    )
      return true;
  }
  return false;
}

/** 只认子任务助手消息，不把分配参数、标题等辅助调用当成执行证据。 */
export function actualChildModel(messages: readonly Pick<OmpTuiMessage, "role" | "model">[]) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role !== "assistant") continue;
    const model = message.model?.trim();
    if (model) return /^[\p{L}\p{N}][\p{L}\p{N}_.+:-]{0,199}$/u.test(model) ? model : undefined;
  }
  return undefined;
}

export function modelFromChildEvent(event: unknown) {
  const source = nativeRecord(event);
  if (source?.type !== "message_start" && source?.type !== "message_end") return;
  const message = nativeRecord(source.message);
  if (message?.role === "assistant" && typeof message.model === "string")
    return actualChildModel([{ role: "assistant", model: message.model }]);
}

export function readOmpChildTranscriptState(ref: OmpAgentRef | undefined) {
  if (!hasOmpChildRun(ref)) return;
  const session = ref?.session;
  const state = session?.agent?.state;
  // 重开磁盘日志会过滤未配对结果的工具；运行中的原生视图可保留这些调用。
  return {
    messages: session?.buildTranscriptSessionContext?.({ keepInFlightToolCalls: true }).messages,
    message: state?.streamMessage,
    pendingToolCalls: state?.pendingToolCalls,
  };
}

export function projectOmpChildStatus(
  ref: OmpAgentRef,
  recorded: SubagentRow["status"] | undefined,
  scout: boolean | undefined,
): SubagentRow["status"] | undefined {
  // Task 收尾会停止转发子事件，Scout 的直接续聊也不经过原 Vibe 监视器。
  if (hasOmpChildRun(ref)) return "running";
  // 已结束的可恢复子会话可能仍被登记为 running；没有实际续聊时保留原分配结果。
  if (recorded === "success" || recorded === "failed" || recorded === "cancelled") return recorded;
  if (ref.status === "aborted") return "cancelled";
  if (ref.status === "running") return "running";
  return scout && recorded === "running" ? "unknown" : recorded;
}

export function watchOmpChildStatus<Scout extends { status: SubagentRow["status"] }>(
  registry: OmpAgentRegistry | undefined,
  owner: OmpChildOwner & {
    file: string;
    children: { has(id: string): boolean };
    scouts?: ReadonlyMap<string, Scout>;
    onScout?: (scout: Scout, transcriptChanged: true) => void;
    closing?: Promise<void>;
  },
  changed: (() => void) | undefined,
  ownsJournal: () => boolean,
): (() => void) | undefined {
  const onScout = owner.scouts && owner.onScout;
  if (!registry || (!changed && !onScout)) return;
  const pendingRunState = new Map<string, () => void>();
  const notify = (taskChanged: (() => void) | undefined, scout: Scout | undefined, id: string) => {
    taskChanged?.();
    if (scout && !owner.closing && owner.scouts?.get(id) === scout) {
      const ref = getOwnedOmpChild(registry, owner, id);
      const status = ref && projectOmpChildStatus(ref, scout.status, true);
      onScout?.(status ? { ...scout, status } : scout, true);
    }
  };
  const offRegistry = registry.onChange(({ type, ref }) => {
    if (type !== "status_changed" && type !== "removed") return;
    pendingRunState.get(ref.id)?.();
    pendingRunState.delete(ref.id);
    if (type === "removed") return;
    const taskChanged = changed && owner.children.has(ref.id) ? changed : undefined;
    const assignedScout = onScout && !owner.closing ? owner.scouts?.get(ref.id) : undefined;
    const scout =
      assignedScout && ref.sessionFile && !relative(ref.sessionFile, scoutFile(owner.file, ref.id))
        ? assignedScout
        : undefined;
    if (
      (!taskChanged && !scout) ||
      getOwnedOmpChild(registry, owner, ref.id) !== ref ||
      !ownsJournal()
    )
      return;
    // 登记状态可能早于原生启停；原生状态随后到达时，相同的登记值不会再发通知。
    const session = ref.session;
    const running = hasOmpChildRun(ref);
    const expected =
      ref.status === "running" && !running
        ? "running"
        : ref.status === "idle" && running
          ? "idle"
          : undefined;
    if (expected) {
      const offRunState = session?.subscribeRunState?.((state) => {
        if (state !== expected) return;
        offRunState?.();
        pendingRunState.delete(ref.id);
        if (
          getOwnedOmpChild(registry, owner, ref.id) === ref &&
          ref.session === session &&
          ownsJournal()
        )
          notify(taskChanged, scout, ref.id);
      });
      if (offRunState) pendingRunState.set(ref.id, offRunState);
    }
    notify(taskChanged, scout, ref.id);
  });
  return () => {
    offRegistry();
    for (const offRunState of pendingRunState.values()) offRunState();
  };
}

export interface OmpAssistantFailure {
  stopReason: "error" | "aborted";
  error: DiagnosticError;
}

export function ompAssistantFailure(message: unknown): OmpAssistantFailure | undefined {
  const { role, stopReason, errorMessage, errorStatus } = nativeRecord(message) ?? {};
  if (role !== "assistant" || (stopReason !== "error" && stopReason !== "aborted")) return;
  return {
    stopReason,
    error: diagnosticError({ status: errorStatus, message: errorMessage }),
  };
}

/** Accumulates the parent reply and delivery facts without owning the SDK subscription or session. */
export class OmpParentStream {
  #reply = "";
  #failure?: OmpAssistantFailure;
  #rate: number | undefined;

  constructor(
    private readonly rates: {
      calculateTokensPerSecond(
        messages: readonly OmpRateMessage[],
        isStreaming: boolean,
      ): number | null;
    },
    private readonly delivered: WeakMap<
      object,
      (message: NonNullable<OmpEvent["message"]>) => void
    >,
  ) {}

  get reply() {
    return this.#reply;
  }

  get failure() {
    return this.#failure;
  }

  get rate() {
    return this.#rate;
  }

  resetRate() {
    this.#rate = undefined;
  }

  observe(event: OmpEvent) {
    const { message } = event;
    if (event.type === "message_start") {
      if (message?.role === "assistant") {
        this.#reply = "";
        this.resetRate();
      } else if (message && (message.role === "user" || isOmpUserSkillMessage(message))) {
        const delivered = this.delivered.get(message);
        if (delivered) {
          this.delivered.delete(message);
          delivered(message);
        }
      }
    } else if (
      event.type === "message_update" &&
      event.assistantMessageEvent?.type === "text_delta"
    ) {
      this.#reply += event.assistantMessageEvent.delta ?? "";
    } else if (event.type === "message_end" && message?.role === "assistant") {
      this.#rate = this.rates.calculateTokensPerSecond([message], false) ?? undefined;
      this.#failure = ompAssistantFailure(message);
      if (Array.isArray(message.content)) {
        this.#reply = message.content
          .filter((block) => block?.type === "text")
          .map((block) => String(block.text))
          .join("");
      }
    }
  }
}

export function nativeRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

export function operatorText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return;
  let text = "";
  for (const item of content) {
    const block = nativeRecord(item);
    if (block?.type !== "text" || typeof block.text !== "string") return;
    text += block.text;
  }
  return text;
}

export function nativeChildTerminalStatus(status: string): SubagentRow["status"] | undefined {
  switch (status) {
    case "completed":
      return "success";
    case "failed":
      return "failed";
    case "aborted":
      return "cancelled";
  }
}

/** Vibe records identify the native root and worker, but do not carry the parent's tool-call ID. */
export function scoutJournalStatus(
  entries: readonly unknown[],
  id: string,
  nativeId: string,
  ownerId?: string,
) {
  let spawnOwner: string | undefined;
  let cancelled = false;
  for (const value of entries) {
    const entry = nativeRecord(value);
    if (entry?.type !== "custom" || entry.customType !== "vibe-session-lifecycle") continue;
    const data = nativeRecord(entry.data);
    if (
      data?.version !== 1 ||
      data.id !== id ||
      data.parentSessionId !== nativeId ||
      typeof data.ownerId !== "string" ||
      (ownerId !== undefined && data.ownerId !== ownerId)
    )
      continue;
    if (
      data.action === "spawn" &&
      isResearchAgent(data.cli) &&
      data.agent === data.cli &&
      data.childSessionFile === `${id}.jsonl`
    ) {
      spawnOwner = data.ownerId;
      cancelled = false;
    } else if (
      data.ownerId === spawnOwner &&
      data.action === "tombstone" &&
      data.reason === "explicit-kill"
    ) {
      cancelled = true;
    }
  }
  return spawnOwner === undefined ? undefined : cancelled ? "cancelled" : "unknown";
}
