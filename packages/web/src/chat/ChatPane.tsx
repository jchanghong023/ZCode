import { CircleAlert, Folder, Square } from "lucide-react";
import { memo, useCallback, useId, useMemo, useState, type ReactNode } from "react";
import { Button } from "@zcode/ui/button";
import {
  ConversationAgentComposer,
  ConversationAgentStrip,
  ConversationTimeline,
  ConversationStatusPanel,
  ConversationDraftEmptyState,
  DEFAULT_CODE_PREVIEW_SETTINGS,
  OmpSessionStatus,
  readConversationAttachment,
  useConversationAgentView,
  useReturnedConversationInputs,
  type ConversationRowRenderContext,
} from "@zcode/ui/web-chat-view";
import { ChatLevelControl } from "./ChatLevelControl.js";
import {
  ChatComposer,
  ConfirmTeamExitDialog,
  DeleteChatButton,
  chatInputSelector,
} from "./ChatComposer.js";
import { ChatDirectory } from "./ChatDirectory.js";
import { ChatLocalResult } from "./ChatLocalResult.js";
import { ChatProjectPicker } from "./ChatProjectPicker.js";
import type { AgentConnection } from "./useAgentConnection.js";
import {
  conversationCommand,
  isTeamCommand,
  submitConversationCommand,
  type useChatInput,
} from "./useChatInput.js";
import { useCommandCatalog } from "./useCommandCatalog.js";
import { useConversation } from "./useConversation.js";

const ChildComposer = memo(ConversationAgentComposer);

