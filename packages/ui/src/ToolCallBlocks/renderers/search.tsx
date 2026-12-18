import { SearchIcon } from "lucide-react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ToolSnapshotFieldNotice } from "@/ToolCallBlocks/ToolSnapshotFieldNotice.js";
import { ToolLayout } from "../ToolLayout.js";
import type { ToolCallBlockRenderContext } from "../shared.js";
import {
  readToolRecordResult,
  toolRecordInputText,
  toolRecordText,
  ToolRecordTextSection,
  ToolRecordTruncation,
} from "./toolRecord.js";

const SEARCH_TOOL_ICON = <SearchIcon className="size-4 shrink-0 text-foreground-subtle" />;

type IntlLike = {
  formatMessage: (descriptor: { id: string }, values?: Record<string, string>) => string;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function getSearchPrimaryText(intl: IntlLike, input: unknown): string {
  if (typeof input === "string") {
    const trimmed = input.trim();
    return trimmed.length > 0
      ? intl.formatMessage({ id: "chat.toolCall.search.findWithQuery" }, { query: trimmed })
      : intl.formatMessage({ id: "chat.toolCall.search.find" });
  }

  if (!isPlainRecord(input)) {
    return intl.formatMessage({ id: "chat.toolCall.search.find" });
  }

  const parsedCmd = input.parsed_cmd;
  if (Array.isArray(parsedCmd)) {
    for (const item of parsedCmd) {
      if (!isPlainRecord(item) || typeof item.type !== "string") {
        continue;
      }

      if (item.type === "list_files") {
        const cwd =
          typeof input.cwd === "string" && input.cwd.trim().length > 0
            ? input.cwd.trim().replace(/\/+$/, "")
            : undefined;
        return cwd
          ? intl.formatMessage({ id: "chat.toolCall.search.listIn" }, { cwd })
          : intl.formatMessage({ id: "chat.toolCall.search.list" });
      }

      if (item.type === "search" || item.type === "grep" || item.type === "glob") {
        const candidate =
          typeof item.pattern === "string"
            ? item.pattern.trim()
            : typeof item.query === "string"
              ? item.query.trim()
              : typeof item.path === "string"
                ? item.path.trim()
                : "";
        return candidate.length > 0
          ? intl.formatMessage({ id: "chat.toolCall.search.findWithQuery" }, { query: candidate })
          : intl.formatMessage({ id: "chat.toolCall.search.find" });
      }
    }
  }

  for (const key of [
    "search_query",
    "searchQuery",
    "query",
    "pattern",
    "pat",
    "path",
    // WebFetch 同时带 url 和 prompt 时，权限/工具摘要展示 prompt 会遮住真正需要用户确认的目标地址。
    "url",
    "prompt",
    "target",
    "name",
  ] as const) {
    const candidate = input[key];
    if (typeof candidate !== "string") {
      continue;
    }

    const trimmed = candidate.trim();
    if (trimmed.length > 0) {
      return intl.formatMessage({ id: "chat.toolCall.search.findWithQuery" }, { query: trimmed });
    }
  }

  return intl.formatMessage({ id: "chat.toolCall.search.find" });
}

export function SearchToolCallBlock(context: ToolCallBlockRenderContext) {
  const { intl } = useZCodeIntl();
  return (
    <SearchToolCallLayout
      {...context}
      searchPrimaryText={getSearchPrimaryText(intl, context.toolCallNode.toolCall.input)}
    />
  );
}

export function ToolSearchToolCallBlock(context: ToolCallBlockRenderContext) {
  const { intl } = useZCodeIntl();
  const { input } = context.toolCallNode.toolCall;
  const query = isPlainRecord(input) && typeof input.query === "string" ? input.query.trim() : "";
  const selection = /^select:(.+)$/i.exec(query);
  const label = selection
    ? selection[1]!
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean)
        .join(", ")
    : query;
  const searchPrimaryText = label
    ? intl.formatMessage({ id: "chat.toolCall.search.toolsWithQuery" }, { query: label })
    : intl.formatMessage({ id: "chat.toolCall.search.tools" });
  return (
    <SearchToolCallLayout
      {...context}
      searchPrimaryText={searchPrimaryText}
      kindLabelOverride=""
      titleOverride="ToolSearch"
      hideSnapshotNotice
    />
  );
}

function SearchToolCallLayout(
  context: ToolCallBlockRenderContext & {
    searchPrimaryText: string;
    titleOverride?: string;
    hideSnapshotNotice?: boolean;
  },
) {
  const { intl } = useZCodeIntl();
  const { toolCallNode, isRunning, statusLabel, errorText } = context;
  const { toolCall } = toolCallNode;
  const { searchPrimaryText } = context;
  const failed = toolCall.status === "failed";
  const result = readToolRecordResult(context, toolRecordText(toolCall.output));
  const output =
    result.text && (!failed || result.text.trim() !== errorText?.trim()) ? result.text : undefined;
  const parameters = toolRecordInputText(toolCall.input);
  const hasDetails = Boolean(output || parameters || result.truncated);
  const emptyStatus = result.emptyLabel && intl.formatMessage({ id: result.emptyLabel });

  return (
    <>
      <ToolLayout
        toolId={toolCall.toolId}
        icon={SEARCH_TOOL_ICON}
        showIcon={context.showIcon !== false}
        canToggle={hasDetails && (context.canToggle ?? true)}
        forceOpen={hasDetails && (context.forceOpen ?? false)}
        kindLabel={
          context.kindLabelOverride ??
          intl.formatMessage({
            id: isRunning ? "chat.toolCall.search.searching" : "chat.toolCall.search.searched",
          })
        }
        sourceLabel={context.sourceLabel}
        // search 的主文本直接拼成一句完整摘要，不再拆 secondaryText；
        // 这样能避免 title 干扰，也更适合列表/目录查询这类操作。
        primaryText={<span className="truncate">{searchPrimaryText}</span>}
        statusLabel={emptyStatus ?? statusLabel}
        showStatusLabel={
          Boolean(emptyStatus) || toolCall.status === "stopped" || toolCall.status === "pending"
        }
        statusTooltip={failed ? errorText : undefined}
        showFailureStatus={failed}
        isRunning={isRunning}
        title={context.titleOverride ?? toolCall.title ?? searchPrimaryText}
        renderContent={() => (
          <div className="min-w-0 space-y-3">
            {parameters && (
              <ToolRecordTextSection
                label={intl.formatMessage({ id: "chat.toolCall.mcp.parameters" })}
                text={parameters}
                code
              />
            )}
            {output && (
              <ToolRecordTextSection
                label={intl.formatMessage({ id: "chat.toolCall.result" })}
                text={output}
              />
            )}
            {result.truncated && <ToolRecordTruncation />}
          </div>
        )}
      />
      {!context.hideSnapshotNotice && (
        <ToolSnapshotFieldNotice
          refs={toolCall.snapshotRefs ?? []}
          onLoadFullToolCallFields={
            context.onLoadFullToolCallFields
              ? () => context.onLoadFullToolCallFields?.(toolCall.toolId)
              : undefined
          }
        />
      )}
    </>
  );
}
