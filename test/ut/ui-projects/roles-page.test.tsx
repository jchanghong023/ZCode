// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AIReqRolesPage } from "@/aireq/shell/AIReqRolesPage.js";
import type { AIReqProjectRoleMember, AIReqWorkflowView } from "@zcode/services/aireq";
import {
  buttonByLabel,
  buttonByText,
  click,
  deferred,
  flush,
  initEmployee,
  makeSource,
  makeView,
  menuItemByText,
  mount,
  openWithKeyboard,
  pickItem,
  setFiles,
  setInputValue,
  submitForm,
  wait,
  type FakeSource,
} from "./helpers.js";

beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Member = AIReqProjectRoleMember & {
  name?: { zh: string; en: string };
  employeeNumber?: string;
};

const member = (
  employeeId: string,
  role: "development" | "testing",
  zhName: string,
  projectId = "project-a",
): Member => ({
  projectId,
  employeeId,
  role,
  name: { zh: zhName, en: `${zhName}EN` },
});

function rolesView(overrides: Parameters<typeof makeView>[0] = {}) {
  return makeView({
    projects: [
      { id: "project-a", name: "项目A开发", revision: 0, defaultBranch: "main" },
      { id: "project-b", name: "项目B开发", revision: 0, defaultBranch: "main" },
    ],
    requirements: [],
    releases: [],
    projectRoleMembers: [
      member("s87654321", "development", "李四"),
      member("s12345678", "development", "张三"),
      member("s22222222", "testing", "王五"),
      member("s33333333", "development", "赵六", "project-b"),
    ],
    ...overrides,
  });
}

function renderRoles(source: FakeSource) {
  return mount(source, <AIReqRolesPage />);
}

const person = {
  account: "s11111111",
  employeeNumber: "11111111",
  nameZh: "钱七",
  nameEn: "Qian Qi",
  nickname: "",
  department: "研发部",
};

describe("AIReqRolesPage 渲染与权限", () => {
  it("管理员看到本人标记、排序后的双名单与完整角色说明", async () => {
    const source = makeSource(rolesView({ roleAdministrator: true }));
    const { container } = renderRoles(source);
    await flush();
    expect(container.textContent).toContain("项目角色");
    expect(container.textContent).toContain("我的项目角色：管理员（拥有开发与测试权限）");
    expect(container.textContent).toContain("本人");
    // development list sorted by employeeId: self (…12345678) before 李四 (…87654321)
    const devSection = container.querySelector("section[aria-labelledby='role-list-development']");
    const rows = [...devSection!.querySelectorAll("tbody tr")].map((r) => r.textContent);
    expect(rows[0]).toContain("张三");
    expect(rows[1]).toContain("李四");
    expect(rows[1]).toContain("87654321");
    expect(buttonByLabel(container, "添加开发成员")).not.toBeDisabled();
    expect(buttonByLabel(container, "添加测试成员")).not.toBeDisabled();
    expect(buttonByLabel(container, "导入开发名单")).not.toBeDisabled();
    expect(buttonByLabel(container, "从开发名单删除 87654321")).not.toBeDisabled();
    expect(container.textContent).not.toContain("申请项目权限时");
  });

  it("开发成员看到开发角色说明且增删/导入全部禁用", async () => {
    const source = makeSource(rolesView());
    const { container } = renderRoles(source);
    await flush();
    expect(container.textContent).toContain("我的项目角色：开发");
    expect(container.textContent).toContain("你还可以发起方案评审");
    expect(buttonByLabel(container, "添加开发成员")).toBeDisabled();
    expect(buttonByLabel(container, "导入测试名单")).toBeDisabled();
    expect(buttonByLabel(container, "从开发名单删除 12345678")).toBeDisabled();
    expect(container.textContent).toContain("申请项目权限时，请向项目负责人提供工号");
  });

  it("无角色成员看到未加入名单说明与加入后的提示", async () => {
    const source = makeSource(
      rolesView({
        projectRoleMembers: [member("s87654321", "development", "李四")],
      }),
    );
    const { container } = renderRoles(source);
    await flush();
    expect(container.textContent).toContain("我的项目角色：未加入开发或测试名单");
    expect(container.textContent).toContain("加入开发或测试名单后，可发起方案评审");
  });

  it("双角色成员以顿号连接角色名", async () => {
    const source = makeSource(
      rolesView({
        projectRoleMembers: [
          member("s12345678", "development", "张三"),
          member("s12345678", "testing", "张三"),
        ],
      }),
    );
    const { container } = renderRoles(source);
    await flush();
    expect(container.textContent).toContain("我的项目角色：开发、测试");
  });

  it("数据未就绪时添加禁用，就绪后管理员可用", async () => {
    const gate = deferred<AIReqWorkflowView>();
    const source = makeSource(rolesView({ roleAdministrator: true }));
    vi.mocked(source.readWorkflow).mockImplementation(() => gate.promise);
    const { container } = renderRoles(source);
    await flush();
    expect(buttonByLabel(container, "添加开发成员")).toBeDisabled();
    gate.resolve(rolesView({ roleAdministrator: true }));
    await flush();
    await flush();
    expect(buttonByLabel(container, "添加开发成员")).not.toBeDisabled();
  });

  it("无项目时显示暂无项目且选择器禁用", async () => {
    const source = makeSource(
      rolesView({ projects: [], projectRoleMembers: [], requirements: [], releases: [] }),
    );
    const { container } = renderRoles(source);
    await flush();
    expect(container.textContent).toContain("暂无项目");
    expect(container.querySelector("#role-project")).toBeDisabled();
  });
});