export function ChatPane({
  theme,
  input,
  connection,
  draftNamespace,
  onActivity,
  projectPaths,
  compact,
  mobileNavigation,
  recentScope,
  showDefaults = false,
  headerActions,
  composerOverlay,
  discussion = false,
}: {
  theme: ConversationRowRenderContext["theme"];
  input: ReturnType<typeof useChatInput>;
  connection: AgentConnection | null;
  draftNamespace: string;
  onActivity: () => void;
  projectPaths?: readonly string[];
  compact: boolean;
  mobileNavigation?: ReactNode;
  recentScope?: string;
  showDefaults?: boolean;
  headerActions?: ReactNode;
  composerOverlay?: ReactNode;
  discussion?: boolean;
}) {
  const { target, directory, draft } = input;
  const [statusPanelVariant, setStatusPanelVariant] = useState<"panel" | "mini" | null>(null);
  const conversation = useConversation(connection, target);
  const agentView = useConversationAgentView(
    connection?.agent ?? null,
    target,
    conversation.subagentDirectoryRevision,
  );
  const viewingChild = agentView.selectedAgentId !== null;
  const scrollScope = useId();
  const { phase, error: historyError } = conversation;
  const workspacePath = target?.workspacePath ?? directory.trim();
  const workspaceIdentity = target?.workspaceIdentity;
  const sessionId = target?.sessionId;
  const historyProjectSessionId = target ? undefined : input.historyProjectSessionId;
  const mentionSources = useMemo(() => {
    const sources = connection?.mentions;
    if (!sources) return undefined;
    return {
      readSessionTree: sources.readSessionTree,
      searchWorkspaceFiles: (request: Parameters<typeof sources.searchWorkspaceFiles>[0]) =>
        sources.searchWorkspaceFiles({
          ...request,
          ...(sessionId && { sessionId, workspaceIdentity }),
          ...(historyProjectSessionId && { historyProjectSessionId }),
        }),
    };
  }, [connection, historyProjectSessionId, sessionId, workspaceIdentity]);
  const viewSessionKey = viewingChild
    ? `subagent:${agentView.selectedAgentId}`
    : (sessionId ?? "draft");
  const commands = useCommandCatalog(
    connection,
    workspacePath,
    workspaceIdentity,
    sessionId,
    historyProjectSessionId,
  );
  const { logEpoch } = conversation;
  const rowContext = useMemo<ConversationRowRenderContext>(
    () => ({
      workspacePath,
      workspaceIdentity,
      // 子视图只展示行；不提供可定位普通会话的运行或命令上下文。
      sessionId: viewingChild ? undefined : sessionId,
      logEpoch: viewingChild ? undefined : logEpoch,
      theme,
      codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
      messageStreamShowTodos: true,
      messageStreamShowReasoning: true,
      showPublishedFiles: true,
      showToolFileSummary: !viewingChild,
      readMarkdownAttachment:
        !viewingChild && connection && sessionId
          ? (params) =>
              readConversationAttachment(
                connection.agent,
                { workspacePath, workspaceIdentity },
                params,
              )
          : undefined,
    }),
    [connection, workspacePath, workspaceIdentity, viewingChild, sessionId, logEpoch, theme],
  );
  const [error, setError] = useState("");
  const [switchingModel, setSwitchingModel] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [composing, setComposing] = useState(false);
  const busy = phase === "running" || phase === "prewarming";
  const routing = target ? conversation.inputRouting?.mode : "startNow";
  const canRouteInput = routing === "startNow" || routing === "streamingChoice";
  const stopTarget =
    conversation.control?.canStop && conversation.control.stopState === "stoppable"
      ? conversation.control.activeWorks.find((work) => work.foregroundExecutionId)
          ?.foregroundExecutionId
      : undefined;
  // 发出停止请求后先拦住旧回合；一旦收到已结算的会话状态，不必继续等停止回执。
  const stopPending =
    conversation.control?.stopState === "stopping" || Boolean(stopping && stopTarget);
  const canSwitchModel = conversation.ready && conversation.availability?.switchModelConfig.allowed;
  const acknowledgeReturnedInputs = useCallback(
    async (commandIds: string[]) => {
      if (!connection || !sessionId) return;
      await submitConversationCommand(
        connection,
        conversationCommand(
          connection,
          { workspacePath, workspaceIdentity },
          sessionId,
          "acknowledgeReturnedInputs",
          { commandIds },
        ),
      );
    },
    [connection, sessionId, workspaceIdentity, workspacePath],
  );
  // 停止后重读原生日志会更新 logEpoch，但未确认的退回消息仍是同一批，按原提交范围去重。
  useReturnedConversationInputs(
    conversation.ready && connection && sessionId
      ? JSON.stringify([
          "chat",
          recentScope,
          connection.clientId,
          workspaceIdentity?.trim() || workspacePath,
          sessionId,
        ])
      : undefined,
    conversation.returnedInputs,
    composing ? undefined : input.restoreReturnedInputs,
    acknowledgeReturnedInputs,
  );
  const stop = useCallback(async () => {
    if (!connection || !target || !stopTarget || stopping) return;
    setError("");
    setStopping(true);
    try {
      const request = conversationCommand(
        connection,
        { workspacePath, workspaceIdentity },
        target.sessionId,
        "stop",
        { expectedForegroundExecutionId: stopTarget },
      );
      const ack = await submitConversationCommand(connection, request);
      if (ack.status !== "accepted" && ack.status !== "duplicate") {
        setError(ack.message ?? "无法停止当前任务，请核对任务状态。");
      }
    } catch {
      setError("暂时无法确认停止结果，请核对任务状态。");
    } finally {
      setStopping(false);
    }
  }, [connection, target, stopTarget, stopping, workspacePath, workspaceIdentity]);

  const { config, usage } = conversation.statusSnapshot ?? {};
  const team = discussion ? undefined : config?.team;
  const send = useCallback(
    (text: string) => {
      if (stopPending || switchingModel || (target && !conversation.ready)) return;
      if (!discussion && isTeamCommand(text)) {
        // 模式指令独立于普通消息路由，即使已有任务运行也不作为引导消息投递。
        void input.send(text, {
          team: { version: team?.version, onConflict: conversation.reload },
        });
        return;
      }
      if (!canRouteInput) return;
      // 执行中的普通发送直接引导当前回合，发送键与 Enter 共用这条路径。
      void input.send(
        text,
        routing === "streamingChoice"
          ? { streamingBehavior: "steer", expectedForegroundExecutionId: stopTarget }
          : undefined,
      );
    },
    [
      canRouteInput,
      conversation.ready,
      conversation.reload,
      discussion,
      input,
      routing,
      stopPending,
      stopTarget,
      switchingModel,
      target,
      team?.version,
    ],
  );

  // input 每次渲染都会生成新对象，原来的 JSX useMemo 无法命中。
  const predictions =
    conversation.control?.phase === "completedSuccess"
      ? conversation.statusSnapshot?.composerPredictions
      : undefined;
  const composer = (
    <ChatComposer
      directory={target || discussion ? undefined : directory}
      projectPicker={
        !target && !compact && projectPaths ? (
          <ChatProjectPicker
            directory={directory}
            projectPaths={projectPaths}
            onSelect={input.setDirectory}
          />
        ) : undefined
      }
      workspacePath={workspacePath}
      workspaceIdentity={workspaceIdentity}
      sessionId={sessionId}
      predictions={predictions}
      mentionSources={mentionSources}
      onOpenSession={discussion ? undefined : input.select}
      sessionStatus={
        config && usage ? (
          <OmpSessionStatus
            snapshot={{ config, usage }}
            runningSubagents={agentView.runningSubagentCount}
          />
        ) : undefined
      }
      teamEnabled={team?.enabled}
      draft={draft}
      promptHistory={input.promptHistory}
      setText={input.setText}
      setFiles={input.setFiles}
      send={send}
      conversationCommands={commands}
      deleteButton={
        !discussion &&
        target &&
        connection && (
          <DeleteChatButton
            connection={connection}
            target={target}
            revision={conversation.revision}
            disabled={!conversation.ready || busy || switchingModel || Boolean(draft.receipt)}
            setError={setError}
            onDeleted={() => {
              input.returnAfterDelete(target, conversation.statusSnapshot?.config);
              onActivity();
            }}
          />
        )
      }
      stopButton={
        stopTarget && (
          <Button
            type="button"
            size="icon-md"
            variant="secondary"
            className="rounded-full"
            aria-label="停止当前任务"
            disabled={stopping}
            onClick={stop}
          >
            <Square className="size-4 fill-current" aria-hidden="true" />
          </Button>
        )
      }
      submitControl={
        draft.receipt === "unknown" ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="chat-receipt-action"
            disabled={!connection}
            onClick={input.checkReceipt}
          >
            核对发送回执
          </Button>
        ) : undefined
      }
      disabled={!connection || switchingModel || Boolean(target && !conversation.ready)}
      canSubmitText={(text) =>
        !stopPending && (canRouteInput || (!discussion && isTeamCommand(text)))
      }
      modelPicker={
        <ChatLevelControl
          input={input}
          connection={connection}
          conversation={conversation}
          disabled={switchingModel || Boolean(draft.receipt) || Boolean(target && !canSwitchModel)}
          setPending={setSwitchingModel}
          compact={compact}
          recentScope={recentScope}
          showDefaults={showDefaults}
        />
      }
    />
  );

  const composerNotices =
    !viewingChild &&
    (stopPending ||
      draft.localResult ||
      draft.receipt ||
      conversation.control?.lastError ||
      draft.error ||
      error ||
      historyError) ? (
      <div
        className="composer-notices"
        role={compact ? "region" : undefined}
        aria-label={compact ? "聊天操作反馈" : undefined}
        tabIndex={compact ? 0 : undefined}
      >
        {stopPending && (
          <div className="chat-dock-notice" role="status">
            正在停止当前任务…
          </div>
        )}
        {draft.localResult && (
          <ChatLocalResult
            result={draft.localResult}
            focusSelectorOnDismiss={chatInputSelector}
            onDismiss={input.dismissLocalResult}
          />
        )}
        {draft.receipt && (
          <div className="chat-dock-notice" role="status">
            {draft.receipt === "sending"
              ? "正在发送…"
              : draft.receipt === "checking"
                ? "正在核对发送回执…"
                : "发送结果待确认，已保留草稿。"}
          </div>
        )}
        {conversation.control?.lastError && (
          <div role="alert" className="request-error">
            <CircleAlert size={16} aria-hidden="true" />
            <span>{conversation.control.lastError.message}</span>
          </div>
        )}
        {(draft.error || error || historyError) && (
          <div role="alert" className="request-error">
            <CircleAlert size={16} aria-hidden="true" />
            <span>{draft.error || error || historyError}</span>
            {historyError && (
              <button type="button" onClick={conversation.reload}>
                重新加载历史
              </button>
            )}
          </div>
        )}
      </div>
    ) : null;

  const Pane = discussion ? "section" : "main";
  return (
    <Pane
      className="chat-main"
      id={discussion ? undefined : "chat-main"}
      onCompositionStart={viewingChild ? undefined : () => setComposing(true)}
      onCompositionEnd={viewingChild ? undefined : () => setComposing(false)}
    >
      {!discussion && (
        <ConfirmTeamExitDialog
          open={!viewingChild && team?.enabled === true && input.teamExitVersion === team.version}
          compact={compact}
          onCancel={input.dismissTeamExit}
          onConfirm={() => input.confirmTeamExit(team?.version, conversation.reload)}
        />
      )}
      <header className="conversation-header">
        {mobileNavigation}
        <h1 className="conversation-title" title={conversation.title}>
          {target ? conversation.title || "会话" : "新会话"}
        </h1>
        {!discussion &&
          (compact ? (
            <ChatDirectory directory={workspacePath} draft={!target} />
          ) : target ? (
            <div className="workspace-chip" title={target.workspacePath}>
              <Folder size={15} aria-hidden="true" />
              <span className="chat-path">
                <bdi dir="ltr">
                  {target.workspacePath === "." ? "默认目录" : target.workspacePath}
                </bdi>
              </span>
            </div>
          ) : null)}
        {compact && composerNotices}
        {headerActions && <div className="chat-header-actions">{headerActions}</div>}
      </header>
      <div className="chat-conversation relative flex min-h-0 flex-1 flex-col @container/conversation">
        {!viewingChild && target && conversation.plan && (
          <ConversationStatusPanel
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            plan={conversation.plan}
            // 宽屏自动侧置会让消息和输入器整体左移 168px，收起也不会归位。
            // 与 AIReq 讨论一致，摘要独占时间线上方的空间，不给正文加侧栏偏移。
            className="chat-status-panel static shrink-0 pt-2"
            summaryPanelVariantOverride={statusPanelVariant ?? "mini"}
            onVariantChange={setStatusPanelVariant}
          />
        )}
        <ConversationTimeline
          rows={viewingChild ? agentView.rows : conversation.rows}
          // 引导消息属于父队列，子视图只显示该子代理真正读到的行。
          pendingGuides={viewingChild ? undefined : conversation.pendingGuides}
          totalCount={viewingChild ? agentView.totalCount : conversation.totalCount}
          sessionKey={viewSessionKey}
          scrollMemoryKey={sessionId ? `chat:${scrollScope}:${viewSessionKey}` : null}
          sessionPhase={viewingChild ? undefined : phase}
          rowContext={rowContext}
          canLoadOlder={
            viewingChild ? agentView.hasOlder : conversation.ready && conversation.hasOlder
          }
          loadingOlder={viewingChild ? agentView.loading : conversation.loadingOlder}
          onLoadOlder={viewingChild ? agentView.loadOlder : conversation.loadOlder}
          centerEmptyStateWithDock={!target && !compact}
          headerSlot={
            viewingChild && connection && agentView.error ? (
              <div role="alert" className="request-error px-4 py-2">
                <CircleAlert size={16} aria-hidden="true" />
                <span>暂时无法刷新子代理对话。</span>
                <button type="button" onClick={agentView.retry}>
                  重新加载
                </button>
              </div>
            ) : viewingChild && connection && agentView.failureMessage ? (
              <div role="status" className="request-error px-4 py-2">
                <CircleAlert size={16} aria-hidden="true" />
                <div>
                  <p>{agentView.failureMessage}</p>
                  {agentView.unavailable && (
                    <p className="text-foreground-subtle">此子代理的对话记录不可用。</p>
                  )}
                </div>
              </div>
            ) : undefined
          }
          emptyState={
            viewingChild ? (
              <p role="status" className="px-4 py-5 text-center text-ui-sm text-foreground-subtle">
                {!connection
                  ? "连接不可用，暂时无法读取子代理对话。"
                  : agentView.loading
                    ? "正在读取子代理对话…"
                    : agentView.unavailable
                      ? "此子代理的对话记录不可用。"
                      : "此子代理尚无对话消息。"}
              </p>
            ) : target ? undefined : (
              <div className="chat-draft-empty">
                <ConversationDraftEmptyState compactForRemoteControl={compact} />
              </div>
            )
          }
          bottomDock={
            <>
              {composerOverlay}
              {!compact && composerNotices}
              {agentView.agents.length > 0 && (
                <div className="chat-agent-strip min-w-0 shrink-0">
                  <ConversationAgentStrip
                    agents={agentView.agents}
                    parentRows={conversation.rows}
                    foregroundRunning={connection !== null && phase === "running"}
                    runningSubagents={agentView.runningSubagentCount}
                    selectedAgentId={agentView.selectedAgentId}
                    onSelect={(agentId) => {
                      if (agentId !== null) {
                        setComposing(false);
                        input.dismissTeamExit();
                      }
                      agentView.selectAgent(agentId);
                    }}
                  />
                </div>
              )}
              {viewingChild ? (
                <ChildComposer
                  agent={connection?.agent ?? null}
                  target={target}
                  selectedAgent={
                    agentView.agents.find(({ id }) => id === agentView.selectedAgentId) ?? null
                  }
                  draftNamespace={draftNamespace}
                  parentWritable={conversation.ready}
                  afterAccepted={agentView.refresh}
                  className="chat-composer-frame composer"
                />
              ) : (
                composer
              )}
            </>
          }
        />
      </div>
    </Pane>
  );
}
