import { describe, expect, it } from "bun:test";
import {
  buildWorkflowFillGraphByRunId,
  buildWorkflowGraphByToolCallId,
  buildWorkflowRunByRunId,
  buildWorkflowRunByToolCallId,
  buildWorkflowRunPendingQuestionsByRunId,
  resolveWorkflowRunOpenToolCallId,
  selectWorkflowJoinRows,
  selectWorkflowJoinRowsInPartition,
} from "../../../packages/ui/src/v4/workflowRunCardJoin.js";
import { buildWorkflowDraftByToolCallId } from "../../../packages/ui/src/v4/workflowDraftJoin.js";
import { resolveWorkflowTurnDigests } from "../../../packages/ui/src/v4/workflowTurnDigests.js";
import { resolveWorkflowTurnCompletion } from "../../../packages/ui/src/v4/workflowTurnCompletion.js";
import {
  isWorkflowLaunchUserInputRow,
  resolveWorkflowLaunchMeta,
} from "../../../packages/ui/src/v4/workflowLaunchTurn.js";
import { header, text, tool, user } from "./fixtures.js";

const run = (over: Record<string, unknown> = {}) =>
  ({
    runId: "run-1",
    toolCallId: "call-1",
    status: "running",
    usage: { nodesUnlisted: 2, nodesUnlistedSettled: 1 },
    actors: [{}, {}],
    nodes: [{ phase: "settled" }, { phase: "running" }, { phase: "queued" }],
    ...over,
  }) as never;

const graph = (label: string) => ({ steps: [{ id: label }] }) as never;
const createDisplay = (over: Record<string, unknown> = {}) =>
  ({ kind: "create_workflow", ok: true, causalityGraph: graph("g"), ...over }) as never;

describe("workflow run 联接表", () => {
  it("byToolCallId/byRunId 计数含表外节点、无 toolCallId 的 run 只进 runId 表", () => {
    const runs = [
      run(),
      run({
        runId: "run-2",
        toolCallId: undefined,
        status: "stopped",
        stopReason: "user",
        resumable: true,
      }),
    ];
    const byTc = buildWorkflowRunByToolCallId(runs);
    expect(byTc.size).toBe(1);
    expect(byTc.get("call-1")).toMatchObject({
      runId: "run-1",
      status: "running",
      nodesSettled: 2,
      nodesTotal: 5,
      agents: 2,
    });
    expect(byTc.get("call-1")).not.toHaveProperty("stopReason");
    expect(byTc.get("call-1")).not.toHaveProperty("resumable");

    const byRun = buildWorkflowRunByRunId(runs);
    expect(byRun.get("run-2")).toMatchObject({
      runId: "run-2",
      stopReason: "user",
      resumable: true,
    });
    expect(byRun.get("run-2")).not.toHaveProperty("toolCallId");
    expect(byRun.get("run-1")!.toolCallId).toBe("call-1");

    expect(buildWorkflowRunByToolCallId(undefined).size).toBe(0);
    expect(buildWorkflowRunByRunId(undefined).size).toBe(0);
  });

  it("打开意图恒用投影发起行 id，摘要缺失才回落点中行", () => {
    expect(resolveWorkflowRunOpenToolCallId("row-x", { toolCallId: "origin" } as never)).toBe(
      "origin",
    );
    expect(resolveWorkflowRunOpenToolCallId("row-x", undefined)).toBe("row-x");
    expect(resolveWorkflowRunOpenToolCallId("row-x", { runId: "r" } as never)).toBe("row-x");
  });

  it("pendingQuestions：键在场 ⟺ run 在投影（空集=已答完），值为 qid 集合", () => {
    const map = buildWorkflowRunPendingQuestionsByRunId([
      run({ pendingQuestions: [{ qid: "q1" }, { qid: "q2" }] }),
      run({ runId: "run-2" }),
    ]);
    expect([...map.get("run-1")!]).toEqual(["q1", "q2"]);
    expect(map.get("run-2")).toEqual(new Set());
    expect(map.has("missing")).toBe(false);
    expect(buildWorkflowRunPendingQuestionsByRunId(undefined).size).toBe(0);
  });
});

