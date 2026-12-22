import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import type { RecentChatDirectory } from "@zcode/client/aireq";
import type { AgentConnection } from "./useAgentConnection.js";

const emptyRecentSessions: RecentChatDirectory[] = [];

export function useUnreadSessions(
  connection: AgentConnection | null,
  selectedId: string | undefined,
  invalidate: () => void,
) {
  const [unread, setUnread] = useState(() => new Set<string>());
  const completed = useEffectEvent((id: string) => {
    if (id !== selectedId) {
      setUnread((current) => (current.has(id) ? current : new Set(current).add(id)));
    }
  });

  // 在最近列表首次读取前订阅。切换会话只改变已读判断，不重建订阅。
  useLayoutEffect(() => {
    if (!connection) return;
    const listener = connection.agent.onDynamicFreeDiscussionChanged()((change) => {
      if (change) completed(change.completedSessionId);
      invalidate();
    });
    return () => listener.dispose();
  }, [connection, invalidate]);

  useLayoutEffect(() => {
    if (!selectedId) return;
    setUnread((current) => {
      if (!current.has(selectedId)) return current;
      const next = new Set(current);
      next.delete(selectedId);
      return next;
    });
  }, [selectedId]);
  return unread;
}

export function useRecentSessions(connection: AgentConnection | null) {
  const [snapshot, setSnapshot] = useState<{
    connection: AgentConnection;
    list: RecentChatDirectory[];
  }>();
  const list = snapshot?.list ?? emptyRecentSessions;
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [version, refresh] = useState(0);
  const invalidate = useCallback(() => refresh((previous) => previous + 1), []);
  useEffect(() => {
    if (!connection) return;
    let active = true;
    void connection.agent
      .listRecentChatSessions()
      .then((result) => {
        if (!active) return;
        setSnapshot({ connection, list: result });
        setStatus("ready");
      })
      .catch(() => {
        if (active) setStatus("error");
      });
    return () => {
      active = false;
    };
  }, [connection, version]);
  useEffect(() => {
    window.addEventListener("focus", invalidate);
    return () => window.removeEventListener("focus", invalidate);
  }, [invalidate]);
  const showRunning =
    status === "ready" && connection !== null && snapshot?.connection === connection;
  return { list, status, invalidate, showRunning };
}
