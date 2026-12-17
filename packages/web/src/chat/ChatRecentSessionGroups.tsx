import { Folder, MessageSquare, MessageSquarePlus } from "lucide-react";
import { useId, useSyncExternalStore } from "react";
import type { RecentChatDirectory } from "@zcode/client/agent";
import { Button } from "@zcode/ui/button";
import { formatSessionActivityTime } from "./sessionActivityTime.js";

type Session = RecentChatDirectory["sessions"][number];
type Presentation = "desktop" | "mobile" | "phoneApp";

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

const noSubscription = () => () => {};

export function ChatRecentSessionGroups({
  groups,
  selectedId,
  showRunning,
  unread,
  presentation,
  onCreate,
  onSelect,
}: {
  groups: readonly RecentChatDirectory[];
  selectedId: string | undefined;
  showRunning: boolean;
  unread: ReadonlySet<string>;
  presentation: Presentation;
  onCreate?: (workspacePath: string, historyProjectSessionId: string) => void;
  onSelect: (session: Session) => void;
}) {
  const desktop = presentation === "desktop";
  const phoneApp = presentation === "phoneApp";
  const day = useSyncExternalStore(desktop || phoneApp ? watchDay : noSubscription, localDay);
  const today = new Date(day);
  const listId = useId();

  function renderRow(session: Session) {
    const title = session.title || "会话";
    const running = showRunning && session.running;
    const status = running ? "运行中" : unread.has(session.sessionId) ? "未阅读" : "";
    const time =
      desktop || (phoneApp && !status)
        ? formatSessionActivityTime(session.lastActivityAt, today)
        : "";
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
          <span className={phoneApp ? "min-w-0 flex-1 truncate" : "chat-session-title"}>
            {title}
          </span>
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

  // 自由讨论由服务端返回单组，保持最新在前，不展示目录。
  if (!onCreate) {
    const sessions = groups[0]?.sessions;
    return sessions?.length ? <ul className="chat-session-list">{sessions.map(renderRow)}</ul> : null;
  }

  // 只反转渲染结果，保留服务端选出的最近范围及新建任务的来源会话。
  return groups.map(({ sessions }) => {
    const { workspacePath, sessionId: historyProjectSessionId } = sessions[0];
    return (
      <section className="directory-group" key={workspacePath}>
        <div className="flex items-center pr-2">
          <h3 className="min-w-0 flex-1" title={workspacePath}>
            <Folder className="shrink-0" size={15} aria-hidden="true" />
            <span className="chat-path">
              <bdi dir="ltr">{workspacePath === "." ? "默认目录" : workspacePath}</bdi>
            </span>
          </h3>
          <Button
            className="shrink-0 text-foreground-subtle hover:text-foreground"
            type="button"
            variant="ghost"
            size="icon-sm"
            title="新建任务"
            aria-label={`新建任务：${workspacePath}`}
            onClick={() => onCreate(workspacePath, historyProjectSessionId)}
          >
            <MessageSquarePlus size={15} aria-hidden="true" />
          </Button>
        </div>
        <ul className="chat-session-list">{sessions.map(renderRow).reverse()}</ul>
      </section>
    );
  }).reverse();
}
