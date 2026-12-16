import type { OmpAgentRegistry } from "./omp-native-events.js";

export interface TaskNames {
  allocate(name: string | undefined): Promise<string>;
}

// SDK 分配器只看当前父会话的目录，执行器却在共享注册表拒绝重名。
// 在分配与登记之间也占位，不能只在创建会话时拍一次注册表快照。
const claims = new WeakMap<OmpAgentRegistry, Set<string>>();

export function coordinateTaskNames(
  manager: TaskNames | undefined,
  registry: OmpAgentRegistry | undefined,
) {
  if (!manager || !registry) return;
  const taken = claims.get(registry) ?? new Set<string>();
  claims.set(registry, taken);
  const mine = new Set<string>();
  const allocate = manager.allocate;
  let active = true;
  // 仅包装当前实例，不改 SDK 原型或执行方法；原生分配器仍负责清洗、历史去重和编号。
  const coordinated = async (name: string | undefined) => {
    let id = await allocate.call(manager, name);
    while (active && (taken.has(id.toLowerCase()) || registry.get(id))) {
      id = await allocate.call(manager, name ?? id);
    }
    if (active) {
      const key = id.toLowerCase();
      taken.add(key);
      mine.add(key);
    }
    return id;
  };
  manager.allocate = coordinated;
  return () => {
    active = false;
    if (manager.allocate === coordinated) manager.allocate = allocate;
    for (const key of mine) taken.delete(key);
    mine.clear();
  };
}
