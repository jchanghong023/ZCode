// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import { buildWorkflowTimeline } from "../../../packages/ui/src/components/workflow-timeline/timeline-model.js";
import {
  HOLE_1,
  makeActor,
  makeGraph,
  makeNode,
  makeParticipant,
  makePhase,
  makeRun,
  makeStep,
  type Graph,
} from "./fixtures.js";

/** 一条直链：a→b→c，各一站一个参与者。 */
function chainGraph(over: Partial<Graph> = {}): Graph {
  return makeGraph({
    phases: [makePhase("a"), makePhase("b"), makePhase("c")],
    steps: [
      makeStep("sa", { phase: "a", lane: "agent-a" }),
      makeStep("sb", { phase: "b", lane: "agent-b" }),
      makeStep("sc", { phase: "c", lane: "agent-c" }),
    ],
    lanes: [
      { id: "agent-a", name: "甲" },
      { id: "agent-b", name: "乙" },
      { id: "agent-c", name: "丙" },
    ],
    participants: [
      makeParticipant("pa", "a", "agent-a", ["sa"]),
      makeParticipant("pb", "b", "agent-b", ["sb"]),
      makeParticipant("pc", "c", "agent-c", ["sc"]),
    ],
    phaseEdges: [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
    ],
    ...over,
  });
}

describe("buildWorkflowTimeline：静态图", () => {
  it("直链：站、相邻淡墨轨、药丸无状态无实例", () => {
    const model = buildWorkflowTimeline(chainGraph(), undefined);
    expect(model.live).toBe(false);
    expect(model.stations.map((s) => s.id)).toEqual(["a", "b", "c"]);
    expect(model.stations.map((s) => s.naming.name)).toEqual(["a", "b", "c"]);
    expect(model.rails).toEqual([
      { from: 0, ink: "faint", to: 1 },
      { from: 1, ink: "faint", to: 2 },
    ]);
    expect(model.arcs).toEqual([]);
    expect(model.bands).toEqual([]);
    expect(model.runningIndex).toBeUndefined();
    expect(model.fills).toEqual([]);
    expect(model.stations.every((s) => s.status === undefined && !s.visited)).toBe(true);
    const pill = model.stations[0]!.pills[0]!;
    expect(pill.key).toBe("pa");
    expect(pill.lane).toMatchObject({ id: "agent-a", name: "甲", laneClass: "agent" });
    expect(pill.status).toBeUndefined();
    expect(pill.instance).toBeUndefined();
    expect(pill.slot).toBeUndefined();
    expect(pill.avatarIndex).toBe(0);
    expect(model.stations[1]!.pills[0]!.avatarIndex).toBe(1);
  });

  it("回边成弧且两端上环；重复边、自环、指向未列出阶段的边被略过", () => {
    const graph = chainGraph({
      phaseEdges: [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
        { from: "c", to: "a", back: true },
        { from: "a", to: "b" },
        { from: "b", to: "b" },
        { from: "a", to: "ghost" },
        { from: "ghost", to: "a" },
      ],
    });
    const model = buildWorkflowTimeline(graph, undefined);
    expect(model.arcs).toEqual([{ air: 0, from: 2, ink: "faint", lane: 0, to: 0 }]);
    expect(model.stations.map((s) => s.onLoop)).toEqual([true, false, true]);
  });

  it("长边成弧、上环只标两端；弧按跨度从短到长分道", () => {
    const graph = makeGraph({
      phases: [makePhase("a"), makePhase("b"), makePhase("c"), makePhase("d")],
      steps: [],
      participants: [],
      lanes: [],
      phaseEdges: [
        { from: "a", to: "d" },
        { from: "d", to: "b" },
      ],
    });
    const model = buildWorkflowTimeline(graph, undefined);
    // 短弧 d→b 先落 0 道；与它相交的长弧 a→d 在 1 道。
    expect(model.arcs).toEqual([
      { air: 0, from: 3, ink: "faint", lane: 0, to: 1 },
      { air: 0, from: 0, ink: "faint", lane: 1, to: 3 },
    ]);
    expect(model.stations.map((s) => s.onLoop)).toEqual([false, true, false, true]);
  });

  it("没有阶段词汇表时合成隐式单站，参与者与步都归进去", () => {
    const graph = makeGraph({
      phases: undefined,
      phaseEdges: undefined,
      steps: [makeStep("s1", { lane: "agent-a" })],
      lanes: [{ id: "agent-a", name: "甲" }],
      participants: [makeParticipant("p1", "unphased", "agent-a", ["s1"])],
    });
    const model = buildWorkflowTimeline(graph, undefined);
    expect(model.stations).toHaveLength(1);
    expect(model.stations[0]).toMatchObject({ id: "workflow" });
    expect(model.stations[0]!.naming).toEqual({ id: "workflow" });
    expect(model.stations[0]!.pills.map((p) => p.key)).toEqual(["p1"]);
  });

  it("空图：隐式站存在但没有药丸与轨道", () => {
    const model = buildWorkflowTimeline(makeGraph({ phases: undefined }), undefined);
    expect(model.stations.map((s) => s.id)).toEqual(["workflow"]);
    expect(model.stations[0]!.pills).toEqual([]);
    expect(model.rails).toEqual([]);
  });

  it("main 车道参与者不画药丸；unknown 车道是 unresolved 且没有头像序号", () => {
    const graph = chainGraph({
      phases: [makePhase("a")],
      steps: [
        makeStep("sm", { phase: "a", lane: "main" }),
        makeStep("su", { phase: "a", lane: "unknown" }),
        makeStep("sa", { phase: "a", lane: "agent-a" }),
      ],
      participants: [
        makeParticipant("pm", "a", "main", ["sm"]),
        makeParticipant("pu", "a", "unknown", ["su"]),
        makeParticipant("pa", "a", "agent-a", ["sa"]),
      ],
      phaseEdges: [],
    });
    const model = buildWorkflowTimeline(graph, undefined);
    const pills = model.stations[0]!.pills;
    expect(pills.map((p) => p.key)).toEqual(["pu", "pa"]);
    expect(pills[0]).toMatchObject({ laneClass: "unresolved" });
    expect("avatarIndex" in pills[0]!).toBe(false);
    expect(pills[1]!.avatarIndex).toBe(0);
  });
});

