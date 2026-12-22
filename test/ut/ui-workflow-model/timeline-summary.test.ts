// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import {
  timelineCounts,
  workflowCardDetail,
  workflowHeaderDetail,
  workflowPhasesDetail,
} from "../../../packages/ui/src/components/workflow-timeline/timeline-summary.js";
import type { TimelinePill } from "../../../packages/ui/src/components/workflow-timeline/timeline-model.js";
import {
  HOLE_1,
  fakeFormatMessage,
  makeActor,
  makeGraph,
  makeModel,
  makePill,
  makeRun,
  makeStation,
  makeStep,
} from "./fixtures.js";

const agentPill = (laneId: string): TimelinePill =>
  makePill({ lane: { id: laneId, laneClass: "agent" }, laneClass: "agent" });
const workspacePill = (): TimelinePill =>
  makePill({ laneClass: "workspace", lane: { id: "workspace", laneClass: "workspace" } });

describe("timelineCounts", () => {
  it("子代理按 agent 车道去重计数，workspace 不算；阶段数是站数，步数取自图", () => {
    const model = makeModel({
      stations: [
        makeStation({ id: "a", pills: [agentPill("l1"), agentPill("l1"), agentPill("l2")] }),
        makeStation({ id: "b", pills: [agentPill("l2"), workspacePill()] }),
        makeStation({ id: "c" }),
      ],
    });
    const graph = makeGraph({ steps: [makeStep("s1"), makeStep("s2")] });
    expect(timelineCounts(model, graph)).toEqual({ agents: 2, phases: 3, steps: 2 });
    expect(timelineCounts(model, undefined)).toEqual({ agents: 2, phases: 3, steps: 0 });
  });

  it("草稿模型用扫描器直接给出的代理数，盖过车道计数", () => {
    const model = makeModel({
      draft: { agents: 7 },
      stations: [makeStation({ pills: [agentPill("l1")] })],
    });
    expect(timelineCounts(model, undefined).agents).toBe(7);
    // 草稿代理数为 0 时也不回退到车道数。
    expect(
      timelineCounts(makeModel({ draft: { agents: 0 }, stations: model.stations }), undefined)
        .agents,
    ).toBe(0);
  });
});

describe("workflowPhasesDetail", () => {
  const fmt = fakeFormatMessage;

  it("没有留白时只说阶段数；单复数用不同 key", () => {
    const one = makeModel({ stations: [makeStation()] });
    expect(workflowPhasesDetail(fmt, one, undefined)).toBe(
      "chat.toolCall.workflow.card.phase#count=1",
    );
    const two = makeModel({ stations: [makeStation(), makeStation({ id: "b" })] });
    expect(workflowPhasesDetail(fmt, two, undefined)).toBe(
      "chat.toolCall.workflow.card.phases#count=2",
    );
    const zero = makeModel();
    expect(workflowPhasesDetail(fmt, zero, undefined)).toBe(
      "chat.toolCall.workflow.card.phases#count=0",
    );
  });

  it("开着/等着的留白不算阶段、单独计数；已补全的留白站仍算阶段", () => {
    const model = makeModel({
      stations: [
        makeStation({ id: "a" }),
        makeStation({ id: HOLE_1, hole: { siteId: HOLE_1, state: "open" } }),
        makeStation({ id: "b", hole: { siteId: "hole#00000002", state: "filled" } }),
        makeStation({ id: "c", hole: { siteId: "hole#00000003", state: "waiting" } }),
      ],
    });
    // 4 站 − 2 处未补全留白 = 2 个阶段（filled 的 b 算阶段）。
    expect(workflowPhasesDetail(fmt, model, undefined)).toBe(
      "chat.toolCall.workflow.card.phases#count=2 · chat.toolCall.workflow.card.holes#count=2",
    );
  });

  it("只有一处留白时用单数 key", () => {
    const model = makeModel({
      stations: [
        makeStation({ id: "a" }),
        makeStation({ id: HOLE_1, hole: { siteId: HOLE_1, state: "waiting" } }),
      ],
    });
    expect(workflowPhasesDetail(fmt, model, undefined)).toBe(
      "chat.toolCall.workflow.card.phase#count=1 · chat.toolCall.workflow.card.hole#count=1",
    );
  });
});

