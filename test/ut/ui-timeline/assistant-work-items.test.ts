import { describe, expect, it } from "bun:test";
import {
  buildAssistantWorkRenderItems,
  formatAssistantSummaryStatistics,
  getActiveAssistantSummaryItem,
  getAssistantSummaryChangeFiles,
  getAssistantSummaryIconItem,
  getAssistantSummaryTailRowId,
  getAssistantSummaryToolCategory,
  getChatToolFileSummary,
  groupConsecutiveAssistantSummaries,
  groupTurnTools,
} from "../../../packages/ui/src/v4/conversationAssistantWorkItems.js";
import { reasoning, subagent, text, tool } from "./fixtures.js";
import { makeIntl } from "./fixtures.js";

const vis = (
  over: {
    messageStreamShowReasoning?: boolean;
    messageStreamFirstReasoningRowId?: number;
    messageStreamShowTodos?: boolean;
  } = {},
) => ({ messageStreamShowReasoning: true, ...over });

const fileDisplay = (path: string, additions = 1, deletions = 0) =>
  ({ kind: "file_diff", filePath: path, additions, deletions }) as never;

describe("groupTurnTools", () => {
  it("无 wait/agent/带父子代理时返回 null", () => {
    expect(groupTurnTools([tool({ rowId: 1 })])).toBeNull();
    expect(groupTurnTools([subagent({ rowId: 1 })])).toBeNull();
    expect(groupTurnTools([])).toBeNull();
  });

  it("wait 按整轮归集（跨 turn 分开）、子代理按 turn+parentToolCallId 认领", () => {
    const w1 = tool({ rowId: 1, toolName: "wait" });
    const w2 = tool({ rowId: 2, toolName: "Wait", status: "running" });
    const wOther = tool({ rowId: 3, toolName: "wait", turnId: "t2" });
    const failedWait = tool({ rowId: 4, toolName: "wait", status: "error" });
    const agent = tool({ rowId: 5, toolName: "Agent", toolCallId: "a1" });
    const child = subagent({ rowId: 6, parentToolCallId: "a1" });
    const orphan = subagent({ rowId: 7, parentToolCallId: "missing" });
    const groups = groupTurnTools([w1, w2, wOther, failedWait, agent, child, orphan])!;
    expect(groups.waitsByTurn.get("turn-1")!.map((r) => r.rowId)).toEqual([1, 2]);
    expect(groups.waitsByTurn.get("t2")!.map((r) => r.rowId)).toEqual([3]);
    expect(groups.claimedChildRowIds.has(6)).toBe(true);
    expect(groups.claimedChildRowIds.has(7)).toBe(false);
    expect(groups.childrenByToolRowId.get(5)).toEqual([child]);
    // canGroupTask 只认字面 "task"：Agent 宿主认领子行但不进任务组。
    expect(groups.tasksByTurn.get("turn-1")).toBeUndefined();
    const taskHost = tool({ rowId: 8, toolName: "Task", toolCallId: "a8" });
    const paired = groupTurnTools([taskHost, subagent({ rowId: 9, parentToolCallId: "a8" })])!;
    expect(paired.tasksByTurn.get("turn-1")).toEqual([taskHost]);
  });

  it("未配对的 error/cancelled/pendingApproval Agent 不进任务组", () => {
    for (const status of ["error", "cancelled", "pendingApproval"] as const) {
      const agent = tool({ rowId: 1, toolName: "Task", status });
      const groups = groupTurnTools([agent])!;
      expect(groups.tasksByTurn.get("turn-1")).toBeUndefined();
    }
    const ok = groupTurnTools([tool({ rowId: 1, toolName: "Task", status: "success" })])!;
    expect(ok.tasksByTurn.get("turn-1")).toHaveLength(1);
  });
});

