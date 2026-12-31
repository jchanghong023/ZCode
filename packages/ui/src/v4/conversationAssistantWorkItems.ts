import { isSessionToolName } from "@/ToolCallBlocks/session/contract.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import * as workflowToolNames from "@/lib/workflowToolNames.js";
import { joinFilePath } from "@/lib/path.js";
import { readRawToolCallFileSummaries } from "@/ToolCallBlocks/fileSummaries.js";
import { resolveToolCallIdentity } from "@/lib/toolIdentity.js";
import type { ConversationRow, SubagentRow, ToolCallRow } from "@zcode/shared/zcode-protocol-v4";
import { isShellToolCallAwaitingCommand } from "@/lib/exploreToolCall.js";
import {
  isConversationReasoningRowVisible,
  type ConversationReasoningVisibility,
} from "@/v4/conversationRowContext.js";
import type { AssistantWorkRow } from "@/v4/conversationTurnRenderUnits.js";
import { readPublishedFileResult } from "@/v4/conversationTurnFlowItems.js";
import { toolCallRowToToolCallTreeNode } from "@/v4/toolCallRowAdapter.js";

export type ConversationAssistantWorkRenderItem =
  | { kind: "row"; key: string; row: AssistantWorkRow }
  | { kind: "waitGroup"; key: string; row: ToolCallRow; waits: readonly ToolCallRow[] }
  | {
      kind: "taskGroup";
      key: string;
      row: ToolCallRow;
      calls: readonly ToolCallRow[];
      children: TurnToolGroups["childrenByToolRowId"];
    }
  | { kind: "agentToolCall"; key: string; row: ToolCallRow; subagentRows: readonly SubagentRow[] };

const SUBAGENT_TOOL_NAMES: Readonly<Partial<Record<string, true>>> = {
  agent: true,
  task: true,
  subagent: true,
  vibe_spawn: true,
};
const isToolCallRow = (row: AssistantWorkRow): row is ToolCallRow => row.kind === "toolCall";
const isAgentToolCallRow = (row: AssistantWorkRow): row is ToolCallRow =>
  isToolCallRow(row) && SUBAGENT_TOOL_NAMES[row.toolName.toLowerCase()] === true;

function shouldDeferUnclassifiedShellToolCall(row: AssistantWorkRow): boolean {
  if (!isToolCallRow(row) || (row.status !== "inputStreaming" && row.status !== "running")) {
    return false;
  }
  const toolCallNode = toolCallRowToToolCallTreeNode(row);
  return isShellToolCallAwaitingCommand({
    kind: toolCallNode.toolCall.kind,
    input: toolCallNode.toolCall.input,
  });
}

export interface TurnToolGroups {
  waitsByTurn: ReadonlyMap<string, readonly ToolCallRow[]>;
  tasksByTurn: ReadonlyMap<string, readonly ToolCallRow[]>;
  childrenByToolRowId: ReadonlyMap<number, readonly SubagentRow[]>;
  claimedChildRowIds: ReadonlySet<number>;
}

function isGroupedWait(row: AssistantWorkRow): row is ToolCallRow {
  return (
    row.kind === "toolCall" &&
    row.toolName.toLowerCase() === "wait" &&
    (row.status === "success" || row.status === "running" || row.status === "inputStreaming")
  );
}

function canGroupTask(row: ToolCallRow, paired: boolean) {
  return (
    row.toolName.toLowerCase() === "task" &&
    row.status !== "pendingApproval" &&
    (paired || (row.status !== "error" && row.status !== "cancelled"))
  );
}

