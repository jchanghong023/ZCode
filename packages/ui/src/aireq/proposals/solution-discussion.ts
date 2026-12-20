import type { AIReqRequirementBasis } from "../contract.js";

export function solutionReadOnlyReason(basis: AIReqRequirementBasis | undefined, zh: boolean) {
  if (basis) {
    return zh
      ? "新版需求正文待落地，方案讨论仅供查阅。"
      : "New requirements are pending delivery. The solution discussion is read-only.";
  }
  return zh
    ? "尚无正式需求正文，暂不能编写方案。"
    : "No confirmed requirements are available. The solution discussion is read-only.";
}
