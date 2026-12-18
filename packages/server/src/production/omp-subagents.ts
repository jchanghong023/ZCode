import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import {
  scoutId,
  openSubagentTranscript,
  readJournal,
  type OmpSubagentIdentity,
} from "./omp-child-journal.js";
import type { SubagentRow } from "@zcode/shared/zcode-protocol-v4";
import type { ProductionStore } from "../aireq/contract.js";
import { appendedLocalCommandOutput } from "./omp-child-command.js";
import { offerOmpComposerPrediction } from "./omp-composer-predictions.js";
import {
  deliverChildInput,
  OmpSubagentUnavailable,
  type OmpSubagentInput,
} from "./omp-child-input.js";
import {
  actualChildModel,
  modelFromChildEvent,
  getOwnedOmpChild,
  hasOmpChildRun,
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
  type OmpEvent,
  type OmpSubagentEventBus,
} from "./omp-native-events.js";
import type { OmpTurn, OmpParentOwner, ScoutUpdate, ScoutAssignment } from "./omp-turn.js";
import type { SdkModules, Session } from "./omp-sdk.js";
import type { trackSharedProjection } from "./shared-chat-journal.js";
import { projectTranscript, type TuiChatSource } from "./tui-chat-history.js";
import { liveOmpTeamEnabled } from "./omp-usage.js";
import { teamJournalWorkers } from "./omp-worker-history.js";
import { isResearchAgent } from "./research-agent.js";

export { OmpSubagentUnavailable, type OmpSubagentInput } from "./omp-child-input.js";

