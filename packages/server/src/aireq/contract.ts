import type { AIReqIdentity, AIReqRecentDiscussion, IAIReqService } from "@zcode/services/aireq";
import type { NativeRuntimeModel } from "./agent-models.js";
import type { BusinessOmpTurn } from "./workflow-state.js";

/** Business callbacks only; rows, attachments, topics and subscriptions remain with the native owner. */
export interface AIReqNativeBridge {
  /** Verify the session target (or private Skill design scope). */
  assertNativeWritable(sessionId: string): void;
  /** Bind discussion configuration; only private Skill design needs an execution actor. */
  prepareNativeInput(sessionId: string): AIReqIdentity | undefined;
  prepareOmpTurn(
    sessionId: string,
    text: string,
    skillDesignActor?: AIReqIdentity,
  ): Promise<BusinessOmpTurn>;
  /** Session-creation binding snapshot; not current platform defaults. */
  getNativeBinding(sessionId: string): NativeRuntimeModel | undefined;
  /** Resolve the configured OMP directory for an accessible discussion, without preparing files. */
  getDiscussionSkillDirectory(sessionId: string): string | undefined;
  /** Capture the identity for private sessions and verify the published discussion target. */
  captureNativeReadPermission(sessionId: string): () => boolean;
  recentDiscussionTarget(
    sessionId: string,
  ): Omit<AIReqRecentDiscussion, "running" | "lastActivityAt" | "participated"> | undefined;
  /** Canonical published discussion ref only; never provisional drafts or private Skill. */
  isPublishedNativeSession(sessionId: string): boolean;
  /** Immutable connection actor/client key, used by native attachment admission. */
  actorKey(): string;
}
export type { AIReqNativeReviewWork, BusinessOmpReview } from "./document-review.js";
export type AIReqOwner = IAIReqService & AIReqNativeBridge;
export { presenceIP } from "./presence.js";
export { openProduction, ProductionStore, type DeploymentZone } from "./production-store.js";
export { fileTransfer } from "./file-exchange.js";
export { startRedZoneImport } from "./workflow.js";
export { setOmpDefaultModel } from "./agent-models.js";
export { AIReqService, getConnectionServices, registerAIReqConnection } from "./service.js";
export { withAIReqIdentity, validateAIReqIdentity } from "./identity.js";
export { productionSkillRoots } from "./published-skills.js";
export {
  SKILL_DESIGN_SESSION_PREFIX,
  assertSkillSession,
  skillDesignWorkspaceIdentity,
} from "./skill-design.js";
export { readProjectDirectory } from "./workflow.js";
