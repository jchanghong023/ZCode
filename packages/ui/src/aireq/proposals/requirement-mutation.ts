import { createUuid } from "@zcode/shared";
import type { AIReqRequirementDeleteResult, AIReqRequirementMutationResult } from "../contract.js";

type MutationReceipt = AIReqRequirementMutationResult | AIReqRequirementDeleteResult;

type Mutation = {
  operationId: string;
  inFlight: boolean;
  receipt?: MutationReceipt;
  submitFailure?: { cause: unknown };
  refreshFailed?: boolean;
};

export class RequirementMutations {
  readonly creationDrafts = new Map<string, { domainId: string; title: string }>();
  private readonly operations = new Map<string, Mutation>();

  get(key: string) {
    return this.operations.get(key);
  }

  /**
   * 用户显式放弃本次核对后，下一次增删使用新的操作号，避免复用旧待核对结果。
   * 写入已确认、只是目录未更新时只能继续刷新，不能放弃后重新写入。
   */
  discard(key: string) {
    const operation = this.operations.get(key);
    if (!operation || operation.inFlight || (operation.receipt && operation.receipt.status !== "pending"))
      return false;
    this.operations.delete(key);
    return true;
  }

  async run(
    key: string,
    submit: (operationId: string) => Promise<MutationReceipt>,
    refresh: (receipt: MutationReceipt) => Promise<void | "absent">,
  ) {
    let operation = this.operations.get(key);
    if (!operation) {
      operation = { operationId: createUuid(), inFlight: false };
      this.operations.set(key, operation);
    }
    if (operation.inFlight) return;
    operation.inFlight = true;
    try {
      // 未收到回执才沿用同一操作号显式重试；已有回执时只读目录，不再发送写入。
      operation.submitFailure = undefined;
      try {
        operation.receipt ??= await submit(operation.operationId);
      } catch (cause) {
        operation.submitFailure = { cause };
        return "submitFailed";
      }
      let status = operation.receipt.status;
      try {
        if ((await refresh(operation.receipt)) === "absent") status = "absent";
      } catch {
        operation.refreshFailed = true;
        return "refreshFailed";
      }
      operation.refreshFailed = false;
      if (status === "pending") return status;
      this.operations.delete(key);
      return status;
    } finally {
      operation.inFlight = false;
    }
  }
}
