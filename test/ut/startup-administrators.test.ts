import { afterEach, expect, it } from "vitest";
import { hasDevelopmentAccess, hasProjectRole } from "@zcode/services/aireq";
import {
  configureAIReqAdministrators,
  isAIReqAdministrator,
  isAIReqEmployeeAllowed,
  readSystemAllowlist,
} from "../../packages/server/src/aireq/system-allowlist.js";
import { withAIReqIdentity } from "../../packages/server/src/aireq/identity.js";
import {
  canAccessSolution,
  requireDevelopmentAccess,
} from "../../packages/server/src/aireq/workflow.js";

afterEach(() => configureAIReqAdministrators([]));

it("grants startup administrators admission, allowlist and all-project access without stored roles", () => {
  configureAIReqAdministrators(["G76543210", "g76543210"]);
  for (const employeeId of ["g00000000", "g76543210"]) {
    expect(isAIReqAdministrator(employeeId)).toBe(true);
    expect(isAIReqEmployeeAllowed(employeeId)).toBe(true);
    withAIReqIdentity({ employeeId, clientId: "startup-admin-test" }, () => {
      expect(readSystemAllowlist().members).toEqual([]);
      expect(canAccessSolution("project-a")).toBe(true);
      expect(canAccessSolution("project-b")).toBe(true);
      expect(() => requireDevelopmentAccess("project-b")).not.toThrow();
    });
  }
  withAIReqIdentity({ employeeId: "g76543211", clientId: "ordinary-test" }, () => {
    expect(() => readSystemAllowlist()).toThrow("只有管理员");
    expect(canAccessSolution("project-a")).toBe(false);
    expect(() => requireDevelopmentAccess()).toThrow("只有开发成员");
  });
});

it("drops appended administrator grants when the next deployment omits them", () => {
  configureAIReqAdministrators(["g76543210"]);
  configureAIReqAdministrators([]);
  expect(isAIReqAdministrator("g76543210")).toBe(false);
  expect(isAIReqEmployeeAllowed("g76543210")).toBe(false);
  expect(isAIReqAdministrator("g00000000")).toBe(true);
  withAIReqIdentity({ employeeId: "g76543210", clientId: "restart-test" }, () => {
    expect(() => readSystemAllowlist()).toThrow("只有管理员");
    expect(canAccessSolution("project-a")).toBe(false);
  });
});

it("keeps the previous administrator configuration if a new configuration is invalid", () => {
  configureAIReqAdministrators(["g76543210"]);
  expect(() => configureAIReqAdministrators(["g76543211", "invalid"])).toThrow("appendAdmins");
  expect(isAIReqAdministrator("g76543210")).toBe(true);
  expect(isAIReqAdministrator("g76543211")).toBe(false);
});

it("uses the current connection administrator projection for browser project controls", () => {
  const view = { projectRoleMembers: [], roleAdministrator: true };
  expect(hasProjectRole(view, "project-a", "g76543210", "development")).toBe(true);
  expect(hasProjectRole(view, "project-b", "g76543210", "testing")).toBe(true);
  expect(hasDevelopmentAccess(view, "g76543210")).toBe(true);
  expect(hasProjectRole(view, undefined, "g76543210", "development")).toBe(false);
  expect(hasDevelopmentAccess({ ...view, roleAdministrator: false }, "g76543210")).toBe(false);
});
