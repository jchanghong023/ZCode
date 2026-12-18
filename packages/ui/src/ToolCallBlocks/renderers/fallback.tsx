import {
  knowledgeFetchDisplaySchema,
  knowledgeSearchDisplaySchema,
  ompKnowledgeOperation,
  vibeToolDisplaySchema,
} from "@zcode/shared/zcode-protocol-v4";
import { WrenchIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { z } from "zod";
import { ToolCallBody } from "@/ToolCallBlocks/ToolCallBody.js";
import { ToolSnapshotFieldNotice } from "@/ToolCallBlocks/ToolSnapshotFieldNotice.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ToolLayout } from "@/ToolCallBlocks/ToolLayout.js";
import type { ToolCallBlockRenderContext } from "@/ToolCallBlocks/shared.js";
import { ToolDetailSection as DetailSection } from "@/ToolCallBlocks/session/contract.js";
import { isPlainRecord, readStringField } from "@/ToolCallBlocks/fileSummaryTypes.js";
import {
  readToolRecordResult,
  readToolRecordSummary,
  toolRecordInputText,
  toolRecordText,
  ToolRecordTextSection,
  ToolRecordTruncation,
} from "./toolRecord.js";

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

function formatVibeResult(
  result: z.infer<typeof vibeToolDisplaySchema>["result"],
  chinese: boolean,
) {
  const state = (status: keyof typeof vibeWorkerStateText) =>
    chinese ? vibeWorkerStateText[status] : status;
  const worker = (id: string) => `${chinese ? "子代理：" : "Agent: "}${id}`;
  switch (result.op) {
    case "spawn":
    case "send":
      return [worker(result.id)];
    case "wait":
      return [
        ...(result.timedOut ? [chinese ? "等待超时" : "Wait timed out"] : []),
        ...result.settled.map(({ id, status }) => `${id} · ${state(status)}`),
        ...result.stillRunning.map((id) => `${id} · ${state("running")}`),
        ...(!result.settled.length && !result.stillRunning.length
          ? [chinese ? "没有待等待的子代理" : "No agents to wait for"]
          : []),
      ];
    case "list":
      return result.workers.length
        ? result.workers.map(
            ({ id, state: status, queued }) =>
              `${id} · ${state(status)}${queued ? (chinese ? ` · 排队 ${queued} 条` : ` · ${queued} queued`) : ""}`,
          )
        : [chinese ? "当前没有可用的子代理" : "No agents available"];
    case "kill":
      return [
        worker(result.id),
        result.cancelledTurn
          ? chinese
            ? "已取消进行中的轮次"
            : "Current turn cancelled"
          : chinese
            ? "已关闭子代理会话"
            : "Agent session closed",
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
  const toolName = toolCall.toolName ?? toolCall.kind;
  const normalizedName = toolName.toLowerCase();
  const kindLabel =
    normalizedName === "openspec"
      ? "OpenSpec"
      : toolName.charAt(0).toUpperCase() + toolName.slice(1);
  const isEval = normalizedName === "eval";
  const isWait = normalizedName === "wait";
  const isVibe = chineseVibeLabels.has(normalizedName);
  const chinese = locale === "zh-CN";
  const knowledgeOperation = ompKnowledgeOperation(toolName);
  const knowledgeKind = knowledgeOperation
    ? intl.formatMessage({ id: `chat.toolCall.knowledge.${knowledgeOperation}` })
    : undefined;
  const localizedKind =
    knowledgeKind ??
    (isWait ? intl.formatMessage({ id: "chat.toolCall.wait.label" }) : undefined) ??
    (chinese ? chineseVibeLabels.get(normalizedName) : undefined);
  const failed = toolCall.status === "failed";
  // 原生 Eval/Wait/Vibe/OpenSpec 的结果可能恰好形似计划或代码片段，不能代替真实输出。
  const hasPreview =
    !failed &&
    !isEval &&
    !isWait &&
    !isVibe &&
    normalizedName !== "openspec" &&
    (displayModel.inlinePreview.type !== "none" || displayModel.planResult !== null);
  const inputRecord = isPlainRecord(toolCall.input) ? toolCall.input : undefined;
  const code = isEval && inputRecord ? readStringField(inputRecord, ["code"]) : undefined;
  const result = readToolRecordResult(context, toolRecordText(toolCall.output));
  const nativeDisplay = isPlainRecord(toolCall.raw) ? toolCall.raw.display : undefined;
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
  const vibeDisplay =
    isVibe && !failed ? vibeToolDisplaySchema.safeParse(nativeDisplay).data?.result : undefined;
  const vibeResult = vibeDisplay && formatVibeResult(vibeDisplay, chinese);
  const sentMessage = vibeDisplay?.op === "send" ? vibeDisplay.message : undefined;
  const parameters = displayModel.showInput
    ? toolRecordInputText(
        code && inputRecord
          ? Object.fromEntries(Object.entries(inputRecord).filter(([key]) => key !== "code"))
          : toolCall.input,
      )
    : undefined;
  const resultText =
    result.text &&
    (!failed || result.text.trim() !== errorText?.trim()) &&
    (!vibeResult || normalizedName === "vibe_wait")
      ? result.text
      : undefined;
  const summaryStatus =
    searchSummary ??
    (fetchResult
      ? intl.formatMessage(
          { id: "chat.toolCall.knowledge.readLines" },
          { lineStart: fetchResult.excerpt.lineStart, lineEnd: fetchResult.excerpt.lineEnd },
        )
      : undefined) ??
    (vibeDisplay?.op === "spawn" ? (chinese ? "已分配" : "Assigned") : undefined) ??
    (result.backgrounded
      ? intl.formatMessage({ id: "chat.toolCall.status.background" })
      : !hasPreview && !vibeResult && result.emptyLabel
        ? intl.formatMessage({
            id:
              knowledgeOperation && result.text === undefined
                ? "chat.toolCall.knowledge.unrecorded"
                : result.emptyLabel,
          })
        : isWait && isRunning
          ? intl.formatMessage({ id: "chat.toolCall.fallback.waiting" })
          : statusLabel);
  const completedSummary = searchResult?.hasNext
    ? `${summaryStatus} · ${intl.formatMessage({ id: "chat.toolCall.knowledge.next" })}`
    : summaryStatus;
  const primaryText = toolCall.title ?? readToolRecordSummary(toolName, toolCall.input);
  const hasDetails = Boolean(
    childToolList ||
    code ||
    parameters ||
    hasPreview ||
    searchResult ||
    fetchResult ||
    vibeResult ||
    resultText ||
    result.truncated,
  );
  const hasDisclosure =
    hasDetails || Boolean(toolCall.snapshotRefs?.length && context.onLoadFullToolCallFields);
  const renderContent = () => {
    return (
      <>
        {childToolList ??
          (hasDetails && (
            <div
              data-fallback-details
              className="min-w-0 space-y-3 rounded-xl border border-border bg-surface/40 p-3"
            >
              {code && (
                <ToolRecordTextSection
                  label={intl.formatMessage({ id: "chat.toolCall.eval.code" })}
                  text={code}
                  code
                />
              )}
              {parameters && (
                <DetailSection
                  label={intl.formatMessage({ id: "chat.toolCall.mcp.parameters" })}
                  value={parameters}
                >
                  {code ? (
                    <pre className="whitespace-pre-wrap wrap-anywhere">{parameters}</pre>
                  ) : (
                    <ParameterValue value={toolCall.input} />
                  )}
                </DetailSection>
              )}
              {hasPreview ? (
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
              ) : searchResult || fetchResult || vibeResult || resultText ? (
                <DetailSection
                  label={intl.formatMessage({ id: "chat.toolCall.result" })}
                  value={searchResult || fetchResult ? undefined : resultText}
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
                  {!searchResult && !fetchResult && resultText && (
                    <pre className="whitespace-pre-wrap wrap-anywhere font-sans">{resultText}</pre>
                  )}
                </DetailSection>
              ) : null}
              {result.truncated && <ToolRecordTruncation />}
              {sentMessage && (
                <DetailSection
                  label={intl.formatMessage({ id: "chat.toolCall.vibe.sentMessage" })}
                  value={sentMessage}
                >
                  <pre className="whitespace-pre-wrap wrap-anywhere font-sans">{sentMessage}</pre>
                </DetailSection>
              )}
            </div>
          ))}
        <ToolSnapshotFieldNotice
          refs={toolCall.snapshotRefs ?? []}
          onLoadFullToolCallFields={
            context.onLoadFullToolCallFields
              ? () => context.onLoadFullToolCallFields?.(toolCall.toolId)
              : undefined
          }
        />
      </>
    );
  };

  return (
    <ToolLayout
      toolId={toolCall.toolId}
      icon={context.iconOverride ?? FALLBACK_TOOL_ICON}
      showIcon={context.showIcon !== false}
      canToggle={hasDisclosure && (context.canToggle ?? true)}
      forceOpen={hasDisclosure && (context.forceOpen ?? false)}
      kindLabel={
        context.summaryOnly ? null : (context.kindLabelOverride ?? localizedKind ?? kindLabel)
      }
      sourceLabel={context.sourceLabel}
      primaryText={
        context.summaryOnly ? (context.summaryTextOverride ?? null) : primaryText ? (
          <span className="min-w-0 truncate">{primaryText}</span>
        ) : null
      }
      secondaryText={
        context.summaryOnly || toolCall.status === "failed" ? undefined : (
          <span className="shrink-0">{completedSummary}</span>
        )
      }
      statusLabel={toolCall.status === "failed" ? statusLabel : undefined}
      statusTooltip={toolCall.status === "failed" ? errorText : undefined}
      showFailureStatus={toolCall.status === "failed"}
      isRunning={isRunning}
      title={
        context.summaryOnly && typeof context.summaryTextOverride === "string"
          ? context.summaryTextOverride
          : primaryText
      }
      renderContent={renderContent}
    />
  );
}
