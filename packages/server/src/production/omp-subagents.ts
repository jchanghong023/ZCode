import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { SubagentRow } from "@zcode/shared/zcode-protocol-v4";
import type { ProductionStore } from "../aireq/contract.js";
import { appendedLocalCommandOutput } from "./omp-child-command.js";
import { offerOmpComposerPrediction } from "./omp-composer-predictions.js";
import {
  deliverChildInput,
  OmpSubagentUnavailable,
  type OmpSubagentInput,
} from "./omp-child-input.js";
import type { OmpDocumentModeLease } from "./omp-discussion-turn.js";
import {
  getOwnedOmpChild,
  hasOmpChildRun,
  matchesParentJournal,
  nativeChildTerminalStatus,
  nativeRecord,
  ompHasPendingWork,
  projectOmpChildStatus,
  readOmpChildTranscriptState,
  scoutFile,
  scoutJournalStatus,
  watchChatWork,
  watchOmpChildStatus,
  type OmpAgentRef,
  type OmpAsyncJob,
  type OmpEvent,
  type OmpSubagentEventBus,
  type OmpWakeState,
} from "./omp-native-events.js";
import type { OmpTurn } from "./omp.js";
import type { SdkModules, Session } from "./omp-sdk.js";
import type { trackSharedProjection } from "./shared-chat-journal.js";
import { projectTranscript, type TuiChatSource } from "./tui-chat-history.js";
import { isResearchAgent, type ResearchAgentName } from "./research-agent.js";

export { OmpSubagentUnavailable, type OmpSubagentInput } from "./omp-child-input.js";

export type OmpJournal = { file: string; nativeId?: string };
export type SubagentAssignment = {
  agentId: string;
  parentToolCallId: string;
  ambiguous: boolean;
  scout?: boolean;
};

type ScoutAssignment = ScoutUpdate & { agentId: string; nativeId: string };
export type ScoutUpdate = {
  status: SubagentRow["status"];
  turnId: string;
  parentToolCallId: string;
  agent?: ResearchAgentName;
};

function scoutKey(sessionId: string, turnId: string, callId: string) {
  return "omp-scout:" + JSON.stringify([sessionId, turnId, callId]);
}

const scoutId = /^[A-Za-z0-9_-]+$/;

export interface OmpSubagentTarget extends SubagentAssignment {
  scope: OmpTurn["scope"];
  sessionId: string;
  journal: OmpJournal;
  tui: boolean;
}

interface OmpSubagentIdentity {
  agentId: string;
  rootSessionId: string;
  rootSessionFile: string;
  sessionId: string;
  sessionFile: string;
  leaf: string | null;
}

export interface OmpParentOwner {
  key: string;
  scope: OmpTurn["scope"];
  sessionId: string;
  nativeId: string;
  file: string;
  cwd: string;
  session: Session & OmpWakeState;
  bus?: OmpSubagentEventBus;
  children: Map<string, { parentToolCallId: string; status?: SubagentRow["status"] }>;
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

export function sameJournal(file: string, expected: string): Promise<boolean> | true {
  if (!relative(file, expected)) return true;
  return Promise.all([realpath(file), realpath(expected)]).then(
    ([current, bound]) => !relative(current, bound),
    () => false,
  );
}

export class OmpSubagents {
  private readonly owners = new Map<string, OmpParentOwner>();

  constructor(
    private readonly sdk: SdkModules,
    private readonly store: ProductionStore,
  ) {}

  getOwner(key: string) {
    return this.owners.get(key);
  }

  resumeTurn(owner: OmpParentOwner): void {
    owner.prediction?.cancel();
    delete owner.prediction;
    owner.active = true;
  }

  predictAfterTurn(
    owner: OmpParentOwner,
    publish: OmpTurn["onComposerPredictions"],
    sharedProjection: ReturnType<typeof trackSharedProjection> | undefined,
  ): void {
    offerOmpComposerPrediction(
      this.sdk.ComposerPredictionController,
      owner,
      publish,
      sharedProjection,
      () => this.finishTurn(owner.key, owner, true),
    );
  }