describe("AIReqRolesPage 搜索与项目切换", () => {
  it("按姓名、工号搜索本名单，不影响另一名单，并给出无匹配提示", async () => {
    const source = makeSource(rolesView({ roleAdministrator: true }));
    const { container } = renderRoles(source);
    await flush();
    const devSearch = container.querySelector<HTMLInputElement>(
      "input[aria-label='搜索开发名单']",
    )!;
    setInputValue(devSearch, "李四");
    await flush();
    const devSection = container.querySelector("section[aria-labelledby='role-list-development']");
    expect(devSection!.textContent).toContain("李四");
    expect(devSection!.textContent).not.toContain("张三");
    // testing list untouched
    const testSection = container.querySelector("section[aria-labelledby='role-list-testing']");
    expect(testSection!.textContent).toContain("王五");
    setInputValue(devSearch, "不存在的人");
    await flush();
    expect(devSection!.textContent).toContain("没有匹配的成员。");
    setInputValue(devSearch, "22222222");
    await flush();
    expect(devSection!.textContent).toContain("没有匹配的成员。");
  });

  it("切换项目后名单与摘要随新项目变化且搜索被重置", async () => {
    const source = makeSource(rolesView({ roleAdministrator: true }));
    const { container } = renderRoles(source);
    await flush();
    const devSearch = container.querySelector<HTMLInputElement>(
      "input[aria-label='搜索开发名单']",
    )!;
    setInputValue(devSearch, "赵六");
    await flush();
    const trigger = container.querySelector<HTMLElement>("#role-project")!;
    openWithKeyboard(trigger);
    await flush();
    pickItem(menuItemByText(document.body, "项目B开发"));
    await flush();
    await flush();
    const devSection = container.querySelector("section[aria-labelledby='role-list-development']");
    expect(devSection!.textContent).toContain("赵六");
    expect(devSection!.textContent).not.toContain("张三");
    expect(buttonByLabel(container, "添加开发成员")).not.toBeDisabled();
    expect(devSearch.value).toBe("");
  });
});

