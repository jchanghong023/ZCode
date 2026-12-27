// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "bun:test";
import type { AIReqProjectServices } from "../../../packages/services/src/aireq/index.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  deferred,
  flush,
  makeSource,
  makeView,
  setInputValue,
  wait,
} from "../ui-projects/helpers.js";
import { initProjectFlow, mountShell, pressEscape, visibleDialog } from "./fixtures.js";

beforeEach(initProjectFlow);

it("设置覆盖层重定向跳过链接，返回时恢复设置入口焦点并记住分区", async () => {
  const { container } = mountShell(makeSource());
  await flush();
  const opener = buttonByLabel(container, "设置");
  act(() => opener.focus());
  click(opener);
  const settings = container.querySelector<HTMLElement>("[data-testid='aireq-settings']")!;
  const skip = container.querySelector<HTMLAnchorElement>("a[href='#aireq-settings-main']");
  click(skip);
  expect(document.activeElement?.id).toBe("aireq-settings-main");
  click(buttonByText(settings, "外观"));
  expect(settings.querySelector("h1")?.textContent).toBe("外观");
  await act(async () => {
    const popped = deferred<void>();
    window.addEventListener("popstate", () => popped.resolve(), { once: true });
    click(buttonByLabel(settings, "返回工作区"));
    await popped.promise;
  });
  expect(settings.closest("[hidden], [inert]")).not.toBeNull();
  expect(container.querySelector("a[href='#aireq-main']")).not.toBeNull();
  expect(document.activeElement).toBe(opener);
  click(opener);
  expect(settings.closest("[hidden], [inert]")).toBeNull();
  expect(settings.querySelector("h1")?.textContent).toBe("外观");
});

it("尝试关闭脏配置时先确认；无效保存留在原编辑器，修正后保存并读回配置", async () => {
  const project = {
    id: "project-a",
    name: "记录导出开发",
    defaultBranch: "main",
    revision: 7,
    repositoryUrl: "https://example.com/team/export.git",
    workDirectory: "/srv/original",
  };
  const source = makeSource(
    makeView({
      projects: [project],
      projectRoleMembers: [{ projectId: project.id, employeeId: "s12345678", role: "development" }],
    }),
  );
  const completion = deferred<void>();
  const saveRepository = vi.fn<NonNullable<AIReqProjectServices["saveRepository"]>>(
    () => completion.promise,
  );
  source.projects = { saveRepository, readDevelopmentRoot: () => undefined };
  const { container } = mountShell(source);
  await flush();
  click(buttonByLabel(container, "设置"));
  const edit = buttonByText(container, "编辑配置");
  click(edit);
  const editor = visibleDialog("编辑项目配置");
  const path = editor.querySelector<HTMLInputElement>("#project-work-directory")!;
  setInputValue(path, "relative/path");
  pressEscape(path);
  const confirmation = visibleDialog("保存更改？");
  click(buttonByText(confirmation, "保存并离开"));
  await flush();
  expect(saveRepository).not.toHaveBeenCalled();
  expect(confirmation.isConnected).toBe(false);
  expect(editor.textContent).toContain("请输入项目工作目录的绝对路径。");
  await wait(20);
  expect(document.activeElement).toBe(path);

  setInputValue(path, "  /srv/reconfigured  ");
  pressEscape(path);
  click(buttonByText(visibleDialog("保存更改？"), "保存并离开"));
  expect(saveRepository).toHaveBeenCalledWith({
    projectId: project.id,
    repositoryUrl: project.repositoryUrl,
    defaultBranch: project.defaultBranch,
    workDirectory: "/srv/reconfigured",
    expectedRevision: 7,
    operationId: expect.any(String),
  });
  expect(buttonByText(visibleDialog("保存更改？"), "保存中…")).toBeDisabled();
  vi.mocked(source.readWorkflow).mockResolvedValue(
    makeView({
      projects: [{ ...project, revision: 8, workDirectory: "/srv/reconfigured" }],
      projectRoleMembers: [{ projectId: project.id, employeeId: "s12345678", role: "development" }],
    }),
  );
  completion.resolve();
  await flush();
  expect(editor.isConnected).toBe(false);
  expect(container.querySelector("article")?.textContent).toContain("/srv/reconfigured");
  expect(container.querySelector("article")?.textContent).not.toContain("/srv/original");
  expect(container.textContent).toContain("项目配置已保存。");
});

