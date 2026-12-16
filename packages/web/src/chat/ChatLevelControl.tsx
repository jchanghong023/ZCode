import { useCallback, useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { ModelLevelChoice, ModelLevelRole, ModelLevelsView } from "@zcode/client/agent";
import type { RoleModels } from "@zcode/shared/zcode-protocol-v4";
import { ChatLevelPicker, thoughtLabel } from "@zcode/ui/web-chat-view";
import type { AgentConnection } from "./useAgentConnection.js";
import type { useConversation } from "./useConversation.js";
import {
  conversationCommand,
  submitConversationCommand,
  type useChatInput,
} from "./useChatInput.js";

function readDraftRoles(
  view: ModelLevelsView,
  main: ModelLevelChoice | undefined,
  roles: RoleModels | undefined,
): ModelLevelsView {
  if (!main && !roles) return view;
  const levels = { ...view.levels };
  const unavailable = { ...view.unavailable };
  if (main) {
    const model = view.models.find(
      (option) =>
        option.providerId === main.providerId &&
        option.modelId === main.modelId &&
        option.roles.includes("default"),
    );
    levels.default = model
      ? { ...main, thought: main.thought === "default" ? model.defaultThought : main.thought }
      : null;
    if (model) delete unavailable.default;
    else unavailable.default = "unavailable";
  }
  for (const [role, selector] of Object.entries(roles ?? {})) {
    if (!selector) continue;
    // 模型标识可包含冒号；先匹配完整标识，再识别档位后缀。
    const candidates = view.models.filter((option) => option.roles.includes(role));
    const exact = candidates.find(({ providerId, modelId }) => `${providerId}/${modelId}` === selector);
    const match = exact ?? candidates.find(({ providerId, modelId, thoughts }) =>
      thoughts.some((thought) => `${providerId}/${modelId}:${thought}` === selector));
    levels[role] = match ? {
      providerId: match.providerId,
      modelId: match.modelId,
      thought: exact ? exact.defaultThought : selector.slice(match.providerId.length + match.modelId.length + 2),
    } : null;
    if (match) delete unavailable[role];
    else unavailable[role] = "unavailable";
  }
  return { ...view, levels, unavailable, inherited: view.inherited ?? view.levels };
}

export function ChatLevelControl({
  input,
  connection,
  conversation,
  disabled,
  setPending,
  compact,
  recentScope,
  showDefaults,
}: {
  input: ReturnType<typeof useChatInput>;
  connection: AgentConnection | null;
  conversation: ReturnType<typeof useConversation>;
  disabled: boolean;
  setPending: (pending: boolean) => void;
  compact: boolean;
  recentScope?: string;
  showDefaults: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { target, draftModel, draftRoleModels } = input;
  const models = connection?.models;
  const snapshot = conversation.statusSnapshot;
  const config = snapshot?.config;
  const roles = target ? config?.roleModels : draftRoleModels;
  const workspacePath = target?.workspacePath ?? input.directory.trim();
  const workspaceIdentity = target?.workspaceIdentity;
  const sessionId = target?.sessionId;
  const historyProjectSessionId = target ? undefined : input.historyProjectSessionId;
  const scopeKey = open
    ? JSON.stringify([workspacePath, workspaceIdentity, sessionId, historyProjectSessionId])
    : "";
  const refreshKey =
    open && target && config
      ? JSON.stringify([
          config.provider,
          config.model,
          config.thought,
          config.modelOverridden,
          config.modelSelection?.options?.reasoningLevel,
          ...Object.entries(config.roleModels ?? {}).sort(([a], [b]) => a.localeCompare(b)),
        ])
      : undefined;
  const load = useCallback(async () => {
    if (!models) throw new Error("连接暂不可用。");
    if (sessionId) return models.getSessionModelLevels({ workspacePath, workspaceIdentity, sessionId });
    const view = await models.getModelLevels({ workspacePath, historyProjectSessionId });
    return readDraftRoles(view, draftModel ? {
      providerId: draftModel.providerId,
      modelId: draftModel.modelId,
      thought: draftModel.options?.reasoningLevel ?? "default",
    } : undefined, draftRoleModels);
  }, [models, sessionId, workspacePath, workspaceIdentity, historyProjectSessionId, draftModel, draftRoleModels]);

  // 草稿还没有原生快照。关闭设置或切换项目后重新解析，不借用其他目录的默认值。
  const [preview, setPreview] = useState<{ source: typeof load; view: ModelLevelsView }>();
  useEffect(() => {
    if (sessionId || !models || !workspacePath || open || showDefaults) return;
    let current = true;
    void load().then(
      (view) => {
        if (current) setPreview({ source: load, view });
      },
      () => {
        if (current) setPreview(undefined);
      },
    );
    return () => {
      current = false;
    };
  }, [sessionId, models, workspacePath, open, showDefaults, load]);
  const draftView = preview?.source === load ? preview.view : undefined;
  const draft = draftView?.levels.default;
  const name = target ? config?.model : draft?.modelId;
  const effort = target ? config?.thought : draft?.thought;

  async function apply(role: ModelLevelRole, next: ModelLevelChoice | null) {
    if (disabled || !connection) throw new Error("当前会话暂时不能更改模型。");
    const changes = { ...roles };
    if (role !== "default") {
      if (next) changes[role] = `${next.providerId}/${next.modelId}${next.thought === "default" ? "" : `:${next.thought}`}`;
      else delete changes[role];
    }
    if (!target) {
      if (role === "default") {
        input.setDraftModel(next ? {
          providerId: next.providerId,
          modelId: next.modelId,
          options: { reasoningLevel: next.thought },
        } : null);
      } else input.setDraftRoleModels(changes);
      return;
    }
    if (!snapshot) throw new Error("会话仍在载入。");
    const request = role === "default"
      ? conversationCommand(connection, target, target.sessionId, "switchModelConfig", next
          ? { provider: next.providerId, model: next.modelId, thought: next.thought }
          : { provider: snapshot.config.provider, model: snapshot.config.model, thought: snapshot.config.thought, restoreDefault: true },
        snapshot.revision)
      : conversationCommand(connection, target, target.sessionId, "switchRoleModels", { roleModels: changes }, snapshot.revision);
    setPending(true);
    try {
      const ack = await submitConversationCommand(connection, request);
      if (ack.status !== "accepted" && ack.status !== "duplicate") {
        throw new Error(ack.message ?? "会话状态已变化，请重新读取。");
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <button
        type="button"
        aria-label="模型"
        aria-haspopup="dialog"
        className="chat-level-trigger"
        onClick={() => setOpen(true)}
      >
        <span>{name ?? "模型"}{name && effort ? ` · ${thoughtLabel(effort)}` : ""}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      <ChatLevelPicker
        open={open}
        close={() => setOpen(false)}
        mode={compact ? "sheet" : "dialog"}
        scopeKey={scopeKey}
        refreshKey={refreshKey}
        initialView={draftView}
        recentScope={recentScope}
        disabled={disabled || !workspacePath}
        load={models && workspacePath ? load : undefined}
        overridden={(role) =>
          role === "default" ? (target ? config?.modelOverridden === true : !!draftModel) : !!roles?.[role]
        }
        thoughtIsDefault={(role, choice) => {
          if (role === "default") {
            const intent = (target ? config?.modelSelection : draftModel)?.options?.reasoningLevel;
            return !intent || intent === "default";
          }
          return roles?.[role] === `${choice.providerId}/${choice.modelId}`;
        }}
        apply={apply}
      />
    </>
  );
}
