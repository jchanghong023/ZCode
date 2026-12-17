import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ZCodeAgentSessionTarget } from "@zcode/client/agent";
import type { ModelSelection } from "@zcode/shared/model-selection";
import { createUuid } from "@zcode/shared/uuid";
import {
  COMMAND_QUERY_UNAVAILABLE_REASON,
  PROTOCOL_V4_LIMITS,
  webCommandAckSchema,
  webCommandsQueryResultSchema,
  type AttachmentRef,
  type CommandAck,
  type CommandKey,
  type CommandPayloadMap,
  type CommandEnvelope,
  type ConversationSnapshot,
  type ReturnedConversationInput,
  type RoleModels,
} from "@zcode/shared/zcode-protocol-v4";
import {
  createChatAttachmentBatch,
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

type LocalCommandResult = Extract<CommandAck["result"], { type: "localCommand" }>;
const renameNoticeDurationMs = 5_000;

export interface ChatDraft {
  files?: ChatAttachment[];
  text: string;
  receipt?: "sending" | "checking" | "unknown";
  error?: string;
  localResult?: LocalCommandResult;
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
  directory: string;
  historyProjectSessionId?: string;
  draftModel: ModelSelection | null;
  draftRoleModels?: RoleModels;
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
  fixedDirectory = false,
) {
  const [state, setState] = useState<InputState>({
    target: null,
    viewVersion: 0,
    drafts: {},
    directory: ".",
    draftModel: null,
  });
  // This map owns the original RPC identity and prevents a second dispatch before React renders.
  const [pending] = useState(() => new Map<string, PendingSend>());
  const [pendingReleases] = useState(() => new Set<PendingSend>());
  const latestConnection = useRef<AgentConnection | null>(null);
  const renameNoticeTimers = useRef<Set<number> | null>(null);
  useEffect(() => {
    const timers = new Set<number>();
    renameNoticeTimers.current = timers;
    return () => {
      renameNoticeTimers.current = null;
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, []);
  const key = draftKeyOf(state.target);
  const draft = state.drafts[key] ?? emptyDraft;
  const dismissLocalResult = useCallback((resultKey: string, result: LocalCommandResult) => {
    // 关闭或到期只清理这一条结果，不影响迟到的新回执和错误。
    setState((current) =>
      updateDraft(current, resultKey, (previous) =>
        previous.localResult === result ? { ...previous, localResult: undefined } : previous,
      ),
    );
  }, []);
  const [promptHistories, setPromptHistories] = useState<Record<string, readonly string[]>>({});
  const savedPromptHistory = useMemo(
    () => (key ? readPromptHistoryEntries(promptHistoryKeyOf(clientId, key)) : emptyPromptHistory),
    [clientId, key],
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
  const restoreReturnedInputs = useCallback(
    (inputs: readonly ReturnedConversationInput[]) => {
      const send = pending.get(key);
      if (send && !inputs.some((input) => input.sourceCommandId === send.command.commandId))
        return false;
      if (!send && draft.receipt) return false;
      if (send) {
        pending.delete(key);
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
    [draft.receipt, key, pending, recordAcceptedPrompt],
  );

  const updateReceipt = useCallback(
    (send: PendingSend, receipt: ChatDraft["receipt"]) => {
      if (pending.get(send.key) !== send) return;
      setState((current) => updateDraft(current, send.key, (draft) => ({ ...draft, receipt })));
    },
    [pending],
  );

  const releaseRejectedUploads = useCallback(
    function release(send: PendingSend, candidate: AgentConnection) {
      const batch = send.batch;
      if (!batch || candidate.clientId !== send.sentOn.clientId) return;
      pendingReleases.delete(send);
      // 只对明确未接纳的批次释放；断线失败时留给下一条同身份连接。
      void batch.release(candidate.agent).catch(() => {
        const next = latestConnection.current;
        if (next && next !== candidate && next.clientId === candidate.clientId) release(send, next);
        else pendingReleases.add(send);
      });
    },
    [pendingReleases],
  );

  const finish = useCallback(
    (send: PendingSend, ack: CommandAck | undefined, error?: string, candidate = send.sentOn) => {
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
      const localResult = accepted && ack.result?.type === "localCommand" ? ack.result : undefined;
      pending.delete(send.key);
      if (!accepted) releaseRejectedUploads(send, candidate);
      // 首发前没有会话作用域；用接纳回执中的规范工作区和会话 ID 记入历史。
      if (accepted) recordAcceptedPrompt(created ? draftKeyOf(created) : send.key, send.text);
      setState((current) => {
        const previous = current.drafts[send.key] ?? emptyDraft;
        const matchesText = previous.text === send.text;
        const matchesDraft = matchesText && previous.files === send.files;
        // 附件首发先创建上传目标；消息被拒时不能切到空会话，错误和原文件仍属于新草稿。
        const openCreated =
          accepted && created && matchesDraft && current.viewVersion === send.viewVersion;
        const next = updateDraft(current, send.key, (draft) => ({
          ...draft,
          files: accepted ? remainingFiles(send, draft.files) : draft.files,
          text: accepted && matchesText ? "" : draft.text,
          receipt: undefined,
          error: accepted ? undefined : (error ?? ack?.message ?? "消息未发送，请重试。"),
          localResult: localResult ?? draft.localResult,
        }));
        return openCreated
          ? {
              ...next,
              target: created,
              viewVersion: current.viewVersion + 1,
              draftModel: null,
              draftRoleModels: undefined,
            }
          : next;
      });
      const timers = renameNoticeTimers.current;
      if (localResult?.name === "rename" && timers) {
        const resultKey = send.key;
        const timer = window.setTimeout(() => {
          timers.delete(timer);
          dismissLocalResult(resultKey, localResult);
        }, renameNoticeDurationMs);
        timers.add(timer);
      }
      if (accepted) onActivity();
    },
    [
      dismissLocalResult,
      onActivity,
      pending,
      recordAcceptedPrompt,
      releaseRejectedUploads,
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

  // On a new connection query each outstanding command with its original scope, never re-send it.
  useEffect(() => {
    latestConnection.current = connection;
    if (!connection) return;
    for (const send of pending.values()) {
      if (!send.uploading && send.sentOn !== connection) void checkReceipt(connection, send);
    }
    for (const send of pendingReleases) releaseRejectedUploads(send, connection);
  }, [checkReceipt, connection, pending, pendingReleases, releaseRejectedUploads]);

  async function send(text: string, streamingOptions?: StreamingOptions) {
    if (!connection || pending.has(key) || (!text.trim() && !draft.files?.length)) return;
    const target = state.target;
    const workspace = target
      ? { workspacePath: target.workspacePath, workspaceIdentity: target.workspaceIdentity }
      : { workspacePath: state.directory.trim() };
    if (!workspace.workspacePath) return;
    const config = {
      modelOverridden: state.draftModel !== null,
      modelSelection: state.draftModel ?? undefined,
      roleModels: state.draftRoleModels,
    };
    const create = {
      config,
      ...(state.historyProjectSessionId && {
        historyProjectSessionId: state.historyProjectSessionId,
      }),
    };
    let request = target
      ? conversationCommand(connection, workspace, target.sessionId, "sendText", {
          text,
          ...streamingOptions,
        })
      : conversationCommand(connection, workspace, null, "createSession", {
          ...create,
          ...(!draft.files?.length && { firstInput: { text } }),
        });
    const attempt: PendingSend = {
      command: { commandId: request.envelope.commandId, sessionId: request.envelope.sessionId },
      text,
      workspace,
      files: draft.files,
      uploading: Boolean(draft.files?.length),
      sentOn: connection,
      key,
      viewVersion: state.viewVersion,
    };
    pending.set(key, attempt);
    setState((current) =>
      updateDraft(current, key, (previous) => ({
        ...previous,
        text,
        receipt: "sending",
        error: undefined,
        // 查询结果属于上一次操作；新提交即收起，不等发送成功。
        localResult: previous.localResult?.name === "session" ? undefined : previous.localResult,
      })),
    );
    try {
      if (draft.files?.length) {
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
        for (const file of draft.files) {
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
        cause.code === "fault.chat.invalidDirectory"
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
    dismissLocalResult: () => {
      if (draft.localResult) dismissLocalResult(key, draft.localResult);
    },
    promptHistory: promptHistories[key] ?? savedPromptHistory,
    restoreReturnedInputs,
    directory: state.directory,
    historyProjectSessionId: state.historyProjectSessionId,
    draftModel: state.draftModel,
    draftRoleModels: state.draftRoleModels,
    setDraftRoleModels: (draftRoleModels: RoleModels) =>
      setState((current) => ({ ...current, draftRoleModels })),
    returnAfterDelete: (
      deleted: ZCodeAgentSessionTarget,
      config?: ConversationSnapshot["config"],
    ) =>
      setState((current) => {
        // 删除后返回原草稿，不走顶部「新建会话」的目录继承逻辑。否则「新建任务」
        // 选中的根外项目只剩路径，模型读取和首发都会因缺少原历史标识被拒绝。
        if (draftKeyOf(current.target) !== draftKeyOf(deleted)) return current;
        const draft = current.drafts[""];
        const hasInput = draft?.text || draft?.files?.length || draft?.receipt;
        return {
          ...current,
          target: null,
          viewVersion: current.viewVersion + 1,
          // 只复制已确认的临时选择；继承默认的行仍由目录解析，不覆盖另一份待发草稿。
          ...(!hasInput &&
            config && {
              draftModel: config.modelOverridden === false ? null : (config.modelSelection ?? null),
              draftRoleModels: config.roleModels,
            }),
          // 若被删的正是项目来源，不能再用该记录证明目录可用，也不能让待发内容悄悄换目录。
          ...(current.historyProjectSessionId === deleted.sessionId && {
            directory: hasInput ? current.directory : ".",
            historyProjectSessionId: undefined,
          }),
        };
      }),
    select: (target: ZCodeAgentSessionTarget | null) =>
      setState((current) => {
        const firstDraft = current.drafts[""];
        if (fixedDirectory && !target) {
          return {
            ...current,
            target: null,
            viewVersion: current.viewVersion + 1,
            // 新讨论不继承上次输入或临时配置；未确认的回执仍须在原草稿上核对。
            ...(!firstDraft?.receipt && {
              drafts: { ...current.drafts, "": emptyDraft },
              draftModel: null,
              draftRoleModels: undefined,
            }),
          };
        }
        if (draftKeyOf(current.target) === draftKeyOf(target)) return current;
        // 只有空草稿才继承当前目录；顶部入口不继承项目旁「新建任务」的根外授权。
        const inherited =
          !target && !firstDraft?.text && !firstDraft?.files?.length && !firstDraft?.receipt
            ? current.target
            : null;
        return {
          ...current,
          target,
          ...(inherited && {
            directory: inherited.workspacePath,
            historyProjectSessionId: undefined,
          }),
          viewVersion: current.viewVersion + 1,
        };
      }),
    setDirectory: (directory: string, historyProjectSessionId?: string) =>
      setState((current) => {
        // 目录影响首发应该打开哪个会话，而不改变已提交的正文或附件身份。
        const changed =
          directory.trim() !== current.directory.trim() ||
          historyProjectSessionId !== current.historyProjectSessionId;
        return {
          ...current,
          directory,
          historyProjectSessionId,
          viewVersion: changed ? current.viewVersion + 1 : current.viewVersion,
        };
      }),
    setFiles: (update: (files: ChatAttachment[]) => ChatAttachment[]) =>
      setState((current) =>
        updateDraft(current, key, (draft) => {
          const files = update(draft.files ?? []);
          if (files.length > 8) return { ...draft, error: "最多添加 8 个附件。" };
          if (
            files.some(
              (file) => file instanceof File && file.size > PROTOCOL_V4_LIMITS.attachmentMaxBytes,
            )
          )
            return { ...draft, error: "单个附件不能超过 20 MiB。" };
          return { ...draft, files, error: undefined };
        }),
      ),
    setDraftModel: (draftModel: ModelSelection | null) =>
      setState((current) => ({ ...current, draftModel })),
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
