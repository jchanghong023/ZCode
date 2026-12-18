import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { ConversationCommandCatalogEntry } from "@zcode/shared/zcode-protocol-v4";
import type { ChatMentionSources, ZCodeAgentSessionTarget } from "@zcode/client/agent";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  ChatPromptEditor,
  openAttachmentPicker,
  type LexicalChatInputHandle,
  type SessionOpenTarget,
} from "@zcode/ui/web-chat-view";

import { Trash2, UsersRound, X } from "lucide-react";
import { Button } from "@zcode/ui/button";
import type { AgentConnection } from "./useAgentConnection.js";
import {
  conversationCommand,
  submitConversationCommand,
  type ChatDraft,
  type useChatInput,
} from "./useChatInput.js";

const chatInputTestId = "web-chat-input";
export const chatInputSelector = `[data-testid="${chatInputTestId}"]`;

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
  setFiles,
  disabled,
  modelPicker,
  sessionStatus,
  teamEnabled,
  canSubmitText,
  send,
  conversationCommands,
  deleteButton,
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
  setFiles: ReturnType<typeof useChatInput>["setFiles"];
  setText: (text: string) => void;
  disabled: boolean;
  modelPicker?: ReactNode;
  sessionStatus?: ReactNode;
  teamEnabled?: boolean;
  canSubmitText: (text: string) => boolean;
  send: (text: string) => void;
  conversationCommands: readonly ConversationCommandCatalogEntry[];
  deleteButton?: ReactNode;
  stopButton?: ReactNode;
  submitControl?: ReactNode;
  /** 仅独立 /chat 的 `#` 会话候选使用，走已有会话选择。 */
  onOpenSession?: (target: SessionOpenTarget) => void;
}) {
  const editor = useRef<LexicalChatInputHandle>(null);
  const editorText = useRef("");
  const picker = useRef<HTMLInputElement>(null);
  const files = draft.files ?? [];
  const hasDraft = Boolean(draft.text.trim() || files.length);
  const canSubmit =
    !disabled && !draft.receipt && (directory === undefined || Boolean(directory.trim()));
  const canSend = canSubmit && hasDraft && canSubmitText(draft.text);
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
    if (canSubmit && canSubmitText(text) && (text.trim() || files.length)) send(text);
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
      inputTestId={chatInputTestId}
      attachmentOnlyMenu
      attachmentAction={{
        label: "添加",
        onSelect: (kind) => {
          if (picker.current) openAttachmentPicker(picker.current, kind);
        },
        onCameraCapture: (files) => {
          if (files.length) setFiles((previous) => [...previous, ...files]);
        },
      }}
      inputApiRef={editor}
      onOpenSession={onOpenSession}
      promptHistory={promptHistory}
      enableMentionPanel={Boolean(mentionSources)}
      mentionSources={mentionSources}
      conversationCommands={conversationCommands}
      // Bugfix：建议只属于空草稿。此前只判正文，已添加附件（正文仍为空）时仍显示建议并可填入，
      // 与「空草稿」口径不符；files 已在函数上方解构，直接并入同一门禁。
      composerPredictions={
        !disabled && !draft.text && files.length === 0 && !draft.receipt ? predictions : undefined
      }
      topContent={
        teamEnabled && (
          <div
            data-chat-team-mode
            role="status"
            className="flex shrink-0 items-center gap-1.5 text-ui-sm leading-4 text-foreground"
          >
            <UsersRound className="size-4" aria-hidden="true" />
            团队模式
          </div>
        )
      }
      submitDisabled={!canSend}
      submitLabel="发送消息"
      submitControl={showStop ? stopButton : submitControl}
      betweenCancelAndSubmitAction={
        <>
          {modelPicker && <div className="composer-model">{modelPicker}</div>}
          {sessionStatus}
          {showStop && submitControl}
          {deleteButton}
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
      <input
        hidden
        type="file"
        ref={picker}
        onChange={(event) => {
          const selected = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (selected.length) setFiles((previous) => [...previous, ...selected]);
        }}
      />
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 pt-2">
          {files.map((file, index) => {
            const name = file instanceof File ? file.name : file.fileName;
            return (
              <Button
                key={index}
                variant="outline"
                size="sm"
                className="max-w-full"
                aria-label={`移除附件：${name}`}
                onClick={() => setFiles((previous) => previous.filter((item) => item !== file))}
              >
                <span className="truncate">{name}</span>
                <X aria-hidden="true" />
              </Button>
            );
          })}
        </div>
      )}
      {prompt}
    </div>
  );
}

export function ConfirmTeamExitDialog({
  open,
  compact,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  compact: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <AlertDialogContent
        data-chat-team-exit
        onCloseAutoFocus={(event) => {
          // 无触发按钮；桌面回到编辑区，触屏不因取消弹窗重新唤起键盘。
          event.preventDefault();
          if (!compact) {
            document.querySelector<HTMLElement>(`#chat-main ${chatInputSelector}`)?.focus();
          }
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>退出团队模式？</AlertDialogTitle>
          <AlertDialogDescription>
            退出会停止运行中的子代理，并取消排队中的工作。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel data-chat-team-cancel>取消</AlertDialogCancel>
          <Button type="button" variant="destructive" onClick={onConfirm}>
            停止工作并退出
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function DeleteChatButton({
  connection,
  target,
  revision,
  disabled,
  setError,
  onDeleted,
}: {
  connection: AgentConnection;
  target: ZCodeAgentSessionTarget;
  revision?: number;
  disabled: boolean;
  setError: (message: string) => void;
  onDeleted: () => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const { workspacePath, workspaceIdentity } = target;
  const deleteDisabled = disabled || deleting;
  async function deleteSession() {
    if (deleteDisabled) return;
    setDeleting(true);
    setError("");
    try {
      const request = conversationCommand(
        connection,
        { workspacePath, workspaceIdentity },
        target.sessionId,
        "deleteSession",
        {},
        revision,
      );
      const ack = await submitConversationCommand(connection, request);
      if (ack.status === "accepted" || ack.status === "duplicate") {
        onDeleted();
      } else {
        setError(ack.message ?? "无法删除会话。");
      }
    } catch {
      setError("暂时无法确认删除结果，请刷新后核对。");
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  return (
    <AlertDialog
      open={confirmDelete}
      onOpenChange={(open) => {
        if (!deleting) setConfirmDelete(open);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button
          type="button"
          size="icon-md"
          variant="ghost"
          className="text-foreground-subtle hover:text-destructive"
          disabled={deleteDisabled}
          aria-label="删除会话"
          title="删除会话"
        >
          <Trash2 className="size-4" aria-hidden="true" />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除当前会话？</AlertDialogTitle>
          <AlertDialogDescription>
            将永久删除此会话的 OMP 原始记录和关联文件，网页和命令行（OMP
            TUI）两端都会失去这段历史，无法撤销。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={deleteDisabled}
            onClick={() => void deleteSession()}
          >
            {deleting ? "删除中…" : "确认删除"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
