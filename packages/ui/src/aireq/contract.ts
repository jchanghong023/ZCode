import type { IServiceAccessor } from "@zcode/services";
import type { AppTheme as Theme, IPlatformService } from "@zcode/shared";
import type { AIReqWorkflowTarget } from "@zcode/services/aireq";
import type { ReactNode } from "react";

// 本模块 UI 的具名业务 port；类型与纯派生仍由 services 公共契约唯一维护。
export type { IServiceAccessor } from "@zcode/services";
export type {
  AIReqAllowlist,
  AIReqDirectoryPerson,
  AIReqAction,
  AIReqPresenceSnapshot,
  AIReqDataSource,
  AIReqDiscussionAgent,
  AIReqDocumentConfirmation,
  AIReqDocumentRestoreBaseline,
  AIReqDocumentReview,
  AIReqDocumentSnapshot,
  AIReqDocumentVersion,
  AIReqIdentity,
  AIReqMaterialReadRequest,
  AIReqMaterialView,
  AIReqNativeSessionRef,
  AIReqRecentDiscussion,
  AIReqProject,
  AIReqProjectRole,
  AIReqProposalColumn,
  AIReqProposalTablePreferences,
  AIReqReleaseSummary,
  AIReqRemoteArgs,
  AIReqRemoteBootstrap,
  AIReqRemotePath,
  AIReqRemoteResult,
  AIReqRemoteWorkflow,
  AIReqRequirementCounts,
  AIReqRequirementListSyncReceipt,
  AIReqHandoffStatus,
  AIReqAcknowledgeBasisInput,
  AIReqRequirementBasis,
  AIReqTeamModelRole,
  AIReqTeamModels,
  AIReqTeamModelsInput,
  AIReqRequirementComment,
  AIReqRequirementDetails,
  AIReqRequirementOperation,
  AIReqObjectRef,
  AIReqEditableRequirementField,
  AIReqRequirementFieldEdit,
  AIReqRequirementEditReceipt,
  AIReqRequirementMutationResult,
  AIReqRequirementDeleteResult,
  AIReqCreateRequirementInput,
  AIReqDeleteRequirementInput,
  AIReqRequirementGroup,
  AIReqSystemRequirement,
  AIReqWorkflowResult,
  AIReqWorkflowTarget,
  AIReqWorkflowView,
} from "@zcode/services/aireq";
export {
  AIREQ_ALLOWLIST_UPLOAD_LIMIT,
  AIREQ_EMPLOYEE_ACCOUNT_PATTERN,
  AIREQ_EMPLOYEE_NUMBER_PATTERN,
  AIREQ_ROLE_ADMINISTRATOR,
  AIREQ_CONTRACT_VERSION,
  AIREQ_AGENT_DETAILS,
  AIREQ_AGENT_ROLES,
  AIREQ_CLOUD_PROPOSAL_COLUMNS,
  AIREQ_FULL_SYNC_INTERVAL_MINUTES,
  AIREQ_PROPOSAL_COLUMNS,
  AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH,
  confirmedDocumentContent,
  documentCommentParts,
  fileVersions,
  MATERIAL_KIND_LABELS,
  hasProjectRole,
  hasDevelopmentOrTestingRole,
  hasDevelopmentAccess,
  readSrDependencies,
  requirementMaterialName,
} from "@zcode/services/aireq";

export type { AIReqDocumentValidation, AIReqRestoreDocumentInput } from "@zcode/services/aireq";

/** SR 只在浏览器内定位文档，原生会话始终归属 IR。 */
export interface AIReqSelection extends AIReqWorkflowTarget {
  releaseId?: string;
  srId?: string;
}

/** 独立需求管理应用；普通业务身份每次显式传递，会话复用现有连接。 */
export interface AIReqApplicationProps {
  services: IServiceAccessor;
  platform: IPlatformService;
  clientId: string;
  connected: boolean;
  employeeAvatarUrlTemplate?: string;
  operator: { employeeNumber: string; leave(): void };
  /** Keep the discussion mounted after entry; only accepted top-bar clicks request a new draft. */
  freeDiscussion?: (active: boolean, newSessionKey: number, theme: Theme) => ReactNode;
}
export type AIReqMainView =
  | "chat"
  | "freeDiscussion"
  | "projectProgress"
  | "proposals"
  | "roles"
  | "allowlist";

/** Shared draft commands; the Settings page remains the only pending-navigation owner. */
export interface AIReqSettingsDraftActions {
  save(): boolean | Promise<boolean>;
  discard(): void;
  canSave?: boolean;
  canDiscard?: boolean;
  saveBlockedReason?: string;
}
