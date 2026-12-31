import { createUuid } from "@zcode/shared";
import {
  confirmedDocumentContent,
  documentCommentParts,
  type AIReqDataSource,
  type AIReqRequirementComment,
} from "../contract.js";

type Phase =
  | "idle"
  | "loading"
  | "ready"
  | "unavailable"
  | "read-error"
  | "version-changed"
  | "batch-rejected"
  | "sending"
  | "unknown"
  | "remaining"
  | "done";
type Progress = {
  phase: Phase;
  sent: number;
  total: number;
  version?: number;
  batchId?: string;
  // 只用于按批次、分条和正文核对回读；写入始终由服务端从定版快照生成。
  parts: string[];
  failure?: unknown;
  // 评论读取早于本次写入时，不能用旧结果判定某一条尚未发送。
  commentsRevision: number;
};

type DeliverySource = Pick<AIReqDataSource, "readWorkflow" | "addRequirementDocumentComment">;

export class DocumentCommentDelivery {
  private progress: Progress = {
    phase: "idle",
    sent: 0,
    total: 0,
    parts: [],
    commentsRevision: 0,
  };
  private listeners = new Set<() => void>();

  constructor(private readonly target: { projectId: string; irId: string }) {}
  snapshot = () => this.progress;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(change: Partial<Progress>) {
    this.progress = { ...this.progress, ...change };
    for (const listener of this.listeners) listener();
  }
  private finish(commentsRevision: number) {
    this.update({
      phase: "done",
      sent: this.progress.total,
      failure: undefined,
      parts: [],
      commentsRevision,
    });
  }

  private async readConfirmed(source: DeliverySource) {
    // 带 IR 读取会绑定讨论模型和追加指令；评论核对只需从项目投影中选取目标 IR。
    const view = await source.readWorkflow({ projectId: this.target.projectId });
    return confirmedDocumentContent(view, this.target);
  }

  /** 打开确认框时读取当前最新定版版本；确认时再核对一次，不静默改发其他版本。 */
  async prepare(source: DeliverySource): Promise<void> {
    const { phase } = this.progress;
    if (phase === "loading" || phase === "sending" || phase === "unknown" || phase === "remaining")
      return;
    this.update({
      phase: "loading",
      sent: 0,
      total: 0,
      version: undefined,
      batchId: undefined,
      parts: [],
      failure: undefined,
    });
    try {
      const confirmed = await this.readConfirmed(source);
      if (!confirmed) {
        this.update({ phase: "unavailable" });
        return;
      }
      const batchId = createUuid();
      const parts = documentCommentParts(this.target.irId, confirmed.version, confirmed.content, batchId);
      this.update({
        phase: "ready",
        version: confirmed.version,
        batchId,
        parts,
        total: parts.length,
      });
    } catch (failure) {
      this.update({ phase: "read-error", failure });
    }
  }

  observeComments(comments: AIReqRequirementComment[], revision: number) {
    const { phase, commentsRevision, sent, failure, parts } = this.progress;
    if (phase !== "unknown" || revision !== commentsRevision) return;
    const found = comments.some((item) => item.body === parts[sent]);
    const notWritten =
      failure instanceof Error &&
      "code" in failure &&
      failure.code === "BUSINESS_RULE_VIOLATION" &&
      "retryable" in failure &&
      failure.retryable === true;
    // 回执丢失后原写入可能仍在执行；空回读不是否定回执，只有明确未写入才能补发原条。
    if (!found && !notWritten) return;
    const next = sent + Number(found);
    if (next === parts.length) this.finish(commentsRevision);
    else this.update({ phase: "remaining", sent: next });
  }

  async send(source: DeliverySource): Promise<void> {
    const { phase, version } = this.progress;
    // 新批次必须重新准备并经用户确认；只有已核对的旧批次能直接补发。
    if (phase !== "ready" && phase !== "remaining") return;
    if (phase === "ready") {
      this.update({ phase: "loading", failure: undefined });
      try {
        const confirmed = await this.readConfirmed(source);
        if (!confirmed) {
          this.update({ phase: "unavailable" });
          return;
        }
        if (version !== confirmed.version) {
          this.update({ phase: "version-changed" });
          return;
        }
      } catch (failure) {
        this.update({ phase: "read-error", failure });
        return;
      }
    }
    this.update({ phase: "sending", failure: undefined });
    const revision = this.progress.commentsRevision + 1;
    const active = this.progress;
    const activeVersion = active.version!;
    const activeBatch = active.batchId!;
    try {
      for (let index = active.sent; index < active.parts.length; index++) {
        await source.addRequirementDocumentComment(this.target, {
          version: activeVersion,
          batchId: activeBatch,
          part: index + 1,
        });
        this.update({ sent: index + 1 });
      }
    } catch (failure) {
      // 服务端在落批次、调用云龙之前拒绝了首条；重新准备新批次，不重放旧确认。
      if (
        this.progress.sent === 0 &&
        failure instanceof Error &&
        "code" in failure &&
        failure.code === "BUSINESS_RULE_VIOLATION" &&
        "status" in failure &&
        failure.status === 412
      ) {
        this.update({ phase: "batch-rejected", failure, batchId: undefined, parts: [], total: 0 });
        return;
      }
      this.update({ phase: "unknown", failure, commentsRevision: revision });
      return;
    }
    this.finish(revision);
  }
}
