// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { onTestFinished } from "vitest";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import type { IPlatformService } from "../../../packages/shared/src/index.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "../../../packages/ui/src/lib/codePreviewSettings.js";
import type { ConversationRowRenderContext } from "../../../packages/ui/src/v4/conversationRowContext.js";
import type { Theme } from "../../../packages/ui/src/useTheme.js";
import type {
  ToolCallRow,
  WorkflowRunState,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { WorkflowRunCardSummary } from "../../../packages/ui/src/ToolCallBlocks/fileSummaryTypes.js";
import type { WorkflowCausalityGraphData } from "../../../packages/ui/src/components/workflow-graph/types.js";
import type { V4ConversationContextValue } from "../../../packages/ui/src/v4/V4ConversationContext.js";
import { SessionDataLayer } from "../../../packages/ui/src/v4/sessionDataLayer.js";
import { FakeTransport } from "../ui-session/fakeTransport.js";

function unexpectedPlatformAction(): never {
  throw new Error("状态视图不应执行平台操作");
}

const testPlatform: IPlatformService = {
  saveFile: unexpectedPlatformAction,
  downloadPublishedFile: unexpectedPlatformAction,
  writeClipboardText: unexpectedPlatformAction,
  changeInterfaceZoom: unexpectedPlatformAction,
  openExternal: unexpectedPlatformAction,
  reportTelemetryEvent: unexpectedPlatformAction,
  reportArmsCustomEvent: unexpectedPlatformAction,
};

/** 包上产品中文 Intl 与 Tooltip：状态组件的每一句文案都从这里出来。 */
export function wrap(node: ReactNode): ReactNode {
  return (
    <PlatformProvider platform={testPlatform}>
      <ZCodeIntlProvider>
        <TooltipProvider>{node}</TooltipProvider>
      </ZCodeIntlProvider>
    </PlatformProvider>
  );
}

export function click(element: Element | null | undefined): HTMLElement {
  if (!element) throw new Error("点击目标不存在");
  act(() => {
    (element as HTMLElement).click();
  });
  return element as HTMLElement;
}

export function buttonByLabel(root: ParentNode, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
  );
  if (!found) throw new Error(`按钮不存在: ${label}`);
  return found;
}

export const LIGHT_THEME: Theme = "light";

export function conversationHost(send?: V4ConversationContextValue["sendCommand"]) {
  const transport = new FakeTransport();
  const layer = new SessionDataLayer({ transport: transport.asTransport() });
  onTestFinished(() => layer.dispose());
  const unsupportedCommand = async (): Promise<never> => {
    throw new Error("只读会话不应提交命令");
  };
  const unsupportedAttachment = async (): Promise<never> => {
    throw new Error("该会话视图不应访问附件");
  };
  transport.sendCommandImpl = send ?? unsupportedCommand;
  const context: V4ConversationContextValue = {
    layer,
    sendCommand: transport.sendCommand.bind(transport),
    attachmentPut: unsupportedAttachment,
    attachmentRead: unsupportedAttachment,
    attachmentReadRange: unsupportedAttachment,
  };
  return { context, commands: transport.sentCommands };
}

export function makeContext(
  over: Partial<ConversationRowRenderContext> = {},
): ConversationRowRenderContext {
  return {
    workspacePath: "F:/ws",
    theme: LIGHT_THEME,
    codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
    sessionId: "session-1",
    ...over,
  };
}

export function makeRun(over: Partial<WorkflowRunState> = {}): WorkflowRunState {
  return {
    runId: "run-1",
    toolCallId: "tool-1",
    status: "running",
    usage: { spentTokens: 1200, nodesUsed: 2 },
    actors: [
      {
        siteId: "lane-plan",
        ordinal: 1,
        name: "研究员",
        sessionId: "sess-plan",
        status: "completed",
        phaseName: "Plan",
      },
      {
        siteId: "lane-build",
        ordinal: 1,
        name: "工程师",
        sessionId: "sess-build",
        status: "running",
        phaseName: "Build",
      },
    ],
    nodes: [
      {
        siteId: "s-plan",
        ordinal: 1,
        kind: "ask",
        phase: "settled",
        outcome: "ok",
        actorSiteId: "lane-plan",
        actorOrdinal: 1,
        phaseName: "Plan",
      },
      {
        siteId: "s-build",
        ordinal: 1,
        kind: "ask",
        phase: "executing",
        actorSiteId: "lane-build",
        actorOrdinal: 1,
        phaseName: "Build",
      },
    ],
    phases: [
      { name: "Plan", rounds: 1 },
      { name: "Build", rounds: 1 },
    ],
    currentPhase: "Build",
    lastEventSequence: 7,
    ...over,
  };
}

export function makeSummary(
  run: WorkflowRunState,
  over: Partial<WorkflowRunCardSummary> = {},
): WorkflowRunCardSummary {
  return {
    runId: run.runId,
    toolCallId: run.toolCallId,
    status: run.status,
    ...(run.stopReason === undefined ? {} : { stopReason: run.stopReason }),
    ...(run.resumable === true ? { resumable: true as const } : {}),
    nodesSettled: 1,
    nodesTotal: 2,
    agents: run.actors.length,
    run,
    ...over,
  };
}

/** 两阶段一链：Plan（研究员）→ Build（工程师）。 */
export function makeGraph(
  over: Partial<WorkflowCausalityGraphData> = {},
): WorkflowCausalityGraphData {
  return {
    steps: [
      { id: "s-plan", kind: "ask", label: "调研", lane: "lane-plan", phase: "plan" },
      { id: "s-build", kind: "ask", label: "开发", lane: "lane-build", phase: "build" },
    ],
    lanes: [
      { id: "lane-plan", name: "研究员" },
      { id: "lane-build", name: "工程师" },
    ],
    participants: [
      { id: "p-plan", phase: "plan", lane: "lane-plan", steps: ["s-plan"] },
      { id: "p-build", phase: "build", lane: "lane-build", steps: ["s-build"] },
    ],
    handoffs: [{ from: "p-plan", to: "p-build" }],
    phases: [
      { id: "plan", name: "Plan" },
      { id: "build", name: "Build" },
    ],
    phaseEdges: [{ from: "plan", to: "build" }],
    exits: ["build"],
    ...over,
  };
}

let rowSeq = 0;
export function makeToolRow(toolName: string, status: ToolCallRow["status"]): ToolCallRow {
  rowSeq += 1;
  return {
    kind: "toolCall",
    rowId: rowSeq,
    turnId: `turn-${rowSeq}`,
    createdAt: 1,
    createdAtSeq: rowSeq,
    toolCallId: `tc-${rowSeq}`,
    toolName,
    status,
    inputText: "",
  };
}
