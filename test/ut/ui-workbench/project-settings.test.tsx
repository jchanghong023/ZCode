// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { AIReqProjectSettings } from "../../../packages/ui/src/aireq/settings/AIReqProjectSettings.js";
import type {
  AIReqSettingsDraftActions,
  AIReqWorkflowView,
} from "../../../packages/ui/src/aireq/contract.js";
import {
  buttonByLabel,
  click,
  deferred,
  flush,
  initEmployee,
  makeSource,
  makeView,
  polyfillDom,
  setControlValue,
  withAIReq,
  type FakeSource,
} from "./helpers.js";

polyfillDom();

beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.restoreAllMocks();
});

function setup(
  options: {
    canConfigureRepository?: boolean;
    guard?: (navigate: () => void) => void;
    source?: FakeSource;
  } = {},
) {
  const source =
    options.source ??
    makeSource(makeView(), { canConfigureRepository: options.canConfigureRepository ?? true });
  const actionsSeen: (AIReqSettingsDraftActions | null)[] = [];
  const onDraftActionsChange = vi.fn((a: AIReqSettingsDraftActions | null) => {
    actionsSeen.push(a);
  });
  const onInvalidField = vi.fn();
  const guard = options.guard ?? vi.fn((navigate: () => void) => navigate());
  const view = render(
    withAIReq(
      source,
      <AIReqProjectSettings
        guard={guard}
        onDraftActionsChange={onDraftActionsChange}
        onInvalidField={onInvalidField}
      />,
    ),
  );
  return { ...view, source, actionsSeen, onDraftActionsChange, onInvalidField, guard };
}

function field(id: string): HTMLInputElement {
  const el = document.querySelector<HTMLInputElement>(`#${id}`);
  if (!el) throw new Error(`field not found: ${id}`);
  return el;
}

async function openEditor(projectName: string) {
  const buttons = [...document.querySelectorAll("button")].filter(
    (b) => b.textContent?.trim() === "编辑配置",
  );
  const article = buttons.find((b) => b.closest("article")?.textContent?.includes(projectName));
  if (!article) throw new Error(`editor button not found for ${projectName}`);
  await click(article as HTMLButtonElement);
  await flush(3);
}

