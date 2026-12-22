import { expect, it } from "bun:test";
import { workflowRunOverlay } from "../../../packages/ui/src/components/workflow-graph/run-status.js";
import { buildWorkflowTimeline } from "../../../packages/ui/src/components/workflow-timeline/timeline-model.js";
import {
  makeActor,
  makeGraph,
  makeNode,
  makeParticipant,
  makePhase,
  makeRun,
  makeStep,
} from "../ui-workflow-model/fixtures.js";

it("共享车道在两个阶段重入时，节点的阶段优先生效，未行动实例才按出生阶段归位", () => {
  const lane = "reviewers";
  const graph = makeGraph({
    phases: [makePhase("plan"), makePhase("review")],
    steps: [
      makeStep("plan-copy", { lane, source: "shared-ask", phase: "plan" }),
      makeStep("review-copy", { lane, source: "shared-ask", phase: "review" }),
    ],
    participants: [
      makeParticipant("planning", "plan", lane, ["plan-copy"], { many: true }),
      makeParticipant("reviewer", "review", lane, ["review-copy"], { member: { index: 0, of: 2 } }),
      makeParticipant("review-reserve", "review", lane, ["review-copy"], {
        member: { index: 1, of: 2 },
      }),
    ],
  });
  const reviewing = (siteId: string, ordinal: number, actorOrdinal: number) =>
    makeNode(siteId, ordinal, { actorSiteId: lane, actorOrdinal, phaseName: "review" });
  const run = makeRun({
    actors: [
      makeActor(lane, 7, { phaseName: "plan", sessionId: "real-review-session" }),
      makeActor(lane, 3, { phaseName: "plan", sessionId: "waiting-plan-session" }),
    ],
    nodes: [
      { ...reviewing("shared-ask", 1, 7), phase: "settled", outcome: "ok" },
      { ...reviewing("shared-ask", 2, 7), phase: "settled", outcome: "cancelled" },
      reviewing("not-in-this-graph", 1, 3),
    ],
    pendingQuestions: [{ qid: "choose", question: "发布吗？", actorSiteId: lane, actorOrdinal: 7 }],
  });
  const model = buildWorkflowTimeline(graph, run);
  expect(model.stations.map(({ status, visited }) => [status, visited])).toEqual([
    ["pending", false],
    ["failed", true],
  ]);
  const [plan, review] = model.stations;
  expect(
    plan!.pills.map(({ key, status, instance, asking }) => [
      key,
      status,
      instance?.sessionId,
      asking,
    ]),
  ).toEqual([["planning@3", "pending", "waiting-plan-session", undefined]]);
  expect(
    review!.pills.map(({ key, status, instance, asking }) => [
      key,
      status,
      instance?.sessionId,
      asking,
    ]),
  ).toEqual([
    ["reviewer", "failed", "real-review-session", true],
    ["review-reserve", "pending", undefined, undefined],
  ]);
});

it("已知阶段词汇时，无戳旧节点留在未分组站，不把命名站或候选车道误报为失败", () => {
  const graph = makeGraph({
    phases: [{ id: "unphased" }, makePhase("report")],
    steps: [
      makeStep("early", { lane: "author", source: "ask", phase: "unphased" }),
      makeStep("author-copy", { lane: "author", source: "ask", phase: "report" }),
      makeStep("editor-copy", { lane: "editor", source: "ask", phase: "report" }),
      makeStep("unsplit", { lane: "fallback-lane" }),
    ],
  });
  const nodes = [
    makeNode("ask", 1, { phase: "settled", outcome: "failed" }),
    makeNode("ask", 2, { phase: "waiting", phaseName: "report", actorSiteId: "editor" }),
    makeNode("unsplit", 1, { phase: "settled", outcome: "ok", actorSiteId: "actual-lane" }),
    makeNode("omitted-site", 1),
  ];
  expect(workflowRunOverlay(makeRun({ nodes }), graph)).toEqual({
    statuses: { early: "failed", "editor-copy": "pending", unsplit: "done" },
    animatedEdges: false,
  });
  const retry = makeNode("ask", 3, { phase: "dispatched", actorSiteId: "author" });
  expect(workflowRunOverlay(makeRun({ nodes: [...nodes, retry] }), graph)).toEqual({
    statuses: { early: "running", "editor-copy": "pending", unsplit: "done" },
    animatedEdges: true,
  });
});

it("跨站阶段流从传输中到已传过，只要上游还开着，下游结算一批也不熄灯", () => {
  const graph = makeGraph({
    phases: [makePhase("produce"), makePhase("side"), makePhase("consume")],
    steps: [makeStep("send", { phase: "produce" }), makeStep("receive", { phase: "consume" })],
    phaseStreams: [{ from: "produce", to: "consume" }],
  });
  const received = makeNode("receive", 1, { phase: "settled", outcome: "ok" });
  const active = buildWorkflowTimeline(graph, makeRun({ nodes: [makeNode("send", 1), received] }));
  expect(active.stations.map(({ status }) => status)).toEqual(["running", "pending", "running"]);
  expect(active.runningIndex).toBe(2);
  expect(active.arcs).toEqual([
    expect.objectContaining({ from: 0, to: 2, stream: true, ink: "march" }),
  ]);
  expect(active.stations.every(({ onLoop }) => !onLoop)).toBe(true);

  const done = buildWorkflowTimeline(
    graph,
    makeRun({
      status: "completed",
      nodes: [makeNode("send", 1, { phase: "settled", outcome: "ok" }), received],
    }),
  );
  expect(done.stations.map(({ status }) => status)).toEqual(["done", "pending", "done"]);
  expect(done.runningIndex).toBeUndefined();
  expect(done.arcs).toEqual([
    expect.objectContaining({ from: 0, to: 2, stream: true, ink: "strong" }),
  ]);
});

it("没有汇合点的并行带，退出墨只反映各轨末站是否实际到达", () => {
  const graph = makeGraph({
    phases: [
      makePhase("start"),
      makePhase("report", { alongside: ["missing", "optional"] }),
      makePhase("optional"),
    ],
    phaseEdges: [{ from: "start", to: "report" }],
    steps: [makeStep("write", { phase: "report" }), makeStep("extra", { phase: "optional" })],
  });
  const model = buildWorkflowTimeline(
    graph,
    makeRun({
      status: "completed",
      phases: [{ name: "start", rounds: 1 }],
      nodes: [makeNode("write", 1, { phase: "settled", outcome: "ok" })],
    }),
  );
  expect(model.bands).toEqual([
    {
      from: 1,
      to: 2,
      pred: 0,
      tracks: [
        { stations: [1], entry: "strong", exit: "strong" },
        { stations: [2], entry: "faint", exit: "faint" },
      ],
    },
  ]);
  expect(model.stations.map(({ status }) => status)).toEqual(["done", "done", "pending"]);
});
