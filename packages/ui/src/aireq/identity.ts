/** 只转换人员字段中符合账号格式的值，保留来源提供的姓名。 */
export function displayEmployeeNumber(value: string): string {
  if (!AIREQ_EMPLOYEE_ACCOUNT_PATTERN.test(value)) return value;
  // cwx 账号只去掉账号前缀 c，保留工号的 wx 前缀。
  return value.startsWith("cwx") ? value.slice(1) : value.slice(-8);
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