describe("buildAssistantWorkRenderItems", () => {
  it("reasoning 可见性：关思考只留首行；流式空思考恒隐藏", () => {
    const rows = [
      reasoning({ rowId: 1, text: "first" }),
      reasoning({ rowId: 2, text: "later" }),
      reasoning({ rowId: 3, text: "", state: "streaming" }),
    ];
    const items = buildAssistantWorkRenderItems(
      rows,
      vis({ messageStreamShowReasoning: false, messageStreamFirstReasoningRowId: 1 }),
    );
    expect(items.map((i) => i.row.rowId)).toEqual([1]);
    const all = buildAssistantWorkRenderItems(rows, vis());
    expect(all.map((i) => i.row.rowId)).toEqual([1, 2]);
  });

  it("Todo 工具默认隐藏，messageStreamShowTodos 开才出现", () => {
    const rows = [tool({ rowId: 1, toolName: "TodoWrite" }), tool({ rowId: 2 })];
    expect(buildAssistantWorkRenderItems(rows, vis()).map((i) => i.row.rowId)).toEqual([2]);
    expect(
      buildAssistantWorkRenderItems(rows, vis({ messageStreamShowTodos: true })).map(
        (i) => i.row.rowId,
      ),
    ).toEqual([1, 2]);
  });

  it("运行中无命令的未归类 shell 工具被延迟，已知命令不延迟", () => {
    const waiting = tool({ rowId: 1, toolName: "Bash", status: "running" });
    const ready = tool({ rowId: 2, toolName: "Bash", status: "running", input: { command: "ls" } });
    const done = tool({ rowId: 3, toolName: "Bash", status: "success" });
    expect(
      buildAssistantWorkRenderItems([waiting, ready, done], vis()).map((i) => i.row.rowId),
    ).toEqual([2, 3]);
  });

  it("两个 wait 合并为一组（单 wait 保持普通行）", () => {
    const w1 = tool({ rowId: 1, toolName: "wait" });
    const mid = tool({ rowId: 2 });
    const w2 = tool({ rowId: 3, toolName: "wait", status: "running" });
    const items = buildAssistantWorkRenderItems([w1, mid, w2], vis());
    expect(items.map((i) => i.kind)).toEqual(["row", "waitGroup"]);
    const group = items[1]!;
    expect(group).toMatchObject({ key: "wait:1" });
    if (group.kind === "waitGroup") {
      expect(group.row).toBe(w2);
      expect(group.waits.map((r) => r.rowId)).toEqual([1, 3]);
    }
    expect(buildAssistantWorkRenderItems([w1], vis())).toEqual([
      { kind: "row", key: "row:1", row: w1 },
    ]);
  });

  it("Agent+子代理：单子代理走 agentToolCall，多子代理/多 Agent 走 taskGroup，认领子行不单独渲染", () => {
    const agent = tool({ rowId: 1, toolName: "Agent", toolCallId: "a1" });
    const c1 = subagent({ rowId: 2, parentToolCallId: "a1" });
    const single = buildAssistantWorkRenderItems([agent, c1], vis());
    expect(single).toEqual([
      { kind: "agentToolCall", key: "agent:1", row: agent, subagentRows: [c1] },
    ]);

    // Agent（非字面 task）多子代理仍是单个 agentToolCall（子行合并在 subagentRows 里）。
    const c2 = subagent({ rowId: 3, parentToolCallId: "a1" });
    const agentMulti = buildAssistantWorkRenderItems([agent, c1, c2], vis());
    expect(agentMulti.map((i) => i.kind)).toEqual(["agentToolCall"]);
    if (agentMulti[0]!.kind === "agentToolCall") {
      expect(agentMulti[0]!.subagentRows.map((r) => r.rowId)).toEqual([2, 3]);
    }

    // 字面 Task 宿主：一子代理多子行走 taskGroup；多 Task 也合并为一組。
    const task = tool({ rowId: 1, toolName: "Task", toolCallId: "a1" });
    const grouped = buildAssistantWorkRenderItems([task, c1, c2], vis());
    expect(grouped.map((i) => i.kind)).toEqual(["taskGroup"]);
    if (grouped[0]!.kind === "taskGroup") {
      expect(grouped[0]!.key).toBe("task:1");
      expect(grouped[0]!.calls).toEqual([task]);
    }

    const a2 = tool({ rowId: 4, toolName: "Task", toolCallId: "a2" });
    const c3 = subagent({ rowId: 5, parentToolCallId: "a2" });
    const multi = buildAssistantWorkRenderItems([task, c1, a2, c3], vis());
    expect(multi.map((i) => i.kind)).toEqual(["taskGroup"]);
    if (multi[0]!.kind === "taskGroup") expect(multi[0]!.calls.map((r) => r.rowId)).toEqual([1, 4]);

    // 孤儿子代理不被认领，单独成行。
    const orphan = subagent({ rowId: 9, parentToolCallId: "nope" });
    expect(buildAssistantWorkRenderItems([orphan], vis()).map((i) => i.row.rowId)).toEqual([9]);
  });
});