describe("workflow 图联接", () => {
  it("graphByToolCallId：create 行/启动元数据入表、空图不入、启动双行首见胜", () => {
    const mainGraph = graph("main");
    const createRow = tool({
      rowId: 1,
      toolName: "CreateWorkflow",
      toolCallId: "c1",
      display: createDisplay({ causalityGraph: mainGraph }),
    });
    const emptyGraphRow = tool({
      rowId: 2,
      toolName: "CreateWorkflow",
      toolCallId: "c2",
      display: createDisplay({ causalityGraph: { steps: [] } }),
    });
    const launchMeta = (g: unknown) =>
      ({
        runId: "r9",
        toolCallId: "launch-9",
        display: { kind: "create_workflow", causalityGraph: g },
      }) as never;
    const rows = [
      createRow,
      emptyGraphRow,
      header({ rowId: 3, origin: "workflowLaunch", workflowLaunch: launchMeta(graph("hdr")) }),
      user({ rowId: 4, origin: "workflowLaunch", workflowLaunch: launchMeta(graph("usr")) }),
      text({ rowId: 5 }),
    ];
    const byTc = buildWorkflowGraphByToolCallId(rows);
    expect(byTc.get("c1")).toBe(mainGraph);
    expect(byTc.has("c2")).toBe(false);
    expect(byTc.get("launch-9")).toEqual(graph("hdr"));
    expect(buildWorkflowGraphByToolCallId(undefined).size).toBe(0);
  });

  it("fillGraphByRunId：仅成功且编过的补全行、最新图胜出、名字跨补全累积", () => {
    const fillRow = (over: Record<string, unknown>) =>
      tool({
        toolName: "FillWorkflowHole",
        status: "success",
        input: { run_id: "run-1", hole_id: "h1" },
        display: createDisplay({
          causalityGraph: graph("filled"),
          fill: { siteId: "h1", name: "Research" },
        }),
        ...over,
      } as never);
    const first = fillRow({ rowId: 1, toolCallId: "f1" });
    const second = fillRow({
      rowId: 2,
      toolCallId: "f2",
      input: { run_id: "run-1" },
      display: createDisplay({
        causalityGraph: graph("filled-2"),
        fill: { siteId: "h2", name: "Draft" },
      }),
    });
    const failed = fillRow({ rowId: 3, status: "error" });
    const uncompiled = fillRow({
      rowId: 4,
      display: createDisplay({ ok: false }),
    });
    const byRun = buildWorkflowFillGraphByRunId([first, failed, uncompiled, second]);
    expect(byRun.get("run-1")!.graph).toEqual(graph("filled-2"));
    expect([...byRun.get("run-1")!.holeLabels.entries()]).toEqual([
      ["h1", { name: "Research" }],
      ["h2", { name: "Draft" }],
    ]);
    expect(buildWorkflowFillGraphByRunId([failed, uncompiled]).size).toBe(0);
    expect(buildWorkflowFillGraphByRunId(undefined).size).toBe(0);
  });

  it("selectWorkflowJoinRows 只留工作流相关行；分区版尾段无相关行时复用历史数组", () => {
    const create = tool({ rowId: 1, toolName: "CreateWorkflow" });
    const amend = tool({ rowId: 2, toolName: "AmendWorkflow" });
    const fill = tool({ rowId: 3, toolName: "FillWorkflowHole" });
    const resume = tool({ rowId: 4, toolName: "ResumeWorkflowRun" });
    const launchHeader = header({
      rowId: 5,
      origin: "workflowLaunch",
      workflowLaunch: { runId: "r", toolCallId: "lc" } as never,
    });
    const plainHeader = header({ rowId: 6 });
    const rows = [text({ rowId: 7 }), create, resume, amend, fill, launchHeader, plainHeader];
    expect(selectWorkflowJoinRows(rows).map((r) => r.rowId)).toEqual(
      [1, 3, 2, 5].sort(
        (a, b) => rows.findIndex((x) => x.rowId === a) - rows.findIndex((x) => x.rowId === b),
      ),
    );
    expect(selectWorkflowJoinRows(undefined)).toEqual([]);

    const partition = { history: [create, text({ rowId: 8 })], tail: [text({ rowId: 9 })] };
    const first = selectWorkflowJoinRowsInPartition(partition);
    expect(first.map((r) => r.rowId)).toEqual([1]);
    expect(selectWorkflowJoinRowsInPartition(partition)).toBe(first);
    const withTail = selectWorkflowJoinRowsInPartition({
      history: partition.history,
      tail: [amend],
    });
    expect(withTail.map((r) => r.rowId)).toEqual([1, 2]);
    expect(selectWorkflowJoinRowsInPartition(null)).toEqual([]);
  });
});

