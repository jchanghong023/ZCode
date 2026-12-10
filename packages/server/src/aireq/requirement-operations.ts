import type {
  AIReqObjectRef,
  AIReqRequirementFieldChange,
  AIReqRequirementOperation,
} from "@zcode/services/aireq";
import { getEmployeeId } from "./identity.js";
import { productionStore } from "./production-store.js";
import { readOperationEmployee } from "./system-allowlist.js";

type RequirementEditOperation = Extract<AIReqRequirementOperation, { type: "editFields" }>;

function requirementEditHistoryKey({ projectId, irId }: AIReqObjectRef) {
  return `requirement-edits:${JSON.stringify([projectId, irId])}`;
}

export function recordRequirementEdit(
  target: AIReqObjectRef,
  changes: AIReqRequirementFieldChange[],
) {
  if (!changes.length) return;
  const store = productionStore();
  const key = requirementEditHistoryKey(target);
  store.db.transaction(() => {
    const history = store.get<RequirementEditOperation[]>(key) ?? [];
    history.push({
      type: "editFields",
      id: crypto.randomUUID(),
      ...readOperationEmployee({ employeeId: getEmployeeId() }),
      occurredAt: new Date().toISOString(),
      changes,
    });
    store.set(key, history);
  })();
}

export function moveRequirementEditHistory(from: AIReqObjectRef, to: AIReqObjectRef) {
  const source = requirementEditHistoryKey(from);
  const destination = requirementEditHistoryKey(to);
  if (source === destination) return;
  const store = productionStore();
  store.db.transaction(() => {
    const history = store.get<RequirementEditOperation[]>(source);
    if (!history?.length) return;
    store.set(destination, [
      ...(store.get<RequirementEditOperation[]>(destination) ?? []),
      ...history,
    ]);
    store.db.query("DELETE FROM records WHERE name = ?").run(source);
  })();
}

export function readRequirementEdits(target: AIReqObjectRef) {
  return productionStore().get<RequirementEditOperation[]>(requirementEditHistoryKey(target)) ?? [];
}
