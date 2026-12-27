// @vitest-environment jsdom
import { act, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { AIReqSettingsPage } from "../../../packages/ui/src/aireq/settings/AIReqSettingsPage.js";
import type { AIReqWorkflowView } from "../../../packages/ui/src/aireq/contract.js";
import type { SettingsSectionId } from "../../../packages/ui/src/lib/settingsNavigation.js";
import { render } from "../support/render.js";
import { settle } from "../ui-preferences/harness.js";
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
} from "../ui-workbench/helpers.js";

polyfillDom();
beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

function setup(
  initial: SettingsSectionId = "personalization",
  canConfigureRepository = true,
  viewOverrides: Partial<AIReqWorkflowView> = {},
) {
  const source = makeSource(makeView(viewOverrides), {
    canConfigureRepository,
    promptState: { saved: { requirements: "已有指令" }, revision: 3 },
  });
  const onClose = vi.fn();
  const navigate = vi.fn<(section: SettingsSectionId) => void>();
  const onNavigationGuardChange = vi.fn<(guard: ((proceed: () => void) => void) | null) => void>();
  const onHelp = vi.fn();
  const activeRef: { set?: (value: boolean) => void } = {};
  function Settings() {
    const [section, setSection] = useState(initial);
    const [active, setActive] = useState(true);
    activeRef.set = setActive;
    return (
      <AIReqSettingsPage
        active={active}
        section={section}
        onClose={onClose}
        onHelp={onHelp}
        onSectionChange={(next) => {
          navigate(next);
          setSection(next);
        }}
        onNavigationGuardChange={onNavigationGuardChange}
      />
    );
  }
  return {
    ...render(withAIReq(source, <Settings />)),
    source,
    onClose,
    navigate,
    onNavigationGuardChange,
    setActive: (value: boolean) => act(() => activeRef.set?.(value)),
  };
}

function element<T extends HTMLElement>(root: ParentNode, selector: string) {
  const result = root.querySelector<T>(selector);
  if (!result) throw new Error(`Missing element: ${selector}`);
  return result;
}

async function search(root: HTMLElement, query: string) {
  await click(buttonByLabel(root, "搜索设置"));
  const dialog = element(document.body, "[data-testid='settings-search-dialog']");
  setControlValue(element<HTMLInputElement>(dialog, "input"), query);
  return dialog;
}

function leaveDialog() {
  const dialog = [...document.querySelectorAll<HTMLElement>("[role='dialog']")].find((node) =>
    node.textContent?.includes("保存更改？"),
  );
  if (!dialog) throw new Error("Missing leave confirmation");
  return dialog;
}

