import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useState } from "react";
import type { RecentChatDirectory } from "@zcode/client/agent";
import type { AgentConnection } from "./useAgentConnection.js";

const emptyRecentSessions: RecentChatDirectory[] = [];

const twoHours = 2 * 60 * 60 * 1000;
const filterKey = "zcode.chat.recentOnly";

export function useRecentSessionFilter(list: RecentChatDirectory[], visible: boolean) {
  // 重启会重建页面，只恢复开关，时间范围仍按当前时刻计算。
  const [enabled, setEnabled] = useState(() => {
    try {
      return localStorage.getItem(filterKey) === "true";
    } catch {
      return false;
    }
  });
  const [, refresh] = useState(0);
  const active = enabled && visible;
  const groups: RecentChatDirectory[] = active ? [] : list;
  let expiresAt = Infinity;
  if (active) {
    const cutoff = Date.now() - twoHours;
    for (const { sessions } of list) {
      let matching: RecentChatDirectory | undefined;
      for (const session of sessions) {
        if (session.lastActivityAt < cutoff) continue;
        if (matching) matching.sessions.push(session);
        else matching = { sessions: [session] };
        // 两小时前的那一毫秒仍在范围内，下一毫秒才移出。
        expiresAt = Math.min(expiresAt, session.lastActivityAt + twoHours + 1);
      }
      if (matching) groups.push(matching);
    }
  }

  useEffect(() => {
    if (!active) return;
    let timer: number | undefined;
    const update = () => refresh((value) => value + 1);
    const schedule = () => {
      window.clearTimeout(timer);
      if (!document.hidden && Number.isFinite(expiresAt)) {
        timer = window.setTimeout(update, expiresAt - Date.now());
      }
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [active, expiresAt]);

  function toggle() {
    const next = !enabled;
    setEnabled(next);
    try {
      localStorage.setItem(filterKey, String(next));
    } catch {
      // 浏览器禁用本地存储时，仍保留本页选择。
    }
  }

  return { groups, enabled, toggle };
}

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
    const listener = connection.agent.onDynamicRecentChatSessionsChanged()((change) => {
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
  const projectPaths = useMemo(() => {
    const paths = new Set(["."]);
    for (const { sessions } of list) paths.add(sessions[0].workspacePath);
    return [...paths];
  }, [list]);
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
  return { list, projectPaths, status, invalidate, showRunning };
}
