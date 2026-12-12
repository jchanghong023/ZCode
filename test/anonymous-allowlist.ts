import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export const stPreferenceAccounts = [
  ["z00000001", "z00000002"],
  ["z00000003", "z00000004"],
] as const;
export const stPresenceAccounts = ["p00000001", "q00000001"] as const;

// 给隔离的浏览器和服务端测试启用准入，姓名、部门和账号全部为测试数据。
const accounts = [
  ...Array.from({ length: 30 }, (_, index) => "a" + String(index + 1).padStart(8, "0")),
  "a00000273",
  "a00000274",
  "a00000275",
  "a00000461",
  "a00000462",
  "a00000463",
  "a00000464",
  "a00000465",
  "a00000466",
  ...Array.from({ length: 16 }, (_, index) => "a" + String(470 + index).padStart(8, "0")),
  "e12345678",
  "s00000001",
  "s00000002",
  "s00000003",
  ...stPreferenceAccounts[0],
  ...stPreferenceAccounts[1],
  ...stPresenceAccounts,
];

export function fixtureEmployeeNumber(account: string) {
  return String(accounts.indexOf(account) + 1).padStart(8, "0");
}

export function seedAnonymousAllowlist(dataDirectory: string) {
  mkdirSync(dataDirectory, { recursive: true });
  using db = new Database(join(dataDirectory, "aireq.sqlite"), { create: true });
  db.exec("CREATE TABLE IF NOT EXISTS records (name TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const members = accounts.map((account, index) => ({
    account,
    employeeNumber: String(index + 1).padStart(8, "0"),
    nameZh: `测试成员 ${index + 1}`,
    nameEn: `Test Member ${index + 1}`,
    nickname: "",
    department: "虚构测试团队",
  }));
  db.query("INSERT INTO records (name, value) VALUES (?, ?)").run(
    "systemAllowlist",
    JSON.stringify({ revision: 1, members }),
  );
}