export function groupTurnTools(rows: readonly AssistantWorkRow[]): TurnToolGroups | null {
  if (
    !rows.some(
      (row) =>
        (row.kind === "subagent" && row.parentToolCallId) ||
        isGroupedWait(row) ||
        isAgentToolCallRow(row),
    )
  )
    return null;
  const tasksByTurn = new Map<string, ToolCallRow[]>();
  const waitsByTurn = new Map<string, ToolCallRow[]>();
  const toolsByTurnAndCall = new Map<string, ToolCallRow>();
  const childrenByToolRowId = new Map<number, SubagentRow[]>();
  const claimedChildRowIds = new Set<number>();
  for (const row of rows) {
    if (isAgentToolCallRow(row)) toolsByTurnAndCall.set(`${row.turnId}\0${row.toolCallId}`, row);
    // 等待会被文件操作、正文甚至工作段打断，按整轮归集而非只合并相邻两行。
    if (isGroupedWait(row)) {
      const waits = waitsByTurn.get(row.turnId);
      if (waits) waits.push(row);
      else waitsByTurn.set(row.turnId, [row]);
    }
  }
  for (const row of rows) {
    if (row.kind !== "subagent" || !row.parentToolCallId) continue;
    // 一个 Task 可以分配多个子代理；没有明示父调用的旧行单独显示。
    const host = toolsByTurnAndCall.get(`${row.turnId}\0${row.parentToolCallId}`);
    if (!host) continue;
    const children = childrenByToolRowId.get(host.rowId);
    if (children) children.push(row);
    else childrenByToolRowId.set(host.rowId, [row]);
    claimedChildRowIds.add(row.rowId);
  }
  for (const row of toolsByTurnAndCall.values()) {
    // 未分配到子代理的异常需要单独呈现；有回传时按子代理真实状态统计。
    if (!canGroupTask(row, childrenByToolRowId.has(row.rowId))) continue;
    const calls = tasksByTurn.get(row.turnId);
    if (calls) calls.push(row);
    else tasksByTurn.set(row.turnId, [row]);
  }
  return { childrenByToolRowId, claimedChildRowIds, waitsByTurn, tasksByTurn };
}

export function buildAssistantWorkRenderItems(
  rows: readonly AssistantWorkRow[],
  reasoningVisibility: ConversationReasoningVisibility & { messageStreamShowTodos?: boolean },
  groups = groupTurnTools(rows),
): ConversationAssistantWorkRenderItem[] {
  const visibleRows = rows.filter(
    (row) =>
      (row.kind !== "reasoning" ||
        ((row.state !== "streaming" || row.text.length > 0) &&
          isConversationReasoningRowVisible(row.rowId, reasoningVisibility))) &&
      (row.kind !== "toolCall" ||
        reasoningVisibility.messageStreamShowTodos === true ||
        resolveToolCallIdentity(toolCallRowToToolCallTreeNode(row).toolCall).family !== "todo") &&
      !shouldDeferUnclassifiedShellToolCall(row),
  );
  const items: ConversationAssistantWorkRenderItem[] = [];
  for (const row of visibleRows) {
    if (row.kind === "subagent" && groups?.claimedChildRowIds.has(row.rowId)) continue;
    if (isGroupedWait(row)) {
      const waits = groups?.waitsByTurn.get(row.turnId);
      if (waits && waits.length > 1) {
        if (row.rowId === waits.at(-1)!.rowId)
          items.push({ kind: "waitGroup", key: `wait:${waits[0]!.rowId}`, row, waits });
        continue;
      }
    }
    const subagentRows = isToolCallRow(row)
      ? groups?.childrenByToolRowId.get(row.rowId)
      : undefined;
    if (groups && isToolCallRow(row) && canGroupTask(row, Boolean(subagentRows))) {
      const calls = groups.tasksByTurn.get(row.turnId);
      if (calls && (calls.length > 1 || (subagentRows?.length ?? 0) > 1)) {
        if (row.rowId === calls.at(-1)!.rowId) {
          items.push({
            kind: "taskGroup",
            key: `task:${calls[0]!.rowId}`,
            row,
            calls,
            children: groups.childrenByToolRowId,
          });
        }
        continue;
      }
    }
    if (isToolCallRow(row) && subagentRows) {
      items.push({ kind: "agentToolCall", key: `agent:${row.rowId}`, row, subagentRows });
    } else {
      items.push({ kind: "row", key: `row:${row.rowId}`, row });
    }
  }
  return items;
}

export function getAssistantSummaryToolCategory(
  row: AssistantWorkRow,
): "explore" | "run" | "change" | "session" | null {
  if (row.kind !== "toolCall" || row.status === "pendingApproval" || readPublishedFileResult(row)) {
    return null;
  }
  const tool = toolCallRowToToolCallTreeNode(row).toolCall;
  // 复用专用 renderer 的名字判定，避免 snake_case workflow 被通用 list/search 归类吞掉。
  if (Object.values(workflowToolNames).some((matches) => matches(tool))) return null;
  // 会话工具保留独立类别以维持代表图标优先级，统计时按调用次数合入执行数量。
  if (isSessionToolName(tool.toolName ?? tool.kind)) return "session";
  const family = resolveToolCallIdentity(tool).family;
  if (["file-read", "search", "web-fetch", "explore"].includes(family)) return "explore";
  if (family === "shell" || family === "node-repl") return "run";
  // 写入目标只是意图；失败和取消保留独立工具行，不能进入已修改文件统计或列表。
  if (family === "file-write" && row.status === "success") return "change";
  return null;
}

