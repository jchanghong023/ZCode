import { describe, expect, it } from "bun:test";
import type { SubagentRow, ToolCallRow } from "@zcode/shared/zcode-protocol-v4";
import {
  canExpandAgentBlock,
  getAgentPrompt,
  getAssignedAgentWork,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/agentHelpers.js";
import {
  buildAssistantWorkRenderItems,
  groupTurnTools,
} from "../../../packages/ui/src/v4/conversationAssistantWorkItems.js";

describe("agent card disclosure gate", () => {
  it("活动正文为空但有 prompt 或子工具调用时仍展开", () => {
    expect(canExpandAgentBlock(undefined, "检查版图差异", 0)).toBe(true);
    expect(canExpandAgentBlock("", undefined, 1)).toBe(true);
    expect(canExpandAgentBlock(undefined, undefined, 0)).toBe(false);
  });

  it("原有活动入口不受影响", () => {
    expect(canExpandAgentBlock("已收到子智能体回传", undefined, 0)).toBe(true);
  });

  it("实际 prompt 字段可直接作为可展开内容", () => {
    const prompt = getAgentPrompt({
      input: { prompt: "AIReq E2E prompt proof" },
    } as Parameters<typeof getAgentPrompt>[0]);
    expect(prompt).toBe("AIReq E2E prompt proof");
    expect(canExpandAgentBlock(undefined, prompt, 0)).toBe(true);
  });
});

it("按实际分配 ID 读取任务，不按并行输入顺序或名称前缀分配", () => {
  const input = {
    tasks: [
      { name: "Index", task: "回填索引" },
      { name: "Review", steps: ["检查结果", "汇总差异"] },
    ],
  };
  expect(getAssignedAgentWork(input, "Review")).toBe("1. 检查结果\n2. 汇总差异");
  expect(getAssignedAgentWork(input, "Index")).toBe("回填索引");
  expect(getAssignedAgentWork(input, "Index-2")).toBeUndefined();
  expect(
    getAssignedAgentWork({ tasks: [input.tasks[0], input.tasks[0]] }, "Index"),
  ).toBeUndefined();
});

function spawnRow(rowId: number, toolCallId: string, toolName = "task"): ToolCallRow {
  return {
    kind: "toolCall",
    rowId,
    turnId: "turn",
    createdAt: 1,
    createdAtSeq: 1,
    toolCallId,
    toolName,
    status: "success",
    inputText: "",
  };
}

it("同轮跨段等待只占最后一行，不吞掉中间工作、失败、取消或其他轮次", () => {
  const first = spawnRow(1, "a", "wait");
  const work = spawnRow(2, "work", "read");
  const failed = { ...spawnRow(3, "b", "wait"), status: "error" as const };
  const stopped = { ...spawnRow(4, "c", "wait"), status: "cancelled" as const };
  const vibe = spawnRow(5, "d", "vibe_wait");
  const latest = { ...spawnRow(6, "e", "Wait"), status: "running" as const };
  const next = { ...spawnRow(7, "f", "wait"), turnId: "next" };
  const prior = [first, work, failed, stopped, vibe];
  const groups = groupTurnTools([...prior, latest, next]);
  expect(buildAssistantWorkRenderItems(prior, {}, groups).map(({ row }) => row.rowId)).toEqual([
    2, 3, 4, 5,
  ]);
  expect(buildAssistantWorkRenderItems([latest, next], {}, groups)).toMatchObject([
    { kind: "waitGroup", row: latest, waits: [first, latest] },
    { kind: "row", row: next },
  ]);
});

function childRow(rowId: number, values: Partial<SubagentRow>): SubagentRow {
  return {
    kind: "subagent",
    rowId,
    turnId: "turn",
    createdAt: 1,
    createdAtSeq: 1,
    subagentType: "scout",
    status: "unknown",
    summaryText: "",
    ...values,
  };
}

it("把异序到达的并行子代理按父调用配对，不把父分配成功当作子代理完成", () => {
  const task = spawnRow(1, "task");
  const vibe = spawnRow(2, "vibe", "vibe_spawn");
  const vibeChild = childRow(3, { parentToolCallId: "vibe", agentId: "Jade", status: "running" });
  const second = childRow(4, {
    parentToolCallId: "task",
    agentId: "Review",
    status: "failed",
    actualModel: "review-model",
    summaryText: "没有找到文件",
  });
  const first = childRow(5, {
    parentToolCallId: "task",
    agentId: "Index",
    status: "success",
    actualModel: "index-model",
    summaryText: "索引已回填",
  });
  const legacy = childRow(6, { status: "success" });
  const foreign = childRow(7, { turnId: "other", parentToolCallId: "task" });
  const pairs = groupTurnTools([task, vibe, vibeChild, second, first, legacy, foreign]);
  const items = buildAssistantWorkRenderItems([task, vibe], {}, pairs);
  expect(items[0]?.kind).toBe("taskGroup");
  expect(
    items.map(
      (item) =>
        (item.kind === "agentToolCall" || item.kind === "taskGroup") && [
          item.row.status,
          (item.kind === "taskGroup" ? item.children.get(item.row.rowId)! : item.subagentRows).map(
            (row) => [row.agentId, row.status, row.actualModel, row.summaryText],
          ),
        ],
    ),
  ).toEqual([
    [
      "success",
      [
        ["Review", "failed", "review-model", "没有找到文件"],
        ["Index", "success", "index-model", "索引已回填"],
      ],
    ],
    ["success", [["Jade", "running", undefined, ""]]],
  ]);
  // A later work segment consumes known deliveries but leaves unmatched rows available.
  expect(
    buildAssistantWorkRenderItems([vibeChild, second, first, legacy, foreign], {}, pairs).map(
      ({ row }) => row.rowId,
    ),
  ).toEqual([6, 7]);
});
