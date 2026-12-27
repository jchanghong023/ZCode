// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { AIReqProjectSettings } from "@/aireq/settings/AIReqProjectSettings.js";
import type {
  AIReqProject,
  AIReqSettingsDraftActions,
  AIReqWorkflowView,
} from "@/aireq/contract.js";
import type { AIReqProjectServices } from "@zcode/services/aireq";
import {
  buttonByText,
  click,
  deferred,
  flush,
  initEmployee,
  makeSource,
  makeView,
  mount,
  setInputValue,
  submitForm,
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

const projectA: AIReqProject = {
  id: "project-a",
  name: "项目A开发",
  revision: 7,
  defaultBranch: "main",
  repositoryUrl: "ssh://git@example.com/team/a.git",
  workDirectory: "/srv/a",
};
const projectB: AIReqProject = {
  id: "project-b",
  name: "项目B开发",
  revision: 2,
  defaultBranch: "develop",
};

const devMember = {
  projectId: "project-a",
  employeeId: "s12345678",
  role: "development" as const,
};

function settingsView(overrides: Partial<AIReqWorkflowView> = {}) {
  return makeView({
    projects: [projectA, projectB],
    requirements: [],
    releases: [
      {
        id: "release-1",
        projectId: "project-a",
        title: "发布一",
        createdAt: "2026-11-01T00:00:00Z",
        requirementCount: 1,
        completedRequirementCount: 0,
        confirmedRequirementCount: 0,
      },
    ],
    projectRoleMembers: [devMember],
    ...overrides,
  });
}

interface Captured {
  actions: AIReqSettingsDraftActions | null;
  invalidFields: HTMLInputElement[];
  guardCalls: number;
}

function mountSettings(source: FakeSource, options: { guard?: "navigate" | "block" } = {}) {
  const captured: Captured = { actions: null, invalidFields: [], guardCalls: 0 };
  const rendered = mount(
    source,
    <AIReqProjectSettings
      guard={(navigate) => {
        captured.guardCalls += 1;
        if (options.guard !== "block") navigate();
      }}
      onDraftActionsChange={(actions) => {
        captured.actions = actions;
      }}
      onInvalidField={(field) => {
        captured.invalidFields.push(field);
      }}
    />,
  );
  return { ...rendered, captured };
}

function withRepository(source: FakeSource) {
  const saveRepository = vi
    .fn<NonNullable<AIReqProjectServices["saveRepository"]>>()
    .mockResolvedValue(undefined);
  source.projects = {
    saveRepository,
    readDevelopmentRoot: () => undefined,
  };
  return saveRepository;
}

function editButtonFor(container: HTMLElement, projectName: string): HTMLButtonElement {
  const article = [...container.querySelectorAll("article")].find((a) =>
    a.textContent?.includes(projectName),
  )!;
  return [...article.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes("编辑配置"),
  )!;
}

function dialog() {
  return document.body.querySelector<HTMLElement>("[role='dialog']")!;
}

function field(id: string): HTMLInputElement {
  return document.body.querySelector<HTMLInputElement>(`#${id}`)!;
}

describe("AIReqProjectSettings 列表与权限", () => {
  it("展示仓库/分支/工作目录、未配置回退、待配置提示与版本列表", async () => {
    const source = makeSource(settingsView());
    withRepository(source);
    const { container } = mountSettings(source);
    await flush();
    expect(container.textContent).toContain("ssh://git@example.com/team/a.git");
    expect(container.textContent).toContain("main");
    expect(container.textContent).toContain("/srv/a");
    expect(container.textContent).toContain("尚未配置");
    expect(container.textContent).toContain("代码源待配置");
    expect(container.textContent).toContain("Release");
    expect(container.textContent).toContain("发布一");
    expect(editButtonFor(container, "项目A开发")).not.toBeDisabled();
    // dev membership only for project-a
    expect(editButtonFor(container, "项目B开发")).toBeDisabled();
  });

  it("非开发成员只读：编辑按钮禁用，管理员可编辑任意项目", async () => {
    const source = makeSource(settingsView({ projectRoleMembers: [] }));
    withRepository(source);
    const { container } = mountSettings(source);
    await flush();
    expect(editButtonFor(container, "项目A开发")).toBeDisabled();
    expect(editButtonFor(container, "项目B开发")).toBeDisabled();
    const adminSource = makeSource(
      settingsView({ projectRoleMembers: [], roleAdministrator: true }),
    );
    withRepository(adminSource);
    const second = mountSettings(adminSource);
    await flush();
    expect(editButtonFor(second.container, "项目A开发")).not.toBeDisabled();
    expect(editButtonFor(second.container, "项目B开发")).not.toBeDisabled();
  });

  it("缺少仓库保存能力时即便管理员也不可编辑", async () => {
    const source = makeSource(settingsView({ roleAdministrator: true }));
    // no source.projects -> canSaveRepository false
    const { container } = mountSettings(source);
    await flush();
    expect(editButtonFor(container, "项目A开发")).toBeDisabled();
  });

  it("按名称/仓库地址/工作目录搜索，无匹配给出提示", async () => {
    const source = makeSource(settingsView());
    withRepository(source);
    const { container } = mountSettings(source);
    await flush();
    const search = container.querySelector<HTMLInputElement>("#project-settings-search")!;
    expect(search.placeholder).toContain("搜索项目名称或仓库地址");
    setInputValue(search, "team/a.git");
    await flush();
    expect(container.textContent).toContain("项目A开发");
    expect(container.textContent).not.toContain("项目B开发");
    setInputValue(search, "/srv/a");
    await flush();
    expect(container.textContent).toContain("项目A开发");
    setInputValue(search, "不存在的项目xyz");
    await flush();
    expect(container.textContent).toContain("没有匹配的项目。");
    expect(container.querySelectorAll("article")).toHaveLength(0);
  });

  it("加载中提示、加载失败提醒与刷新按钮重新读取", async () => {
    const gate = deferred<AIReqWorkflowView>();
    const source = makeSource(settingsView());
    withRepository(source);
    vi.mocked(source.readWorkflow).mockImplementationOnce(() => gate.promise);
    const { container } = mountSettings(source);
    await flush();
    expect(container.textContent).toContain("正在读取云龙项目…");
    gate.resolve(settingsView());
    await flush();
    await flush();
    const before = vi.mocked(source.refreshProjects).mock.calls.length;
    click(buttonByText(container, "刷新项目"));
    await flush();
    expect(vi.mocked(source.refreshProjects).mock.calls.length).toBeGreaterThan(before);

    const refreshed = settingsView({
      projects: [
        projectA,
        projectB,
        { id: "project-c", name: "项目C开发", revision: 1, defaultBranch: "main" },
      ],
    });
    vi.mocked(source.refreshProjects).mockResolvedValueOnce(refreshed);
    click(buttonByText(container, "刷新项目"));
    await flush();
    await flush();
    expect(container.textContent).toContain("项目C开发");
    vi.mocked(source.refreshProjects).mockRejectedValueOnce(new Error("down"));
    click(buttonByText(container, "刷新项目"));
    await flush();
    await flush();
    expect(container.querySelector("[role='alert']")?.textContent).toContain("刷新项目失败");

    const failing = makeSource(settingsView());
    withRepository(failing);
    vi.mocked(failing.readWorkflow).mockRejectedValue(new Error("down"));
    const second = mountSettings(failing);
    await flush();
    await flush();
    expect(second.container.querySelector("[role='alert']")?.textContent).toContain(
      "操作暂时未能完成",
    );
  });

  it("无云龙项目时给出暂无项目提示", async () => {
    const source = makeSource(settingsView({ projects: [], releases: [] }));
    withRepository(source);
    const { container } = mountSettings(source);
    await flush();
    await flush();
    expect(container.textContent).toContain("暂无名称包含「开发」的云龙项目。");
  });
});

describe("AIReqProjectSettings 编辑与保存", () => {
  async function openEditor(container: HTMLElement, name = "项目A开发") {
    click(editButtonFor(container, name));
    await flush();
    return dialog();
  }

  it("打开编辑预填当前值，未修改时不可保存；修改工作目录后可保存并回传基线版本", async () => {
    const source = makeSource(settingsView());
    const saveRepository = withRepository(source);
    const { container } = mountSettings(source);
    await flush();
    await openEditor(container);
    expect(field("project-repository").value).toBe("ssh://git@example.com/team/a.git");
    expect(field("project-default-branch").value).toBe("main");
    expect(field("project-work-directory").value).toBe("/srv/a");
    expect(buttonByText(document.body, "保存配置")).toBeDisabled();
    setInputValue(field("project-work-directory"), "  /srv/a2  ");
    await flush();
    const save = buttonByText(document.body, "保存配置");
    expect(save).not.toBeDisabled();
    click(save);
    await flush();
    await flush();
    expect(saveRepository).toHaveBeenCalledTimes(1);
    expect(saveRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-a",
        repositoryUrl: "ssh://git@example.com/team/a.git",
        defaultBranch: "main",
        workDirectory: "/srv/a2",
        expectedRevision: 7,
        operationId: expect.any(String),
      }),
    );
    expect(document.body.querySelector("[role='dialog']")).toBeNull();
    expect(container.textContent).toContain("项目配置已保存。");
  });

  it("保存失败保留弹窗与输入并显示错误，同载荷重试复用 operationId，改值后换新 ID", async () => {
    const source = makeSource(settingsView());
    const saveRepository = withRepository(source);
    vi.mocked(saveRepository).mockRejectedValueOnce(new Error("boom"));
    const { container } = mountSettings(source);
    await flush();
    await openEditor(container);
    setInputValue(field("project-work-directory"), "/srv/b");
    await flush();
    click(buttonByText(document.body, "保存配置"));
    await flush();
    await flush();
    expect(document.body.querySelector("[role='dialog']")).not.toBeNull();
    const alert = dialog().querySelector("[role='alert']");
    expect(alert?.textContent).toMatch(/保存项目配置失败|操作暂时未能完成/);
    expect(field("project-work-directory").value).toBe("/srv/b");
    const firstId = saveRepository.mock.calls[0]?.[0].operationId;
    expect(firstId).toEqual(expect.any(String));
    click(buttonByText(document.body, "保存配置"));
    await flush();
    await flush();
    const secondId = saveRepository.mock.calls[1]?.[0].operationId;
    expect(secondId).toBe(firstId);
    expect(document.body.querySelector("[role='dialog']")).toBeNull();
    // reopen, change again -> new operation id
    await openEditor(container);
    setInputValue(field("project-work-directory"), "/srv/c");
    await flush();
    click(buttonByText(document.body, "保存配置"));
    await flush();
    await flush();
    const thirdId = saveRepository.mock.calls[2]?.[0].operationId;
    expect(thirdId).toEqual(expect.any(String));
    expect(thirdId).not.toBe(firstId);
  });

  it("非法仓库地址、分支与相对工作目录逐项报错并聚焦首个非法字段", async () => {
    const source = makeSource(settingsView());
    const saveRepository = withRepository(source);
    const { container, captured } = mountSettings(source);
    await flush();
    await openEditor(container);
    const form = dialog().querySelector("form")!;
    setInputValue(field("project-repository"), "本地路径/repo");
    submitForm(form);
    await flush();
    expect(dialog().textContent).toContain("请输入含主机的 HTTP(S)、SSH、git URL");
    expect(captured.invalidFields.at(-1)?.id).toBe("project-repository");
    expect(saveRepository).not.toHaveBeenCalled();

    setInputValue(field("project-repository"), "https://git.example.com/team/a.git");
    setInputValue(field("project-default-branch"), "-bad..branch");
    submitForm(form);
    await flush();
    expect(dialog().textContent).toContain("请输入有效的默认分支名称。");
    expect(captured.invalidFields.at(-1)?.id).toBe("project-default-branch");

    setInputValue(field("project-default-branch"), "main");
    setInputValue(field("project-work-directory"), "relative/path");
    submitForm(form);
    await flush();
    expect(dialog().textContent).toContain("请输入项目工作目录的绝对路径。");
    expect(captured.invalidFields.at(-1)?.id).toBe("project-work-directory");
    expect(saveRepository).not.toHaveBeenCalled();
  });

  it("保存进行中显示保存中且草稿动作不可丢弃，完成后关闭", async () => {
    const source = makeSource(settingsView());
    const saveRepository = withRepository(source);
    const gate = deferred<void>();
    vi.mocked(saveRepository).mockImplementation(() => gate.promise);
    const { container, captured } = mountSettings(source);
    await flush();
    await openEditor(container);
    setInputValue(field("project-work-directory"), "/srv/slow");
    await flush();
    expect(captured.actions?.canSave).toBe(true);
    expect(captured.actions?.canDiscard).toBe(true);
    click(buttonByText(document.body, "保存配置"));
    await flush();
    expect(buttonByText(document.body, "保存中…")).toBeDisabled();
    expect(captured.actions?.canDiscard).toBe(false);
    gate.resolve();
    await flush();
    await flush();
    expect(document.body.querySelector("[role='dialog']")).toBeNull();
    expect(container.textContent).toContain("项目配置已保存。");
  });

  it("草稿动作可由设置页触发保存与丢弃；干净时动作收起为 null", async () => {
    const source = makeSource(settingsView());
    const saveRepository = withRepository(source);
    const { container, captured } = mountSettings(source);
    await flush();
    await openEditor(container);
    expect(captured.actions).toBeNull();
    setInputValue(field("project-work-directory"), "/srv/draft");
    await flush();
    expect(captured.actions?.canSave).toBe(true);
    // discard via page-level actions closes without saving
    act(() => captured.actions!.discard());
    await flush();
    expect(document.body.querySelector("[role='dialog']")).toBeNull();
    expect(saveRepository).not.toHaveBeenCalled();
    await flush();
    expect(captured.actions).toBeNull();
  });

  it("守卫拦截时取消不关闭弹窗且修改保留", async () => {
    const source = makeSource(settingsView());
    withRepository(source);
    const blocked = mountSettings(source, { guard: "block" });
    await flush();
    await openEditor(blocked.container);
    setInputValue(field("project-work-directory"), "/srv/keep");
    await flush();
    click(buttonByText(document.body, "取消"));
    await flush();
    expect(blocked.captured.guardCalls).toBe(1);
    expect(document.body.querySelector("[role='dialog']")).not.toBeNull();
    expect(field("project-work-directory").value).toBe("/srv/keep");
  });

  it("守卫放行时取消关闭弹窗", async () => {
    const source = makeSource(settingsView());
    withRepository(source);
    const allowed = mountSettings(source);
    await flush();
    await openEditor(allowed.container);
    setInputValue(field("project-work-directory"), "/srv/keep2");
    await flush();
    click(buttonByText(document.body, "取消"));
    await flush();
    expect(allowed.captured.guardCalls).toBe(1);
    expect(document.body.querySelector("[role='dialog']")).toBeNull();
  });
});

