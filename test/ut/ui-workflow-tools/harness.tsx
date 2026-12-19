// @vitest-environment jsdom
import { act, type ComponentType, type ReactNode } from "react";
import type { IPlatformService } from "@zcode/shared";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import type {
  ToolCallBlockRenderContext,
  WorkflowRunCardSummary,
} from "../../../packages/ui/src/ToolCallBlocks/fileSummaryTypes.js";
import type { TaskChatToolCall } from "../../../packages/ui/src/lib/taskChatMessageTypes.js";
import { buildToolDisplayModel } from "../../../packages/ui/src/lib/toolDisplay.js";
import type {
  ToolCallCreateWorkflowDisplay,
  ToolCallCreateWorkflowCausalityGraph,
  ToolCallEvalWorkflowSnippetDisplay,
  ToolCallGetWorkflowRunDisplay,
  ToolCallListWorkflowRunsDisplay,
  WorkflowRunState,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { render } from "../support/render.js";

// jsdom 没有 ResizeObserver：CodeViewer 的高亮渲染（@pierre/diffs）需要它，
// 缺席会在异步高亮完成后把整块代码渲染掀掉（与 ui-controls/code-viewer.test 同一 stub）。
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

export interface PlatformStub {
  service: IPlatformService;
  clipboard: string[];
}

export function makePlatform(): PlatformStub {
  const clipboard: string[] = [];
  const service: IPlatformService = {
    async saveFile() {
      throw new Error("Unexpected file save");
    },
    async downloadPublishedFile() {
      throw new Error("Unexpected file download");
    },
    async writeClipboardText(value) {
      clipboard.push(value);
    },
    changeInterfaceZoom() {
      throw new Error("Unexpected zoom");
    },
    openExternal() {
      throw new Error("Unexpected external link");
    },
    reportTelemetryEvent: async () => undefined,
    reportArmsCustomEvent: async () => undefined,
  };
  return { service, clipboard };
}

/** 产品唯一的中文 Intl + 平台服务 + Tooltip：工具卡渲染所需的全部宿主环境。 */
export function wrap(node: ReactNode, platform?: IPlatformService): ReactNode {
  return (
    <ZCodeIntlProvider>
      <PlatformProvider platform={platform ?? makePlatform().service}>
        <TooltipProvider>{node}</TooltipProvider>
      </PlatformProvider>
    </ZCodeIntlProvider>
  );
}

export function renderWrapped(node: ReactNode, platform?: IPlatformService) {
  return render(wrap(node, platform));
}

let toolSeq = 0;
export function makeToolCall(patch: Partial<TaskChatToolCall> = {}): TaskChatToolCall {
  toolSeq += 1;
  return {
    toolId: `wf-tool-${toolSeq}`,
    kind: "workflow",
    status: "completed",
    input: undefined,
    ...patch,
  };
}

type ContextPatch = Partial<
  Omit<ToolCallBlockRenderContext, "toolCallNode" | "workspacePath" | "displayModel">
>;

export function makeContext(
  toolCall: TaskChatToolCall,
  patch: ContextPatch = {},
): ToolCallBlockRenderContext {
  const workspacePath = "F:/work";
  const displayModel = buildToolDisplayModel(toolCall, workspacePath);
  return {
    nestedToolRenderer: () => {
      throw new Error("Unexpected nested tool");
    },
    toolCallNode: { toolCall, childToolCalls: [] },
    workspacePath,
    displayModel,
    viewerSource: displayModel.viewerSource,
    rawFileSummaries: [],
    isRunning: false,
    statusLabel: "",
    childToolList: null,
    theme: "light",
    ...patch,
  };
}

/** 直接渲染一个 renderer 组件（与生产 ToolCallBlocks 的 JSX 展开同一路）。 */
export function renderRenderer(
  Renderer: ComponentType<ToolCallBlockRenderContext>,
  toolCallPatch: Partial<TaskChatToolCall>,
  contextPatch: ContextPatch = {},
  platform?: IPlatformService,
) {
  const toolCall = makeToolCall(toolCallPatch);
  const context = makeContext(toolCall, contextPatch);
  const result = renderWrapped(<Renderer {...context} />, platform);
  return { ...result, toolCall, context };
}

// ---- display 载荷构造（全部走 shared schema 的真实形状） ----

export function createDisplay(
  patch: Partial<ToolCallCreateWorkflowDisplay> = {},
): ToolCallCreateWorkflowDisplay {
  return {
    kind: "create_workflow",
    ok: true,
    errorCount: 0,
    diagnostics: [],
    ...patch,
  };
}

export function rawWithDisplay(display: unknown): Record<string, unknown> {
  return { display };
}

export function makeGraph(
  patch: Partial<ToolCallCreateWorkflowCausalityGraph> = {},
): ToolCallCreateWorkflowCausalityGraph {
  return {
    steps: [
      { id: "s-plan", kind: "ask", label: "调研资料", lane: "main", line: 3 },
      { id: "s-build", kind: "ask", label: "撰写报告", lane: "main", line: 5 },
    ],
    lanes: [{ id: "main", name: "执行者" }],
    participants: [{ id: "p-1", phase: "unphased", lane: "main", steps: ["s-plan", "s-build"] }],
    handoffs: [{ from: "s-plan", to: "s-build" }],
    ...patch,
  };
}

export function makeRunState(over: Partial<WorkflowRunState> = {}): WorkflowRunState {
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

export function getRunDisplay(
  patch: Partial<ToolCallGetWorkflowRunDisplay> = {},
): ToolCallGetWorkflowRunDisplay {
  return {
    kind: "get_workflow_run",
    runId: "run-1",
    label: "周报流水线",
    status: "running",
    usage: {
      spentTokens: 1200,
      nodesObserved: 7,
      nodesRunning: 2,
      nodesCompleted: 4,
      nodesFailed: 1,
    },
    actors: [],
    logTail: [],
    ...patch,
  };
}

type RunListRow = ToolCallListWorkflowRunsDisplay["runs"][number];

export function listRunRow(patch: Partial<RunListRow> = {}): RunListRow {
  return {
    runId: "run-9",
    label: "夜跑任务",
    labelSource: "name",
    status: "running",
    ownedByThisSession: false,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    spentTokens: 800,
    ...patch,
  };
}

export function evalDisplay(
  patch: Partial<ToolCallEvalWorkflowSnippetDisplay> = {},
): ToolCallEvalWorkflowSnippetDisplay {
  return {
    kind: "eval_workflow_snippet",
    ok: true,
    diagnostics: [],
    logs: [],
    response: 'The snippet completed in 42ms.\nReturn value:\n{"answer":42}',
    durationMs: 42,
    ...patch,
  };
}

// ---- DOM 操作与查询 ----

/** 点 ToolLayout 摘要行的展开/收起开关（aria-label 由产品文案给出）。 */
export function clickRowToggle(container: HTMLElement): void {
  const toggle =
    container.querySelector('[aria-label="展开工具详情"]') ??
    container.querySelector('[aria-label="收起工具详情"]');
  if (!toggle) throw new Error("展开开关不存在");
  click(toggle);
}

export function click(element: Element): void {
  act(() => {
    (element as HTMLElement).click();
  });
}

export function keyDown(element: Element, key: string): void {
  act(() => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

export function text(container: HTMLElement): string {
  return container.textContent ?? "";
}

export function byTestId(container: HTMLElement, id: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

export function buttonByText(container: HTMLElement, needle: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    (b.textContent ?? "").includes(needle),
  );
  if (!found) {
    throw new Error(
      `按钮不存在: ${needle}（现有: ${[...container.querySelectorAll("button")]
        .map((b) => b.textContent)
        .join("|")}）`,
    );
  }
  return found;
}