describe("AIReqProjectSettings", () => {
  it("lists projects with repository details and filters by search text", async () => {
    setup();
    await flush(4);
    expect(document.body.textContent).toContain("ssh://git@example.com/team/a.git");
    expect(document.body.textContent).toContain("发布一");
    expect(document.body.textContent).toContain("发布二");

    setControlValue(field("project-settings-search"), "项目B");
    await flush(2);
    expect(document.body.textContent).toContain("项目B");
    expect(document.body.textContent).not.toContain("ssh://git@example.com/team/a.git");

    setControlValue(field("project-settings-search"), "不存在xyz");
    await flush(2);
    expect(document.body.textContent).toContain("没有匹配的项目。");

    setControlValue(field("project-settings-search"), "");
    await flush(2);
    expect(document.body.textContent).toContain("项目A");
  });

  it("only development members of the project can edit it", async () => {
    setup();
    await flush(4);
    const buttons = [...document.querySelectorAll("button")].filter(
      (b) => b.textContent?.trim() === "编辑配置",
    ) as HTMLButtonElement[];
    const forA = buttons.find((b) => b.closest("article")?.textContent?.includes("项目A"));
    const forB = buttons.find((b) => b.closest("article")?.textContent?.includes("项目B"));
    expect(forA?.disabled).toBe(false);
    expect(forB?.disabled).toBe(true);
  });

  it("invalid repository and work directory surface field errors and focus the invalid field", async () => {
    const { source, onInvalidField } = setup();
    await flush(4);
    await openEditor("项目A");

    setControlValue(field("project-repository"), "not a url");
    await flush(1);
    await click(buttonByLabel(document.body, "保存配置"));
    await flush(3);
    expect(document.body.textContent).toContain("请输入含主机的 HTTP(S)、SSH、git URL");
    expect(field("project-repository").getAttribute("aria-invalid")).toBe("true");
    expect(onInvalidField).toHaveBeenCalledWith(field("project-repository"));
    expect(source.projects.saveRepository).not.toHaveBeenCalled();

    setControlValue(field("project-repository"), "ssh://git@example.com/team/a.git");
    setControlValue(field("project-work-directory"), "relative/path");
    await flush(1);
    await click(buttonByLabel(document.body, "保存配置"));
    await flush(3);
    expect(document.body.textContent).toContain("请输入项目工作目录的绝对路径。");
    expect(onInvalidField).toHaveBeenLastCalledWith(field("project-work-directory"));
    expect(source.projects.saveRepository).not.toHaveBeenCalled();
    expect(document.querySelector("[role='dialog']")).not.toBeNull();
  });

  it("valid save submits trimmed values with revision and operation id, then closes with a message", async () => {
    const { source } = setup();
    await flush(4);
    await openEditor("项目A");
    setControlValue(field("project-repository"), "  ssh://git@example.com/team/new.git  ");
    setControlValue(field("project-work-directory"), "/srv/new-work");
    await flush(1);
    await click(buttonByLabel(document.body, "保存配置"));
    await flush(4);
    expect(source.projects.saveRepository).toHaveBeenCalledTimes(1);
    const input = vi.mocked(source.projects.saveRepository).mock.calls[0]?.[0];
    expect(input).toMatchObject({
      projectId: "project-a",
      repositoryUrl: "ssh://git@example.com/team/new.git",
      defaultBranch: "main",
      workDirectory: "/srv/new-work",
      expectedRevision: 2,
    });
    expect(typeof input?.operationId).toBe("string");
    expect(document.body.textContent).toContain("项目配置已保存。");
    expect(document.querySelector("[role='dialog']")).toBeNull();
  });

  it("failed save keeps the dialog, shows the error, and retries with the same operation id until the payload changes", async () => {
    const { source } = setup();
    await flush(4);
    vi.mocked(source.projects.saveRepository).mockRejectedValue(new Error("server down"));
    await openEditor("项目A");
    setControlValue(field("project-work-directory"), "/srv/retry-work");
    await flush(1);
    await click(buttonByLabel(document.body, "保存配置"));
    await flush(3);
    expect(document.querySelector("[role='dialog']")).not.toBeNull();
    expect(document.body.textContent).toContain("保存项目配置失败。");

    await click(buttonByLabel(document.body, "保存配置"));
    await flush(3);
    const calls = vi.mocked(source.projects.saveRepository).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1]?.[0].operationId).toBe(calls[0]?.[0].operationId);

    setControlValue(field("project-default-branch"), "release/next");
    await flush(1);
    await click(buttonByLabel(document.body, "保存配置"));
    await flush(3);
    const third = vi.mocked(source.projects.saveRepository).mock.calls[2]?.[0];
    expect(third?.operationId).not.toBe(calls[0]?.[0].operationId);
    expect(third?.defaultBranch).toBe("release/next");
  });

  it("save button stays disabled until tracked fields actually change", async () => {
    setup();
    await flush(4);
    await openEditor("项目A");
    expect(buttonByLabel(document.body, "保存配置").disabled).toBe(true);
    setControlValue(field("project-work-directory"), "/srv/changed");
    await flush(1);
    expect(buttonByLabel(document.body, "保存配置").disabled).toBe(false);
    // Reverting to the baseline disables saving again.
    setControlValue(field("project-work-directory"), "/srv/areq/project-a");
    await flush(1);
    expect(buttonByLabel(document.body, "保存配置").disabled).toBe(true);
  });

  it("registers draft actions while dirty and clears them on discard and unmount", async () => {
    const { actionsSeen, unmount } = setup();
    await flush(4);
    await openEditor("项目A");
    setControlValue(field("project-work-directory"), "/srv/dirty");
    await flush(2);
    const dirtyActions = actionsSeen.at(-1);
    expect(dirtyActions).not.toBeNull();
    expect(dirtyActions?.canSave).toBe(true);

    await act(async () => {
      dirtyActions!.discard();
    });
    await flush(3);
    expect(document.querySelector("[role='dialog']")).toBeNull();
    expect(actionsSeen.at(-1)).toBeNull();
    unmount();
    expect(actionsSeen.at(-1)).toBeNull();
  });

  it("closing routes through the navigation guard; a held navigate keeps the draft", async () => {
    const guard = vi.fn<(navigate: () => void) => void>();
    setup({ guard });
    await flush(4);
    await openEditor("项目A");
    setControlValue(field("project-work-directory"), "/srv/guarded");
    await flush(1);
    await click(buttonByLabel(document.body, "取消"));
    await flush(2);
    expect(guard).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[role='dialog']")).not.toBeNull();
    const navigate = guard.mock.calls[0]?.[0];
    if (!navigate) throw new Error("no guarded navigation captured");
    await act(async () => {
      navigate();
    });
    await flush(2);
    expect(document.querySelector("[role='dialog']")).toBeNull();
  });

  it("refresh button reloads projects through the AIReq context", async () => {
    const { source } = setup();
    await flush(4);
    const readsBefore = vi.mocked(source.refreshProjects).mock.calls.length;
    await click(buttonByLabel(document.body, "刷新项目"));
    await flush(3);
    expect(vi.mocked(source.refreshProjects).mock.calls.length).toBeGreaterThan(readsBefore);
  });

  it("without repository capability the editor only asks for the work directory", async () => {
    const { source } = setup({ canConfigureRepository: false });
    await flush(4);
    expect(document.body.textContent).not.toContain("ssh://git@example.com/team/a.git");
    expect(document.body.textContent).toContain("/srv/areq/project-a");
    await openEditor("项目A");
    expect(document.querySelector("#project-repository")).toBeNull();
    expect(document.querySelector("#project-default-branch")).toBeNull();
    setControlValue(field("project-work-directory"), "/srv/only-work");
    await flush(1);
    await click(buttonByLabel(document.body, "保存配置"));
    await flush(4);
    expect(source.projects.saveRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        repositoryUrl: "",
        defaultBranch: "",
        workDirectory: "/srv/only-work",
      }),
    );
  });

  it("shows loading state while the first projection is in flight", async () => {
    const source = makeSource();
    const gate = deferred<AIReqWorkflowView>();
    vi.mocked(source.readWorkflow).mockReturnValue(gate.promise);
    setup({ source });
    await flush(2);
    expect(document.body.textContent).toContain("正在读取云龙项目…");
    gate.resolve(makeView());
    await flush(4);
    expect(document.body.textContent).not.toContain("正在读取云龙项目…");
    expect(document.body.textContent).toContain("项目A");
  });

  it("surfaces the context error when the projection failed to load", async () => {
    const source = makeSource();
    vi.mocked(source.readWorkflow).mockRejectedValue(new Error("down"));
    setup({ source });
    await flush(4);
    expect(document.querySelector("[role='alert']")?.textContent).toContain(
      "操作暂时未能完成，请重试。",
    );
    // With an error present the empty-list hint is suppressed in favour of the alert.
    expect(document.body.textContent).not.toContain("暂无名称包含「开发」的云龙项目。");
    expect(document.querySelectorAll("article")).toHaveLength(0);
  });
});
