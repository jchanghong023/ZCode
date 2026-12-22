import ExcelJS from "exceljs";
import { expect } from "bun:test";

export const ALLOWLIST_HEADERS = ["账号", "工号", "中文名", "英文名", "昵称", "部门"] as const;

export interface WorkbookSheetSpec {
  name: string;
  headers?: readonly unknown[];
  rows?: readonly (readonly unknown[])[];
}

/** Build a real .xlsx in memory; rows exclude the header row unless headers are customized. */
export async function workbookBytes(sheets: readonly WorkbookSheetSpec[]): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const worksheet = workbook.addWorksheet(sheet.name);
    worksheet.addRow(sheet.headers ? [...sheet.headers] : [...ALLOWLIST_HEADERS]);
    for (const row of sheet.rows ?? []) worksheet.addRow([...row]);
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

export function allowlistBytes(rows: readonly (readonly unknown[])[]): Promise<Uint8Array> {
  return workbookBytes([{ name: "角色名单", rows }]);
}

/** A valid allowlist row; account defaults to `a` + employeeNumber for numeric numbers. */
export function memberRow(
  overrides: {
    account?: unknown;
    employeeNumber?: unknown;
    nameZh?: unknown;
    nameEn?: unknown;
    nickname?: unknown;
    department?: unknown;
  } = {},
): unknown[] {
  const employeeNumber = overrides.employeeNumber ?? "00000001";
  const account =
    overrides.account ??
    (typeof employeeNumber === "string" && /^[0-9]{8}$/.test(employeeNumber)
      ? `a${employeeNumber}`
      : "a00000001");
  return [
    account,
    employeeNumber,
    overrides.nameZh ?? "张三",
    overrides.nameEn ?? "San Zhang",
    overrides.nickname ?? "",
    overrides.department ?? "测试部",
  ];
}

export function expectBusinessError(error: unknown, message: string): void {
  expect(error).toBeInstanceOf(Error);
  if (!(error instanceof Error)) return;
  expect(error.message).toBe(message);
  expect("code" in error ? error.code : undefined).toBe("BUSINESS_RULE_VIOLATION");
  expect("publicMessage" in error ? error.publicMessage : undefined).toBe(true);
}

export function expectBusinessThrow(fn: () => unknown, message: string): void {
  let error: unknown;
  try {
    fn();
  } catch (caught) {
    error = caught;
  }
  expect(error, `expected a throw with: ${message}`).toBeInstanceOf(Error);
  expectBusinessError(error, message);
}

export async function expectBusinessReject(
  promise: Promise<unknown>,
  message: string,
): Promise<void> {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  expect(error, `expected a rejection with: ${message}`).toBeInstanceOf(Error);
  expectBusinessError(error, message);
}
