export type ZCodeBackgroundTaskControlStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "killed"
  | "lost";

export interface ZCodeBackgroundTaskControlItem {
  jobId: string;
  toolCallId?: string;
  command: string;
  taskKind: "agent" | "bash";
  cancellable?: boolean;
  title?: string;
  status: ZCodeBackgroundTaskControlStatus;
  startedAt?: number;
  elapsedMs?: number;
  pid?: number;
  stdoutTail?: string;
  stderrTail?: string;
  outputTail?: string;
  raw?: unknown;
}

export function getZCodeBackgroundTaskControlItemElapsedMs(
  job: ZCodeBackgroundTaskControlItem,
  now = Date.now(),
): number {
  const elapsedFromStart =
    job.startedAt !== undefined ? Math.max(0, now - job.startedAt) : undefined;
  return Math.max(elapsedFromStart ?? 0, job.elapsedMs ?? 0);
}
