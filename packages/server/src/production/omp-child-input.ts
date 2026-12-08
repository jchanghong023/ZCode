import {
  localCommandName,
  nativeLocalCommandOutput,
  publicChildCommandOutput,
  type OmpLocalCommandResult,
} from "./omp-child-command.js";
import { nativeRecord, operatorText, type OmpEvent } from "./omp-native-events.js";

export interface OmpSubagentInput {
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
  const admit = (result?: OmpLocalCommandResult) => {
    if (finished) return;
    try {
      input.onAdmitted(result);
      settle();
    } catch {
      settle(unknown());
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
    const output = localOutput ?? (await transport.readLocalOutput().catch(() => undefined));
    if (finished) return;
    if (output !== undefined) {
      transport.onLocalOutput();
      admit({ type: "localCommand", name: command, output: publicChildCommandOutput(output) });
    } else if (ended || !transport.isStreaming()) {
      settle(unknown());
    }
  };
  const observeLocal = (event: OmpEvent) => {
    if (!command || finished) return;
    if (event.type === "message_end" && (event.message?.timestamp ?? 0) >= submittedAt) {
      const output = nativeLocalCommandOutput(event.message);
      if (output !== undefined) localOutput = output;
    }
    if (local && (localOutput !== undefined || event.type === "agent_end")) {
      void confirmLocal(event.type === "agent_end").catch(() => settle(unknown()));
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
        settle(unknown());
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
        .catch(() => settle(unknown()));
    });
  const unsubscribe = transport.subscribe((event) => {
    observeLocal(event);
    if (!task && event.type === "agent_end" && nativeReturned && !local) settle(unknown());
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
            else settle(unknown());
          } else if (!task && !transport.isStreaming()) {
            settle(unknown());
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
            settle(unknown());
          }
        },
      )
      .catch(() => settle(unknown()));
    return await decision.promise;
  } finally {
    unsubscribe();
    unsubscribeTask?.();
    if (unsubscribeLocal) unsubscribeLocal();
    pending.delete(id);
    input.onChanged();
  }
}