async function saveShortcut() {
  const event = new KeyboardEvent("keydown", { key: "S", metaKey: true, cancelable: true });
  await act(async () => window.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
}

describe("AIReqSettingsPage interactions", () => {
  it("routes search hits through the draft guard and focuses the accepted result only after leaving", async () => {
    const { container, navigate } = setup();
    await flush();
    expect(document.activeElement).toBe(buttonByLabel(container, "返回工作区"));
    const editor = element<HTMLTextAreaElement>(container, "textarea");
    setControlValue(editor, "未保存草稿");
    const chooseTheme = async () => {
      const dialog = await search(container, "界面主题");
      await click(element(dialog, "[data-settings-search-result='settings.themeMode']"));
      await settle();
    };
    await chooseTheme();
    expect(navigate).not.toHaveBeenCalled();
    await click(buttonByLabel(leaveDialog(), "取消"));
    await settle();
    expect(document.activeElement).toBe(buttonByLabel(container, "搜索设置"));
    expect(editor.value).toBe("未保存草稿");
    expect(container.querySelector("h1")?.textContent).toBe("AI 配置");

    await chooseTheme();
    await click(buttonByLabel(leaveDialog(), "丢弃"));
    await settle();
    expect(navigate).toHaveBeenCalledExactlyOnceWith("appearance");
    expect(container.querySelector("h1")?.textContent).toBe("外观");
    expect(document.activeElement?.getAttribute("data-settings-search-id")).toBe(
      "settings.themeMode",
    );
    await click(buttonByLabel(container, "AI 配置"));
    await flush();
    await click(buttonByLabel(container, "外观"));
    await flush();
    expect(document.activeElement?.getAttribute("data-settings-search-id")).not.toBe(
      "settings.themeMode",
    );
  });

  it("uses the keyboard save to settle the original pending navigation once, without accepting a competing navigation", async () => {
    const { container, source, onClose, onNavigationGuardChange } = setup();
    setControlValue(element<HTMLTextAreaElement>(container, "textarea"), "保存后退出");
    const prompts = source.prompts!;
    const savePrompt = vi.mocked(prompts.save).getMockImplementation();
    if (!savePrompt) throw new Error("Missing save fixture");
    const response = deferred<void>();
    vi.mocked(prompts.save).mockImplementationOnce(async (values, revision) => {
      await response.promise;
      await savePrompt(values, revision);
    });
    await click(buttonByLabel(container, "返回工作区"));
    await saveShortcut();
    const dialog = leaveDialog();
    expect(buttonByLabel(dialog, "取消").disabled).toBe(true);
    expect(buttonByLabel(dialog, "丢弃").disabled).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    const competing = vi.fn();
    act(() => onNavigationGuardChange.mock.lastCall?.[0]?.(competing));
    await saveShortcut();
    expect(prompts.save).toHaveBeenCalledExactlyOnceWith({ requirements: "保存后退出" }, 3);
    await act(async () => response.resolve());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(competing).not.toHaveBeenCalled();
    expect(document.querySelector("[role='dialog']")).toBeNull();
  });

  it("closes search and project dialogs when settings becomes inactive", async () => {
    const searchView = setup("appearance");
    await flush();
    await click(buttonByLabel(searchView.container, "搜索设置"));
    await settle();
    expect(document.body.querySelector("[data-testid='settings-search-dialog']")).not.toBeNull();
    searchView.setActive(false);
    await settle();
    expect(document.body.querySelector("[data-testid='settings-search-dialog']")).toBeNull();

    const projectView = setup("projects");
    await flush();
    const article = [...projectView.container.querySelectorAll("article")].find((item) =>
      item.textContent?.includes("项目A"),
    );
    if (!article) throw new Error("Missing project article");
    const edit = [...article.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("编辑配置"),
    );
    if (!edit) throw new Error("Missing edit button");
    await click(edit);
    await settle();
    expect(document.body.querySelector("[role='dialog']")).not.toBeNull();
    projectView.setActive(false);
    await settle();
    expect(document.body.querySelector("[role='dialog']")).toBeNull();
  });

  it("does not replay a consumed team-model search target when settings reopens", async () => {
    const { container, setActive } = setup("personalization", true, { roleAdministrator: true });
    await flush();
    const dialog = await search(container, "团队模型");
    await click(element(dialog, "[data-settings-search-result='aireq.team-models']"));
    await settle();
    const target = container.querySelector<HTMLElement>(
      "[data-settings-search-id='aireq.team-models']",
    )!;
    expect(document.activeElement).toBe(target);
    setActive(false);
    await flush();
    setActive(true);
    await flush();
    expect(document.activeElement).toBe(buttonByLabel(container, "返回工作区"));
  });

  it("only offers working directory terms where repository configuration is unavailable", async () => {
    const { container, navigate } = setup("appearance", false);
    const dialog = await search(container, "远程仓库");
    expect(dialog.querySelector("[data-settings-search-result='aireq.projects']")).toBeNull();
    setControlValue(element<HTMLInputElement>(dialog, "input"), "工作目录");
    const result = element(dialog, "[data-settings-search-result='aireq.projects']");
    expect(result.textContent).toContain("云龙项目和工作目录");
    await click(result);
    await settle();
    expect(navigate).toHaveBeenCalledExactlyOnceWith("projects");
    expect(document.activeElement?.getAttribute("data-settings-search-id")).toBe("aireq.projects");
  });

  it("closes only the leave confirmation after an invalid project save and returns focus to the failing field", async () => {
    const { container, source, onClose, onNavigationGuardChange } = setup("projects");
    await flush();
    const article = [...container.querySelectorAll("article")].find((item) =>
      item.textContent?.includes("项目A"),
    );
    if (!article) throw new Error("Missing editable project");
    await click(buttonByLabel(article, "编辑配置"));
    const field = element<HTMLInputElement>(document.body, "#project-work-directory");
    setControlValue(field, "relative/path");
    const guard = onNavigationGuardChange.mock.lastCall?.[0];
    if (!guard) throw new Error("Missing settings navigation guard");
    act(() => guard(onClose));
    await click(buttonByLabel(leaveDialog(), "保存并离开"));
    await settle();
    expect(onClose).not.toHaveBeenCalled();
    expect(source.projects?.saveRepository).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("保存更改？");
    expect(field.closest("[role='dialog']")?.textContent).toContain(
      "请输入项目工作目录的绝对路径。",
    );
    expect(document.activeElement).toBe(field);
  });
});
