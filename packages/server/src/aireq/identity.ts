import { businessRule } from "./errors.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { AIREQ_EMPLOYEE_ACCOUNT_PATTERN, type AIReqIdentity } from "@zcode/services/aireq";
const requests = new AsyncLocalStorage<AIReqIdentity>();
export function isEmployeeId(value: unknown): value is string {
  return typeof value === "string" && AIREQ_EMPLOYEE_ACCOUNT_PATTERN.test(value);
}
export function validateAIReqIdentity(value: AIReqIdentity): AIReqIdentity {
  if (!value || !isEmployeeId(value.employeeId)) throw businessRule("请输入有效工号。");
  if (typeof value.clientId !== "string" || !value.clientId.trim() || value.clientId.length > 200)
    throw businessRule("连接身份无效，请重新进入工作区。");
  // 身份只接受业务标识，旧场景参数不能经RPC偷偷恢复故障注入。
  if (Object.keys(value).some((key) => !["employeeId", "clientId"].includes(key)))
    throw businessRule("连接参数无效，请刷新页面后重试。");
  return { employeeId: value.employeeId, clientId: value.clientId };
}
export function withAIReqIdentity<T>(identity: AIReqIdentity, operation: () => T): T {
  return requests.run(validateAIReqIdentity(identity), operation);
}
export function getEmployeeId(): string {
  return requests.getStore()?.employeeId ?? "";
}
export function currentIdentity(): AIReqIdentity | undefined {
  return requests.getStore();
}

/**
 * 连接绑定的目录工号。未入册的启动管理员首次补录进白名单只算资料更新，
 * 沿用原连接并记住该工号；已绑定工号后目录必须与绑定一致，移除或改绑都让旧连接失效。
 */
export interface AIReqConnectionEmployeeBinding {
  readonly employeeNumber: string | undefined;
  sync(directoryEmployeeNumber: string | undefined): boolean;
}

export function createAIReqConnectionEmployeeBinding(
  employeeNumber: string | undefined,
): AIReqConnectionEmployeeBinding {
  let bound = employeeNumber;
  return {
    get employeeNumber() {
      return bound;
    },
    sync(directoryEmployeeNumber) {
      if (bound === undefined) {
        bound = directoryEmployeeNumber;
        return true;
      }
      // 已绑定工号后与目录不一致（含记录被移除）都恢复原拒绝行为。
      return directoryEmployeeNumber === bound;
    },
  };
}