it("已打开的项目配置被服务端拒绝保存时，已保存目录和输入草稿都不变", async () => {
  const project = {
    id: "project-a",
    name: "需授权的项目",
    defaultBranch: "main",
    revision: 7,
    repositoryUrl: "https://example.com/team/repo.git",
    workDirectory: "/srv/current",
  };
  const source = makeSource(makeView({
    projects: [project],
    projectRoleMembers: [{ projectId: project.id, employeeId: "s12345678", role: "development" }],
  }));
  const denial = "只有开发成员可以执行此操作。";
  const saveRepository = vi.fn<NonNullable<AIReqProjectServices["saveRepository"]>>()
    .mockRejectedValue(Object.assign(new Error(denial), {
      code: "BUSINESS_RULE_VIOLATION",
      publicMessage: true,
    }));
  source.projects = { saveRepository, readDevelopmentRoot: () => undefined };
  const { container } = mountShell(source);
  await flush();
  click(buttonByLabel(container, "设置"));
  click(buttonByText(container, "编辑配置"));
  const editor = visibleDialog("编辑项目配置");
  const path = editor.querySelector<HTMLInputElement>("#project-work-directory")!;
  setInputValue(path, "/srv/proposed");
  click(buttonByText(editor, "保存配置"));
  await flush();

  expect(editor.isConnected).toBe(true);
  expect(editor.textContent).toContain(denial);
  expect(path.value).toBe("/srv/proposed");
  expect(container.querySelector("article")?.textContent).toContain("/srv/current");
  expect(container.querySelector("article")?.textContent).not.toContain("/srv/proposed");
  expect(container.textContent).not.toContain("项目配置已保存。");
});

it("配置期间目录更新导致原入口消失，关闭编辑器改为聚焦项目搜索", async () => {
  const project = {
    id: "project-a",
    name: "记录导出开发",
    defaultBranch: "main",
    revision: 1,
  };
  const view = makeView({ projects: [project], roleAdministrator: true });
  const source = makeSource(view);
  const saveRepository = vi.fn<NonNullable<AIReqProjectServices["saveRepository"]>>();
  source.projects = { saveRepository, readDevelopmentRoot: () => undefined };
  let workflowChanged: () => void = () => {
    throw new Error("Workflow not subscribed");
  };
  vi.mocked(source.subscribeWorkflow).mockImplementation((listener) => {
    workflowChanged = listener;
    return () => {};
  });
  const { container } = mountShell(source);
  await flush();
  click(buttonByLabel(container, "设置"));
  const search = container.querySelector<HTMLInputElement>("#project-settings-search")!;
  setInputValue(search, "记录导出");
  const edit = buttonByText(container, "编辑配置");
  click(edit);
  const editor = visibleDialog("编辑项目配置");

  vi.mocked(source.readWorkflow).mockResolvedValue({
    ...view,
    revision: 2,
    projects: [{ ...project, name: "报表开发", revision: 2 }],
  });
  act(workflowChanged);
  await flush();
  expect(editor.textContent).toContain("报表开发");
  expect(edit.isConnected).toBe(false);
  click(buttonByText(editor, "取消"));
  await wait(20);
  expect(editor.isConnected).toBe(false);
  expect(document.activeElement).toBe(search);
  expect(search.value).toBe("记录导出");
  expect(container.textContent).toContain("没有匹配的项目。");
  expect(saveRepository).not.toHaveBeenCalled();
});
