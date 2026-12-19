import { act, type ReactNode } from "react";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import type { IPlatformService } from "../../../packages/shared/src/index.js";
import type { WorkflowCausalityGraphData } from "../../../packages/ui/src/components/workflow-graph/types.js";
import type {
  TimelinePill,
  TimelineStation,
  WorkflowTimelineModel,
} from "../../../packages/ui/src/components/workflow-timeline/timeline-model.js";
import type { WorkflowRunState } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { WorkflowRunCardSummary } from "../../../packages/ui/src/ToolCallBlocks/fileSummaryTypes.js";

/** 工作流视图统一用产品中文文案；需要平台操作的场景再注入平台服务。 */
export function intl(node: ReactNode, platform?: IPlatformService): ReactNode {
  const body = <TooltipProvider>{node}</TooltipProvider>;
  return (
    <ZCodeIntlProvider>
      {platform ? <PlatformProvider platform={platform}>{body}</PlatformProvider> : body}
    </ZCodeIntlProvider>
  );
}

export function click(element: Element | null | undefined): void {
  if (!element) throw new Error("点击目标不存在");
  act(() => {
    (element as HTMLElement).click();
  });
}

export function keyDown(element: Element, key: string): void {
  act(() => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

export function typeInto(input: HTMLInputElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

export function blur(element: Element): void {
  act(() => {
    element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    (element as HTMLElement).blur();
  });
}

let pillSeq = 0;
export function makePill(over: Partial<TimelinePill> = {}): TimelinePill {
  pillSeq += 1;
  return {
    key: `pill-${pillSeq}`,
    lane: { id: `lane-${pillSeq}`, laneClass: "agent", name: `代理${pillSeq}` },
    laneClass: "agent",
    status: "pending",
    stepIds: [`s-${pillSeq}`],
    ...over,
  };
}

let stationSeq = 0;
export function makeStation(over: Partial<TimelineStation> = {}): TimelineStation {
  stationSeq += 1;
  return {
    id: `phase-${stationSeq}`,
    naming: { id: `phase-${stationSeq}`, name: `阶段${stationSeq}` },
    pills: [],
    status: "pending",
    visited: false,
    rounds: 0,
    onLoop: false,
    track: 0,
    ...over,
  };
}

export function makeModel(
  stations: TimelineStation[],
  over: Partial<WorkflowTimelineModel> = {},
): WorkflowTimelineModel {
  return {
    stations,
    rails: stations.slice(1).map((_, i) => ({ from: i, to: i + 1, ink: "faint" as const })),
    arcs: [],
    bands: [],
    runningIndex: stations.findIndex((s) => s.status === "running"),
    live: true,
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
