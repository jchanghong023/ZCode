import { relative } from "node:path";
import {
  scoutId,
  openSubagentTranscript,
  sameJournal,
  type OmpSubagentIdentity,
} from "./omp-child-journal.js";
import type { SubagentRow } from "@zcode/shared/zcode-protocol-v4";
import type { InstanceStore } from "./instance-store.js";
import { offerOmpComposerPrediction } from "./omp-composer-predictions.js";
import { preloadOwnerAssignments } from "./omp-owner-assignments.js";
import {
  actualChildModel,
  modelFromChildEvent,
  getOwnedOmpChild,
  hasOmpBackgroundWork,
  hasOmpOwnerWork,
  hasOmpChildRun,
  nativeChildTerminalStatus,
  nativeRecord,
  ompHasPendingWork,
  projectOmpChildStatus,
  readOmpChildTranscriptState,
  scoutFile,
  scoutJournalStatus,
  watchDiscussionWork,
  watchOmpChildStatus,
  type OmpEvent,
  type OmpSubagentEventBus,
} from "./omp-native-events.js";
import type { OmpTurn, OmpParentOwner, ScoutUpdate, ScoutAssignment } from "./omp-turn.js";
import type { SdkModules, Session } from "./omp-sdk.js";
import {
  closeOmpChildJournal,
  disposeOmpSession,
  logOmpChildJournalFailure,
  logOmpParentCleanupFailure,
  logOmpScoutControlFailure,
  logOmpScoutFailure,
  observeOmpChildFailures,
  projectOmpChildModel,
  projectOmpChildTranscript,
} from "./omp-runtime-observations.js";
import { isResearchAgent } from "./research-agent.js";

export type OmpJournal = { file: string; nativeId?: string; recordedPath?: string };
export type SubagentAssignment = {
  agentId: string;
  parentToolCallId?: string;
  ambiguous: boolean;
  scout?: boolean;
};

function scoutKey(sessionId: string, turnId: string, callId: string) {
  return "omp-scout:" + JSON.stringify([sessionId, turnId, callId]);
}

export interface OmpSubagentTarget extends SubagentAssignment {
  scope: OmpTurn["scope"];
  sessionId: string;
  journal: OmpJournal;
  managedDiscussion?: true;
}

export class OmpSubagents {
  private readonly owners = new Map<string, OmpParentOwner>();

  constructor(
    private readonly sdk: SdkModules,
    private readonly store: InstanceStore,
  ) {}

  getOwner(key: string) {
    return this.owners.get(key);
  }

  *activeTaskKeys(): Iterable<string> {
    if (!this.owners.size) return;
    const registry = this.sdk.AgentRegistry?.global();
    for (const [key, owner] of this.owners) {
      if (
        owner.active ||
        hasOmpOwnerWork(owner, registry) ||
        hasOmpBackgroundWork(owner, registry)
      )
        yield key;
    }
  }

