import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import type {
  IZCodeAgentService,
  ZCodeAgentSendSubagentTextParams,
  ZCodeAgentSessionTarget,
} from "@zcode/services/zcode-agent";
import { createUuid } from "@zcode/shared/uuid";
import {
  COMMAND_QUERY_UNAVAILABLE_REASON,
  PROTOCOL_V4_LIMITS,
  type WebCommandAck,
} from "@zcode/shared/zcode-protocol-v4";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog.js";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { LexicalChatInputHandle } from "@/LexicalChatInput.js";
import { ChatPromptEditor } from "@/prompt-editor/ChatPromptEditor.js";
import type { ConversationAgentDisplayItem } from "./ConversationAgentStrip.js";

type Agent = Pick<
  IZCodeAgentService,
  "sendConversationSubagentTextV4" | "queryConversationCommandsV4"
>;

export interface ConversationAgentComposerProps {
  agent: Agent | null;
  target: ZCodeAgentSessionTarget | null;
  selectedAgent: Pick<
    ConversationAgentDisplayItem,
    "id" | "label" | "displayLabel" | "canSend" | "sendDisabledReason"
  > | null;
  /** Product and stable actor/client owner; must not change on reconnect. */
  draftNamespace: string;
  parentWritable: boolean;
  afterAccepted: (agentId: string) => void;
  /** Match the host's parent-draft durability. */
  persistDraft?: boolean;
  enterSubmits?: boolean;
  enableSlashCommandPanel?: boolean;
  showRecipient?: boolean;
  className?: string;
  /** Keeps the child input surface at the main composer height while switching agents. */
  shellMinHeight?: number;
}

type Receipt = { commandId: string; version: number; phase: "sending" | "unknown" | "checking" };
type Draft = { text: string; version: number; receipt?: Receipt; rejected?: boolean };

const EMPTY_DRAFT: Draft = { text: "", version: 0 };
const drafts = new Map<string, Draft>();
const listeners = new Map<string, Set<() => void>>();

function readDraft(key: string, persist: boolean): Draft {
  const cached = drafts.get(key);
  if (cached) return cached;
  let draft = EMPTY_DRAFT;
  if (persist && typeof window !== "undefined") {
    try {
      const saved = window.localStorage.getItem(key);
      if (saved) {
        const { text, version, receipt } = JSON.parse(saved) as Partial<Draft>;
        if (typeof text === "string" && typeof version === "number") {
          draft = {
            text,
            version,
            ...(receipt &&
            typeof receipt.commandId === "string" &&
            typeof receipt.version === "number"
              ? {
                  receipt: {
                    commandId: receipt.commandId,
                    version: receipt.version,
                    phase: "unknown",
                  },
                }
              : {}),
          };
        }
      }
    } catch {
      // Drafts remain available in the current browser session if storage is unavailable.
    }
  }
  if (persist) drafts.set(key, draft);
  return draft;
}

function writeDraft(key: string, persist: boolean, draft: Draft) {
  const keep = Boolean(draft.text || draft.receipt);
  if (keep || draft.rejected) drafts.set(key, draft);
  else drafts.delete(key);
  if (persist) {
    try {
      if (keep) window.localStorage.setItem(key, JSON.stringify(draft));
      else window.localStorage.removeItem(key);
    } catch {
      // The current browser session still owns the in-memory draft.
    }
  }
  listeners.get(key)?.forEach((notify) => notify());
}

const NO_COMMANDS = [] as const;

async function withReceiptDeadline<T>(request: Promise<T>): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("Subagent command receipt timed out")),
          PROTOCOL_V4_LIMITS.conversationQueryTimeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

export function ConversationAgentComposer(props: ConversationAgentComposerProps) {
  const { target, selectedAgent, draftNamespace } = props;
  if (!target || !selectedAgent) return null;
  const draftKey = `zcode:subagent-draft:${JSON.stringify([
    draftNamespace,
    target.workspaceIdentity?.trim() || target.workspacePath,
    target.sessionId,
    selectedAgent.id,
  ])}`;
  return (
    <ScopedAgentComposer
      key={draftKey}
      {...props}
      target={target}
      selectedAgent={selectedAgent}
      draftKey={draftKey}
    />
  );
}

