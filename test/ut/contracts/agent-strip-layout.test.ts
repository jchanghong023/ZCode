import { expect, it } from "bun:test";
import { orderAgents, visibleAgentCount } from "../../../packages/ui/src/v4/agentStripLayout.js";
import {
  actualChildModel,
  modelFromChildEvent,
} from "../../../packages/server/src/production/omp-native-events.js";
import { subagentRowSchema } from "@zcode/shared/zcode-protocol-v4";

it("全部恰好放下时不预留菜单，收窄时计入实际计数宽度", () => {
  expect(visibleAgentCount(300, [100, 100, 100], [60, 60, 60])).toBe(3);
  expect(visibleAgentCount(299, [100, 100, 100], [60, 60, 60])).toBe(2);
  expect(visibleAgentCount(160, [100, 100, 100], [60, 60, 60])).toBe(1);
  expect(visibleAgentCount(159, [100, 100, 100], [60, 60, 60])).toBe(0);
  const more = [...Array<number>(9).fill(60), 72, 72];
  expect(visibleAgentCount(171, Array<number>(11).fill(100), more)).toBe(0);
  expect(visibleAgentCount(172, Array<number>(11).fill(100), more)).toBe(1);
  expect(visibleAgentCount(260, Array<number>(11).fill(100), more)).toBe(2);
  expect(visibleAgentCount(260, [120, ...Array<number>(10).fill(100)], more)).toBe(1);
});

it("相同名称按分配区分，选中和运行优先，不重复不遗漏", () => {
  const input = ["success", "running", "running", "failed"].map((status, index) => ({
    label: "task",
    id: String(index),
    status,
  }));
  const ordered = orderAgents(input, "3");
  expect(ordered.map((item) => item.id)).toEqual(["3", "1", "2", "0"]);
  expect(orderAgents(input, null).map((item) => item.id)).toEqual(["1", "2", "0", "3"]);
  expect(orderAgents(input, "2").map((item) => item.id)).toEqual(["2", "1", "0", "3"]);
});

it("旧行或未启动任务可无模型，空模型拒绝", () => {
  const row = {
    kind: "subagent",
    rowId: 1,
    turnId: "a",
    createdAt: 1,
    createdAtSeq: 1,
    subagentType: "task",
    status: "failed",
    summaryText: "",
  };
  expect(subagentRowSchema.safeParse(row).success).toBe(true);
  expect(subagentRowSchema.safeParse({ ...row, actualModel: " " }).success).toBe(false);
  expect(subagentRowSchema.parse({ ...row, actualModel: "flash-v4.1" }).actualModel).toBe(
    "flash-v4.1",
  );
});

it("按子会话消息顺序取最近执行模型，不取分配、辅助调用、工具或路由", () => {
  const other = [
    { role: "user", model: "configured" },
    { role: "model_usage", model: "title" },
  ];
  expect(actualChildModel(other)).toBeUndefined();
  expect(
    modelFromChildEvent({ type: "task_started", resolvedModel: "configured" }),
  ).toBeUndefined();
  expect(
    modelFromChildEvent({
      type: "model_usage",
      purpose: "task-label",
      message: { role: "assistant", model: "title" },
    }),
  ).toBeUndefined();
  expect(
    modelFromChildEvent({ type: "message_start", message: { role: "assistant", model: "flash" } }),
  ).toBe("flash");
  expect(
    actualChildModel([
      { role: "assistant", model: "first" },
      { role: "assistant", model: "second" },
      ...other,
    ]),
  ).toBe("second");
  expect(
    actualChildModel([{ role: "assistant", model: "https://example.invalid/model" }]),
  ).toBeUndefined();
});
