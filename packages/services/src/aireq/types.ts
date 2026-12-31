export { AIREQ_AGENT_ROLES, AIREQ_AGENT_DETAILS } from "./model-types.js";
export type { AIReqAgentRole } from "./model-types.js";
export {
  AIREQ_EMPLOYEE_ACCOUNT_PATTERN,
  AIREQ_EMPLOYEE_NUMBER_PATTERN,
} from "@zcode/shared/employee-account";

/** Caller identity records provenance and isolates private sessions; it is not authorization. */
export interface AIReqIdentity {
  employeeId: string;
  clientId: string;
}

export type AIReqDiscussionAgent = "requirements" | "solution";
export interface AIReqObjectRef {
  projectId: string;
  irId: string;
}
export const AIREQ_ALLOWLIST_UPLOAD_LIMIT = 4 * 1024 * 1024;
export interface AIReqDirectoryPerson {
  account: string;
  employeeNumber: string;
  nameZh: string;
  nameEn: string;
  nickname: string;
}
export interface AIReqAllowlistMember extends AIReqDirectoryPerson {
  department: string;
}
export interface AIReqAllowlist {
  revision: number;
  members: AIReqAllowlistMember[];
}
export const AIREQ_CLOUD_PROPOSAL_COLUMNS = [
  "domain",
  "iterateId",
  "subType",
  "baseline",
  "creator",
  "relatedOwner",
  "modifiedBy",
  "developEndTime",
  "testingEndTime",
  "expectedImplementationDate",
  "turnAnalysisTime",
  "completedAnalysisTime",
  "turnTestTime",
  "completedDate",
  "estimatedWorkloadManday",
  "pmsWorkloadKloc",
  "priorityLevel",
  "health_degree",
  "needBreak",
  "needDevelop",
  "isDecompose",
  "correspondingCategory",
  "industry",
  "pmsNetworkSecurityIdentity",
  "implTracingState",
  "isRelatedMicroService",
  "isRelatedDoc",
  "isRelatedArc",
  "trustCategory",
  "verificationPolicy",
  "pmsStatus",
  "serviceName",
  "labels",
  "noBreakReason",
  "noDevelopReason",
  "demandSource",
  "rrBusinessNo",
  "pmsRRNumber",
  "businessCode",
  "targetCustomer",
  "netype",
  "board",
  "verificationPolicyDesc",
  "pmsPI",
  "systemid",
] as const;
export type AIReqCloudProposalColumn = (typeof AIREQ_CLOUD_PROPOSAL_COLUMNS)[number];
export type AIReqCloudProposalFields = Partial<
  Record<AIReqCloudProposalColumn | "sumWorkloadManday", string | number | boolean | string[]>
>;

export const AIREQ_PROPOSAL_COLUMNS = [
  "title",
  "id",
  "release",
  "owner",
  "version",
  "requester",
  "designOwner",
  "developmentOwner",
  "testingOwner",
  "submitter",
  "date",
  "process",
  "dwellTime",
  "srCount",
  ...AIREQ_CLOUD_PROPOSAL_COLUMNS,
] as const;
export type AIReqProposalColumn = (typeof AIREQ_PROPOSAL_COLUMNS)[number];
export interface AIReqProposalTablePreferences {
  autoFit?: boolean;
  columns: AIReqProposalColumn[];
  sort: { column: AIReqProposalColumn; direction: "ascending" | "descending" };
}
export const AIREQ_FULL_SYNC_INTERVAL_MINUTES = 5;
type AIReqHandoffSendStatus = "submitted" | "confirmed" | "failed" | "unknown";

