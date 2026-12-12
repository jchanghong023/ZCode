import { useCallback, useEffect, useRef, type ReactNode } from "react";
import type { ConversationCommandCatalogEntry, RoleModels } from "@zcode/shared/zcode-protocol-v4";
import type { ChatMentionSources } from "@zcode/client/agent";
import {
  ChatPromptEditor,
  ConversationRoleModels,
  type LexicalChatInputHandle,
  type SessionOpenTarget,
} from "@zcode/ui/web-chat-view";

import type { AgentConnection } from "./useAgentConnection.js";
import {
  conversationCommand,
  submitConversationCommand,
  type ChatDraft,
  type useChatInput,
} from "./useChatInput.js";

// 只接入原生输入外壳；目录、匿名命令和发送回执仍由个人 Chat 管理。
export function ChatComposer({
  directory,
  projectPicker,
  workspacePath,
  workspaceIdentity,
  sessionId,
  predictions,
  mentionSources,
  draft,
  promptHistory,
  setText,
  disabled,
  modelPicker,
  roleModelControl,
  sessionStatus,
  send,
  conversationCommands,
  stopButton,
  submitControl,
  onOpenSession,
}: {
  directory?: string;
  projectPicker?: ReactNode;
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId?: string;
  predictions?: readonly string[];
  mentionSources?: ChatMentionSources;
  draft: ChatDraft;
  promptHistory: readonly string[];
  setText: (text: string) => void;
  disabled: boolean;
  modelPicker?: ReactNode;
  roleModelControl?: ReactNode;
  sessionStatus?: ReactNode;
  send: (text: string) => void;
  conversationCommands: readonly ConversationCommandCatalogEntry[];
  stopButton?: ReactNode;
  submitControl?: ReactNode;
  /** 仅独立 /chat 的 `#` 会话候选使用，走已有会话选择。 */
  onOpenSession?: (target: SessionOpenTarget) => void;
}) {
  const editor = useRef<LexicalChatInputHandle>(null);
  const editorText = useRef("");
  const hasDraft = Boolean(draft.text.trim());
  const canSend =
    !disabled &&
    !draft.receipt &&
    hasDraft &&
    (directory === undefined || Boolean(directory.trim()));
  // 回执未知时草稿不能发送，保留停止和核对两项操作。
  const showStop = Boolean(stopButton) && (!hasDraft || draft.receipt === "unknown");

  const onChange = useCallback(
    (text: string) => {
      editorText.current = text;
      setText(text);
    },
    [setText],
  );
  useEffect(() => {
    const api = editor.current;
    if (!api || editorText.current === draft.text) return;
    editorText.current = draft.text;
    if (draft.text) api.setText(draft.text);
    else api.clear();
  }, [draft.text]);

  function submit(text: string) {
    if (canSend && text.trim()) send(text);
    // 是否清空草稿由发送回执决定，Enter 不让 Lexical 提前清空。
    return false;
  }

  const prompt = (
    <ChatPromptEditor
      className="composer"
      workspacePath={workspacePath}
      workspaceIdentity={workspaceIdentity}
      taskId={sessionId ?? null}
      placeholder="给 Agent 发消息…"
      inputTestId="web-chat-input"
      inputApiRef={editor}
      onOpenSession={onOpenSession}
      promptHistory={promptHistory}
      enableMentionPanel={Boolean(mentionSources)}
      mentionSources={mentionSources}
      conversationCommands={conversationCommands}
      composerPredictions={
        !disabled && !draft.text && !draft.receipt ? predictions : undefined
      }
      submitDisabled={!canSend}
      submitLabel="发送消息"
      submitControl={showStop ? stopButton : submitControl}
      betweenCancelAndSubmitAction={
        <>
          {roleModelControl}
          {modelPicker && <div className="composer-model">{modelPicker}</div>}
          {sessionStatus}
          {showStop && submitControl}
        </>
      }
      onChange={onChange}
      onSubmit={submit}
    />
  );

  return (
    <div
      className={
        projectPicker
          ? "chat-composer-frame relative w-full rounded-2xl bg-surface shadow-xl/5"
          : "chat-composer-frame"
      }
    >
      {projectPicker && (
        <div className="relative z-10 flex min-w-0 flex-none items-center p-1.5">
          {projectPicker}
        </div>
      )}
      {prompt}
    </div>
  );
}

export function ChatRoleModels({
  connection,
  input,
  roleModels,
  revision,
  ready,
  busy,
}: {
  connection: AgentConnection | null;
  input: ReturnType<typeof useChatInput>;
  roleModels?: RoleModels;
  revision?: number;
  ready: boolean;
  busy: boolean;
}) {
  const { target } = input;
  return (
    <ConversationRoleModels
      catalog={connection?.modelCatalog ?? null}
      value={target ? roleModels : input.draftRoleModels}
      revision={revision}
      disabled={
        !connection ||
        busy ||
        Boolean(input.draft.receipt) ||
        (Boolean(target) && !ready)
      }
      onApply={async (roleModels, revision) => {
        if (!target) {
          input.setDraftRoleModels(roleModels);
          return;
        }
        if (!connection || revision === undefined)
          throw new Error("当前会话不可用。");
        const request = conversationCommand(
          connection,
          target,
          target.sessionId,
          "switchRoleModels",
          { roleModels },
          revision,
        );
        const ack = await submitConversationCommand(connection, request);
        if (ack.status !== "accepted" && ack.status !== "duplicate") {
          throw new Error(ack.message ?? "会话已变化，请重新打开角色模型配置。");
        }
      }}
    />
  );
}
