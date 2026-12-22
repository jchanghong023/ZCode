import ExcelJS from "exceljs";
import { afterEach, expect, it } from "bun:test";
import { hasDevelopmentAccess, hasProjectRole } from "@zcode/services/aireq";
import {
  configureAIReqAdministrators,
  isAIReqAdministrator,
  isAIReqEmployeeAllowed,
  readAllowlistWorkbook,
  readSystemAllowlist,
} from "../../../packages/server/src/aireq/system-allowlist.js";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import {
  canAccessSolution,
  requireDevelopmentAccess,
} from "../../../packages/server/src/aireq/workflow.js";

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

it("an appended administrator reads mixed-case WX and numeric employee numbers without losing zeros", async () => {
  const employeeId = "gwx0000427";
  configureAIReqAdministrators([employeeId]);
  const book = new ExcelJS.Workbook();
  const list = book.addWorksheet("角色名单");
  list.addRow(["账号", "工号", "中文名", "英文名", "昵称", "部门"]);
  list.addRow([
    employeeId.toUpperCase(),
    { richText: [{ text: " WX" }, { text: "0000427 " }] },
    "",
    "",
    "",
    "测试",
  ]);
  list.addRow(["a00004270", 4270, "", "", "", "测试"]);
  const parse = async () => {
    const bytes = new Uint8Array(await book.xlsx.writeBuffer());
    return withAIReqIdentity({ employeeId, clientId: "startup-admin-test" }, () =>
      readAllowlistWorkbook(bytes),
    );
  };

  expect((await parse()).map(({ member }) => [member.account, member.employeeNumber])).toEqual([
    [employeeId, "wx0000427"],
    ["a00004270", "00004270"],
  ]);
  list.addRow(["cwx0000427", "wx0000427", "", "", "", "测试"]);
  await expect(parse()).rejects.toThrow("第 4 行的工号在导入文件中重复");
});

it("uses the current connection administrator projection for browser project controls", () => {
  const view = { projectRoleMembers: [], roleAdministrator: true };
  expect(hasProjectRole(view, "project-a", "g76543210", "development")).toBe(true);
  expect(hasProjectRole(view, "project-b", "g76543210", "testing")).toBe(true);
  expect(hasDevelopmentAccess(view, "g76543210")).toBe(true);
  expect(hasProjectRole(view, undefined, "g76543210", "development")).toBe(false);
  expect(hasDevelopmentAccess({ ...view, roleAdministrator: false }, "g76543210")).toBe(false);
});
