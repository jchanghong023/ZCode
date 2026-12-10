/** 只转换人员字段中符合账号格式的值，保留来源提供的姓名。 */
export function displayEmployeeNumber(value: string): string {
  const account = value.toLowerCase();
  // 去掉账号的首字母或数字前缀，完整保留后面的工号。
  return AIREQ_EMPLOYEE_ACCOUNT_PATTERN.test(account) ? account.slice(1) : value;
}

let employeeId: string | undefined;
/** 唯一登录owner在web入口；此模块只投影当前已固定的连接身份，不另写浏览器存储。 */
export function setEmployeeId(value: string): void {
  if (!AIREQ_EMPLOYEE_ACCOUNT_PATTERN.test(value)) throw new Error("工号格式不正确");
  employeeId = value;
}
export function getEmployeeId(): string {
  if (!employeeId) throw new Error("尚未初始化AIReq工号");
  return employeeId;
}
import { AIREQ_EMPLOYEE_ACCOUNT_PATTERN } from "./contract.js";