describe("getAssistantSummaryToolCategory", () => {
  it("按工具族归类；pendingApproval 与已发布文件不计；workflow 不计", () => {
    expect(getAssistantSummaryToolCategory(tool({ toolName: "Read" }))).toBe("explore");
    expect(getAssistantSummaryToolCategory(tool({ toolName: "Grep" }))).toBe("explore");
    expect(getAssistantSummaryToolCategory(tool({ toolName: "WebFetch" }))).toBe("explore");
    expect(getAssistantSummaryToolCategory(tool({ toolName: "Bash" }))).toBe("run");
    expect(getAssistantSummaryToolCategory(tool({ toolName: "mcp__node_repl__js" }))).toBe("run");
    expect(getAssistantSummaryToolCategory(tool({ toolName: "Write" }))).toBe("change");
    expect(getAssistantSummaryToolCategory(tool({ toolName: "Edit" }))).toBe("change");
    expect(getAssistantSummaryToolCategory(tool({ toolName: "ListSessions" }))).toBe("session");
    expect(getAssistantSummaryToolCategory(tool({ toolName: "CreateWorkflow" }))).toBeNull();
    expect(
      getAssistantSummaryToolCategory(tool({ toolName: "Read", status: "pendingApproval" })),
    ).toBeNull();
    expect(
      getAssistantSummaryToolCategory(
        tool({
          toolName: "publish_file",
          status: "success",
          output: { display: { kind: "published_file", path: "/x" } } as never,
        }),
      ),
    ).toBeNull();
    expect(getAssistantSummaryToolCategory(tool({ toolName: "frobnicate" }))).toBeNull();
    expect(getAssistantSummaryToolCategory(text({}))).toBeNull();
  });
});

