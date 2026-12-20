import { Emitter } from "@zcode/rpc";
import {
  AIREQ_EMPLOYEE_ACCOUNT_PATTERN,
  AIREQ_EMPLOYEE_NUMBER_PATTERN,
  AIREQ_ROLE_ADMINISTRATOR,
  type AIReqAllowlist,
  type AIReqAllowlistMember,
  type AIReqEmployeeName,
  type AIReqOperationEmployee,
} from "@zcode/services/aireq";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { businessRule } from "./errors.js";
import { getEmployeeId } from "./identity.js";
import { onProductionOpen, productionStore } from "./production-store.js";

const record = "systemAllowlist";
const memberLimit = 5000;
const maxZipEntries = 128;
const maxZipEntryBytes = 48 * 1024 * 1024;
const maxZipTotalBytes = 64 * 1024 * 1024;
let parsingWorkbook = false;

class WorkbookLimitError extends Error {}

// JSZip 公开 file#internalStream，当前版本的类型声明只包含写方向。
type ZipEntry = JSZip.JSZipObject & {
  internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>;
};
const columns = [
  ["account", "账号"],
  ["employeeNumber", "工号"],
  ["nameZh", "中文名"],
  ["nameEn", "英文名"],
  ["nickname", "昵称"],
  ["department", "部门"],
] as const;

let administrators = new Set([AIREQ_ROLE_ADMINISTRATOR]);

/** 启动入口在监听前配置；只保留进程内事实，不写入持久化白名单。 */
export function configureAIReqAdministrators(accounts: readonly string[]) {
  const normalized = accounts.map((value) => value.trim().toLowerCase());
  if (normalized.some((account) => !AIREQ_EMPLOYEE_ACCOUNT_PATTERN.test(account)))
    throw new Error("appendAdmins 需要有效公司账号。");
  administrators = new Set([AIREQ_ROLE_ADMINISTRATOR, ...normalized]);
}

export function isAIReqAdministrator(employeeId: string) {
  return administrators.has(employeeId);
}

let snapshot: AIReqAllowlist = { revision: 0, members: [] };
let accounts = new Map<string, AIReqAllowlistMember>();
let employeeNumbers = new Map<string, AIReqAllowlistMember>();
const changed = new Emitter<void>();
export const onSystemAllowlistChanged = changed.event;

function install(next: AIReqAllowlist) {
  snapshot = next;
  accounts = new Map(next.members.map((member) => [member.account, member]));
  employeeNumbers = new Map(next.members.map((member) => [member.employeeNumber, member]));
}
onProductionOpen((store) => {
  const saved = store.get<AIReqAllowlist>(record);
  if (saved) install(saved);
});

export function isAIReqEmployeeAllowed(employeeId: string) {
  return isAIReqAdministrator(employeeId) || accounts.has(employeeId);
}

export function readDirectoryEmployeeNumber(account: string) {
  return account === AIREQ_ROLE_ADMINISTRATOR ? "00000000" : accounts.get(account)?.employeeNumber;
}

export function readDirectoryAccount(employeeNumber: string) {
  return employeeNumbers.get(employeeNumber)?.account;
}

export function readEmployeeName(
  employeeId: string,
  employeeNumber?: string,
): AIReqEmployeeName | undefined {
  if (employeeId === AIREQ_ROLE_ADMINISTRATOR) return { zh: "管理员", en: "Administrator" };
  // 在线行使用已绑定的工号，账号改绑后不能显示新使用者的姓名。
  const member =
    employeeNumber === undefined ? accounts.get(employeeId) : employeeNumbers.get(employeeNumber);
  if (!member) return;
  const { nameZh, nameEn, nickname } = member;
  const zh = nameZh || nameEn || nickname;
  if (zh) return { zh, en: nameEn || nameZh || nickname };
}

export function readOperationEmployee({
  employeeId,
  employeeName,
  employeeNumber,
}: AIReqOperationEmployee): AIReqOperationEmployee {
  return {
    employeeId,
    employeeName: employeeName ?? readEmployeeName(employeeId),
    employeeNumber: employeeNumber ?? readDirectoryEmployeeNumber(employeeId),
  };
}