describe("buildWorkflowTimeline：行进墨与状态", () => {
  it("run 中：节点事实决定灯；轨道从已访问站到运行站亮 march；runningIndex 取最右", () => {
    const run = makeRun({
      status: "running",
      currentPhase: "b",
      actors: [makeActor("agent-a", 1, { name: "Runner", sessionId: "sess-1", status: "running" })],
      nodes: [
        makeNode("sa", 1, {
          phase: "executing",
          actorSiteId: "agent-a",
          actorOrdinal: 1,
        }),
      ],
      phases: [{ name: "b", rounds: 1 }],
      pendingQuestions: [
        { qid: "q1", actorSiteId: "agent-a", actorOrdinal: 1, question: "选哪个？" },
      ],
    });
    const model = buildWorkflowTimeline(chainGraph(), run);
    expect(model.live).toBe(true);
    expect(model.stations.map((s) => s.status)).toEqual(["running", "running", "pending"]);
    expect(model.runningIndex).toBe(1);
    // a→b 是进入运行站 b 的轨道、且 a 已访问 → march；b→c 的另一端没访问 → faint。
    expect(model.rails).toEqual([
      { from: 0, ink: "march", to: 1 },
      { from: 1, ink: "faint", to: 2 },
    ]);
    const pillA = model.stations[0]!.pills[0]!;
    expect(pillA.status).toBe("running");
    expect(pillA.runtimeName).toBe("Runner");
    expect(pillA.instance).toEqual({ siteId: "agent-a", ordinal: 1, sessionId: "sess-1" });
    expect(pillA.slot).toEqual({ siteId: "agent-a", ordinal: 1 });
    expect(pillA.asking).toBe(true);
    // b 的参与者折叠不到任何节点 → run 在场时药丸是 pending 不是缺席。
    expect(model.stations[1]!.pills[0]!.status).toBe("pending");
    // a 的 fraction：观察到 1 个 executing 节点，未结算。
    expect(model.stations[0]!.fraction).toEqual({ observed: 1, settled: 0 });
    expect(model.stations[0]!.visited).toBe(true);
    expect(model.stations[1]!.visited).toBe(true); // 进入记录
    expect(model.stations[2]!.fraction).toBeUndefined();
  });

  it("多个运行站时 runningIndex 取最右；没有运行时缺席", () => {
    const run = makeRun({
      nodes: [makeNode("sa", 1, { phase: "executing" }), makeNode("sc", 1, { phase: "executing" })],
    });
    const model = buildWorkflowTimeline(chainGraph(), run);
    expect(model.stations.map((s) => s.status)).toEqual(["running", "pending", "running"]);
    expect(model.runningIndex).toBe(2);
    const idle = buildWorkflowTimeline(chainGraph(), makeRun({ status: "completed" }));
    expect(idle.runningIndex).toBeUndefined();
  });

  it("再入回边行进：目标站 rounds≥2 且源站已访问时回边 march", () => {
    const graph = chainGraph({
      phaseEdges: [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
        { from: "c", to: "a" },
      ],
    });
    const run = makeRun({
      nodes: [makeNode("sa", 2, { phase: "executing" })],
      phases: [{ name: "c", rounds: 1 }],
    });
    const model = buildWorkflowTimeline(graph, run);
    const arc = model.arcs.find((a) => a.from === 2 && a.to === 0)!;
    expect(arc.ink).toBe("march");
  });

  it("弧落入运行站时行进（没有轨道段时退到弧）：弧 march", () => {
    const graph = chainGraph({
      phaseEdges: [
        { from: "a", to: "c" },
        { from: "a", to: "b" },
      ],
    });
    const run = makeRun({
      currentPhase: "c",
      phases: [{ name: "a", rounds: 1 }],
    });
    const model = buildWorkflowTimeline(graph, run);
    const arc = model.arcs.find((a) => a.from === 0 && a.to === 2)!;
    expect(arc.ink).toBe("march");
    // a 进入过、是第一个站：activated 后状态 done（非当前无节点进入过）。
    expect(model.stations[0]!.status).toBe("done");
    expect(model.stations[2]!.status).toBe("running");
  });

  it("128 字阶段名：currentPhase 按前缀关联到截断的 display 名", () => {
    const long = "a".repeat(128);
    const graph = makeGraph({
      phases: [makePhase("p1", { name: long }), makePhase("p2", { name: "short" })],
      steps: [makeStep("s1", { phase: "p1" }), makeStep("s2", { phase: "p2" })],
      lanes: [],
      participants: [],
      phaseEdges: [{ from: "p1", to: "p2" }],
    });
    const run = makeRun({ currentPhase: `${long}-修正`, phases: [{ name: long, rounds: 1 }] });
    const model = buildWorkflowTimeline(graph, run);
    expect(model.stations[0]!.status).toBe("running");
    expect(model.stations[0]!.visited).toBe(true);
  });
});

