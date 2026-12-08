import {
  knowledgeFetchDisplaySchema,
  knowledgeSearchDisplaySchema,
  ompKnowledgeOperation,
  vibeToolDisplaySchema,
} from "@zcode/shared/zcode-protocol-v4";
import { WrenchIcon } from "lucide-react";
import { useCallback, type ReactNode } from "react";
import type { z } from "zod";
import { ToolCallBody } from "@/ToolCallBlocks/ToolCallBody.js";
import { ToolSnapshotFieldNotice } from "@/ToolCallBlocks/ToolSnapshotFieldNotice.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ToolLayout } from "@/ToolCallBlocks/ToolLayout.js";
import type { ToolCallBlockRenderContext } from "@/ToolCallBlocks/shared.js";
import { ToolDetailSection as DetailSection } from "@/ToolCallBlocks/session/contract.js";

const chineseVibeLabels = new Map([
  ["vibe_spawn", "分配子代理"],
  ["vibe_wait", "等待子代理"],
  ["vibe_send", "向子代理发消息"],
  ["vibe_list", "查看子代理"],
  ["vibe_kill", "停止子代理"],
]);

const vibeWorkerStateText = {
  starting: "启动中",
  running: "执行中",
  idle: "空闲",
  dead: "已退出",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

function formatVibeResult(result: z.infer<typeof vibeToolDisplaySchema>["result"]) {
  switch (result.op) {
    case "spawn":
    case "send":
      return [`子代理：${result.id}`];
    case "wait":
      return [
        ...(result.timedOut ? ["等待超时"] : []),
        ...result.settled.map(({ id, status }) => `${id} · ${vibeWorkerStateText[status]}`),
        ...result.stillRunning.map((id) => `${id} · 仍在执行`),
        ...(!result.settled.length && !result.stillRunning.length ? ["没有待等待的子代理"] : []),
      ];
    case "list":
      return result.workers.length
        ? result.workers.map(
            ({ id, state, queued }) =>
              `${id} · ${vibeWorkerStateText[state]}${queued ? ` · 排队 ${queued} 条` : ""}`,
          )
        : ["当前没有可用的子代理"];
    case "kill":
      return [
        `子代理：${result.id}`,
        result.cancelledTurn ? "已取消进行中的轮次" : "已关闭子代理会话",
      ];
  }
}

const FALLBACK_TOOL_ICON = <WrenchIcon className="size-4 shrink-0 text-foreground-subtle" />;

interface FallbackToolCallBlockProps extends ToolCallBlockRenderContext {
  iconOverride?: ReactNode;
  summaryOnly?: boolean;
  summaryTextOverride?: ReactNode;
}

function displayValue(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "");
}

function ParameterValue({ value }: { value: unknown }) {
  const { intl } = useZCodeIntl();
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0)
      return <p>{intl.formatMessage({ id: "chat.toolCall.fallback.noParameters" })}</p>;
    if (entries.every(([, item]) => item === null || typeof item !== "object")) {
      return (
        <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-3 gap-y-1.5">
          {entries.map(([key, item]) => (
            <div key={key} className="contents">
              <dt className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground-subtlest">
                {key}
              </dt>
              <dd className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {displayValue(item)}
              </dd>
            </div>
          ))}
        </dl>
      );
    }
  }
  return <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">{displayValue(value)}</pre>;
}

function KnowledgeExcerpt({
  library,
  path,
  lineStart,
  lineEnd,
  text,
  truncated,
}: NonNullable<ReturnType<typeof knowledgeFetchDisplaySchema.safeParse>["data"]>["excerpt"]) {
  const { intl } = useZCodeIntl();
  return (
    <div className="min-w-0 space-y-1.5">
      <p className="wrap-anywhere font-mono text-ui-sm">
        {library} · {path} ·{" "}
        {intl.formatMessage({ id: "chat.toolCall.knowledge.lines" }, { lineStart, lineEnd })}
      </p>
      {text && <pre className="whitespace-pre-wrap wrap-anywhere font-sans">{text}</pre>}
      {truncated && <p>{intl.formatMessage({ id: "chat.toolCall.knowledge.truncated" })}</p>}
    </div>
  );
}

