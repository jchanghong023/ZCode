import { describe, expect, it } from "bun:test";
import type { WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import { applyBackgroundTaskResults } from "../../../packages/server/src/production/omp-worker-history.js";

const subagent = (over: Record<string, unknown>): WireConversationRow =>
  ({
    kind: "subagent",
    rowId: 0,
    turnId: "t",
    createdAt: 10,
    createdAtSeq: 0,
    agentId: "c1",
    subagentType: "task",
    summaryText: "",
    status: "unknown",
    ...over,
  }) as WireConversationRow;

describe("applyBackgroundTaskResults", () => {
  it("非数组 jobs 与非 task 作业不改行", () => {
    const rows = [subagent({})];
    const before = JSON.stringify(rows);
    applyBackgroundTaskResults(rows, new Map([["c1", 0]]), undefined, "nope", "", 100);
    applyBackgroundTaskResults(
      rows,
      new Map([["c1", 0]]),
      undefined,
      [{ type: "bash", jobId: "c1", agentId: "c1", status: "completed" }],
      "",
      100,
    );
    applyBackgroundTaskResults(
      rows,
      new Map([["c1", 0]]),
      undefined,
      [{ type: "task", jobId: "c1", agentId: "c1", status: "running" }],
      "",
      100,
    );
    applyBackgroundTaskResults(
      rows,
      new Map([["c1", 0]]),
      undefined,
      [null, { type: "task" }],
      "",
      100,
    );
    expect(JSON.stringify(rows)).toBe(before);
  });

  it("pending 子行按精确 jobId 结算：取消、失败原因与登记清除", () => {
    const rows = [subagent({})];
    const pending = new Map<string, number | null>([["c1", 0]]);
    applyBackgroundTaskResults(
      rows,
      pending,
      undefined,
      [{ type: "task", jobId: "c1", agentId: "c1", status: "failed" }],
      '<task-result id="c1" status="failed">\n<output>\nModel not found: x\n</output>',
      500,
    );
    expect(rows[0]).toMatchObject({
      status: "failed",
      endedAt: 500,
      failureReason: "modelUnavailable",
    });
    expect(pending.get("c1")).toBeNull();
    // 已结算行不再被后续成功覆盖
    applyBackgroundTaskResults(
      rows,
      pending,
      undefined,
      [{ type: "task", jobId: "c1", agentId: "c1", status: "completed" }],
      "",
      600,
    );
    expect(rows[0]).toMatchObject({ status: "failed" });
    // 失败行改失败可补原因，但不降级为成功（pending 已 null 时直接跳过）
    expect(pending.get("c1")).toBeNull();
  });

  it("未登记的 agentId 与 jobId 不匹配的作业不结算", () => {
    const rows = [subagent({})];
    const pending = new Map<string, number | null>([["c1", 0]]);
    applyBackgroundTaskResults(
      rows,
      pending,
      undefined,
      [
        { type: "task", jobId: "other", agentId: "c1", status: "completed" },
        { type: "task", jobId: "ghost", agentId: "ghost", status: "completed" },
      ],
      "",
      100,
    );
    expect(rows[0]).toMatchObject({ status: "unknown" });
    expect(pending.get("c1")).toBe(0);
  });

  it("workerRows 路径：批次号需为 -bN/-tN，时间不早于创建且不重复结算同一时刻", () => {
    const rows = [subagent({ agentId: "pool-1", createdAt: 10, status: "unknown" })];
    const workerRows = new Map([["pool-1", 0]]);
    const job = (jobId: string, endedAt: number, status = "completed") =>
      applyBackgroundTaskResults(
        rows,
        new Map(),
        workerRows,
        [{ type: "task", jobId, agentId: "pool-1", status }],
        "",
        endedAt,
      );
    job("pool-1-x1", 100);
    expect(rows[0]).toMatchObject({ status: "unknown" });
    job("pool-1-b0", 100);
    expect(rows[0]).toMatchObject({ status: "unknown" });
    job("pool-1-b1", 5);
    expect(rows[0]).toMatchObject({ status: "unknown" });
    job("pool-1-b1", 100);
    expect(rows[0]).toMatchObject({ status: "success", endedAt: 100 });
    // 同一时刻重复交付被守卫挡住（endedAt 不得超过已记录 endedAt）
    job("pool-1-b2", 100, "cancelled");
    expect(rows[0]).toMatchObject({ status: "success" });
    job("pool-1-t2", 200, "cancelled");
    expect(rows[0]).toMatchObject({ status: "cancelled", endedAt: 200 });
  });

  it("取消状态直接映射，worker 行下标失效时不改行", () => {
    const rows = [subagent({ agentId: "c1" })];
    const pending = new Map<string, number | null>([["c1", 0]]);
    applyBackgroundTaskResults(
      rows,
      pending,
      undefined,
      [{ type: "task", jobId: "c1", agentId: "c1", status: "cancelled" }],
      "",
      42,
    );
    expect(rows[0]).toMatchObject({ status: "cancelled", endedAt: 42 });
    const rows2 = [subagent({ agentId: "pool", createdAt: 1 })];
    applyBackgroundTaskResults(
      rows2,
      new Map(),
      new Map([["pool", 9]]),
      [{ type: "task", jobId: "pool", agentId: "pool", status: "completed" }],
      "",
      10,
    );
    expect(rows2[0]).toMatchObject({ status: "unknown" });
  });
});