describe("buildWorkflowTimeline：实例绑定与重入分区", () => {
  it("节点按出生阶段戳分区：同站点（source 相同）的两个不同名阶段只有戳中的那站算访问", () => {
    const graph = makeGraph({
      phases: [makePhase("p1", { name: "plan" }), makePhase("p2", { name: "build" })],
      steps: [
        makeStep("s1", { phase: "p1", lane: "agent-a", source: "site" }),
        makeStep("s2", { phase: "p2", lane: "agent-b", source: "site" }),
      ],
      lanes: [
        { id: "agent-a", name: "甲" },
        { id: "agent-b", name: "乙" },
      ],
      participants: [
        makeParticipant("pa", "p1", "agent-a", ["s1"]),
        makeParticipant("pb", "p2", "agent-b", ["s2"]),
      ],
      phaseEdges: [{ from: "p1", to: "p2" }],
    });
    const run = makeRun({
      nodes: [makeNode("site", 2, { phase: "settled", outcome: "ok", phaseName: "plan" })],
    });
    const model = buildWorkflowTimeline(graph, run);
    expect(model.stations[0]).toMatchObject({ visited: true, rounds: 2 });
    expect(model.stations[0]!.fraction).toEqual({ observed: 1, settled: 1 });
    expect(model.stations[0]!.status).toBe("done");
    expect(model.stations[1]).toMatchObject({ visited: false, rounds: 0 });
    expect(model.stations[1]!.fraction).toBeUndefined();
    expect(model.stations[1]!.status).toBe("pending");
  });

  it("many 卡按实例拆药丸：各绑各的 ordinal、状态与头像序号", () => {
    const graph = makeGraph({
      phases: [makePhase("a")],
      steps: [makeStep("sa", { phase: "a", lane: "agent-a" })],
      lanes: [{ id: "agent-a", name: "甲" }],
      participants: [makeParticipant("pm", "a", "agent-a", ["sa"], { many: true })],
      phaseEdges: [],
    });
    const run = makeRun({
      actors: [
        makeActor("agent-a", 1, { name: "一号", status: "running" }),
        makeActor("agent-a", 2, { name: "二号", status: "waiting" }),
      ],
      nodes: [makeNode("sa", 1, { phase: "executing", actorSiteId: "agent-a", actorOrdinal: 1 })],
    });
    const model = buildWorkflowTimeline(graph, run);
    const pills = model.stations[0]!.pills;
    expect(pills.map((p) => p.key)).toEqual(["pm@1", "pm@2"]);
    expect(pills.map((p) => p.status)).toEqual(["running", "pending"]);
    expect(pills.map((p) => p.instance?.ordinal)).toEqual([1, 2]);
    expect(pills.map((p) => p.slot?.ordinal)).toEqual([1, 2]);
    expect(pills.map((p) => p.avatarIndex)).toEqual([0, 1]);
    expect(pills.map((p) => p.runtimeName)).toEqual(["一号", "二号"]);
  });

  it("many 卡一个实例都没出现时保留原卡一枚（pending）", () => {
    const graph = makeGraph({
      phases: [makePhase("a")],
      steps: [makeStep("sa", { phase: "a", lane: "agent-a" })],
      lanes: [{ id: "agent-a", name: "甲" }],
      participants: [makeParticipant("pm", "a", "agent-a", ["sa"], { many: true })],
      phaseEdges: [],
    });
    const model = buildWorkflowTimeline(graph, makeRun());
    expect(model.stations[0]!.pills.map((p) => p.key)).toEqual(["pm"]);
    expect(model.stations[0]!.pills[0]!.status).toBe("pending");
    expect(model.stations[0]!.pills[0]!.instance).toBeUndefined();
    // slot 用成员序将来号 1。
    expect(model.stations[0]!.pills[0]!.slot).toEqual({ siteId: "agent-a", ordinal: 1 });
  });

  it("成员卡绑 ordinal 序的第 index+1 个实例，状态只认自己的节点", () => {
    const graph = makeGraph({
      phases: [makePhase("a")],
      steps: [makeStep("sa", { phase: "a", lane: "agent-a" })],
      lanes: [{ id: "agent-a", name: "甲" }],
      participants: [
        makeParticipant("p0", "a", "agent-a", ["sa"], { member: { index: 0, of: 2 } }),
        makeParticipant("p1", "a", "agent-a", ["sa"], { member: { index: 1, of: 2 } }),
      ],
      phaseEdges: [],
    });
    const run = makeRun({
      actors: [makeActor("agent-a", 1), makeActor("agent-a", 2)],
      nodes: [makeNode("sa", 1, { phase: "executing", actorSiteId: "agent-a", actorOrdinal: 1 })],
    });
    const model = buildWorkflowTimeline(graph, run);
    const pills = model.stations[0]!.pills;
    expect(pills.map((p) => p.instance?.ordinal)).toEqual([1, 2]);
    // p0 的实例在跑；p1 的实例没有节点 → pending（不借 step 折叠的 running）。
    expect(pills.map((p) => p.status)).toEqual(["running", "pending"]);
  });

  it("workspace 车道药丸：有 workspace 抓手、没有 slot 与头像序号，状态仍走成员步折叠", () => {
    const graph = makeGraph({
      phases: [makePhase("a")],
      steps: [makeStep("sw", { phase: "a", lane: "workspace", kind: "world-read" })],
      lanes: [{ id: "workspace" }],
      participants: [makeParticipant("pw", "a", "workspace", ["sw"])],
      phaseEdges: [],
    });
    const model = buildWorkflowTimeline(graph, makeRun());
    const pill = model.stations[0]!.pills[0]!;
    expect(pill.laneClass).toBe("workspace");
    expect(pill.workspace).toEqual({ phaseId: "a" });
    expect(pill.slot).toBeUndefined();
    expect("avatarIndex" in pill).toBe(false);
    expect(pill.status).toBe("pending");
    // 静态（无 run）时 workspace 抓手缺席。
    const staticModel = buildWorkflowTimeline(graph, undefined);
    expect(staticModel.stations[0]!.pills[0]!.workspace).toBeUndefined();
    expect(staticModel.stations[0]!.pills[0]!.status).toBeUndefined();
  });

  it("同名再入两站：节点按站点+同名戳同时落两站（各自的格子各数各的）", () => {
    const graph = makeGraph({
      phases: [makePhase("p1", { name: "plan" }), makePhase("p2", { name: "plan" })],
      steps: [
        makeStep("s1", { phase: "p1", lane: "agent-a" }),
        makeStep("s2", { phase: "p2", lane: "agent-a", source: "s1" }),
      ],
      lanes: [{ id: "agent-a", name: "甲" }],
      participants: [],
      phaseEdges: [{ from: "p1", to: "p2" }],
    });
    const run = makeRun({
      nodes: [makeNode("s1", 1, { phase: "settled", outcome: "ok", phaseName: "plan" })],
    });
    const model = buildWorkflowTimeline(graph, run);
    // 两站成员站点都是 s1、戳都是 plan → 两站都数到这一个节点。
    expect(model.stations.map((s) => s.visited)).toEqual([true, true]);
  });
});

