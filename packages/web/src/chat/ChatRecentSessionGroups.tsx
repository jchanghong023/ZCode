import { Folder, MessageSquare, MessageSquarePlus } from "lucide-react";
import { useSyncExternalStore } from "react";
import type { RecentChatDirectory } from "@zcode/client/agent";
import { Button } from "@zcode/ui/button";
import { formatSessionActivityTime } from "./sessionActivityTime.js";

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
  showActivityTime,
  onCreate,
  onSelect,
}: {
  groups: readonly RecentChatDirectory[];
  selectedId: string | undefined;
  showRunning: boolean;
  unread: ReadonlySet<string>;
  showActivityTime?: boolean;
  onCreate: (workspacePath: string, historyProjectSessionId: string) => void;
  onSelect: (session: RecentChatDirectory["sessions"][number]) => void;
}) {
  const day = useSyncExternalStore(showActivityTime ? watchDay : noSubscription, localDay);
  const today = new Date(day);
  // 只反转渲染结果，保留服务端选出的最近范围及新建任务的来源会话。
  const projects = groups.map(({ sessions }) => {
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
        <ul>
          {sessions
            .map((session) => {
              const title = session.title || "会话";
              const running = showRunning && session.running;
              const status = running ? "运行中" : unread.has(session.sessionId) ? "未阅读" : "";
              const time =
                showActivityTime && !status
                  ? formatSessionActivityTime(session.lastActivityAt, today)
                  : "";
              const descriptionId =
                status || time ? `chat-session-status-${session.sessionId}` : undefined;
              return (
                <li key={session.sessionId}>
                  <button
                    type="button"
                    title={session.title}
                    aria-label={title}
                    aria-describedby={descriptionId}
                    aria-current={session.sessionId === selectedId ? "true" : undefined}
                    onClick={() => onSelect(session)}
                  >
                    <MessageSquare size={14} aria-hidden="true" />
                    <span
                      className={
                        showActivityTime ? "min-w-0 flex-1 truncate" : "chat-session-title"
                      }
                    >
                      {title}
                    </span>
                    {time && (
                      <time
                        id={descriptionId}
                        dateTime={new Date(session.lastActivityAt).toISOString()}
                        className="shrink-0 whitespace-nowrap text-ui-sm font-normal tabular-nums text-foreground-subtle"
                      >
                        {time}
                      </time>
                    )}
                    {status && (
                      <span
                        className="chat-session-status"
                        data-unread={!running}
                        id={descriptionId}
                      >
                        {status}
                      </span>
                    )}
                  </button>
                </li>
              );
            })
            .reverse()}
        </ul>
      </section>
    );
  });
  return projects.reverse();
}
