import type { AIReqDiscussionAgent } from "@zcode/services/aireq";
import type { NativeSessionRef } from "./workflow-state.js";

export const AIREQ_WORKSPACE_IDENTITY = "aireq-workspace";

export function sessionRef(
  projectId: string,
  irId: string,
  agent: AIReqDiscussionAgent,
): NativeSessionRef {
  return {
    projectId,
    irId,
    sessionId: `${projectId}-${irId}-ir-${agent}`,
    phase: agent,
  };
}
