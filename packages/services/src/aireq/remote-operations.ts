import type { OriginalImage } from "@zcode/shared/aireq-original";
import type { AIReqPresenceSnapshot } from "./presence.js";
import type { AIReqBackendView, AIReqDataSource } from "./data-source.js";
import type {
  AIReqAllowlist,
  AIReqDirectoryPerson,
  AIReqProjectRole,
  AIReqProjectRoleImportResult,
  AIReqCommand,
  AIReqNativeSessionRef,
  AIReqMaterialReadRequest,
  AIReqDocumentValidation,
  AIReqWorkflowTarget,
  AIReqSkillDesignDraft,
  AIReqSkillDesignDraftFields,
  AIReqSkillDesignPreview,
  AIReqSkillDesignSession,
  AIReqWorkflowView,
  AIReqWorkflowResult,
  AIReqWorkspace,
  AIReqSkillSaveReceipt,
  AIReqRemoteRepositoryInput,
  AIReqObjectRef,
  AIReqRequirementDetails,
  AIReqEditableRequirementField,
  AIReqRequirementFieldEdit,
  AIReqRequirementEditReceipt,
  AIReqRequirementComment,
  AIReqProposalTablePreferences,
  AIReqRequirementListSyncReceipt,
} from "./types.js";
/** Typed operations on the existing binary Channel RPC. */
export const AIREQ_CONTRACT_VERSION = 49;
export type AIReqCommandTarget = Pick<AIReqWorkflowTarget, "projectId" | "irId">;
export interface AIReqRemoteWorkflow {
  view: AIReqWorkflowView;
  session?: AIReqNativeSessionRef;
  workspace: AIReqWorkspace;
}
export interface AIReqRemotePrompts {
  saved: Record<string, string>;
  revision: number;
}
interface Operation<A extends unknown[], R> {
  args: A;
  result: R;
}

/** 仅保留实际 RPC；提示词读取由 bootstrap 提供，本地读取端口不是远程操作。 */
export interface AIReqRemoteOperations {
  "allowlist.read": Operation<[], AIReqAllowlist>;
  "allowlist.import": Operation<
    [bytes: Uint8Array, replace: boolean, revision: number],
    AIReqAllowlist
  >;
  "allowlist.export": Operation<[], Uint8Array>;
  "projectRoles.import": Operation<
    [projectId: string, role: AIReqProjectRole, bytes: Uint8Array],
    AIReqProjectRoleImportResult
  >;
  "directory.searchPeople": Operation<[query: string], AIReqDirectoryPerson[]>;
  readPresence: Operation<[], AIReqPresenceSnapshot>;
  readWorkflow: Operation<[target: AIReqWorkflowTarget], AIReqRemoteWorkflow>;
  "projects.refreshSnapshot": Operation<[target: AIReqWorkflowTarget], AIReqRemoteWorkflow>;
  readRequirementDetails: Operation<[target: AIReqObjectRef], AIReqRequirementDetails>;
  "requirements.editableFields": Operation<
    [target: AIReqObjectRef],
    AIReqEditableRequirementField[]
  >;
  "requirements.editField": Operation<
    [target: AIReqObjectRef, edit: AIReqRequirementFieldEdit],
    AIReqRequirementEditReceipt
  >;
  readRequirementImage: Operation<[target: AIReqObjectRef, source: string], OriginalImage>;
  "requirementComments.list": Operation<[target: AIReqObjectRef], AIReqRequirementComment[]>;
  "requirementComments.add": Operation<
    [target: AIReqObjectRef, body: string],
    AIReqRequirementComment
  >;
  "requirementComments.addDocumentPart": Operation<
    [target: AIReqObjectRef, body: string],
    AIReqRequirementComment
  >;
  "requirementComments.delete": Operation<[target: AIReqObjectRef, commentId: string], null>;
  "proposals.syncToRedZone": Operation<[], AIReqRequirementListSyncReceipt>;
  "proposalTable.readPreferences": Operation<[], AIReqProposalTablePreferences | null>;
  "proposalTable.savePreferences": Operation<
    [preferences: AIReqProposalTablePreferences, initializeOnly: boolean],
    AIReqProposalTablePreferences
  >;
  validateDocumentVersion: Operation<
    [target: { projectId: string; irId: string }],
    AIReqDocumentValidation
  >;
  command: Operation<
    [action: AIReqCommand, target: AIReqCommandTarget, expectedRevision: number],
    AIReqWorkflowResult
  >;
  retryMaterial: Operation<[request: AIReqMaterialReadRequest], boolean>;
  retrySession: Operation<[target: AIReqWorkflowTarget, sessionId: string], null>;
  clearDiscussionHistory: Operation<
    [target: AIReqWorkflowTarget, sessionId: string, logEpoch: string, seq: number],
    null
  >;
  "projects.saveRepository": Operation<[input: AIReqRemoteRepositoryInput], null>;
  "prompts.save": Operation<[value: Record<string, string>, expectedRevision: number], null>;
  "skillDesign.session": Operation<[projectId: string], AIReqSkillDesignSession>;
  "skillDesign.read": Operation<[sessionId: string], AIReqSkillDesignDraft>;
  "skillDesign.saveDraft": Operation<[sessionId: string, value: AIReqSkillDesignDraftFields], null>;
  "skillDesign.prompt": Operation<[sessionId: string, value: AIReqSkillDesignDraftFields], string>;
  "skillDesign.readPreview": Operation<[sessionId: string], AIReqSkillDesignPreview | null>;
  "skillDesign.listSkills": Operation<[sessionId: string], string[]>;
  "skillDesign.savePreview": Operation<
    [
      sessionId: string,
      target: "project" | "user",
      expectedPreviewRevision: number,
      operationId: string,
    ],
    AIReqSkillSaveReceipt
  >;
}
export type AIReqRemotePath = keyof AIReqRemoteOperations;
export type AIReqRemoteArgs<P extends AIReqRemotePath> = AIReqRemoteOperations[P]["args"];
export type AIReqRemoteResult<P extends AIReqRemotePath> = AIReqRemoteOperations[P]["result"];
export interface AIReqRemoteBootstrap {
  contractVersion: typeof AIREQ_CONTRACT_VERSION;
  backend: AIReqBackendView;
  capabilities: AIReqDataSource["capabilities"];
  initialProjectId?: string;
  prompts: AIReqRemotePrompts;
  projects: { workspaces: Record<string, AIReqWorkspace> };
  skillDesignStorage?: { workspacePath: string; sharedSkillsDirectory: string };
}
export type AIReqRemoteEvent =
  | { type: "presence"; snapshot: AIReqPresenceSnapshot }
  | { type: "workflow" }
  | { type: "prompts" }
  | { type: "skills"; sessionId: string };
