import type { SubagentRow, WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import { nativeChildTerminalStatus, nativeRecord } from "./omp-native-events.js";
import { deliveredTaskFailure } from "./omp-task-failure.js";

export type EvalWorker = Pick<
  SubagentRow,
  "createdAt" | "subagentType" | "actualModel" | "endedAt" | "status"
> & { agentId: string };

export function applyBackgroundTaskResults(
  rows: WireConversationRow[],
  pending: Map<string, number | null>,
  workerRows: ReadonlyMap<string, number> | undefined,
  jobs: unknown,
  content: unknown,
  endedAt: number,
) {
  if (!Array.isArray(jobs)) return;
  // 交付的结构化作业 ID 才能配对；模型消息中的同名结果不是终态证据。
  for (const value of jobs) {
    const job = nativeRecord(value);
    if (job?.type !== "task" || typeof job.agentId !== "string" || typeof job.jobId !== "string")
      continue;
    const status =
      job.status === "cancelled"
        ? "cancelled"
        : typeof job.status === "string"
          ? nativeChildTerminalStatus(job.status)
          : undefined;
    if (!status) continue;
    const workerIndex = workerRows?.get(job.agentId);
    if (workerIndex !== undefined) {
      // SDK 的 eval.agent 使用代理 ID，工作池复用代理时每一轮另有 -bN 作业 ID。
      const worker = rows[workerIndex];
      if (
        worker?.kind !== "subagent" ||
        endedAt < worker.createdAt ||
        (worker.endedAt !== undefined && endedAt <= worker.endedAt) ||
        (job.jobId !== job.agentId &&
          !(job.jobId.startsWith(`${job.agentId}-`) &&
            /^[bt][1-9][0-9]*$/.test(job.jobId.slice(job.agentId.length + 1))))
      )
        continue;
      rows[workerIndex] = { ...worker, status, endedAt };
      continue;
    }
    if (job.jobId !== job.agentId) continue;
    const rowId = pending.get(job.agentId);
    if (rowId == null) continue;
    const child = rows[rowId];
    if (child?.kind !== "subagent") continue;
    if (child.status === "failed" && status !== "failed") continue;
    const failureReason =
      status === "failed"
        ? (child.failureReason ?? deliveredTaskFailure(job.agentId, content))
        : undefined;
    rows[rowId] = { ...child, status, endedAt, failureReason };
    pending.set(job.agentId, null);
  }
}
