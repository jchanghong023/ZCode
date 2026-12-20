import type {
  AIReqCommand,
  AIReqMaterialReadRequest,
  AIReqOperationReceipt,
  AIReqWorkflowResult,
} from "@zcode/services/aireq";
import { diagnosticError, type ServiceLogger } from "@zcode/services/logger";
import { diagnosticOperationId } from "../diagnostic-operation.js";
import { acceptDocumentReview, type DocumentReviewRun } from "./document-review.js";
import { validateDocumentVersion } from "./document-validation.js";
import { readDocumentSnapshot, recordConfirmedVersion, refreshReviewStaleness } from "./document-versions.js";
import { businessRule } from "./errors.js";
import { getEmployeeId } from "./identity.js";
import { productionStore } from "./production-store.js";
import { inspectProjectDocumentDirectory, projectFileDiagnostic } from "./project-files.js";
import { readProjectSetting } from "./project-settings.js";
import type { WorkflowState } from "./workflow-state.js";
import { requirementBasisIssue } from "./requirement-basis.js";

type DocumentAction = Extract<AIReqCommand, { type: "reviewDocuments" | "confirmDocumentVersion" }>;

export interface WorkflowActionDiagnostic {
  stage: string;
  directoryError?: unknown;
}

interface WorkflowOwner {
  logger: ServiceLogger;
  current(): WorkflowState;
  requireSolutionAccess(projectId: string): void;
  isCurrentRequirement(projectId: string, irId: string): boolean;
  createReceipt(action: DocumentAction, irId: string | undefined): AIReqOperationReceipt;
  mutate(
    update: (next: WorkflowState) => boolean,
    commitReceipt?: () => void,
    beforeCommit?: () => void,
  ): void;
}

export function createDocumentWorkflowActions(owner: WorkflowOwner) {
  const { logger } = owner;
  function apply(
    action: DocumentAction,
    projectId: string,
    irId: string | undefined,
    diagnostic: WorkflowActionDiagnostic,
    commitReceipt?: (result: AIReqWorkflowResult) => void,
  ): { result: AIReqWorkflowResult; review?: DocumentReviewRun } {
    if (
      action.type === "reviewDocuments" &&
      action.agent !== (productionStore().zone === "red" ? "solution" : "requirements")
    )
      throw businessRule("该评审不属于当前部署区。");
    const project = readProjectSetting(projectId);
    const target = project && owner.current().requirements.find(
      (item) => item.projectId === projectId && item.id === irId,
    );
    if (!project || !target || !owner.isCurrentRequirement(projectId, target.id))
      throw businessRule("当前项目不存在该需求。");
    if (action.type === "confirmDocumentVersion" || action.agent === "solution")
      owner.requireSolutionAccess(projectId);

    diagnostic.stage = "read-document-snapshot";
    // 预检与提交共用本次读到的真实文件，不再把材料写进工作流再重读。
    const documents = project.storageDirectory
      ? inspectProjectDocumentDirectory(project.storageDirectory, project.workDirectory, (error) => {
          diagnostic.directoryError = error;
        })
      : null;
    const snapshot = readDocumentSnapshot(target, documents);
    const directoryIssue = snapshot.directoryIssues[0];
    if (action.type === "reviewDocuments") {
      if (directoryIssue) throw businessRule(directoryIssue.reason);
      if (action.agent === "solution") {
        const issue = requirementBasisIssue(snapshot.basis, false);
        if (issue) throw businessRule(issue);
      }
    }
    diagnostic.stage = "validate";

    const receipt = owner.createReceipt(action, irId);
    if (action.type === "confirmDocumentVersion") {
      if (snapshot.version?.confirmation && (productionStore().zone === "yellow" || snapshot.basis?.landed))
        throw businessRule("当前版本已定版，不能再次确认。");
      const documentValidation = validateDocumentVersion(target, snapshot, action.snapshot);
      if (documentValidation.issues.length) {
        logger.warn(undefined, "Document confirmation validation failed", {
          operation: action.type, operationId: diagnosticOperationId(action.operationId),
          stage: "validate",
          reason: snapshot.directoryIssues.length ? "directory-unreadable" : "invalid-documents",
          issueCount: documentValidation.issues.length,
          ...(diagnostic.directoryError === undefined ? {} : { error: projectFileDiagnostic(diagnostic.directoryError) }),
        });
        receipt.status = "failed";
        receipt.error = "文档检查未通过，请修正后重新检查。";
        receipt.revision = owner.current().revision;
        const result = { projectId, irId, receipt, documentValidation };
        diagnostic.stage = "commit-receipt";
        commitReceipt?.(result);
        return { result };
      }
    }

    const result: AIReqWorkflowResult = { projectId, ...(irId === undefined ? {} : { irId }), receipt };
    let review: DocumentReviewRun | undefined;
    diagnostic.stage = action.type === "reviewDocuments" ? "register" : "apply";
    owner.mutate(
      (next) => {
        const current = next.requirements.find((item) => item.projectId === projectId && item.id === target.id)!;
        if (action.type === "reviewDocuments") {
          review = acceptDocumentReview(next, current, action.agent, getEmployeeId(), receipt.startedAt, snapshot);
          if (snapshot.basis) current.documentReviews.at(-1)!.basisId = snapshot.basis.id;
        } else if (recordConfirmedVersion(current, snapshot, getEmployeeId(), receipt.startedAt)) {
          delete current.documentRestore;
          refreshReviewStaleness(current, snapshot);
        }
        return true;
      },
      () => commitReceipt?.(result),
      () => { diagnostic.stage = "commit"; },
    );
    return { review, result };
  }

  function settleDocumentReview(
    run: DocumentReviewRun,
    status: "completed" | "failed",
    report: string,
    operationId: string,
  ): boolean {
    let stale = false;
    let stage = "settle";
    try {
      owner.mutate((next) => {
        const target = next.requirements.find(
          (item) => item.projectId === run.projectId && item.id === run.irId,
        );
        const review = target?.documentReviews.find(({ id }) => id === run.id);
        if (!target || !review || review.status !== "running") return false;
        review.status = status;
        review.report = report;
        refreshReviewStaleness(target, readDocumentSnapshot(target));
        stale = review.stale;
        return true;
      }, undefined, () => { stage = "commit"; });
      return stale;
    } catch (error) {
      logger.error(undefined, "Document review settlement failed", {
        operation: "settleDocumentReview", operationId: diagnosticOperationId(operationId),
        reviewId: run.id, stage, error: diagnosticError(error),
      });
      throw error;
    }
  }

  function retryWorkflowMaterial(request: AIReqMaterialReadRequest): boolean {
    const { projectId, releaseId, irId, path, sha256 } = request;
    const requirement = owner.current().requirements.find(
      (item) => item.projectId === projectId && item.releaseId === releaseId && item.id === irId,
    );
    if (!requirement) throw businessRule("材料不属于当前需求版本。");
    const snapshot = readDocumentSnapshot(requirement);
    const material = snapshot.materials.find((item) => item.path === path);
    if (material) {
      if (material.sha256 !== sha256)
        throw businessRule("材料版本已变化，请重新读取当前版本。");
      return !material.error;
    }
    // 目录故障没有摘要；只接受当前需求投影中仍存在的同路径故障，不借空值重试其他路径。
    if (sha256 === "" && snapshot.directoryIssues.some((issue) => issue.path === path)) return false;
    throw businessRule("材料不属于当前需求版本。");
  }

  return { apply, retryWorkflowMaterial, settleDocumentReview };
}