  trackOwner(
    turn: OmpTurn,
    session: Session,
    bus: OmpSubagentEventBus | undefined,
    file: string | undefined,
    nativeId: string | undefined,
  ) {
    const documentMode = turn.scope === "aireq" && turn.workMode !== undefined;
    if (
      !bus ||
      !file ||
      !nativeId ||
      !turn.transcriptParent ||
      (!documentMode && !session.promptSubagent)
    )
      return;
    const children: OmpParentOwner["children"] = new Map();
    const scouts = documentMode ? new Map<string, ScoutAssignment>() : undefined;
    const scoutFrames = documentMode ? new Map<string, SubagentRow["status"]>() : undefined;
    const offLifecycle = bus.on("task:subagent:lifecycle", (value) => {
      const frame = nativeRecord(value);
      if (typeof frame?.id !== "string") return;
      const status =
        typeof frame.status === "string" ? nativeChildTerminalStatus(frame.status) : undefined;
      if (
        scouts &&
        scoutFrames &&
        isResearchAgent(frame.agent) &&
        frame.parentToolCallId === undefined
      ) {
        const state = status ?? (frame.status === "started" ? "running" : undefined);
        if (
          !state ||
          !scoutId.test(frame.id) ||
          !this.isOwnerJournal(owner) ||
          typeof frame.sessionFile !== "string" ||
          relative(frame.sessionFile, scoutFile(file, frame.id))
        )
          return;
        const scout = scouts.get(frame.id) ?? this.findScout(owner, frame.id);
        if (scout) {
          if (status || (scout.status !== "unknown" && scout.status !== "running"))
            owner.scoutJobs?.delete(frame.id);
          if (scout.status !== "cancelled" || this.scoutJournal(owner, frame.id) !== "cancelled")
            this.updateScout(owner, scout, state);
        } else if (this.scoutJournal(owner, frame.id) && (status || !scoutFrames.has(frame.id))) {
          scoutFrames.set(frame.id, state);
        }
        return;
      }
      if (typeof frame.parentToolCallId !== "string") return;
      const previous = children.get(frame.id);
      if (!previous || previous.parentToolCallId !== frame.parentToolCallId || status)
        children.set(frame.id, { parentToolCallId: frame.parentToolCallId, status });
      turn.onChatWorkChanged?.();
    });
    const offMessages =
      scouts &&
      bus.on("task:subagent:event", (value) => {
        const frame = nativeRecord(value);
        const id = frame?.id;
        if (typeof id !== "string" || !this.isOwnerJournal(owner)) return;
        const scout = scouts.get(id);
        if (!scout || nativeRecord(frame?.event)?.type !== "message_end") return;
        const ref = this.nativeChild(owner, id);
        if (!ref?.sessionFile || relative(ref.sessionFile, scoutFile(file, id))) return;
        owner.onScout?.(scout, true);
      });
    const owner: OmpParentOwner = {
      key: turn.key,
      scope: turn.scope,
      sessionId: turn.transcriptParent.sessionId,
      nativeId,
      file,
      cwd: turn.cwd,
      session,
      bus,
      children,
      pendingChildren: new Map(),
      scouts,
      onScout: turn.onScout,
      scoutFrames,
      detach: () => {
        offLifecycle();
        offMessages?.();
        offRoster?.();
        offWork?.();
      },
      inUse: turn.isParentInUse ?? (() => false),
      active: true,
    };
    const offRoster = watchOmpChildStatus(
      this.sdk.AgentRegistry?.global(),
      owner,
      turn.onSubagentDirectoryChanged,
      () => this.isOwnerJournal(owner),
    );
    const offWork = watchChatWork(owner, turn.onChatWorkChanged, () =>
      this.disposeOwner(owner.key, owner, true),
    );
    this.owners.set(turn.key, owner);
    return owner;
  }

  private isOwnerJournal(owner: OmpParentOwner) {
    const manager = owner.session.sessionManager;
    return (
      !owner.session.isDisposed &&
      manager.getSessionFile() === owner.file &&
      manager.getHeader()?.id === owner.nativeId
    );
  }

