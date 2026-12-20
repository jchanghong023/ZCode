import type { CommandAck } from "@zcode/shared/zcode-protocol-v4";
import { workspaceKeyOf, type WorkspaceRef } from "../../../packages/server/src/native/runtime.js";
import type { CommandParams, Envelope } from "../server-native/helpers.js";

export type Command = Pick<Envelope, "type" | "sessionId" | "commandId" | "payload" | "baseRevision">;

export function request(
  workspace: WorkspaceRef,
  clientId: string,
  command: Command,
): CommandParams {
  return {
    ...workspace,
    envelope: {
      ...command,
      workspace: { ...workspace, workspaceKey: workspaceKeyOf(workspace) },
      clientId,
      issuedAt: 1_700_000_000_000,
    },
  };
}

export function create(commandId: string, sessionId: string, extra: Record<string, unknown> = {}) {
  return {
    type: "createSession",
    sessionId: null,
    commandId,
    payload: { sessionId, ...extra },
  } satisfies Command;
}

export function input(commandId: string, sessionId: string, text: string) {
  return { type: "sendText", sessionId, commandId, payload: { text } } satisfies Command;
}

export function receipt(workspace: WorkspaceRef, command: Command) {
  const { commandId, sessionId } = command;
  const key = { commandId, sessionId };
  return {
    query: { ...workspace, commands: [key] },
    returns: (result: CommandAck | "unknown") => ({ results: [{ key, result }] }),
  };
}

export function expectBusinessError(message: string) {
  return { code: "BUSINESS_RULE_VIOLATION", message };
}