describe("摘要分组与统计", () => {
  const rows = () => [
    tool({ rowId: 1, toolName: "Read" }),
    tool({ rowId: 2, toolName: "Grep" }),
    text({ rowId: 3 }),
    tool({ rowId: 4, toolName: "Bash" }),
    tool({ rowId: 5, toolName: "CreateWorkflow" }),
    reasoning({ rowId: 6, text: "think" }),
  ];

  it("连续可摘要项成组，正文/workflow 是边界", () => {
    const items = buildAssistantWorkRenderItems(rows(), vis());
    const groups = groupConsecutiveAssistantSummaries(items);
    expect(groups.map((g) => g.items.map((i) => i.row.rowId))).toEqual([
      [1, 2],
      [3],
      [4],
      [5],
      [6],
    ]);
    expect(groups[0]!.key).toBe("row:1");
  });

  it("统计按类别计数、change 按去重文件数；空摘要回落 reasoning 文案", () => {
    const intl = makeIntl({
      "chat.summaryGroup.separator": " · ",
      "chat.summaryGroup.explore.one": "{count} explore",
      "chat.summaryGroup.explore.other": "{count} explores",
      "chat.summaryGroup.run.one": "{count} run",
      "chat.summaryGroup.run.other": "{count} runs",
      "chat.summaryGroup.change.one": "{count} file",
      "chat.summaryGroup.change.other": "{count} files",
      "chat.summaryGroup.unresolved.one": "{count} unresolved",
      "chat.summaryGroup.unresolved.other": "{count} unresolved",
      "chat.summaryGroup.reasoning": "thinking",
      "chat.summaryGroup.explore.completed.one": "{count} explored-done",
      "chat.summaryGroup.explore.completed.other": "{count} explored-done",
    });
    const items = buildAssistantWorkRenderItems(
      [
        tool({ rowId: 1, toolName: "Read" }),
        tool({ rowId: 2, toolName: "Bash" }),
        tool({ rowId: 3, toolName: "ListSessions" }),
        tool({ rowId: 4, toolName: "Write", display: fileDisplay("/ws/src/a.ts") }),
        tool({ rowId: 5, toolName: "Write", display: fileDisplay("src/./a.ts") }),
        tool({ rowId: 6, toolName: "Write" }),
      ],
      vis(),
    );
    // ListSessions 计入 run（session 与 run 同桶计数）；Write 无摘要计 unresolved。
    expect(formatAssistantSummaryStatistics(items, intl, "/ws")).toBe(
      "1 explore · 2 runs · 1 file · 1 unresolved",
    );
    expect(formatAssistantSummaryStatistics([], intl)).toBe("thinking");
    expect(formatAssistantSummaryStatistics(items.slice(0, 1), intl, "/ws", true)).toBe(
      "1 explored-done",
    );
  });

  it("活动摘要取尾部第一个运行项；图标优先级 node-repl > change > run > 其它", () => {
    const items = buildAssistantWorkRenderItems(
      [
        tool({ rowId: 1, toolName: "Read", status: "running" }),
        tool({ rowId: 2, toolName: "Write", status: "running" }),
        reasoning({ rowId: 3, state: "streaming", text: "t" }),
      ],
      vis(),
    );
    expect(getActiveAssistantSummaryItem(items)?.row.rowId).toBe(3);
    const done = buildAssistantWorkRenderItems([tool({ rowId: 1 })], vis());
    expect(getActiveAssistantSummaryItem(done)).toBeUndefined();

    const mixed = buildAssistantWorkRenderItems(
      [
        tool({ rowId: 1, toolName: "Read" }),
        tool({ rowId: 2, toolName: "Bash" }),
        tool({ rowId: 3, toolName: "Write" }),
      ],
      vis(),
    );
    expect(getAssistantSummaryIconItem(mixed)?.row.rowId).toBe(3);
    const withRepl = buildAssistantWorkRenderItems(
      [...mixed.map((i) => i.row), tool({ rowId: 4, toolName: "mcp__node_repl__js" })] as never,
      vis(),
    );
    expect(getAssistantSummaryIconItem(withRepl)?.row.rowId).toBe(4);
    expect(getAssistantSummaryIconItem([])).toBeUndefined();
  });

  it("getAssistantSummaryTailRowId：末行 userInput → undefined；隐藏尾行不算尾", () => {
    const all = [headerRow(), ...rows()];
    expect(getAssistantSummaryTailRowId(all, vis())).toBe(6);
    expect(
      getAssistantSummaryTailRowId(
        [
          ...all,
          {
            rowId: 7,
            turnId: "turn-1",
            kind: "userInput",
            text: "x",
            origin: "realUser",
            createdAt: 1,
            createdAtSeq: 7,
          } as never,
        ],
        vis(),
      ),
    ).toBeUndefined();
    const hiddenTail = [tool({ rowId: 1 }), reasoning({ rowId: 2, text: "secret" })];
    expect(
      getAssistantSummaryTailRowId(hiddenTail, vis({ messageStreamShowReasoning: false })),
    ).toBe(1);
  });
});

