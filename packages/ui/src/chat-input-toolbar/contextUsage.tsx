import { useMemo, useState, type CSSProperties } from "react";
import type { ZCodeContextUsageBreakdownItem } from "@zcode/shared";
import { TID_CHAT_CONTEXT_USAGE_TRIGGER } from "@zcode/shared/test-ids";
import type { ConversationSnapshot, SessionUsageState } from "@zcode/shared/zcode-protocol-v4";
import { thoughtLevelLabelId } from "@/chat-input-toolbar/thoughtLevelLabels.js";
import {
  Context,
  ContextContentBody,
  ContextContent,
  ContextTrigger,
} from "@/components/ai-elements/context.js";
import { cn } from "@/components/lib/utils.js";
import { Progress } from "@/components/ui/progress.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatCompactTokenNumber } from "@/lib/tokenNumberFormat.js";

type ContextUsageBreakdownSource = ZCodeContextUsageBreakdownItem["source"];

interface ContextUsageBreakdownSegment {
  chars: number;
  percent: number;
  source: ContextUsageBreakdownSource;
}

interface TaskContextUsage {
  used: number | null;
  size: number | null;
  cache?: { hitRate: number | null; cacheReadTokens?: number };
  breakdown?: ZCodeContextUsageBreakdownItem[];
}

export function projectTaskContextUsage(
  contextWindow: SessionUsageState["contextWindow"] | undefined,
  cacheReadTokens = 0,
): TaskContextUsage | null {
  // OMP can report real reads without enough data to calculate a hit rate.
  const cache =
    contextWindow?.cache ?? (cacheReadTokens > 0 ? { cacheReadTokens, hitRate: null } : undefined);
  return contextWindow || cache
    ? {
        used: contextWindow?.usedTokens ?? null,
        size: contextWindow?.maxTokens ?? null,
        cache,
        breakdown: contextWindow?.breakdown,
      }
    : null;
}

export function OmpSessionStatus({
  snapshot,
  runningSubagents = 0,
}: {
  snapshot: Pick<ConversationSnapshot, "config" | "usage">;
  runningSubagents?: number;
}) {
  const { intl, locale } = useZCodeIntl();
  const { config, usage } = snapshot;
  const taskUsage = useMemo(
    () => projectTaskContextUsage(usage.contextWindow, usage.cumulative.cacheReadTokens),
    [usage.contextWindow, usage.cumulative.cacheReadTokens],
  );
  const thought = usage.effectiveThinkingLevel ?? config.thought;
  const thoughtId = thoughtLevelLabelId(thought);
  const rows = [
    ["chat.contextUsage.omp.model", usage.activeModel?.modelId],
    ["chat.contextUsage.omp.thought", thoughtId ? intl.formatMessage({ id: thoughtId }) : thought],
    ["chat.contextUsage.omp.mode", usage.activeMode],
    [
      "chat.contextUsage.omp.subagents",
      runningSubagents > 0 ? new Intl.NumberFormat(locale).format(runningSubagents) : undefined,
    ],
    [
      "chat.contextUsage.omp.speed",
      usage.tokensPerSecond !== undefined
        ? intl.formatMessage(
            { id: "chat.contextUsage.omp.speedValue" },
            {
              rate: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
                usage.tokensPerSecond,
              ),
            },
          )
        : undefined,
    ],
  ] as const;

  return (
    <ChatContextUsage taskUsage={taskUsage} intl={intl} locale={locale} ompStatusRows={rows} />
  );
}

const CONTEXT_PROGRESS_TONE_COLORS = [
  "var(--color-usage-chart-1)",
  "color-mix(in oklab, var(--color-usage-chart-1) 78%, var(--color-surface))",
  "color-mix(in oklab, var(--color-usage-chart-1) 58%, var(--color-surface))",
  "color-mix(in oklab, var(--color-usage-chart-1) 42%, var(--color-surface))",
  "color-mix(in oklab, var(--color-usage-chart-1) 28%, var(--color-surface))",
] as const;
const PERCENT_MAX = 100;
const CACHE_HIT_RATE_DISPLAY_THRESHOLD = 0.78;

function formatContextUsageTokenCount(
  value: number,
  locale: string,
  options: { maximumFractionDigits?: number } = {},
): string {
  return formatCompactTokenNumber(locale, value, options);
}

