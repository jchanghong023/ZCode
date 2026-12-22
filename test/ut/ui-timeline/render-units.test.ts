import { describe, expect, it } from "bun:test";
import type { ConversationRow } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  createConversationTurnRenderUnitsSelector,
  sameItems,
} from "../../../packages/ui/src/v4/conversationTurnRenderUnits.js";
import { splitConversationTimelineLiveTail } from "../../../packages/ui/src/v4/conversationTimelineLiveTail.js";
import {
  artifact,
  header,
  hook,
  marker,
  reasoning,
  subagent,
  text,
  tool,
  user,
} from "./fixtures.js";

type Opts = { nowMs?: number; sessionPhase?: never };

function flowRowIds(unit: {
  flowItems: readonly {
    kind: string;
    row?: { rowId: number };
    rows?: readonly { rowId: number }[];
  }[];
}): number[] {
  const ids: number[] = [];
  for (const item of unit.flowItems) {
    if (item.kind === "userInput" || item.kind === "assistantText") {
      if (item.row) ids.push(item.row.rowId);
    } else if (item.rows) {
      for (const r of item.rows) ids.push(r.rowId);
    }
  }
  return ids;
}

function unitsOf(rows: readonly ConversationRow[], options: Opts = {}) {
  const select = createConversationTurnRenderUnitsSelector();
  const partition = select({ history: [], tail: rows }, options as never);
  return [...partition.history, ...partition.tail];
}

describe("sameItems", () => {
  it("引用相等、逐项引用比较；长度或任一项不同即 false", () => {
    const a = { x: 1 };
    const b = { x: 1 };
    expect(sameItems([a], [a])).toBe(true);
    expect(sameItems([a], [b])).toBe(false);
    expect(sameItems([a], [])).toBe(false);
    const same = [a];
    expect(sameItems(same, same)).toBe(true);
  });
});

describe("render units 分组与运行态", () => {
  it("按 turnId 分组（交错行归入首见轮）、key=turnId、startedAt 取自 header", () => {
    const units = unitsOf([
      header({ rowId: 1, turnId: "t1", startedAt: 500, activeMs: 300 }),
      user({ rowId: 2, turnId: "t1" }),
      user({ rowId: 3, turnId: "t2", text: "second" }),
      tool({ rowId: 4, turnId: "t1" }),
      text({ rowId: 5, turnId: "t2" }),
    ]);
    expect(units.map((u) => u.turnId)).toEqual(["t1", "t2"]);
    expect(units.map((u) => u.key)).toEqual(["t1", "t2"]);
    expect(units[0]!.assistantWorkRows.map((r) => r.rowId)).toEqual([4]);
    expect(units[0]!.startedAt).toBe(500);
    expect(units[0]!.workStatus).toEqual({ state: "completed", durationMs: 300 });
    expect(units[1]!.isLastTurn).toBe(true);
    expect(units[0]!.isLastTurn).toBe(false);
  });

  it("header 是权威：已完成主轮不被同轮 running 工具重新推成 running；controlOnly 恒非运行且空轮被丢弃", () => {
    const [done] = unitsOf([
      header({ rowId: 1, state: "completedSuccess" }),
      tool({ rowId: 2, status: "running" }),
    ]);
    expect(done!.isRunning).toBe(false);
    const [running] = unitsOf([header({ rowId: 1, state: "running" }), user({ rowId: 2 })]);
    expect(running!.isRunning).toBe(true);
    expect(unitsOf([header({ rowId: 1, state: "running", executionKind: "controlOnly" })])).toEqual(
      [],
    );
  });

  it("无 header 时按工作行推运行态，终态 sessionPhase 压制；backgrounded 不阻塞", () => {
    const cases: Array<[ConversationRow[], boolean]> = [
      [[tool({ rowId: 2, status: "pendingApproval" })], true],
      [[tool({ rowId: 2, status: "running", backgrounded: true })], false],
      [[tool({ rowId: 2, status: "inputStreaming" })], true],
      [[reasoning({ rowId: 2, state: "streaming", text: "…" })], true],
      [[subagent({ rowId: 2, status: "running" })], true],
      [[subagent({ rowId: 2, status: "running", backgrounded: true })], false],
      [
        [
          marker({
            rowId: 2,
            lane: "assistantWork",
            marker: { type: "compact", origin: "auto", status: "running" },
          }),
        ],
        true,
      ],
    ];
    for (const [rows, expected] of cases) {
      expect(unitsOf(rows)[0]?.isRunning ?? false).toBe(expected);
    }
    const terminal = unitsOf([tool({ rowId: 2, status: "running" })], {
      sessionPhase: "completedSuccess" as never,
    });
    expect(terminal[0]!.isRunning).toBe(false);
  });

  it("不可见行从工作区与 renderRows 剔除：空 reasoning、EnterPlanMode、流式 DeferredToolCall、同模型 modelChange", () => {
    const units = unitsOf([
      user({ rowId: 2 }),
      reasoning({ rowId: 3, text: "  " }),
      tool({ rowId: 4, toolName: "EnterPlanMode" }),
      tool({ rowId: 5, toolName: "DeferredToolCall", status: "inputStreaming" }),
      tool({ rowId: 6, toolName: "DeferredToolCall", status: "running" }),
      marker({
        rowId: 7,
        lane: "lightBoundary",
        marker: {
          type: "modelChange",
          fromProvider: "p",
          fromModel: "m",
          toProvider: "p",
          toModel: "m",
          toThought: "t",
        },
      }),
    ]);
    expect(units).toHaveLength(1);
    expect(units[0]!.assistantWorkRows.map((r) => r.rowId)).toEqual([6]);
    expect(units[0]!.renderRows.map((r) => r.rowId)).toEqual([2, 6]);
  });
});