  private scoutJournal(owner: OmpParentOwner, id: string) {
    const sdkOwner = this.sdk.VibeSessionRegistry.global().ownerScope(
      this.sdk.vibeParentSession(owner.session),
    );
    return scoutJournalStatus(
      owner.session.sessionManager.getEntries(),
      id,
      owner.nativeId,
      sdkOwner.ownerId,
    );
  }

  private findScout(owner: OmpParentOwner, id: string) {
    if (!this.scoutJournal(owner, id)) return;
    const prefix = "omp-scout:" + JSON.stringify([owner.sessionId]).slice(0, -1) + ",";
    let found: ScoutAssignment | undefined;
    for (const [, scout] of this.store.entries<ScoutAssignment>(prefix)) {
      if (scout.nativeId !== owner.nativeId || scout.agentId !== id) continue;
      if (found) return;
      found = scout;
    }
    if (found) owner.scouts?.set(id, found);
    return found;
  }

  private updateScout(
    owner: OmpParentOwner,
    scout: ScoutAssignment,
    status: ScoutUpdate["status"],
  ) {
    if (scout.status === status) return;
    scout.status = status;
    const { turnId, parentToolCallId } = scout;
    this.store.set(scoutKey(owner.sessionId, turnId, parentToolCallId), scout);
    owner.onScout?.(scout);
  }

  observeScoutTool(owner: OmpParentOwner, turn: OmpTurn, event: OmpEvent) {
    const { scouts, scoutFrames } = owner;
    const turnId = turn.transcriptParent?.turnId;
    if (
      !scouts ||
      !scoutFrames ||
      !turnId ||
      event.type !== "tool_execution_end" ||
      !event.toolCallId ||
      event.isError ||
      event.cancelled ||
      !this.isOwnerJournal(owner)
    )
      return;
    const details = nativeRecord(nativeRecord(event.result)?.details);
    if (
      event.toolName !== "vibe_spawn" &&
      event.toolName !== "vibe_wait" &&
      event.toolName !== "vibe_kill"
    )
      return;
    if (event.toolName === "vibe_kill") {
      const id = nativeRecord(details?.killed)?.id;
      if (
        typeof id === "string" &&
        scoutId.test(id) &&
        this.scoutJournal(owner, id) === "cancelled"
      ) {
        const scout = scouts.get(id) ?? this.findScout(owner, id);
        if (scout) this.updateScout(owner, scout, "cancelled");
      }
      return;
    }
    if (event.toolName === "vibe_wait") {
      const wait = nativeRecord(details?.wait);
      if (Array.isArray(wait?.settled))
        for (const value of wait.settled) {
          const item = nativeRecord(value);
          const id = item?.id;
          if (typeof id !== "string" || !scoutId.test(id)) continue;
          const scout = scouts.get(id) ?? this.findScout(owner, id);
          if (!scout || (scout.status !== "unknown" && scout.status !== "running")) continue;
          const status =
            item?.status === "cancelled"
              ? "cancelled"
              : typeof item?.status === "string"
                ? nativeChildTerminalStatus(item.status)
                : undefined;
          if (status && !(Array.isArray(wait.stillRunning) && wait.stillRunning.includes(id)))
            this.updateScout(owner, scout, status);
        }
      return;
    }
    const { cli: agent, id, jobId } = nativeRecord(details?.spawned) ?? {};
    if (
      !isResearchAgent(agent) ||
      typeof id !== "string" ||
      !scoutId.test(id) ||
      typeof jobId !== "string" ||
      !jobId ||
      scouts.has(id)
    )
      return;
    const journalStatus = this.scoutJournal(owner, id);
    if (!journalStatus) return;
    const key = scoutKey(owner.sessionId, turnId, event.toolCallId);
    if (this.store.get<ScoutAssignment>(key)) return;
    const nativeOwner = this.sdk.VibeSessionRegistry.global().ownerScope(
      this.sdk.vibeParentSession(owner.session),
    );
    const job = owner.session.asyncJobManager?.getJob?.(jobId);
    if (
      job?.id === jobId &&
      job.type === "task" &&
      job.ownerId === nativeOwner.ownerId &&
      job.agentId === id
    )
      (owner.scoutJobs ??= new Map()).set(id, job);
    const ref = this.nativeChild(owner, id);
    const running =
      ref?.status === "running" &&
      ref.sessionFile &&
      !relative(ref.sessionFile, scoutFile(owner.file, id));
    const status =
      journalStatus === "cancelled"
        ? journalStatus
        : (scoutFrames.get(id) ?? (running ? "running" : "unknown"));
    scoutFrames.delete(id);
    const scout = {
      turnId,
      parentToolCallId: event.toolCallId,
      status,
      agentId: id,
      nativeId: owner.nativeId,
      agent,
    };
    this.store.set(key, scout satisfies ScoutAssignment);
    scouts.set(id, scout);
    owner.onScout?.(scout);
  }