/** 最近的本区事实；发送方的 confirmed 不代表收件方已接纳。 */
export interface AIReqHandoffStatus {
  zone: "yellow" | "red";
  status: "idle" | "pending" | AIReqHandoffSendStatus | "accepted" | "landed";
  sequence?: number;
  /** Unix 时间戳，毫秒。 */
  updatedAt?: number;
  projectCount?: number;
  count?: number;
  documentCount?: number;
  reason?: string;
  pendingProjects?: string[];
  /** 最近一次接纳的事实独立于后续失败尝试。 */
  acceptedSequence?: number;
  acceptedAt?: number;
  pendingProjectReasons?: Record<string, string>;
  basisConflicts?: { projectId: string; irId: string; acceptedVersion: number; incomingVersion: number }[];
}

/** 手动请求取得已编号交接的当前发送回执，不等待红区回传。 */
export interface AIReqRequirementListSyncReceipt {
  status: AIReqHandoffSendStatus;
  sequence: number;
  projectCount: number;
  count: number;
  documentCount: number;
  updatedAt?: number;
  reason?: string;
}

export interface AIReqRequirementBasis {
  id: string;
  /** 黄区定版版本，并非交接编号。 */
  version: number;
  landed: boolean;
  requiresAcknowledgement: boolean;
  acknowledgedBy?: string;
  /** Unix 时间戳，毫秒。 */
  acknowledgedAt?: number;
}

export interface AIReqAcknowledgeBasisInput extends AIReqObjectRef {
  basisId: string;
  operationId: string;
}

export const AIREQ_TEAM_MODEL_ROLES = ["default", "smol", "slow", "task"] as const;
export type AIReqTeamModelRole = (typeof AIREQ_TEAM_MODEL_ROLES)[number];

interface AIReqTeamModelSelection {
  providerId: string;
  modelId: string;
}

/** 管理员可更改的 OMP 配置摘要，不包含地址或凭据。 */
export interface AIReqTeamModels {
  /** 服务端签发的不透明配置版本。 */
  revision: string;
  roles: { role: AIReqTeamModelRole; model?: AIReqTeamModelSelection; hasOverride: boolean }[];
  models: (AIReqTeamModelSelection & { name: string; roles: AIReqTeamModelRole[] })[];
}

export interface AIReqTeamModelsInput {
  revision: string;
  operationId: string;
  changes: {
    kind: "defaultModel";
    role: AIReqTeamModelRole;
    selection: AIReqTeamModelSelection | null;
  };
}

export interface AIReqRequirementFieldChange {
  field: string;
  label: string;
  before: string | null;
  after: string | null;
}
export interface AIReqOperationEmployee {
  employeeId: string;
  employeeName?: AIReqEmployeeName;
  employeeNumber?: string;
}
export type AIReqRequirementOperation = AIReqOperationEmployee & {
  id: string;
  occurredAt: string;
} & (
    | { type: "editFields"; changes: AIReqRequirementFieldChange[] }
    | { type: "confirmRequirements"; version: number }
  );
export interface AIReqRequirementDetails {
  description: string;
  fields: { name: string; value: string }[];
  operationHistory: AIReqRequirementOperation[];
}

export interface AIReqEditableRequirementField {
  field: string;
  label: string;
  type: string | null;
  required: boolean;
  options: { value: string; label: string }[];
  value: unknown;
  currentLabel?: string;
}

export interface AIReqRequirementFieldEdit {
  field: string;
  value: string;
  format: "text" | "json";
  expected: unknown;
}

export interface AIReqRequirementEditReceipt {
  status: "confirmed" | "conflict" | "unconfirmed";
  target: AIReqObjectRef;
  detail: AIReqRequirementDetails;
}
export interface AIReqCreateRequirementInput {
  projectId: string;
  domainId: string;
  title: string;
  operationId: string;
}
export interface AIReqDeleteRequirementInput extends AIReqObjectRef {
  operationId: string;
}
export interface AIReqRequirementMutationResult {
  status: "confirmed" | "pending";
  irId?: string;
  id?: string;
}
export interface AIReqRequirementDeleteResult {
  status: "confirmed" | "absent" | "pending";
  irId: string;
}
export interface AIReqDocumentCommentPart {
  version: number;
  batchId: string;
  part: number;
}
export interface AIReqRestoreDocumentInput extends AIReqObjectRef {
  version: number;
  baselineId: string;
  path: string;
  expected: string;
  operationId: string;
}
export const AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH = 10_000;
export interface AIReqRequirementComment {
  id: string | null;
  body: string;
  author?: string;
  createdAt?: string;
}
export interface AIReqNativeSessionRef extends AIReqObjectRef {
  sessionId: string;
  phase: AIReqDiscussionAgent;
}

