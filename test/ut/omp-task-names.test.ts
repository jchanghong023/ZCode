import { expect, it } from "vitest";
import { coordinateTaskNames } from "../../packages/server/src/production/omp-task-names.js";
import type { OmpAgentRegistry } from "../../packages/server/src/production/omp-native-events.js";
import { taskFailureReason } from "../../packages/server/src/production/omp-task-failure.js";

function candidates(...ids: string[]) {
  return {
    async allocate(_name: string | undefined) {
      const id = ids.shift();
      if (!id) throw Error("额外分配");
      return id;
    },
  };
}
function registry(): OmpAgentRegistry {
  return {
    get: (id) =>
      id === "Installer"
        ? { id, kind: "sub", session: null, sessionFile: null, status: "parked" }
        : undefined,
    onChange: () => () => {},
  };
}

it("避开原生登记与并发占位，释放只影响本会话，其他注册表独立", async () => {
  const shared = registry();
  const a = candidates("Installer", "Installer-2");
  const b = candidates("Installer", "Installer-2", "Installer-3");
  const detach = coordinateTaskNames(a, shared)!;
  const close = coordinateTaskNames(b, shared)!;
  const names = await Promise.all([a.allocate("Installer"), b.allocate("Installer")]);
  expect(names.sort()).toEqual(["Installer-2", "Installer-3"]);
  const other = candidates("Installer-2");
  const detachOther = coordinateTaskNames(other, registry())!;
  expect(await other.allocate("Installer-2")).toBe("Installer-2");
  detach();
  const c = candidates("installer-3", "Installer-2");
  const detachC = coordinateTaskNames(c, shared)!;
  expect(await c.allocate("installer-3")).toBe("Installer-2");
  expect(shared.get("Installer")?.status).toBe("parked");
  detachOther();
  detachC();
  close();
});

it("只映射明确的原生失败，拒绝其他名称、普通正文和未知异常", () => {
  const conflict = 'Error: Agent "Installer" is already owned by another session generation.';
  expect(taskFailureReason("Installer", conflict + "\n    at private/path")).toBe("nameConflict");
  expect(taskFailureReason("Logging", conflict)).toBeUndefined();
  expect(taskFailureReason("Installer", "正文引用：" + conflict)).toBeUndefined();
  expect(taskFailureReason("Installer", "schema_violation: missing required fields: x")).toBe(
    "invalidResult",
  );
  expect(taskFailureReason("Installer", "Model not found: private")).toBe("modelUnavailable");
  expect(taskFailureReason("Installer", "unclassified error")).toBeUndefined();
});