  scoutAssignment(sessionId: string, turnId: string, callId: string) {
    const scout = this.store.get<ScoutAssignment>(scoutKey(sessionId, turnId, callId));
    if (!scout || scout.status !== "running") return scout;
    for (const owner of this.owners.values()) {
      if (
        owner.sessionId === sessionId &&
        owner.nativeId === scout.nativeId &&
        owner.scouts?.has(scout.agentId) &&
        this.isOwnerJournal(owner)
      )
        return scout;
    }
    return { ...scout, status: "unknown" as const };
  }

  private closeScoutObservation(owner: OmpParentOwner) {
    if (!owner.scouts) return;
    for (const scout of owner.scouts.values()) {
      if (scout.status !== "unknown" && scout.status !== "running") continue;
      // A queued job can be cancelled before there is an executor frame or a readable child journal.
      const job = owner.scoutJobs?.get(scout.agentId);
      const terminal =
        job?.status === "cancelled"
          ? "cancelled"
          : job
            ? nativeChildTerminalStatus(job.status)
            : undefined;
      this.updateScout(owner, scout, terminal ?? "unknown");
    }
  }

  async finishTurn(key: string, owner: OmpParentOwner, completed: boolean) {
    owner.active = false;
    if (owner.prediction) return;
    // 浏览器刷新会短暂清空订阅，但 OMP 后台作业仍依赖同一个原生父会话。
    if (completed && this.isOwnerJournal(owner) && ompHasPendingWork(owner.session)) {
      if (owner.documentMode) this.keepScoutWarm(owner);
      return;
    }
    if (
      completed &&
      owner.documentMode &&
      owner.scouts &&
      owner.session.promptSubagent &&
      owner.session.setClientBridge &&
      this.isOwnerJournal(owner)
    ) {
      for (const id of owner.scouts.keys()) {
        const child = this.nativeChild(owner, id);
        if (
          child?.session ||
          child?.status === "parked" ||
          owner.scoutJobs?.get(id)?.status === "running"
        ) {
          this.keepScoutWarm(owner);
          return;
        }
      }
    }
    if (
      owner.scope === "chat" &&
      owner.inUse() &&
      owner.session.sessionManager.getSessionFile() === owner.file
    ) {
      for (const id of owner.children.keys()) {
        const child = this.nativeChild(owner, id);
        if (
          child &&
          !child.history?.readOnly &&
          child.status !== "aborted" &&
          (child.session || child.status === "parked")
        )
          return;
      }
    }
    await this.disposeOwner(key, owner);
  }

  private keepScoutWarm(owner: OmpParentOwner) {
    owner.documentMode?.keepWarm(
      () => this.disposeOwner(owner.key, owner),
      () => {
        if (ompHasPendingWork(owner.session)) return true;
        if (!owner.scouts) return false;
        for (const id of owner.scouts.keys()) {
          if (hasOmpChildRun(this.nativeChild(owner, id))) return true;
        }
        return false;
      },
    );
  }

  private readJournal(file: string) {
    return this.sdk.SessionManager.open(file, undefined, undefined, {
      readOnly: true,
      throwIfMissing: true,
      suppressBreadcrumb: true,
    });
  }