export interface AIReqRecentDiscussion extends AIReqObjectRef {
  releaseId: string;
  phase: AIReqDiscussionAgent;
  projectName: string;
  title: string;
  lastActivityAt: number;
  running: boolean;
  participated: boolean;
}
export interface AIReqFileVersion {
  path: string;
  sha256: string;
  size: number;
}
export interface AIReqProject {
  id: string;
  name: string;
  domains?: { id: string; name?: string }[];
  revision: number;
  defaultBranch: string;
  repositoryUrl?: string;
  workDirectory?: string;
}
export interface AIReqRemoteRepositoryInput {
  /** 云龙拥有项目名称；这里仅更新已登记项目的仓库配置。 */
  projectId: string;
  repositoryUrl: string;
  defaultBranch: string;
  workDirectory: string;
  expectedRevision: number;
  operationId: string;
}
export interface AIReqRelease {
  id: string;
  projectId: string;
  title: string;
  createdAt: string;
}

export interface AIReqRequirementCounts {
  requirementCount: number;
  completedRequirementCount: number;
  confirmedRequirementCount: number;
}

export interface AIReqReleaseSummary extends AIReqRelease, AIReqRequirementCounts {}

export interface AIReqDocumentConfirmation extends AIReqOperationEmployee {
  confirmedAt: string;
}
export interface AIReqDocumentVersion {
  number: number;
  confirmation?: AIReqDocumentConfirmation;
  /** 已定版红区方案采用的依据，不随当前依据更新。 */
  basis?: AIReqRequirementBasis;
}
export interface AIReqDocumentSnapshot extends AIReqDocumentVersion {
  confirmation: AIReqDocumentConfirmation;
  materials: AIReqMaterialView[];
  srs: AIReqSystemRequirement[];
}
export interface AIReqDocumentReview {
  id: string;
  agent: AIReqDiscussionAgent;
  version: number;
  requestedBy: string;
  requestedAt: string;
  status: "running" | "completed" | "failed";
  report?: string;
  stale: boolean;
}
export interface AIReqSystemRequirement {
  id: string;
  projectId: string;
  irId: string;
  title: string;
  documentPath: string;
}
export type AIReqProjectRole = "development" | "testing";
export interface AIReqProjectRoleImportResult {
  added: number;
  skipped: number;
}
export interface AIReqProjectRoleMember {
  projectId: string;
  employeeId: string;
  role: AIReqProjectRole;
}
export interface AIReqEmployeeName {
  zh: string;
  en: string;
}
export interface AIReqRequirementPersonnel {
  delivererOwner?: string;
  owner?: string;
  seId?: string;
  de?: string;
  te?: string;
}
export interface AIReqIRDocumentActivity {
  /** 来源正文在本区材料列表中的路径；未指定时使用该 IR 的 documentPath。 */
  path?: string;
  updatedAt?: string;
  version?: number;
  lastConfirmedVersion?: number;
}
/** 团队回合结束时记录的本区材料写入基线；停止或失败后用于核对恢复，不含正文。 */
export interface AIReqDocumentRestoreBaseline {
  /** 同路径和相同字节也可能来自另一轮写入，确认只对实际核对过的这一轮有效。 */
  baselineId: string;
  sessionId: string;
  capturedAt: string;
  files: AIReqFileVersion[];
}
export interface AIReqRequirementGroup extends AIReqRequirementPersonnel {
  cloudFields?: AIReqCloudProposalFields;
  id: string;
  projectId: string;
  releaseId: string;
  title: string;
  originalText: string;
  submittedBy: string;
  process?: string;
  documentPath: string;
  createdAt: string;
  revision: number;
  srIds: string[];
  sessions: AIReqNativeSessionRef[];
  documentVersion?: AIReqDocumentVersion;
  irDocument?: AIReqIRDocumentActivity;
  /** 当前已接纳的红区正式需求依据；未收到正式正文时省略。 */
  basis?: AIReqRequirementBasis;
  documentHistory: AIReqDocumentSnapshot[];
  documentReviews: AIReqDocumentReview[];
  /** 最近一轮原生写入的本区材料基线；停止或失败后供人工核对恢复。 */
  documentRestore?: AIReqDocumentRestoreBaseline;
}
export interface AIReqOperationReceipt {
  operationId: string;
  actorEmployeeId?: string;
  type: string;
  status: "running" | "completed" | "failed";
  startedAt: string;
  completedAt?: string;
  revision: number;
  irId?: string;
  error?: string;
}
export interface AIReqMaterialView extends AIReqFileVersion {
  projectId: string;
  irId: string;
  srId?: string;
  kind: "ir" | "sr" | "solution" | "test-plan" | "plan";
  valid: boolean;
  content?: string;
  error?: string;
}
export interface AIReqMaterialReadRequest extends Pick<
  AIReqMaterialView,
  "projectId" | "irId" | "path" | "sha256"