describe("workflowDraftJoin", () => {
  const createRow = (rowId: number, over: Record<string, unknown> = {}) =>
    tool({ rowId, toolName: "CreateWorkflow", toolCallId: `c${rowId}`, ...over } as never);
  const compiled = (ok: boolean) => createDisplay({ ok });

  it("稿号：同轮连续编不过递增、编过清零、无 display 不计不清、新轮重置；前稿被替代", () => {
    const rows = [
      createRow(1, { display: compiled(false) }),
      createRow(2, { display: compiled(false) }),
      createRow(3), // 无 display：ordinal 3（失败数仍 2），不清零
      createRow(4, { display: compiled(true) }), // ordinal 3 后清零
      createRow(5, { display: compiled(false) }), // ordinal 1
      createRow(6, { turnId: "turn-2", display: compiled(false) }), // 新轮 ordinal 1
    ];
    const byTc = buildWorkflowDraftByToolCallId(rows);
    expect([1, 2, 3, 4, 5, 6].map((i) => byTc.get(`c${i}`))).toEqual([
      { ordinal: 1, superseded: true },
      { ordinal: 2, superseded: true },
      { ordinal: 3, superseded: true },
      { ordinal: 3, superseded: true },
      { ordinal: 1, superseded: true },
      { ordinal: 1, superseded: false },
    ]);
  });

  it("谱系：Amend 按 run_id 各自计数、与 Create 分开；非 workflow 工具不入表", () => {
    const amend = (rowId: number, runId?: string) =>
      tool({
        rowId,
        toolName: "AmendWorkflow",
        toolCallId: `a${rowId}`,
        input: runId ? { run_id: runId } : {},
        display: compiled(false),
      } as never);
    const rows = [
      createRow(1, { display: compiled(false) }),
      amend(2, "pred-1"),
      amend(3, "pred-1"),
      amend(4, "pred-2"),
      tool({ rowId: 5, toolName: "Read" }),
    ];
    const byTc = buildWorkflowDraftByToolCallId(rows);
    expect(byTc.get("c1")).toEqual({ ordinal: 1, superseded: false });
    expect(byTc.get("a2")).toEqual({ ordinal: 1, superseded: true });
    expect(byTc.get("a3")).toEqual({ ordinal: 2, superseded: false });
    expect(byTc.get("a4")).toEqual({ ordinal: 1, superseded: false });
    expect(byTc.has("call-5")).toBe(false);
    expect(buildWorkflowDraftByToolCallId(undefined).size).toBe(0);
  });

  it("编过判定走 output.display 优先于顶层 display（与 adapter 同一优先级）", () => {
    const rows = [
      createRow(1, {
        display: compiled(true) as never,
        output: { display: compiled(false) } as never,
      }),
      createRow(2, { display: compiled(false) }),
    ];
    const byTc = buildWorkflowDraftByToolCallId(rows);
    // 首行实际按 output.display 的 ok=false 计数失败。
    expect(byTc.get("c2")!.ordinal).toBe(2);
    expect(byTc.get("c1")!.ordinal).toBe(1);
  });
});

describe("resolveWorkflowLaunchMeta / isWorkflowLaunchUserInputRow", () => {
  const meta = { runId: "r1", toolCallId: "lc1" };

  it("仅 workflowLaunch 头有效，header 元数据优先、回落用户行", () => {
    const h = header({ origin: "workflowLaunch", workflowLaunch: meta as never });
    expect(resolveWorkflowLaunchMeta(h, [])).toEqual(meta);
    const plain = header({ origin: "userInput", workflowLaunch: meta as never });
    expect(
      resolveWorkflowLaunchMeta(plain, [user({ workflowLaunch: meta as never })]),
    ).toBeUndefined();
    const bare = header({ origin: "workflowLaunch" });
    expect(
      resolveWorkflowLaunchMeta(bare, [
        user({ rowId: 2 }),
        user({ rowId: 3, workflowLaunch: meta as never }),
      ]),
    ).toEqual(meta);
    expect(resolveWorkflowLaunchMeta(bare, [user({ rowId: 2 })])).toBeUndefined();
    expect(resolveWorkflowLaunchMeta(undefined, [])).toBeUndefined();
  });

  it("启动用户行判定只认 userInput + workflowLaunch origin", () => {
    expect(isWorkflowLaunchUserInputRow(user({ origin: "workflowLaunch" }))).toBe(true);
    expect(isWorkflowLaunchUserInputRow(user({ origin: "realUser" }))).toBe(false);
    expect(isWorkflowLaunchUserInputRow(text({}))).toBe(false);
  });
});

