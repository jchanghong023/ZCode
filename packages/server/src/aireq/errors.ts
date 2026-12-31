/** 只用于已确认可向用户展示的领域规则失败；未知异常不得转换成该类型。 */
export function businessRule(
  message: string,
  causeCode?: "AIREQ_BASIS_MISSING" | "AIREQ_BASIS_NOT_LANDED" | "AIREQ_CROSS_ZONE_OVERLAP",
): Error & {
  code: "BUSINESS_RULE_VIOLATION";
  publicMessage: true;
} {
  // 不改变业务拒绝的公开错误码；默认日志按内部原因区分操作前置，不记录错误原文。
  return Object.assign(new Error(message, causeCode && { cause: { code: causeCode } }), {
    code: "BUSINESS_RULE_VIOLATION" as const,
    publicMessage: true as const,
  });
}