function headerRow() {
  return {
    rowId: 0,
    turnId: "turn-1",
    kind: "turnHeader",
    origin: "userInput",
    state: "running",
    startedAt: 1,
    createdAt: 1,
    createdAtSeq: 0,
  } as never;
}

describe("文件变更摘要", () => {
  it("getAssistantSummaryChangeFiles：纯 change 才给文件清单（路径归一去重、首见胜），混摘要 → undefined", () => {
    const pure = buildAssistantWorkRenderItems(
      [
        tool({ rowId: 1, toolName: "Write", display: fileDisplay("/ws/src/a.ts", 3, 1) }),
        tool({ rowId: 2, toolName: "Write", display: fileDisplay("src/../src/a.ts", 9, 9) }),
        tool({ rowId: 3, toolName: "Write" }),
      ],
      vis(),
    );
    const result = getAssistantSummaryChangeFiles(pure, "/ws");
    expect(result?.files.map((f) => f.path)).toEqual(["/ws/src/a.ts"]);
    expect(result?.files[0]!.changeStat).toEqual({ added: 3, removed: 1 });
    expect(result?.unresolved).toBe(1);

    const mixed = buildAssistantWorkRenderItems(
      [
        tool({ rowId: 1, toolName: "Read" }),
        tool({ rowId: 2, toolName: "Write", display: fileDisplay("/ws/a.ts") }),
      ],
      vis(),
    );
    expect(getAssistantSummaryChangeFiles(mixed, "/ws")).toBeUndefined();
    expect(getAssistantSummaryChangeFiles([], "/ws")).toBeUndefined();
    const unresolvedOnly = buildAssistantWorkRenderItems(
      [tool({ rowId: 1, toolName: "Write" })],
      vis(),
    );
    expect(getAssistantSummaryChangeFiles(unresolvedOnly, "/ws")).toBeUndefined();
  });

  it("getChatToolFileSummary：仅成功的 write/edit，同文件最后一次胜出且预览随之替换/清除", () => {
    const patchDisplay = (path: string, additions: number) =>
      ({
        kind: "file_diff",
        filePath: path,
        additions,
        deletions: 1,
        structuredPatch: [
          { oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ["-old", "+new"] },
        ],
      }) as never;
    const summary = getChatToolFileSummary(
      [
        tool({ rowId: 1, toolName: "write", display: patchDisplay("src/a.ts", 5) }),
        tool({ rowId: 2, toolName: "edit", display: fileDisplay("src/a.ts", 2) }),
        tool({ rowId: 3, toolName: "Read", display: fileDisplay("src/b.ts") }),
        tool({ rowId: 4, toolName: "write", status: "error", display: fileDisplay("src/c.ts") }),
      ],
      "/ws",
    );
    expect(summary!.details.files).toBe(1);
    expect(summary!.details.additions).toBe(2);
    expect(summary!.details.deletions).toBe(0);
    expect(summary!.details.items[0]).toMatchObject({
      path: "/ws/src/a.ts",
      writeCount: 1,
      toolNames: ["edit"],
    });
    // 第二次写入无 patch → 预览被清除。
    expect(summary!.previews.get("/ws/src/a.ts")).toBeUndefined();

    const withPatch = getChatToolFileSummary(
      [tool({ rowId: 1, toolName: "write", display: patchDisplay("src/a.ts", 5) })],
      "/ws",
    );
    expect(withPatch!.previews.get("/ws/src/a.ts")?.patch).toContain("+new");
    expect(withPatch!.previews.get("/ws/src/a.ts")!.lineNumbersKnown).toBe(true);
    expect(withPatch!.showTotals).toBe(true);

    expect(getChatToolFileSummary([tool({ rowId: 1 })], "/ws")).toBeUndefined();
  });
});