describe("render units 边界行分流", () => {
  it("modelChange 轻边界独立到 leadingBoundaryRows，不进 assistantWorkRows/flow", () => {
    const light = marker({
      rowId: 2,
      lane: "lightBoundary",
      marker: {
        type: "modelChange",
        fromProvider: "p",
        fromModel: "old",
        toProvider: "p",
        toModel: "new",
        toThought: "t",
      },
    });
    const [unit] = unitsOf([light, user({ rowId: 3 }), tool({ rowId: 4 })]);
    expect(unit!.leadingBoundaryRows).toEqual([light]);
    expect(unit!.assistantWorkRows.map((r) => r.rowId)).toEqual([4]);
    expect(flowRowIds(unit!)).not.toContain(2);
    // 仅轻边界的轮也保留。
    expect(unitsOf([light])).toHaveLength(1);
  });

  it("纯 marker 轮是 timelineOnly：无 flow、无历史展开", () => {
    const [unit] = unitsOf([
      marker({ rowId: 2, marker: { type: "goalSet", objective: "g" } }),
      marker({ rowId: 3, marker: { type: "retryNotice", attempt: 2, reasonCode: "x" } }),
    ]);
    expect(unit!.timelineOnly).toBe(true);
    expect(unit!.flowItems.map((i) => i.kind)).toEqual(["assistantWork"]);
    expect(unit!.flowItems[0]).toMatchObject({ rows: expect.any(Array) });
    expect(unit!.flowItems.flatMap((i) => ("rows" in i ? i.rows : []))).toHaveLength(2);
    expect(unit!.assistantHistoryDefaultOpen).toBe(false);
    expect(unit!.assistantWorkRows).toHaveLength(2);
  });

  it("只有连续轮尾后缀（turnTailBoundary/artifact）进 tail；中段同类行留在流内", () => {
    const midTail = marker({ rowId: 3, lane: "turnTailBoundary" });
    const endTail = marker({ rowId: 6, lane: "turnTailBoundary" });
    const endArt = artifact({ rowId: 7 });
    const [unit] = unitsOf([
      user({ rowId: 2 }),
      midTail,
      tool({ rowId: 4 }),
      text({ rowId: 5 }),
      endTail,
      endArt,
    ]);
    expect(unit!.assistantTailRows.map((r) => r.rowId)).toEqual([6, 7]);
    expect(flowRowIds(unit!)).toContain(3);
    expect(unit!.latestAssistantTextRow?.rowId).toBe(5);
  });

  it("Browser 轮尾截图抽到 browserTurnEndRows，不进 flow，但 renderRows 平面视图保留全序", () => {
    const shot = tool({
      rowId: 5,
      toolName: "node_repl",
      display: { kind: "node_repl_images", source: "browser_turn_end" } as never,
    });
    const [unit] = unitsOf([user({ rowId: 2 }), tool({ rowId: 3 }), shot, text({ rowId: 6 })]);
    expect(unit!.browserTurnEndRows).toEqual([shot]);
    // assistantWorkRows 是行归属平面（含截图行），flow 才是渲染序（截图被摘出）。
    expect(unit!.assistantWorkRows.map((r) => r.rowId)).toEqual([3, 5, 6]);
    expect(unit!.renderRows.map((r) => r.rowId)).toEqual([2, 3, 5, 6]);
    expect(flowRowIds(unit!)).not.toContain(5);
  });
});

