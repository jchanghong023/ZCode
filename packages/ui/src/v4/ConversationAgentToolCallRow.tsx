import { useMemo } from "react";
import {
  type SubagentRow,
  type ToolCallRow,
  vibeToolDisplaySchema,
} from "@zcode/shared/zcode-protocol-v4";
import { TID_V4_ROW, TID_V4_SUBAGENT_OPEN_SIDE_PANE, testId } from "@zcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { ToolCallBlock } from "@/ToolCallBlocks.js";
import { getAssignedAgentWork } from "@/ToolCallBlocks/renderers/agentHelpers.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatConversationSubagentStatus } from "@/v4/ConversationAgentStrip.js";
import type { ConversationAssistantWorkRenderItem } from "@/v4/conversationAssistantWorkItems.js";
import type { ConversationRowRenderContext } from "@/v4/conversationRowContext.js";
import { toolCallRowToToolCallTreeNode } from "@/v4/toolCallRowAdapter.js";

export function ConversationSubagentSummary({
  row,
  name = row.agentId,
  task = row.taskText,
  context,
}: {
  row: SubagentRow;
  name?: string;
  task?: string;
  context?: ConversationRowRenderContext;
}) {
  const messages = useZCodeIntl();
  const title = name || row.subagentType;
  const status = formatConversationSubagentStatus(row.status, messages);
  const label = [
    title,
    title !== row.subagentType ? row.subagentType : undefined,
    status,
    row.actualModel,
  ]
    .filter(Boolean)
    .join(" · ");
  const childSessionId = row.childSessionId;
  const parentSessionId = context?.sessionId;
  const openChild = context?.onOpenSubagentSession;
  return (
    <div className="wrap-anywhere text-ui-sm text-foreground-subtle">
      {childSessionId && parentSessionId && openChild ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="h-auto min-h-5 whitespace-normal px-0 text-left pointer-coarse:min-h-12"
          title={messages.intl.formatMessage({ id: "chat.toolCall.agent.openInSidePane" })}
          data-testid={testId(TID_V4_SUBAGENT_OPEN_SIDE_PANE, childSessionId)}
          onClick={() =>
            openChild({
              rootSessionId: context?.rootSessionId ?? parentSessionId,
              parentSessionId,
              childSessionId,
              subagentType: row.subagentType,
              title,
            })
          }
        >
          {label}
        </Button>
      ) : (
        <div>{label}</div>
      )}
      {task && (
        <p className="max-h-40 overflow-auto whitespace-pre-wrap">
          {messages.intl.formatMessage({ id: "chat.toolCall.agent.prompt" })}: {task}
        </p>
      )}
      {row.summaryText && (
        <p className="max-h-40 overflow-auto whitespace-pre-wrap">
          {messages.intl.formatMessage({ id: "chat.toolCall.result" })}: {row.summaryText}
        </p>
      )}
    </div>
  );
}

function vibeSpawnedName(row: ToolCallRow): string | undefined {
  const result = vibeToolDisplaySchema.safeParse(row.output?.display ?? row.display).data?.result;
  return result?.op === "spawn" ? result.id : undefined;
}

export function ConversationAgentToolCallRow({
  item,
  context,
}: {
  item: Extract<ConversationAssistantWorkRenderItem, { kind: "agentToolCall" }>;
  context: ConversationRowRenderContext;
}) {
  const toolCallNode = useMemo(() => toolCallRowToToolCallTreeNode(item.row), [item.row]);
  const isVibeSpawn = item.row.toolName.toLowerCase() === "vibe_spawn";
  const onlyChild = item.subagentRows.length === 1 ? item.subagentRows[0] : undefined;
  const vibeName =
    isVibeSpawn && onlyChild && !onlyChild.agentId ? vibeSpawnedName(item.row) : undefined;

  // Agent 工具行和普通工具行同属工作流，不能在配对壳上额外加 px-4，
  // 否则会和未配对 toolCall 行产生左右缩进差异。
  return (
    <div
      data-row-id={item.row.rowId}
      data-conversation-selectable="true"
      data-testid={testId(TID_V4_ROW, String(item.row.rowId))}
    >
      <ToolCallBlock
        toolCallNode={toolCallNode}
        workspacePath={context.workspacePath}
        theme={context.theme}
        codePreviewSettings={context.codePreviewSettings}
        showTodoToolCalls={context.messageStreamShowTodos === true}
        onOpenCodeViewer={context.onOpenCodeViewer}
        onOpenFileLink={context.onOpenFileLink}
        onOpenBrowserUrl={context.onOpenBrowserUrl}
        onOpenAutomationsMain={context.onOpenAutomationsMain}
        authoritativeAgentType={onlyChild?.subagentType}
      />
      {/* 父行只报告分配调用。每个子代理保有自己的状态和下钻入口。 */}
      {item.subagentRows.map((child) => (
        <div key={child.rowId} className="ml-2 border-l border-border pl-3.5">
          <ConversationSubagentSummary
            row={child}
            name={child.agentId ?? vibeName}
            task={child.taskText ?? getAssignedAgentWork(toolCallNode.toolCall.input, child.agentId)}
            context={context}
          />
        </div>
      ))}
    </div>
  );
}
