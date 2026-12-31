import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, type ReactNode } from "react";
import { PROTOCOL_V4_LIMITS } from "@zcode/shared/zcode-protocol-v4";
import type { ConversationCommandCatalogEntry } from "@zcode/shared/zcode-protocol-v4";
import type { ChatMentionSources } from "@zcode/client/aireq";
import {
  ChatPromptEditor,
  openAttachmentPicker,
  registerImageComposerTarget,
  type LexicalChatInputHandle,
} from "@zcode/ui/web-chat-view";

import { X } from "lucide-react";
import { Button } from "@zcode/ui/button";
import { maxChatFiles, type ChatDraft, type useChatInput } from "./useChatInput.js";

const chatInputTestId = "web-chat-input";

export function ChatComposer({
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
  canSubmitText,
  send,
  conversationCommands,
  stopButton,
  submitControl,
}: {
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
  canSubmitText: (text: string) => boolean;
  send: (text: string) => void;
  conversationCommands: readonly ConversationCommandCatalogEntry[];
  stopButton?: ReactNode;
  submitControl?: ReactNode;
}) {
  const editor = useRef<LexicalChatInputHandle>(null);
  const editorText = useRef("");
  const picker = useRef<HTMLInputElement>(null);
  const files = draft.files ?? [];
  const hasDraft = Boolean(draft.text.trim() || files.length);
  const overLimit = files.length > maxChatFiles;
  const canSubmit = !disabled && !draft.receipt && !overLimit;
  const appendPreview = useEffectEvent((file: File) => {
    if (files.length >= maxChatFiles || file.size > PROTOCOL_V4_LIMITS.attachmentMaxBytes) return false;
    setFiles((previous) => [...previous, file]);
    return true;
  });
  useLayoutEffect(() => {
    // 仅挂载的主输入器接收；按草稿键卸载时立即注销，异步圈画导出不能跨会话追加。
    if (disabled) return;
    return registerImageComposerTarget({ append: (file) => appendPreview(file) });
  }, [disabled]);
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
      promptHistory={promptHistory}
      enableMentionPanel={Boolean(mentionSources)}
      mentionSources={mentionSources}
      conversationCommands={conversationCommands}
      // Bugfix：建议只属于空草稿。此前只判正文，已添加附件（正文仍为空）时仍显示建议并可填入，
      // 与「空草稿」口径不符；files 已在函数上方解构，直接并入同一门禁。
      composerPredictions={
        !disabled && !draft.text && files.length === 0 && !draft.receipt ? predictions : undefined
      }
      submitDisabled={!canSend}
      submitLabel="发送消息"
      submitControl={showStop ? stopButton : submitControl}
      betweenCancelAndSubmitAction={
        <>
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
    <div className="chat-composer-frame">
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
      {overLimit && (
        <p role="alert" className="px-3 pt-2 text-ui-sm text-destructive">
          最多添加 {maxChatFiles} 个附件，请移除 {files.length - maxChatFiles} 个后再发送。
        </p>
      )}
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
                onClick={() => setFiles((previous) => previous.filter((_, i) => i !== index))}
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
