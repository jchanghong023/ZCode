import type { WorkflowRunState } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { WorkflowCausalityGraphData } from "../../../packages/ui/src/components/workflow-graph/types.js";
import type {
  TimelinePill,
  TimelineStation,
  WorkflowTimelineModel,
} from "../../../packages/ui/src/components/workflow-timeline/timeline-model.js";

export type Graph = WorkflowCausalityGraphData;
export type GraphStep = Graph["steps"][number];
export type GraphPhase = NonNullable<Graph["phases"]>[number];
export type GraphParticipant = Graph["participants"][number];
export type Run = WorkflowRunState;
export type RunNode = Run["nodes"][number];
export type RunActor = Run["actors"][number];

export function makeStep(id: string, over: Partial<GraphStep> = {}): GraphStep {
  return { id, kind: "ask", label: id, lane: `lane-${id}`, ...over };
}

export function makePhase(id: string, over: Partial<GraphPhase> = {}): GraphPhase {
  return { id, name: id, ...over };
}

export function makeParticipant(
  id: string,
  phase: string,
  lane: string,
  steps: string[],
  over: Partial<GraphParticipant> = {},
): GraphParticipant {
  return { id, phase, lane, steps, ...over };
}

export function makeGraph(over: Partial<Graph> = {}): Graph {
  return { steps: [], lanes: [], participants: [], handoffs: [], phases: [], ...over };
}

export function makeRun(over: Partial<Run> = {}): Run {
  return {
    runId: "run-1",
    status: "running",
    usage: { spentTokens: 0, nodesUsed: 0 },
    actors: [],
    nodes: [],
    lastEventSequence: 0,
    ...over,
  };
}

export function makeNode(siteId: string, ordinal: number, over: Partial<RunNode> = {}): RunNode {
  return { siteId, ordinal, phase: "executing", ...over };
}

export function makeActor(siteId: string, ordinal: number, over: Partial<RunActor> = {}): RunActor {
  return { siteId, ordinal, status: "running", ...over };
}

export function makePill(over: Partial<TimelinePill> = {}): TimelinePill {
  return {
    key: over.key ?? "pill-1",
    lane: { id: "lane-1", laneClass: "agent" },
    laneClass: "agent",
    status: undefined,
    stepIds: [],
    ...over,
  };
}

export function makeStation(over: Partial<TimelineStation> = {}): TimelineStation {
  const id = over.id ?? "station-1";
  return {
    id,
    naming: { id, name: id },
    pills: [],
    status: undefined,
    visited: false,
    rounds: 0,
    onLoop: false,
    track: 0,
    ...over,
  };
}

export function makeModel(over: Partial<WorkflowTimelineModel> = {}): WorkflowTimelineModel {
  return {
    stations: [],
    rails: [],
    arcs: [],
    bands: [],
    runningIndex: undefined,
    live: false,
    ...over,
  };
}

/** 确定性假 formatter：id 原样，值按 `key=value` 拼接，让断言能看见传了什么。 */
export function fakeFormatMessage(
  descriptor: { id: string },
  values?: Record<string, string | number>,
): string {
  if (values === undefined) return descriptor.id;
  const body = Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join(",");
  return `${descriptor.id}#${body}`;
}

export const HOLE_1 = "hole#00000001";
export const HOLE_2 = "hole#00000002";
export const HOLE_3 = "hole#00000003";
