import type { AIReqRecentDiscussion, IAIReqService } from "@zcode/services/aireq";
import type { NativeRuntimeModel } from "./agent-models.js";
import type { BusinessOmpTurn } from "./workflow-state.js";

/** Business callbacks only; rows, attachments, topics and subscriptions remain with the native owner. */
export interface AIReqNativeBridge {
  /** Verify the session target and bind discussion configuration before an input. */
  assertNativeWritable(sessionId: string): void;
  prepareNativeInput(sessionId: string): void;
  prepareOmpTurn(sessionId: string, text: string): Promise<BusinessOmpTurn>;
  /** Session-creation binding snapshot; not current platform defaults. */
  getNativeBinding(sessionId: string): NativeRuntimeModel | undefined;
  /** Resolve the configured OMP directory for an accessible discussion, without preparing files. */
  getDiscussionSkillDirectory(sessionId: string): string | undefined;
  /** Canonical workspace for the published discussion, never a caller-supplied directory. */
  getDiscussionWorkspace(sessionId: string):
    | { path?: string; identity?: string; directory?: string }
    | undefined;
  /** Resolve a configured project workspace and its OMP directory for skill lookup. */
  getSkillWorkspace(workspace: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): { workspacePath: string; directory?: string } | undefined;
  /** Verify the published discussion or native draft target is still readable. */
  captureNativeReadPermission(sessionId: string): () => boolean;
  recentDiscussionTarget(
    sessionId: string,
  ): Omit<AIReqRecentDiscussion, "running" | "lastActivityAt" | "participated"> | undefined;
  /** Canonical published discussion ref only; never provisional drafts. */
  isPublishedNativeSession(sessionId: string): boolean;
  /** Immutable connection actor/client key, used by native attachment admission. */
  actorKey(): string;
}
export type { AIReqNativeReviewWork, BusinessOmpReview } from "./document-review.js";
export type AIReqOwner = IAIReqService & AIReqNativeBridge;
export { presenceIP } from "./presence.js";
export { openProduction, ProductionStore, type DeploymentZone } from "./production-store.js";
export { readOfflineProjectDirectories } from "./project-directory-claims.js";
export { fileTransfer } from "./handoff-sender.js";
export { companyTransferClient } from "./greene-transfer.js";
export { drainRedZoneImport, startRedZoneImport } from "./workflow.js";
export { setOmpDefaultModel } from "./agent-models.js";
export { AIReqService, getConnectionServices, registerAIReqConnection } from "./service.js";
export { withAIReqIdentity, validateAIReqIdentity } from "./identity.js";
export { productionSkillRoots } from "./published-skills.js";
export { readProjectDirectory } from "./workflow.js";

export { configureAIReqAdministrators } from "./system-allowlist.js";