describe("AIReqRolesPage 添加成员", () => {
  async function openAddForm(container: HTMLElement, label: string) {
    click(buttonByLabel(container, label));
    await flush();
    return container.querySelector("form")!;
  }

  it("从人员选择器选中白名单人员后提交 addProjectRoleMember 命令", async () => {
    const source = makeSource(rolesView({ roleAdministrator: true }));
    vi.mocked(source.searchDirectoryPeople).mockImplementation(async (q: string) =>
      q.includes("钱") ? [person] : [],
    );
    const { container } = renderRoles(source);
    await flush();
    await openAddForm(container, "添加开发成员");
    const confirm = buttonByText(container, "确认添加");
    expect(confirm).toBeDisabled();
    click(buttonByLabel(container, "选择成员"));
    await flush();
    const search = document.body.querySelector<HTMLInputElement>("input[aria-label='搜索人员']")!;
    setInputValue(search, "钱七");
    await wait(220);
    const item = [...document.body.querySelectorAll<HTMLElement>("[cmdk-item]")].find((el) =>
      el.textContent?.includes("钱七"),
    )!;
    expect(item).toBeTruthy();
    click(item);
    await flush();
    expect(confirm).not.toBeDisabled();
    click(confirm);
    await flush();
    await flush();
    expect(source.command).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "addProjectRoleMember",
        projectId: "project-a",
        role: "development",
        employeeId: "s11111111",
      }),
      expect.anything(),
      expect.anything(),
    );
    // form closed after success
    expect(container.querySelector("form")).toBeNull();
  });

  it("人员搜索失败可重试并继续选人", async () => {
    const source = makeSource(rolesView({ roleAdministrator: true }));
    vi.mocked(source.searchDirectoryPeople)
      .mockRejectedValueOnce(new Error("directory down"))
      .mockImplementation(async () => [person]);
    const { container } = renderRoles(source);
    await flush();
    await openAddForm(container, "添加测试成员");
    click(buttonByLabel(container, "选择成员"));
    await wait(220);
    const retry = buttonByText(document.body, "读取失败，重试");
    click(retry);
    await wait(220);
    const item = [...document.body.querySelectorAll<HTMLElement>("[cmdk-item]")].find((el) =>
      el.textContent?.includes("钱七"),
    );
    expect(item).toBeTruthy();
  });

  it("添加命令失败时保留表单并显示错误，修改后重试成功", async () => {
    const source = makeSource(rolesView({ roleAdministrator: true }));
    vi.mocked(source.searchDirectoryPeople).mockImplementation(async () => [person]);
    const { container } = renderRoles(source);
    await flush();
    await openAddForm(container, "添加开发成员");
    click(buttonByLabel(container, "选择成员"));
    await wait(220);
    const item = [...document.body.querySelectorAll<HTMLElement>("[cmdk-item]")].find((el) =>
      el.textContent?.includes("钱七"),
    )!;
    click(item);
    await flush();
    vi.mocked(source.command).mockRejectedValueOnce(new Error("boom"));
    click(buttonByText(container, "确认添加"));
    await flush();
    await flush();
    const alert = container.querySelector("[role='alert']");
    expect(alert?.textContent).toContain("操作暂时未能完成");
    expect(buttonByText(container, "确认添加")).not.toBeDisabled();
    // retry succeeds (default mock resolves)
    click(buttonByText(container, "确认添加"));
    await flush();
    await flush();
    expect(container.querySelector("form")).toBeNull();
  });

  it("取消添加关闭表单且不发命令", async () => {
    const source = makeSource(rolesView({ roleAdministrator: true }));
    const { container } = renderRoles(source);
    await flush();
    await openAddForm(container, "添加开发成员");
    click(buttonByText(container, "取消"));
    await flush();
    expect(container.querySelector("form")).toBeNull();
    expect(source.command).not.toHaveBeenCalled();
  });
});

