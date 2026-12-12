import { Folder, MessageSquare, MessageSquarePlus } from "lucide-react";
import type { RecentChatDirectory } from "@zcode/client/agent";
import { Button } from "@zcode/ui/button";

export function ChatRecentSessionGroups({
  groups,
  selectedId,
  showRunning,
  onCreate,
  onSelect,
}: {
  groups: readonly RecentChatDirectory[];
  selectedId: string | undefined;
  showRunning: boolean;
  onCreate: (workspacePath: string, historyProjectSessionId: string) => void;
  onSelect: (session: RecentChatDirectory["sessions"][number]) => void;
}) {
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
        <ul>
          {sessions.map((session) => {
            const title = session.title || "会话";
            const runningId =
              showRunning && session.running
                ? `chat-session-running-${session.sessionId}`
                : undefined;
            return (
              <li key={session.sessionId}>
                <button
                  type="button"
                  title={session.title}
                  aria-label={title}
                  aria-describedby={runningId}
                  aria-current={session.sessionId === selectedId ? "true" : undefined}
                  onClick={() => onSelect(session)}
                >
                  <MessageSquare size={14} aria-hidden="true" />
                  <span className="chat-session-title">{title}</span>
                  {runningId && (
                    <span className="chat-session-status" id={runningId}>
                      运行中
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    );
  });
}