export type OmpJournal = { file: string; nativeId?: string };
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
  tui: boolean;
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

  resumeTurn(owner: OmpParentOwner, turn: OmpTurn): void {
    if (turn.onWorker) owner.onWorker = turn.onWorker;
    if (turn.onChildModel) owner.onChildModel = turn.onChildModel;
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
    const registry = this.sdk.AgentRegistry?.global();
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
        children.set(frame.id, { status });
        owner.onWorker(frame.id, frame.agent, status ?? "running", nativeId);
        turn.onChatWorkChanged?.();
        return;
      }
      if (typeof frame.parentToolCallId !== "string") return;
      if (!previous || previous.parentToolCallId !== frame.parentToolCallId || status)
        children.set(frame.id, { parentToolCallId: frame.parentToolCallId, status });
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
      nativeId,
      file,
      cwd: turn.cwd,
      session,
      bus,
      children,
      onWorker: turn.onWorker,
      onChildModel: turn.onChildModel,
      ...(turn.scope === "chat" && turn.personalChat && {
        hasTeamWork: () => {
          if (!liveOmpTeamEnabled(session)) return false;
          const registry = this.sdk.VibeSessionRegistry.global();
          return registry.hasActiveWork(registry.ownerScope(this.sdk.vibeParentSession(session)));
        },
      }),
      pendingChildren: new Map(),
      scouts,
      onScout: turn.onScout,
      scoutFrames,
      detach: () => {
        owner.chatRates?.dispose();
        offLifecycle();
        offMessages?.();
        offRoster?.();
        offWork?.();
      },
      inUse: turn.isParentInUse ?? (() => false),
      active: true,
    };
    const offRoster = watchOmpChildStatus(registry, owner, turn.onSubagentDirectoryChanged, () =>
      this.isOwnerJournal(owner),
    );
    const offWork = watchChatWork(owner, turn.onChatWorkChanged, () =>
      this.disposeOwner(owner.key, owner, true),
    );
    this.owners.set(turn.key, owner);
    return owner;
  }

  rebindTeamWorkers(owner: OmpParentOwner): void {
    if (!liveOmpTeamEnabled(owner.session) || !this.isOwnerJournal(owner)) return;
    for (const [id] of teamJournalWorkers(owner.session.sessionManager, owner.nativeId)) {
      if (owner.children.has(id)) continue;
      const ref = this.nativeChild(owner, id);
      if (ref?.sessionFile && !relative(ref.sessionFile, scoutFile(owner.file, id)))
        owner.children.set(id, {});
    }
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

  async finishTurn(key: string, owner: OmpParentOwner, completed: boolean, stopped = false) {
    owner.active = false;
    if (owner.prediction) return;
    // 停止回答不等于取消后台作业；释放父会话会连带取消它们。
    if (
      (completed || (stopped && owner.scope === "chat")) &&
      this.isOwnerJournal(owner) &&
      (ompHasPendingWork(owner.session) || owner.hasTeamWork?.())
    ) {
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

  async readSubagentTranscript(target: OmpSubagentTarget) {
    const opened = await openSubagentTranscript(this.sdk, this.store.root, target);
    if (!opened) return null;
    const { manager, identity, childInfo } = opened;
    try {
      const live = readOmpChildTranscriptState((await this.targetOwner(target, identity))?.ref);
      const { rows } = projectTranscript(
        live?.messages ?? manager.buildSessionContext({ transcript: true }).messages,
        Math.max(0, Math.trunc(childInfo.birthtimeMs)),
        {
          childTranscript: true,
          personal: target.scope === "chat",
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
    } catch {
      return null;
    } finally {
      await manager.close().catch(() => {});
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
        child.parentToolCallId === target.parentToolCallId &&
        (target.journal.nativeId === undefined || candidate.nativeId === target.journal.nativeId) &&
        !candidate.closing &&
        !candidate.session.isDisposed
      ) {
        owner = candidate;
        break;
      }
    }
    return owner;
  }

  private async targetOwner(target: OmpSubagentTarget, knownIdentity?: OmpSubagentIdentity) {
    const owner = this.assignedOwner(target);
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
  ): Promise<{ canSend: boolean; status?: SubagentRow["status"]; actualModel?: string }> {
    // 工作池每次启停都会刷新整份名册。名册读取只查原生登记，不能为每个工作者
    // 重开一次父子日志；点开对话和发送仍由 openSubagentTranscript 核实文件归属。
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
        return { canSend: false };
      const recorded = owner.children.get(target.agentId)?.status;
      const streaming = ref.session?.agent?.state.streamMessage;
      return {
        canSend: this.canPromptChild(owner, ref, false),
        status: projectOmpChildStatus(ref, recorded, false),
        actualModel:
          (streaming && actualChildModel([streaming])) || actualChildModel(ref.session?.messages ?? []),
      };
    }
    const opened = await openSubagentTranscript(this.sdk, this.store.root, target);
    if (!opened) return { canSend: false };
    try {
      const resolved = await this.targetOwner(target, opened.identity);
      const live = readOmpChildTranscriptState(resolved?.ref);
      // 只取当前分支的助手消息；辅助调用另记为 model_usage，不参与选择。
      const actualModel =
        (live?.message && actualChildModel([live.message])) ||
        actualChildModel(
          live?.messages ??
            opened.manager
              .getBranchView()
              .flatMap((entry) =>
                entry.type === "message" && entry.message ? [entry.message] : [],
              ),
        );
      if (!resolved) return { canSend: false, actualModel };
      const { owner, ref } = resolved;
      const recorded = (target.scout ? owner.scouts : owner.children)?.get(target.agentId)?.status;
      const status = projectOmpChildStatus(ref, recorded, target.scout);
      return {
        actualModel,
        canSend: this.canPromptChild(owner, ref, Boolean(target.scout)),
        ...(status ? { status } : {}),
      };
    } finally {
      await opened.manager.close().catch(() => {});
    }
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
      if (
        unusedOnly &&
        (owner.active || owner.inUse() || ompHasPendingWork(owner.session) || owner.hasTeamWork?.())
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
      assignment !== undefined &&
      assignment.parentToolCallId === target.parentToolCallId &&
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
              const manager = await readJournal(this.sdk, identity.sessionFile);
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
          const manager = await readJournal(this.sdk, identity.sessionFile);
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
    const opened = await openSubagentTranscript(this.sdk, this.store.root, target);
    if (!opened) return;
    try {
      await opened.manager.close();
      return opened.identity;
    } catch {
      return;
    }
  }
}
