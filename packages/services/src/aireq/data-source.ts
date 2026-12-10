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
  AIReqSkillDesignDraft,
  AIReqSkillDesignDraftFields,
  AIReqSkillDesignPreview,
  AIReqSkillDesignSession,
  AIReqWorkspace,
  AIReqSkillSaveReceipt,
  AIReqRemoteRepositoryInput,
  AIReqMaterialReadRequest,
  AIReqDocumentValidation,
  AIReqObjectRef,
  AIReqRequirementDetails,
  AIReqEditableRequirementField,
  AIReqRequirementFieldEdit,
  AIReqRequirementEditReceipt,
  AIReqRequirementComment,
  AIReqProposalTablePreferences,
  AIReqRequirementListSyncReceipt,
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
export interface AIReqSkillDesignServices {
  readonly storage: { workspacePath: string; sharedSkillsDirectory: string };
  session(projectId: string): AIReqSkillDesignSession | Promise<AIReqSkillDesignSession>;
  read(sessionId: string): AIReqSkillDesignDraft | Promise<AIReqSkillDesignDraft>;
  saveDraft(sessionId: string, value: AIReqSkillDesignDraftFields): void | Promise<void>;
  subscribe(listener: (sessionId: string) => void): { dispose(): void };
  prompt(sessionId: string, value: AIReqSkillDesignDraftFields): string | Promise<string>;
  readPreview(
    sessionId: string,
  ): AIReqSkillDesignPreview | undefined | Promise<AIReqSkillDesignPreview | undefined>;
  listSkills(sessionId: string): string[] | Promise<string[]>;
  savePreview(
    sessionId: string,
    target: "project" | "user",
    expectedPreviewRevision: number,
    operationId: string,
  ): Promise<AIReqSkillSaveReceipt>;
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
    canConfigureProjectRepository: boolean;
    workflowCommands: readonly AIReqAction["type"][];
  };
  initialProjectId?: string;
  refreshIdentity?(): Promise<void>;
  readWorkflow(target: AIReqWorkflowTarget): Promise<AIReqWorkflowView>;
  listRecentDiscussions(): Promise<AIReqRecentDiscussion[]>;
  refreshProjects(target: AIReqWorkflowTarget): Promise<AIReqWorkflowView>;
  readRequirementDetails(target: AIReqObjectRef): Promise<AIReqRequirementDetails>;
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
    body: string,
  ): Promise<AIReqRequirementComment>;
  deleteRequirementComment(target: AIReqObjectRef, commentId: string): Promise<null>;
  syncRequirementList(): Promise<AIReqRequirementListSyncReceipt>;
  readProposalTablePreferences(): Promise<AIReqProposalTablePreferences | null>;
  saveProposalTablePreferences(
    preferences: AIReqProposalTablePreferences,
    initializeOnly?: boolean,
  ): Promise<AIReqProposalTablePreferences>;
  validateDocumentVersion(target: {
    projectId: string;
    irId: string;
  }): Promise<AIReqDocumentValidation>;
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
  skillDesign?: AIReqSkillDesignServices;
}