describe("AIReqRolesPage 删除成员", () => {
  it("删除弹窗展示项目、名单与工号，取消不发命令", async () => {
    const source = makeSource(rolesView({ roleAdministrator: true }));
    const { container } = renderRoles(source);
    await flush();
    click(buttonByLabel(container, "从开发名单删除 87654321"));
    await flush();
    const dialog = document.body.querySelector("[role='dialog']")!;
    expect(dialog.textContent).toContain("从「项目A开发」的开发名单删除 87654321？");
    click(buttonByText(dialog, "取消"));
    await flush();
    expect(document.body.querySelector("[role='dialog']")).toBeNull();
    expect(source.command).not.toHaveBeenCalled();
  });

  it("取消删除后焦点回到触发删除的按钮", async () => {
    const source = makeSource(rolesView({ roleAdministrator: true }));
    const { container } = renderRoles(source);
    await flush();
    const trigger = buttonByLabel(container, "从开发名单删除 87654321");
    click(trigger);
    await flush();
    const dialog = document.body.querySelector<HTMLElement>("[role='dialog']")!;
    click(buttonByText(dialog, "取消"));
    await flush();
    await wait(80);
    expect(document.activeElement).toBe(trigger);
  });

  it("确认删除发出 removeProjectRoleMember 命令后关闭弹窗", async () => {
    const source = makeSource(rolesView({ roleAdministrator: true }));
    const { container } = renderRoles(source);
    await flush();
    click(buttonByLabel(container, "从测试名单删除 22222222"));
    await flush();
    const dialog = document.body.querySelector("[role='dialog']")!;
    click(buttonByText(dialog, "确认删除"));
    await flush();
    await flush();
    expect(source.command).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "removeProjectRoleMember",
        projectId: "project-a",
        role: "testing",
        employeeId: "s22222222",
      }),
      expect.anything(),
      expect.anything(),
    );
    expect(document.body.querySelector("[role='dialog']")).toBeNull();
  });
});

describe("AIReqRolesPage 导入名单", () => {
  async function openImport(container: HTMLElement, label: string) {
    click(buttonByLabel(container, label));
    await flush();
    return document.body.querySelector<HTMLElement>("[role='dialog']")!;
  }

  it("非 XLSX 文件被拒绝且不调用导入接口", async () => {
    const source = makeSource(rolesView({ roleAdministrator: true }));
    const { container } = renderRoles(source);
    await flush();
    const dialog = await openImport(container, "导入开发名单");
    expect(dialog.textContent).toContain("为「项目A开发」选择与系统白名单同格式的 XLSX");
    const input = dialog.querySelector<HTMLInputElement>("input[type='file']")!;
    setFiles(input, new File(["hello"], "members.txt", { type: "text/plain" }));
    await flush();
    submitForm(dialog.querySelector("form")!);
    await flush();
    expect(dialog.textContent).toContain("请选择不超过 4 MiB 的 XLSX 文件。");
    expect(source.importProjectRoleMembers).not.toHaveBeenCalled();
  });

  it("合法 XLSX 提交中禁用操作，成功后关闭弹窗并按项目/角色导入", async () => {
    const source = makeSource(rolesView({ roleAdministrator: true }));
    const gate = deferred<{ added: number; skipped: number }>();
    vi.mocked(source.importProjectRoleMembers).mockImplementation(() => gate.promise);
    const { container } = renderRoles(source);
    await flush();
    const dialog = await openImport(container, "导入测试名单");
    const input = dialog.querySelector<HTMLInputElement>("input[type='file']")!;
    setFiles(input, new File(["xlsx-bytes"], "members.XLSX"));
    await flush();
    submitForm(dialog.querySelector("form")!);
    await flush();
    expect(buttonByText(dialog, "正在导入…")).toBeTruthy();
    expect(buttonByText(dialog, "取消")).toBeDisabled();
    gate.resolve({ added: 2, skipped: 1 });
    await flush();
    await flush();
    expect(source.importProjectRoleMembers).toHaveBeenCalledWith(
      "project-a",
      "testing",
      expect.any(Uint8Array),
    );
    const bytes = vi.mocked(source.importProjectRoleMembers).mock.calls[0]![2] as Uint8Array;
    expect(new TextDecoder().decode(bytes)).toBe("xlsx-bytes");
    expect(document.body.querySelector("[role='dialog']")).toBeNull();
  });

  it("导入失败显示错误且弹窗保留可重试", async () => {
    const source = makeSource(rolesView({ roleAdministrator: true }));
    vi.mocked(source.importProjectRoleMembers).mockRejectedValue(new Error("bad file"));
    const { container } = renderRoles(source);
    await flush();
    const dialog = await openImport(container, "导入开发名单");
    setFiles(
      dialog.querySelector<HTMLInputElement>("input[type='file']")!,
      new File(["x"], "m.xlsx"),
    );
    await flush();
    submitForm(dialog.querySelector("form")!);
    await flush();
    await flush();
    expect(dialog.textContent).toContain("名单导入失败。");
    expect(buttonByText(dialog, "确认导入")).not.toBeDisabled();
  });
});