function formatContextUsageSummary({
  locale,
  percent,
  size,
  used,
}: {
  locale: string;
  percent: number;
  size: number;
  used: number;
}): string {
  const percentageFormatter = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    style: "percent",
  });
  return `${formatContextUsageTokenCount(used, locale)}/${formatContextUsageTokenCount(
    size,
    locale,
    {
      maximumFractionDigits: 0,
    },
  )} (${percentageFormatter.format(percent)})`;
}

function formatContextCacheHitRateLabel(
  hitRate: number | null | undefined,
  locale: string,
  options: { showBelowThreshold?: boolean; fixedFractionDigits?: number } = {},
): string | null {
  if (hitRate === null || hitRate === undefined || !Number.isFinite(hitRate)) {
    return null;
  }

  // 生产面板只露出明显缓存收益，避免低命中率分散对上下文容量的注意力；
  // 开发环境需要观察 provider 的真实低命中值，因此允许绕过 78% 展示阈值。
  if (!options.showBelowThreshold && hitRate < CACHE_HIT_RATE_DISPLAY_THRESHOLD) {
    return null;
  }

  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: options.fixedFractionDigits,
    maximumFractionDigits: options.fixedFractionDigits ?? 1,
    style: "percent",
  }).format(Math.max(0, hitRate));
}

function getBreakdownToneStyle(index: number): CSSProperties {
  return {
    backgroundColor:
      CONTEXT_PROGRESS_TONE_COLORS[Math.min(index, CONTEXT_PROGRESS_TONE_COLORS.length - 1)] ??
      CONTEXT_PROGRESS_TONE_COLORS[0],
  };
}

const BREAKDOWN_SOURCE_LABEL_ID: Record<ContextUsageBreakdownSource, string> = {
  messages: "chat.contextUsage.breakdown.messages",
  system_prompt: "chat.contextUsage.breakdown.systemPrompt",
  meta_user_context: "chat.contextUsage.breakdown.metaUserContext",
  skills: "chat.contextUsage.breakdown.skills",
  tool_prompt: "chat.contextUsage.breakdown.toolPrompt",
  system_tool_schemas: "chat.contextUsage.breakdown.systemTools",
  mcp_tool_schemas: "chat.contextUsage.breakdown.mcpTools",
};

const BREAKDOWN_SOURCE_ORDER: Record<ContextUsageBreakdownSource, number> = {
  messages: 0,
  system_prompt: 1,
  meta_user_context: 2,
  skills: 3,
  tool_prompt: 4,
  system_tool_schemas: 5,
  mcp_tool_schemas: 6,
};

function buildContextUsageBreakdownSegments(
  breakdown: readonly ZCodeContextUsageBreakdownItem[] | undefined,
): ContextUsageBreakdownSegment[] {
  const charsBySource = new Map<ContextUsageBreakdownSource, number>();
  for (const item of breakdown ?? []) {
    if (!Number.isFinite(item.chars) || item.chars <= 0) {
      continue;
    }
    charsBySource.set(item.source, (charsBySource.get(item.source) ?? 0) + item.chars);
  }

  const totalChars = [...charsBySource.values()].reduce((sum, chars) => sum + chars, 0);
  if (totalChars <= 0) {
    return [];
  }

  return [...charsBySource.entries()]
    .map(([source, chars]) => ({
      chars,
      percent: chars / totalChars,
      source,
    }))
    .sort(
      (left, right) =>
        right.chars - left.chars ||
        BREAKDOWN_SOURCE_ORDER[left.source] - BREAKDOWN_SOURCE_ORDER[right.source],
    );
}

function buildContextUsageProgressSegments(segments: readonly ContextUsageBreakdownSegment[]) {
  return segments.map((segment, index) => ({
    id: segment.source,
    percent: segment.percent,
    style: getBreakdownToneStyle(index),
  }));
}

function hasRenderableTaskUsage(
  taskUsage: TaskContextUsage | null,
  omp: boolean,
): taskUsage is TaskContextUsage & { used: number; size: number } {
  return (
    taskUsage?.used != null &&
    taskUsage.size != null &&
    Number.isFinite(taskUsage.used) &&
    Number.isFinite(taskUsage.size) &&
    taskUsage.used >= 0 &&
    (omp || taskUsage.used > 0) &&
    taskUsage.size > 0
  );
}

