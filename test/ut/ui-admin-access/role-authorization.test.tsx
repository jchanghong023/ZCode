// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "bun:test";
import type { AIReqWorkflowResult } from "../../../packages/services/src/aireq/index.js";
import { AIReqRolesPage } from "../../../packages/ui/src/aireq/shell/AIReqRolesPage.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  deferred,
  flush,
  makeSource,
  makeView,
  menuItemByText,
  mount,
  openWithKeyboard,
  pickItem,
} from "../ui-projects/helpers.js";
import { initProjectFlow } from "../ui-project-flows/fixtures.js";

beforeEach(initProjectFlow);

it("项目授权被拒后，切换项目不会把失败原因或已选人员带到另一个项目", async () => {
  const view = makeView({
    roleAdministrator: true,
    projects: [
      { id: "project-a", name: "项目甲", revision: 0, defaultBranch: "main" },
      { id: "project-b", name: "项目乙", revision: 0, defaultBranch: "main" },
    ],
  });
  const source = makeSource(view);
  vi.mocked(source.searchDirectoryPeople).mockResolvedValue([
    {
      account: "s11111111",
      employeeNumber: "11111111",
      nameZh: "甲成员",
      nameEn: "Member A",
      nickname: "",
    },
    {
      account: "s22222222",
      employeeNumber: "22222222",
      nameZh: "乙成员",
      nameEn: "Member B",
      nickname: "",
    },
  ]);
  const decision = deferred<AIReqWorkflowResult>();
  vi.mocked(source.command).mockReturnValueOnce(decision.promise);
  const { container } = mount(source, <AIReqRolesPage />);
  await flush();
  const confirm = () => buttonByText(container, "确认添加");
  async function chooseMember(name: string) {
    click(buttonByLabel(container, "选择成员"));
    const findMember = () =>
      [...document.body.querySelectorAll<HTMLElement>("[role='option']")].find((option) =>
        option.textContent?.includes(name),
      );
    await expect.poll(findMember).toBeDefined();
    click(findMember());
    await flush();
  }

  click(buttonByLabel(container, "添加开发成员"));
  await chooseMember("甲成员");
  click(confirm());
  const projectPicker = container.querySelector<HTMLButtonElement>("#role-project")!;
  expect(projectPicker.disabled).toBe(true);
  const receipt = {
    operationId: "add-developer",
    type: "addProjectRoleMember",
    startedAt: "2026-12-01T08:00:00Z",
    revision: view.revision,
  };
  decision.resolve({
    projectId: "project-a",
    receipt: {
      ...receipt,
      status: "failed",
      error: "项目甲的授权已变化，请联系项目负责人。",
    },
  });
  await flush();
  expect(container.querySelector("[role='alert']")?.textContent).toBe(
    "项目甲的授权已变化，请联系项目负责人。",
  );
  expect(confirm().disabled).toBe(false);
  expect(projectPicker.disabled).toBe(false);

  openWithKeyboard(projectPicker);
  await flush();
  pickItem(menuItemByText(document.body, "项目乙"));
  await flush();
  expect(container.querySelector("form")).toBeNull();
  expect(container.querySelector("[role='alert']")).toBeNull();
  click(buttonByLabel(container, "添加开发成员"));
  expect(confirm().disabled).toBe(true);
  expect(container.querySelector("form")?.textContent).not.toContain("甲成员");
  await chooseMember("乙成员");
  vi.mocked(source.command).mockResolvedValueOnce({
    projectId: "project-b",
    receipt: { ...receipt, status: "completed" },
  });
  vi.mocked(source.readWorkflow).mockResolvedValue({
    ...view,
    revision: view.revision + 1,
    projectRoleMembers: [{ projectId: "project-b", role: "development", employeeId: "s22222222" }],
  });
  click(confirm());
  await flush();
  expect(source.command).toHaveBeenCalledTimes(2);
  expect(source.command).toHaveBeenNthCalledWith(
    1,
    {
      type: "addProjectRoleMember",
      projectId: "project-a",
      role: "development",
      employeeId: "s11111111",
    },
    expect.anything(),
    view.revision,
  );
  expect(source.command).toHaveBeenNthCalledWith(
    2,
    {
      type: "addProjectRoleMember",
      projectId: "project-b",
      role: "development",
      employeeId: "s22222222",
    },
    expect.anything(),
    view.revision,
  );
  expect(container.querySelector("form")).toBeNull();
  expect(container.querySelector("[aria-label='开发名单成员']")?.textContent).toContain("22222222");
  expect(container.querySelector("[role='alert']")).toBeNull();
});