  async stop(): Promise<void> {
    const results = await Promise.allSettled(
      Array.from(this.owners, ([key, owner]) => this.disposeOwner(key, owner)),
    );
    const errors = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, "无法释放 OMP 会话写入权。");
  }

  resumeTurn(owner: OmpParentOwner, turn: OmpTurn): void {
    if (turn.onWorker) owner.onWorker = turn.onWorker;
    if (turn.onChildModel) owner.onChildModel = turn.onChildModel;
    if (turn.onScout) owner.onScout = turn.onScout;
    owner.onSubagentLifecycle = turn.onSubagent;
    owner.onBackgroundEvent = turn.onBackgroundEvent;
    owner.prediction?.cancel();
    delete owner.prediction;
    owner.active = true;
    owner.turnId = turn.transcriptParent?.turnId;
  }

  predictAfterTurn(
    owner: OmpParentOwner,
    publish: OmpTurn["onComposerPredictions"],
  ): void {
    offerOmpComposerPrediction(
      this.sdk.ComposerPredictionController,
      owner,
      publish,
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
    if (!bus || !file || !nativeId || !turn.transcriptParent) return;
    const registry = this.sdk.AgentRegistry?.global();
    const children: OmpParentOwner["children"] = new Map();
    const scouts = documentMode ? new Map<string, ScoutAssignment>() : undefined;
    const scoutFrames = documentMode ? new Map<string, SubagentRow["status"]>() : undefined;
    const failures = observeOmpChildFailures();
    const offLifecycle = bus.on("task:subagent:lifecycle", (value) => {
      const frame = nativeRecord(value);
      if (typeof frame?.id !== "string") return;
      owner.onSubagentLifecycle?.(value);
      if (frame.status === "started") failures.start(frame.id);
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
          if (scout.status !== "cancelled" || this.scoutJournal(owner, frame.id) !== "cancelled") {
            if (state === "failed" && scout.status !== "failed")
              failures.report(owner, frame.id, "scout", scout.parentToolCallId, scout.turnId);
            this.updateScout(owner, scout, state);
          }
        } else if (this.scoutJournal(owner, frame.id) && (status || !scoutFrames.has(frame.id))) {
          scoutFrames.set(frame.id, state);
        }
        return;
      }
      const previous = children.get(frame.id);
      // eval/workpool 的真实分配没有父工具 ID。只接纳当前父日志的直接子会话，
      // 订阅跟随原生父会话，不能在前台回复结束时漏掉后来取得空位的工作者。
      if (frame.parentToolCallId === undefined && owner.scope === "chat") {
        if (
          !owner.onWorker ||
          previous?.parentToolCallId ||
          typeof frame.agent !== "string" ||
          typeof frame.sessionFile !== "string" ||
          !scoutId.test(frame.id) ||
          relative(frame.sessionFile, scoutFile(file, frame.id)) ||
          !this.isOwnerJournal(owner) ||
          (!status && frame.status !== "started")
        )
          return;
        if (!previous && !this.nativeChild(owner, frame.id)) return;
        if (status === "failed" && previous?.status !== "failed")
          failures.report(owner, frame.id, "team-worker");
        children.set(frame.id, { status });
        owner.onWorker(frame.id, frame.agent, status ?? "running", nativeId);
        turn.onChatWorkChanged?.();
        return;
      }
      if (typeof frame.parentToolCallId !== "string") return;
      const sameAssignment = previous?.parentToolCallId === frame.parentToolCallId;
      const turnId =
        sameAssignment ? previous?.turnId :
          frame.status === "started" && owner.active ? owner.turnId : undefined;
      if (
        status === "failed" &&
        (!sameAssignment || previous?.status !== "failed") &&
        this.isOwnerJournal(owner)
      )
        failures.report(owner, frame.id, "task", frame.parentToolCallId, turnId);
      if (!sameAssignment || status)
        children.set(frame.id, { parentToolCallId: frame.parentToolCallId, status, turnId });
      turn.onChatWorkChanged?.();
    });
    const models = new Map<string, string>();
    const offMessages = bus.on("task:subagent:event", (value) => {
      const frame = nativeRecord(value);
      const id = frame?.id;
      if (typeof id !== "string" || !this.isOwnerJournal(owner)) return;
      const event = nativeRecord(frame?.event);
      if (event?.type !== "message_start" && event?.type !== "message_end") return;
      const scout = scouts?.get(id);
      const task = children.get(id);
      if (!task && !scout) return;
      const ref = this.nativeChild(owner, id);
      if (!ref?.sessionFile || relative(ref.sessionFile, scoutFile(file, id))) return;
      if (event.type === "message_end") failures.message(id, event.message);
      const model = modelFromChildEvent(event);
      const call = scout?.parentToolCallId ?? task?.parentToolCallId;
      if (model && (call || task)) {
        const key = JSON.stringify([call, id]);
        if (models.get(key) !== model) {
          models.set(key, model);
          owner.onChildModel?.(call, id, model, Boolean(scout), nativeId);
        }
      }
      if (!scout || event.type !== "message_end") return;
      owner.onScout?.(scout, true);
    });
    const owner: OmpParentOwner = {
      key: turn.key,
      scope: turn.scope,
      sessionId: turn.transcriptParent.sessionId,
      turnId: turn.transcriptParent.turnId,
      nativeId,
      file,
      cwd: turn.cwd,
      session,
      bus,
      children,
      onWorker: turn.onWorker,
      onChildModel: turn.onChildModel,
      onSubagentLifecycle: turn.onSubagent,
      onBackgroundEvent: turn.onBackgroundEvent,
      scouts,
      onScout: turn.onScout,
      scoutFrames,
      detach: () => {
        owner.chatRates?.dispose();
        offLifecycle();
        offMessages?.();
        offRoster?.();
        offWork?.();
        offBackground?.();
        owner.onBackgroundEvent?.();
      },
      inUse: turn.isParentInUse ?? (() => false),
      active: true,
    };
    preloadOwnerAssignments(this.store, this.sdk, owner);
    const offRoster = watchOmpChildStatus(
      registry,
      owner,
      () => {
        turn.onSubagentDirectoryChanged?.();
        if (owner.scope === "chat" && !owner.active && !owner.inUse())
          void this.disposeOwner(owner.key, owner, true).catch(() => {});
      },
      () => this.isOwnerJournal(owner),
    );
    const offWork = watchDiscussionWork(owner, turn.onChatWorkChanged, () =>
      this.disposeOwner(owner.key, owner, true),
    );
    // SDK 会在 Web 首发返回后恢复暂停的父回合，且不一定再发 agent_start。
    // 父日志仍由同一个 owner 持有；这里不能跟随浏览器或单次 prompt 解绑。
    const offBackground = turn.onBackgroundEvent && session.subscribe((event) => {
      if ((!owner.foregroundPrompt || event.type === "agent_end") && this.isOwnerJournal(owner))
        owner.onBackgroundEvent?.(event);
    });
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
      event.cancelled ||
      !this.isOwnerJournal(owner)
    )
      return;
    const result = nativeRecord(event.result);
    const details = nativeRecord(result?.details);
    if (
      event.toolName !== "vibe_spawn" &&
      event.toolName !== "vibe_wait" &&
      event.toolName !== "vibe_kill"
    )
      return;
    if (event.isError) {
      logOmpScoutControlFailure(owner, event.toolName, turnId, event.toolCallId, result?.content);
      return;
    }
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
          if (status && !(Array.isArray(wait.stillRunning) && wait.stillRunning.includes(id))) {
            if (status === "failed") logOmpScoutFailure(owner, scout, "wait-terminal", item?.error);
            this.updateScout(owner, scout, status);
          }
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
    if (status === "failed") logOmpScoutFailure(owner, scout, "assign-terminal");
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
      if (terminal === "failed") logOmpScoutFailure(owner, scout, "job-terminal", job?.errorText);
      this.updateScout(owner, scout, terminal ?? "unknown");
    }
  }

  async finishTurn(key: string, owner: OmpParentOwner, completed: boolean, stopped = false) {
    owner.active = false;
    if (owner.prediction) return;
    const registry = this.sdk.AgentRegistry?.global();
    // 原生子任务可能在父回合完成或停止后继续运行，此时继续观察实际工作。
    if (
      (completed || stopped) &&
      this.isOwnerJournal(owner) &&
      (hasOmpOwnerWork(owner, registry) || hasOmpBackgroundWork(owner, registry))
    ) {
      if (owner.documentMode) this.keepScoutWarm(owner);
      return;
    }
    await this.disposeOwner(key, owner);
  }

  private keepScoutWarm(owner: OmpParentOwner) {
    owner.documentMode?.keepWarm(
      () => this.disposeOwner(owner.key, owner),
      () => {
        if (owner.active || ompHasPendingWork(owner.session)) return true;
        if (owner.scoutJobs)
          for (const job of owner.scoutJobs.values()) if (job.status === "running") return true;
        if (!owner.scouts) return false;
        for (const id of owner.scouts.keys()) {
          if (hasOmpChildRun(this.nativeChild(owner, id))) return true;
        }
        return false;
      },
    );
  }

  async readSubagentTranscript(target: OmpSubagentTarget) {
    const opened = await openSubagentTranscript(this.sdk, this.store.root, target);
    if (!opened) return null;
    try {
      const live = readOmpChildTranscriptState((await this.targetOwner(target, opened.identity))?.ref);
      return projectOmpChildTranscript(opened, live, target.scope === "chat");
    } catch (error) {
      logOmpChildJournalFailure(target, "project-transcript", error);
      return null;
    } finally {
      await closeOmpChildJournal(opened.manager, target, "close-transcript");
    }
  }

  private nativeChild(owner: OmpParentOwner, agentId: string) {
    return getOwnedOmpChild(this.sdk.AgentRegistry?.global(), owner, agentId);
  }

  private assignedOwner(target: OmpSubagentTarget) {
    let owner: OmpParentOwner | undefined;
    for (const candidate of this.owners.values()) {
      const child = (target.scout ? candidate.scouts : candidate.children)?.get(target.agentId);
      if (
        candidate.scope === target.scope &&
        candidate.sessionId === target.sessionId &&
        child &&
        (child.parentToolCallId === undefined ||
          child.parentToolCallId === target.parentToolCallId) &&
        (target.journal.nativeId === undefined || candidate.nativeId === target.journal.nativeId) &&
        !candidate.closing &&
        !candidate.session.isDisposed &&
        this.isOwnerJournal(candidate)
      ) {
        owner = candidate;
        break;
      }
    }
    return owner;
  }

  private async targetOwner(target: OmpSubagentTarget, identity: OmpSubagentIdentity) {
    const owner = this.assignedOwner(target);
    if (!owner) return;
    if (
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
    return { owner, ref };
  }

  async subagentCapability(
    target: OmpSubagentTarget,
  ): Promise<{ status?: SubagentRow["status"]; actualModel?: string }> {
    // 工作池每次启停都会刷新整份名册。名册读取只查原生登记，不能为每个工作者
    // 重开一次父子日志；读取子对话时再核实文件归属。
    if (target.parentToolCallId === undefined) {
      const owner = this.assignedOwner(target);
      const ref = owner && this.nativeChild(owner, target.agentId);
      if (
        !owner ||
        !ref?.sessionFile ||
        target.ambiguous ||
        !this.isOwnerJournal(owner) ||
        relative(owner.file, target.journal.file) ||
        relative(ref.sessionFile, scoutFile(owner.file, target.agentId))
      )
        return {};
      const recorded = owner.children.get(target.agentId)?.status;
      const streaming = ref.session?.agent?.state.streamMessage;
      return {
        status: projectOmpChildStatus(ref, recorded, false),
        actualModel:
          (streaming && actualChildModel([streaming])) || actualChildModel(ref.session?.messages ?? []),
      };
    }
    const opened = await openSubagentTranscript(this.sdk, this.store.root, target);
    if (!opened) return {};
    try {
      const resolved = await this.targetOwner(target, opened.identity);
      const live = readOmpChildTranscriptState(resolved?.ref);
      const actualModel = projectOmpChildModel(live, opened.manager);
      if (!resolved) return { actualModel };
      const { owner, ref } = resolved;
      const recorded = (target.scout ? owner.scouts : owner.children)?.get(target.agentId)?.status;
      const status = projectOmpChildStatus(ref, recorded, target.scout);
      return {
        actualModel,
        ...(status ? { status } : {}),
      };
    } finally {
      await closeOmpChildJournal(opened.manager, target, "close-capability-journal");
    }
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
      if (
        unusedOnly &&
        (owner.active || owner.inUse() || hasOmpOwnerWork(owner, this.sdk.AgentRegistry?.global()))
      ) {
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
            await disposeOmpSession(owner.session);
          }
        }
      } finally {
        this.owners.delete(key);
        owner.detach();
        if (owner.scouts) for (const scout of owner.scouts.values()) owner.onScout?.(scout, true);
      }
    }).catch((error: unknown) => {
      logOmpParentCleanupFailure(owner, error);
      throw error;
    }));
  }
}