describe("buildWorkflowTimeline：并行带与阶段流", () => {
  function bandedGraph(): Graph {
    return makeGraph({
      phases: [
        makePhase("a"),
        makePhase("b", { alongside: ["c"] }),
        makePhase("c"),
        makePhase("d"),
      ],
      steps: [
        makeStep("sa", { phase: "a", lane: "agent-a" }),
        makeStep("sb", { phase: "b", lane: "agent-b" }),
        makeStep("sc", { phase: "c", lane: "agent-c" }),
        makeStep("sd", { phase: "d", lane: "agent-d" }),
      ],
      lanes: [],
      participants: [],
      phaseEdges: [
        { from: "a", to: "b" },
        { from: "c", to: "d" },
      ],
    });
  }

  it("静态：b、c 折成带，轨道 0/1，入口出口墨随访问（都未访问=faint）", () => {
    const model = buildWorkflowTimeline(bandedGraph(), undefined);
    expect(model.bands).toHaveLength(1);
    const band = model.bands[0]!;
    expect(band).toMatchObject({ from: 1, to: 2, pred: 0, join: 3 });
    expect(band.tracks.map((t) => t.stations)).toEqual([[1], [2]]);
    expect(model.stations.map((s) => s.track)).toEqual([0, 0, 1, 0]);
    expect(model.rails).toContainEqual({ from: 0, ink: "faint", to: 1 });
    expect(model.rails).toContainEqual({ from: 0, ink: "faint", kind: "fork", to: 2 });
    expect(model.rails).toContainEqual({ from: 1, ink: "faint", kind: "twin", to: 2 });
    expect(model.rails).toContainEqual({ from: 1, ink: "faint", to: 3 });
    expect(model.rails).toContainEqual({ from: 2, ink: "faint", kind: "merge", to: 3 });
    expect(band.tracks.map((t) => [t.entry, t.exit])).toEqual([
      ["faint", "faint"],
      ["faint", "faint"],
    ]);
  });

  it("带入口墨取分叉轨的实际墨：前驱与主线首站已访问时主线 entry=strong、分支 faint", () => {
    const run = makeRun({
      phases: [
        { name: "a", rounds: 1 },
        { name: "b", rounds: 1 },
      ],
    });
    const model = buildWorkflowTimeline(bandedGraph(), run);
    const band = model.bands[0]!;
    expect(band.tracks[0]!.entry).toBe("strong");
    expect(band.tracks[1]!.entry).toBe("faint");
    // 汇合轨：join 站 d 没访问过，出口都 faint。
    expect(band.tracks.map((t) => t.exit)).toEqual(["faint", "faint"]);
  });

  it("stage 灯规则：并行站只看自己的节点——进入过但没节点的并行站是 pending，不是 done", () => {
    const graph = makeGraph({
      phases: [makePhase("a", { alongside: ["b"] }), makePhase("b"), makePhase("c")],
      steps: [
        makeStep("sa", { phase: "a", lane: "agent-a" }),
        makeStep("sb", { phase: "b", lane: "agent-b" }),
        makeStep("sc", { phase: "c", lane: "agent-c" }),
      ],
      lanes: [],
      participants: [],
      phaseEdges: [
        { from: "a", to: "c" },
        { from: "b", to: "c" },
      ],
    });
    const run = makeRun({
      nodes: [makeNode("sb", 1, { phase: "executing" })],
      phases: [
        { name: "a", rounds: 1 },
        { name: "b", rounds: 1 },
        { name: "c", rounds: 1 },
      ],
    });
    const model = buildWorkflowTimeline(graph, run);
    // a：顺序规则会说 done（进入过无节点），stage 规则说 pending（活着但没节点）。
    // c：不是 stage，进入过 → done（对照组）。
    expect(model.stations.map((s) => s.status)).toEqual(["pending", "running", "done"]);
  });

  it("阶段流：相邻流轨墨按 streamInk；流不让站上环", () => {
    const graph = makeGraph({
      phases: [makePhase("a"), makePhase("b"), makePhase("c")],
      steps: [
        makeStep("sa", { phase: "a", lane: "agent-a" }),
        makeStep("sb", { phase: "b", lane: "agent-b" }),
        makeStep("sc", { phase: "c", lane: "agent-c" }),
      ],
      lanes: [],
      participants: [],
      phaseEdges: [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
      ],
      phaseStreams: [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
      ],
    });
    const run = makeRun({
      status: "completed",
      nodes: [
        makeNode("sa", 1, { phase: "settled", outcome: "ok" }),
        makeNode("sb", 1, { phase: "settled", outcome: "ok" }),
      ],
      phases: [{ name: "c", rounds: 1 }],
    });
    const model = buildWorkflowTimeline(graph, run);
    expect(model.rails).toContainEqual({ from: 0, ink: "strong", kind: "stream", to: 1 });
    // c 只进入没节点（fraction 缺席）→ 流墨 faint。
    expect(model.rails).toContainEqual({ from: 1, ink: "faint", kind: "stream", to: 2 });
    expect(model.arcs).toEqual([]);
    expect(model.stations.map((s) => s.onLoop)).toEqual([false, false, false]);
  });

  it("带把回边算整带上环：回边端点在带里时带内每个站都上环", () => {
    const graph = bandedGraph();
    graph.phaseEdges = [
      { from: "a", to: "b" },
      { from: "c", to: "d" },
      { from: "d", to: "c" },
    ];
    const model = buildWorkflowTimeline(graph, undefined);
    // d→c 回边：c 在带里 → 整条带（b、c）与 d 上环；a 不上环。
    expect(model.stations.map((s) => s.onLoop)).toEqual([false, true, true, true]);
  });
});