export function ChatContextUsage({
  taskUsage,
  intl,
  ompStatusRows,
  locale,
}: {
  taskUsage: TaskContextUsage | null;
  ompStatusRows?: ReadonlyArray<readonly [string, string | undefined]>;
  intl: ReturnType<typeof useZCodeIntl>["intl"];
  locale: string;
}) {
  const [contextOpen, setContextOpen] = useState(false);
  const omp = ompStatusRows !== undefined;
  const renderableTaskUsage = hasRenderableTaskUsage(taskUsage, omp) ? taskUsage : null;
  const numberFormatter = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const contextUsageLabel = useMemo(() => {
    if (!omp && !renderableTaskUsage) return null;
    const used = taskUsage?.used;
    const total = taskUsage?.size;
    const unknown = intl.formatMessage({ id: "chat.contextUsage.omp.unknown" });
    const context =
      used == null && total == null
        ? intl.formatMessage({ id: "chat.contextUsage.omp.contextUnknown" })
        : intl.formatMessage(
            { id: "chat.contextUsage" },
            {
              used: used == null ? unknown : numberFormatter.format(used),
              total: total == null ? unknown : numberFormatter.format(total),
            },
          );
    return omp ? intl.formatMessage({ id: "chat.contextUsage.omp.trigger" }, { context }) : context;
  }, [intl, numberFormatter, omp, renderableTaskUsage, taskUsage]);
  const cache = omp || renderableTaskUsage ? taskUsage?.cache : undefined;
  const cacheHitRateLabel = useMemo(() => {
    if (omp && !(cache && cache.cacheReadTokens !== undefined && cache.cacheReadTokens > 0)) {
      return null;
    }
    const rate = formatContextCacheHitRateLabel(cache?.hitRate, locale, {
      showBelowThreshold: omp || process.env.NODE_ENV === "development",
      fixedFractionDigits: omp ? 2 : undefined,
    });
    return rate ?? (omp ? intl.formatMessage({ id: "chat.contextUsage.omp.cacheUnavailable" }) : null);
  }, [cache, intl, locale, omp]);
  const breakdownSegments = useMemo(
    () => buildContextUsageBreakdownSegments(renderableTaskUsage?.breakdown),
    [renderableTaskUsage?.breakdown],
  );
  const progressSegments = useMemo(
    () => buildContextUsageProgressSegments(breakdownSegments),
    [breakdownSegments],
  );
  const percentageFormatter = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        maximumFractionDigits: 1,
        style: "percent",
      }),
    [locale],
  );

  if (contextUsageLabel === null) {
    return null;
  }

  const usagePercent = renderableTaskUsage
    ? Math.min(Math.max(renderableTaskUsage.used / renderableTaskUsage.size, 0), 1)
    : 0;
  const compactPercent =
    usagePercent > 0 && usagePercent < 0.01
      ? "<1%"
      : usagePercent > 0.99 && usagePercent < 1
        ? ">99%"
        : Math.round(usagePercent * PERCENT_MAX) + "%";
  const compactTokenUsageLabel = renderableTaskUsage
    ? formatContextUsageSummary({
        locale,
        percent: usagePercent,
        size: renderableTaskUsage.size,
        used: renderableTaskUsage.used,
      })
    : null;
  const unknown = intl.formatMessage({ id: "chat.contextUsage.omp.unknown" });
  const ompContextLabel =
    !omp || compactTokenUsageLabel
      ? null
      : taskUsage?.used == null && taskUsage?.size == null
        ? unknown
        : intl.formatMessage(
            { id: "chat.contextUsage.omp.partial" },
            {
              used: taskUsage?.used == null ? unknown : numberFormatter.format(taskUsage.used),
              total: taskUsage?.size == null ? unknown : numberFormatter.format(taskUsage.size),
            },
          );
  const contextUsedTokens = renderableTaskUsage?.used ?? 0;
  const contextMaxTokens = renderableTaskUsage?.size ?? 1;

  return (
    <Context
      usedTokens={contextUsedTokens}
      maxTokens={contextMaxTokens}
      open={contextOpen}
      onOpenChange={setContextOpen}
    >
      <ContextTrigger
        aria-label={contextUsageLabel}
        data-context-percent={omp ? (renderableTaskUsage ? compactPercent : "—") : undefined}
        className={cn("text-foreground-subtle", omp && "shrink-0")}
        indeterminate={omp && !renderableTaskUsage}
        data-chat-toolbar-popover-trigger="true"
        data-testid={TID_CHAT_CONTEXT_USAGE_TRIGGER}
        onPointerDown={(event) => {
          // Radix HoverCard 会在 touchstart 中阻止后续 click，手机端无法打开面板；
          // 在触摸 pointerdown 阶段先打开，桌面端继续保持原有 hover/focus 语义。
          if (
            !event.defaultPrevented &&
            event.pointerType === "touch" &&
            typeof window !== "undefined" &&
            window.matchMedia?.("(hover: none)").matches
          ) {
            setContextOpen(true);
          }
        }}
      />
      <ContextContent
        className={cn(
          "!w-80 !rounded-xl !shadow-md",
          omp &&
            "max-h-(--radix-hover-card-content-available-height) max-w-[calc(100vw-1rem)] overflow-y-auto",
        )}
        side="top"
        sideOffset={2}
      >
        <ContextContentBody className="space-y-3">
          {/* Bugfix: 默认 ai-elements Header 会硬编码标题并把摘要拆到独立头部。
          工具栏上下文 hover 只需要一块紧凑信息面板，摘要和明细统一放在 body 里。 */}
          {compactTokenUsageLabel || ompContextLabel ? (
            <div className="space-y-2">
              <div className="mb-3 flex min-w-0 items-center gap-3">
                <span className="shrink-0 text-ui-base font-medium text-foreground">
                  {intl.formatMessage({ id: "chat.contextUsage.title" })}
                </span>
                <span className="ml-auto min-w-0 text-right font-mono text-ui-sm text-foreground-subtle">
                  {compactTokenUsageLabel ?? ompContextLabel}
                </span>
              </div>
              {compactTokenUsageLabel ? (
                <Progress
                  className="h-2 bg-surface"
                  indicatorClassName={omp && usagePercent === 0 ? undefined : "min-w-2"}
                  segments={progressSegments}
                  value={usagePercent * PERCENT_MAX}
                />
              ) : null}
            </div>
          ) : null}
          {breakdownSegments.length > 0 || cacheHitRateLabel ? (
            <>
              {breakdownSegments.length > 0 ? (
                <div
                  aria-label={intl.formatMessage({
                    id: "chat.contextUsage.breakdown",
                  })}
                  className="space-y-1.5"
                >
                  <div className="grid gap-1.5">
                    {breakdownSegments.map((segment, index) => (
                      <div
                        className="flex min-w-0 items-center gap-2 text-ui-sm"
                        key={segment.source}
                      >
                        <span
                          aria-hidden="true"
                          className="size-2 shrink-0 rounded-sm border border-border"
                          style={getBreakdownToneStyle(index)}
                        />
                        <span className="min-w-0 truncate text-foreground-subtle">
                          {intl.formatMessage({
                            id: BREAKDOWN_SOURCE_LABEL_ID[segment.source],
                          })}
                        </span>
                        {/* Bugfix: breakdown 行只展示占比，分项 token 数会和顶部总量口径混在一起造成误读。 */}
                        <span className="ml-auto min-w-10 shrink-0 text-right font-mono text-ui-sm tabular-nums text-foreground">
                          {percentageFormatter.format(segment.percent)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
              {cacheHitRateLabel ? (
                <div
                  className={cn(
                    "flex items-center justify-between gap-3 text-ui-sm",
                    breakdownSegments.length > 0 && "border-t border-border pt-3",
                  )}
                >
                  <span className="text-foreground-subtle">
                    {intl.formatMessage({
                      id: omp
                        ? "chat.contextUsage.omp.cacheHitRate"
                        : "chat.contextUsage.cacheHitRate",
                    })}
                  </span>
                  <span className="font-mono text-ui-sm text-foreground">{cacheHitRateLabel}</span>
                </div>
              ) : null}
            </>
          ) : null}
          {ompStatusRows?.some(([, value]) => value) ? (
            <dl className="space-y-1.5 border-t border-border pt-3">
              {ompStatusRows.map(([id, value]) =>
                value ? (
                  <div key={id} className="flex items-baseline justify-between gap-3 text-ui-sm">
                    <dt className="shrink-0 text-foreground-subtle">
                      {intl.formatMessage({ id })}
                    </dt>
                    <dd className="min-w-0 break-all text-right text-foreground">{value}</dd>
                  </div>
                ) : null,
              )}
            </dl>
          ) : null}
        </ContextContentBody>
      </ContextContent>
    </Context>
  );
}