> {
  releaseId: string;
}
export interface AIReqWorkflowView {
  projectRoleMembers: (AIReqProjectRoleMember & {
    name?: AIReqEmployeeName;
    employeeNumber?: string;
  })[];
  employeeNumber?: string;
  employeeName?: AIReqEmployeeName;
  roleAdministrator?: boolean;
  revision: number;
  projects: AIReqProject[];
  projectRequirementCounts?: Record<string, AIReqRequirementCounts>;
  /** 唯一 Release 目录及同一快照的跨项目只读统计。 */
  releases: AIReqReleaseSummary[];
  /** 项目总览中本次未能更新 Release 的项目。 */
  releaseReadFailures?: string[];
  /** 云龙目录暂不可用；使用最近一次可读目录，或尚无可读目录。 */
  cloudCatalogue?: "saved" | "unavailable";
  requirements: AIReqRequirementGroup[];
  srs: AIReqSystemRequirement[];
  materials: AIReqMaterialView[];
}
export interface AIReqCommandBase {
  projectId?: string;
  irId?: string;
}
type AIReqIntent = AIReqCommandBase &
  (
    | (AIReqProjectRoleMember & { type: "addProjectRoleMember" | "removeProjectRoleMember" })
    | { type: "reviewDocuments"; projectId: string; irId: string; agent: AIReqDiscussionAgent }
    | { type: "confirmDocumentVersion"; projectId: string; irId: string; snapshot: string }
  );

/** 本地表单可携带独立于最新投影的编辑基线。 */
export type AIReqAction = AIReqIntent & { operationId?: string; expectedRevision?: number };
/** 远程动作仅携带意图和幂等键；CAS 版本单独传递。 */
export type AIReqCommand = AIReqIntent & { operationId: string };

export interface AIReqDocumentValidation {
  scope: AIReqDiscussionAgent;
  files: AIReqFileVersion[];
  version?: number;
  snapshot: string;
  fileCount: number;
  issues: { kind: "missing" | "invalid"; path: string; reason: string }[];
}

export interface AIReqWorkflowResult {
  projectId: string;
  irId?: string;
  receipt: AIReqOperationReceipt;
  documentValidation?: AIReqDocumentValidation;
}
export interface AIReqWorkflowTarget {
  projectId?: string;
  irId?: string;
  discussionPhase?: AIReqDiscussionAgent;
}

export interface AIReqWorkspace {
  path?: string;
  identity: string;
  kind: "proposal" | "unavailable";
  error?: string;
}

