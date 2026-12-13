import { createUuid } from "./uuid.js";
import type { TraceId } from "./zcode-task-types-core.js";

/** 创建 ZCode session 级观测 traceId；后续 prompt 只继承，不重新生成。 */
export function createSessionTraceId(): TraceId {
  return createUuid();
}

/** workspace 级 ZCode 初始化状态 */
export type ZCodeWorkspaceInitStatus = "idle" | "initializing" | "ready" | "failed";

export interface ZCodeError {
  code: string;
  message: string;
  traceId?: TraceId;
  taskId?: string;
}