describe("buildWorkflowTimeline：留白与补全", () => {
  it("开着的尾巴留白：open + tail，末段轨 dashed，tailStub=open", () => {
    const graph = makeGraph({
      phases: [makePhase("a"), makePhase(HOLE_1, { name: "待补充" })],
      steps: [
        makeStep("sa", { phase: "a", lane: "agent-a" }),
        makeStep("sh", { phase: HOLE_1, lane: "main", kind: "hole" }),
      ],
      lanes: [{ id: "agent-a", name: "甲" }],
      participants: [makeParticipant("pa", "a", "agent-a", ["sa"])],
      phaseEdges: [{ from: "a", to: HOLE_1 }],
      holes: [{ siteId: HOLE_1, name: "待补充", type: "T", tail: true }],
    });
    const model = buildWorkflowTimeline(graph, undefined);
    const holeStation = model.stations[1]!;
    expect(holeStation.hole).toEqual({ siteId: HOLE_1, state: "open", tail: true });
    expect(model.tailStub).toBe("open");
    expect(model.rails).toEqual([{ from: 0, ink: "faint", to: 1, dashed: true }]);
    expect(holeStation.status).toBeUndefined();
  });

  it("等着补全的留白：状态 running、visited、是 runningIndex，入段轨 march", () => {
    const graph = makeGraph({
      phases: [makePhase("a"), makePhase(HOLE_1, { name: "待补充" })],
      steps: [
        makeStep("sa", { phase: "a", lane: "agent-a" }),
        makeStep("sh", { phase: HOLE_1, lane: "main", kind: "hole" }),
      ],
      lanes: [{ id: "agent-a", name: "甲" }],
      participants: [makeParticipant("pa", "a", "agent-a", ["sa"])],
      phaseEdges: [{ from: "a", to: HOLE_1 }],
      holes: [{ siteId: HOLE_1, name: "待补充", type: "T", tail: true }],
    });
    const run = makeRun({
      status: "running",
      holes: [
        {
          siteId: HOLE_1,
          ordinal: 0,
          name: "待补充",
          state: "waiting",
          since: 5,
          prompt: "补代码",
        },
      ],
      phases: [{ name: "a", rounds: 1 }],
    });
    const model = buildWorkflowTimeline(graph, run);
    const holeStation = model.stations[1]!;
    expect(holeStation.hole).toEqual({
      siteId: HOLE_1,
      state: "waiting",
      tail: true,
      since: 5,
      prompt: "补代码",
    });
    expect(holeStation.status).toBe("running");
    expect(holeStation.visited).toBe(true);
    expect(model.runningIndex).toBe(1);
    expect(model.rails[0]?.ink).toBe("march");
    expect(model.rails[0]?.dashed).toBe(true);
    expect(model.tailStub).toBe("open");
  });

  it("已补全有阶段：留白阶段被头接管（不成站），头名走 holeLabels，体站 fill 指向留白", () => {
    const graph = makeGraph({
      phases: [
        makePhase("a"),
        makePhase(HOLE_1, { name: "洞" }),
        makePhase("body", { name: "体", fill: HOLE_1 }),
        makePhase("z"),
      ],
      steps: [
        makeStep("sa", { phase: "a", lane: "agent-a" }),
        makeStep("sb", { phase: "body", lane: "agent-b" }),
        makeStep("sz", { phase: "z", lane: "agent-c" }),
      ],
      lanes: [],
      participants: [],
      phaseEdges: [
        { from: "a", to: HOLE_1 },
        { from: HOLE_1, to: "body" },
        { from: "body", to: "z" },
      ],
    });
    const labels = new Map([[HOLE_1, { name: "已补全的名字" }]]);
    const model = buildWorkflowTimeline(graph, undefined, labels);
    expect(model.stations.map((s) => s.id)).toEqual(["a", "body", "z"]);
    expect(model.fills).toEqual([{ holeId: HOLE_1, name: "已补全的名字", from: 1, to: 1 }]);
    expect(model.stations[1]!.fill).toBe(HOLE_1);
    expect(model.stations[1]!.hole).toBeUndefined();
    // a→body 的拼接边成相邻轨道段，轨道不中断。
    expect(model.rails).toContainEqual({ from: 0, ink: "faint", to: 1 });
  });

  it("无阶段补全：留白自己的站还在，state=filled 且 fill 归自己，末站时 tailStub=filled", () => {
    const graph = makeGraph({
      phases: [makePhase("a"), makePhase(HOLE_1, { name: "尾洞" })],
      steps: [
        makeStep("sa", { phase: "a", lane: "agent-a" }),
        makeStep("sh", { phase: HOLE_1, lane: "main", kind: "hole" }),
      ],
      lanes: [],
      participants: [],
      phaseEdges: [{ from: "a", to: HOLE_1 }],
    });
    const model = buildWorkflowTimeline(graph, undefined);
    const last = model.stations[1]!;
    expect(last.hole).toEqual({ siteId: HOLE_1, state: "filled", tail: true });
    expect(last.fill).toBe(HOLE_1);
    expect(model.tailStub).toBe("filled");
    expect(model.fills).toEqual([]);
  });

  it("表外计数进站的 unlisted 与 fraction（分子分母一起抬）", () => {
    const graph = chainGraph();
    const run = makeRun({
      nodes: [makeNode("sa", 1, { phase: "settled", outcome: "ok" })],
      unlistedByPhase: [
        { phaseName: "a", actors: 3, actorsSettled: 2, actorsFailed: 1, settled: 4 },
      ],
    });
    const model = buildWorkflowTimeline(graph, run);
    expect(model.stations[0]!.unlisted).toEqual({
      actors: 3,
      settled: 2,
      failed: 1,
      nodesSettled: 4,
    });
    expect(model.stations[0]!.fraction).toEqual({ observed: 5, settled: 5 });
    expect(model.stations[1]!.unlisted).toBeUndefined();
  });
});

