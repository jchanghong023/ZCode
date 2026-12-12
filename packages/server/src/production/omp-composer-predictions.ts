import { createServiceLogger } from "@zcode/services/logger";
import type { Session } from "./omp-sdk.js";
import { ompHasPendingWork, type OmpWakeState } from "./omp-native-events.js";
import type { trackSharedProjection } from "./shared-chat-journal.js";

type EphemeralTurn = (options: Record<string, unknown>) => Promise<unknown>;

type OmpPredictionSession = Session & {
  readonly isCompacting: boolean;
  ephemeralMaxTokensPreservesRequest(): boolean;
  runEphemeralTurn: EphemeralTurn;
};

const logger = createServiceLogger("omp-composer-predictions");

export type OmpComposerPredictionController = new (context: {
  settings: Session["settings"];
  composer: { text(): string };
  viewSession: Pick<
    OmpPredictionSession,
    | "model"
    | "thinkingLevel"
    | "isStreaming"
    | "isCompacting"
    | "messages"
    | "sessionManager"
    | "ephemeralMaxTokensPreservesRequest"
    | "runEphemeralTurn"
  >;
}) => {
  readonly choices: readonly string[] | undefined;
  request(): void;
  cancel(): void;
};

function startOmpComposerPrediction(
  Controller: OmpComposerPredictionController,
  session: Session & Partial<OmpPredictionSession>,
) {
  const { ephemeralMaxTokensPreservesRequest, runEphemeralTurn } = session;
  if (!ephemeralMaxTokensPreservesRequest || !runEphemeralTurn) return;
  let pending: Promise<unknown> | undefined;
  const controller = new Controller({
    settings: session.settings,
    composer: { text: () => "" },
    viewSession: {
      get model() {
        return session.model;
      },
      get thinkingLevel() {
        return session.thinkingLevel;
      },
      get isStreaming() {
        return session.isStreaming;
      },
      get isCompacting() {
        return session.isCompacting === true;
      },
      get messages() {
        return session.messages;
      },
      sessionManager: session.sessionManager,
      ephemeralMaxTokensPreservesRequest: () => ephemeralMaxTokensPreservesRequest.call(session),
      runEphemeralTurn: (options) => (pending = runEphemeralTurn.call(session, options)),
    },
  });
  try {
    controller.request();
  } catch {
    logger.warn(undefined, "Could not start OMP composer prediction");
    return;
  }
  if (!pending) return; // OMP may suppress the request before starting a side turn.
  return {
    cancel: () => controller.cancel(),
    // 原生控制器先等待同一 Promise，完成解析和用量记账后才读取候选。
    result: pending.then(
      () => controller.choices,
      () => undefined,
    ),
  };
}

export function offerOmpComposerPrediction(
  Controller: OmpComposerPredictionController | undefined,
  owner: {
    session: Session & OmpWakeState;
    active: boolean;
    closing?: Promise<void>;
    prediction?: { cancel(): void };
  },
  publish: ((choices: readonly string[]) => void) | undefined,
  sharedProjection: ReturnType<typeof trackSharedProjection> | undefined,
  release: () => Promise<void>,
) {
  if (!Controller || !publish || ompHasPendingWork(owner.session)) return;
  const prediction = startOmpComposerPrediction(Controller, owner.session);
  if (!prediction) return;
  owner.prediction = prediction;
  void prediction.result
    .then(async (choices) => {
      if (owner.prediction !== prediction) return;
      try {
        const manager = owner.session.sessionManager;
        const leaf = manager.getLeafEntry();
        // 侧回合只记用量，允许原生版本沿同一个对话叶更新，不重建 Web 时间线。
        if (
          sharedProjection &&
          leaf?.type === "model_usage" &&
          leaf.purpose === "composer-prediction" &&
          leaf.parentId === sharedProjection.leaf
        ) {
          sharedProjection.leaf = manager.getLeafId();
          await sharedProjection.publish();
        }
        if (owner.prediction === prediction && choices?.length && !owner.closing) publish(choices);
      } finally {
        if (owner.prediction === prediction) {
          delete owner.prediction;
          if (!owner.active && !owner.closing) await release();
        }
      }
    })
    .catch(() => logger.warn(undefined, "Could not settle OMP composer prediction"));
}
