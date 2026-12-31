import type {
  AIReqDiscussionAgent,
  AIReqDocumentReview,
  AIReqDocumentSnapshot,
  AIReqDocumentVersion,
  AIReqNativeSessionRef,
  AIReqProjectRoleMember,
  AIReqRequirementGroup,
  AIReqSystemRequirement,
} from "@zcode/services/aireq";
import type { NativeRuntimeModel } from "./agent-models.js";
import type { CloudDragonProposalFields } from "./clouddragon.js";

export interface Project {
  id: string;
  name: string;
  revision: number;
  defaultBranch: string;
  repositoryUrl?: string;
  workDirectory?: string;
  storageDirectory?: string;
  /** 目录沿用时保留最初配置该目录的 revision；切换目录时以本次 revision 开始新代次。 */
  directoryRevision?: number;
  root: string;
}

export interface NativeSessionRef extends AIReqNativeSessionRef {
  runtimeModel?: NativeRuntimeModel;
  promptSnapshot?: string;
  /** 兼容旧会话已绑定的追加指令。 */
  modelConfig?: { promptSnapshot: string };
}

export interface DocumentReview extends AIReqDocumentReview {
  materialDigest: string;
  basisId?: string;
}

/** 红区分别保存最近接纳、实际落地及开发核对的依据。 */
export interface RedRequirementBasis {
  id: string;
  version: number;
  sha256: string;
  active: boolean;
  landed?: { basisId: string; directory: string };
  /** employeeId 是提交时账号；employeeNumber 是确认时按白名单解析的实际工号，旧记录没有该字段。 */
  acknowledgement?: { basisId: string; employeeId: string; employeeNumber?: string; at: number };
  requiresAcknowledgement: boolean;
}

export interface RequirementGroup extends Omit<
  AIReqRequirementGroup,
  "basis" | "documentVersion" | "documentReviews" | "sessions"
> {
  cloudFields?: CloudDragonProposalFields;
  redBasis?: RedRequirementBasis;
  documentRestore?: NonNullable<AIReqRequirementGroup["documentRestore"]> & {
    directory?: string;
    directoryRevision?: number;
  };
  documentVersion?: AIReqDocumentVersion | AIReqDocumentSnapshot;
  documentReviews: DocumentReview[];
  sessions: NativeSessionRef[];
  sourceDescription: string;
  releaseName?: string;
}

export interface SystemRequirement extends AIReqSystemRequirement {
  dependencySrIds?: string[];
}

export interface BusinessOmpContext {
  cwd: string;
  options: Record<string, unknown>;
  prompt: string;
  dispose(): Promise<void>;
}

export interface BusinessOmpTurn extends BusinessOmpContext {
  workMode?: AIReqDiscussionAgent;
  commit?(): void;
}

/** 文档正文由项目目录中的实际文件持有；这里只保存确认历史、评审与会话事实。 */
export interface WorkflowState {
  revision: number;
  projects: Project[];
  projectRoleMembers: (Omit<AIReqProjectRoleMember, "employeeId"> & { employeeNumber: string })[];
  requirements: RequirementGroup[];
}