/** 正文、Workflow、Subagent 与未归类工具是边界；不重新拼接真实工具关系。 */
export function groupConsecutiveAssistantSummaries(
  items: readonly ConversationAssistantWorkRenderItem[],
) {
  const groups: { key: string; items: ConversationAssistantWorkRenderItem[] }[] = [];
  let current: (typeof groups)[number] | undefined;
  for (const item of items) {
    const summary =
      item.kind === "row" &&
      (item.row.kind === "reasoning" || getAssistantSummaryToolCategory(item.row) !== null);
    if (!summary) {
      groups.push({ key: item.key, items: [item] });
      current = undefined;
      continue;
    }
    if (!current) {
      current = { key: item.key, items: [] };
      groups.push(current);
    }
    current.items.push(item);
  }
  return groups;
}

// 工具行不可变；过去只缓存路径，文件列表仍在每次渲染重建 diff。两处共用完整摘要缓存。
const fileSummariesByRow = new WeakMap<
  ToolCallRow,
  ReturnType<typeof readRawToolCallFileSummaries>
>();
function fileSummaries(row: ToolCallRow) {
  const cached = fileSummariesByRow.get(row);
  if (cached) return cached;
  const tool = toolCallRowToToolCallTreeNode(row).toolCall;
  const summaries = readRawToolCallFileSummaries(tool.raw, tool);
  fileSummariesByRow.set(row, summaries);
  return summaries;
}
function changedPaths(row: ToolCallRow): readonly string[] {
  // filePath 是目录展示字段；计数使用包含文件名的原始完整 path。
  return fileSummaries(row)
    .map((file) => file.path)
    .filter(Boolean);
}

