import { AIREQ_ROLE_ADMINISTRATOR, type AIReqProposalTablePreferences } from "@zcode/services/aireq";
import { getEmployeeId } from "./identity.js";
import type { ProductionStore } from "./production-store.js";
import { readDirectoryEmployeeNumber } from "./system-allowlist.js";

export function createProposalTablePreferencesStore(store: ProductionStore) {
  function preferenceKey(employeeId: string): string {
    const employeeNumber = readDirectoryEmployeeNumber(employeeId);
    // RPC 已校验准入，只有未入册的启动管理员需要独立的账号回退。
    return employeeNumber === undefined
      ? `table-preferences:admin:${employeeId}`
      : `table-preferences:employee:${employeeNumber}`;
  }

  function read(key: string, employeeId: string) {
    // 旧记录只有账号。仅内置管理员的账号与工号永久保留，能证明旧记录的归属。
    return (
      store.get<AIReqProposalTablePreferences>(key) ??
      (employeeId === AIREQ_ROLE_ADMINISTRATOR
        ? store.get<AIReqProposalTablePreferences>(`table-preferences:${employeeId}`)
        : undefined) ??
      null
    );
  }

  return {
    read() {
      const employeeId = getEmployeeId();
      return read(preferenceKey(employeeId), employeeId);
    },
    save(preferences: AIReqProposalTablePreferences, initializeOnly: boolean) {
      const employeeId = getEmployeeId();
      const key = preferenceKey(employeeId);
      const existing = initializeOnly && read(key, employeeId);
      if (existing) return existing;
      store.set(key, preferences);
      return preferences;
    },
  };
}