describe("render units 最终正文与展开规则", () => {
  it("带 canFork 的正文优先于末行正文成为 action 锚点，其后正文进 following", () => {
    const first = text({ rowId: 3, actions: { canFork: true } });
    const [unit] = unitsOf([user({ rowId: 2 }), tool({ rowId: 4 }), first, text({ rowId: 5 })]);
    expect(unit!.latestAssistantTextRow).toBe(first);
    expect(unit!.assistantTextRows.map((r) => r.rowId)).toEqual([3, 5]);
    expect(unit!.assistantFollowingRows.map((r) => r.rowId)).toEqual([5]);
    const textItem = unit!.flowItems.find((i) => i.kind === "assistantText");
    expect(textItem).toMatchObject({ latest: true });
  });

  it("运行中无 action 时最终正文兜底不成立；完成且末流为正文才兜底", () => {
    const running = unitsOf([
      header({ rowId: 1, state: "running" }),
      user({ rowId: 2 }),
      text({ rowId: 3, state: "streaming" }),
    ])[0]!;
    expect(running.latestAssistantTextRow).toBeUndefined();
    const doneNoText = unitsOf([user({ rowId: 2 }), tool({ rowId: 3 })])[0]!;
    expect(doneNoText.latestAssistantTextRow).toBeUndefined();
    expect(doneNoText.assistantHistoryDefaultOpen).toBe(true);
  });

  it("异常终态（failed/interrupted header 或 error phase）强制展开历史，即便有最终正文", () => {
    const failed = unitsOf([
      header({ rowId: 1, state: "failed" }),
      user({ rowId: 2 }),
      tool({ rowId: 3 }),
      text({ rowId: 4, state: "failed" }),
    ])[0]!;
    expect(failed.assistantHistoryDefaultOpen).toBe(true);
    expect(failed.workStatus?.state).toBe("failed");
    const coldError = unitsOf([user({ rowId: 2 }), tool({ rowId: 3 }), text({ rowId: 4 })], {
      sessionPhase: "error" as never,
    })[0]!;
    expect(coldError.assistantHistoryDefaultOpen).toBe(true);
    const normal = unitsOf([user({ rowId: 2 }), tool({ rowId: 3 }), text({ rowId: 4 })])[0]!;
    expect(normal.assistantHistoryDefaultOpen).toBe(false);
  });

  it("hook 行独立承载：executed 的 hook 单独成轮保留，未执行的纯 hook 轮被丢弃", () => {
    const ran = hook({
      rowId: 3,
      executions: [
        {
          hookRunId: "r",
          hookIndex: 0,
          didExecute: true,
          state: "completed",
          displayName: "h",
          sourceKind: "user",
          startedAt: 1,
        },
      ],
    });
    const [unit] = unitsOf([ran]);
    expect(unit!.hookInvocations).toEqual([ran]);
    expect(unit!.assistantWorkRows).toEqual([]);
    expect(unit!.flowItems).toEqual([]);
    expect(
      unitsOf([hook({ rowId: 3, executions: [{ ...ran.executions[0]!, didExecute: false }] }!)]),
    ).toEqual([]);
  });
});

describe("workflowLaunch 轮", () => {
  const launch = { runId: "run-1", toolCallId: "launch-1", name: "wf" };

  it("header 权威元数据在场时启动用户行不可见、轮仍保留", () => {
    const [unit] = unitsOf([
      header({ rowId: 1, origin: "workflowLaunch", workflowLaunch: launch as never }),
      user({
        rowId: 2,
        origin: "workflowLaunch",
        workflowLaunch: launch as never,
        text: "launch it",
      }),
    ]);
    expect(unit!.workflowLaunch).toEqual(launch);
    expect(unit!.visibleUserInputs).toEqual([]);
    expect(unit!.flowItems).toEqual([]);
  });

  it("header 无元数据时回落用户行元数据；普通轮带元数据不隐藏用户行", () => {
    const [fallback] = unitsOf([
      header({ rowId: 1, origin: "workflowLaunch" }),
      user({ rowId: 2, origin: "workflowLaunch", workflowLaunch: launch as never }),
    ]);
    expect(fallback!.workflowLaunch).toEqual(launch);
    expect(fallback!.visibleUserInputs).toEqual([]);

    const [plain] = unitsOf([
      header({ rowId: 1, origin: "userInput" }),
      user({ rowId: 2, origin: "realUser", workflowLaunch: launch as never }),
    ]);
    expect(plain!.workflowLaunch).toBeUndefined();
    expect(plain!.visibleUserInputs).toHaveLength(1);
  });
});