  private async canonicalJournal(scope: OmpTurn["scope"], file: string, tui: boolean) {
    const root = await realpath(
      tui ? this.sdk.getSessionsDir() : join(this.store.root, "omp-sessions", scope),
    );
    const actual = await realpath(file);
    const fromRoot = relative(root, actual);
    if (
      !fromRoot ||
      fromRoot === ".." ||
      fromRoot.startsWith(".." + sep) ||
      isAbsolute(fromRoot) ||
      !actual.endsWith(".jsonl") ||
      !(await stat(actual)).isFile()
    )
      return;
    return actual;
  }

  private async openSubagentTranscript(
    scope: OmpTurn["scope"],
    journal: OmpJournal,
    tui: boolean,
    assignment: SubagentAssignment,
  ) {
    // SDK AgentId 是 basename，而 RPC 名册 ID 永远不会进入文件路径。
    if (!/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(assignment.agentId)) return null;
    try {
      const parent = await this.canonicalJournal(scope, journal.file, tui);
      if (!parent) return null;
      const direct = join(parent.slice(0, -".jsonl".length), `${assignment.agentId}.jsonl`);
      const child = await realpath(direct);
      if (relative(direct, child)) return null;
      const childInfo = await stat(child);
      if (!childInfo.isFile()) return null;
      const parentManager = await this.readJournal(parent);
      let parentId: string;
      try {
        const header = parentManager.getHeader();
        if (!header || (journal.nativeId && header.id !== journal.nativeId)) return null;
        if (
          assignment.scout &&
          (assignment.ambiguous ||
            journal.nativeId !== header.id ||
            !scoutId.test(assignment.agentId) ||
            !scoutJournalStatus(parentManager.getEntries(), assignment.agentId, header.id))
        )
          return null;
        parentId = header.id;
      } finally {
        await parentManager.close();
      }
      const manager = await this.readJournal(child);
      let handedOff = false;
      try {
        const header = manager.getHeader();
        if (!header?.id || header.id === parentId || !header.parentSession) return null;
        if (!(await matchesParentJournal(header.parentSession, parentId, parent))) return null;
        let hasCallLink = false;
        for (const entry of manager.getEntries()) {
          if (entry.type !== "session_init" || entry.parentToolCallId === undefined) continue;
          if (entry.parentToolCallId !== assignment.parentToolCallId) return null;
          hasCallLink = true;
        }
        // 可重用的 AgentId 在缺少调用级凭据时无法安全绑定多个实际分配。
        if (!hasCallLink && assignment.ambiguous) return null;
        const identity: OmpSubagentIdentity = {
          agentId: assignment.agentId,
          rootSessionId: parentId,
          rootSessionFile: parent,
          sessionId: header.id,
          leaf: manager.getLeafId(),
          sessionFile: child,
        };
        handedOff = true;
        return { manager, identity, childInfo };
      } finally {
        if (!handedOff) await manager.close();
      }
    } catch {
      // 日志尚未落地、正在切换或不可读：只返回不可用，不传播含路径的 SDK 错误。
      return null;
    }
  }

  async readSubagentTranscript(target: OmpSubagentTarget) {
    const opened = await this.openSubagentTranscript(
      target.scope,
      target.journal,
      target.tui,
      target,
    );
    if (!opened) return null;
    const { manager, identity, childInfo } = opened;
    try {
      const live = readOmpChildTranscriptState((await this.targetOwner(target, identity))?.ref);
      const { rows } = projectTranscript(
        live?.messages ?? manager.buildSessionContext({ transcript: true }).messages,
        Math.max(0, Math.trunc(childInfo.birthtimeMs)),
        {
          childTranscript: true,
          showBashOutput: target.scope === "chat",
          live,
        },
      );
      return {
        rows,
        nativeId: identity.sessionId,
        live: live !== undefined,
        revision: Math.max(0, Math.trunc(childInfo.mtimeMs)),
      };
    } catch {
      return null;
    } finally {
      await manager.close().catch(() => {});
    }
  }

