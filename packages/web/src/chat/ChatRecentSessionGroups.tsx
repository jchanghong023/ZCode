import { MessageSquare } from "lucide-react";
import { useId, useSyncExternalStore } from "react";
import type { RecentChatDirectory } from "@zcode/client/aireq";
import { formatSessionActivityTime } from "./sessionActivityTime.js";

type Session = RecentChatDirectory["sessions"][number];

function localDay() {
  return new Date().setHours(0, 0, 0, 0);
}

function watchDay(change: () => void) {
  let timer: number;
  const refresh = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(refresh, new Date().setHours(24, 0, 0, 0) - Date.now());
    change();
  };
  refresh();
  document.addEventListener("visibilitychange", refresh);
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", refresh);
  };
}

export function ChatRecentSessionGroups({
  groups,
  selectedId,
  showRunning,
  unread,
  onSelect,
}: {
  groups: readonly RecentChatDirectory[];
  selectedId: string | undefined;
  showRunning: boolean;
  unread: ReadonlySet<string>;
  onSelect: (session: Session) => void;
}) {
  const day = useSyncExternalStore(watchDay, localDay);
  const today = new Date(day);
  const listId = useId();

  function renderRow(session: Session) {
    const title = session.title || "会话";
    const running = showRunning && session.running;
    const status = running ? "运行中" : unread.has(session.sessionId) ? "未阅读" : "";
    const time = formatSessionActivityTime(session.lastActivityAt, today);
    const rowId = `${listId}-${session.sessionId}`;
    const statusId = status ? `${rowId}-status` : undefined;
    const timeId = time ? `${rowId}-time` : undefined;
    return (
      <li key={session.sessionId}>
        <button
          type="button"
          title={session.title}
          aria-label={title}
          aria-describedby={statusId && timeId ? `${statusId} ${timeId}` : statusId ?? timeId}
          aria-current={session.sessionId === selectedId ? "true" : undefined}
          onClick={() => onSelect(session)}
        >
          <MessageSquare size={14} aria-hidden="true" />
          <span className="chat-session-title">{title}</span>
          {status && (
            <span className="chat-session-status" data-unread={!running} id={statusId}>
              {status}
            </span>
          )}
          {time && (
            <time
              id={timeId}
              dateTime={new Date(session.lastActivityAt).toISOString()}
              className="shrink-0 whitespace-nowrap text-ui-sm font-normal tabular-nums text-foreground-subtle"
            >
              {time}
            </time>
          )}
        </button>
      </li>
    );
  }

  // 服务端按最后活动返回一组会话，保持最新在前。
  const sessions = groups[0]?.sessions;
  return sessions?.length ? <ul className="chat-session-list">{sessions.map(renderRow)}</ul> : null;
}
