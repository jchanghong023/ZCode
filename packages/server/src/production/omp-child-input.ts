import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { diagnosticOperationId } from "../diagnostic-operation.js";
import {
  localCommandName,
  nativeLocalCommandOutput,
  publicChildCommandOutput,
  type OmpLocalCommandResult,
} from "./omp-child-command.js";
import { nativeRecord, operatorText, type OmpEvent } from "./omp-native-events.js";

const logger = createServiceLogger("omp-child-input");

export interface OmpSubagentInput {
  commandId?: string;
  assertWritable?(): void;
  onAdmitted(result?: OmpLocalCommandResult): void;
  onUndelivered(): void;
  onChanged(): void;
}

export class OmpSubagentUnavailable extends Error {
  readonly code = "fault.conversation.subagentUnavailable";
  readonly publicMessage = true;
  constructor() {
    super("当前原生会话不能接收此子代理消息。");
  }
}

type ChildTransport = {
  prompt(text: string): Promise<boolean>;
  subscribe(listener: (event: OmpEvent) => void): () => void;
  subscribeLocal?(listener: (event: OmpEvent) => void): (() => void) | undefined;
  task?: {
    subscribeEnd(listener: (cancelled: boolean) => void): () => void;
    readAdmission(matches: (message: unknown) => boolean): Promise<boolean | undefined>;
  };
  readLocalOutput(): Promise<string | undefined>;
  isStreaming(): boolean;
  onLocalOutput(): void;
};

export async function deliverChildInput(
  id: string,
  context: { sessionId: string; parentToolCallId?: string; turnId?: string },
  pending: Map<string, () => void>,
  transport: ChildTransport,
  text: string,
  input: OmpSubagentInput,
) {
  const unknown = () => new Error("无法确认 OMP 是否已接纳此子代理消息。");
  const decision = Promise.withResolvers<void>();
  const submittedAt = Date.now();
  const command = localCommandName(text);
  let finished = false;
  let nativeReturned = false;
  let local = false;
  let readingAdmission = false;
  let localOutput: string | undefined;
  const settle = (error?: Error) => {
    if (finished) return;
    finished = true;
    if (error) decision.reject(error);
    else decision.resolve();
  };
  const deliveryFailure = (stage: string, error?: unknown) => {
    if (finished) return;
    logger.warn(undefined, "OMP child input delivery failed", {
      operation: "send-child-input",
      stage,
      commandId: diagnosticOperationId(input.commandId),
      sessionId: diagnosticOperationId(context.sessionId),
      turnId: diagnosticOperationId(context.turnId),
      parentToolCallId: diagnosticOperationId(context.parentToolCallId),
      agentId: diagnosticOperationId(id),
      ...(error === undefined
        ? { reason: "delivery-unconfirmed" }
        : { error: diagnosticError(error) }),
    });
  };
  const unconfirmed = (stage: string, error?: unknown) => {
    deliveryFailure(stage, error);
    settle(unknown());
  };
  const admit = (result?: OmpLocalCommandResult) => {
    if (finished) return;
    try {
      input.onAdmitted(result);
      settle();
    } catch (error) {
      unconfirmed("publish-admission", error);
    }
  };
  const isSubmittedUserMessage = (value: unknown) => {
    const message = nativeRecord(value);
    return (
      message?.role === "user" &&
      message.attribution === "user" &&
      typeof message.timestamp === "number" &&
      message.timestamp >= submittedAt &&
      operatorText(message.content) === text
    );
  };
  const confirmLocal = async (ended = false) => {
    if (finished || !local || !command) return;
    const output = localOutput ?? (await transport.readLocalOutput().catch((error: unknown) => {
      deliveryFailure("read-local-result", error);
      return undefined;
    }));
    if (finished) return;
    if (output !== undefined) {
      transport.onLocalOutput();
      admit({ type: "localCommand", name: command, output: publicChildCommandOutput(output) });
    } else if (ended || !transport.isStreaming()) {
      unconfirmed("confirm-local-result");
    }
  };
  const observeLocal = (event: OmpEvent) => {
    if (!command || finished) return;
    if (event.type === "message_end" && (event.message?.timestamp ?? 0) >= submittedAt) {
      const output = nativeLocalCommandOutput(event.message);
      if (output !== undefined) localOutput = output;
    }
    if (local && (localOutput !== undefined || event.type === "agent_end")) {
      void confirmLocal(event.type === "agent_end").catch((error: unknown) =>
        unconfirmed("confirm-local-result", error),
      );
    }
  };
  const task = command ? undefined : transport.task;
  pending.set(id, () => {
    if (!readingAdmission) settle(unknown());
  });
  const unsubscribeTask =
    task &&
    task.subscribeEnd((cancelled) => {
      if (finished || readingAdmission) return;
      if (!cancelled) {
        unconfirmed("confirm-task-delivery");
        return;
      }
      // A stopped Task does not prove its queued child input was withdrawn. The
      // journal can still prove delivery after forwarding of live events ends.
      readingAdmission = true;
      void task
        .readAdmission(isSubmittedUserMessage)
        .then((admitted) => {
          if (admitted === true) admit();
          else settle(unknown());
        })
        .catch((error: unknown) => unconfirmed("read-admission-journal", error));
    });
  const unsubscribe = transport.subscribe((event) => {
    observeLocal(event);
    if (!task && event.type === "agent_end" && nativeReturned && !local)
      unconfirmed("confirm-native-delivery");
    if (event.type !== "message_end") return;
    // The queue boolean alone does not prove actual native user delivery.
    if (isSubmittedUserMessage(event.message)) admit();
    input.onChanged();
  });
  const unsubscribeLocal = command && transport.subscribeLocal?.(observeLocal);
  try {
    void transport
      .prompt(text)
      .then(
        async (sent) => {
          if (finished || readingAdmission) return;
          nativeReturned = true;
          if (!sent) {
            local = true;
            if (command) await confirmLocal();
            else unconfirmed("confirm-native-delivery");
          } else if (!task && !transport.isStreaming()) {
            unconfirmed("confirm-native-delivery");
          }
        },
        (error: unknown) => {
          if (finished || readingAdmission) return;
          if (
            error instanceof Error &&
            (error.name === "PromptDroppedError" ||
              /^(?:Subagent not available in this session: |Subagent chat requires an active top-level session\.|Session changed before the subagent message could be sent\.)/.test(
                error.message,
              ))
          ) {
            try {
              input.onUndelivered();
            } finally {
              settle(new OmpSubagentUnavailable());
            }
          } else {
            unconfirmed("prompt-child", error);
          }
        },
      )
      .catch((error: unknown) => unconfirmed("dispatch-child", error));
    return await decision.promise;
  } finally {
    unsubscribe();
    unsubscribeTask?.();
    if (unsubscribeLocal) unsubscribeLocal();
    pending.delete(id);
    input.onChanged();
  }
}