export function assertAIReqEmployeeAllowed(employeeId: string) {
  if (!isAIReqEmployeeAllowed(employeeId)) throw businessRule("当前账号未加入系统白名单。");
}

function assertAdministrator() {
  if (!isAIReqAdministrator(getEmployeeId())) throw businessRule("只有管理员可以管理系统白名单。");
}

export function readSystemAllowlist() {
  assertAdministrator();
  return snapshot;
}

export function assertDirectoryAccount(account: unknown) {
  const member = typeof account === "string" ? accounts.get(account) : undefined;
  if (!member) throw businessRule("该人员已不在系统白名单内，请重新选择。");
  return member.employeeNumber;
}

export function searchDirectoryPeople(query: string) {
  const text = query.trim().toLowerCase();
  return snapshot.members
    .filter(({ account, employeeNumber, nameZh, nameEn, nickname }) =>
      [account, employeeNumber, nameZh, nameEn, nickname].some((value) =>
        value.toLowerCase().includes(text),
      ),
    )
    .slice(0, 30)
    .map(({ account, employeeNumber, nameZh, nameEn, nickname }) => ({
      account,
      employeeNumber,
      nameZh,
      nameEn,
      nickname,
    }));
}

function cellText(cell: ExcelJS.Cell): string | undefined {
  const { value } = cell;
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  if (typeof value === "object" && "richText" in value)
    return value.richText
      .map(({ text }) => text)
      .join("")
      .trim();
}

async function validateArchive(bytes: ArrayBuffer) {
  // ExcelJS 会一次性展开条目。用同一 ZIP 库先逐块计数，不能信任压缩包声明的大小。
  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files);
  if (entries.length > maxZipEntries) throw new WorkbookLimitError();
  let totalBytes = 0;
  for (const entry of entries) {
    if (entry.dir) continue;
    let entryBytes = 0;
    await new Promise<void>((resolve, reject) => {
      const stream = (entry as ZipEntry).internalStream("uint8array");
      stream.on("error", reject);
      stream.on("end", resolve);
      stream.on("data", (chunk) => {
        totalBytes += chunk.byteLength;
        entryBytes += chunk.byteLength;
        if (totalBytes > maxZipTotalBytes || entryBytes > maxZipEntryBytes) {
          stream.pause();
          reject(new WorkbookLimitError());
        }
      });
      stream.resume();
    });
  }
}

