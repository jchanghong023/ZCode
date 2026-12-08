/* eslint-disable max-lines -- context 面板聚合 Context windows、Coding Plan 和 Start Plan 三段紧耦合展示；后续拆分需要单独梳理弹层状态边界。 */
import { useCallback, useMemo, useRef, useState, type CSSProperties } from "react";
import { type ZCodeContextUsageBreakdownItem, type ZCodeProvider } from "@zcode/shared";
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
import {
  ChatCodingPlanUsageRemainingPanel,
  hasChatCodingPlanUsageRemaining,
  type ChatCodingPlanUsageRemainingConfig,
} from "@/chat-input-toolbar/CodingPlanContextUsage.js";
import {
  ChatStartPlanBalancePanel,
  hasChatStartPlanBalance,
  type ChatStartPlanBalanceConfig,
} from "@/chat-input-toolbar/StartPlanContextBalance.js";
import { runContextPanelActionWithClose } from "@/chat-input-toolbar/contextPanelAction.js";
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
): TaskContextUsage | null {
  return contextWindow
    ? {
        used: contextWindow.usedTokens,
        size: contextWindow.maxTokens,
        cache: contextWindow.cache,
        breakdown: contextWindow.breakdown,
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
    () => projectTaskContextUsage(usage.contextWindow),
    [usage.contextWindow],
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

export function formatContextUsageTokenCount(
  value: number,
  locale: string,
  options: { maximumFractionDigits?: number } = {},
): string {
  return formatCompactTokenNumber(locale, value, options);
}

export function formatContextUsageSummary({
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

export function formatContextCacheHitRateLabel(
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

export function buildContextUsageBreakdownSegments(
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

export function buildContextUsageProgressSegments(
  segments: readonly ContextUsageBreakdownSegment[],
) {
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
  codingPlanUsageRemaining,
  startPlanBalance,
  taskUsage,
  selectedProvider: _selectedProvider,
  intl,
  ompStatusRows,
  locale,
}: {
  codingPlanUsageRemaining?: ChatCodingPlanUsageRemainingConfig;
  startPlanBalance?: ChatStartPlanBalanceConfig;
  taskUsage: TaskContextUsage | null;
  selectedProvider?: ZCodeProvider;
  ompStatusRows?: ReadonlyArray<readonly [string, string | undefined]>;
  intl: ReturnType<typeof useZCodeIntl>["intl"];
  locale: string;
  onSendCompressionCommand?: (command: string) => void;
  compressionDisabled?: boolean;
}) {
  const [contextOpen, setContextOpen] = useState(false);
  const [contextAccessRefreshing, setContextAccessRefreshing] = useState(false);
  const contextAccessRefreshSeqRef = useRef(0);
  const handleContextOpenChange = useCallback(
    (open: boolean) => {
      setContextOpen(open);
      // hover 刷新入口不能只认 Coding Plan 的 onAccess：Start Plan（今日余额）与
      // Coding Plan 连接方式互斥，start plan 用户 hover 时整条刷新链路都不触发，余额只能被动等
      // 设置页/侧栏刷新。改为两段配置任一提供 onAccess 即发起本次静默 access 刷新（互斥下实际只有一个存在）。
      const accessRefresh = codingPlanUsageRemaining?.onAccess ?? startPlanBalance?.onAccess;
      if (!open || !accessRefresh) {
        return;
      }
      // silent access refresh 有缓存快照时不会把 entitlement.loading 置 true。
      // header 的刷新图标必须跟随本次 hover 触发的远端 promise，而不是只看快照 loading。
      const refreshSeq = contextAccessRefreshSeqRef.current + 1;
      contextAccessRefreshSeqRef.current = refreshSeq;
      setContextAccessRefreshing(true);
      Promise.resolve(accessRefresh()).finally(() => {
        if (contextAccessRefreshSeqRef.current === refreshSeq) {
          setContextAccessRefreshing(false);
        }
      });
    },
    [codingPlanUsageRemaining?.onAccess, startPlanBalance?.onAccess],
  );
  const omp = ompStatusRows !== undefined;
  const renderableTaskUsage = hasRenderableTaskUsage(taskUsage, omp) ? taskUsage : null;
  const codingPlanUsageRemainingWithClose = useMemo<
    ChatCodingPlanUsageRemainingConfig | undefined
  >(() => {
    if (!codingPlanUsageRemaining) {
      return undefined;
    }
    const base = {
      ...codingPlanUsageRemaining,
      refreshing: contextAccessRefreshing || codingPlanUsageRemaining.refreshing === true,
    };
    if (!codingPlanUsageRemaining.onUsageClick) {
      return base;
    }

    return {
      ...base,
      onUsageClick: () =>
        runContextPanelActionWithClose({
          action: codingPlanUsageRemaining.onUsageClick,
          close: () => setContextOpen(false),
        }),
    };
  }, [codingPlanUsageRemaining, contextAccessRefreshing]);
  const startPlanBalanceWithClose = useMemo<ChatStartPlanBalanceConfig | undefined>(() => {
    if (!startPlanBalance) {
      return undefined;
    }
    const base: ChatStartPlanBalanceConfig = {
      ...startPlanBalance,
      // 静默 access 刷新不置 entitlement.loading，今日余额标题旁 spinner 需要跟随
      // 本次 hover 触发的 promise（contextAccessRefreshing），语义对齐 Coding Plan 段的 refreshing。
      refreshing: contextAccessRefreshing || startPlanBalance.refreshing === true,
    };
    if (!startPlanBalance.onUpgradeClick) {
      return base;
    }

    return {
      ...base,
      onUpgradeClick: () => {
        // HoverCard 内按钮点击不会像外部 hover leave 一样自动关闭面板。
        // 升级入口会切到设置页，必须先收起 context 面板，避免旧浮层残留在新页面上。
        setContextOpen(false);
        startPlanBalance.onUpgradeClick?.();
      },
    };
  }, [startPlanBalance, contextAccessRefreshing]);
  const hasCodingPlanUsageRemaining = codingPlanUsageRemainingWithClose
    ? hasChatCodingPlanUsageRemaining(codingPlanUsageRemainingWithClose)
    : false;
  const hasStartPlanBalance = hasChatStartPlanBalance(startPlanBalanceWithClose);

  // 配额只读：触发器不再申请商业重置机会，也不合成“正在重置”或成功庆祝。
  const contextPanelWidthClass = "!w-80";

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
    return formatContextCacheHitRateLabel(cache?.hitRate, locale, {
      showBelowThreshold: omp || import.meta.env.DEV,
      fixedFractionDigits: omp ? 2 : undefined,
    });
  }, [cache, locale, omp]);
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

  if (
    !omp &&
    (!renderableTaskUsage || !contextUsageLabel) &&
    !hasCodingPlanUsageRemaining &&
    !hasStartPlanBalance
  ) {
    return null;
  }

  const usagePercent = renderableTaskUsage
    ? Math.min(Math.max(renderableTaskUsage.used / renderableTaskUsage.size, 0), 1)
    : 0;
  const compactTokenUsageLabel = renderableTaskUsage
    ? formatContextUsageSummary({
        locale,
        percent: usagePercent,
        size: renderableTaskUsage.size,
        used: renderableTaskUsage.used,
      })
    : null;
  const triggerLabel =
    contextUsageLabel ??
    (hasCodingPlanUsageRemaining
      ? intl.formatMessage({ id: "sidebar.usage.plan.title" })
      : intl.formatMessage({ id: "settings.modelProvider.startPlan.balance.title" }));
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
      onOpenChange={handleContextOpenChange}
    >
      <ContextTrigger
        aria-label={triggerLabel}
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
            // 统一走受控 open handler，确保触摸打开也会触发额度 access 刷新和刷新态反馈。
            if (!contextOpen) {
              handleContextOpenChange(true);
            }
          }
        }}
      />
      <ContextContent
        className={cn(
          contextPanelWidthClass,
          "!rounded-xl !shadow-md",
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
          {codingPlanUsageRemainingWithClose && hasCodingPlanUsageRemaining ? (
            <ChatCodingPlanUsageRemainingPanel
              config={codingPlanUsageRemainingWithClose}
              intl={intl}
              locale={locale}
              separated={Boolean(renderableTaskUsage && compactTokenUsageLabel)}
            />
          ) : null}
          {startPlanBalanceWithClose && hasStartPlanBalance ? (
            <ChatStartPlanBalancePanel
              config={startPlanBalanceWithClose}
              intl={intl}
              locale={locale}
              separated={Boolean(
                (renderableTaskUsage && compactTokenUsageLabel) || hasCodingPlanUsageRemaining,
              )}
            />
          ) : null}
        </ContextContentBody>
      </ContextContent>
    </Context>
  );
}
