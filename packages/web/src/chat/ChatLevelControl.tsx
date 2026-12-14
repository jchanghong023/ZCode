import type { ComponentType } from "react";
import type {
  ModelLevelChoice,
  ModelLevelRole,
  WebModelSelectionService,
} from "@zcode/client/agent";
import type { RoleModels } from "@zcode/shared/zcode-protocol-v4";
import type { AgentConnection } from "./useAgentConnection.js";
import type { useConversation } from "./useConversation.js";
import {
  conversationCommand,
  submitConversationCommand,
  type useChatInput,
} from "./useChatInput.js";

export interface ChatLevelPickerProps {
  service?: WebModelSelectionService;
  workspace: NonNullable<Parameters<WebModelSelectionService["getModelLevels"]>[0]>;
  disabled: boolean;
  main?: ModelLevelChoice;
  mainOverridden: boolean;
  roles: RoleModels;
  apply: (role: ModelLevelRole, selection: ModelLevelChoice | null) => Promise<void>;
}

export function ChatLevelControl({
  Picker,
  input,
  connection,
  conversation,
  disabled,
  setPending,
}: {
  Picker: ComponentType<ChatLevelPickerProps>;
  input: ReturnType<typeof useChatInput>;
  connection: AgentConnection | null;
  conversation: ReturnType<typeof useConversation>;
  disabled: boolean;
  setPending: (pending: boolean) => void;
}) {
  const { target, draftModel } = input;
  const snapshot = conversation.statusSnapshot;
  const config = snapshot?.config;
  const roles = (target ? config?.roleModels : input.draftRoleModels) ?? {};
  const selection = target ? config?.modelSelection : draftModel;
  const mainOverridden = target ? config?.modelOverridden === true : !!draftModel;
  // 旧会话可能来自 TUI，保留其原生模型；明确继承的会话由工作目录的 SDK 默认值决定。
  const inherit = target ? config?.modelOverridden === false : !draftModel;
  const main = inherit
    ? undefined
    : selection
      ? {
          providerId: selection.providerId,
          modelId: selection.modelId,
          thought: selection.options?.reasoningLevel ?? config?.thought ?? "default",
        }
      : config?.provider && config.model
        ? { providerId: config.provider, modelId: config.model, thought: config.thought }
        : undefined;
  const workspace = target
    ? {
        workspacePath: target.workspacePath,
        workspaceIdentity: target.workspaceIdentity,
        sessionId: target.sessionId,
      }
    : {
        workspacePath: input.directory.trim(),
        historyProjectSessionId: input.historyProjectSessionId,
      };
  async function apply(role: ModelLevelRole, next: ModelLevelChoice | null) {
    if (disabled || !connection) throw new Error("当前会话暂时不能更改模型。");
    const changes = { ...roles };
    if (role !== "default") {
      if (next)
        changes[role] =
          next.providerId +
          "/" +
          next.modelId +
          (next.thought === "default" ? "" : ":" + next.thought);
      else delete changes[role];
    }
    if (!target) {
      if (role === "default")
        input.setDraftModel(
          next
            ? {
                providerId: next.providerId,
                modelId: next.modelId,
                options: { reasoningLevel: next.thought },
              }
            : null,
        );
      else input.setDraftRoleModels(changes);
      return;
    }
    if (!snapshot) throw new Error("会话仍在载入。");
    const request =
      role === "default"
        ? conversationCommand(
            connection,
            target,
            target.sessionId,
            "switchModelConfig",
            next
              ? { provider: next.providerId, model: next.modelId, thought: next.thought }
              : {
                  provider: config!.provider,
                  model: config!.model,
                  thought: config!.thought,
                  restoreDefault: true,
                },
            snapshot.revision,
          )
        : conversationCommand(
            connection,
            target,
            target.sessionId,
            "switchRoleModels",
            { roleModels: changes },
            snapshot.revision,
          );
    setPending(true);
    try {
      const ack = await submitConversationCommand(connection, request);
      if (ack.status !== "accepted" && ack.status !== "duplicate")
        throw new Error(ack.message ?? "会话状态已变化，请重新读取。");
    } finally {
      setPending(false);
    }
  }
  return (
    <Picker
      service={connection?.models}
      workspace={workspace}
      disabled={disabled || !connection}
      main={main}
      mainOverridden={mainOverridden}
      roles={roles}
      apply={apply}
    />
  );
}