export function FallbackToolCallBlock(context: FallbackToolCallBlockProps) {
  const { intl, locale } = useZCodeIntl();
  const {
    toolCallNode,
    isRunning,
    statusLabel,
    errorText,
    childToolList,
    displayModel,
    workspacePath,
    theme,
    codePreviewSettings,
    onOpenCodeViewer,
    onOpenFileLink,
    onOpenBrowserUrl,
  } = context;
  const { toolCall } = toolCallNode;
  const kindLabel =
    toolCall.kind.length > 0
      ? toolCall.kind[0]!.toUpperCase() + toolCall.kind.slice(1)
      : toolCall.kind;
  const toolName = toolCall.toolName ?? toolCall.kind;
  const knowledgeOperation = ompKnowledgeOperation(toolName);
  const knowledgeKind = knowledgeOperation
    ? intl.formatMessage({ id: `chat.toolCall.knowledge.${knowledgeOperation}` })
    : undefined;
  const localizedKind =
    knowledgeKind ?? (locale === "zh-CN" ? chineseVibeLabels.get(toolName) : undefined);
  const hasPreview = displayModel.inlinePreview.type !== "none" || displayModel.planResult !== null;
  const failed = toolCall.status === "failed" || Boolean(errorText);
  const result = failed ? errorText || statusLabel : toolCall.output;
  const raw = toolCall.raw;
  const nativeDisplay =
    raw && typeof raw === "object" && "display" in raw ? raw.display : undefined;
  const searchResult =
    knowledgeOperation === "search" && !failed
      ? knowledgeSearchDisplaySchema.safeParse(nativeDisplay).data
      : undefined;
  const fetchResult =
    knowledgeOperation === "fetch" && !failed
      ? knowledgeFetchDisplaySchema.safeParse(nativeDisplay).data
      : undefined;
  const searchSummary = searchResult
    ? searchResult.matches.length > 0
      ? intl.formatMessage(
          { id: "chat.toolCall.knowledge.matches" },
          { count: searchResult.matches.length },
        )
      : intl.formatMessage({
          id:
            searchResult.status === "no_published_index"
              ? "chat.toolCall.knowledge.noPublishedIndex"
              : "chat.toolCall.knowledge.noMatches",
        })
    : undefined;
  const summaryStatus = [
    searchSummary ??
      (fetchResult
        ? intl.formatMessage(
            { id: "chat.toolCall.knowledge.readLines" },
            { lineStart: fetchResult.excerpt.lineStart, lineEnd: fetchResult.excerpt.lineEnd },
          )
        : statusLabel),
    searchResult?.hasNext ? intl.formatMessage({ id: "chat.toolCall.knowledge.next" }) : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  const completedSummary =
    toolCall.status === "completed" && knowledgeOperation && !searchResult && !fetchResult
      ? intl.formatMessage({ id: "chat.toolCall.knowledge.unrecorded" })
      : toolCall.status === "completed" && toolName === "vibe_spawn" && localizedKind
        ? "已分配"
        : summaryStatus;
  const vibeDisplay =
    localizedKind && !knowledgeKind && !failed
      ? vibeToolDisplaySchema.safeParse(nativeDisplay).data?.result
      : undefined;
  const vibeResult = vibeDisplay && formatVibeResult(vibeDisplay);
  const sentMessage = vibeDisplay?.op === "send" ? vibeDisplay.message : undefined;
  const handleLoadFullToolCallFields = context.onLoadFullToolCallFields;
  const renderContent = useCallback(
    () => (
      <>
        {childToolList ?? (
          <div
            data-fallback-details
            className="min-w-0 space-y-3 rounded-xl border border-border bg-surface/40 p-3"
          >
            {displayModel.showInput && toolCall.input !== undefined ? (
              <DetailSection
                label={intl.formatMessage({ id: "chat.toolCall.mcp.parameters" })}
                value={displayValue(toolCall.input)}
              >
                <ParameterValue value={toolCall.input} />
              </DetailSection>
            ) : null}
            {hasPreview && !failed ? (
              <ToolCallBody
                childToolList={null}
                displayModel={{
                  ...displayModel,
                  showInput: false,
                  showOutput: false,
                  showKind: false,
                }}
                toolCall={toolCall}
                workspacePath={workspacePath}
                theme={theme}
                codePreviewSettings={codePreviewSettings}
                onOpenCodeViewer={onOpenCodeViewer}
                onOpenFileLink={onOpenFileLink}
                onOpenBrowserUrl={onOpenBrowserUrl}
              />
            ) : (
              <DetailSection
                label={intl.formatMessage({
                  id: failed ? "chat.toolCall.fallback.error" : "chat.toolCall.result",
                })}
                value={
                  searchResult || fetchResult || result === undefined
                    ? undefined
                    : displayValue(result)
                }
              >
                {searchResult ? (
                  searchResult.matches.length ? (
                    <ul className="space-y-3">
                      {searchResult.matches.map((match, index) => (
                        <li key={index}>
                          <KnowledgeExcerpt {...match} />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>{searchSummary}</p>
                  )
                ) : fetchResult ? (
                  <div className="space-y-2">
                    <KnowledgeExcerpt {...fetchResult.excerpt} />
                    {fetchResult.hasPrevious && (
                      <p>{intl.formatMessage({ id: "chat.toolCall.knowledge.previous" })}</p>
                    )}
                    {fetchResult.hasNext && (
                      <p>{intl.formatMessage({ id: "chat.toolCall.knowledge.next" })}</p>
                    )}
                  </div>
                ) : vibeResult ? (
                  <ul className="space-y-1 wrap-anywhere text-ui-sm">
                    {vibeResult.map((line, index) => (
                      <li key={`${index}:${line}`}>{line}</li>
                    ))}
                  </ul>
                ) : null}
                {searchResult || fetchResult ? null : result !== undefined &&
                  (!vibeResult || toolName === "vibe_wait") ? (
                  <pre
                    className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${typeof result === "string" ? "font-sans" : "font-mono"}`}
                  >
                    {displayValue(result)}
                  </pre>
                ) : vibeResult ? null : (
                  <p className="text-foreground-subtlest">
                    {intl.formatMessage({
                      id:
                        isRunning || toolCall.status === "pending"
                          ? "chat.toolCall.fallback.waiting"
                          : knowledgeOperation
                            ? "chat.toolCall.knowledge.unrecorded"
                            : "chat.toolCall.fallback.noResult",
                    })}
                  </p>
                )}
              </DetailSection>
            )}
            {sentMessage && (
              <DetailSection
                label={intl.formatMessage({ id: "chat.toolCall.vibe.sentMessage" })}
                value={sentMessage}
              >
                <pre className="whitespace-pre-wrap wrap-anywhere font-sans">{sentMessage}</pre>
              </DetailSection>
            )}
          </div>
        )}
        <ToolSnapshotFieldNotice
          refs={toolCall.snapshotRefs ?? []}
          onLoadFullToolCallFields={
            handleLoadFullToolCallFields
              ? () => handleLoadFullToolCallFields(toolCall.toolId)
              : undefined
          }
        />
      </>
    ),
    [
      childToolList,
      codePreviewSettings,
      displayModel,
      handleLoadFullToolCallFields,
      hasPreview,
      failed,
      fetchResult,
      knowledgeOperation,
      result,
      searchResult,
      searchSummary,
      sentMessage,
      intl,
      isRunning,
      onOpenBrowserUrl,
      onOpenCodeViewer,
      onOpenFileLink,
      theme,
      toolCall,
      toolName,
      vibeResult,
      workspacePath,
    ],
  );

  return (
    <ToolLayout
      toolId={toolCall.toolId}
      icon={context.iconOverride ?? FALLBACK_TOOL_ICON}
      showIcon={context.showIcon !== false}
      canToggle={context.canToggle ?? true}
      forceOpen={context.forceOpen ?? false}
      kindLabel={
        context.summaryOnly ? null : (context.kindLabelOverride ?? localizedKind ?? kindLabel)
      }
      sourceLabel={context.sourceLabel}
      primaryText={
        context.summaryOnly
          ? (context.summaryTextOverride ?? null)
          : (toolCall.title ??
            (localizedKind ? null : intl.formatMessage({ id: "chat.toolCall.toolCall" })))
      }
      secondaryText={
        context.summaryOnly || toolCall.status === "failed" ? undefined : completedSummary
      }
      statusLabel={toolCall.status === "failed" ? statusLabel : undefined}
      statusTooltip={toolCall.status === "failed" ? errorText : undefined}
      showFailureStatus={toolCall.status === "failed"}
      isRunning={isRunning}
      title={
        context.summaryOnly && typeof context.summaryTextOverride === "string"
          ? context.summaryTextOverride
          : toolCall.title
      }
      renderContent={renderContent}
    />
  );
}
