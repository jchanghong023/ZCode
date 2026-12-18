import { readdir, realpath } from "node:fs/promises";
import { relative } from "node:path";
import type { SubagentRow, WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import { readJournal, scoutId } from "./omp-child-journal.js";
import {
  actualChildModel,
  matchesParentJournal,
  nativeChildTerminalStatus,
  nativeRecord,
  scoutFile,
} from "./omp-native-events.js";
import { deliveredTaskFailure } from "./omp-task-failure.js";
import type { OmpSessionManager, SdkModules } from "./omp-sdk.js";
import type { OmpTuiMessage } from "./tui-chat-history.js";

export type EvalWorker = Pick<
  SubagentRow,
  "createdAt" | "subagentType" | "actualModel" | "endedAt" | "status"
> & { agentId: string };

type TeamJournalWorkers = Map<string, { row: EvalWorker; ownerId: string; running: boolean }>;

/** Only Team-scoped spawn records from this branch identify Team's direct workers. */
export function teamJournalWorkers(manager: OmpSessionManager, nativeId: string): TeamJournalWorkers {
  let team = false;
  const workers: TeamJournalWorkers = new Map();
  for (const entry of manager.getBranchView()) {
    if (entry.type === "mode_change")
      team = entry.mode === "vibe" && entry.data?.workModeId === "team";
    if (entry.type !== "custom" || entry.customType !== "vibe-session-lifecycle") continue;
    const event = entry.data;
    if (
      event?.version !== 1 ||
      event.parentSessionId !== nativeId ||
      typeof event.ownerId !== "string" ||
      typeof event.id !== "string" ||
      !scoutId.test(event.id)
    )
      continue;
    if (
      team &&
      event.action === "spawn" &&
      event.childSessionFile === `${event.id}.jsonl` &&
      typeof event.agent === "string" &&
      typeof event.createdAt === "number" &&
      Number.isFinite(event.createdAt)
    ) {
      workers.set(event.id, {
        ownerId: event.ownerId,
        running: false,
        row: {
          agentId: event.id,
          createdAt: event.createdAt,
          subagentType: event.agent,
          status: "unknown",
        },
      });
    } else {
      const worker = workers.get(event.id);
      if (worker?.ownerId !== event.ownerId) continue;
      if (event.action === "turn-started" || event.action === "turn-settled") {
        worker.running = event.action === "turn-started";
      } else if (event.action === "tombstone") {
        const failed = event.reason === "spawn-failed" || event.reason === "unrecoverable";
        // Exiting also retires idle workers; do not overwrite results they already delivered.
        if (failed || worker.running || event.reason === "explicit-kill") {
          worker.row.status = failed ? "failed" : "cancelled";
          const endedAt = Date.parse(entry.timestamp ?? "");
          if (Number.isFinite(endedAt)) worker.row.endedAt = endedAt;
        }
        worker.running = false;
      } else if (event.action === "tombstone-revoked" && event.reason === "mode-exit") {
        worker.row.status = "unknown";
        delete worker.row.endedAt;
      }
    }
  }
  return workers;
}

// 只对真实子日志中已确认的工作者匹配交付，不从模型文本、排队项或孤立回执创建名册条目。
export async function readOmpWorkers(
  sdk: SdkModules,
  file: string,
  nativeId: string,
  messages: readonly OmpTuiMessage[],
  teamWorkers: TeamJournalWorkers,
  priorRows?: readonly WireConversationRow[],
): Promise<EvalWorker[]> {
  const prior = new Map<string, SubagentRow>();
  for (const row of priorRows ?? [])
    if (row.kind === "subagent" && row.agentId && !row.parentToolCallId) prior.set(row.agentId, row);
  if (
    !prior.size &&
    !teamWorkers.size &&
    !messages.some(
      (message) =>
        message.role === "assistant" &&
        Array.isArray(message.content) &&
        message.content.some((block) => block.type === "toolCall" && block.name === "eval"),
    )
  )
    return [];

  const directory = file.slice(0, -".jsonl".length);
  const resolved = await realpath(directory).catch(() => undefined);
  if (!resolved || relative(directory, resolved)) return [];
  const files = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const workers: EvalWorker[] = [];
  for (const entry of files) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    const agentId = entry.name.slice(0, -".jsonl".length);
    if (!scoutId.test(agentId)) continue;
    const child = await readJournal(sdk, scoutFile(file, agentId)).catch(() => undefined);
    if (!child) continue;
    try {
      const header = child.getHeader();
      if (
        !header?.parentSession ||
        header.id === nativeId ||
        !(await matchesParentJournal(header.parentSession, nativeId, file).catch(() => false))
      )
        continue;
      const init = nativeRecord(child.getEntries().find((record) => record.type === "session_init"));
      const previous = prior.get(agentId);
      const team = teamWorkers.get(agentId)?.row;
      if (
        !init ||
        init.parentToolCallId !== undefined ||
        typeof init.agent !== "string" ||
        (team
          ? team.subagentType !== init.agent
          : !previous && !Array.isArray(init.workPoolYieldItems))
      )
        continue;
      const createdAt = previous?.createdAt ?? team?.createdAt ?? Date.parse(String(init.timestamp));
      if (!Number.isFinite(createdAt)) continue;
      const actualModel = actualChildModel(child.buildSessionContext({ transcript: true }).messages);
      workers.push({
        agentId,
        createdAt,
        subagentType: init.agent,
        actualModel: actualModel ?? previous?.actualModel,
        status:
          team && team.status !== "unknown"
            ? team.status
            : previous?.status === "running"
              ? "unknown"
              : previous?.status ?? "unknown",
        endedAt: team?.endedAt ?? previous?.endedAt,
      });
    } finally {
      await child.close();
    }
  }
  return workers.sort((a, b) => a.createdAt - b.createdAt);
}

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
