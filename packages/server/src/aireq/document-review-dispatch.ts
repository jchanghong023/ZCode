import type { AIReqIdentity } from "@zcode/services/aireq";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { diagnosticOperationId } from "../diagnostic-operation.js";
import type { AIReqNativeReviewWork, DocumentReviewRun } from "./document-review.js";
import { withAIReqIdentity } from "./identity.js";
import type { AIReqNativeBusiness } from "./native-business.js";
import { readAIReqProjectWorkspace, settleDocumentReview } from "./workflow.js";

const logger = createServiceLogger("aireq");

/** 将已接纳的评审交给原生队列，并在同一工号下核实回写权限。 */
export class DocumentReviewDispatcher {
  private runtime?: (work: AIReqNativeReviewWork) => void;

  constructor(
    private readonly business: Pick<AIReqNativeBusiness, "assertReviewWritable" | "prepareOmpReview">,
  ) {}

  bind(enqueue: (work: AIReqNativeReviewWork) => void): void {
    if (this.runtime) throw new Error("评审原生运行时已装配。");
    this.runtime = enqueue;
  }

  enqueue(run: DocumentReviewRun, identity: AIReqIdentity, operationId: string): void {
    const logFailure = (stage: string, error: unknown) => logger.warn(undefined, "Document review runtime step failed", {
      operation: "reviewDocuments", operationId: diagnosticOperationId(operationId),
      reviewId: run.id, stage, error: diagnosticError(error),
    });
    let workspace;
    try {
      workspace = readAIReqProjectWorkspace(run.projectId);
    } catch (error) {
      logFailure("resolve-workspace", error);
      throw error;
    }
    const { path, identity: workspaceIdentity } = workspace;
    const settle: AIReqNativeReviewWork["settle"] = (status, report) => {
      if (status === "completed") {
        try {
          withAIReqIdentity(identity, () => this.business.assertReviewWritable(run));
        } catch (error) {
          logFailure("authorize-settlement", error);
          settleDocumentReview(run, "failed", "当前工号已无权提交这份评审报告。", operationId);
          throw error;
        }
      }
      const stale = settleDocumentReview(run, status, report, operationId);
      return stale ? report + "\n\n对应修改前的文件内容。" : report;
    };
    try {
      if (!this.runtime || !path) throw new Error("评审运行时不可用。");
      this.runtime({
        sessionId: run.sessionId,
        workspace: { workspacePath: path, workspaceIdentity },
        id: run.id,
        clientId: identity.clientId,
        title: run.title,
        version: run.version,
        prepareOmp: (signal) =>
          withAIReqIdentity(identity, () => this.business.prepareOmpReview(run, signal)),
        settle,
      });
    } catch (error) {
      logFailure("enqueue-runtime", error);
      settle("failed", `${run.title}未能开始，请重新发起。`);
    }
  }
}