function ScopedAgentComposer({
  agent,
  target,
  selectedAgent,
  parentWritable,
  afterAccepted,
  persistDraft = false,
  enterSubmits,
  enableSlashCommandPanel,
  showRecipient = false,
  className,
  shellMinHeight,
  draftKey,
}: Omit<ConversationAgentComposerProps, "target" | "selectedAgent"> & {
  target: NonNullable<ConversationAgentComposerProps["target"]>;
  selectedAgent: NonNullable<ConversationAgentComposerProps["selectedAgent"]>;
  draftKey: string;
}) {
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  const { id: agentId, label, displayLabel, canSend, sendDisabledReason } = selectedAgent;
  const recipientName = showRecipient ? displayLabel : label;
  const { sessionId, workspacePath, workspaceIdentity } = target;
  const read = useCallback(() => readDraft(draftKey, persistDraft), [draftKey, persistDraft]);
  const subscribe = useCallback(
    (notify: () => void) => {
      const set = listeners.get(draftKey) ?? new Set();
      set.add(notify);
      listeners.set(draftKey, set);
      return () => {
        set.delete(notify);
        if (!set.size) listeners.delete(draftKey);
      };
    },
    [draftKey],
  );
  const draft = useSyncExternalStore(subscribe, read, () => EMPTY_DRAFT);
  const editor = useRef<LexicalChatInputHandle>(null);
  const editorText = useRef("");
  const composing = useRef(false);
  const reconcileAfterComposition = useRef(false);
  const [isComposing, setIsComposing] = useState(false);
  const [endingReceipt, setEndingReceipt] = useState<Receipt | null>(null);

  const onChange = useCallback(
    (text: string) => {
      editorText.current = text;
      const current = read();
      if (current.text === text) return;
      writeDraft(draftKey, persistDraft, {
        ...current,
        text,
        version: current.version + 1,
        rejected: undefined,
      });
    },
    [draftKey, persistDraft, read],
  );

  useEffect(() => {
    function applyDraft() {
      const input = editor.current;
      const text = read().text;
      if (!input || editorText.current === text || composing.current) return;
      editorText.current = text;
      if (text) input.setText(text);
      else input.clear();
    }
    if (isComposing) return;
    if (reconcileAfterComposition.current) {
      // Let Lexical publish the committed IME input before an ACK can reset the editor.
      const frame = requestAnimationFrame(() => {
        reconcileAfterComposition.current = false;
        applyDraft();
      });
      return () => cancelAnimationFrame(frame);
    }
    applyDraft();
  }, [draft.text, isComposing, read]);

  useEffect(() => {
    if (agent) return;
    const current = read();
    if (!current.receipt || current.receipt.phase === "unknown") return;
    writeDraft(draftKey, persistDraft, {
      ...current,
      receipt: { ...current.receipt, phase: "unknown" },
    });
  }, [agent, draftKey, persistDraft, read]);

  function settle(receipt: Receipt, ack?: WebCommandAck) {
    const current = read();
    if (current.receipt !== receipt) return;
    if (
      !ack ||
      ack.commandId !== receipt.commandId ||
      ack.reasonCode === COMMAND_QUERY_UNAVAILABLE_REASON ||
      ack.status === "duplicate"
    ) {
      writeDraft(draftKey, persistDraft, { ...current, receipt: { ...receipt, phase: "unknown" } });
      return;
    }
    const accepted = ack.status === "accepted";
    writeDraft(draftKey, persistDraft, {
      text: accepted && current.version === receipt.version ? "" : current.text,
      version: current.version,
      rejected: !accepted,
    });
    if (accepted) afterAccepted(agentId);
  }

  async function submitText(text: string) {
    const current = read();
    if (
      !agent ||
      !parentWritable ||
      !canSend ||
      composing.current ||
      current.receipt ||
      !text.trim()
    )
      return;
    const receipt: Receipt = {
      commandId: createUuid(),
      version: current.version + 1,
      phase: "sending",
    };
    writeDraft(draftKey, persistDraft, { text, version: receipt.version, receipt });
    const params: ZCodeAgentSendSubagentTextParams = {
      workspacePath,
      workspaceIdentity,
      sessionId,
      agentId,
      text,
      commandId: receipt.commandId,
    };
    try {
      settle(receipt, await withReceiptDeadline(agent.sendConversationSubagentTextV4(params)));
    } catch {
      settle(receipt);
    }
  }

  async function checkReceipt() {
    const current = read();
    if (!agent || current.receipt?.phase !== "unknown") return;
    const receipt: Receipt = { ...current.receipt, phase: "checking" };
    writeDraft(draftKey, persistDraft, { ...current, receipt });
    try {
      const { results } = await withReceiptDeadline(
        agent.queryConversationCommandsV4({
          workspacePath,
          workspaceIdentity,
          commands: [{ sessionId, commandId: receipt.commandId }],
        }),
      );
      const result = results.find(
        ({ key }) => key.sessionId === sessionId && key.commandId === receipt.commandId,
      )?.result;
      settle(receipt, result === "unknown" ? undefined : result);
    } catch {
      settle(receipt);
    }
  }

  function endReceiptCheck() {
    const current = read();
    // 只解除确认时选中的回执，不撤销原命令。后续响应仍须通过 settle 的回执身份核对。
    if (!endingReceipt || current.receipt !== endingReceipt) return;
    writeDraft(draftKey, persistDraft, { text: current.text, version: current.version });
  }

  const phase = draft.receipt?.phase;
  const editable = parentWritable && canSend;
  const status =
    phase === "sending"
      ? zh
        ? "正在发送…"
        : "Sending…"
      : phase === "checking"
        ? zh
          ? "正在核对发送回执…"
          : "Checking send receipt…"
        : phase === "unknown"
          ? zh
            ? "发送结果待确认，草稿已保留。"
            : "Send unconfirmed. Your draft was kept."
          : draft.rejected
            ? zh
              ? "消息未发送，草稿已保留。"
              : "Message not sent. Your draft was kept."
            : undefined;
  const unavailable = !agent
    ? zh
      ? "连接已断开，暂时无法发送。"
      : "Disconnected. Sending is unavailable."
    : !parentWritable || sendDisabledReason === "parentReadOnly"
      ? zh
        ? "当前父会话无发送权限。"
        : "You cannot send to this parent conversation."
      : sendDisabledReason === "nativeUnavailable"
        ? zh
          ? "此子代理当前无法继续对话，仍可查看历史。"
          : "This subagent cannot continue the conversation. Its history is still available."
        : !canSend
          ? zh
            ? "此子代理当前不接收消息，仍可查看对话。"
            : "This subagent is not accepting messages. You can still read the conversation."
          : undefined;
  const recipient = zh ? `发给：${recipientName}` : `To: ${recipientName}`;
  const shellStyle =
    shellMinHeight === undefined
      ? undefined
      : ({ "--subagent-composer-min-height": `${shellMinHeight}px` } as CSSProperties);

  return (
    <div
      className={className}
      style={shellStyle}
      onCompositionStartCapture={() => {
        composing.current = true;
        reconcileAfterComposition.current = true;
        setIsComposing(true);
      }}
      onCompositionEndCapture={() => {
        composing.current = false;
        setIsComposing(false);
      }}
    >
      <ChatPromptEditor
        workspacePath={workspacePath}
        workspaceIdentity={workspaceIdentity}
        taskId={null}
        inputApiRef={editor}
        inputLabel={recipient}
        placeholder={zh ? "输入消息…" : "Write a message…"}
        enableMentionPanel={false}
        enableSlashCommandPanel={enableSlashCommandPanel}
        conversationCommands={NO_COMMANDS}
        enterSubmits={enterSubmits}
        disabled={!editable}
        disabledReason={unavailable}
        submitting={phase === "sending"}
        shellClassName={
          shellMinHeight === undefined
            ? undefined
            : "min-h-[var(--subagent-composer-min-height)] [&>[data-composer-toolbar]]:mt-auto"
        }
        submitDisabled={!agent || !editable || Boolean(phase) || isComposing || !draft.text.trim()}
        submitLabel={zh ? `发送给${recipientName}` : `Send to ${recipientName}`}
        className="[&_[data-composer-leading-content]]:min-w-0 [&_[data-composer-leading-content]]:shrink"
        leadingActions={
          showRecipient || unavailable || status ? (
            // 接收方和反馈共用工具栏，切换子代理时不增加输入框高度。
            <div className="flex min-w-0 items-center gap-2">
              {showRecipient ? (
                <span
                  className="min-w-0 max-w-40 truncate text-ui-caption font-medium"
                  title={recipient}
                >
                  {recipient}
                </span>
              ) : null}
              {unavailable || status ? (
                <div
                  role="status"
                  tabIndex={0}
                  className="max-h-7 min-w-0 flex-1 overflow-y-auto overscroll-contain rounded-sm text-ui-caption wrap-anywhere text-foreground-subtle focus-visible:ring-1 focus-visible:ring-input-border-focused"
                >
                  {unavailable ? <p>{unavailable}</p> : null}
                  {status ? <p>{status}</p> : null}
                </div>
              ) : null}
            </div>
          ) : null
        }
        submitControl={
          phase === "unknown" || phase === "checking" ? (
            <AlertDialog
              open={endingReceipt !== null}
              onOpenChange={(open) => {
                const receipt = read().receipt;
                setEndingReceipt(open && receipt?.phase === "unknown" ? receipt : null);
              }}
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-7"
                data-subagent-receipt-action=""
                disabled={!agent || phase === "checking"}
                onClick={() => void checkReceipt()}
              >
                {zh ? "核对发送回执" : "Check send receipt"}
              </Button>
              {phase === "unknown" && (
                <AlertDialogTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-7"
                    data-subagent-receipt-action=""
                  >
                    {zh ? "结束核对" : "End receipt check"}
                  </Button>
                </AlertDialogTrigger>
              )}
              <AlertDialogContent
                onCloseAutoFocus={(event) => {
                  if (read().receipt?.phase === "unknown") return;
                  event.preventDefault();
                  editor.current?.focus();
                }}
              >
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {zh ? "结束发送回执核对？" : "End the send receipt check?"}
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    {zh
                      ? "原消息可能已送达，再次发送可能造成重复。结束核对会保留当前草稿，不会自动发送。"
                      : "The original message may have been delivered. Sending again could create a duplicate. Ending the check keeps your draft without sending it."}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel type="button" className="max-md:min-h-12">
                    {zh ? "取消" : "Cancel"}
                  </AlertDialogCancel>
                  <AlertDialogAction
                    type="button"
                    className="max-md:min-h-12"
                    disabled={draft.receipt !== endingReceipt}
                    onClick={endReceiptCheck}
                  >
                    {zh ? "确认结束核对" : "Confirm end receipt check"}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : undefined
        }
        onChange={onChange}
        onSubmit={(text) => {
          void submitText(text);
          // Lexical must never clear before the matching native acknowledgement.
          return false;
        }}
      />
    </div>
  );
}
