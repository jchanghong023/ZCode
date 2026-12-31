import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RecentChatDirectory, ZCodeAgentSessionTarget } from "@zcode/client/aireq";
import type { ModelSelection } from "@zcode/shared/model-selection";
import { createUuid } from "@zcode/shared/uuid";
import {
  COMMAND_QUERY_UNAVAILABLE_REASON,
  PROTOCOL_V4_LIMITS,
  parseConversationSlashCommand,
  webCommandAckSchema,
  webCommandsQueryResultSchema,
  type AttachmentRef,
  type CommandAck,
  type CommandKey,
  type CommandPayloadMap,
  type CommandEnvelope,
  type ReturnedConversationInput,
  type RoleModels,
} from "@zcode/shared/zcode-protocol-v4";
import {
  createChatAttachmentBatch,
  formatUserFacingError,
  appendPromptHistoryEntry,
  persistPromptHistoryEntries,
  readPromptHistoryEntries,
} from "@zcode/ui/web-chat-view";
import type { AgentConnection } from "./useAgentConnection.js";

type StreamingOptions = Pick<
  CommandPayloadMap["sendText"],
  "streamingBehavior" | "expectedForegroundExecutionId"
>;

export type ChatAttachment = File | AttachmentRef;
export const maxChatFiles = 8;
const attachmentLimitError = `最多添加 ${maxChatFiles} 个附件。`;

export interface ChatDraft {
  model?: ModelSelection | null;
  roleModels?: RoleModels;
  files?: ChatAttachment[];
  text: string;
  receipt?: "sending" | "checking" | "unknown";
  error?: string;
}

const emptyDraft: ChatDraft = { text: "" };
const emptyPromptHistory: readonly string[] = [];
const draftKeyOf = (target: ZCodeAgentSessionTarget | null) =>
  target
    ? JSON.stringify([target.workspaceIdentity?.trim() || target.workspacePath, target.sessionId])
    : "";
const promptHistoryKeyOf = (clientId: string, draftKey: string) =>
  `web-chat:${clientId}:${draftKey}`;

interface InputState {
  target: ZCodeAgentSessionTarget | null;
  viewVersion: number;
  drafts: Record<string, ChatDraft>;
  newKey: string;
  recoveries: Record<string, { target: ZCodeAgentSessionTarget | null; label: string }>;
}

type WorkspaceTarget = Pick<ZCodeAgentSessionTarget, "workspacePath" | "workspaceIdentity">;

export function conversationCommand(
  connection: AgentConnection,
  workspace: WorkspaceTarget,
  sessionId: string | null,
  type: CommandEnvelope["type"],
  payload: unknown,
  baseRevision?: number,
) {
  const envelope: Omit<CommandEnvelope, "workspace"> = {
    commandId: createUuid(),
    clientId: connection.clientId,
    issuedAt: Date.now(),
    sessionId,
    type,
    payload,
    ...(baseRevision === undefined ? {} : { baseRevision }),
  };
  return { ...workspace, envelope };
}

type CommandRequest = ReturnType<typeof conversationCommand>;
interface PendingSend {
  created?: ZCodeAgentSessionTarget;
  files?: ChatAttachment[];
  uploading?: boolean;
  command: CommandKey;
  text: string;
  workspace: WorkspaceTarget;
  sentOn: AgentConnection;
  checkingOn?: AgentConnection;
  key: string;
  batch?: ReturnType<typeof createChatAttachmentBatch>;
  viewVersion: number;
}

// 发送待核对时仍可编辑草稿；只消费原提交的内容，不误删后加的附件。
function remainingFiles(send: PendingSend, files: ChatDraft["files"]): ChatDraft["files"] {
  const submitted = send.files;
  if (!submitted) return files;
  if (submitted === files) return undefined;
  return files?.filter((file) => !submitted.includes(file));
}

async function withReceiptDeadline<T>(request: Promise<T>): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("Command receipt timed out")),
          PROTOCOL_V4_LIMITS.conversationQueryTimeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