  private nativeChild(owner: OmpParentOwner, agentId: string) {
    return getOwnedOmpChild(this.sdk.AgentRegistry?.global(), owner, agentId);
  }

  private async targetOwner(target: OmpSubagentTarget, knownIdentity?: OmpSubagentIdentity) {
    let owner: OmpParentOwner | undefined;
    for (const candidate of this.owners.values()) {
      if (
        candidate.scope === target.scope &&
        candidate.sessionId === target.sessionId &&
        (target.scout ? candidate.scouts : candidate.children)?.get(target.agentId)
          ?.parentToolCallId === target.parentToolCallId &&
        (target.journal.nativeId === undefined || candidate.nativeId === target.journal.nativeId) &&
        !candidate.closing &&
        !candidate.session.isDisposed
      ) {
        owner = candidate;
        break;
      }
    }
    if (!owner) return;
    const identity = knownIdentity ?? (await this.subagentIdentity(target));
    if (
      !identity ||
      owner.closing ||
      owner.session.isDisposed ||
      owner.nativeId !== identity.rootSessionId ||
      !(await sameJournal(owner.file, identity.rootSessionFile))
    )
      return;
    const ref = this.nativeChild(owner, identity.agentId);
    if (!ref?.sessionFile || !(await sameJournal(ref.sessionFile, identity.sessionFile))) return;
    if (
      owner.closing ||
      owner.session.isDisposed ||
      this.nativeChild(owner, identity.agentId) !== ref
    )
      return;
    return { owner, identity, ref };
  }

  async subagentCapability(
    target: OmpSubagentTarget,
  ): Promise<{ canSend: boolean; status?: SubagentRow["status"] }> {
    const resolved = await this.targetOwner(target);
    if (!resolved) return { canSend: false };
    const { owner, ref } = resolved;
    const recorded = (target.scout ? owner.scouts : owner.children)?.get(target.agentId)?.status;
    const status = projectOmpChildStatus(ref, recorded, target.scout);
    return {
      canSend: this.canPromptChild(owner, ref, Boolean(target.scout)),
      ...(status ? { status } : {}),
    };
  }

  /** 可发送与发送共用同一门禁，已终止的子代理不能被当成未知回执结算。 */
  private canPromptChild(owner: OmpParentOwner, ref: OmpAgentRef, scout: boolean): boolean {
    return Boolean(
      owner.bus &&
      owner.session.promptSubagent &&
      (scout || !ref.history?.readOnly) &&
      ref.status !== "aborted" &&
      (ref.session || ref.status === "parked"),
    );
  }

  ownsParentWriter(scope: OmpTurn["scope"], sessionId: string, source: TuiChatSource): boolean {
    for (const owner of this.owners.values())
      if (
        owner.scope === scope &&
        owner.sessionId === sessionId &&
        owner.nativeId === source.nativeId &&
        source.file
      )
        return true;
    return false;
  }

  async releaseUnusedParent(scope: OmpTurn["scope"], sessionId: string): Promise<void> {
    for (const [key, owner] of this.owners)
      if (
        owner.scope === scope &&
        owner.sessionId === sessionId &&
        !owner.documentMode &&
        !owner.active &&
        !owner.inUse()
      )
        await this.disposeOwner(key, owner, true);
  }

  async disposeOwner(key: string, owner: OmpParentOwner, unusedOnly = false) {
    if (this.owners.get(key) !== owner) return;
    return (owner.closing ??= Promise.resolve().then(async () => {
      if (unusedOnly && (owner.active || owner.inUse() || ompHasPendingWork(owner.session))) {
        owner.closing = undefined;
        return;
      }
      owner.prediction?.cancel();
      delete owner.prediction;
      try {
        try {
          await owner.documentMode?.close();
        } finally {
          try {
            this.closeScoutObservation(owner);
          } finally {
            await owner.session.dispose();
          }
        }
      } finally {
        this.owners.delete(key);
        owner.detach();
        for (const gone of owner.pendingChildren.values()) gone();
        if (owner.scouts) for (const scout of owner.scouts.values()) owner.onScout?.(scout, true);
      }
    }));
  }