describe("selector 缓存与尾轮分区", () => {
  it("同分区重复调用复用 unit 引用；尾轮变化不换历史引用；新增尾轮使历史末项取消 last", () => {
    const select = createConversationTurnRenderUnitsSelector();
    const histRows: ConversationRow[] = [
      header({ rowId: 1, turnId: "t1" }),
      user({ rowId: 2, turnId: "t1" }),
      text({ rowId: 3, turnId: "t1" }),
    ];
    const p1 = select({ history: histRows, tail: [] }, { nowMs: 1000 });
    const p2 = select({ history: histRows, tail: [] }, { nowMs: 1000 });
    expect(p2.history).toBe(p1.history);
    expect(p1.history[0]!.isLastTurn).toBe(true);

    const tailRows: ConversationRow[] = [user({ rowId: 4, turnId: "t2", text: "next" })];
    const p3 = select({ history: histRows, tail: tailRows }, { nowMs: 1000 });
    // 无尾轮时历史末项被收口为 last（复制品）；尾轮出现后回到归一化版本，语义为非 last。
    expect(p3.history[0]!.isLastTurn).toBe(false);
    expect(p3.tail[0]!.isLastTurn).toBe(true);
    expect(p3.tail[0]!.turnId).toBe("t2");

    // 尾轮变成可丢弃的空 controlOnly 轮时，历史末项重新成为最后一轮（引用可变、语义恢复）。
    const p4 = select(
      {
        history: histRows,
        tail: [header({ rowId: 5, turnId: "t3", executionKind: "controlOnly", state: "running" })],
      },
      { nowMs: 1000 },
    );
    expect(p4.tail).toEqual([]);
    expect(p4.history[0]!.isLastTurn).toBe(true);
  });

  it("空输入 → 空分区；仅 header 的运行轮保留、完成轮丢弃", () => {
    const select = createConversationTurnRenderUnitsSelector();
    expect(select({ history: [], tail: [] })).toEqual({ history: [], tail: [] });
    expect(unitsOf([header({ rowId: 1, state: "running" })])).toHaveLength(1);
    expect(unitsOf([header({ rowId: 1, state: "completedSuccess" })])).toEqual([]);
  });
});

describe("splitConversationTimelineLiveTail", () => {
  const fake = (key: string) => ({ key }) as never;

  it("尾轮唯一时历史引用不变；多尾轮只抽最后一轮进 live tail", () => {
    const h1 = fake("h1");
    const t1 = fake("t1");
    const t2 = fake("t2");
    const single = splitConversationTimelineLiveTail({ history: [h1], tail: [t1] });
    expect(single.virtualizedUnits).toEqual([h1]);
    expect(single.liveUnit).toBe(t1);
    expect(single.liveUnitIndex).toBe(1);

    const multi = splitConversationTimelineLiveTail({ history: [h1], tail: [t1, t2] });
    expect(multi.virtualizedUnits).toEqual([h1, t1]);
    expect(multi.liveUnit).toBe(t2);
    expect(multi.liveUnitIndex).toBe(2);
  });

  it("无尾轮时从历史尾抽 live；全空时 live 为 null 且虚拟列表即历史", () => {
    const h1 = fake("h1");
    const h2 = fake("h2");
    const fromHistory = splitConversationTimelineLiveTail({ history: [h1, h2], tail: [] });
    expect(fromHistory.virtualizedUnits).toEqual([h1]);
    expect(fromHistory.liveUnit).toBe(h2);
    expect(fromHistory.liveUnitIndex).toBe(1);

    expect(splitConversationTimelineLiveTail({ history: [], tail: [] })).toEqual({
      virtualizedUnits: [],
      liveUnit: null,
      liveUnitIndex: null,
    });
    // 空历史 + 多尾轮：除最后一轮外全部虚拟化。
    const t1 = fake("t1");
    const t2 = fake("t2");
    const onlyTail = splitConversationTimelineLiveTail({ history: [], tail: [t1, t2] });
    expect(onlyTail.virtualizedUnits).toEqual([t1]);
    expect(onlyTail.liveUnitIndex).toBe(1);
  });
});