describe("AIReqProjectSettings 无仓库配置能力", () => {
  it("仅展示工作目录，按工作目录搜索，保存时仓库与分支置空", async () => {
    const source = makeSource(settingsView());
    source.capabilities = { ...source.capabilities, canConfigureProjectRepository: false };
    const saveRepository = withRepository(source);
    const { container } = mountSettings(source);
    await flush();
    expect(container.textContent).not.toContain("仓库地址");
    expect(container.textContent).not.toContain("代码源待配置");
    const search = container.querySelector<HTMLInputElement>("#project-settings-search")!;
    expect(search.placeholder).toContain("搜索项目名称或工作目录");
    setInputValue(search, "team/a.git");
    await flush();
    expect(container.textContent).toContain("没有匹配的项目。");
    setInputValue(search, "");
    await flush();
    click(editButtonFor(container, "项目A开发"));
    await flush();
    expect(dialog().querySelector("#project-repository")).toBeNull();
    expect(field("project-work-directory").value).toBe("/srv/a");
    setInputValue(field("project-work-directory"), "/srv/only-dir");
    await flush();
    click(buttonByText(document.body, "保存配置"));
    await flush();
    await flush();
    expect(saveRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        repositoryUrl: "",
        defaultBranch: "",
        workDirectory: "/srv/only-dir",
      }),
    );
  });
});
