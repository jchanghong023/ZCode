import type { ZCodeAgentSubagentSummary } from "@zcode/services/zcode-agent";
import type { ConversationRow, SubagentRow } from "@zcode/shared/zcode-protocol-v4";
import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  CircleMinus,
  CircleX,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export interface ConversationAgentItem {
  id: string;
  label: string;
  status: SubagentRow["status"];
  /** Server-reported capability; connection and interaction still gate sending. */
  canSend: boolean;
  sendDisabledReason?: ZCodeAgentSubagentSummary["sendDisabledReason"];
}

export interface ConversationAgentDisplayItem extends ConversationAgentItem {
  displayLabel: string;
  ordinal?: number;
}

export interface ConversationAgentStripProps {
  /** Real child assignments in assignment order. */
  agents: readonly ConversationAgentDisplayItem[];
  parentRows?: readonly ConversationRow[];
  foregroundRunning?: boolean;
  runningSubagents?: number;
  manageOverflow?: boolean;
  /** null selects the parent conversation. */
  selectedAgentId: string | null;
  onSelect: (agentId: string | null) => void;
}

const SUBAGENT_ICON = {
  running: Activity,
  success: CircleCheck,
  failed: CircleX,
  cancelled: CircleMinus,
  unknown: CircleHelp,
} satisfies Record<SubagentRow["status"], LucideIcon>;

const SUBAGENT_STATUS_MESSAGE = {
  running: "chat.toolCall.status.running",
  success: "chat.toolCall.status.completed",
  failed: "chat.toolCall.status.failed",
  cancelled: "chat.toolCall.status.stopped",
} satisfies Record<Exclude<SubagentRow["status"], "unknown">, string>;

export const UNKNOWN_SUBAGENT_STATUS_LABEL = "状态未知";

export function formatConversationSubagentStatus(
  status: SubagentRow["status"],
  { intl }: ReturnType<typeof useZCodeIntl>,
): string {
  if (status === "unknown") return UNKNOWN_SUBAGENT_STATUS_LABEL;
  return intl.formatMessage({ id: SUBAGENT_STATUS_MESSAGE[status] });
}

const AGENT_BUTTON_CLASS = "max-w-56 aria-pressed:bg-selected aria-pressed:font-semibold";
const STATUS_CLASS =
  "text-ui-caption font-normal text-foreground-subtle group-aria-pressed/button:text-foreground";

export function ConversationAgentStrip({
  agents,
  parentRows,
  foregroundRunning,
  runningSubagents = 0,
  manageOverflow = false,
  selectedAgentId,
  onSelect,
}: ConversationAgentStripProps) {
  const messages = useZCodeIntl();
  const activityId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [atEnd, setAtEnd] = useState(false);
  const orderedAgents = [
    ...agents.filter(({ status }) => status === "running"),
    ...agents.filter(({ status }) => status !== "running"),
  ];
  const order = JSON.stringify(orderedAgents.map(({ id }) => id));

  useLayoutEffect(() => {
    const root = rootRef.current;
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!manageOverflow || !root || !viewport || !track) return;

    const revealSelection = () => {
      // 与完整行宽比较，防止滚动按钮占位后让溢出状态无法解除。
      setOverflow(track.scrollWidth > root.clientWidth);
      const selected = track.querySelector('[aria-pressed="true"]');
      if (selected) {
        const item = selected.getBoundingClientRect();
        const bounds = viewport.getBoundingClientRect();
        if (item.left < bounds.left) viewport.scrollLeft -= bounds.left - item.left;
        else if (item.right > bounds.right) viewport.scrollLeft += item.right - bounds.right;
      }
      setAtEnd(viewport.scrollLeft + viewport.clientWidth >= viewport.scrollWidth - 1);
    };
    revealSelection();
    const observer = new ResizeObserver(revealSelection);
    observer.observe(root);
    observer.observe(track);
    return () => observer.disconnect();
  }, [manageOverflow, order, overflow, selectedAgentId]);

  if (agents.length === 0) return null;

  const zh = messages.locale === "zh-CN";
  const { intl } = messages;
  const parentLabel = zh ? "主代理" : "Main agent";
  const waiting =
    foregroundRunning &&
    parentRows?.some(
      (row) =>
        row.kind === "toolCall" &&
        row.toolName.toLowerCase() === "vibe_wait" &&
        row.status === "running",
    );
  const parentActivity = waiting
    ? intl.formatMessage({ id: "chat.agentStrip.waiting" })
    : foregroundRunning
      ? intl.formatMessage({ id: "chat.agentStrip.running" })
      : runningSubagents > 0
        ? intl.formatMessage({ id: "chat.agentStrip.background" }, { count: runningSubagents })
        : undefined;
  function renderAgent({ id, label, status, ordinal, displayLabel }: ConversationAgentDisplayItem) {
    const StatusIcon = SUBAGENT_ICON[status];
    const statusLabel = formatConversationSubagentStatus(status, messages);
    const fullLabel = `${displayLabel} · ${statusLabel}`;
    return (
      <ControlHintTooltip key={id} title={fullLabel}>
        <Button
          type="button"
          variant="ghost"
          className={AGENT_BUTTON_CLASS}
          aria-pressed={selectedAgentId === id}
          aria-label={fullLabel}
          onClick={() => onSelect(id)}
        >
          <StatusIcon aria-hidden="true" />
          <span className="min-w-0 truncate" data-aireq-control-label="">
            {label}
          </span>
          {ordinal === undefined ? null : <span className="shrink-0">{ordinal}</span>}
          <span aria-hidden="true" className={`shrink-0 ${STATUS_CLASS}`}>
            {statusLabel}
          </span>
        </Button>
      </ControlHintTooltip>
    );
  }

  const moreLabel = zh ? "查看更多代理" : "Show more agents";
  const startLabel = zh ? "回到代理列表开头" : "Return to first agent";

  return (
    <div ref={rootRef} className="flex w-full min-w-0 items-start">
      <div
        ref={viewportRef}
        role="group"
        aria-label={zh ? "代理对话" : "Agent conversations"}
        className="conversation-agent-scroll min-w-0 flex-1 overflow-x-auto overscroll-x-contain"
        onScroll={({ currentTarget }) =>
          setAtEnd(
            currentTarget.scrollLeft + currentTarget.clientWidth >= currentTarget.scrollWidth - 1,
          )
        }
      >
        <div ref={trackRef} className="flex w-max min-w-full gap-1">
          <Button
            type="button"
            variant="ghost"
            className={AGENT_BUTTON_CLASS}
            aria-pressed={selectedAgentId === null}
            aria-label={parentLabel}
            aria-describedby={parentActivity ? activityId : undefined}
            onClick={() => onSelect(null)}
          >
            {parentLabel}
            {parentActivity ? (
              <span id={activityId} className={`min-w-0 truncate ${STATUS_CLASS}`}>
                {parentActivity}
              </span>
            ) : null}
          </Button>
          {orderedAgents.map(renderAgent)}
        </div>
      </div>
      {manageOverflow && overflow ? (
        <ControlHintTooltip title={atEnd ? startLabel : moreLabel}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={atEnd ? startLabel : moreLabel}
            onClick={() => {
              const viewport = viewportRef.current;
              if (!viewport) return;
              viewport.scrollLeft = atEnd ? 0 : viewport.scrollLeft + viewport.clientWidth;
            }}
          >
            {atEnd ? <ChevronLeft aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
          </Button>
        </ControlHintTooltip>
      ) : null}
    </div>
  );
}
