// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "bun:test";
import { AIReqRolesPage } from "../../../packages/ui/src/aireq/shell/AIReqRolesPage.js";
import type { AIReqWorkflowResult } from "../../../packages/services/src/aireq/index.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  deferred,
  flush,
  makeSource,
  makeView,
  mount,
} from "../ui-projects/helpers.js";
import { initProjectFlow, pressEscape, visibleDialog } from "./fixtures.js";

beforeEach(initProjectFlow);

it("删除被业务拒绝时保留成员和确认框，重试完成并读回后聚焦同名单的添加入口", async () => {
  const member = {
    projectId: "project-a",
    employeeId: "s87654321",
    role: "testing" as const,
  };
  const view = makeView({ roleAdministrator: true, projectRoleMembers: [member] });
  const source = makeSource(view);
  const first = deferred<AIReqWorkflowResult>();
  const projection = deferred<typeof view>();
  const receipt = {
    operationId: "remove-member",
    type: "removeProjectRoleMember",
    startedAt: "2026-12-01T08:00:00Z",
    revision: 1,
  };
  vi.mocked(source.command)
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({
      projectId: "project-a",
      receipt: { ...receipt, status: "completed" },
    });
  const { container } = mount(source, <AIReqRolesPage />);
  await flush();
  const remove = buttonByLabel(container, "从测试名单删除 87654321");
  click(remove);
  const dialog = visibleDialog("删除角色成员");
  click(buttonByText(dialog, "确认删除"));
  expect(buttonByText(dialog, "删除中…")).toBeDisabled();
  pressEscape(dialog);
  expect(dialog.isConnected).toBe(true);
  expect(source.command).toHaveBeenCalledTimes(1);
  first.resolve({
    projectId: "project-a",
    receipt: { ...receipt, status: "failed", error: "项目测试名单已变化，请重新确认。" },
  });
  await flush();
  expect(dialog.querySelector("[role='alert']")?.textContent).toBe(
    "项目测试名单已变化，请重新确认。",
  );
  expect(remove.isConnected).toBe(true);
  expect(buttonByText(dialog, "确认删除")).not.toBeDisabled();

  vi.mocked(source.readWorkflow).mockReturnValueOnce(projection.promise);
  click(buttonByText(dialog, "确认删除"));
  await flush();
  expect(dialog.isConnected).toBe(false);
  const add = buttonByLabel(container, "添加测试成员");
  expect(add).toBeDisabled();
  expect(remove.isConnected).toBe(true);
  projection.resolve({ ...view, revision: 2, projectRoleMembers: [] });
  await flush();
  expect(remove.isConnected).toBe(false);
  expect(container.textContent).toContain("暂无成员");
  await expect.poll(() => document.activeElement).toBe(add);
  expect(source.command).toHaveBeenLastCalledWith(
    {
      type: "removeProjectRoleMember",
      projectId: member.projectId,
      role: member.role,
      employeeId: member.employeeId,
    },
    expect.anything(),
    view.revision,
  );
});
