import type { CSSProperties } from "react";
import { ArrowUpRightIcon, CircleXIcon } from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { laneDisplayName } from "@/components/workflow-graph/lane-name.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { RosterMore } from "./roster-model.js";
import type { TimelinePill } from "./timeline-model.js";
import { LaneGlyph } from "./WorkflowAgentPill.js";

/**
 * 「还有 n 个」那一行：卡上名册站
 * 钉住五枚药丸之后的第六枚——同高、同底色、同内距、同圆角、同一套悬停语法。内容是三张脸一叠（其余里
 * 最要紧的三个，表情自带状态）、`还有 n 个`、藏着失败时一枚红色 `✕ n`、尾槽里常驻的 ↗。
 *
 * 宿主提供 `onOpen` 时可打开该阶段的详情；没有回调时只展示摘要。
 */
export function WorkflowMoreRow({
  enterDelayMs,
  more,
  onOpen,
}: {
  more: RosterMore;
  /** 入场延迟（跟在钉住的药丸之后落地）；缺席即立刻。 */
  enterDelayMs?: number;
  /** 在场即整行是按钮（回调的存在即门控）。 */
  onOpen?: () => void;
}) {
  const { intl } = useZCodeIntl();
  const format = intl.formatMessage.bind(intl);
  const nameOf = (pill: TimelinePill) => pill.runtimeName ?? laneDisplayName(pill.lane, format);
  const label = format(
    { id: "chat.toolCall.workflow.timeline.roster.more" },
    { count: more.count },
  );
  const title = format(
    { id: "chat.toolCall.workflow.timeline.roster.moreTitle" },
    { count: more.count },
  );
  // 失败数只画成红色 ✕n 且仅挂在 title 上，读屏拿不到；失败时把它并进可访问名。
  const failedLabel =
    more.failed === 0
      ? null
      : format({ id: "chat.toolCall.workflow.timeline.roster.failed" }, { count: more.failed });
  // 与药丸同一条入场纪律：有延迟时 backwards 填充。
  const style =
    enterDelayMs === undefined || enterDelayMs <= 0
      ? undefined
      : ({ animationDelay: `${enterDelayMs}ms`, animationFillMode: "backwards" } as CSSProperties);
  const Root = onOpen === undefined ? "span" : "button";
  return (
    <Root
      aria-label={failedLabel === null ? title : `${title} · ${failedLabel}`}
      className={cn(
        "wf-pill wf-agent-pill wf-more-row wf-arrive flex h-8 min-w-0 items-center gap-2 rounded-full bg-surface pl-2 pr-2.5 text-ui-sm",
        onOpen !== undefined &&
          "wf-pill-open cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
      )}
      data-more-count={more.count}
      data-testid="workflow-roster-more-row"
      onClick={onOpen}
      style={style}
      title={title}
      {...(onOpen === undefined ? {} : { type: "button" as const })}
    >
      <span className="wf-more-deck flex shrink-0 items-center" data-testid="workflow-more-deck">
        {more.deck.map((pill) => (
          <LaneGlyph
            className="wf-more-face size-4 shrink-0 text-foreground-subtle"
            key={pill.key}
            avatarIndex={pill.avatarIndex}
            laneClass={pill.laneClass}
            name={nameOf(pill)}
            status={pill.status}
          />
        ))}
      </span>
      <span className="wf-pill-name min-w-0 flex-1 truncate text-foreground-subtle">{label}</span>
      {more.failed === 0 ? null : (
        <span
          className="flex shrink-0 items-center gap-[3px] font-mono text-ui-xs tabular-nums text-destructive"
          data-testid="workflow-more-failed"
          title={failedLabel ?? undefined}
        >
          <CircleXIcon aria-hidden className="size-2.5" />
          <span className="font-medium">{more.failed}</span>
        </span>
      )}
      {/* 无 onOpen 时整行是静态 span，aria-label 不会作为可访问名暴露；把失败数写成可读文本。 */}
      {failedLabel === null ? null : <span className="sr-only">{failedLabel}</span>}
      <span
        className="wf-pill-tail grid size-3.5 shrink-0 place-items-center"
        data-testid="workflow-pill-tail"
      >
        <span
          aria-hidden
          className="wf-pill-go wf-pill-go-rest flex size-3.5 items-center justify-center text-foreground-subtlest"
          data-testid="workflow-more-open"
        >
          <ArrowUpRightIcon className="size-3.5" />
        </span>
      </span>
    </Root>
  );
}