describe("resolveWorkflowTurnDigests", () => {
  const summary = (runId: string, toolCallId: string) => ({ runId, toolCallId }) as never;

  it("三来源各出卡、同 run 首见胜：launch > create > resume", () => {
    const launch = { runId: "run-1", toolCallId: "lc-1", name: "Launchy" };
    const createRow = tool({
      rowId: 2,
      toolName: "CreateWorkflow",
      toolCallId: "c-create",
      input: { name: " Crear " },
    });
    const resumeRow = tool({
      rowId: 3,
      toolName: "ResumeWorkflowRun",
      toolCallId: "c-resume",
      display: { kind: "resume_workflow_run", runId: "run-1" } as never,
    });
    const join = {
      byRunId: new Map([["run-1", summary("run-1", "c-create")]]),
      byToolCallId: new Map([["c-create", summary("run-1", "c-create")]]),
      graphByToolCallId: new Map([["lc-1", graph("launch-graph")]]),
    } as never;
    const digests = resolveWorkflowTurnDigests(
      { workflowLaunch: launch, assistantWorkRows: [createRow, resumeRow] } as never,
      join,
    );
    expect(digests).toEqual([
      expect.objectContaining({
        key: "launch:lc-1",
        runId: "run-1",
        name: "Launchy",
        toolCallId: "lc-1",
        graph: graph("launch-graph"),
      }),
    ]);
  });

  it("create/resume 来源：名字取入参同名、resume 图按发起行、未联接行不出卡（resume 无投影仍出卡）", () => {
    const createRow = tool({
      rowId: 2,
      toolName: "CreateWorkflow",
      toolCallId: "c-create",
      input: { name: "  Drafty " },
    });
    const resumeRow = tool({
      rowId: 3,
      toolName: "ResumeWorkflowRun",
      toolCallId: "c-resume",
      display: { kind: "resume_workflow_run", runId: "run-9" } as never,
    });
    const loneRow = tool({ rowId: 4, toolName: "CreateWorkflow", toolCallId: "c-lone" });
    const join = {
      byRunId: new Map([["run-9", summary("run-9", "c-origin")]]),
      byToolCallId: new Map([["c-create", summary("run-1", "c-create")]]),
      graphByToolCallId: new Map([
        ["c-create", graph("create-graph")],
        ["c-origin", graph("origin-graph")],
      ]),
    } as never;
    const digests = resolveWorkflowTurnDigests(
      { assistantWorkRows: [createRow, resumeRow, loneRow] } as never,
      join,
    );
    expect(digests.map((d) => d.key)).toEqual(["2:c-create", "3:c-resume"]);
    expect(digests[0]).toMatchObject({ name: "Drafty", graph: graph("create-graph") });
    expect(digests[1]).toMatchObject({
      runId: "run-9",
      name: undefined,
      toolCallId: "c-resume",
      graph: graph("origin-graph"),
    });

    const unjoined = resolveWorkflowTurnDigests(
      { assistantWorkRows: [resumeRow] } as never,
      { byRunId: new Map() } as never,
    );
    expect(unjoined).toHaveLength(1);
    expect(unjoined[0]).toMatchObject({ summary: undefined, graph: undefined });
  });

  it("补全图优先于发起图且带 holeLabels；设置轮 rowOnly 不占出卡名额", () => {
    const fillGraph = { graph: graph("filled"), holeLabels: new Map([["h1", { name: "R" }]]) };
    const rowOnlyLaunch = {
      runId: "run-1",
      toolCallId: "lc-1",
      amend: { maxConcurrency: { from: 2, to: 4 } },
    };
    const createRow = tool({
      rowId: 2,
      toolName: "CreateWorkflow",
      toolCallId: "c-create",
      input: { name: "W" },
    });
    const join = {
      byRunId: new Map([["run-1", summary("run-1", "c-create")]]),
      byToolCallId: new Map([["c-create", summary("run-1", "c-create")]]),
      graphByToolCallId: new Map([["lc-1", graph("launch-graph")]]),
      fillGraphByRunId: new Map([["run-1", fillGraph]]),
    } as never;
    const digests = resolveWorkflowTurnDigests(
      { workflowLaunch: rowOnlyLaunch, startedAt: 4242, assistantWorkRows: [createRow] } as never,
      join,
    );
    expect(digests).toHaveLength(2);
    expect(digests[0]).toMatchObject({
      rowOnly: true,
      settings: { at: 4242 },
      graph: graph("filled"),
    });
    expect(digests[0]!.holeLabels).toBe(fillGraph.holeLabels);
    expect(digests[1]).toMatchObject({ runId: "run-1", graph: graph("filled") });

    // 带 predecessor 的 amend 是真正的修订启动轮：占名额，后续同 run 来源跳过。
    const amendLaunch = { ...rowOnlyLaunch, amend: { predecessorRunId: "run-0" } };
    const deduped = resolveWorkflowTurnDigests(
      { workflowLaunch: amendLaunch, assistantWorkRows: [createRow] } as never,
      join,
    );
    expect(deduped).toHaveLength(1);
    expect(deduped[0]).not.toHaveProperty("rowOnly");
    expect(deduped[0]!.settings?.amend.predecessorRunId).toBe("run-0");
  });
});

