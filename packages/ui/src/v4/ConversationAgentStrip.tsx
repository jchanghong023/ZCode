import type { ZCodeAgentSubagentSummary } from "@zcode/services/zcode-agent";
import type { ConversationRow, SubagentRow } from "@zcode/shared/zcode-protocol-v4";
import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  Activity,
  ChevronDown,
  CircleCheck,
  CircleHelp,
  CircleMinus,
  CircleX,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { fitAgentPrefix, orderAgents, visibleAgentCount } from "./agentStripLayout.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export interface ConversationAgentItem {
  id: string;
  label: string;
  actualModel?: string;
  failureReason?: SubagentRow["failureReason"];
  taskName?: string;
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
  { intl, locale }: ReturnType<typeof useZCodeIntl>,
): string {
  if (status === "unknown") return locale === "zh-CN" ? UNKNOWN_SUBAGENT_STATUS_LABEL : "Unknown";
  return intl.formatMessage({ id: SUBAGENT_STATUS_MESSAGE[status] });
}

const AGENT_BUTTON_CLASS = "min-w-0 aria-pressed:bg-selected";
const STATUS_CLASS =
  "text-ui-caption font-normal text-foreground-subtle group-aria-pressed/button:text-foreground";

const NAME_WIDTH = {
  inline: "max-w-[8ch] shrink-0",
  minimum: "max-w-[6ch] shrink-0",
  compact: "min-w-0 max-w-[12ch]",
  menu: "min-w-[2ch] flex-1",
};

