import { aireqMaterialPath } from "./document-paths.js";
import type { AIReqMaterialView, AIReqRequirementGroup } from "./types.js";

/** Read the single source of each SR's direct prerequisites. */
export function readSrDependencies(
  group: Pick<AIReqRequirementGroup, "id" | "srIds">,
  material: AIReqMaterialView | undefined,
): { document: Record<string, string[]>; issue?: never } | { document?: never; issue: string } {
  if (
    !material ||
    material.irId !== group.id ||
    material.srId !== undefined ||
    material.path !== aireqMaterialPath(group.id, "sr-dependencies.json") ||
    !material.valid ||
    material.error ||
    !material.content
  )
    return { issue: "sr-dependencies.json 缺失、无效或不可读取。" };
  let value: unknown;
  try {
    value = JSON.parse(material.content);
  } catch {
    return { issue: "sr-dependencies.json 不是有效 JSON。" };
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { issue: "sr-dependencies.json 必须是从 SR ID 到前置 SR ID 数组的映射。" };

  const entries = Object.entries(value as Record<string, unknown>);
  const ids = new Set(group.srIds);
  if (
    ids.size !== group.srIds.length ||
    entries.length !== ids.size ||
    entries.some(([id]) => !ids.has(id))
  )
    return { issue: "sr-dependencies.json 必须恰好覆盖本 IR 的全部 SR。" };

  for (const [id, prerequisites] of entries) {
    if (!Array.isArray(prerequisites))
      return { issue: `${id} 的前置 SR 必须写成数组；无依赖时使用 []。` };
    const seen = new Set<string>();
    for (const prerequisite of prerequisites) {
      if (typeof prerequisite !== "string" || !ids.has(prerequisite))
        return { issue: `${id} 引用了不存在或不属于本 IR 的前置 SR。` };
      if (prerequisite === id) return { issue: `${id} 存在自依赖。` };
      if (seen.has(prerequisite)) return { issue: `${id} 重复引用前置 SR ${prerequisite}。` };
      seen.add(prerequisite);
    }
  }

  const document = value as Record<string, string[]>;
  const visited = new Map<string, "visiting" | "done">();
  for (const id of ids) {
    if (visited.has(id)) continue;
    visited.set(id, "visiting");
    const stack = [{ id, next: 0 }];
    while (stack.length) {
      const current = stack[stack.length - 1]!;
      const prerequisites = document[current.id]!;
      if (current.next === prerequisites.length) {
        visited.set(current.id, "done");
        stack.pop();
        continue;
      }
      const prerequisite = prerequisites[current.next++]!;
      const status = visited.get(prerequisite);
      if (status === "visiting") return { issue: "SR 依赖存在循环，请修正 sr-dependencies.json。" };
      if (status === "done") continue;
      visited.set(prerequisite, "visiting");
      stack.push({ id: prerequisite, next: 0 });
    }
  }
  return { document };
}
