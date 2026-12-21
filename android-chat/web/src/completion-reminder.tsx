import { Bell, X } from "lucide-react";
import { useEffect, useRef, useState, type Ref } from "react";
import {
  completionReminderDurations,
  completionReminderModes,
  sendCompletionReminder,
  type CompletionReminderPreferences,
  type CompletionReminderState,
} from "./native-channel.js";

const modeLabels = {
  ring: "持续响铃",
  vibrate: "仅振动",
  notification: "仅通知",
} satisfies Record<CompletionReminderPreferences["mode"], string>;

export function CompletionReminderSettings({
  dialog,
  preferences,
}: {
  dialog: Ref<HTMLDialogElement>;
  preferences: CompletionReminderPreferences | null;
}) {
  function update(change: Partial<CompletionReminderPreferences>) {
    sendCompletionReminder({ type: "completion-reminder.set", ...change });
  }

  return (
    <dialog
      ref={dialog}
      className="android-chat-settings"
      aria-labelledby="completion-reminder-title"
    >
      <div className="android-chat-settings-form">
        <div className="android-chat-settings-header">
          <h2 id="completion-reminder-title">完成提醒</h2>
          <button
            type="button"
            className="android-chat-icon"
            aria-label="关闭完成提醒设置"
            onClick={(event) => event.currentTarget.closest("dialog")?.close()}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <p className="android-reminder-settings-description">仅在应用不在前台、锁屏或息屏时提醒。</p>
        <fieldset className="android-reminder-fields" disabled={!preferences}>
          <label className="android-reminder-setting">
            <span>提醒方式</span>
            <select
              value={preferences?.mode ?? "ring"}
              onChange={(event) =>
                update({ mode: event.currentTarget.value as CompletionReminderPreferences["mode"] })
              }
            >
              {completionReminderModes.map((mode) => (
                <option key={mode} value={mode}>{modeLabels[mode]}</option>
              ))}
            </select>
          </label>
          <label className="android-reminder-setting">
            <span>最长响铃时长</span>
            <select
              value={preferences?.seconds ?? 60}
              onChange={(event) =>
                update({ seconds: Number(event.currentTarget.value) as CompletionReminderPreferences["seconds"] })
              }
            >
              {completionReminderDurations.map((seconds) => (
                <option key={seconds} value={seconds}>{seconds} 秒</option>
              ))}
            </select>
          </label>
          <label className="android-reminder-setting">
            <span>回到应用自动停铃</span>
            <input
              type="checkbox"
              checked={preferences?.autoStop ?? true}
              onChange={(event) => update({ autoStop: event.currentTarget.checked })}
            />
          </label>
        </fieldset>
      </div>
    </dialog>
  );
}

export function CompletionReminderBanner({
  state,
  sessionId,
  openSession,
  consume,
}: {
  state: CompletionReminderState | null;
  sessionId: string | undefined;
  openSession: (id: string, signal: AbortSignal) => Promise<void>;
  consume: (serverKey: string, eventId: string) => boolean;
}) {
  const { foreground, serverKey, completedSessionId, completedEventId, activeEventId } = state ?? {};
  const stopping = Boolean(foreground && !state?.autoStop && serverKey && activeEventId);
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const opening = useRef<AbortController | null>(null);

  useEffect(() => () => opening.current?.abort(), []);

  useEffect(() => {
    setShown(null);
    setError(null);
    if (!foreground || stopping || !serverKey || !completedSessionId || !completedEventId) return;
    if (!consume(serverKey, completedEventId) || completedSessionId === sessionId) return;
    setShown(completedEventId);
    const timer = window.setTimeout(() => setShown(null), 3_000);
    return () => window.clearTimeout(timer);
  }, [foreground, stopping, serverKey, completedSessionId, completedEventId, sessionId, consume]);

  const viewing = foreground && shown && shown === completedEventId && completedSessionId !== sessionId;
  if (!stopping && !viewing) return null;

  async function view() {
    if (!completedSessionId || opening.current) return;
    const request = new AbortController();
    opening.current = request;
    try {
      await openSession(completedSessionId, request.signal);
      setShown(null);
    } catch {
      if (!request.signal.aborted) setError("无法打开会话");
    } finally {
      opening.current = null;
    }
  }

  return (
    <div className="android-completion-reminder" data-testid="android-completion-reminder">
      <Bell size={16} aria-hidden="true" />
      <span role="status">{!stopping && error ? error : "任务已完成"}</span>
      {stopping ? (
        <button
          type="button"
          onClick={() => {
            if (serverKey && activeEventId) {
              sendCompletionReminder({ type: "completion-reminder.stop", serverKey, eventId: activeEventId });
            }
          }}
        >
          停止响铃
        </button>
      ) : (
        <button type="button" onClick={() => void view()}>查看</button>
      )}
    </div>
  );
}
