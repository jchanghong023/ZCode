import { expect, it } from "bun:test";
import { taskFailureReason } from "../../../packages/server/src/production/omp-task-failure.js";

it("只映射明确的原生失败，拒绝其他名称、普通正文和未知异常", () => {
  const conflict = 'Error: Agent "Installer" is already owned by another session generation.';
  expect(taskFailureReason("Installer", conflict + "\n    at private/path")).toBe("nameConflict");
  expect(taskFailureReason("Logging", conflict)).toBeUndefined();
  expect(taskFailureReason("Installer", "正文引用：" + conflict)).toBeUndefined();
  expect(taskFailureReason("Installer", "schema_violation: missing required fields: x")).toBe(
    "invalidResult",
  );
  expect(taskFailureReason("Installer", "Model not found: private")).toBe("modelUnavailable");
  expect(taskFailureReason("Installer", "Could not restore model p/m: unavailable")).toBe(
    "modelUnavailable",
  );
  expect(taskFailureReason("Installer", "unclassified error")).toBeUndefined();
});
