import type {
  OmpAgentRef,
  OmpAgentRegistry,
  OmpEvent,
  OmpSubagentEventBus,
  OmpWakeState,
} from "./omp-native-events.js";
import type { SdkModules, Session } from "./omp-sdk.js";

type RateSdk = Pick<SdkModules, "calculateTokensPerSecond" | "isSessionTreeRef">;

export function addOmpTaskWorkerRates(
  own: number | null,
  refs: readonly OmpAgentRef[],
  rootId: string,
  rootFile: string | undefined,
  isObserved: (id: string) => boolean,
  sdk: RateSdk,
): number | null {
  let total = own;
  for (const ref of refs) {
    if (ref.kind !== "sub" || !ref.session?.isStreaming || !isObserved(ref.id)) continue;
    const workerRoot = ref.history?.rootSessionId;
    if (
      workerRoot !== undefined
        ? workerRoot !== rootId
        : rootFile && !sdk.isSessionTreeRef(ref, rootFile)
    )
      continue;
    const rate = sdk.calculateTokensPerSecond(ref.session.messages, true);
    if (rate !== null) total = (total ?? 0) + rate;
  }
  return total;
}

export function ompVibeWorkerRate(sdk: SdkModules, session: Session): number | null {
  const registry = sdk.VibeSessionRegistry.global();
  const scope = registry.ownerScope(sdk.vibeParentSession(session));
  const agents = sdk.AgentRegistry?.global();
  if (!agents || !session.instanceKey) return null;
  let total: number | null = null;
  for (const id of registry.listIdsByOwner(scope.ownerId)) {
    const ref = agents.get(id);
    // Web hosts multiple roots in one process; an owner label alone is not a session identity.
    if (
      ref?.kind !== "sub" ||
      ref.parentSessionKey !== session.instanceKey ||
      !ref.session?.isStreaming
    )
      continue;
    const rate = sdk.calculateTokensPerSecond(ref.session.messages, true);
    if (rate !== null) total = (total ?? 0) + rate;
  }
  return total;
}

/** One observer per native Chat session, including the time between foreground turns. */
export class OmpChatRates {
  private readonly agents: OmpAgentRegistry | undefined;
  private readonly observers;
  private readonly detach: () => void;
  private progress: NodeJS.Timeout | undefined;
  private queued = false;
  onChange?: () => void;

  constructor(
    private readonly sdk: SdkModules,
    private readonly session: Session & OmpWakeState,
    eventBus: OmpSubagentEventBus,
    treeBus: OmpSubagentEventBus | undefined,
  ) {
    this.agents = sdk.AgentRegistry?.global();
    const observers = (this.observers = new sdk.SessionObserverRegistry());
    observers.subscribeToEventBus(eventBus, treeBus ?? eventBus);
    observers.onChange((kind) => {
      if (kind === "progress") this.sampleProgress();
      else this.sampleTransition();
    });
    const onMessage = (event: OmpEvent) => {
      if (event.type === "message_update") this.sampleProgress();
      else if (
        event.type === "agent_start" ||
        event.type === "message_start" ||
        event.type === "message_end" ||
        event.type === "agent_end"
      )
        this.sampleTransition();
    };
    // 独立追问不经过 Task 进度总线，直接订阅子会话才能在启停时加减其速率。
    const children = new Map<
      string,
      { session: NonNullable<OmpAgentRef["session"]>; off: () => void }
    >();
    const offAgents = this.agents?.onChange(({ type, ref }) => {
      const observed =
        ref.kind === "sub" &&
        (observers.getSession(ref.id)?.kind === "subagent" ||
          (session.instanceKey && ref.parentSessionKey === session.instanceKey));
      const watching = children.get(ref.id);
      if (!observed && !watching) return;
      const worker = observed && type !== "removed" && ref.status === "running" ? ref.session : null;
      if (watching?.session !== worker) {
        watching?.off();
        const off = worker?.subscribe?.(onMessage);
        if (worker && off) children.set(ref.id, { session: worker, off });
        else if (watching) children.delete(ref.id);
      }
      this.sampleTransition();
    });
    const offSession = session.subscribe(onMessage);
    const offRun = session.subscribeRunState?.(() => this.sampleTransition());
    this.detach = () => {
      offRun?.();
      offSession();
      offAgents?.();
      for (const child of children.values()) child.off();
      observers.dispose();
    };
  }

  read(): number | null {
    const { sdk, session, agents } = this;
    const vibe = session.getVibeModeState()?.enabled;
    const vibeRate = vibe ? ompVibeWorkerRate(sdk, session) : null;
    if (vibeRate !== null) return vibeRate;
    const own = sdk.calculateTokensPerSecond(session.messages, session.isStreaming === true);
    if (vibe || !agents) return own;
    return addOmpTaskWorkerRates(
      own,
      agents.list(),
      session.sessionManager.getSessionId(),
      session.sessionFile,
      (id) => this.observers.getSession(id)?.kind === "subagent",
      sdk,
    );
  }

  private sampleProgress(): void {
    if (this.queued || this.progress !== undefined) return;
    this.progress = setTimeout(() => {
      this.progress = undefined;
      this.onChange?.();
    }, 100);
    this.progress.unref?.();
  }

  private sampleTransition(): void {
    if (this.queued) return;
    clearTimeout(this.progress);
    this.progress = undefined;
    this.queued = true;
    // Lifecycle and registry callbacks can precede the updated native run state.
    queueMicrotask(() => {
      this.queued = false;
      this.onChange?.();
    });
  }

  dispose(): void {
    this.onChange = undefined;
    clearTimeout(this.progress);
    this.detach();
  }
}
