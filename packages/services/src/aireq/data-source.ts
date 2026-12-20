import type { OriginalImage } from "@zcode/shared/aireq-original";
import type { AIReqPresenceSnapshot } from "./presence.js";
import type {
  AIReqAllowlist,
  AIReqDirectoryPerson,
  AIReqProjectRole,
  AIReqProjectRoleImportResult,
  AIReqAction,
  AIReqWorkflowTarget,
  AIReqWorkflowView,
  AIReqWorkflowResult,
  AIReqNativeSessionRef,
  AIReqRecentDiscussion,
  AIReqWorkspace,
  AIReqRemoteRepositoryInput,
  AIReqMaterialReadRequest,
  AIReqRestoreDocumentInput,
  AIReqDocumentValidation,
  AIReqObjectRef,
  AIReqRequirementDetails,
  AIReqEditableRequirementField,
  AIReqRequirementFieldEdit,
  AIReqRequirementEditReceipt,
  AIReqRequirementComment,
  AIReqProposalTablePreferences,
  AIReqRequirementListSyncReceipt,
  AIReqHandoffStatus,
  AIReqAcknowledgeBasisInput,
  AIReqRequirementBasis,
  AIReqTeamModels,
  AIReqTeamModelsInput,
  AIReqCreateRequirementInput,
  AIReqDeleteRequirementInput,
  AIReqRequirementMutationResult,
  AIReqRequirementDeleteResult,
  AIReqDocumentCommentPart,
} from "./types.js";

export interface AIReqBackendView {
  /** Opaque backend identity used to isolate browser preferences. */
  id: string;
}

export interface AIReqProjectServices {
  saveRepository?(input: AIReqRemoteRepositoryInput): Promise<void>;
  readDevelopmentRoot(projectId: string): string | undefined;
}
export interface AIReqPromptServices {
  read(): { saved: Record<string, string>; draft: Record<string, string>; revision: number };
  updateDraft(value: Record<string, string>): void;
  save(value: Record<string, string>, expectedRevision: number): void | Promise<void>;
}
export interface AIReqDataSource {
  readSystemAllowlist(): Promise<AIReqAllowlist>;
  importSystemAllowlist(
    bytes: Uint8Array,
    replace: boolean,
    revision: number,
  ): Promise<AIReqAllowlist>;
  exportSystemAllowlist(): Promise<Uint8Array>;
  importProjectRoleMembers(
    projectId: string,
    role: AIReqProjectRole,
    bytes: Uint8Array,
  ): Promise<AIReqProjectRoleImportResult>;
  searchDirectoryPeople(query: string): Promise<AIReqDirectoryPerson[]>;
  presence?: {
    read(): Promise<AIReqPresenceSnapshot>;
    subscribe(listener: (snapshot: AIReqPresenceSnapshot) => void): () => void;
  };
  clientId: string;
  backend?: AIReqBackendView;
  capabilities: {
    canSendToRedZone: boolean;
    canAccessCloudComments: boolean;
    canEditCloudRequirements: boolean;
    canDeleteCloudRequirements: boolean;
    canConfigureProjectRepository: boolean;
    workflowCommands: readonly AIReqAction["type"][];
  };
  initialProjectId?: string;
  refreshIdentity?(): Promise<void>;
  readWorkflow(target: AIReqWorkflowTarget): Promise<AIReqWorkflowView>;
  listRecentDiscussions(): Promise<AIReqRecentDiscussion[]>;
  refreshProjects(target: AIReqWorkflowTarget): Promise<AIReqWorkflowView>;
  readRequirementDetails(target: AIReqObjectRef): Promise<AIReqRequirementDetails>;
  createRequirement(input: AIReqCreateRequirementInput): Promise<AIReqRequirementMutationResult>;
  deleteRequirement(input: AIReqDeleteRequirementInput): Promise<AIReqRequirementDeleteResult>;
  readRequirementEditFields(target: AIReqObjectRef): Promise<AIReqEditableRequirementField[]>;
  editRequirementField(
    target: AIReqObjectRef,
    edit: AIReqRequirementFieldEdit,
  ): Promise<AIReqRequirementEditReceipt>;
  readRequirementImage(target: AIReqObjectRef, source: string): Promise<OriginalImage>;
  readRequirementComments(target: AIReqObjectRef): Promise<AIReqRequirementComment[]>;
  addRequirementComment(target: AIReqObjectRef, body: string): Promise<AIReqRequirementComment>;
  addRequirementDocumentComment(
    target: AIReqObjectRef,
    part: AIReqDocumentCommentPart,
  ): Promise<AIReqRequirementComment>;
  deleteRequirementComment(target: AIReqObjectRef, commentId: string): Promise<null>;
  syncRequirementList(): Promise<AIReqRequirementListSyncReceipt>;
  readHandoffStatus(): Promise<AIReqHandoffStatus>;
  acknowledgeBasis(input: AIReqAcknowledgeBasisInput): Promise<AIReqRequirementBasis>;
  readTeamModels(): Promise<AIReqTeamModels>;
  updateTeamModels(input: AIReqTeamModelsInput): Promise<AIReqTeamModels>;
  readProposalTablePreferences(): Promise<AIReqProposalTablePreferences | null>;
  saveProposalTablePreferences(
    preferences: AIReqProposalTablePreferences,
    initializeOnly?: boolean,
  ): Promise<AIReqProposalTablePreferences>;
  validateDocumentVersion(target: {
    projectId: string;
    irId: string;
  }): Promise<AIReqDocumentValidation>;
  restoreDocument(input: AIReqRestoreDocumentInput): Promise<void>;
  subscribeWorkflow(listener: () => void): () => void;
  command(
    action: AIReqAction,
    target: AIReqWorkflowTarget,
    revision: number,
  ): Promise<AIReqWorkflowResult>;
  resolveSession(
    view: AIReqWorkflowView,
    target: AIReqWorkflowTarget,
  ): AIReqNativeSessionRef | undefined;
  retryMaterial(request: AIReqMaterialReadRequest): Promise<boolean>;
  retrySession(target: AIReqWorkflowTarget, sessionId: string): Promise<void>;
  clearDiscussionHistory(
    target: AIReqWorkflowTarget,
    sessionId: string,
    logEpoch: string,
    seq: number,
  ): Promise<void>;
  resolveWorkspace(
    view: AIReqWorkflowView | undefined,
    target: AIReqWorkflowTarget,
  ): AIReqWorkspace;
  dispose(): void | Promise<void>;
  projects?: AIReqProjectServices;
  prompts?: AIReqPromptServices;
}