async function readWorkbook(bytes: Uint8Array) {
  const workbook = new ExcelJS.Workbook();
  const archive = Uint8Array.from(bytes).buffer;
  try {
    await validateArchive(archive);
    await workbook.xlsx.load(archive, {
      // 目录只读取单元格，合并区域和列样式可能造成大量无实际数据的单元格对象。
      ignoreNodes: ["cols", "mergeCells", "conditionalFormatting", "dataValidations", "tableParts"],
    });
  } catch (error) {
    if (error instanceof WorkbookLimitError)
      throw businessRule("XLSX 的解压大小或文件项数量超过限制。");
    throw businessRule("无法读取此 XLSX，请用 Excel 另存为 .xlsx 后重试。");
  }

  const members = new Map<string, { member: AIReqAllowlistMember; where: string }>();
  const importedAccounts = new Set<string>();
  let foundTable = false;
  for (const sheet of workbook.worksheets) {
    const headers = new Map<string, number>();
    sheet.getRow(1).eachCell((cell, column) => {
      const header = cellText(cell);
      if (header && columns.some(([, label]) => label === header)) {
        if (headers.has(header)) throw businessRule(`第 ${sheet.id} 个工作表包含重复的必需列。`);
        headers.set(header, column);
      }
    });
    if (!headers.size) continue;
    const missing = columns.filter(([, header]) => !headers.has(header));
    if (missing.length)
      throw businessRule(
        `工作表「${sheet.name}」缺少必需列：${missing.map(([, name]) => name).join("、")}。`,
      );
    foundTable = true;
    sheet.eachRow((row, index) => {
      if (index === 1) return;
      const cells = columns.map(([, header]) => row.getCell(headers.get(header)!));
      const values = cells.map(cellText);
      const [rawAccount, rawEmployee, nameZh, nameEn, nickname, department] = values;
      // 没填部门的群成员不进入名单，也不参与格式检查和查重。
      if (department === "") return;
      const where = `第 ${sheet.id} 个工作表第 ${index} 行`;
      if (values.includes(undefined))
        throw businessRule(`${where}有不支持的单元格，请使用文本或数字。`);
      // 数字单元格需补回前导零；文本工号先归一化 wx 大小写，再校验并查重。
      const employeeNumber =
        typeof cells[1]!.value === "number"
          ? rawEmployee?.padStart(8, "0")
          : rawEmployee?.toLowerCase();
      const account = rawAccount?.toLowerCase();
      if (!account || !AIREQ_EMPLOYEE_ACCOUNT_PATTERN.test(account))
        throw businessRule(`${where}账号格式不正确，须为 1 个英文字母加完整工号，或 9 位纯数字。`);
      if (!employeeNumber || !AIREQ_EMPLOYEE_NUMBER_PATTERN.test(employeeNumber))
        throw businessRule(`${where}工号格式不正确，须为 8 位数字或 wx 加 7 位数字。`);
      if (account === AIREQ_ROLE_ADMINISTRATOR || employeeNumber === "00000000")
        throw businessRule(`${where}使用了内置管理员保留的账号或工号。`);
      if ([nameZh, nameEn, nickname, department].some((value) => (value?.length ?? 0) > 512))
        throw businessRule(`${where}有超过 512 字符的字段。`);
      if (members.has(employeeNumber)) throw businessRule(`${where}的工号在导入文件中重复。`);
      if (importedAccounts.has(account)) throw businessRule(`${where}的账号在导入文件中重复。`);
      importedAccounts.add(account);
      members.set(employeeNumber, {
        where,
        member: {
          account,
          employeeNumber,
          nameZh: nameZh ?? "",
          nameEn: nameEn ?? "",
          nickname: nickname ?? "",
          department: department ?? "",
        },
      });
      if (members.size > memberLimit) throw businessRule(`系统白名单最多支持 ${memberLimit} 人。`);
    });
  }
  if (!foundTable) throw businessRule("找不到完整表头：账号、工号、中文名、英文名、昵称、部门。");
  if (!members.size) throw businessRule("表格没有可导入的成员。");
  return [...members.values()];
}

export async function readAllowlistWorkbook(bytes: Uint8Array) {
  assertAdministrator();
  if (parsingWorkbook) throw businessRule("正在处理另一次名单导入，请稍后重试。");
  parsingWorkbook = true;
  try {
    return await readWorkbook(bytes);
  } finally {
    parsingWorkbook = false;
  }
}

export async function importSystemAllowlist(bytes: Uint8Array, replace: boolean, revision: number) {
  assertAdministrator();
  if (revision !== snapshot.revision) throw businessRule("名单已更新，请重新读取后再导入。");
  const imported = await readAllowlistWorkbook(bytes);
  if (revision !== snapshot.revision) throw businessRule("名单已更新，请重新读取后再导入。");
  const members = new Map(
    (replace ? [] : snapshot.members).map((member) => [member.employeeNumber, member]),
  );
  for (const { member } of imported) members.set(member.employeeNumber, member);
  if (new Set([...members.values()].map(({ account }) => account)).size !== members.size)
    throw businessRule("同一账号对应多个工号，请修正表格后重试。");
  if (members.size > memberLimit) throw businessRule(`系统白名单最多支持 ${memberLimit} 人。`);
  const next: AIReqAllowlist = {
    revision: snapshot.revision + 1,
    members: [...members.values()].sort((a, b) => a.employeeNumber.localeCompare(b.employeeNumber)),
  };
  productionStore().set(record, next);
  install(next);
  changed.fire();
  return next;
}

export async function exportSystemAllowlist() {
  assertAdministrator();
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("系统白名单");
  sheet.columns = columns.map(([key, header]) => ({
    key,
    header,
    width: key === "department" ? 36 : 20,
  }));
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.getRow(1).font = { bold: true };
  for (const member of snapshot.members) sheet.addRow(member);
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}
