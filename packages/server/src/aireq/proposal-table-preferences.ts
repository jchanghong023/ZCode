import type { AIReqProposalTablePreferences } from "@zcode/services/aireq";
import { getEmployeeId, isEmployeeId } from "./identity.js";
import { businessRule } from "./errors.js";
import type { ProductionStore } from "./production-store.js";

export function createProposalTablePreferencesStore(store: ProductionStore) {
  function employee(): string {
    const employeeId = getEmployeeId();
    if (!isEmployeeId(employeeId)) throw businessRule("连接身份无效，请重新进入工作区。");
    return employeeId;
  }

  return {
    read() {
      return store.get<AIReqProposalTablePreferences>("table-preferences:" + employee()) ?? null;
    },
    save(preferences: AIReqProposalTablePreferences, initializeOnly: boolean) {
      const key = "table-preferences:" + employee();
      const existing = initializeOnly && store.get<AIReqProposalTablePreferences>(key);
      if (existing) return existing;
      store.set(key, preferences);
      return preferences;
    },
  };
}
