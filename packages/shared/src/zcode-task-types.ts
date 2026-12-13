import { createUuid } from "./uuid.js";
import type { TraceId } from "./zcode-task-types-core.js";

/** 创建一次会话打开（session open）遥测的 traceId；当前作为 sessionOpenId 上报，不复用为 prompt trace。 */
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
