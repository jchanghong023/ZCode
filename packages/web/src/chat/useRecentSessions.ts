import { useCallback, useEffect, useMemo, useState } from "react";
import type { RecentChatDirectory } from "@zcode/client/agent";
import type { AgentConnection } from "./useAgentConnection.js";

const emptyRecentSessions: RecentChatDirectory[] = [];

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
    // 先监听再读；不订阅各会话的正文，也不靠当前会话的回合状态推断列表。
    const listener = connection.agent.onDynamicRecentChatSessionsChanged()(invalidate);
    return () => listener.dispose();
  }, [connection, invalidate]);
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