// 路径别名曾被当作不同文件；计数和列表必须共用词法去重键，不依赖宿主文件系统。
function summaryFilePath(path: string, workspacePath?: string): string {
  const joined = (workspacePath ? joinFilePath(workspacePath, path) : path).replace(/\\/g, "/");
  const root = joined.startsWith("//")
    ? (joined.match(/^\/\/[^/]+\/[^/]+/)?.[0] ?? "//")
    : (joined.match(/^[A-Za-z]:\//)?.[0] ?? (joined.startsWith("/") ? "/" : ""));
  const parts: string[] = [];
  for (const part of joined.slice(root.length).split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
    else if (part !== ".." || !root) parts.push(part);
  }
  return root + (root && !root.endsWith("/") && parts.length ? "/" : "") + parts.join("/");
}

export function formatAssistantSummaryStatistics(
  items: readonly ConversationAssistantWorkRenderItem[],
  intl: IntlInstance,
  workspacePath?: string,
  completed = false,
): string {
  let explore = 0,
    run = 0,
    unresolved = 0;
  const files = new Set<string>();
  for (const item of items) {
    const category =
      item.kind === "agentToolCall" ? null : getAssistantSummaryToolCategory(item.row);
    if (category === "explore") explore++;
    // 统计工具调用，不统计返回的目标数；同一会话的多次操作也分别计数。
    if (category === "run" || category === "session") run++;
    if (category === "change" && item.row.kind === "toolCall") {
      const paths = changedPaths(item.row);
      if (!paths.length) unresolved++;
      for (const path of paths) files.add(summaryFilePath(path, workspacePath));
    }
  }
  const parts = (
    [
      ["explore", explore],
      ["run", run],
      ["change", files.size],
      ["unresolved", unresolved],
    ] as const
  )
    .filter(([, count]) => count > 0)
    .map(([category, count]) =>
      // 项目 intl 只替换占位符，不解析 ICU；复用 one/other 键，避免把模板原文显示给用户。
      intl.formatMessage(
        {
          id: `chat.summaryGroup.${category}.${completed ? "completed." : ""}${count === 1 ? "one" : "other"}`,
        },
        { count },
      ),
    );
  return (
    parts.join(intl.formatMessage({ id: "chat.summaryGroup.separator" })) ||
    intl.formatMessage({ id: "chat.summaryGroup.reasoning" })
  );
}

/** 整轮可见尾项决定可追加的组；不能把 history/正文的展示拆分当成独立生命周期。 */
export function getAssistantSummaryTailRowId(
  rows: readonly ConversationRow[],
  visibility: ConversationReasoningVisibility & { messageStreamShowTodos?: boolean },
  groups?: TurnToolGroups | null,
): number | undefined {
  if (rows.at(-1)?.kind === "userInput") return undefined;
  const workRows = rows.filter(
    (row): row is AssistantWorkRow => row.kind !== "turnHeader" && row.kind !== "userInput",
  );
  return buildAssistantWorkRenderItems(workRows, visibility, groups).at(-1)?.row.rowId;
}

/** 活动摘要与结构闭合分别派生，不能把暂时没有活动项误判为闭合。 */
export function getActiveAssistantSummaryItem(
  items: readonly ConversationAssistantWorkRenderItem[],
) {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    const row = item.row;
    if (
      row.kind === "reasoning"
        ? row.state === "streaming"
        : row.kind === "toolCall" && (row.status === "inputStreaming" || row.status === "running")
    )
      return item;
  }
  return undefined;
}

/** 只为统计选择代表图标，不改变工具顺序或活动摘要的图标。 */
export function getAssistantSummaryIconItem(items: readonly ConversationAssistantWorkRenderItem[]) {
  let selected: ConversationAssistantWorkRenderItem | undefined;
  let selectedPriority = Infinity;
  for (const item of items) {
    const category = getAssistantSummaryToolCategory(item.row);
    if (!category || item.row.kind !== "toolCall") continue;
    const tool = toolCallRowToToolCallTreeNode(item.row).toolCall;
    const priority =
      resolveToolCallIdentity(tool).family === "node-repl"
        ? 1
        : category === "change"
          ? 2
          : category === "run"
            ? 3
            : 4;
    if (priority < selectedPriority) {
      selected = item;
      selectedPriority = priority;
    }
  }
  return selected;
}

/** 仅 Change 的计数可展示文件；思考不计数，混合工具保留原统计。 */
export function getAssistantSummaryChangeFiles(
  items: readonly ConversationAssistantWorkRenderItem[],
  workspacePath?: string,
) {
  const files = new Map<string, ReturnType<typeof readRawToolCallFileSummaries>[number]>();
  let unresolved = 0;
  for (const item of items) {
    const category = getAssistantSummaryToolCategory(item.row);
    if (category && category !== "change") return undefined;
    if (category !== "change" || item.row.kind !== "toolCall") continue;
    const summaries = fileSummaries(item.row);
    if (!summaries.length) unresolved++;
    for (const file of summaries) {
      const path = summaryFilePath(file.path, workspacePath);
      if (!files.has(path)) files.set(path, { ...file, path });
    }
  }
  return files.size ? { files: [...files.values()], unresolved } : undefined;
}

export function getChatToolFileSummary(rows: readonly AssistantWorkRow[], workspacePath: string) {
  const files = new Map<
    string,
    {
      path: string;
      additions: number;
      deletions: number;
      writeCount: number;
      toolNames: string[];
      patches: [];
    }
  >();
  const previews = new Map<string, { patch: string; lineNumbersKnown: boolean }>();
  let showTotals = true;
  for (const row of rows) {
    if (
      row.kind !== "toolCall" ||
      row.status !== "success" ||
      (row.toolName !== "write" && row.toolName !== "edit")
    )
      continue;
    for (const file of fileSummaries(row)) {
      const path = summaryFilePath(file.path, workspacePath);
      // 没有完整的轮次快照时，展示每个文件最后一次工具操作的预览行数，不伪造净差异。
      if (!file.changeStat) showTotals = false;
      if (file.patch) {
        previews.set(path, {
          patch: file.patch,
          lineNumbersKnown: file.patchLineNumbersKnown !== false,
        });
      } else {
        previews.delete(path);
      }
      files.set(path, {
        path,
        additions: file.changeStat?.added ?? 0,
        deletions: file.changeStat?.removed ?? 0,
        writeCount: 1,
        toolNames: [row.toolName],
        patches: [],
      });
    }
  }
  const items = [...files.values()];
  if (!items.length) return;
  return {
    showTotals,
    previews,
    details: {
      files: items.length,
      additions: items.reduce((sum, item) => sum + item.additions, 0),
      deletions: items.reduce((sum, item) => sum + item.deletions, 0),
      items,
    },
  };
}
