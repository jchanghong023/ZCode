import { ChevronLeft, List, MessageSquare, Plus, Settings } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@zcode/ui/button";
import { DefaultModels } from "@zcode/ui/web-chat-view";
import { ChatPane } from "./ChatPane.js";
import { ChatProjectPicker } from "./ChatProjectPicker.js";
import { ChatRecentSessionGroups } from "./ChatRecentSessionGroups.js";
import { connectBrowserChat, getWebChatClientId } from "./browserConnection.js";
import {
  connectionLabels,
  useAgentConnection,
  type ChatConnectionFactory,
} from "./useAgentConnection.js";
import { useChatInput } from "./useChatInput.js";
import { ChatSidebarFooter, useChatAppearance } from "./ChatAppearance.js";
import { useChatViewport } from "./useChatViewport.js";
import { useSessionNavigation } from "./useSessionNavigation.js";
import {
  useRecentSessionFilter,
  useRecentSessions,
  useUnreadSessions,
} from "./useRecentSessions.js";

export interface ChatAppProps {
  phoneApp?: boolean;
  swipeToOpenSessions?: boolean;
  observeTurn?: boolean;
  /** 默认使用浏览器同源连接；null 表示宿主尚未提供连接。 */
  connect?: ChatConnectionFactory | null;
  onConfigureConnection?: () => void;
  connectionSettings?: ReactNode;
  deviceSettings?: ReactNode;
  renderComposerOverlay?: (context: {
    sessionId: string | undefined;
    openSession: (sessionId: string, signal: AbortSignal) => Promise<void>;
  }) => ReactNode;
  /** 用独立范围装配不同服务端的草稿和提示历史。 */
  draftScope?: string;
}

export function ChatApp({
  phoneApp = false,
  swipeToOpenSessions,
  observeTurn,
  connect = connectBrowserChat,
  onConfigureConnection,
  connectionSettings,
  deviceSettings,
  renderComposerOverlay,
  draftScope,
}: ChatAppProps) {
  const [clientId] = useState(getWebChatClientId);
  const { connection, status, reconnect } = useAgentConnection(connect, clientId);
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
  const {
    showSessions,
    setShowSessions,
    openSessions,
    openSessionsButton,
    closeSessionsButton,
    gestures,
  } = useSessionNavigation(compact, swipeToOpenSessions, input.dismissTeamExit);
  const filter = useRecentSessionFilter(recent.list, !compact || showSessions);
  const recentNav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    // 反向滚动容器以底部为零点。只在打开或切换筛选时复位，重读列表不打断翻阅。
    if ((!compact || showSessions) && recentNav.current) recentNav.current.scrollTop = 0;
  }, [compact, showSessions, filter.enabled]);
  const connectionBlocked = status === "offline" || status === "incompatible";
  const connectionLabel =
    status === "incompatible"
      ? "协议版本不匹配，请安装匹配版本的 OMP Chat。"
      : connectionLabels[status];
  const connectionAction =
    status === "unconfigured" && onConfigureConnection ? (
      <button type="button" onClick={onConfigureConnection}>
        连接电脑
      </button>
    ) : connectionBlocked ? (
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
            OMP Chat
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
            {recent.status === "loading" && !connectionBlocked && status !== "unconfigured" && (
              <p className="sidebar-notice">正在读取会话…</p>
            )}
            {recent.status === "ready" && filter.groups.length === 0 && (
              <p className="sidebar-notice">
                {filter.enabled ? "近 2 小时没有更新的会话" : "发送消息后，会话会显示在这里。"}
              </p>
            )}
            <ChatRecentSessionGroups
              presentation={
                compact ? (phoneApp && showSessions ? "phoneApp" : "mobile") : "desktop"
              }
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
            <span
              className={`status-dot ${connectionBlocked ? "offline" : status}`}
              aria-hidden="true"
            />
            {connectionLabel}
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
        composerOverlay={renderComposerOverlay?.({
          sessionId: selectedId,
          openSession: async (sessionId, signal) => {
            for (const { sessions } of list) {
              const target = sessions.find((session) => session.sessionId === sessionId);
              if (target) {
                input.select(target);
                setShowSessions(false);
                return;
              }
            }
            if (!connection) throw new Error("尚未连接到聊天服务器。");
            const tree = await connection.mentions.readSessionTree();
            signal.throwIfAborted();
            const task = tree.tasks.find((candidate) => candidate.taskId === sessionId);
            if (!task) throw new Error("找不到完成的会话。");
            input.select({
              sessionId,
              workspacePath: task.workspacePath,
              workspaceIdentity: task.workspaceIdentity,
            });
            setShowSessions(false);
          },
        })}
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
                deviceSettings={deviceSettings}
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
              onClick={openSessions}
            >
              <List size={20} aria-hidden="true" />
            </Button>
            <span role="status" className="mobile-connection-status">
              {showMobileConnectionLabel && connectionLabel}
              {connectionAction}
            </span>
          </div>
        }
      />
    </div>
  );
}