describe("workflowHeaderDetail", () => {
  const fmt = fakeFormatMessage;
  const modelWithLanes = (lanes: string[]) =>
    makeModel({ stations: [makeStation({ pills: lanes.map(agentPill) })] });

  it("静态（无 run）：阶段数 · 子代理总数", () => {
    expect(workflowHeaderDetail(fmt, modelWithLanes(["l1", "l2"]), undefined, undefined)).toBe(
      "chat.toolCall.workflow.card.phase#count=1 · chat.toolCall.workflow.card.agents#count=2",
    );
  });

  it("跑着时（running/pending）子代理那段数工作中（status=running 的 actor）", () => {
    const run = makeRun({
      status: "running",
      actors: [
        makeActor("a", 1, { status: "running" }),
        makeActor("a", 2, { status: "waiting" }),
        makeActor("a", 3, { status: "completed" }),
      ],
    });
    const detail = workflowHeaderDetail(
      fmt,
      modelWithLanes(["l1", "l2", "l3", "l4"]),
      undefined,
      run,
    );
    expect(detail).toContain("chat.toolCall.workflow.card.agentWorking#count=1");
    expect(detail).not.toContain("agents#count=3");

    const pending = makeRun({ status: "pending", actors: [] });
    expect(workflowHeaderDetail(fmt, modelWithLanes(["l1"]), undefined, pending)).toContain(
      "chat.toolCall.workflow.card.agentsWorking#count=0",
    );
  });

  it("结束后数总数：投影 actor 数与时间线车道数取大", () => {
    const done = makeRun({
      status: "completed",
      actors: [makeActor("a", 1), makeActor("a", 2), makeActor("a", 3)],
    });
    expect(workflowHeaderDetail(fmt, modelWithLanes(["l1"]), undefined, done)).toContain(
      "chat.toolCall.workflow.card.agents#count=3",
    );
    expect(
      workflowHeaderDetail(fmt, modelWithLanes(["l1", "l2", "l3", "l4"]), undefined, done),
    ).toContain("chat.toolCall.workflow.card.agents#count=4");
    const errored = makeRun({ status: "errored", actors: [] });
    expect(workflowHeaderDetail(fmt, modelWithLanes(["l1"]), undefined, errored)).toContain(
      "chat.toolCall.workflow.card.agent#count=1",
    );
  });

  it("草稿模型的子代理数参与总数（取大规则照样适用）", () => {
    const draft = makeModel({ draft: { agents: 9 }, stations: [makeStation()] });
    expect(workflowHeaderDetail(fmt, draft, undefined, makeRun({ status: "stopped" }))).toContain(
      "chat.toolCall.workflow.card.agents#count=9",
    );
  });

  it("子代理模型名只在给了时追加为最后一段", () => {
    const without = workflowHeaderDetail(fmt, modelWithLanes([]), undefined, undefined);
    expect(without.endsWith("count=0")).toBe(true);
    const withName = workflowHeaderDetail(
      fmt,
      modelWithLanes([]),
      undefined,
      undefined,
      "Prov/model",
    );
    expect(withName).toBe(`${without} · Prov/model`);
  });
});

describe("workflowCardDetail", () => {
  const fmt = fakeFormatMessage;

  it("建不出模型时整块缺席", () => {
    expect(workflowCardDetail(fmt, undefined, undefined, undefined)).toBeUndefined();
  });

  it("run 没有指定子代理模型时：只有 detail，没有 title 键", () => {
    const model = makeModel({ stations: [makeStation()] });
    const card = workflowCardDetail(fmt, model, undefined, makeRun({ status: "completed" }))!;
    expect(card.detail).toBe(
      "chat.toolCall.workflow.card.phase#count=1 · chat.toolCall.workflow.card.agents#count=0",
    );
    expect("title" in card).toBe(false);
  });

  it("run 指定了模型：名字拼进 detail，规范串只进 title", () => {
    const model = makeModel({ stations: [makeStation()] });
    const run = makeRun({ status: "completed", subagentModel: "prov/model$high" });
    const card = workflowCardDetail(fmt, model, undefined, run, (id) =>
      id === "prov" ? "Prov" : undefined,
    )!;
    expect(card.detail.endsWith(" · Prov/model")).toBe(true);
    expect(card.detail).not.toContain("prov/model$high");
    expect(card.title).toContain("prov/model$high");
    expect(card.title).toContain("Prov/model");
  });

  it("没给 providerName 时模型名是裸 modelId（provider id 不上画面）", () => {
    const model = makeModel({ stations: [makeStation()] });
    const run = makeRun({ status: "completed", subagentModel: "prov/model" });
    const card = workflowCardDetail(fmt, model, undefined, run)!;
    expect(card.detail.endsWith(" · model")).toBe(true);
    expect(card.detail).not.toContain("prov/");
  });
});
