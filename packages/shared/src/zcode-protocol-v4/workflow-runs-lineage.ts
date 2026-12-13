// lineage 字段的读法：reducer 从进度载荷上
// 搬运 `resumedFrom` / `supersededBy` 与停止原因时用的两个窄读器。单独成文件是因为 reducer 本体已顶到
// oxlint 的 400 行上限。

import { WORKFLOW_RUN_STOP_REASONS } from "./workflow-observation-display.js";
import { nonEmptyString } from "./workflow-runs-entries.js";
import type { WorkflowRunState } from "./workflow-runs.js";

/** `workflowRunSchema` 的 `runId` / `resumedFrom` / `supersededBy` 在 schema 上的上界。 */
const MAX_RUN_ID_LENGTH = 128;

/**
 * 载荷上的 run id 字段：界内的非空字符串才算在场。超界整条丢弃而不是截断——与
 * {@link boundedSessionId} 同理，一个被砍短的 run id 指向另一个 run；原样写进 state 则会让
 * 渲染端拒掉整帧。空串语义复用 `nonEmptyString`，不在两处各写一遍。
 */
export function readRunIdField(value: unknown): string | undefined {
  const text = nonEmptyString(value);
  return text !== undefined && text.length <= MAX_RUN_ID_LENGTH ? text : undefined;
}

/** 载荷上的停止原因：白名单之外（老 CLI 不认识的新词、或损坏的载荷）读作缺席，而不是整帧被丢。 */
export function readWorkflowRunStopReason(value: unknown): WorkflowRunState["stopReason"] {
  return typeof value === "string" &&
    (WORKFLOW_RUN_STOP_REASONS as readonly string[]).includes(value)
    ? (value as WorkflowRunState["stopReason"])
    : undefined;
}
