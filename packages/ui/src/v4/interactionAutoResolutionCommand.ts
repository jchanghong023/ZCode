import type { CommandAck, CommandEnvelope } from "@zcode/shared/zcode-protocol-v4";
import { logger } from "@/logger.js";
import { createCommandEnvelope } from "@/v4/commandFactory.js";

type SendCommand = (envelope: CommandEnvelope) => Promise<CommandAck>;

/** AskUserQuestion 弹窗的幂等暂停命令；幂等由 interactionId 与 tracker 释放重试保证。 */
export async function sendInteractionAutoResolutionSnooze(params: {
  sessionId: string;
  interactionId: string;
  sendCommand: SendCommand;
  source: "dialog";
  onCommandSettled?: (commandId: string) => void;
}): Promise<boolean> {
  const envelope = createCommandEnvelope({
    type: "snoozeInteractionAutoResolution",
    sessionId: params.sessionId,
    payload: { interactionId: params.interactionId },
  });
  try {
    const ack = await params.sendCommand(envelope);
    if (ack.status === "accepted" || ack.status === "duplicate" || ack.status === "noop") {
      return true;
    }
    logger.warn("[v4-interaction] 暂停自动结束被拒绝", {
      interactionId: params.interactionId,
      source: params.source,
      status: ack.status,
      reasonCode: ack.reasonCode,
    });
    return false;
  } catch (error) {
    logger.error("[v4-interaction] 暂停自动结束失败", {
      interactionId: params.interactionId,
      source: params.source,
      error,
    });
    return false;
  } finally {
    params.onCommandSettled?.(envelope.commandId);
  }
}

export interface InteractionAutoResolutionIntentTracker {
  markInteracted(interactionId: string): void;
  consumeSnooze(interactionId: string, autoResolutionReady: boolean): boolean;
  releaseSnooze(interactionId: string): void;
}

export function createInteractionAutoResolutionIntentTracker(): InteractionAutoResolutionIntentTracker {
  const interactedIds = new Set<string>();
  const sentIds = new Set<string>();
  return {
    markInteracted(interactionId) {
      interactedIds.add(interactionId);
    },
    consumeSnooze(interactionId, autoResolutionReady) {
      if (!autoResolutionReady || !interactedIds.has(interactionId) || sentIds.has(interactionId)) {
        return false;
      }
      sentIds.add(interactionId);
      return true;
    },
    releaseSnooze(interactionId) {
      sentIds.delete(interactionId);
    },
  };
}
