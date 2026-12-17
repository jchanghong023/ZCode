import {
  ChevronLeft,
  CircleAlert,
  Folder,
  List,
  MessageSquare,
  Plus,
  Settings,
  Square,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@zcode/ui/button";
import {
  DefaultModels,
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
import { ChatComposer, DeleteChatButton } from "./ChatComposer.js";
import { ChatDirectory } from "./ChatDirectory.js";
import { ChatLocalResult } from "./ChatLocalResult.js";
import { ChatProjectPicker } from "./ChatProjectPicker.js";
import { ChatRecentSessionGroups } from "./ChatRecentSessionGroups.js";
import {
  useAgentConnection,
  type AgentConnection,
  type ChatConnectionFactory,
} from "./useAgentConnection.js";
import { conversationCommand, submitConversationCommand, useChatInput } from "./useChatInput.js";
import { useCommandCatalog } from "./useCommandCatalog.js";
import { useConversation } from "./useConversation.js";
import { ChatSidebarFooter, useChatAppearance } from "./ChatAppearance.js";
import { useChatViewport } from "./useChatViewport.js";
import { useSessionNavigation } from "./useSessionNavigation.js";
import {
  useRecentSessionFilter,
  useRecentSessions,
  useUnreadSessions,
} from "./useRecentSessions.js";

export const connectionLabels = {
  connecting: "正在连接",
  connected: "已连接",
  reconnecting: "正在重新连接",
  offline: "连接暂不可用",
  unconfigured: "未设置服务器",
};

const ChildComposer = memo(ConversationAgentComposer);
const chatInputSelector = '[data-testid="web-chat-input"]';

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
  const canRouteInput = routing === "startNow" || (!discussion && routing === "streamingChoice");
  const blockedByRunning =
    discussion && busy && !canRouteInput && Boolean(draft.text.trim() || draft.files?.length);
  const stopTarget =
    conversation.control?.canStop && conversation.control.stopState === "stoppable"
      ? conversation.control.activeWorks.find((work) => work.foregroundExecutionId)
          ?.foregroundExecutionId
      : undefined;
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
  useReturnedConversationInputs(
    conversation.ready && connection && sessionId
      ? JSON.stringify([
          "chat",
          connection.clientId,
          workspaceIdentity ?? workspacePath,
          sessionId,
          logEpoch,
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

  const send = useCallback(
    (text: string) => {
      if (!canRouteInput || switchingModel || (target && !conversation.ready)) return;
      // 执行中的普通发送直接引导当前回合，发送键与 Enter 共用这条路径。
      void input.send(
        text,
        routing === "streamingChoice"
          ? { streamingBehavior: "steer", expectedForegroundExecutionId: stopTarget }
          : undefined,
      );
    },
    [canRouteInput, switchingModel, target, conversation.ready, input, routing, stopTarget],
  );

  // input 每次渲染都会生成新对象，原来的 JSX useMemo 无法命中。
  const { config, usage } = conversation.statusSnapshot ?? {};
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
      showStopWithDraft={discussion && !canRouteInput}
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
      disabled={
        !canRouteInput || !connection || switchingModel || Boolean(target && !conversation.ready)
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
    (draft.localResult ||
      draft.receipt ||
      blockedByRunning ||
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
        {blockedByRunning && (
          <div className="chat-dock-notice" role="status">
            当前回合正在运行，结束后可发送；草稿已保留。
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
          showPairedSubagentSummary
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
                      if (agentId !== null) setComposing(false);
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

export interface ChatAppProps {
  phoneApp?: boolean;
  swipeToOpenSessions?: boolean;
  observeTurn?: boolean;
  /** 默认使用浏览器同源连接；null 表示宿主尚未提供连接。 */
  connect?: ChatConnectionFactory | null;
  onConfigureConnection?: () => void;
  connectionSettings?: ReactNode;
  /** 用独立范围装配不同服务端的草稿和提示历史。 */
  draftScope?: string;
}

export function ChatApp({
  phoneApp = false,
  swipeToOpenSessions,
  observeTurn,
  connect,
  onConfigureConnection,
  connectionSettings,
  draftScope,
}: ChatAppProps) {
  const { clientId, connection, status, reconnect } = useAgentConnection(connect);
  const [showDefaults, setShowDefaults] = useState(false);
  const recent = useRecentSessions(connection);
  const { list } = recent;
  const projectPaths = useMemo(() => {
    const paths = new Set(["."]);
    for (const { sessions } of list) paths.add(sessions[0].workspacePath);
    return [...paths];
  }, [list]);
  const draftClient = draftScope ? JSON.stringify([clientId, draftScope]) : clientId;
  const onActivity = recent.invalidate;
  const input = useChatInput(draftClient, connection, onActivity);
  const { target: selected } = input;
  const selectedId = selected?.sessionId;
  const unread = useUnreadSessions(connection, selectedId, onActivity);
  useEffect(() => {
    if (!observeTurn || !selectedId || !connection) return;
    const subscription = connection.agent.onDynamicChatTurnState(selectedId)(() => {
      // 安卓原生传输层在 WebView 收到事件之前处理提醒。
    });
    return () => subscription.dispose();
  }, [connection, selectedId, observeTurn]);
  const appearance = useChatAppearance();
  const { compact, shellRef } = useChatViewport(phoneApp);
  const { showSessions, setShowSessions, openSessionsButton, closeSessionsButton, gestures } =
    useSessionNavigation(compact, swipeToOpenSessions);
  const filter = useRecentSessionFilter(recent.list, !compact || showSessions);
  const recentNav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    // 反向滚动容器以底部为零点。只在打开或切换筛选时复位，重读列表不打断翻阅。
    if ((!compact || showSessions) && recentNav.current) recentNav.current.scrollTop = 0;
  }, [compact, showSessions, filter.enabled]);
  const connectionAction =
    status === "unconfigured" && onConfigureConnection ? (
      <button type="button" onClick={onConfigureConnection}>
        连接电脑
      </button>
    ) : status === "offline" ? (
      <button type="button" onClick={reconnect}>
        重试
      </button>
    ) : null;
  const showMobileConnectionLabel =
    status !== "connected" && !(status === "unconfigured" && connectionAction);

  return (
    <div
      ref={shellRef}
      className="chat-shell"
      data-mobile-view={showSessions ? "sessions" : "chat"}
      {...gestures}
    >
      <aside
        className="chat-sidebar"
        id="chat-sessions"
        aria-label="会话列表"
        onKeyDown={(event) => {
          // 项目弹层经 Portal 挂载。其 Esc 只关闭弹层，不能顺带关闭侧栏。
          if (
            !compact ||
            event.key !== "Escape" ||
            !event.currentTarget.contains(event.target as Node)
          ) {
            return;
          }
          event.preventDefault();
          setShowSessions(false);
        }}
      >
        <div className="sidebar-top">
          <div className="app-name">
            <MessageSquare
              className="desktop-app-icon"
              size={18}
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <Button
              ref={closeSessionsButton}
              className="mobile-nav-button"
              type="button"
              variant="ghost"
              size="icon"
              aria-label="返回聊天"
              onClick={() => setShowSessions(false)}
            >
              <ChevronLeft size={20} aria-hidden="true" />
            </Button>
            Agent 聊天
          </div>
          <button
            className="new-chat"
            type="button"
            onClick={() => {
              input.select(null);
              setShowSessions(false);
            }}
          >
            <Plus size={17} aria-hidden="true" />
            新建会话
          </button>
          {compact && showSessions && !selected && (
            <div className="mt-2 min-w-0">
              <ChatProjectPicker
                directory={input.directory}
                projectPaths={projectPaths}
                onSelect={input.setDirectory}
              />
            </div>
          )}
        </div>
        <nav
          ref={recentNav}
          className="recent-sessions"
          aria-label="最近会话"
          tabIndex={compact ? -1 : undefined}
        >
          <div>
            <h2>最近会话</h2>
            {recent.status === "error" && (
              <p className="sidebar-notice">
                无法读取最近会话。
                <button type="button" onClick={onActivity}>
                  重试
                </button>
              </p>
            )}
            {/* 尚未配置服务器时不会发起读取，侧栏底部已有「连接电脑」入口。 */}
            {recent.status === "loading" && status !== "offline" && status !== "unconfigured" && (
              <p className="sidebar-notice">正在读取会话…</p>
            )}
            {recent.status === "ready" && filter.groups.length === 0 && (
              <p className="sidebar-notice">
                {filter.enabled ? "近 2 小时没有更新的会话" : "发送消息后，会话会显示在这里。"}
              </p>
            )}
            <ChatRecentSessionGroups
              presentation={compact ? (phoneApp && showSessions ? "phoneApp" : "mobile") : "desktop"}
              groups={filter.groups}
              selectedId={selectedId}
              showRunning={recent.showRunning}
              unread={unread}
              onCreate={(workspacePath, historyProjectSessionId) => {
                input.select(null);
                input.setDirectory(workspacePath, historyProjectSessionId);
                setShowSessions(false);
              }}
              onSelect={(session) => {
                input.select(session);
                setShowSessions(false);
              }}
            />
          </div>
        </nav>
        <ChatSidebarFooter
          appearance={appearance}
          models={connection?.models}
          recentOnly={filter.enabled}
          onToggleRecent={filter.toggle}
        >
          <div className="connection-status" role="status">
            <span className={`status-dot ${status}`} aria-hidden="true" />
            {connectionLabels[status]}
            {connectionAction}
          </div>
        </ChatSidebarFooter>
      </aside>
      <ChatPane
        theme={appearance.theme}
        key={input.draftKey}
        input={input}
        connection={connection}
        draftNamespace={`chat:${draftClient}`}
        onActivity={onActivity}
        projectPaths={projectPaths}
        compact={compact}
        recentScope={draftScope}
        showDefaults={showDefaults}
        headerActions={
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="chat-settings-button"
              aria-label="设置"
              aria-haspopup="dialog"
              onClick={() => {
                if (status === "unconfigured" && onConfigureConnection) onConfigureConnection();
                else setShowDefaults(true);
              }}
            >
              <Settings size={18} aria-hidden="true" />
            </Button>
            {showDefaults && (
              <DefaultModels
                service={connection?.models}
                close={() => setShowDefaults(false)}
                connectionSettings={connectionSettings}
                recentScope={draftScope}
                mode={compact ? "sheet" : "dialog"}
              />
            )}
          </>
        }
        mobileNavigation={
          <div className="mobile-chat-navigation">
            <Button
              ref={openSessionsButton}
              className="mobile-nav-button"
              type="button"
              variant="ghost"
              size="icon"
              aria-label="打开会话列表"
              aria-controls="chat-sessions"
              aria-expanded={showSessions}
              onClick={() => setShowSessions(true)}
            >
              <List size={20} aria-hidden="true" />
            </Button>
            <span role="status" className="mobile-connection-status">
              {showMobileConnectionLabel && connectionLabels[status]}
              {connectionAction}
            </span>
          </div>
        }
      />
    </div>
  );
}