describe("resolveWorkflowTurnCompletion", () => {
  const headerWith = (over: Record<string, unknown> = {}) =>
    header({
      origin: "backgroundResult",
      originMeta: {
        backgroundSource: "workflow",
        workId: "run-1",
        title: " 夜班报表 ",
        workflowNotification: {
          kind: "terminal",
          status: "completed",
          durationMs: 1234,
          artifacts: [{ name: "a.pdf" }],
          artifactsTruncated: true,
        },
      },
      ...over,
    } as never);

  it("三齐（后台结果/workflow/terminal completed）才出完成卡，产物以通知为准", () => {
    const summary = { runId: "run-1" } as never;
    const completion = resolveWorkflowTurnCompletion(headerWith(), {
      byRunId: new Map([["run-1", summary]]),
    });
    expect(completion).toEqual<unknown>({
      runId: "run-1",
      name: "夜班报表",
      durationMs: 1234,
      artifacts: [{ name: "a.pdf" }],
      artifactsTruncated: true,
      summary,
    });
  });

  it("缺省产物为空、截断默认 false、时长缺席不写键、无投影摘要为 undefined", () => {
    const minimal = headerWith({
      originMeta: {
        backgroundSource: "workflow",
        workId: "run-2",
        title: "T",
        workflowNotification: { kind: "terminal", status: "completed" },
      },
    });
    const completion = resolveWorkflowTurnCompletion(minimal, {});
    expect(completion).toMatchObject({
      artifacts: [],
      artifactsTruncated: false,
      summary: undefined,
    });
    expect(Object.hasOwn(completion!, "durationMs")).toBe(false);
  });

  it("非三齐情形恒 undefined", () => {
    const join = {};
    expect(resolveWorkflowTurnCompletion(header({ origin: "userInput" }), join)).toBeUndefined();
    expect(resolveWorkflowTurnCompletion(undefined, join)).toBeUndefined();
    expect(
      resolveWorkflowTurnCompletion(
        headerWith({
          originMeta: {
            backgroundSource: "bash",
            workId: "b1",
            title: "T",
            workflowNotification: { kind: "terminal", status: "completed" },
          },
        }),
        join,
      ),
    ).toBeUndefined();
    for (const status of ["failed", "cancelled"]) {
      expect(
        resolveWorkflowTurnCompletion(
          headerWith({
            originMeta: {
              backgroundSource: "workflow",
              workId: "run-1",
              title: "T",
              workflowNotification: { kind: "terminal", status },
            },
          }),
          join,
        ),
      ).toBeUndefined();
    }
    expect(
      resolveWorkflowTurnCompletion(
        headerWith({
          originMeta: {
            backgroundSource: "workflow",
            workId: "run-1",
            title: "   ",
            workflowNotification: { kind: "terminal", status: "completed" },
          },
        }),
        join,
      ),
    ).toBeUndefined();
    expect(
      resolveWorkflowTurnCompletion(
        headerWith({
          originMeta: {
            backgroundSource: "workflow",
            workId: "run-1",
            title: "T",
            workflowNotification: { kind: "waiting", status: "completed" },
          },
        }),
        join,
      ),
    ).toBeUndefined();
  });
});
