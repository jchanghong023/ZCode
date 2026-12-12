/** 只用于已确认可向用户展示的领域规则失败；未知异常不得转换成该类型。 */
export function businessRule(message: string): Error & {
  code: "BUSINESS_RULE_VIOLATION";
  publicMessage: true;
} {
  return Object.assign(new Error(message), {
    code: "BUSINESS_RULE_VIOLATION" as const,
    publicMessage: true as const,
  });
}