describe("buildWorkflowTimeline：缓存身份", () => {
  it("同一 (graph, run) 对象返回同一模型；内容相等但对象新则重建", () => {
    const graph = chainGraph();
    const run = makeRun();
    const first = buildWorkflowTimeline(graph, run);
    expect(buildWorkflowTimeline(graph, run)).toBe(first);
    const rebuilt = buildWorkflowTimeline({ ...graph }, run);
    expect(rebuilt).not.toBe(first);
    expect(rebuilt.stations.map((s) => s.id)).toEqual(first.stations.map((s) => s.id));
    const otherRun = buildWorkflowTimeline(graph, makeRun());
    expect(otherRun).not.toBe(first);
  });

  it("静态图（无 run）同样走缓存", () => {
    const graph = chainGraph();
    expect(buildWorkflowTimeline(graph, undefined)).toBe(buildWorkflowTimeline(graph, undefined));
  });

  it("给了 holeLabels 就不走共享缓存：每次都重建", () => {
    const graph = chainGraph();
    const labels = new Map<string, { name: string }>();
    const first = buildWorkflowTimeline(graph, undefined, labels);
    const second = buildWorkflowTimeline(graph, undefined, labels);
    expect(second).not.toBe(first);
    // 且不影响无 labels 的缓存条目。
    const cached = buildWorkflowTimeline(graph, undefined);
    expect(buildWorkflowTimeline(graph, undefined)).toBe(cached);
    expect(cached).not.toBe(first);
  });
});