export function ConversationAgentStrip({
  agents,
  parentRows,
  foregroundRunning,
  runningSubagents = 0,
  selectedAgentId,
  onSelect,
}: ConversationAgentStripProps) {
  const messages = useZCodeIntl();
  const activityId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [layout, setLayout] = useState({
    count: 0,
    compact: false,
    details: false,
    activity: false,
    menuDetails: false,
  });
  const ordered = orderAgents(agents, selectedAgentId);
  const zh = messages.locale === "zh-CN";
  const { intl } = messages;
  const parentLabel = zh ? "主代理" : "Main agent";
  const wait = foregroundRunning
    ? parentRows?.findLast(
        (row) =>
          row.kind === "toolCall" &&
          row.status === "running" &&
          /^(?:vibe_)?wait$/i.test(row.toolName),
      )
    : undefined;
  const parentActivity =
    wait?.kind === "toolCall"
      ? intl.formatMessage({
          id:
            wait.toolName.toLowerCase() === "vibe_wait"
              ? "chat.agentStrip.waiting"
              : "chat.toolCall.fallback.waiting",
        })
      : foregroundRunning
        ? intl.formatMessage({ id: "chat.agentStrip.running" })
        : runningSubagents > 0
          ? intl.formatMessage({ id: "chat.agentStrip.background" }, { count: runningSubagents })
          : undefined;
  const more = (n: number) => (zh ? "其余 " + n + " 个" : n + " more");
  const items = ordered.map((agent) => {
    const status = formatConversationSubagentStatus(agent.status, messages);
    const model = agent.actualModel || (zh ? "未确认" : "Unconfirmed");
    const name = agent.taskName || agent.displayLabel;
    return {
      ...agent,
      model,
      name,
      statusText: status,
      fullLabel: [
        agent.displayLabel,
        status,
        ...(name === agent.displayLabel ? [] : [name]),
        model,
      ].join(" · "),
    };
  });
  const measureKey = JSON.stringify([
    parentLabel,
    parentActivity,
    items.map((item) => item.fullLabel),
  ]);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const track = trackRef.current;
    if (!root || !track) return;
    const measure = () => {
      const gap = parseFloat(getComputedStyle(root).columnGap) || 0;
      const [small = 0, large = 0, firstMinimum = 0, ...widths] = Array.from(
        track.children,
        (child) => child.getBoundingClientRect().width + gap,
      );
      const n = widths.length / 3;
      const available = root.getBoundingClientRect().width;
      const minimal = widths.slice(0, n);
      const detailed = widths.slice(n, n * 2);
      const moreWidths = widths.slice(n * 2);
      const fit = (parent: number, children: number[]) =>
        visibleAgentCount(available - parent + gap, children, moreWidths);
      const { count, compact } = fitAgentPrefix(
        available - small + gap,
        minimal,
        moreWidths,
        firstMinimum,
      );
      const activity = count > 0 && !compact && fit(large, minimal) === count;
      const details = count > 0 && !compact && fit(activity ? large : small, detailed) === count;
      // 浮层与整栏等宽，两边各有 1px 边框和 p-1 内边距。
      const menuDetails = detailed
        .slice(count)
        .every((width) => width - gap <= available - 2 * (gap + 1));
      if (count === n) setOpen(false);
      setLayout((old) =>
        old.count === count &&
        old.compact === compact &&
        old.activity === activity &&
        old.details === details &&
        old.menuDetails === menuDetails
          ? old
          : { count, compact, activity, details, menuDetails },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    for (const el of track.children) observer.observe(el);
    return () => observer.disconnect();
  }, [measureKey]);
  if (!agents.length) return null;
  const shown = items.slice(0, layout.count);
  const hidden = items.slice(layout.count);
  const selected = items.find((item) => item.id === selectedAgentId);
  const failed = items.filter((item) => item.status === "failed").length;
  const summary = zh
    ? "子代理 " + items.length + (failed ? " · " + failed + " 失败" : "")
    : items.length + " agents" + (failed ? " · " + failed + " failed" : "");
  const choose = (id: string | null) => {
    setOpen(false);
    onSelect(id);
  };
  const title = zh ? "代理对话" : "Agent conversations";
  function content(
    item: (typeof items)[number],
    details = false,
    mode: keyof typeof NAME_WIDTH = "inline",
  ) {
    const Icon = SUBAGENT_ICON[item.status];
    return (
      <>
        <Icon aria-hidden="true" />
        <span className={`${NAME_WIDTH[mode]} truncate text-left`}>{item.name}</span>
        {details && item.taskName && <span className={STATUS_CLASS}>{item.label}</span>}
        <span
          className={`${mode === "compact" ? "shrink-0" : "min-w-0 truncate"} text-ui-caption text-foreground`}
        >
          {item.model}
        </span>
        {details && <span className={STATUS_CLASS}>{item.statusText}</span>}
      </>
    );
  }
  const parent = (activity: boolean) => (
    <>
      {parentLabel}
      {parentActivity &&
        (activity ? (
          <span className={STATUS_CLASS}>{parentActivity}</span>
        ) : (
          <Activity aria-hidden="true" />
        ))}
    </>
  );
  return (
    <Popover open={open && hidden.length > 0} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div
          ref={rootRef}
          role="group"
          aria-label={title}
          className="relative flex w-full min-w-0 flex-nowrap items-center gap-1 overflow-hidden whitespace-nowrap"
        >
          <div
            aria-hidden="true"
            inert
            className="invisible pointer-events-none absolute size-0 overflow-hidden"
          >
            <div ref={trackRef} className="flex w-max">
              <Button type="button" variant="ghost">
                {parent(false)}
              </Button>
              <Button type="button" variant="ghost">
                {parent(true)}
              </Button>
              <Button type="button" variant="ghost">
                {content(items[0]!, false, "minimum")}
              </Button>
              {items.map((item) => (
                <Button key={item.id} type="button" variant="ghost">
                  {content(item)}
                </Button>
              ))}
              {items.map((item) => (
                <Button key={item.id} type="button" variant="ghost">
                  {content(item, true)}
                </Button>
              ))}
              {items.map((item, i) => (
                <Button key={item.id} type="button" variant="ghost">
                  {more(i + 1)}
                  <ChevronDown />
                </Button>
              ))}
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            className={AGENT_BUTTON_CLASS}
            aria-pressed={!selectedAgentId}
            aria-label={parentLabel}
            aria-describedby={parentActivity ? activityId : undefined}
            title={parentActivity}
            onClick={() => choose(null)}
          >
            {parent(layout.activity)}
          </Button>
          {parentActivity && (
            <span hidden id={activityId}>
              {parentActivity}
            </span>
          )}
          {shown.map((item) => (
            <Button
              key={item.id}
              type="button"
              variant="ghost"
              className={
                layout.compact
                  ? AGENT_BUTTON_CLASS + " flex-1 shrink justify-start"
                  : AGENT_BUTTON_CLASS
              }
              aria-label={item.fullLabel}
              title={item.fullLabel}
              aria-pressed={item.id === selectedAgentId}
              onClick={() => choose(item.id)}
            >
              {content(item, layout.details, layout.compact ? "compact" : "inline")}
            </Button>
          ))}
          {hidden.length > 0 && (
            <>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  className={
                    AGENT_BUTTON_CLASS +
                    " " +
                    (!shown.length ? "flex-1 justify-between" : "ml-auto")
                  }
                  aria-label={
                    !shown.length ? (selected?.fullLabel ?? summary) : more(hidden.length)
                  }
                  aria-pressed={!shown.length && !!selected}
                >
                  {shown.length ? (
                    more(hidden.length)
                  ) : selected ? (
                    content(selected, false, "menu")
                  ) : (
                    <span className="truncate">{summary}</span>
                  )}
                  <ChevronDown aria-hidden="true" />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                side="top"
                avoidCollisions={false}
                aria-label={title}
                className="w-(--radix-popover-trigger-width) max-h-[min(60dvh,var(--radix-popover-content-available-height))] gap-0 overflow-y-auto overscroll-contain p-1"
                onOpenAutoFocus={(event) => {
                  const panel = event.currentTarget as HTMLElement;
                  const current = panel.querySelector<HTMLButtonElement>(
                    'button[aria-pressed="true"]',
                  );
                  if (current) {
                    event.preventDefault();
                    current.focus();
                  }
                }}
              >
                {hidden.map((item) => (
                  <Button
                    key={item.id}
                    type="button"
                    variant="ghost"
                    className={AGENT_BUTTON_CLASS + " h-12 w-full justify-start"}
                    aria-label={item.fullLabel}
                    title={item.fullLabel}
                    aria-pressed={item.id === selectedAgentId}
                    onClick={() => choose(item.id)}
                  >
                    {content(item, layout.menuDetails, "menu")}
                  </Button>
                ))}
              </PopoverContent>
            </>
          )}
        </div>
      </PopoverAnchor>
    </Popover>
  );
}