export async function submitConversationCommand(
  connection: AgentConnection,
  request: CommandRequest,
) {
  const ack = webCommandAckSchema.parse(
    await withReceiptDeadline(connection.agent.sendConversationCommandV4(request)),
  );
  if (ack.commandId !== request.envelope.commandId) throw new Error("Command receipt mismatch");
  return ack;
}

function updateDraft(current: InputState, key: string, update: (draft: ChatDraft) => ChatDraft) {
  const previous = current.drafts[key] ?? emptyDraft;
  const next = update(previous);
  return next === previous ? current : { ...current, drafts: { ...current.drafts, [key]: next } };
}

export function useChatInput(
  clientId: string,
  connection: AgentConnection | null,
  onActivity: () => void,
  recent?: readonly RecentChatDirectory[],
) {
  const [state, setState] = useState<InputState>({
    target: null,
    viewVersion: 0,
    drafts: {},
    newKey: "new:0",
    recoveries: {},
  });
  // This map owns the original RPC identity and prevents a second dispatch before React renders.
  const [pending] = useState(() => new Map<string, PendingSend>());
  const [pendingReleases] = useState(() => new Set<PendingSend>());
  const latestConnection = useRef<AgentConnection | null>(null);
  const key = draftKeyOf(state.target) || state.newKey;
  const draft = state.drafts[key] ?? emptyDraft;
  // 仅未交付的首发需要临时入口。已结算且列入团队历史后移除，避免挤出最近 20 条时重新出现。
  const recoveries = useMemo(() => {
    let next = state.recoveries;
    for (const group of recent ?? []) {
      for (const session of group.sessions) {
        const sessionKey = draftKeyOf(session);
        if (session.running || !next[sessionKey]) continue;
        if (next === state.recoveries) next = { ...next };
        delete next[sessionKey];
      }
    }
    return next;
  }, [recent, state.recoveries]);
  if (recoveries !== state.recoveries) setState({ ...state, recoveries });
  const [promptHistories, setPromptHistories] = useState<Record<string, readonly string[]>>({});
  const savedPromptHistory = useMemo(
    () => (state.target ? readPromptHistoryEntries(promptHistoryKeyOf(clientId, key)) : emptyPromptHistory),
    [clientId, key, state.target],
  );
  const recordAcceptedPrompt = useCallback(
    (sessionKey: string, text: string) => {
      const storageKey = promptHistoryKeyOf(clientId, sessionKey);
      let saved = emptyPromptHistory;
      try {
        const storage = window.localStorage;
        saved = readPromptHistoryEntries(storageKey, storage);
        const entries = appendPromptHistoryEntry(saved, text);
        persistPromptHistoryEntries(storageKey, entries, storage);
        setPromptHistories((current) => ({ ...current, [sessionKey]: entries }));
      } catch {
        // 浏览器拒绝写入时也要完成发送回执，并保留当前页面已记录的历史。
        setPromptHistories((current) => ({
          ...current,
          [sessionKey]: appendPromptHistoryEntry(current[sessionKey] ?? saved, text),
        }));
      }
    },
    [clientId],
  );
  const releaseUploads = useCallback(
    function release(send: PendingSend, candidate: AgentConnection) {
      const batch = send.batch;
      if (!batch || candidate.clientId !== send.sentOn.clientId) return;
      pendingReleases.delete(send);
      // 退回也能证明接纳。结算后释放临时上传句柄；实际引用由服务端保护，未决时不能释放。
      void batch.release(candidate.agent).catch(() => {
        const next = latestConnection.current;
        if (next && next !== candidate && next.clientId === candidate.clientId) release(send, next);
        else pendingReleases.add(send);
      });
    },
    [pendingReleases],
  );

  const restoreReturnedInputs = useCallback(
    (inputs: readonly ReturnedConversationInput[]) => {
      const send = pending.get(key);
      if (send && !inputs.some((input) => input.sourceCommandId === send.command.commandId))
        return false;
      if (!send && draft.receipt) return false;
      if (send) {
        pending.delete(key);
        releaseUploads(send, connection ?? send.sentOn);
        recordAcceptedPrompt(send.key, send.text);
      }
      setState((current) =>
        updateDraft(current, key, (previous) => {
          // A return also proves admission if the original send ACK has not arrived.
          const localFiles = (send ? remainingFiles(send, previous.files) : previous.files) ?? [];
          const localText = send?.text === previous.text ? "" : previous.text;
          return {
            ...previous,
            files: [...inputs.flatMap((input) => input.attachments), ...localFiles],
            text: [...inputs.map((input) => input.text), localText].filter(Boolean).join("\n\n"),
            receipt: undefined,
          };
        }),
      );
      return true;
    },
    [connection, draft.receipt, key, pending, recordAcceptedPrompt, releaseUploads],
  );

  const updateReceipt = useCallback(
    (send: PendingSend, receipt: ChatDraft["receipt"]) => {
      if (pending.get(send.key) !== send) return;
      setState((current) => updateDraft(current, send.key, (draft) => ({ ...draft, receipt })));
    },
    [pending],
  );

  const finish = useCallback(
    (
      send: PendingSend,
      ack: CommandAck | undefined,
      error?: string,
      receiptConnection?: AgentConnection,
    ) => {
      if (pending.get(send.key) !== send) return;
      if (
        ack &&
        (ack.commandId !== send.command.commandId ||
          ack.reasonCode === COMMAND_QUERY_UNAVAILABLE_REASON)
      ) {
        updateReceipt(send, "unknown");
        return;
      }
      const accepted = ack?.status === "accepted" || ack?.status === "duplicate";
      const created =
        accepted && ack.result?.type === "createSession" && ack.result.workspace
          ? { ...ack.result.workspace, sessionId: ack.result.sessionId }
          : send.created;
      if (accepted && send.command.sessionId === null && !created) {
        updateReceipt(send, "unknown");
        return;
      }
      pending.delete(send.key);
      releaseUploads(send, receiptConnection ?? send.sentOn);
      // 首发前没有会话作用域；用接纳回执中的规范工作区和会话 ID 记入历史。
      if (accepted) recordAcceptedPrompt(created ? draftKeyOf(created) : send.key, send.text);
      setState((current) => {
        const previous = current.drafts[send.key] ?? emptyDraft;
        const matchesText = previous.text === send.text;
        const matchesDraft = matchesText && previous.files === send.files;
        const next = updateDraft(current, send.key, (draft) => ({
          ...draft,
          files: accepted ? remainingFiles(send, draft.files) : draft.files,
          text: accepted && matchesText ? "" : draft.text,
          receipt: undefined,
          error: accepted ? undefined : (error ?? ack?.message ?? "消息未发送，请重试。"),
        }));
        if (!accepted || !created) return next;
        // 无正文历史的模型失败只向原客户端退回。保留正式目标供重开订阅、签收，
        // 但迟到回执不能导航离开当前编辑，也不能覆盖首发期间追加的内容。
        const recoveries = { ...next.recoveries };
        const sessionKey = draftKeyOf(created);
        recoveries[sessionKey] = { target: created, label: send.text.slice(0, 48) || "附件会话" };
        if (matchesDraft) delete recoveries[send.key];
        if (current.viewVersion !== send.viewVersion || !matchesDraft)
          return { ...next, recoveries };
        return { ...next, recoveries, target: created, viewVersion: current.viewVersion + 1 };
      });
      if (accepted) onActivity();
    },
    [
      onActivity,
      pending,
      recordAcceptedPrompt,
      releaseUploads,
      updateReceipt,
    ],
  );

  const checkReceipt = useCallback(
    async (candidate: AgentConnection, send: PendingSend) => {
      if (
        candidate.clientId !== send.sentOn.clientId ||
        send.checkingOn === candidate ||
        pending.get(send.key) !== send
      )
        return;
      send.checkingOn = candidate;
      updateReceipt(send, "checking");
      try {
        const { results } = webCommandsQueryResultSchema.parse(
          await withReceiptDeadline(
            candidate.agent.queryConversationCommandsV4({
              ...send.workspace,
              commands: [send.command],
            }),
          ),
        );
        if (send.checkingOn !== candidate) return;
        const result = results.find(
          ({ key }) =>
            key.commandId === send.command.commandId && key.sessionId === send.command.sessionId,
        )?.result;
        if (result && result !== "unknown") finish(send, result, undefined, candidate);
        else updateReceipt(send, "unknown");
      } catch {
        if (send.checkingOn === candidate) updateReceipt(send, "unknown");
      } finally {
        if (send.checkingOn === candidate) send.checkingOn = undefined;
      }
    },
    [finish, pending, updateReceipt],
  );

  useLayoutEffect(() => {
    latestConnection.current = connection;
    return () => {
      latestConnection.current = null;
    };
  }, [connection]);

  // On a new connection query each outstanding command with its original scope, never re-send it.
  useEffect(() => {
    if (!connection) return;
    for (const send of pending.values()) {
      if (!send.uploading && send.sentOn !== connection) void checkReceipt(connection, send);
    }
    for (const send of pendingReleases) releaseUploads(send, connection);
  }, [checkReceipt, connection, pending, pendingReleases, releaseUploads]);

  async function send(text: string, streamingOptions: StreamingOptions = {}) {
    const files = draft.files;
    if (!connection || pending.has(key) || (!text.trim() && !files?.length)) return;
    if (files && files.length > maxChatFiles) return;
    if (parseConversationSlashCommand(text).kind === "unsupported") {
      setState((current) =>
        updateDraft(current, key, (previous) => ({
          ...previous,
          error: formatUserFacingError("fault.command.unsupportedSlashCommand", "消息未发送。"),
        })),
      );
      return;
    }
    const target = state.target;
    const workspace = target
      ? { workspacePath: target.workspacePath, workspaceIdentity: target.workspaceIdentity }
      : { workspacePath: "." };
    const config = {
      modelOverridden: Boolean(draft.model),
      modelSelection: draft.model ?? undefined,
      roleModels: draft.roleModels,
    };
    let request = target
      ? conversationCommand(connection, workspace, target.sessionId, "sendText", {
          text,
          ...streamingOptions,
        })
      : conversationCommand(connection, workspace, null, "createSession", {
          config,
          ...(!files?.length && { firstInput: { text } }),
        });
    const attempt: PendingSend = {
      command: { commandId: request.envelope.commandId, sessionId: request.envelope.sessionId },
      text,
      workspace,
      files,
      uploading: Boolean(files?.length),
      sentOn: connection,
      key,
      viewVersion: state.viewVersion,
    };
    pending.set(key, attempt);
    setState((current) =>
      updateDraft(
        target ? current : {
          ...current,
          recoveries: {
            ...current.recoveries,
            [key]: { target: null, label: text.slice(0, 48) || "附件草稿" },
          },
        },
        key,
        (previous) => ({
          ...previous,
          text,
          receipt: "sending",
          error: undefined,
        }),
      ),
    );
    try {
      if (files?.length) {
        let owner = target;
        if (!owner) {
          const ack = await submitConversationCommand(connection, request);
          if (
            (ack.status !== "accepted" && ack.status !== "duplicate") ||
            ack.result?.type !== "createSession" ||
            !ack.result.workspace
          ) {
            finish(attempt, undefined, ack.message ?? "无法创建附件会话。");
            return;
          }
          owner = { ...ack.result.workspace, sessionId: ack.result.sessionId };
          attempt.created = owner;
        }
        const scope = {
          workspacePath: owner.workspacePath,
          workspaceIdentity: owner.workspaceIdentity,
        };
        const attachments: AttachmentRef[] = [];
        for (const file of files) {
          if (file instanceof File) {
            attempt.batch ??= createChatAttachmentBatch(connection.agent);
            attachments.push(await attempt.batch.upload(scope, owner.sessionId, file));
          } else {
            attachments.push(file);
          }
        }
        request = conversationCommand(connection, scope, owner.sessionId, "sendText", {
          text,
          attachments,
          ...streamingOptions,
        });
        attempt.workspace = scope;
        attempt.command = { commandId: request.envelope.commandId, sessionId: owner.sessionId };
        attempt.uploading = false;
      }
      finish(attempt, await submitConversationCommand(connection, request));
    } catch (cause) {
      if (attempt.uploading) {
        finish(attempt, undefined, cause instanceof Error ? cause.message : "附件上传失败。");
      } else if (
        cause instanceof Error &&
        "code" in cause &&
        // 排空在调用会话服务前就拒绝了写入，查询命令日志也不会产生回执。
        (cause.code === "fault.chat.invalidDirectory" || cause.code === "INSTANCE_DRAINING")
      ) {
        finish(attempt, undefined, cause.message);
      } else if (!attempt.checkingOn) {
        updateReceipt(attempt, "unknown");
      }
    }
  }

  return {
    target: state.target,
    draftKey: key,
    draft,
    promptHistory: promptHistories[key] ?? savedPromptHistory,
    restoreReturnedInputs,
    draftModel: draft.model ?? null,
    draftRoleModels: draft.roleModels,
    setDraftRoleModels: (roleModels: RoleModels) =>
      setState((current) => updateDraft(current, key, (previous) => ({ ...previous, roleModels }))),
    recoveries: state.recoveries,
    reopen: (recoveryKey: string) =>
      setState((current) => {
        const recovery = current.recoveries[recoveryKey];
        if (!recovery) return current;
        const active = current.drafts[current.newKey];
        // 手动恢复另一份首发时，也为正在编辑的新草稿留出返回入口。
        const keepActive = !current.target && !current.recoveries[current.newKey] && active &&
          (active.text || active.files?.length);
        return {
          ...current,
          target: recovery.target,
          recoveries: keepActive ? {
            ...current.recoveries,
            [current.newKey]: { target: null, label: active.text.slice(0, 48) || "附件草稿" },
          } : current.recoveries,
          newKey: recovery.target ? current.newKey : recoveryKey,
          viewVersion: current.viewVersion + 1,
        };
      }),
    select: (target: ZCodeAgentSessionTarget | null) =>
      setState((current) => {
        if (target && draftKeyOf(current.target) === draftKeyOf(target)) return current;
        const viewVersion = current.viewVersion + 1;
        if (target) return { ...current, target, viewVersion };
        // 新建始终空白；在途、被拒的首发草稿仍以各自的键接收回执。
        const drafts = { ...current.drafts };
        if (!current.recoveries[current.newKey]) delete drafts[current.newKey];
        return { ...current, target, viewVersion, drafts, newKey: `new:${viewVersion}` };
      }),
    setFiles: (update: (files: ChatAttachment[]) => ChatAttachment[]) =>
      setState((current) =>
        updateDraft(current, key, (draft) => {
          const files = update(draft.files ?? []);
          // 退回批次合入本地草稿可能超限；逐个移除时仍须提交较短的列表。
          if (files.length > maxChatFiles && files.length >= (draft.files?.length ?? 0))
            return { ...draft, error: attachmentLimitError };
          if (
            files.some(
              (file) => file instanceof File && file.size > PROTOCOL_V4_LIMITS.attachmentMaxBytes,
            )
          )
            return { ...draft, error: "单个附件不能超过 20 MiB。" };
          return { ...draft, files, error: undefined };
        }),
      ),
    setDraftModel: (model: ModelSelection | null) =>
      setState((current) => updateDraft(current, key, (previous) => ({ ...previous, model }))),
    setText: (text: string) =>
      setState((current) =>
        updateDraft(current, key, (draft) => (draft.text === text ? draft : { ...draft, text })),
      ),
    send,
    checkReceipt: () => {
      const attempt = pending.get(key);
      if (connection && attempt) void checkReceipt(connection, attempt);
    },
  };
}