  async sendSubagentText(target: OmpSubagentTarget, text: string, input: OmpSubagentInput) {
    input.assertWritable?.();
    const resolved = await this.targetOwner(target);
    if (!resolved) throw new OmpSubagentUnavailable();
    const { owner, identity, ref } = resolved;
    const { session, bus, pendingChildren } = owner;
    if (
      !bus ||
      !this.canPromptChild(owner, ref, Boolean(target.scout)) ||
      pendingChildren.has(identity.agentId)
    )
      throw new OmpSubagentUnavailable();
    input.assertWritable?.();
    if (target.scout && !owner.active) this.keepScoutWarm(owner);
    const assignment = owner.children.get(identity.agentId);
    const liveTask =
      !target.scout &&
      assignment?.parentToolCallId === target.parentToolCallId &&
      assignment.status === undefined;

    const matchesChild = () =>
      this.isOwnerJournal(owner) &&
      this.nativeChild(owner, identity.agentId) === ref &&
      (!ref.session?.sessionFile || !relative(ref.session.sessionFile, identity.sessionFile));
    return deliverChildInput(
      identity.agentId,
      pendingChildren,
      {
        prompt: (text) => session.promptSubagent!(identity.agentId, text),
        subscribe: (listener) =>
          bus.on("task:subagent:event", (value) => {
            const frame = nativeRecord(value);
            const event = nativeRecord(frame?.event) as unknown as OmpEvent | undefined;
            if (event && frame?.id === identity.agentId && matchesChild()) listener(event);
          }),
        subscribeLocal: (listener) =>
          ref.session?.subscribe?.((event) => {
            if (matchesChild()) listener(event);
          }),
        ...(liveTask && {
          task: {
            subscribeEnd: (listener) =>
              bus.on("task:subagent:lifecycle", (value) => {
                const frame = nativeRecord(value);
                if (
                  frame?.id !== identity.agentId ||
                  frame.parentToolCallId !== target.parentToolCallId ||
                  typeof frame.sessionFile !== "string" ||
                  relative(frame.sessionFile, identity.sessionFile) ||
                  !this.isOwnerJournal(owner)
                )
                  return;
                const status =
                  typeof frame.status === "string"
                    ? nativeChildTerminalStatus(frame.status)
                    : undefined;
                if (status) listener(status === "cancelled");
              }),
            readAdmission: async (matches) => {
              const manager = await this.readJournal(identity.sessionFile);
              try {
                if (manager.getHeader()?.id !== identity.sessionId) return;
                const entries = manager.getBranchView();
                const leafIndex =
                  identity.leaf === null
                    ? -1
                    : entries.findIndex((entry) => nativeRecord(entry)?.id === identity.leaf);
                if (identity.leaf !== null && leafIndex < 0) return;
                for (let next = leafIndex + 1; next < entries.length; next++) {
                  const entry = nativeRecord(entries[next]);
                  if (entry?.type === "message" && matches(entry.message)) return true;
                }
              } finally {
                await manager.close();
              }
            },
          },
        }),
        readLocalOutput: async () => {
          if (!matchesChild()) return;
          const manager = await this.readJournal(identity.sessionFile);
          try {
            if (matchesChild() && manager.getHeader()?.id === identity.sessionId)
              return appendedLocalCommandOutput(manager.getBranchView(), identity.leaf);
          } finally {
            await manager.close();
          }
        },
        isStreaming: () =>
          Boolean(matchesChild() && (ref.status === "running" || ref.session?.isStreaming)),
        onLocalOutput: () => {
          const scout = owner.scouts?.get(identity.agentId);
          if (scout) owner.onScout?.(scout, true);
        },
      },
      text,
      input,
    );
  }

  private async subagentIdentity(
    target: OmpSubagentTarget,
  ): Promise<OmpSubagentIdentity | undefined> {
    const opened = await this.openSubagentTranscript(
      target.scope,
      target.journal,
      target.tui,
      target,
    );
    if (!opened) return;
    try {
      await opened.manager.close();
      return opened.identity;
    } catch {
      return;
    }
  }
}
