import { Plus } from "lucide-react";
import { Button } from "@zcode/ui/button";
import { Activity, useEffect, useState } from "react";
import type { ConversationRowRenderContext } from "@zcode/ui/web-chat-view";
import { ChatPane } from "./ChatPane.js";
import { ChatRecentSessionGroups } from "./ChatRecentSessionGroups.js";
import {
  connectionLabels,
  useAgentConnection,
  type ChatConnectionFactory,
} from "./useAgentConnection.js";
import { useChatInput } from "./useChatInput.js";
import { useRecentSessions, useUnreadSessions } from "./useRecentSessions.js";
import "./styles.css";

interface FreeDiscussionProps {
  active: boolean;
  newSessionKey: number;
  connect: ChatConnectionFactory;
  employeeId: string;
  clientId: string;
  theme?: ConversationRowRenderContext["theme"];
}

export function FreeDiscussion({
  active,
  newSessionKey,
  connect,
  employeeId,
  clientId,
  theme = "aireq-cobalt",
}: FreeDiscussionProps) {
  const recentScope = `free-discussion:${employeeId}`;
  const draftNamespace = JSON.stringify([recentScope, clientId]);
  const { connection, status, reconnect } = useAgentConnection(connect, clientId);
  const connectionBlocked = status === "offline" || status === "incompatible";
  const recent = useRecentSessions(connection);
  const input = useChatInput(draftNamespace, connection, recent.invalidate, recent.list);
  const [lastNewSessionKey, setLastNewSessionKey] = useState(newSessionKey);
  if (lastNewSessionKey !== newSessionKey) {
    setLastNewSessionKey(newSessionKey);
    input.select(null);
  }
  const selectedId = input.target?.sessionId;
  // 首发未进入团队历史时，入口只在本客户端出现，不混入最近 20 条。
  const recoveries = Object.entries(input.recoveries).filter(([key, { target }]) =>
    key !== input.draftKey &&
    (!target || !recent.list.some((group) =>
      group.sessions.some((session) => session.sessionId === target.sessionId),
    )),
  );
  const unread = useUnreadSessions(connection, active ? selectedId : undefined, recent.invalidate);
  const invalidate = recent.invalidate;
  useEffect(() => {
    if (active) invalidate();
  }, [active, invalidate]);

  return (
    <Activity mode={active ? "visible" : "hidden"}>
      <div className="chat-shell free-discussion">
        <aside className="chat-sidebar" aria-label="会话列表">
          <div className="sidebar-top">
            <button className="new-chat" type="button" onClick={() => input.select(null)}>
              <Plus size={17} aria-hidden="true" />
              新建会话
            </button>
          </div>
          <nav className="recent-sessions" aria-label="最近会话">
            {recent.status === "error" ? (
              <p className="sidebar-notice">
                无法读取最近会话。
                <button type="button" onClick={recent.invalidate}>
                  重试
                </button>
              </p>
            ) : recent.status === "loading" && !connectionBlocked ? (
              <p className="sidebar-notice">正在读取会话…</p>
            ) : recent.status === "ready" && recent.list.length === 0 ? (
              <p className="sidebar-notice">发送消息后，会话会显示在这里。</p>
            ) : null}
            <ChatRecentSessionGroups
              groups={recent.list}
              selectedId={selectedId}
              showRunning={recent.showRunning}
              unread={unread}
              onSelect={input.select}
            />
          </nav>
          {status !== "connected" && (
            <div className="connection-status" role="status">
              {connectionLabels[status]}
              {connectionBlocked && (
                <button type="button" onClick={reconnect}>
                  重试
                </button>
              )}
            </div>
          )}
        </aside>
        <ChatPane
          key={input.draftKey}
          recoveryActions={recoveries.length > 0 && (
            <div className="flex max-w-[70%] gap-2 overflow-x-auto">
              {recoveries.map(([key, { target, label }]) => (
                <Button key={key} size="sm" variant="outline" onClick={() => input.reopen(key)}>
                  {target ? "打开会话" : "恢复草稿"}：<span className="max-w-40 truncate">{label}</span>
                </Button>
              ))}
            </div>
          )}
          theme={theme}
          input={input}
          connection={connection}
          recentScope={recentScope}
        />
      </div>
    </Activity>
  );
}
