import { isDeepStrictEqual } from "node:util";
import type {
  AIReqIdentity,
  AIReqObjectRef,
  AIReqRequirementFieldChange,
  AIReqRequirementMutationResult,
  AIReqRequirementDeleteResult,
  AIReqRequirementOperation,
} from "@zcode/services/aireq";
import { businessRule } from "./errors.js";
import { getEmployeeId } from "./identity.js";
import { productionStore } from "./production-store.js";
import { readOperationEmployee } from "./system-allowlist.js";

type StoredMutation = {
  fingerprint: unknown;
  result: AIReqRequirementMutationResult | AIReqRequirementDeleteResult;
};

function mutationKey(identity: AIReqIdentity, operationId: string): string {
  return `requirement-mutation:${JSON.stringify([identity.employeeId, identity.clientId, operationId])}`;
}

/** 幂等回执先读后写；同一编号换目标或参数时拒绝复用。 */
export function readRequirementMutation(
  identity: AIReqIdentity,
  operationId: string,
  fingerprint: unknown,
): StoredMutation["result"] | undefined {
  const stored = productionStore().get<StoredMutation>(mutationKey(identity, operationId));
  if (!stored) return undefined;
  if (!isDeepStrictEqual(stored.fingerprint, fingerprint))
    throw businessRule("操作编号已用于其他需求操作，请刷新后重试。");
  return stored.result;
}

/** 允许用同一指纹覆盖先写入的 pending，写入完成后改为最终回执。 */
export function saveRequirementMutation(
  identity: AIReqIdentity,
  operationId: string,
  fingerprint: unknown,
  result: StoredMutation["result"],
): void {
  productionStore().set(mutationKey(identity, operationId), { fingerprint, result });
}

/** 仅在明确确认云龙未写入时释放编号，未知结果仍保留 pending 供回查。 */
export function clearRequirementMutation(identity: AIReqIdentity, operationId: string): void {
  productionStore()
    .db.query("DELETE FROM records WHERE name = ?")
    .run(mutationKey(identity, operationId));
}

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
