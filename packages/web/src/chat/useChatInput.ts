import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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

interface TeamExit {
  connection: AgentConnection;
  token: string;
  version: string;
  text: string;
  viewVersion: number;
}

interface TeamCommandContext {
  version?: string;
  onConflict: () => void;
}

type SendOptions = StreamingOptions & { team?: TeamCommandContext & { exit?: TeamExit } };

export function isTeamCommand(text: string) {
  return /^\/team(?:\s|$)/u.test(text.trimStart());
}

type LocalCommandResult = Extract<CommandAck["result"], { type: "localCommand" }>;
const localNoticeDurationMs = 5_000;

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
  teamExit?: TeamExit;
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
  team?: TeamCommandContext;
  discardTeamExit?: boolean;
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
  const localNoticeTimers = useRef<Set<number> | null>(null);
  useEffect(() => {
    const timers = new Set<number>();
    localNoticeTimers.current = timers;
    return () => {
      localNoticeTimers.current = null;
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, []);
  const key = draftKeyOf(state.target);
  const draft = state.drafts[key] ?? emptyDraft;
  const teamExit =
    state.teamExit &&
    state.teamExit.connection === connection &&
    state.teamExit.viewVersion === state.viewVersion
      ? state.teamExit
      : undefined;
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
      const result = accepted && ack.result?.type === "localCommand" ? ack.result : undefined;
      const exitToken = result?.name === "team" ? result.teamExitToken : undefined;
      const localResult = exitToken ? undefined : result;
      const version = send.team?.version;
      const fresh = !receiptConnection && latestConnection.current === send.sentOn;
      const canConfirm = fresh && !send.discardTeamExit;
      const delivered = accepted && !exitToken;
      pending.delete(send.key);
      if (!accepted) releaseRejectedUploads(send, receiptConnection ?? send.sentOn);
      if (fresh && ack?.reasonCode === "proto.staleRevision") send.team?.onConflict();
      // 首发前没有会话作用域；用接纳回执中的规范工作区和会话 ID 记入历史。
      if (delivered) recordAcceptedPrompt(created ? draftKeyOf(created) : send.key, send.text);
      setState((current) => {
        const previous = current.drafts[send.key] ?? emptyDraft;
        const matchesText = previous.text === send.text;
        const matchesDraft = matchesText && previous.files === send.files;
        const next = updateDraft(current, send.key, (draft) => ({
          ...draft,
          files: delivered ? remainingFiles(send, draft.files) : draft.files,
          text: delivered && matchesText ? "" : draft.text,
          receipt: undefined,
          error:
            exitToken && !fresh
              ? "退出确认已失效。若要退出，请重新发送 /team。"
              : accepted
                ? undefined
                : (error ?? ack?.message ?? "消息未发送，请重试。"),
          localResult: localResult ?? draft.localResult,
        }));
        if (canConfirm && exitToken && version && current.viewVersion === send.viewVersion) {
          return {
            ...next,
            teamExit: {
              connection: send.sentOn,
              token: exitToken,
              version,
              text: send.text,
              viewVersion: send.viewVersion,
            },
          };
        }
        // 附件首发可能已创建上传目标；消息被拒时仍应留在原草稿。
        if (
          !accepted ||
          !created ||
          current.viewVersion !== send.viewVersion ||
          (!send.team && !matchesDraft)
        )
          return next;
        return {
          ...next,
          // 首发开启后仍进入同一团队会话；等待回执时新写的内容随输入框一起迁移。
          ...(send.team &&
            !matchesDraft && {
              drafts: {
                ...next.drafts,
                [send.key]: emptyDraft,
                [draftKeyOf(created)]: next.drafts[send.key]!,
              },
            }),
          target: created,
          viewVersion: current.viewVersion + 1,
          draftModel: null,
          draftRoleModels: undefined,
        };
      });
      const timers = localNoticeTimers.current;
      if ((localResult?.name === "rename" || localResult?.name === "team") && timers) {
        const resultKey = send.key;
        const timer = window.setTimeout(() => {
          timers.delete(timer);
          dismissLocalResult(resultKey, localResult);
        }, localNoticeDurationMs);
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

  useLayoutEffect(() => {
    latestConnection.current = connection;
    setState((current) =>
      current.teamExit && current.teamExit.connection !== connection
        ? { ...current, teamExit: undefined }
        : current,
    );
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
    for (const send of pendingReleases) releaseRejectedUploads(send, connection);
  }, [checkReceipt, connection, pending, pendingReleases, releaseRejectedUploads]);

  function dismissTeamExit() {
    const attempt = pending.get(key);
    if (attempt?.team) attempt.discardTeamExit = true;
    setState((current) => (current.teamExit ? { ...current, teamExit: undefined } : current));
  }

  async function send(text: string, { team, ...streamingOptions }: SendOptions = {}) {
    const exit = team?.exit;
    const files = exit ? undefined : draft.files;
    if (!connection || pending.has(key) || (!text.trim() && !files?.length)) return;
    if (team && files?.length) {
      setState((current) =>
        updateDraft(current, key, (previous) => ({
          ...previous,
          error: "团队命令无法发送附件。请移除附件后重试。",
        })),
      );
      return;
    }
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
          ...(team?.version !== undefined && { teamVersion: team.version }),
          ...(exit && { teamExitToken: exit.token }),
        })
      : conversationCommand(connection, workspace, null, "createSession", {
          ...create,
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
      team: team && { version: team.version, onConflict: team.onConflict },
    };
    pending.set(key, attempt);
    setState((current) =>
      updateDraft(
        current.teamExit ? { ...current, teamExit: undefined } : current,
        key,
        (previous) => ({
          ...previous,
          text: exit ? previous.text : text,
          receipt: "sending",
          error: undefined,
          // 查询和模式变更结果属于上一次操作；新提交即收起，不等发送成功。
          localResult:
            previous.localResult?.name === "session" || previous.localResult?.name === "team"
              ? undefined
              : previous.localResult,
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
    teamExitVersion: teamExit?.version,
    dismissTeamExit,
    confirmTeamExit: (version: string | undefined, onConflict: () => void) => {
      if (
        !teamExit ||
        teamExit.connection !== latestConnection.current ||
        teamExit.version !== version
      )
        return;
      void send(teamExit.text, { team: { version, onConflict, exit: teamExit } });
    },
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
        if (draftKeyOf(current.target) !== draftKeyOf(deleted)) return current;
        const draft = current.drafts[""];
        const hasInput = draft?.text || draft?.files?.length || draft?.receipt;
        // 安卓从最近会话直接打开项目会话时草稿目录仍是默认根，删除后要沿用被删会话的
        // 工作目录，否则当前目录会跳回默认目录；已有待发内容保留原目录，避免悄悄换项目。
        const directory = hasInput ? current.directory : deleted.workspacePath;
        const directoryChanged = directory.trim() !== current.directory.trim();
        // 被删的正是项目来源时不能再证明目录可用；换到其它目录后原来源也不再适用。
        const clearHistorySource =
          current.historyProjectSessionId === deleted.sessionId ||
          (directoryChanged && current.historyProjectSessionId !== undefined);
        return {
          ...current,
          target: null,
          viewVersion: current.viewVersion + 1,
          teamExit: undefined,
          // 只复制已确认的临时选择；继承默认的行仍由目录解析，不覆盖另一份待发草稿。
          ...(!hasInput &&
            config && {
              draftModel: config.modelOverridden === false ? null : (config.modelSelection ?? null),
              draftRoleModels: config.roleModels,
            }),
          directory,
          ...(clearHistorySource && { historyProjectSessionId: undefined }),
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
          teamExit: undefined,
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
